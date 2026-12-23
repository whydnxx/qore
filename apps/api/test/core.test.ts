import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { client, seed, signUp, testApp, type Client, eventually } from './helpers.ts';
import { inWorkspace } from '../src/db/database.ts';

let t: Awaited<ReturnType<typeof testApp>>,
  ana: Awaited<ReturnType<typeof signUp>>,
  s: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => {
  t = await testApp();
  ana = await signUp(t.app, 'Ana');
  s = await seed(ana.as);
}, 60_000);
afterAll(() => t.db.close());

async function join(name: string, role: string) {
  const { data } = await ana.as('POST', '/invites', { email: `${name.toLowerCase()}@example.com`, role });
  return signUp(t.app, name, { invite: data.url.split('/').pop() });
}

it('tells anyone where the source code is', async () => {
  const about = async (env = {}) => {
    const x = await testApp(env);
    const r = await x.app.request('/api/v1/about');
    await x.db.close();
    return [r.status, await r.json()];
  };
  expect(await about()).toEqual([200, { sourceUrl: null }]);
  expect(await about({ sourceUrl: 'https://git.example/qore' })).toEqual([
    200,
    { sourceUrl: 'https://git.example/qore' },
  ]);
});

describe('accounts', () => {
  it('refuses a wrong password and an unknown address the same way', async () => {
    const login = (email: string, password: string) =>
      t.app.request('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://qore.test' },
        body: JSON.stringify({ email, password }),
      });
    const [a, b] = [await login(ana.email, 'nope nope nope'), await login('nobody@example.com', 'nope nope nope')];
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(await a.json()).toEqual(await b.json());
    expect((await login(ana.email, 'correct horse battery')).status).toBe(200);
  });
  it('blocks a cookie request from another site', async () => {
    const r = await t.app.request('/api/v1/projects', {
      method: 'POST',
      headers: {
        cookie: `qore_session=${ana.token}`,
        origin: 'https://evil.example',
        'content-type': 'application/json',
        'x-qore-workspace': 'ana-co',
      },
      body: '{"name":"x","key":"XX"}',
    });
    expect(r.status).toBe(403);
    expect((await t.app.request('/api/v1/projects', { headers: { cookie: `qore_session=${ana.token}` } })).status).toBe(
      200,
    );
  });
  it('an invitation works once, and only for its address', async () => {
    const { data } = await ana.as('POST', '/invites', { email: 'ivy@example.com', role: 'tester' }),
      invite = data.url.split('/').pop();
    await expect(signUp(t.app, 'Mallory', { invite })).rejects.toThrow(/ivy@example.com/);
    expect((await signUp(t.app, 'Ivy', { invite })).me.workspaces[0].role).toBe('tester');
    await expect(signUp(t.app, 'Ivan', { invite })).rejects.toThrow(/expired/);
  });
});

describe('workspaces are isolated', () => {
  let eve: Awaited<ReturnType<typeof signUp>>;
  beforeAll(async () => {
    eve = await signUp(t.app, 'Eve');
  });
  it('through the API', async () => {
    expect((await eve.as('GET', '/projects')).data).toEqual([]);
    for (const p of ['/projects/SHOP', '/projects/SHOP/cases', '/projects/SHOP/cases/1', '/projects/SHOP/overview'])
      expect((await eve.as('GET', p)).status).toBe(404);
    expect((await client(t.app, eve.token, 'ana-co')('GET', '/projects')).status).toBe(404);
    expect((await eve.as('GET', '/members')).data.map((m: any) => m.name)).toEqual(['Eve']);
    expect((await eve.as('GET', '/activity')).data).toEqual([]);
  });
  it('when an id from another workspace is passed in', async () => {
    await eve.as('POST', '/projects', { name: 'Mine', key: 'EVE' });
    expect((await eve.as('POST', '/projects/EVE/cases', { title: 'x', suiteId: s.suites[0].id })).status).toBe(422);
    expect((await eve.as('POST', '/projects/EVE/runs', { name: 'x', caseIds: [s.cases[0].id] })).status).toBe(422);
    expect((await eve.as('POST', '/projects/EVE/plans', { name: 'x', caseIds: [s.cases[0].id] })).status).toBe(422);
    expect((await eve.as('POST', '/projects/EVE/defects', { title: 'x', assigneeId: ana.id })).status).toBe(422);
  });
  it('in the database itself, for every tenant table', async () => {
    const [a, e] = [ana.me.workspaces[0].id, eve.me.workspaces[0].id];
    const tables = await t.db.tx((sql) =>
      sql(
        `select c.relname as name, c.relrowsecurity as rls from pg_class c join pg_attribute x on x.attrelid = c.oid and x.attname = 'workspace_id' where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace`,
      ),
    );
    expect(tables.length).toBeGreaterThan(14);
    expect(tables.filter((x) => !x.rls)).toEqual([]);
    for (const { name } of tables)
      expect(
        (await inWorkspace(t.db, e, (sql) => sql(`select 1 from ${name} where workspace_id = $1`, [a]))).length,
        name,
      ).toBe(0);
    await expect(
      inWorkspace(t.db, e, (sql) => sql(`insert into projects (workspace_id, key, name) values ($1, 'BAD', 'x')`, [a])),
    ).rejects.toThrow(/row-level security/);
    await expect(inWorkspace(t.db, e, (sql) => sql(`select password_hash from users`))).rejects.toThrow(
      /permission denied/,
    );
    await expect(inWorkspace(t.db, e, (sql) => sql(`select * from sessions`))).rejects.toThrow(/permission denied/);
    expect((await inWorkspace(t.db, e, (sql) => sql(`select name from users`))).map((u) => u.name)).toEqual(['Eve']);
  });
});

describe('roles', () => {
  it('limit what each person can do', async () => {
    const [tess, vic] = [await join('Tess', 'tester'), await join('Vic', 'viewer')];
    expect((await vic.as('GET', '/projects/SHOP/cases')).data.total).toBe(3);
    expect((await vic.as('POST', '/projects/SHOP/defects', { title: 'x' })).status).toBe(403);
    expect((await tess.as('POST', '/projects/SHOP/cases', { title: 'x' })).status).toBe(403);
    expect((await tess.as('GET', '/tokens')).status).toBe(403);
    expect((await tess.as('PATCH', `/members/${tess.id}`, { role: 'owner' })).status).toBe(403);
  });
  it('an admin cannot make or remove an owner, and the last owner stays', async () => {
    const adam = await join('Adam', 'admin');
    expect((await adam.as('PATCH', `/members/${adam.id}`, { role: 'owner' })).status).toBe(403);
    expect((await adam.as('DELETE', `/members/${ana.id}`)).status).toBe(403);
    expect((await ana.as('PATCH', `/members/${ana.id}`, { role: 'viewer' })).status).toBe(409);
    expect((await ana.as('DELETE', `/members/${adam.id}`)).status).toBe(204);
    expect((await adam.as('GET', '/projects')).status).toBe(404);
  });
});

describe('test cases', () => {
  it('keeps versions, refuses a stale edit, and restores', async () => {
    const v = s.cases[0].version;
    const e = await ana.as('PATCH', '/projects/SHOP/cases/1', { title: 'Pay with a stored card', version: v });
    expect(e.data.version).toBe(v + 1);
    expect((await ana.as('PATCH', '/projects/SHOP/cases/1', { title: 'Mine', version: v })).status).toBe(409);
    expect((await ana.as('PATCH', '/projects/SHOP/cases/1', { title: 'Pay with a stored card' })).data.version).toBe(
      v + 1,
    );
    expect((await ana.as('GET', '/projects/SHOP/cases/1/versions')).data[0]).toMatchObject({
      changed: ['title'],
      by: { name: 'Ana' },
    });
    expect((await ana.as('POST', `/projects/SHOP/cases/1/versions/${v}/restore`)).data.title).toBe(
      'Pay with a saved card',
    );
  });
  it('searches by title, id and wildcard characters literally', async () => {
    const q = async (x: string) =>
      (await ana.as('GET', `/projects/SHOP/cases?q=${encodeURIComponent(x)}`)).data.items.map((c: any) => c.number);
    expect(await q('declined')).toEqual([2]);
    expect(await q('SHOP-3')).toEqual([3]);
    expect(await q('%')).toEqual([]);
  });
  it('follows the workflow, and the workflow can be changed', async () => {
    expect((await ana.as('PATCH', '/projects/SHOP/cases/1', { status: 'retired' })).data.error.message).toMatch(
      /Draft to become Retired/,
    );
    const { case: wf } = (await ana.as('GET', '/workflows')).data;
    wf.transitions.draft.push('retired');
    expect((await ana.as('PUT', '/workflows/case', wf)).status).toBe(200);
    expect((await ana.as('GET', '/workflows/counts')).data).toMatchObject({ case: { draft: expect.any(Number) } });
    expect((await ana.as('PATCH', '/projects/SHOP/cases/1', { status: 'retired' })).status).toBe(200);
    expect((await ana.as('PATCH', '/projects/SHOP/cases/1', { status: 'draft' })).status).toBe(200);
    expect(
      (await ana.as('PUT', '/workflows/case', { ...wf, statuses: wf.statuses.filter((x: any) => x.key !== 'draft') }))
        .data.error.message,
    ).toMatch(/still in "draft"/);
  });
  it('a suite cannot go inside itself, and deleting one keeps its cases', async () => {
    const a = (await ana.as('POST', '/projects/SHOP/suites', { name: 'A' })).data,
      b = (await ana.as('POST', '/projects/SHOP/suites', { name: 'B', parentId: a.id })).data;
    expect((await ana.as('PATCH', `/projects/SHOP/suites/${a.id}`, { parentId: b.id })).status).toBe(422);
    const k = (await ana.as('POST', '/projects/SHOP/cases', { title: 'Nested', suiteId: b.id })).data;
    expect((await ana.as('GET', `/projects/SHOP/cases?suite=${a.id}`)).data.total).toBe(1);
    await ana.as('DELETE', `/projects/SHOP/suites/${a.id}`);
    expect((await ana.as('GET', `/projects/SHOP/cases/${k.number}`)).data.suiteId).toBeNull();
    await ana.as('DELETE', `/projects/SHOP/cases/${k.number}`);
  });
});

describe('from plan to defect', () => {
  it('runs a plan, records results, logs a defect and reports it', async () => {
    const plan = (await ana.as('POST', '/projects/SHOP/plans', { name: 'Smoke', caseIds: s.cases.map((c) => c.id) }))
      .data;
    const run = (
      await ana.as('POST', '/projects/SHOP/runs', { name: 'Release', planId: plan.id, environment: 'staging' })
    ).data;
    expect(run).toMatchObject({ strip: 'uu|u', counts: { untested: 3, total: 3 } });
    const rec = (results: any[]) => ana.as('POST', `/projects/SHOP/runs/${run.number}/results`, { results });
    await rec([{ case: 1, status: 'passed' }]);
    expect((await rec([{ case: 2, status: 'failed', comment: 'No reason shown' }])).data.strip).toBe('pf|u');
    expect((await rec([{ case: 99, status: 'passed' }])).status).toBe(422);
    const d = (
      await ana.as('POST', '/projects/SHOP/defects', {
        title: 'Reason missing',
        caseNumber: 2,
        runNumber: run.number,
        severity: 'critical',
      })
    ).data;
    expect(d).toMatchObject({ caseNumber: 2, runNumber: run.number, status: 'new', reporter: { name: 'Ana' } });
    const full = (await ana.as('GET', `/projects/SHOP/runs/${run.number}`)).data;
    expect(full.cases[1]).toMatchObject({
      status: 'failed',
      comment: 'No reason shown',
      defects: [d.number],
      suite: 'Checkout',
    });
    await ana.as('PATCH', '/projects/SHOP/cases/2', { title: 'Renamed later' });
    expect((await ana.as('GET', `/projects/SHOP/runs/${run.number}`)).data.cases[1].title).toBe(
      'Card declined shows a reason',
    );
    expect((await ana.as('GET', '/projects/SHOP/overview')).data).toMatchObject({
      openDefects: 1,
      failing: [{ number: 2, failures: 1, strip: 'f' }],
      trend: [{ passRate: 50 }],
      suites: [{ name: 'Checkout', counts: { failed: 1 } }, { name: 'Cart' }],
    });
    await rec([{ case: 2, status: 'passed' }]);
    expect(
      (await ana.as('GET', `/projects/SHOP/runs/${run.number}/cases/2/results`)).data.map((r: any) => r.status),
    ).toEqual(['passed', 'failed']);
    await ana.as('PATCH', `/projects/SHOP/runs/${run.number}`, { status: 'finished' });
    expect((await rec([{ case: 1, status: 'failed' }])).status).toBe(409);
    expect((await ana.as('GET', '/projects/SHOP/plans')).data[0].latestRun.number).toBe(run.number);
  });
  it('numbers stay unique when many are created at once', async () => {
    const made = await Promise.all(
      Array.from({ length: 12 }, (_, i) => ana.as('POST', '/projects/SHOP/defects', { title: `Bug ${i}` })),
    );
    expect(new Set(made.map((m) => m.data.number)).size).toBe(12);
  });
});

describe('automation', () => {
  const xml = `<?xml version="1.0"?><testsuites><testsuite name="checkout.spec.ts"><testcase classname="checkout" name="SHOP-1 pays" time="1.25"/><testcase classname="checkout" name="new one"><failure message="expected 2">stack</failure></testcase><testcase classname="checkout" name="new one"/><testcase classname="cart" name="later"><skipped/></testcase></testsuite></testsuites>`;
  let ci: Client;
  beforeAll(async () => {
    const { data } = await ana.as('POST', '/tokens', { name: 'CI', role: 'tester' });
    ci = client(t.app, data.token);
  });
  const send = (x: string, extra: Record<string, string> = {}) => {
    const f = new FormData();
    f.append('file', new Blob([x]), 'r.xml');
    for (const [k, v] of Object.entries(extra)) f.append(k, v);
    return ci('POST', '/projects/SHOP/import/junit', f);
  };
  it('imports a JUnit report with an API token', async () => {
    const r = await send(xml, { run: 'Nightly' });
    expect(r.data).toMatchObject({
      results: 3,
      casesCreated: 2,
      unmatched: 0,
      run: { name: 'Nightly', source: 'ci', status: 'finished', counts: { passed: 1, failed: 1, skipped: 1 } },
    });
    expect((await send(xml)).data).toMatchObject({ results: 3, casesCreated: 0 });
    expect((await ana.as('GET', '/activity?limit=1')).data[0]).toMatchObject({ actor: 'CI', actorId: null });
  });
  it('explains a bad report', async () => {
    expect((await send('hello')).status).toBe(422);
    expect((await send('<a/>')).data.error.message).toMatch(/not a JUnit report/);
    expect((await send('<!DOCTYPE x [<!ENTITY a "b">]><testsuite/>')).status).toBe(422);
  });
  it('stops working when revoked, and cannot make more tokens', async () => {
    const admin = (await ana.as('POST', '/tokens', { name: 'Admin bot', role: 'admin' })).data;
    expect((await client(t.app, admin.token)('POST', '/tokens', { name: 'x', role: 'admin' })).status).toBe(403);
    await ana.as('DELETE', `/tokens/${admin.id}`);
    expect((await client(t.app, admin.token)('GET', '/projects')).status).toBe(401);
  });
});

it('sends live updates to the right workspace only', async () => {
  const other = await signUp(t.app, 'Olive');
  const open = async (as: Client, slug: string) => {
    const ac = new AbortController();
    const r = await t.app.request('/api/v1/events', {
      headers: { authorization: `Bearer ${as.token}`, 'x-qore-workspace': slug },
      signal: ac.signal,
    });
    const rd = r.body!.getReader();
    let buf = '';
    (async () => {
      for (;;) {
        const { value, done } = await rd.read();
        if (done) return;
        buf += new TextDecoder().decode(value);
      }
    })().catch(() => {});
    return { text: () => buf, stop: () => rd.cancel() };
  };
  const [mine, theirs] = [await open(ana.as, 'ana-co'), await open(other.as, 'olive-co')];
  await ana.as('POST', '/projects/SHOP/comments/case/1', { body: 'Hello' });
  await eventually(async () => expect(await mine.text()).toContain('comment.created'));
  expect(theirs.text()).not.toContain('comment.created');
  await mine.stop();
  await theirs.stop();
});

it('describes itself with OpenAPI', async () => {
  const d = (await (await t.app.request('/api/v1/openapi.json')).json()) as any;
  expect(Object.keys(d.paths).length).toBeGreaterThan(30);
  expect(d.paths['/projects/{project}/cases'].post.requestBody.content['application/json'].schema.required).toEqual([
    'title',
  ]);
});
