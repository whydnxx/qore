import { z } from 'zod';
import {
  conflict,
  endpoint,
  findProject,
  invalid,
  notFound,
  patch,
  projectParams,
  text,
  writableProject,
  type Ctx,
  type Module,
} from '../kernel.ts';
import { tooDeep } from './library/parse/draft.ts';
import { MAX_SUITE_DEPTH } from '@qore/shared/library';

const cols = `p.id, p.key, p.name, p.description, p.archived_at as "archivedAt",
  (select count(*)::int from cases x where x.project_id = p.id and x.deleted_at is null) as "caseCount",
  (select count(*)::int from runs r where r.project_id = p.id and r.status = 'open') as "openRuns",
  (select count(*)::int from defects d, workflows w where d.project_id = p.id and w.entity = 'defect'
    and not (w.definition->'statuses') @> jsonb_build_array(jsonb_build_object('key', d.status, 'category', 'done'))) as "openDefects"`;
const suiteCols = `s.id, s.parent_id as "parentId", s.name, s.position, (select count(*)::int from cases x where x.suite_id = s.id and x.deleted_at is null) as "caseCount"`;
const suiteParams = projectParams.extend({ id: z.uuid() });
const name = z.string().trim().min(1, 'Enter a name.').max(120);

/** A suite and the ones around it, from the inside out. */
async function above(c: Ctx, projectId: string, id: string) {
  const up = await c.sql(
    `with recursive up as (select id, parent_id from suites where id = $1 and project_id = $2 union select s.id, s.parent_id from suites s join up on s.id = up.parent_id) select id from up`,
    [id, projectId],
  );
  if (!up.length) throw invalid('That parent suite is not in this project.');
  return up;
}

export default {
  name: 'projects',
  endpoints: [
    endpoint({
      method: 'get',
      path: '/projects',
      tag: 'Projects',
      summary: 'List projects',
      perm: 'view',
      handle: (c) => c.sql(`select ${cols} from projects p order by p.archived_at nulls first, p.name`),
    }),
    endpoint({
      method: 'post',
      path: '/projects',
      tag: 'Projects',
      summary: 'Create a project',
      perm: 'projects:write',
      body: z.object({
        name,
        key: z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z][A-Z0-9]{1,9}$/, 'Use 2 to 10 letters or digits, starting with a letter.'),
        description: text(2000).default(''),
      }),
      async handle(c) {
        if ((await c.sql(`select 1 from projects where key = $1`, [c.body.key])).length)
          throw conflict(`The key ${c.body.key} is already used by another project.`);
        const [p] = await c.sql(
          `insert into projects (workspace_id, key, name, description) values ($1,$2,$3,$4) returning id`,
          [c.workspaceId, c.body.key, c.body.name, c.body.description],
        );
        await c.record({
          event: 'project.created',
          summary: `created the project ${c.body.name}`,
          type: 'project',
          ref: c.body.key,
          projectId: p.id,
          projectKey: c.body.key,
        });
        return (await c.sql(`select ${cols} from projects p where p.id = $1`, [p.id]))[0];
      },
    }),
    endpoint({
      method: 'get',
      path: '/projects/{project}',
      tag: 'Projects',
      summary: 'Get a project',
      perm: 'view',
      params: projectParams,
      async handle(c) {
        const p = await findProject(c, c.params.project);
        return (await c.sql(`select ${cols} from projects p where p.id = $1`, [p.id]))[0];
      },
    }),
    endpoint({
      method: 'patch',
      path: '/projects/{project}',
      tag: 'Projects',
      summary: 'Edit, archive or restore a project',
      perm: 'projects:write',
      params: projectParams,
      body: z.object({ name: name.optional(), description: text(2000).optional(), archived: z.boolean().optional() }),
      async handle(c) {
        const p = await findProject(c, c.params.project),
          u = patch({ name: c.body.name, description: c.body.description });
        await c.sql(`update projects set ${u.set} where id = $1`, [p.id, ...u.values]);
        if (c.body.archived !== undefined)
          await c.sql(
            `update projects set archived_at = ${c.body.archived ? 'coalesce(archived_at, now())' : 'null'} where id = $1`,
            [p.id],
          );
        await c.record({
          event: 'project.updated',
          summary: `${c.body.archived ? 'archived' : c.body.archived === false ? 'restored' : 'edited'} the project ${c.body.name ?? p.name}`,
          type: 'project',
          ref: p.key,
          projectId: p.id,
          projectKey: p.key,
        });
        return (await c.sql(`select ${cols} from projects p where p.id = $1`, [p.id]))[0];
      },
    }),
    endpoint({
      method: 'get',
      path: '/projects/{project}/suites',
      tag: 'Suites',
      summary: 'List suites',
      perm: 'view',
      params: projectParams,
      async handle(c) {
        const p = await findProject(c, c.params.project);
        return c.sql(`select ${suiteCols} from suites s where s.project_id = $1 order by s.position, s.created_at`, [
          p.id,
        ]);
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/suites',
      tag: 'Suites',
      summary: 'Create a suite',
      perm: 'cases:write',
      params: projectParams,
      body: z.object({ name, parentId: z.uuid().nullish() }),
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        if (c.body.parentId) {
          const up = await above(c, p.id, c.body.parentId);
          if (up.length >= MAX_SUITE_DEPTH) throw tooDeep();
        }
        const [s] = await c.sql(
          `insert into suites as s (workspace_id, project_id, parent_id, name, position) values ($1,$2,$3,$4,(select coalesce(max(position) filter (where position < 999999), 0) + 1 from suites where project_id = $2)) returning ${suiteCols}`,
          [c.workspaceId, p.id, c.body.parentId ?? null, c.body.name],
        );
        await c.record({
          event: 'suite.created',
          summary: `added the suite ${c.body.name}`,
          type: 'suite',
          ref: s.id,
          projectId: p.id,
          projectKey: p.key,
        });
        return s;
      },
    }),
    endpoint({
      method: 'patch',
      path: '/projects/{project}/suites/{id}',
      tag: 'Suites',
      summary: 'Rename, move or reorder a suite',
      perm: 'cases:write',
      params: suiteParams,
      body: z.object({
        name: name.optional(),
        parentId: z.uuid().nullable().optional(),
        position: z.number().int().min(0).optional(),
      }),
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        if (c.body.parentId) {
          const up = await above(c, p.id, c.body.parentId);
          if (up.some((s) => s.id === c.params.id)) throw invalid('A suite cannot be moved inside itself.');
          const [{ levels }] = await c.sql(
            `with recursive down as (select id, 1 as n from suites where id = $1 union all select s.id, n + 1 from suites s join down on s.parent_id = down.id where n <= ${MAX_SUITE_DEPTH}) select max(n) as levels from down`,
            [c.params.id],
          );
          if (up.length + (levels ?? 1) > MAX_SUITE_DEPTH) throw tooDeep();
        }
        const u = patch({ name: c.body.name, parent_id: c.body.parentId, position: c.body.position }, 3);
        const [s] = await c.sql(
          `update suites as s set ${u.set} where s.id = $1 and s.project_id = $2 returning ${suiteCols}`,
          [c.params.id, p.id, ...u.values],
        );
        if (!s) throw notFound('That suite');
        await c.record({
          event: 'suite.updated',
          summary: `edited the suite ${s.name}`,
          type: 'suite',
          ref: s.id,
          projectId: p.id,
          projectKey: p.key,
        });
        return s;
      },
    }),
    endpoint({
      method: 'delete',
      path: '/projects/{project}/suites/{id}',
      tag: 'Suites',
      summary: 'Delete a suite. Its cases are kept without a suite',
      perm: 'delete',
      params: suiteParams,
      async handle(c) {
        const p = await writableProject(c, c.params.project);
        const [s] = await c.sql(`delete from suites where id = $1 and project_id = $2 returning name`, [
          c.params.id,
          p.id,
        ]);
        if (!s) throw notFound('That suite');
        await c.record({
          event: 'suite.deleted',
          summary: `deleted the suite ${s.name}`,
          type: 'suite',
          projectId: p.id,
          projectKey: p.key,
        });
      },
    }),
  ],
} satisfies Module;
