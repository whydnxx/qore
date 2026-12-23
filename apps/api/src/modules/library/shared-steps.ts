import { z } from 'zod';
import {
  conflict,
  endpoint,
  findProject,
  notFound,
  patch,
  projectParams,
  text,
  title,
  writableProject,
  type Ctx,
} from '../../kernel.ts';
import { updateCase } from '../cases.ts';
import type { Step } from '@qore/shared/types';

const inProject = projectParams.extend({ id: z.uuid() });
const uses = (id: string) =>
  `k.project_id = s.project_id and k.deleted_at is null and k.steps @> jsonb_build_array(jsonb_build_object('shared', ${id}))`;
const sharedCols = `s.id, s.title, s.steps, s.version, s.updated_at as "updatedAt", (select count(*)::int from cases k where ${uses('s.id')}) as used`;
const plainSteps = z
  .array(z.object({ action: text(5000), expected: text(5000).default('') }))
  .max(100)
  .transform((s) => s.filter((x) => x.action || x.expected))
  .refine((s) => s.length > 0, 'Add at least one step.');
async function getShared(c: Ctx, projectId: string, id: string) {
  const [s] = await c.sql(
    `select ${sharedCols} from shared_steps s where s.id = $1 and s.project_id = $2 and s.deleted_at is null`,
    [id, projectId],
  );
  if (!s) throw notFound('That shared step');
  return s;
}

/** Steps that many cases use. Editing them edits every case. */
export const sharedSteps = [
  endpoint({
    method: 'get',
    path: '/projects/{project}/shared-steps',
    tag: 'Shared steps',
    summary: 'List shared steps',
    perm: 'view',
    params: projectParams,
    async handle(c) {
      const p = await findProject(c, c.params.project);
      return c.sql(
        // Counted in one pass over the cases. Counting per shared step would read every case again for each.
        `with uses as (select e->>'shared' as id, count(distinct k.id)::int as used from cases k, jsonb_array_elements(k.steps) e
          where k.project_id = $1 and k.deleted_at is null and e ? 'shared' group by 1)
        select s.id, s.title, s.steps, s.version, s.updated_at as "updatedAt", coalesce(u.used, 0) as used
        from shared_steps s left join uses u on u.id = s.id::text where s.project_id = $1 and s.deleted_at is null order by lower(s.title), s.created_at`,
        [p.id],
      );
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/shared-steps',
    tag: 'Shared steps',
    summary: 'Create shared steps that many cases can use',
    perm: 'cases:write',
    params: projectParams,
    body: z.object({ title, steps: plainSteps }),
    async handle(c) {
      const p = await writableProject(c, c.params.project);
      const [r] = await c.sql(
        `insert into shared_steps (workspace_id, project_id, title, steps) values ($1,$2,$3,$4) returning id`,
        [c.workspaceId, p.id, c.body.title, JSON.stringify(c.body.steps)],
      );
      await c.record({
        event: 'shared_step.created',
        summary: `added the shared steps ${c.body.title}`,
        type: 'shared_step',
        ref: r.id,
        projectId: p.id,
        projectKey: p.key,
      });
      return getShared(c, p.id, r.id);
    },
  }),
  endpoint({
    method: 'patch',
    path: '/projects/{project}/shared-steps/{id}',
    tag: 'Shared steps',
    summary: 'Edit shared steps, in every case that uses them. Runs already started keep their copy',
    perm: 'cases:write',
    params: inProject,
    body: z.object({
      title: title.optional(),
      steps: plainSteps.optional(),
      version: z.number().int().optional().describe('The version you read. The edit is refused if someone saved since'),
    }),
    async handle(c) {
      const p = await writableProject(c, c.params.project);
      await c.sql(`select 1 from shared_steps where id = $1 for update`, [c.params.id]);
      const old = await getShared(c, p.id, c.params.id);
      if (c.body.version && c.body.version !== old.version)
        throw conflict('Someone else saved these steps while you were editing. Close this and open them again.');
      const u = patch({ title: c.body.title, steps: c.body.steps && JSON.stringify(c.body.steps) });
      await c.sql(`update shared_steps set version = version + 1, ${u.set} where id = $1`, [old.id, ...u.values]);
      await c.record({
        event: 'shared_step.updated',
        summary: `edited the shared steps ${c.body.title ?? old.title}`,
        type: 'shared_step',
        ref: old.id,
        projectId: p.id,
        projectKey: p.key,
      });
      return getShared(c, p.id, old.id);
    },
  }),
  endpoint({
    method: 'delete',
    path: '/projects/{project}/shared-steps/{id}',
    tag: 'Shared steps',
    summary: 'Delete shared steps. Cases that use them keep the steps as their own',
    perm: 'delete',
    params: inProject,
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        s = await getShared(c, p.id, c.params.id);
      const cases = await c.sql(
        `select k.number, k.steps from cases k, shared_steps s where s.id = $1 and ${uses('s.id')} order by k.id`,
        [s.id],
      );
      // Marked first: saving a case turns steps that are gone back into ordinary ones.
      await c.sql(`update shared_steps set deleted_at = now() where id = $1`, [s.id]);
      for (const k of cases) await updateCase(c, p, k.number, { steps: k.steps as Step[] }, { quiet: true });
      await c.record({
        event: 'shared_step.deleted',
        summary: `deleted the shared steps ${s.title}`,
        type: 'shared_step',
        projectId: p.id,
        projectKey: p.key,
      });
    },
  }),
];
