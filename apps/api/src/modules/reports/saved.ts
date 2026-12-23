import { z } from 'zod';
import { endpoint, findProject, notFound, patch, person, projectParams, writableProject } from '../../kernel.ts';
import { filterShape } from './results.ts';

const cols = `s.id, s.name, s.last_days as "lastDays", s.filter, ${person('s.created_by')} as "createdBy"`;
const body = z.object({
  name: z.string().trim().min(1, 'Name this report.').max(100),
  lastDays: z.number().int().min(1).max(366).nullable(),
  filter: z.object(filterShape).partial(),
});
const params = projectParams.extend({ id: z.uuid() });

export const saved = [
  endpoint({
    method: 'get',
    path: '/projects/{project}/reports',
    tag: 'Reports',
    summary: 'List saved reports',
    perm: 'view',
    params: projectParams,
    async handle(c) {
      const p = await findProject(c, c.params.project);
      return c.sql(`select ${cols} from saved_reports s where s.project_id = $1 order by lower(s.name)`, [p.id]);
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/reports',
    tag: 'Reports',
    summary: 'Save a report for the whole team',
    perm: 'execute',
    params: projectParams,
    body,
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        [r] = await c.sql(
          `insert into saved_reports as s (workspace_id, project_id, name, last_days, filter, created_by) values ($1,$2,$3,$4,$5,$6) returning ${cols}`,
          [c.workspaceId, p.id, c.body.name, c.body.lastDays, JSON.stringify(c.body.filter), c.actor.userId],
        );
      await c.record({
        event: 'report.saved',
        summary: `saved the report ${r.name}`,
        type: 'report',
        ref: r.id,
        projectId: p.id,
        projectKey: p.key,
      });
      return r;
    },
  }),
  endpoint({
    method: 'patch',
    path: '/projects/{project}/reports/{id}',
    tag: 'Reports',
    summary: 'Edit a saved report',
    perm: 'execute',
    params,
    body: body.partial(),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        u = patch(
          { name: c.body.name, last_days: c.body.lastDays, filter: c.body.filter && JSON.stringify(c.body.filter) },
          3,
        );
      const [r] = await c.sql(
        `update saved_reports s set ${u.set} where s.project_id = $1 and s.id = $2 returning ${cols}`,
        [p.id, c.params.id, ...u.values],
      );
      if (!r) throw notFound('That report');
      await c.record({
        event: 'report.updated',
        summary: `changed the report ${r.name}`,
        type: 'report',
        ref: r.id,
        projectId: p.id,
        projectKey: p.key,
      });
      return r;
    },
  }),
  endpoint({
    method: 'delete',
    path: '/projects/{project}/reports/{id}',
    tag: 'Reports',
    summary: 'Delete a saved report',
    perm: 'execute',
    params,
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        [r] = await c.sql(`delete from saved_reports where project_id = $1 and id = $2 returning name`, [
          p.id,
          c.params.id,
        ]);
      if (!r) throw notFound('That report');
      await c.record({
        event: 'report.deleted',
        summary: `deleted the report ${r.name}`,
        type: 'report',
        projectId: p.id,
        projectKey: p.key,
      });
    },
  }),
];
