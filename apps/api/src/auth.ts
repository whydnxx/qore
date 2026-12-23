import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { readBody } from './body.ts';
import type { Sql } from './db/database.ts';
import { forget, tally, throttle } from './throttle.ts';
import { ApiError, LIVE_CHANNEL, conflict, invalid, live, notFound, type Actor, type Env } from './kernel.ts';
import { hashPassword, randomToken, sha256, verifyPassword } from './crypto.ts';
import { DEFAULT_WORKFLOWS } from '@qore/shared/workflows';
import type { Me } from '@qore/shared/types';

const COOKIE = 'qore_session',
  DAYS = 30;
const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter an email address, like name@example.com.'))
  .pipe(z.string().max(254));
const password = z.string().min(10, 'Use at least 10 characters.').max(200);
const name = z.string().trim().min(1, 'Enter your name.').max(100);
const workspaceName = z.string().trim().min(1, 'Name your workspace.').max(80);

export async function parse<T extends z.ZodType>(schema: T, value: unknown): Promise<z.output<T>> {
  const r = await schema.safeParseAsync(value);
  if (r.success) return r.data;
  const fields: Record<string, string> = {};
  for (const i of r.error.issues) fields[i.path.join('.') || 'body'] ??= i.message;
  throw invalid(Object.values(fields)[0] ?? 'Check the request.', fields);
}
/** The limit is for people who are not signed in yet: a name, an address and a password are small. */
export const readJson = (c: Context, max = 64 * 1024) =>
  readBody<unknown>(c.req.raw, (b) => b.json(), {
    max,
    ms: 60_000,
    tooLarge: new ApiError(413, 'too_large', 'That request is too large.'),
    unreadable: new ApiError(400, 'bad_json', 'The request body is not valid JSON.'),
  });

export async function createWorkspace(sql: Sql, userId: string, wsName: string) {
  const base =
    wsName
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'workspace';
  const taken = new Set(
    (await sql(`select slug from workspaces where slug = $1 or slug like $1 || '-%'`, [base])).map((r) => r.slug),
  );
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  const [w] = await sql(`insert into workspaces (slug, name) values ($1, $2) returning id, slug`, [slug, wsName]);
  await sql(`insert into members (workspace_id, user_id, role) values ($1, $2, 'owner')`, [w.id, userId]);
  for (const [entity, def] of Object.entries(DEFAULT_WORKFLOWS))
    await sql(`insert into workflows (workspace_id, entity, definition) values ($1, $2, $3)`, [
      w.id,
      entity,
      JSON.stringify(def),
    ]);
  return w as { id: string; slug: string };
}

const bearer = (c: Context) => c.req.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];

/** A browser sends the cookie by itself, so a changing request must also prove it came from our own page. */
function checkOrigin(c: Context, env: Env) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return;
  const origin = c.req.header('origin');
  if (origin && (origin === new URL(env.publicUrl).origin || new URL(origin).host === c.req.header('host'))) return;
  throw new ApiError(403, 'bad_origin', 'This request did not come from QORE.');
}

async function sessionUser(c: Context, env: Env) {
  const token = bearer(c) ?? getCookie(c, COOKIE);
  if (!token) return null;
  if (!bearer(c)) checkOrigin(c, env);
  const hash = await sha256(token);
  const [u] = await env.db.tx((sql) =>
    sql(
      `select u.id, u.name, u.email from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now()`,
      [hash],
    ),
  );
  return (u as Me['user']) ?? null;
}
/** Makes a one-time link for choosing a new password. Only a mail to the owner, or whoever runs the server, may carry it. */
export async function passwordResetLink(sql: Sql, publicUrl: string, userId: string) {
  const token = randomToken();
  await sql(`delete from password_resets where user_id = $1 or expires_at < now()`, [userId]);
  await sql(
    `insert into password_resets (token_hash, user_id, expires_at) values ($1, $2, now() + interval '1 hour')`,
    [await sha256(token), userId],
  );
  return `${publicUrl}/reset/${token}`;
}
/** Makes a token that shows an address is someone's own. Only a mail to that address may carry it. */
export async function proofOf(sql: Sql, email: string, days = 1) {
  const token = randomToken();
  await sql(`delete from signups where expires_at < now()`);
  await sql(`insert into signups (token_hash, email, expires_at) values ($1, $2, now() + $3 * interval '1 day')`, [
    await sha256(token),
    email,
    days,
  ]);
  return token;
}
const signIn = new ApiError(401, 'signed_out', 'Sign in to continue.');

export async function resolveActor(c: Context, env: Env): Promise<{ workspaceId: string; actor: Actor }> {
  const token = bearer(c);
  if (token?.startsWith('qore_')) {
    const hash = await sha256(token);
    const [t] = await env.db.tx(async (sql) => {
      const rows = await sql(
        `select t.id, t.workspace_id, t.name, t.role, t.created_by, t.last_used_at from api_tokens t where t.token_hash = $1`,
        [hash],
      );
      // Once a minute is enough to answer "is anything still using this?", and spares a write per request.
      if (rows[0] && (!rows[0].last_used_at || Date.now() - Date.parse(rows[0].last_used_at) > 60_000))
        await sql(`update api_tokens set last_used_at = now() where workspace_id = $1 and id = $2`, [
          rows[0].workspace_id,
          rows[0].id,
        ]);
      return rows;
    });
    if (!t) throw new ApiError(401, 'bad_token', 'That API token is not valid.');
    return {
      workspaceId: t.workspace_id,
      actor: { userId: null, name: t.name, role: t.role, via: t.name, token: { id: t.id, madeBy: t.created_by } },
    };
  }
  const user = await sessionUser(c, env);
  if (!user) throw signIn;
  const slug = c.req.header('x-qore-workspace') ?? '';
  const rows = await env.db.tx((sql) =>
    sql(
      `select w.id, w.slug, m.role from members m join workspaces w on w.id = m.workspace_id where m.user_id = $1 and m.removed_at is null`,
      [user.id],
    ),
  );
  const w = slug ? rows.find((r) => r.slug === slug) : rows.length === 1 ? rows[0] : undefined;
  if (!w)
    throw slug
      ? notFound('That workspace')
      : new ApiError(400, 'workspace_required', 'Name the workspace in the X-Qore-Workspace header.');
  return { workspaceId: w.id, actor: { userId: user.id, name: user.name, role: w.role, via: null } };
}

const SLOW_AFTER = 100;
let hashing = 0;
/** A password takes a lot of work to check on purpose, so only so many may wait for it at once. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (hashing >= 40) throw new ApiError(503, 'busy', 'Many people are signing in right now. Try again in a moment.');
  hashing++;
  try {
    return await work();
  } finally {
    hashing--;
  }
}

export function authRoutes(env: Env) {
  const app = new Hono();
  const start = async (c: Context, sql: Sql, userId: string) => {
    const token = randomToken();
    await sql(
      `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + interval '${DAYS} days')`,
      [await sha256(token), userId],
    );
    await sql(`delete from sessions where user_id = $1 and expires_at < now()`, [userId]);
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: env.secureCookies,
      path: '/',
      maxAge: DAYS * 86400,
    });
  };
  /** The sign-in counters: one for this address and account, and one for the account from anywhere. */
  const counters = (c: Context, email: string) => {
    const from = env.client?.(c.req.raw);
    return { from, here: `login ${from?.ip ?? ''} ${email}`, anywhere: `login ${email}` };
  };
  const findInvite = async (sql: Sql, token: string, email: string) => {
    const [i] = await sql(
      `select workspace_id, id, email, role from invites where token_hash = $1 and expires_at > now() for update`,
      [await sha256(token)],
    );
    if (!i)
      throw new ApiError(410, 'invite_expired', 'This invitation has expired or was already used. Ask for a new one.');
    if (i.email !== email)
      throw new ApiError(403, 'wrong_email', `This invitation is for ${i.email}. Sign in with that address.`);
    return i;
  };
  const joinByInvite = async (sql: Sql, token: string, user: Me['user']) => {
    const i = await findInvite(sql, token, user.email);
    await sql(
      `insert into members (workspace_id, user_id, role) values ($1, $2, $3) on conflict (workspace_id, user_id) do update set role = case when members.removed_at is null then members.role else excluded.role end, removed_at = null`,
      [i.workspace_id, user.id, i.role],
    );
    await sql(`delete from invites where workspace_id = $1 and id = $2`, [i.workspace_id, i.id]);
    await sql(
      `insert into activity (workspace_id, actor_id, actor, event, summary, subject_type, subject_ref) values ($1, $2, $3, 'member.joined', 'joined the workspace', 'member', $4)`,
      [i.workspace_id, user.id, user.name, user.id],
    );
    await sql(`select pg_notify($1, $2)`, [
      LIVE_CHANNEL,
      live(i.workspace_id, { type: 'member.joined', ref: user.id, actorId: user.id }),
    ]);
  };
  const me = async (user: Me['user']): Promise<Me> => ({
    user,
    workspaces: (await env.db.tx((sql) =>
      sql(
        `select w.id, w.slug, w.name, m.role from members m join workspaces w on w.id = m.workspace_id where m.user_id = $1 and m.removed_at is null order by m.joined_at`,
        [user.id],
      ),
    )) as Me['workspaces'],
  });

  const closed = new ApiError(403, 'signup_closed', 'This server only accepts people who were invited.');
  const pending = async (token: string) => {
    const [s] = await env.db.tx(async (sql) =>
      sql(`select email from signups where token_hash = $1 and expires_at > now()`, [await sha256(token)]),
    );
    if (!s) throw new ApiError(410, 'signup_expired', 'This link has expired or was already used. Ask for a new one.');
    return s.email as string;
  };
  // Who has an account is told by mail, to the address itself. The answer here is the same, and as fast, either way.
  app.post('/auth/signup/start', async (c) => {
    checkOrigin(c, env);
    const b = await parse(z.object({ email }), await readJson(c));
    if (!env.allowSignup) throw closed;
    const { mail } = env,
      from = env.client?.(c.req.raw);
    if (!mail) return c.json({ mail: false });
    if (from?.own) throttle(`signups ${from.ip}`, 30);
    if (tally(`signup mail ${b.email}`) <= 10)
      void (async () => {
        const link = await env.db.tx(async (sql) => {
          const [u] = await sql(`select 1 from users where email = $1`, [b.email]);
          return u ? null : `${env.publicUrl}/signup/${await proofOf(sql, b.email)}`;
        });
        await mail({
          to: b.email,
          subject: link ? 'Create your QORE workspace' : 'You already have a QORE account',
          text: link
            ? `Open this link within a day to create your QORE workspace:\n\n${link}\n\nIf you did not ask for this, ignore this message.`
            : `Someone asked to create a QORE workspace with this address, but it already has an account. If it was you, sign in:\n\n${env.publicUrl}/login\n\nIf you forgot your password, choose a new one:\n\n${env.publicUrl}/forgot\n\nIf it was not you, ignore this message.`,
        });
      })().catch((e) => console.error('sign-up mail:', (e as Error).message));
    return c.json({ mail: true });
  });
  app.get('/auth/signup/:token', async (c) => c.json({ email: await pending(c.req.param('token')) }));
  app.post('/auth/signup', async (c) => {
    checkOrigin(c, env);
    const b = await parse(
      z.object({
        name,
        email,
        password,
        workspaceName: workspaceName.optional(),
        invite: z.string().optional(),
        confirm: z.string().max(200).optional(),
      }),
      await readJson(c),
    );
    if (!b.invite && !env.allowSignup) throw closed;
    if (!b.invite && !b.workspaceName) throw invalid('Name your workspace.', { workspaceName: 'Name your workspace.' });
    const from = env.client?.(c.req.raw);
    throttle(`signup ${from?.ip ?? ''} ${b.email}`);
    if (from?.own) throttle(`passwords ${from.ip}`, 100);
    // Without mail nobody can show that an address is theirs, so then it is taken as it is.
    if (env.mail && (!b.confirm || (await pending(b.confirm)) !== b.email))
      throw new ApiError(403, 'confirm_email', 'Confirm your email address first.');
    const hash = await inTurn(() => hashPassword(b.password));
    const user = await env.db.tx(async (sql) => {
      // First, so that a made-up invitation can't be used to ask who has an account.
      if (b.invite) await findInvite(sql, b.invite, b.email);
      const [u] = await sql(
        `insert into users (email, name, password_hash) values ($1, $2, $3) on conflict (email) do nothing returning id, name, email`,
        [b.email, b.name, hash],
      );
      if (!u) throw conflict('An account with that email already exists. Sign in instead.');
      await sql(`delete from signups where email = $1`, [b.email]);
      if (b.invite) await joinByInvite(sql, b.invite, u as Me['user']);
      else await createWorkspace(sql, u.id, b.workspaceName!);
      await start(c, sql, u.id);
      return u as Me['user'];
    });
    return c.json(await me(user), 201);
  });

  app.post('/auth/login', async (c) => {
    checkOrigin(c, env);
    const b = await parse(
      z.object({ email, password: z.string().min(1, 'Enter your password.').max(200) }),
      await readJson(c),
    );
    const { from, here, anywhere } = counters(c, b.email);
    throttle(here);
    if (from?.own) throttle(`passwords ${from.ip}`, 100);
    const [u] = await env.db.tx((sql) =>
      sql(`select id, name, email, password_hash from users where email = $1`, [b.email]),
    );
    // Hash even for an unknown address, so timing does not reveal who has an account.
    const ok = await inTurn(async () =>
      u ? verifyPassword(b.password, u.password_hash) : (await hashPassword(b.password), false),
    );
    const wrong = new ApiError(401, 'bad_login', 'That email and password do not match.');
    if (!ok) {
      // Guessing from many addresses gets slower. Refusing instead would let anyone lock the owner out.
      if (tally(anywhere) > SLOW_AFTER) await new Promise((r) => setTimeout(r, 3000));
      throw wrong;
    }
    forget(here);
    await env.db.tx(async (sql) => {
      // The password may have been changed while this one was being checked, to shut out whoever knows it.
      const [same] = await sql(`select 1 from users where id = $1 and password_hash = $2 for update`, [
        u.id,
        u.password_hash,
      ]);
      if (!same) throw wrong;
      await start(c, sql, u.id);
    });
    return c.json(await me({ id: u.id, name: u.name, email: u.email }));
  });

  app.post('/auth/forgot', async (c) => {
    checkOrigin(c, env);
    const b = await parse(z.object({ email }), await readJson(c));
    const { mail } = env;
    // Enough mails already. The answer stays the same, so nobody can use this to keep the owner from getting one.
    if (tally(`forgot ${b.email}`) > 10) return c.json({ mail: !!mail });
    // The answer is the same, and as fast, whether or not the account exists.
    if (mail)
      void (async () => {
        const link = await env.db.tx(async (sql) => {
          const [u] = await sql(`select id from users where email = $1`, [b.email]);
          return u && passwordResetLink(sql, env.publicUrl, u.id);
        });
        if (link)
          await mail({
            to: b.email,
            subject: 'Choose a new QORE password',
            text: `Someone asked for a new password for your QORE account. If it was you, open this link within an hour:\n\n${link}\n\nIf it was not you, ignore this message. Your password stays the same.`,
          });
      })().catch((e) => console.error('password mail:', (e as Error).message));
    return c.json({ mail: !!mail });
  });
  app.post('/auth/reset', async (c) => {
    checkOrigin(c, env);
    const b = await parse(z.object({ token: z.string().max(200), password }), await readJson(c)),
      hash = await sha256(b.token),
      expired = new ApiError(410, 'reset_expired', 'This link has expired or was already used. Ask for a new one.');
    const [open] = await env.db.tx((sql) =>
      sql(`select 1 from password_resets where token_hash = $1 and expires_at > now()`, [hash]),
    );
    if (!open) throw expired;
    const h = await inTurn(() => hashPassword(b.password));
    const user = await env.db.tx(async (sql) => {
      const [u] = await sql(
        `update users u set password_hash = $2 from password_resets r where r.token_hash = $1 and r.expires_at > now() and u.id = r.user_id returning u.id, u.name, u.email`,
        [hash, h],
      );
      if (!u) throw expired;
      await sql(`delete from password_resets where user_id = $1`, [u.id]);
      await sql(`delete from sessions where user_id = $1`, [u.id]);
      await start(c, sql, u.id);
      return u as Me['user'];
    });
    const { here, anywhere } = counters(c, user.email);
    forget(here);
    forget(anywhere);
    return c.json(await me(user));
  });

  app.post('/auth/logout', async (c) => {
    const token = getCookie(c, COOKIE);
    if (token) {
      checkOrigin(c, env);
      const h = await sha256(token);
      await env.db.tx((sql) => sql(`delete from sessions where token_hash = $1`, [h]));
    }
    deleteCookie(c, COOKIE, { path: '/' });
    return c.body(null, 204);
  });

  app.get('/me', async (c) => {
    const u = await sessionUser(c, env);
    if (!u) throw signIn;
    return c.json(await me(u));
  });
  app.patch('/me', async (c) => {
    const u = await sessionUser(c, env);
    if (!u) throw signIn;
    const b = await parse(
      z.object({ name: name.optional(), currentPassword: z.string().optional(), newPassword: password.optional() }),
      await readJson(c),
    );
    if (b.name) await env.db.tx((sql) => sql(`update users set name = $2 where id = $1`, [u.id, b.name]));
    if (b.newPassword) {
      throttle(`password ${u.id}`);
      const [r] = await env.db.tx((sql) => sql(`select password_hash from users where id = $1`, [u.id]));
      if (!(await inTurn(() => verifyPassword(b.currentPassword ?? '', r.password_hash))))
        throw invalid('Your current password is not right.', {
          currentPassword: 'Your current password is not right.',
        });
      const newPassword = b.newPassword,
        h = await inTurn(() => hashPassword(newPassword));
      await env.db.tx(async (sql) => {
        const [same] = await sql(
          `update users set password_hash = $2 where id = $1 and password_hash = $3 returning id`,
          [u.id, h, r.password_hash],
        );
        if (!same) throw signIn;
        await sql(`delete from password_resets where user_id = $1`, [u.id]);
        await sql(`delete from sessions where user_id = $1`, [u.id]);
        await start(c, sql, u.id);
      });
    }
    return c.json(await me({ ...u, name: b.name ?? u.name }));
  });
  app.post('/workspaces', async (c) => {
    const u = await sessionUser(c, env);
    if (!u) throw signIn;
    const b = await parse(z.object({ name: workspaceName }), await readJson(c));
    const w = await env.db.tx((sql) => createWorkspace(sql, u.id, b.name));
    return c.json(w, 201);
  });
  app.get('/invites/:token', async (c) => {
    const h = await sha256(c.req.param('token')),
      proof = await sha256(c.req.query('confirm') ?? '');
    // Whoever sent the invitation has its link too. So only the mail says whether the address has an account.
    const [i] = await env.db.tx((sql) =>
      sql(
        `select i.email, i.role, w.name as workspace,
          case when $2 or exists (select 1 from signups s where s.token_hash = $3 and s.email = i.email and s.expires_at > now())
            then exists (select 1 from users u where u.email = i.email) end as "hasAccount"
        from invites i join workspaces w on w.id = i.workspace_id where i.token_hash = $1 and i.expires_at > now()`,
        [h, !env.mail, proof],
      ),
    );
    if (!i)
      throw new ApiError(410, 'invite_expired', 'This invitation has expired or was already used. Ask for a new one.');
    return c.json(i);
  });
  /** For an invitation link that did not come by mail. Mails the same link with proof that the address is theirs. */
  app.post('/invites/:token/confirm', async (c) => {
    checkOrigin(c, env);
    const token = c.req.param('token'),
      { mail } = env,
      from = env.client?.(c.req.raw);
    if (from?.own) throttle(`signups ${from.ip}`, 30);
    const h = await sha256(token),
      [i] = await env.db.tx((sql) =>
        sql(`select email from invites where token_hash = $1 and expires_at > now()`, [h]),
      );
    if (!i)
      throw new ApiError(410, 'invite_expired', 'This invitation has expired or was already used. Ask for a new one.');
    if (mail && tally(`signup mail ${i.email}`) <= 10)
      void (async () => {
        const proof = await env.db.tx((sql) => proofOf(sql, i.email));
        await mail({
          to: i.email,
          subject: 'Continue with your QORE invitation',
          text: `Open this link within a day to accept your invitation to QORE:\n\n${env.publicUrl}/invite/${token}/${proof}\n\nIf you did not ask for this, ignore this message.`,
        });
      })().catch((e) => console.error('invitation mail:', (e as Error).message));
    return c.json({ mail: !!mail });
  });
  app.post('/invites/:token/accept', async (c) => {
    const u = await sessionUser(c, env);
    if (!u) throw signIn;
    await env.db.tx((sql) => joinByInvite(sql, c.req.param('token'), u));
    return c.json(await me(u));
  });
  return app;
}
