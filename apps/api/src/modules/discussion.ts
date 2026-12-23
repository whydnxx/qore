import { z } from 'zod';
import {
  ApiError,
  endpoint,
  findProject,
  invalid,
  madeIt,
  notFound,
  person,
  projectParams,
  writableProject,
  type Ctx,
  type Env,
  type Module,
} from '../kernel.ts';
import { attachFiles, attachmentIds, filesOf } from './files/attachments.ts';
import { mentionAt, startsWithName } from '@qore/shared/files';
import { can } from '@qore/shared/permissions';

const subject = projectParams.extend({ type: z.enum(['case', 'run', 'defect']), number: z.coerce.number().int() });
const table = { case: 'cases', run: 'runs', defect: 'defects' } as const;
async function find(c: Ctx, projectId: string, type: keyof typeof table, number: number) {
  const [s] = await c.sql(`select id from ${table[type]} where project_id = $1 and number = $2`, [projectId, number]);
  if (!s) throw notFound(`That ${type}`);
  return s.id as string;
}
const subjectLabel = (key: string, type: string, n: number) =>
  type === 'case' ? `${key}-${n}` : type === 'run' ? `run ${n}` : `BUG-${n}`;

const cols = `id, body, created_at as at, edited_at as "editedAt", mentions, ${person('created_by')} as by, ${filesOf('comment', 'comments.id')} as files`;
const words = z.string().trim().max(10_000);
const mentions = z
  .array(z.uuid())
  .max(100)
  .optional()
  .describe('Who is meant, when two people share a name that the body mentions with @');

/** Finds "@Name" and "@name@example.com" for people in this workspace. The longest name wins, so "@Ana Lima" is not Ana. */
async function findMentions(c: Ctx, body: string, meant: string[] = []) {
  if (!body.includes('@')) return [];
  const people = await c.sql<{ id: string; name: string; email: string }>(
    `select u.id, u.name, u.email from members m join users u on u.id = m.user_id where m.removed_at is null`,
  );
  const out = new Map<string, { id: string; name: string }>();
  for (let i = body.indexOf('@'); i >= 0; i = body.indexOf('@', i + 1)) {
    if (!mentionAt(body, i)) continue;
    const hits = people.flatMap((p) =>
      [p.email, p.name].filter((n) => startsWithName(body, i + 1, n)).map((name) => ({ id: p.id, name })),
    );
    const long = Math.max(0, ...hits.map((h) => h.name.length)),
      best = hits.filter((h) => h.name.length === long),
      chosen = best.filter((h) => meant.includes(h.id));
    for (const h of chosen.length ? chosen : best) out.set(h.id, h);
  }
  return [...out.values()];
}
/** Comments point at a case, run or defect by type and ID, without a foreign key, so they can outlive it. */
export const dropLostComments = (env: Env) =>
  env.db.tx(async (sql) => {
    for (const [type, t] of Object.entries(table))
      await sql(
        `delete from comments c where subject_type = $1 and not exists (select 1 from ${t} s where s.workspace_id = c.workspace_id and s.id = c.subject_id)`,
        [type],
      );
  });

export default {
  name: 'discussion',
  endpoints: [
    endpoint({
      method: 'get',
      path: '/projects/{project}/comments/{type}/{number}',
      tag: 'Comments',
      summary: 'List comments on a case, run or defect',
      perm: 'view',
      params: subject,
      async handle(c) {
        const p = await findProject(c, c.params.project),
          id = await find(c, p.id, c.params.type, c.params.number);
        return c.sql(`select ${cols} from comments where subject_id = $1 order by created_at limit 500`, [id]);
      },
    }),
    endpoint({
      method: 'post',
      path: '/projects/{project}/comments/{type}/{number}',
      tag: 'Comments',
      summary: 'Comment on a case, run or defect',
      perm: 'comment',
      params: subject,
      body: z.object({ body: words.default(''), mentions, attachmentIds: attachmentIds.optional() }),
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          { type, number } = c.params,
          id = await find(c, p.id, type, number);
        if (!c.body.body && !c.body.attachmentIds?.length)
          throw invalid('Write a comment first.', { body: 'Write a comment first.' });
        const named = await findMentions(c, c.body.body, c.body.mentions);
        const [{ id: commentId }] = await c.sql(
          `insert into comments (workspace_id, project_id, subject_type, subject_id, body, created_by, mentions, token_id) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
          [c.workspaceId, p.id, type, id, c.body.body, c.actor.userId, JSON.stringify(named), c.actor.token?.id],
        );
        await attachFiles(c, p.id, 'comment', commentId, c.body.attachmentIds);
        const [r] = await c.sql(`select ${cols} from comments where id = $1`, [commentId]);
        await c.record({
          event: 'comment.created',
          summary: `commented on ${subjectLabel(p.key, type, number)}`,
          type,
          ref: type === 'case' ? `${p.key}-${number}` : String(number),
          projectId: p.id,
          projectKey: p.key,
          data: { commentId: r.id, body: c.body.body.slice(0, 2000), number },
        });
        return r;
      },
    }),
    endpoint({
      method: 'patch',
      path: '/projects/{project}/comments/{id}',
      tag: 'Comments',
      summary: 'Edit your comment',
      perm: 'comment',
      params: projectParams.extend({ id: z.uuid() }),
      body: z.object({ body: words, mentions }),
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          [old] = await c.sql(
            `select m.created_by, m.subject_type, m.body, ${filesOf('comment', 'm.id')} as files, case m.subject_type when 'case' then (select number from cases where id = m.subject_id) when 'run' then (select number from runs where id = m.subject_id) else (select number from defects where id = m.subject_id) end as number from comments m where m.id = $1 and m.project_id = $2 for update of m`,
            [c.params.id, p.id],
          );
        if (!old) throw notFound('That comment');
        if (!old.created_by || old.created_by !== c.actor.userId)
          throw new ApiError(403, 'not_allowed', 'You can only edit your own comments.');
        if (!c.body.body && !old.files.length)
          throw invalid('Write a comment first.', { body: 'Write a comment first.' });
        const type = old.subject_type as keyof typeof table;
        if (c.body.body !== old.body) {
          const named = await findMentions(c, c.body.body, c.body.mentions);
          await c.sql(`update comments set body = $2, mentions = $3, edited_at = now() where id = $1`, [
            c.params.id,
            c.body.body,
            JSON.stringify(named),
          ]);
          await c.record({
            event: 'comment.updated',
            summary: `edited a comment on ${subjectLabel(p.key, type, old.number)}`,
            type,
            ref: type === 'case' ? `${p.key}-${old.number}` : String(old.number),
            projectId: p.id,
            projectKey: p.key,
            data: { commentId: c.params.id, body: c.body.body.slice(0, 2000), number: old.number },
          });
        }
        return (await c.sql(`select ${cols} from comments where id = $1`, [c.params.id]))[0];
      },
    }),
    endpoint({
      method: 'delete',
      path: '/projects/{project}/comments/{id}',
      tag: 'Comments',
      summary: 'Delete a comment',
      perm: 'comment',
      params: projectParams.extend({ id: z.uuid() }),
      async handle(c) {
        const p = await writableProject(c, c.params.project),
          [r] = await c.sql(`select created_by, token_id from comments where id = $1 and project_id = $2`, [
            c.params.id,
            p.id,
          ]);
        if (!r) throw notFound('That comment');
        if (!madeIt(c.actor, r.created_by, r.token_id) && !can(c.actor.role, 'delete'))
          throw new ApiError(403, 'not_allowed', 'You can only delete your own comments.');
        await c.sql(`delete from comments where id = $1`, [c.params.id]);
        await c.record({
          event: 'comment.deleted',
          summary: 'deleted a comment',
          type: 'comment',
          projectId: p.id,
          projectKey: p.key,
        });
      },
    }),
    endpoint({
      method: 'get',
      path: '/activity',
      tag: 'Activity',
      summary: 'List recent activity',
      perm: 'view',
      query: z.object({
        project: z.string().toUpperCase().optional(),
        before: z.coerce.number().int().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(30),
      }),
      async handle(c) {
        const p = c.query.project ? await findProject(c, c.query.project) : null;
        return c.sql(
          `select a.id, a.actor, a.actor_id as "actorId", a.summary, a.subject_type as "subjectType", a.subject_ref as "subjectRef", a.created_at as at from activity a where ($1::uuid is null or a.project_id = $1) and ($2::bigint is null or a.id < $2) order by a.id desc limit $3`,
          [p?.id ?? null, c.query.before ?? null, c.query.limit],
        );
      },
    }),
  ],
} satisfies Module;
