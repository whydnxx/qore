import { z } from 'zod';
import {
  checkMember,
  endpoint,
  findProject,
  invalid,
  notFound,
  patch,
  person,
  projectParams,
  text,
  title,
  writableProject,
  type Ctx,
  type Module,
} from '../kernel.ts';
import { runCols } from './runs.ts';

const planParams = projectParams.extend({ id: z.uuid() });
const cols = `p.id, p.name, p.description, p.updated_at as "updatedAt", ${person('p.owner_id')} as owner,
  coalesce((select jsonb_agg(pc.case_id order by pc.position) from plan_cases pc where pc.plan_id = p.id), '[]') as "caseIds",
  (select count(*)::int from plan_cases pc where pc.plan_id = p.id) as "caseCount",
  (select to_jsonb(x) from (select ${runCols} from runs r where r.plan_id = p.id order by r.number desc limit 1) x) as "latestRun"`;
const body = z
  .object({ name: title, description: text(5000), ownerId: z.uuid().nullable(), caseIds: z.array(z.uuid()).max(5000) })
  .partial();

async function setCases(c: Ctx, projectId: string, planId: string, ids: string[]) {
  const [{ n }] = await c.sql(
    `select count(*)::int as n from cases where project_id = $1 and deleted_at is null and id = any($2::uuid[])`,
    [projectId, ids],
  );
  if (n !== new Set(ids).size) throw invalid('Some of those cases are not in this project.');
  await c.sql(`delete from plan_cases where plan_id = $1`, [planId]);
  await c.sql(
    `insert into plan_cases (workspace_id, plan_id, case_id, position) select $1, $2, x.id, min(x.o) from unnest($3::uuid[]) with ordinality as x(id, o) group by x.id`,
    [c.workspaceId, planId, ids],
  );
}
const get = async (c: Ctx, id: string, projectId: string) => {
  const [p] = await c.sql(`select ${cols} from plans p where p.id = $1 and p.project_id = $2`, [id, projectId]);
  if (!p) throw notFound('That plan');
  return p;
};

export default {
  name: 'plans',
  endpoints: [
    endpoint({
      method: 'get',
      path: '/projects/{project}/plans',
      tag: 'Test plans',
      summary: 'List test plans',
      perm: 'view',
      params: projectParams,
      async handle(c) {
        const p = await findProject(c, c.params.project);
        return c.sql(`select ${cols} from plans p where p.project_id = $1 order by p.updated_at desc`, [p.id]);
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/plans',
      tag: 'Test plans',
      summary: 'Create a test plan',
      perm: 'cases:write',
      params: projectParams,
      body: body.extend({ name: title }),
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        await checkMember(c, c.body.ownerId);
        const [r] = await c.sql(
          `insert into plans (workspace_id, project_id, name, description, owner_id) values ($1,$2,$3,$4,$5) returning id`,
          [c.workspaceId, p.id, c.body.name, c.body.description ?? '', c.body.ownerId ?? c.actor.userId],
        );
        await setCases(c, p.id, r.id, c.body.caseIds ?? []);
        await c.record({
          event: 'plan.created',
          summary: `created the plan ${c.body.name}`,
          type: 'plan',
          ref: r.id,
          projectId: p.id,
          projectKey: p.key,
        });
        return get(c, r.id, p.id);
      },
    }),
    endpoint({
      method: 'get',
      path: '/projects/{project}/plans/{id}',
      tag: 'Test plans',
      summary: 'Get a test plan',
      perm: 'view',
      params: planParams,
      async handle(c) {
        return get(c, c.params.id, (await findProject(c, c.params.project)).id);
      },
    }),
    endpoint({
      method: 'patch',
      path: '/projects/{project}/plans/{id}',
      tag: 'Test plans',
      summary: 'Edit a test plan',
      perm: 'cases:write',
      params: planParams,
      body,
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        await get(c, c.params.id, p.id);
        await checkMember(c, c.body.ownerId);
        const u = patch({ name: c.body.name, description: c.body.description, owner_id: c.body.ownerId });
        await c.sql(`update plans set ${u.set} where id = $1`, [c.params.id, ...u.values]);
        if (c.body.caseIds) await setCases(c, p.id, c.params.id, c.body.caseIds);
        const out = await get(c, c.params.id, p.id);
        await c.record({
          event: 'plan.updated',
          summary: `edited the plan ${out.name}`,
          type: 'plan',
          ref: c.params.id,
          projectId: p.id,
          projectKey: p.key,
        });
        return out;
      },
    }),
    endpoint({
      method: 'delete',
      path: '/projects/{project}/plans/{id}',
      tag: 'Test plans',
      summary: 'Delete a test plan. Its runs are kept',
      perm: 'delete',
      params: planParams,
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          [r] = await c.sql(`delete from plans where id = $1 and project_id = $2 returning name`, [c.params.id, p.id]);
        if (!r) throw notFound('That plan');
        await c.record({
          event: 'plan.deleted',
          summary: `deleted the plan ${r.name}`,
          type: 'plan',
          projectId: p.id,
          projectKey: p.key,
        });
      },
    }),
  ],
} satisfies Module;
