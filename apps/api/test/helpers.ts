import { PGlite } from '@electric-sql/pglite';
import { proofOf } from '../src/auth.ts';
import { createApp, type App } from '../src/app.ts';
import type { Database } from '../src/db/database.ts';
import { connect } from '../src/db/pg.ts';
import { pgliteParsers, wrapPglite } from '../src/db/pglite.ts';
import { migrate } from '../src/db/migrate.ts';
import type { Env } from '../src/kernel.ts';

/** Tests run on PGlite by default. Set TEST_DATABASE_URL to an empty database to run them on a real server. */
export async function testDb(): Promise<Database> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const db = wrapPglite(await PGlite.create({ parsers: pgliteParsers }));
    await migrate(db);
    return db;
  }
  const admin = connect(url, 1),
    name = `qore_test_${crypto.randomUUID().slice(0, 8)}`;
  await admin.exec(`create database ${name}`);
  await admin.close();
  const u = new URL(url);
  u.pathname = `/${name}`;
  const db = connect(u.href);
  await migrate(db);
  return db;
}
const envs = new WeakMap<App, Env>();
export async function testApp(over: Partial<Env> = {}) {
  const db = over.db ?? (await testDb());
  const env: Env = {
    db,
    secret: 'test-secret-test-secret-test-secret',
    publicUrl: 'http://qore.test',
    fetch: async () => {
      throw new Error('no network in tests');
    },
    secureCookies: false,
    allowSignup: true,
    ...over,
  };
  const app = await createApp(env);
  envs.set(app, env);
  return { app, env, db };
}
/** Runs a check again and again until it stops throwing, for things that happen a moment later. */
export async function eventually(check: () => unknown, ms = 5000) {
  for (const end = Date.now() + ms; ; await Bun.sleep(50))
    try {
      return void (await check());
    } catch (e) {
      if (Date.now() > end) throw e;
    }
}
export interface Client {
  (method: string, path: string, body?: unknown): Promise<{ status: number; data: any }>;
  token: string;
}
export function client(app: App, token: string, workspace?: string): Client {
  const call = async (method: string, path: string, body?: unknown) => {
    const raw = body instanceof FormData;
    const r = await app.request(`/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(workspace && { 'x-qore-workspace': workspace }),
        ...(body && !raw ? { 'content-type': 'application/json' } : {}),
      },
      body: raw ? body : body ? JSON.stringify(body) : undefined,
    });
    const t = await r.text();
    return { status: r.status, data: t ? JSON.parse(t) : undefined };
  };
  return Object.assign(call, { token });
}
export async function signUp(app: App, name: string, extra: Record<string, unknown> = { workspaceName: `${name} Co` }) {
  const email = `${name.toLowerCase()}@example.com`;
  const env = envs.get(app);
  // Where the server sends mail, a new address has to be confirmed first.
  const confirm = env?.mail && (await env.db.tx((sql) => proofOf(sql, email)));
  const r = await app.request('/api/v1/auth/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: env?.publicUrl ?? 'http://qore.test' },
    body: JSON.stringify({ name, email, password: 'correct horse battery', confirm, ...extra }),
  });
  const data = (await r.json()) as any;
  if (r.status !== 201) throw new Error(JSON.stringify(data));
  const token = /qore_session=([^;]+)/.exec(r.headers.get('set-cookie')!)![1];
  return { token, me: data, id: data.user.id as string, email, as: client(app, token, data.workspaces[0]?.slug) };
}
/** A project with two suites and three cases. */
export async function seed(as: Client, key = 'SHOP') {
  await as('POST', '/projects', { name: 'Shop', key });
  const a = (await as('POST', `/projects/${key}/suites`, { name: 'Checkout' })).data,
    b = (await as('POST', `/projects/${key}/suites`, { name: 'Cart' })).data;
  const cases = [];
  for (const [title, suiteId] of [
    ['Pay with a saved card', a.id],
    ['Card declined shows a reason', a.id],
    ['Add an item', b.id],
  ])
    cases.push(
      (
        await as('POST', `/projects/${key}/cases`, {
          title,
          suiteId,
          steps: [{ action: 'Do it', expected: 'It works' }],
        })
      ).data,
    );
  return { suites: [a, b], cases };
}
