import { z } from 'zod';
import { ApiError, endpoint, notFound, type Ctx, type Endpoint, type Env, type Module } from '../../kernel.ts';
import type { Sql } from '../../db/database.ts';
import {
  NOTIFICATION_KINDS,
  notificationPath,
  notificationText,
  withDefaults,
  type Notification,
  type NotificationChoices,
  type NotificationKind,
} from '@qore/shared/files';

/** A minute's wait lets several things go in one email, and none when the person has already seen them in the app. */
const EMAIL_DELAY = `interval '1 minute'`;
const EMAIL_TRIES = 5;
/** Needs the notification aliased as n. */
const cols = `n.id, n.kind, n.actor, n.actor_id as "actorId", p.key as "projectKey",
  case when n.case_id is not null then 'case' when n.run_id is not null then 'run' else 'defect' end as subject,
  coalesce(k.number, r.number, d.number) as number, coalesce(k.title, r.name, d.title) as title, n.excerpt, n.count, n.comment_id as "commentId", n.read_at is not null as read, n.created_at as at`;
const from = `notifications n join projects p on p.id = n.project_id left join cases k on k.id = n.case_id left join runs r on r.id = n.run_id left join defects d on d.id = n.defect_id`;

interface News {
  kind: NotificationKind;
  subject: 'case' | 'run' | 'defect';
  id: string;
  projectId: string;
  excerpt?: string;
  count?: number;
  commentId?: string;
}
async function notify(c: Ctx, people: (string | null | undefined)[], n: News) {
  const ids = [...new Set(people)].filter((id) => id && id !== c.actor.userId);
  if (!ids.length) return;
  const found = await c.sql(
    `select m.user_id, s.choices from members m left join notification_settings s on s.user_id = m.user_id where m.user_id = any($1::uuid[]) and m.removed_at is null order by m.user_id`,
    [ids],
  );
  for (const { user_id, choices } of found) {
    const want = withDefaults(choices ?? {})[n.kind],
      email = want.email && !!c.env.mail;
    if (!want.app && !email) continue;
    let emailed: string | null = null;
    // Cases of a run are often assigned one by one. That is one piece of news, so the unread one is replaced.
    if (n.kind === 'assigned' && n.subject === 'run') {
      const old = await c.sql(
        `delete from notifications where user_id = $1 and kind = 'assigned' and run_id = $2 and read_at is null and created_at > now() - interval '1 hour' returning emailed_at`,
        [user_id, n.id],
      );
      emailed = old.find((o) => o.emailed_at)?.emailed_at ?? null;
    }
    await c.sql(
      `insert into notifications (workspace_id, user_id, kind, actor, actor_id, project_id, ${n.subject}_id, comment_id, excerpt, count, in_app, emailed_at, email_due_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, ${email && !emailed ? `now() + ${EMAIL_DELAY}` : 'null'})`,
      [
        c.workspaceId,
        user_id,
        n.kind,
        c.actor.name,
        c.actor.userId,
        n.projectId,
        n.id,
        n.commentId ?? null,
        (n.excerpt ?? '').slice(0, 300),
        n.count ?? 1,
        want.app,
        emailed,
      ],
    );
  }
}

const waiting = (c: Ctx, runId: string, who?: string) =>
  c.sql<{ assignee_id: string; n: number }>(
    `select assignee_id, count(*)::int as n from run_cases where run_id = $1 and assignee_id is not null and status = 'untested' and ($2::uuid is null or assignee_id = $2) group by 1 order by 1`,
    [runId, who ?? null],
  );
/** Turns a recorded change into notifications, in the same transaction, so neither can exist without the other. */
export const onEvent: NonNullable<Module['onEvent']> = async (c, e) => {
  const projectId = e.projectId,
    data = (e.data ?? {}) as Record<string, any>;
  if (!projectId) return;
  if (e.event === 'comment.created' || e.event === 'comment.updated') return commented(c, projectId, data.commentId);

  if (e.event === 'defect.created' || e.event === 'defect.updated' || e.event === 'defect.moved') {
    const [d] = await c.sql(
      `select id, assignee_id, reporter_id, status from defects where project_id = $1 and number = $2`,
      [projectId, data.number],
    );
    if (!d) return;
    const to = { subject: 'defect', id: d.id, projectId } as const,
      given = e.event === 'defect.created' ? data.assigneeId : data.newAssigneeId;
    if (given) await notify(c, [given], { kind: 'assigned', ...to });
    if (e.event === 'defect.moved') {
      const [w] = await c.sql(`select definition from workflows where entity = 'defect'`);
      const label = w?.definition.statuses.find((s: any) => s.key === d.status)?.label ?? d.status;
      await notify(
        c,
        [d.reporter_id, d.assignee_id].filter((x) => x !== given),
        { kind: 'moved', excerpt: `Now ${label}`, ...to },
      );
    }
    return;
  }

  if (!['run.created', 'run.assigned', 'run.finished'].includes(e.event)) return;
  const [r] = await c.sql(
    `select r.id, r.created_by, l.owner_id from runs r left join plans l on l.id = r.plan_id where r.project_id = $1 and r.number = $2`,
    [projectId, data.number],
  );
  if (!r) return;
  const to = { subject: 'run', id: r.id, projectId } as const;
  if (e.event === 'run.finished') {
    const [t] = await c.sql(
        `select count(*) filter (where status = 'passed')::int as passed, count(*) filter (where status = 'failed')::int as failed, count(*) filter (where status = 'blocked')::int as blocked, count(*) filter (where status = 'skipped')::int as skipped, count(*) filter (where status = 'untested')::int as untested from run_cases where run_id = $1`,
        [r.id],
      ),
      excerpt = Object.entries(t)
        .filter(([, n]) => n)
        .map(([s, n]) => `${n} ${s}`)
        .join(', ');
    const testers = await c.sql(
      `select assignee_id as id from run_cases where run_id = $1 and assignee_id is not null union select created_by from results where run_id = $1 and created_by is not null`,
      [r.id],
    );
    const mine = [r.created_by, r.owner_id, ...testers.map((x) => x.id)].filter(Boolean);
    await notify(c, mine, { kind: 'run_finished', excerpt, ...to });
    const others = await c.sql(
      `select user_id from notification_settings where choices ? 'any_run_finished' and user_id <> all($1::uuid[])`,
      [mine],
    );
    return notify(
      c,
      others.map((o) => o.user_id),
      { kind: 'any_run_finished', excerpt, ...to },
    );
  }
  // Someone cleared an assignment, which is not news for anyone.
  if (e.event === 'run.assigned' && !data.assigneeId) return;
  for (const a of await waiting(c, r.id, data.assigneeId ?? undefined))
    await notify(c, [a.assignee_id], { kind: 'assigned', count: a.n, ...to });
};
async function commented(c: Ctx, projectId: string, id: string) {
  const [m] = await c.sql(
    `select id, subject_type, subject_id, body, mentions, edited_at is not null as edited from comments where id = $1`,
    [id],
  );
  if (!m) return;
  const to = { subject: m.subject_type, id: m.subject_id, projectId, commentId: id, excerpt: m.body } as const;
  const named: string[] = m.mentions.map((x: any) => x.id);
  // An edit is only news for people it adds.
  const had = m.edited ? await c.sql(`select user_id from notifications where comment_id = $1`, [id]) : [];
  await notify(
    c,
    named.filter((u) => !had.some((h) => h.user_id === u)),
    { kind: 'mentioned', ...to },
  );
  if (m.edited) return;
  const owners = {
    case: `select created_by as id from cases where id = $1`,
    run: `select created_by as id from runs where id = $1 union select assignee_id from run_cases where run_id = $1`,
    defect: `select reporter_id as id from defects where id = $1 union select assignee_id from defects where id = $1`,
  }[m.subject_type as 'case' | 'run' | 'defect'];
  const involved = await c.sql(`${owners} union select created_by from comments where subject_id = $1`, [m.subject_id]);
  await notify(
    c,
    involved.map((x) => x.id).filter((u) => !named.includes(u)),
    { kind: 'commented', ...to },
  );
}

const me = (c: Ctx) => {
  if (!c.actor.userId)
    throw new ApiError(403, 'not_allowed', 'An API token has no notifications. Sign in as a person.');
  return c.actor.userId;
};
const choice = z.object({ app: z.boolean(), email: z.boolean() });
const settings = async (c: Ctx, user: string) => {
  const [s] = await c.sql(`select choices from notification_settings where user_id = $1`, [user]);
  return { choices: withDefaults(s?.choices), email: !!c.env.mail };
};

export const notificationEndpoints: Endpoint[] = [
  endpoint({
    method: 'get',
    path: '/notifications',
    tag: 'Notifications',
    summary: 'List your notifications, newest first',
    perm: 'view',
    query: z.object({
      unread: z.enum(['true', 'false']).optional(),
      before: z.coerce.number().int().optional().describe('Older than the notification with this ID'),
      limit: z.coerce.number().int().min(1).max(100).default(30),
    }),
    async handle(c) {
      return c.sql(
        `select ${cols} from ${from} where n.user_id = $1 and n.in_app and ($2 or n.read_at is null) and ($3::bigint is null or n.id < $3) order by n.id desc limit $4`,
        [me(c), c.query.unread !== 'true', c.query.before ?? null, c.query.limit],
      );
    },
  }),
  endpoint({
    method: 'get',
    path: '/notifications/count',
    tag: 'Notifications',
    summary: 'Count your unread notifications',
    perm: 'view',
    async handle(c) {
      if (!c.actor.userId) return { unread: 0 };
      return (
        await c.sql(
          `select count(*)::int as unread from notifications where user_id = $1 and in_app and read_at is null`,
          [c.actor.userId],
        )
      )[0];
    },
  }),
  endpoint({
    method: 'post',
    path: '/notifications/read',
    tag: 'Notifications',
    summary: 'Mark notifications as read or unread',
    perm: 'view',
    body: z.object({
      ids: z.array(z.number().int()).max(500).optional().describe('Leave out for all of them'),
      read: z.boolean().default(true),
    }),
    async handle(c) {
      const user = me(c),
        { ids, read } = c.body;
      if (!ids && !read) throw new ApiError(422, 'invalid', 'Say which notifications to mark as unread.');
      // Read in the app, so an email about it is no longer needed.
      await c.sql(
        `update notifications set read_at = ${read ? 'coalesce(read_at, now()), email_due_at = null' : 'null'} where user_id = $1 and in_app and ($2::bigint[] is null or id = any($2::bigint[]))${read ? ' and read_at is null' : ''}`,
        [user, ids ?? null],
      );
    },
  }),
  endpoint({
    method: 'get',
    path: '/notification-settings',
    tag: 'Notifications',
    summary: 'Get what you are notified about',
    perm: 'view',
    handle: async (c) => settings(c, me(c)),
  }),
  endpoint({
    method: 'put',
    path: '/notification-settings',
    tag: 'Notifications',
    summary: 'Choose what you are notified about',
    perm: 'view',
    body: z.object({
      choices: z.object(
        Object.fromEntries(NOTIFICATION_KINDS.map((k) => [k.kind, choice])) as Record<NotificationKind, typeof choice>,
      ),
    }),
    async handle(c) {
      const user = me(c);
      await c.sql(
        `insert into notification_settings (workspace_id, user_id, choices) values ($1,$2,$3) on conflict (workspace_id, user_id) do update set choices = excluded.choices`,
        [c.workspaceId, user, JSON.stringify(c.body.choices satisfies NotificationChoices)],
      );
      return settings(c, user);
    },
  }),
  endpoint({
    method: 'post',
    path: '/notification-settings/test-email',
    tag: 'Notifications',
    summary: 'Send yourself an email, to check that email works',
    perm: 'members:write',
    async handle(c) {
      const [u] = await c.sql(`select email from users where id = $1`, [me(c)]);
      if (!u) throw notFound('Your account');
      const mail = c.env.mail;
      if (!mail) throw new ApiError(503, 'no_email', 'This server has no email set up.');
      return async () => {
        try {
          await mail({
            to: u.email,
            subject: 'Email from QORE works',
            text: `You asked QORE for a test email. Everything is set up.\n\n${c.env.publicUrl}`,
            html: `<p>You asked QORE for a test email. Everything is set up.</p>`,
          });
        } catch (e) {
          console.error('Test email:', e);
          throw new ApiError(502, 'email_failed', `The email server refused it: ${(e as Error).message}`);
        }
        return { to: u.email };
      };
    },
  }),
];

// ---- email
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
export function emailFor(list: Notification[], w: { name: string; url: string }) {
  const one = list[0],
    said = (n: Notification) => `${n.actor} ${notificationText(n)}`;
  const items = list.map((n) => ({ ...n, said: said(n), url: w.url + notificationPath(n) })),
    settingsUrl = `${w.url}/settings/notifications`,
    why = `You get this because of your notification choices in ${w.name}.`;
  return {
    // A title can hold a line break or anything else a person typed.
    subject: (list.length === 1 ? `${said(one)}: ${one.title}` : `${list.length} notifications from ${w.name}`)
      .replace(/\s+/g, ' ')
      .slice(0, 200),
    text: [
      ...items.map((n) => [`${n.said}: ${n.title}`, n.excerpt, n.url].filter(Boolean).join('\n')),
      `${why}\nChange them: ${settingsUrl}`,
    ].join('\n\n'),
    html: `<div style="max-width:560px;font:15px/1.5 -apple-system,'Segoe UI',sans-serif;color:#10262a">${items
      .map(
        (n) =>
          `<div style="padding:16px 0;border-bottom:1px solid #dae5e5"><div>${esc(n.said)}</div><a href="${esc(n.url)}" style="color:#0b5d66;font-weight:600">${esc(n.title)}</a>${n.excerpt ? `<div style="margin-top:6px;color:#4f666a;white-space:pre-wrap">${esc(n.excerpt)}</div>` : ''}</div>`,
      )
      .join(
        '',
      )}<p style="font-size:13px;color:#4f666a">${esc(why)} <a href="${esc(settingsUrl)}" style="color:#0b5d66">Change them</a></p></div>`,
  };
}
/** Sends what is due, as one email per person and workspace. */
export async function sendEmails(env: Env) {
  if (!env.mail) return;
  const all = <T>(fn: (sql: Sql) => Promise<T>) => env.db.tx(fn);
  // Each try pushes the next one back first, so a server that stops half way does not lose the email.
  const due = await all((sql) =>
    sql(
      `update notifications set email_tries = email_tries + 1, email_due_at = case when email_tries + 1 >= ${EMAIL_TRIES} then null else now() + interval '2 minutes' * power(3, email_tries) end
       where (workspace_id, id) in (select workspace_id, id from notifications where email_due_at <= now() order by email_due_at limit 200 for update skip locked)
       returning workspace_id, user_id, id, created_at > now() - interval '1 day' as fresh`,
    ),
  );
  type Group = { workspace: string; user: string; ids: number[]; all: number[] };
  const groups = new Map<string, Group>();
  for (const d of due) {
    const key = `${d.workspace_id} ${d.user_id}`,
      g: Group = groups.get(key) ?? { workspace: d.workspace_id, user: d.user_id, ids: [], all: [] };
    groups.set(key, g);
    g.all.push(d.id);
    // Email that was held back for a day, by a server without email for example, is no longer news.
    if (d.fresh) g.ids.push(d.id);
  }
  for (const g of groups.values()) {
    const [who] = await all((sql) =>
      sql(
        `select u.email, w.name, w.slug from members m join users u on u.id = m.user_id join workspaces w on w.id = m.workspace_id where m.workspace_id = $1 and m.user_id = $2 and m.removed_at is null`,
        [g.workspace, g.user],
      ),
    );
    const list = await all((sql) =>
      sql<Notification>(
        `select ${cols} from ${from} where n.workspace_id = $1 and n.id = any($2::bigint[]) and n.read_at is null order by n.id`,
        [g.workspace, g.ids],
      ),
    );
    if (who && list.length)
      try {
        await env.mail({
          to: who.email,
          ...emailFor(list, { name: who.name, url: `${env.publicUrl}/w/${who.slug}` }),
        });
      } catch (e) {
        console.error('Sending a notification email:', (e as Error).message);
        continue;
      }
    await all((sql) =>
      sql(
        `update notifications set email_due_at = null, emailed_at = case when $3 then now() end where workspace_id = $1 and id = any($2::bigint[])`,
        [g.workspace, g.all, !!who && list.length > 0],
      ),
    );
  }
}
export const dropOld = (env: Env) =>
  env.db.tx(async (sql) => {
    await sql(
      `delete from notifications where created_at < now() - interval '90 days' and (read_at is not null or not in_app)`,
    );
    await sql(`delete from notifications where created_at < now() - interval '1 year'`);
  });
