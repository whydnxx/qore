import type { Hono } from 'hono';
import { z } from 'zod';
import { randomToken, sha256 } from '../../crypto.ts';
import { inWorkspace } from '../../db/database.ts';
import {
  ApiError,
  endpoint,
  findProject,
  notFound,
  numberParams,
  person,
  writableProject,
  type Env,
} from '../../kernel.ts';
import { findRun, runCols } from '../runs.ts';

const cols = `id, expires_at as "expiresAt", created_at as "createdAt", ${person('created_by')} as "createdBy"`;
export const share = [
  endpoint({
    method: 'get',
    path: '/projects/{project}/runs/{number}/shares',
    tag: 'Reports',
    summary: 'List the links that show a run to people without an account',
    perm: 'runs:write',
    params: numberParams,
    async handle(c) {
      const run = await findRun(c, (await findProject(c, c.params.project)).id, c.params.number);
      return c.sql(
        `select ${cols} from run_shares where run_id = $1 and (expires_at is null or expires_at > now()) order by created_at`,
        [run.id],
      );
    },
  }),
  endpoint({
    method: 'post',
    path: '/projects/{project}/runs/{number}/shares',
    tag: 'Reports',
    summary: 'Make a link that shows a run to anyone who has it',
    perm: 'runs:write',
    params: numberParams,
    body: z.object({ days: z.number().int().min(1).max(365).nullable() }),
    async handle(c) {
      const p = await writableProject(c, c.params.project),
        run = await findRun(c, p.id, c.params.number),
        token = randomToken();
      const [s] = await c.sql(
        `insert into run_shares (workspace_id, run_id, token_hash, expires_at, created_by) values ($1, $2, $3, now() + make_interval(days => $4::int), $5) returning ${cols}`,
        [c.workspaceId, run.id, await sha256(token), c.body.days, c.actor.userId],
      );
      await c.record({
        event: 'run.shared',
        summary: `made a public link to run ${run.number}`,
        type: 'run',
        ref: String(run.number),
        projectId: p.id,
        projectKey: p.key,
      });
      return { ...s, url: `${c.env.publicUrl}/share/${token}` };
    },
  }),
  endpoint({
    method: 'delete',
    path: '/projects/{project}/runs/{number}/shares/{id}',
    tag: 'Reports',
    summary: 'Turn off a link',
    perm: 'runs:write',
    params: numberParams.extend({ id: z.uuid() }),
    async handle(c) {
      // Also in an archived project: a link that got out must always be possible to turn off.
      const p = await findProject(c, c.params.project),
        run = await findRun(c, p.id, c.params.number);
      const [s] = await c.sql(`delete from run_shares where run_id = $1 and id = $2 returning id`, [
        run.id,
        c.params.id,
      ]);
      if (!s) throw notFound('That link');
      await c.record({
        event: 'run.unshared',
        summary: `turned off a public link to run ${run.number}`,
        type: 'run',
        ref: String(run.number),
        projectId: p.id,
        projectKey: p.key,
      });
    },
  }),
];
/** The page behind a link. It leaves out names, comments and defects: whoever has the link may be outside the team. */
export function openShare(app: Hono, env: Env) {
  app.get('/shared/:token', async (c) => {
    const hash = await sha256(c.req.param('token')),
      [s] = await env.db.tx((sql) =>
        sql(
          `select workspace_id, run_id from run_shares where token_hash = $1 and (expires_at is null or expires_at > now())`,
          [hash],
        ),
      );
    if (!s) throw new ApiError(404, 'not_found', 'This link has expired or was turned off. Ask for a new one.');
    return inWorkspace(env.db, s.workspace_id, async (sql) => {
      const [r] = await sql(
          `select ${runCols}, (select name from projects p where p.id = r.project_id) as project from runs r where r.id = $1`,
          [s.run_id],
        ),
        cases = await sql(`select number, title, suite, status from run_cases where run_id = $1 order by position`, [
          s.run_id,
        ]);
      const { project, number, name, environment, status, createdAt, finishedAt, counts, strip } = r;
      c.header('cache-control', 'no-store');
      return c.json({ project, number, name, environment, status, createdAt, finishedAt, counts, strip, cases });
    });
  });
}
