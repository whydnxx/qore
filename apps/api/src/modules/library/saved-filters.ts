import { z } from 'zod';
import {
  ApiError,
  endpoint,
  findProject,
  invalid,
  notFound,
  patch,
  person,
  projectParams,
  writableProject,
  type Ctx,
} from '../../kernel.ts';
import { caseQuery } from '../cases.ts';
import { type SavedFilter } from '@qore/shared/library';
import { can } from '@qore/shared/permissions';

const inProject = projectParams.extend({ id: z.uuid() });
const filterCols = `f.id, f.name, f.query, f.shared, f.owner_id, ${person('f.owner_id')} as by`;
const showFilter = (c: Ctx, f: any): SavedFilter => ({
  id: f.id,
  name: f.name,
  query: f.query,
  shared: f.shared,
  mine: !!c.actor.userId && f.owner_id === c.actor.userId,
  owner: f.by?.name ?? null,
});
const filterBody = z.object({
  name: z.string().trim().min(1, 'Enter a name.').max(80),
  query: caseQuery,
  shared: z.boolean(),
});
const mayShare = (c: Ctx) => can(c.actor.role, 'cases:write');
function checkShare(c: Ctx, shared: boolean) {
  if (shared && !mayShare(c)) throw new ApiError(403, 'not_allowed', 'Your role can save filters only for yourself.');
  if (!shared && !c.actor.userId) throw invalid('An API token has no filters of its own. Set "shared" to true.');
}
/** A person's own filter, or a shared one when they may change those. Someone else's private filter does not exist. */
async function ownFilter(c: Ctx, projectId: string, id: string) {
  const [f] = await c.sql(`select ${filterCols} from saved_filters f where f.id = $1 and f.project_id = $2`, [
    id,
    projectId,
  ]);
  const mine = f && c.actor.userId && f.owner_id === c.actor.userId;
  if (!f || (!mine && !f.shared)) throw notFound('That filter');
  if (!mine && !mayShare(c))
    throw new ApiError(403, 'not_allowed', 'Only the person who saved this filter can change it.');
  return f;
}

/** Case filters a person keeps, for themselves or for everyone. */
export const savedFilters = [
  endpoint({
    method: 'get',
    path: '/projects/{project}/filters',
    tag: 'Saved filters',
    summary: 'List your saved filters and those shared with the workspace',
    perm: 'view',
    params: projectParams,
    async handle(c) {
      const p = await findProject(c, c.params.project);
      return (
        await c.sql(
          `select ${filterCols} from saved_filters f where f.project_id = $1 and (f.shared or f.owner_id = $2) order by lower(f.name), f.created_at`,
          [p.id, c.actor.userId],
        )
      ).map((f) => showFilter(c, f));
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/filters',
    tag: 'Saved filters',
    summary: 'Save a filter for test cases',
    perm: 'view',
    params: projectParams,
    body: filterBody.extend({ shared: z.boolean().default(false) }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        b = c.body;
      checkShare(c, b.shared);
      if (!Object.values(b.query).some(Boolean)) throw invalid('Choose something to filter by first.');
      const [r] = await c.sql(
        `insert into saved_filters (workspace_id, project_id, owner_id, name, query, shared) values ($1,$2,$3,$4,$5,$6) returning id`,
        [c.workspaceId, p.id, c.actor.userId, b.name, JSON.stringify(b.query), b.shared],
      );
      // A private filter stays out of the activity feed, which everyone reads.
      if (b.shared)
        await c.record({
          event: 'filter.created',
          summary: `shared the filter ${b.name}`,
          type: 'filter',
          ref: r.id,
          projectId: p.id,
          projectKey: p.key,
        });
      return showFilter(c, await ownFilter(c, p.id, r.id));
    },
  }),
  endpoint({
    method: 'patch',
    path: '/projects/{project}/filters/{id}',
    tag: 'Saved filters',
    summary: 'Rename, change or share a saved filter',
    perm: 'view',
    params: inProject,
    body: filterBody.partial(),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        f = await ownFilter(c, p.id, c.params.id),
        b = c.body;
      if (b.shared !== undefined && b.shared !== f.shared) {
        checkShare(c, b.shared);
        // Making it private would hand it to its owner alone, so only they may.
        if (!b.shared && f.owner_id !== c.actor.userId)
          throw new ApiError(403, 'not_allowed', 'Only the person who saved this filter can stop sharing it.');
      }
      const u = patch({ name: b.name, query: b.query && JSON.stringify(b.query), shared: b.shared });
      await c.sql(`update saved_filters set ${u.set} where id = $1`, [f.id, ...u.values]);
      if (b.shared || f.shared)
        await c.record({
          event: 'filter.updated',
          summary: `edited the filter ${b.name ?? f.name}`,
          type: 'filter',
          ref: f.id,
          projectId: p.id,
          projectKey: p.key,
        });
      return showFilter(c, { ...f, ...b });
    },
  }),
  endpoint({
    method: 'delete',
    path: '/projects/{project}/filters/{id}',
    tag: 'Saved filters',
    summary: 'Delete a saved filter',
    perm: 'view',
    params: inProject,
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        f = await ownFilter(c, p.id, c.params.id);
      await c.sql(`delete from saved_filters where id = $1`, [f.id]);
      if (f.shared)
        await c.record({
          event: 'filter.deleted',
          summary: `deleted the filter ${f.name}`,
          type: 'filter',
          projectId: p.id,
          projectKey: p.key,
        });
    },
  }),
];
