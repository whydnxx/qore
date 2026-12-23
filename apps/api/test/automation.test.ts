import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it, vi } from 'bun:test';
import { client, seed, signUp, testApp, type Client } from './helpers.ts';
import type { Fetch } from '../src/kernel.ts';
import automation from '../src/modules/automation/index.ts';
import { parseReport, testName } from '../src/modules/automation/reports.ts';

// These reports were written by Playwright 1.66, Mocha 12 and Mochawesome 8 for the same made-up tests.
const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const net = vi.fn<Fetch>();
let t: Awaited<ReturnType<typeof testApp>>,
  ana: Awaited<ReturnType<typeof signUp>>,
  ci: Client,
  lead: Client,
  eve: Client;
const S = '/projects/SHOP';
beforeAll(async () => {
  t = await testApp({ fetch: (...a) => net(...a) });
  ana = await signUp(t.app, 'Ana');
  await seed(ana.as);
  const token = async (role: string) =>
    client(t.app, (await ana.as('POST', '/tokens', { name: role, role })).data.token);
  ci = await token('tester');
  lead = await token('lead');
  eve = (await signUp(t.app, 'Eve')).as;
}, 60_000);
afterAll(() => t.db.close());

const report = (name: string, extra: Record<string, string> = {}, as = ci, path = 'report') => {
  const f = new FormData();
  f.append('file', new Blob([name.includes('<') || name.includes('{') ? name : fixture(name)]), 'report');
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return as('POST', `${S}/import/${path}`, f);
};
const run = async (n: number) => (await ana.as('GET', `${S}/runs/${n}`)).data;
const waiting = async (q = '') => (await ana.as('GET', `${S}/automation/unmatched?${q}`)).data;

describe('reports', () => {
  it('reads Playwright JSON: browsers, retries, expected failures and annotations', () => {
    const tests = parseReport(fixture('playwright.json')),
      of = (title: string) => tests.filter((x) => x.title === `Checkout › ${title}`);
    expect(tests).toHaveLength(10);
    expect(of('SHOP-1 pays').map((x) => [x.variant, x.status])).toEqual([
      ['chromium', 'passed'],
      ['firefox', 'passed'],
    ]);
    expect(of('declines')[0]).toMatchObject({ status: 'failed', refs: ['smoke', 'SHOP-2'], file: 'a.spec.ts' });
    expect(of('declines')[0].message).toMatch(/^Error: expect\(received\)\.toBe/);
    expect(of('declines')[0].message).not.toContain('\u001b');
    expect(of('wobbles')[0]).toMatchObject({ status: 'passed', flaky: true });
    expect(of('known bug')[0]).toMatchObject({ status: 'passed', flaky: false, message: '' });
    expect(of('later')[0].status).toBe('skipped');
  });
  it('gives a test the same name whichever report it comes in', () => {
    const names = (f: string) => [...new Set(parseReport(fixture(f)).map(testName))].sort();
    expect(names('playwright.xml')).toEqual(names('playwright.json'));
    expect(names('mochawesome.json')).toEqual(names('mocha.json'));
    const cypress = {
      runs: [
        {
          spec: { relative: 'cypress/e2e/cart.cy.js' },
          tests: [
            { title: ['Cart', 'SHOP-3 adds'], state: 'passed', attempts: [{ state: 'failed' }, { state: 'passed' }] },
            { title: ['Cart', 'fails'], state: 'failed', attempts: [{ state: 'failed' }], displayError: 'Error: no' },
            { title: ['Cart', 'todo'], state: 'pending', attempts: [] },
            { title: ['Cart', 'wob'], state: 'passed', attempts: [{ state: 'passed' }], duration: 5 },
          ],
        },
      ],
    };
    const read = parseReport(JSON.stringify(cypress));
    expect(read.map(testName).sort()).toEqual(names('mocha.json'));
    expect(read.map((x) => [x.status, x.flaky])).toEqual([
      ['passed', true],
      ['failed', false],
      ['skipped', false],
      ['passed', false],
    ]);
  });
  it('reads statuses and retries from Mocha, and retries from Maven', () => {
    expect(parseReport(fixture('mocha.json')).map((x) => [x.status, x.flaky])).toEqual([
      ['passed', false],
      ['failed', false],
      ['skipped', false],
      ['passed', true],
    ]);
    expect(parseReport(fixture('mochawesome.json')).map((x) => x.status)).toEqual([
      'passed',
      'failed',
      'skipped',
      'passed',
    ]);
    expect(
      parseReport(
        '<testsuite><testcase classname="a" name="b"><flakyFailure message="once"/></testcase></testsuite>',
      )[0],
    ).toMatchObject({ status: 'passed', flaky: true, message: 'once' });
  });
  it('explains what it cannot read', async () => {
    for (const [body, says] of [
      ['{}', /does not know this JSON/],
      ['{"suites":[],"errors":[{"message":"SyntaxError: x"}]}', /could not load the tests: SyntaxError/],
      ['{"suites":[]}', /no tests in it/],
      ['{oops', /not a report QORE can read/],
    ] as const)
      expect((await report(body)).data.error.message).toMatch(says);
    expect((await report('{"suites":[]}', { format: 'junit' })).status).toBe(422);
    expect((await report('mocha.json', { runNumber: 'x' })).data.error.fields).toHaveProperty('runNumber');
    expect((await ci('POST', `${S}/import/report`, new FormData())).data.error.fields).toHaveProperty('file');
  });
  it('survives a NUL and half an emoji', async () => {
    const xml = `<testsuite><testcase name="SHOP-1 odd"><failure message="${'x'.repeat(4999)}😀"/></testcase></testsuite>`;
    expect((await report(xml, { run: 'Odd' })).data.results).toBe(1);
    const n = (await run(1)).number;
    const live = await ci('POST', `${S}/automation/runs`, { name: 'Nul' });
    expect(
      (
        await ci('POST', `${S}/runs/${live.data.number}/automation/results`, {
          results: [{ title: 'SHOP-1 x', status: 'failed', message: 'a\u0000b' }],
        })
      ).data.results,
    ).toBe(1);
    for (const x of [n, live.data.number]) await ana.as('DELETE', `${S}/runs/${x}`);
  });
});

describe('matching', () => {
  let first: number;
  it('uses IDs, keeps the rest for review, and marks the case as automated', async () => {
    const r = await report('playwright.json', { run: 'Nightly', environment: 'staging' });
    expect(r.data).toMatchObject({
      results: 4,
      unmatched: 3,
      casesCreated: 0,
      run: {
        name: 'Nightly',
        environment: 'staging',
        source: 'ci',
        status: 'finished',
        counts: { passed: 1, failed: 1 },
      },
    });
    first = r.data.run.number;
    const k = (await ana.as('GET', `${S}/cases/1`)).data;
    expect(k.method).toBe('automated');
    expect((await ana.as('GET', `${S}/cases/1/versions`)).data[0]).toMatchObject({ changed: ['method'] });
    const list = await waiting();
    expect(list.total).toBe(3);
    expect(list.items[0]).toMatchObject({ name: 'a.spec.ts > Checkout › known bug', waiting: 2, lastRun: first });
    expect((await waiting('run=9999')).total).toBe(0);
    expect((await waiting('q=wob')).total).toBe(1);
  });
  it('links a test to a case, and moves its waiting results into their run', async () => {
    await report('playwright.json');
    const [wob] = (await waiting('q=wobbles')).items;
    expect(wob.waiting).toBe(4);
    expect((await ci('POST', `${S}/automation/unmatched/link`, { ids: [wob.id], case: 3 })).status).toBe(403);
    expect((await ana.as('POST', `${S}/automation/unmatched/link`, { ids: [wob.id], case: 77 })).status).toBe(404);
    expect((await ana.as('POST', `${S}/automation/unmatched/link`, { ids: [wob.id], case: 3 })).status).toBe(201);
    expect((await run(first)).cases.find((c: any) => c.number === 3)).toMatchObject({ status: 'passed' });
    expect((await ana.as('GET', `${S}/cases/3`)).data).toMatchObject({ automationId: wob.name, method: 'automated' });
    expect((await waiting()).total).toBe(2);
    const a = (await ana.as('GET', `${S}/cases/3/automation?run=${first}`)).data;
    expect(a.recent.map((r: any) => [r.test, r.flaky])).toEqual([
      [`${wob.name} [chromium]`, true],
      [`${wob.name} [firefox]`, true],
    ]);
    expect(a.flaky[0]).toMatchObject({ retried: 2, runs: 2, strip: 'pp' });
  });
  it('creates cases, links more than one test, and unlinks', async () => {
    const [bug, later] = (await waiting()).items;
    const made = await ana.as('POST', `${S}/automation/unmatched/create`, { ids: [bug.id], title: 'Known bug stays' });
    expect((await ana.as('GET', `${S}/cases/${made.data.created[0]}`)).data).toMatchObject({
      title: 'Known bug stays',
      suiteName: 'Imported from CI',
      automationId: bug.name,
    });
    await ana.as('POST', `${S}/automation/unmatched/link`, { ids: [later.id], case: 3 });
    const linked = (await ana.as('GET', `${S}/cases/3/automation`)).data;
    expect(linked.tests).toMatchObject([{ name: later.name }]);
    expect((await ana.as('POST', `${S}/cases/1/automation/tests`, { name: later.name })).status).toBe(409);
    expect((await ana.as('POST', `${S}/cases/2/automation/tests`, { name: later.name })).data.error.message).toMatch(
      /SHOP-\d already has/,
    );
    expect((await report('playwright.json')).data).toMatchObject({ unmatched: 0 });
    // The main name goes, and the extra one takes its place.
    await ana.as('DELETE', `${S}/cases/3/automation/tests/main`);
    expect((await ana.as('GET', `${S}/cases/3`)).data.automationId).toBe(later.name);
  });
  it('picks up waiting results when the name is typed into a case', async () => {
    await report('mocha.json');
    await ana.as('POST', `${S}/cases`, { title: 'By hand', automationId: 'Cart fails' });
    expect((await waiting('q=Cart fails')).total).toBe(0);
  });
  it('ignores and restores', async () => {
    const ids = (await waiting('q=Cart')).items.map((x: any) => x.id);
    await ana.as('POST', `${S}/automation/unmatched/ignore`, { ids, ignored: true });
    await report('mocha.json');
    expect((await waiting('q=Cart')).total).toBe(0);
    expect((await waiting('ignored=true')).total).toBe(ids.length);
    await ana.as('POST', `${S}/automation/unmatched/ignore`, { ids, ignored: false });
    expect((await waiting('q=Cart')).total).toBe(ids.length);
  });
  it('is closed to other workspaces', async () => {
    const [x] = (await waiting()).items;
    await eve('POST', '/projects', { name: 'Shop', key: 'SHOP' });
    expect((await eve('GET', `${S}/automation/unmatched`)).data.total).toBe(0);
    expect((await eve('POST', `${S}/automation/unmatched/create`, { ids: [x.id] })).status).toBe(404);
    expect((await eve('GET', `${S}/cases/1/automation`)).status).toBe(404);
  });
});

describe('live results', () => {
  const send = (n: number, results: object[], as = ci) => as('POST', `${S}/runs/${n}/automation/results`, { results });
  const test = (title: string, status: string, extra = {}) => ({
    title: `SHOP-2 ${title}`,
    file: 'x',
    status,
    ...extra,
  });
  it('a case shows its worst test, a rerun replaces a result, and a person has the last word', async () => {
    const { data: r } = await ci('POST', `${S}/automation/runs`, { name: 'Live' });
    expect(r).toMatchObject({ status: 'open', url: `http://qore.test/w/ana-co/SHOP/runs/${r.number}` });
    const status = async () => (await run(r.number)).cases[0].status;
    await send(r.number, [test('a', 'failed', { message: 'boom' })]);
    await send(r.number, [test('b', 'passed')]);
    expect(await status()).toBe('failed');
    expect((await run(r.number)).cases[0].comment).toBe('boom');
    await send(r.number, [test('a', 'passed')]);
    expect(await status()).toBe('passed');
    await ana.as('POST', `${S}/runs/${r.number}/results`, { results: [{ case: 2, status: 'blocked' }] });
    expect(await status()).toBe('blocked');
    expect((await ci('POST', `${S}/runs/${r.number}/automation/finish`)).data.status).toBe('finished');
    expect((await send(r.number, [test('a', 'passed')])).status).toBe(409);
  });
  it('shards can arrive together and create each case once', async () => {
    const { data: r } = await ci('POST', `${S}/automation/runs`, { name: 'Shards' });
    const out = await Promise.all(
      [1, 2, 3, 4].map((i) =>
        ci('POST', `${S}/runs/${r.number}/automation/results`, {
          createMissing: true,
          results: [
            { title: 'shared setup', status: 'passed', variant: `s${i}` },
            { title: `only ${i}`, status: 'passed' },
          ],
        }),
      ),
    );
    expect(out.map((o) => o.status)).toEqual([201, 201, 201, 201]);
    expect(out.reduce((a, o) => a + o.data.casesCreated, 0)).toBe(5);
    expect((await run(r.number)).counts).toMatchObject({ passed: 5, total: 5 });
  });
  it('a tester’s token cannot finish a run that people test in', async () => {
    const { data: r } = await ana.as('POST', `${S}/runs`, { name: 'By hand' });
    expect((await ci('POST', `${S}/runs/${r.number}/automation/finish`)).status).toBe(409);
    expect((await report('playwright.json', { runNumber: String(r.number), finish: 'true' })).data.run.status).toBe(
      'open',
    );
  });
  it('finds flaky tests, but not a bug that was fixed', async () => {
    const say = async (title: string, list: string) => {
      for (const s of list) {
        const { data: r } = await ci('POST', `${S}/automation/runs`, { name: 'Flaky' });
        await send(r.number, [{ title, status: s === 'p' ? 'passed' : 'failed' }]);
      }
    };
    await say('SHOP-1 fixed', 'pffp');
    await say('SHOP-1 wobbly', 'pfpfp');
    const o = (await ana.as('GET', `${S}/automation`)).data;
    expect(o.flaky.filter((f: any) => /fixed|wobbly/.test(f.test))).toMatchObject([
      { number: 1, test: 'SHOP-1 wobbly', strip: 'pfpfp', flips: 4, retried: 0 },
    ]);
    expect(o.suites.reduce((n: number, x: any) => n + x.cases, 0)).toBe(o.cases);
    expect(o.automated).toBeGreaterThan(5);
    expect(o.silent).toEqual([]);
  });
  it('the reporters send to a real server, and never fail the tests', async () => {
    const server = Bun.serve({ port: 0, idleTimeout: 255, fetch: (r) => t.app.fetch(r) });
    const url = `http://localhost:${server.port}`,
      said = vi.spyOn(console, 'log').mockImplementation(() => {}),
      { qore } = createRequire(import.meta.url)('qore-reporter/cypress');
    const go = async (options: object) => {
      const h = qore(() => {}, { url, project: 'SHOP', run: 'Cypress', ...options });
      h['before:run']();
      h['after:spec'](
        { relative: 'a.cy.js' },
        { tests: [{ title: ['SHOP-3 adds'], state: 'passed', attempts: [{}, {}] }] },
      );
      await h['after:run']();
      return said.mock.lastCall![0];
    };
    try {
      expect(await go({ token: ci.token })).toMatch(/sent 1 results/);
      const [last] = (await ana.as('GET', `${S}/runs?limit=1`)).data;
      expect(last).toMatchObject({ name: 'Cypress', status: 'finished', counts: { passed: 1 } });
      expect(await go({ token: 'wrong' })).toMatch(/stopped sending/);
      expect(await go({ token: '' })).toMatch(/set QORE_TOKEN/);
    } finally {
      said.mockRestore();
      server.stop(true);
    }
  });
});

describe('pipelines', () => {
  const json = (data: unknown, status = 200) =>
    new Response(status === 204 ? null : JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const sent = (i = -1) => {
    const [url, init] = net.mock.calls.at(i)! as [string, RequestInit];
    return {
      url,
      method: init.method,
      headers: init.headers as any,
      body: init.body ? JSON.parse(init.body as string) : null,
    };
  };
  const tick = async () => {
    await t.db.tx((sql) => sql(`update pipeline_runs set next_check_at = now() - interval '1 second'`));
    await automation.tick!(t.env);
  };
  const connect = async (k: string, values: object) =>
    (await ana.as('POST', '/connections', { kind: k, values: { token: 'tok-123', ...values } })).data.id;
  let gh: string, gl: string, hub: any, lab: any;
  beforeAll(async () => {
    gh = await connect('github', { url: 'https://api.github.com' });
    gl = await connect('gitlab', { url: 'https://git.example.org/code' });
  });
  it('needs an admin to add one, and checks the form', async () => {
    const b = {
      name: 'E2E',
      provider: 'github',
      connectionId: gh,
      repository: 'acme/web',
      workflow: 'e2e.yml',
      ref: 'main',
    };
    expect((await lead('POST', `${S}/pipelines`, b)).status).toBe(403);
    const bad = async (over: object) =>
      Object.keys((await ana.as('POST', `${S}/pipelines`, { ...b, ...over })).data.error.fields);
    expect(await bad({ workflow: '' })).toEqual(['workflow']);
    expect(await bad({ repository: '../../user' })).toEqual(['repository']);
    expect(await bad({ ref: 'a b' })).toEqual(['ref']);
    expect(await bad({ connectionId: gl })).toEqual(['connectionId']);
    hub = (
      await ana.as('POST', `${S}/pipelines`, {
        ...b,
        repository: 'https://github.com/acme/web.git',
        inputs: { browser: 'firefox' },
      })
    ).data;
    expect(hub).toMatchObject({ repository: 'acme/web', runInput: 'qore_run', last: null });
    lab = (
      await ana.as('POST', `${S}/pipelines`, {
        name: 'Lab',
        provider: 'gitlab',
        connectionId: gl,
        repository: 'acme/shop/web',
        ref: 'main',
      })
    ).data;
    expect((await ana.as('PATCH', `${S}/pipelines/${lab.id}`, { ref: 'develop' })).data.ref).toBe('develop');
    expect((await eve('PATCH', `${S}/pipelines/${lab.id}`, { ref: 'x' })).status).toBe(404);
    expect((await eve('POST', `${S}/pipelines/${lab.id}/start`, { from: 'empty' })).status).toBe(404);
  });
  it('looks up branches and workflows', async () => {
    net.mockImplementation(async (u) =>
      String(u).includes('/branches')
        ? json([{ name: 'main' }])
        : String(u).includes('/workflows')
          ? json({ workflows: [{ name: 'E2E', path: '.github/workflows/e2e.yml', state: 'active' }] })
          : json({ default_branch: 'main' }),
    );
    expect((await ana.as('GET', `${S}/pipeline-options?connectionId=${gh}&repository=acme/web`)).data).toEqual({
      defaultBranch: 'main',
      branches: ['main'],
      workflows: [{ file: 'e2e.yml', name: 'E2E' }],
    });
    net.mockImplementation(async () => json({ message: 'Not Found' }, 404));
    expect(
      (await ana.as('GET', `${S}/pipeline-options?connectionId=${gh}&repository=acme/web`)).data.error.fields
        .repository,
    ).toMatch(/can't find that repository/);
  });
  it('starts a GitHub workflow for a new run, follows it, and stops it', async () => {
    net.mockImplementation(async () =>
      json({ workflow_run_id: 42, run_url: 'x', html_url: 'https://github.com/acme/web/actions/runs/42' }),
    );
    expect((await ci('POST', `${S}/pipelines/${hub.id}/start`, { from: 'automated' })).status).toBe(403);
    const { data: x } = await lead('POST', `${S}/pipelines/${hub.id}/start`, { from: 'automated' });
    expect(x).toMatchObject({ status: 'queued', url: 'https://github.com/acme/web/actions/runs/42' });
    expect(sent()).toMatchObject({
      url: 'https://api.github.com/repos/acme/web/actions/workflows/e2e.yml/dispatches',
      method: 'POST',
      headers: { authorization: 'Bearer tok-123' },
      body: { ref: 'main', inputs: { browser: 'firefox', qore_run: String(x.runNumber) }, return_run_details: true },
    });
    expect((await run(x.runNumber)).counts.untested).toBeGreaterThan(0);
    net.mockImplementation(async () => json({ id: 42, status: 'in_progress', conclusion: null }));
    await tick();
    const now = async () => (await ana.as('GET', `${S}/runs/${x.runNumber}/pipelines`)).data[0];
    expect((await now()).status).toBe('running');
    net.mockImplementation(async () => json({}, 202));
    expect((await lead('POST', `${S}/pipeline-runs/${x.id}/cancel`)).status).toBe(201);
    expect(sent().url).toMatch(/runs\/42\/cancel$/);
    net.mockImplementation(async () => json({ id: 42, status: 'completed', conclusion: 'cancelled' }));
    await tick();
    expect(await now()).toMatchObject({ status: 'cancelled', finishedAt: expect.any(String) });
    expect((await lead('POST', `${S}/pipeline-runs/${x.id}/cancel`)).status).toBe(409);
    expect((await ana.as('GET', `${S}/pipelines`)).data[0].last.status).toBe('cancelled');
  });
  it('works with an older GitHub server that does not say which run it started', async () => {
    net.mockImplementation(async (_u, i) =>
      JSON.parse(i!.body as string).return_run_details
        ? json({ message: 'Invalid request. "return_run_details" is not a permitted key.' }, 422)
        : json(null, 204),
    );
    const start = () => lead('POST', `${S}/pipelines/${hub.id}/start`, { from: 'empty' });
    const [a, b] = [(await start()).data, (await start()).data];
    expect(a).toMatchObject({ status: 'queued', url: null });
    const listed = (id: number) => ({
      id,
      status: 'completed',
      conclusion: 'success',
      head_branch: 'main',
      html_url: `https://github.com/r/${id}`,
    });
    net.mockImplementation(async () => json({ workflow_runs: [listed(52), listed(51), listed(42)] }));
    await tick();
    const url = async (x: any) => (await ana.as('GET', `${S}/runs/${x.runNumber}/pipelines`)).data[0].url;
    expect([await url(a), await url(b)]).toEqual(['https://github.com/r/51', 'https://github.com/r/52']);
  });
  it('starts a self-hosted GitLab pipeline for a plan, whose manual cases keep the run open', async () => {
    const cases = (await ana.as('GET', `${S}/cases?limit=500`)).data.items;
    const manual = (await ana.as('POST', `${S}/cases`, { title: 'Look at it' })).data;
    const plan = (await ana.as('POST', `${S}/plans`, { name: 'Release', caseIds: [cases[0].id, manual.id] })).data;
    net.mockImplementation(async () =>
      json({ id: 7, status: 'created', web_url: 'https://git.example.org/code/p/7' }, 201),
    );
    const { data: x } = await lead('POST', `${S}/pipelines/${lab.id}/start`, {
      from: 'plan',
      planId: plan.id,
      ref: 'v2',
    });
    expect(sent()).toMatchObject({
      url: 'https://git.example.org/code/api/v4/projects/acme%2Fshop%2Fweb/pipeline',
      headers: { authorization: 'Bearer tok-123' },
      body: { ref: 'v2', variables: [{ key: 'qore_run', value: String(x.runNumber) }] },
    });
    expect(await run(x.runNumber)).toMatchObject({
      name: 'Release',
      source: 'manual',
      planId: plan.id,
      counts: { total: 2 },
    });
    net.mockImplementation(async () => json({ id: 7, status: 'failed' }));
    await tick();
    expect((await ana.as('GET', `${S}/runs/${x.runNumber}/pipelines`)).data[0].status).toBe('failed');
  });
  it('says why a start failed, without the token, and keeps trying when the service is only down', async () => {
    net.mockImplementation(async () => json({ message: "Workflow does not have 'workflow_dispatch' trigger" }, 422));
    const { data: x } = await lead('POST', `${S}/pipelines/${hub.id}/start`, { from: 'empty' });
    expect(x).toMatchObject({ status: 'error', error: expect.stringMatching(/needs a "workflow_dispatch" trigger/) });
    net.mockImplementation(async () => json({ message: 'Bad credentials' }, 401));
    const again = (await lead('POST', `${S}/pipelines/${hub.id}/start`, { from: 'run', runNumber: x.runNumber })).data;
    expect(again.error).toMatch(/refused the token/);
    expect(JSON.stringify(again)).not.toContain('tok-123');
    expect((await ana.as('GET', '/connections')).data.find((c: any) => c.id === gh).lastError).toMatch(/refused/);
    net.mockImplementation(async () => json({ workflow_run_id: 60, html_url: 'https://github.com/r/60' }));
    const ok = (await lead('POST', `${S}/pipelines/${hub.id}/start`, { from: 'run', runNumber: x.runNumber })).data;
    net.mockImplementation(async () => json({}, 502));
    await tick();
    const now = async () =>
      (await ana.as('GET', `${S}/runs/${x.runNumber}/pipelines`)).data.find((y: any) => y.id === ok.id);
    expect((await now()).status).toBe('queued');
    net.mockImplementation(async () => json({ message: 'Not Found' }, 404));
    await tick();
    expect(await now()).toMatchObject({ status: 'error', error: expect.stringMatching(/GitHub can't find that/) });
  });
  it('keeps a pipeline whose connection was deleted, but will not start it', async () => {
    await ana.as('DELETE', `/connections/${gl}`);
    const p = (await ana.as('GET', `${S}/pipelines`)).data.find((y: any) => y.id === lab.id);
    expect(p).toMatchObject({ connectionId: null, connectionName: null });
    expect((await lead('POST', `${S}/pipelines/${lab.id}/start`, { from: 'empty' })).status).toBe(409);
    expect((await ana.as('DELETE', `${S}/pipelines/${lab.id}`)).status).toBe(204);
  });
});

describe('a case with parameters', () => {
  it('takes an automated result for every set of values, and counts it once', async () => {
    const { data: k } = await lead('POST', `${S}/cases`, {
      title: 'Pays with {{card}}',
      parameters: { names: ['card'], rows: [['Visa'], ['Amex']] },
    });
    const one = { title: `SHOP-${k.number} pays`, file: 'cards.spec.ts' };
    const { data: r } = await ci('POST', `${S}/automation/runs`, { name: 'Cards' });
    const send = (results: object[]) => ci('POST', `${S}/runs/${r.number}/automation/results`, { results });
    expect((await send([{ ...one, status: 'failed', message: 'No' }])).data).toMatchObject({
      results: 1,
      unmatched: 0,
    });
    expect((await run(r.number)).counts).toMatchObject({ total: 2, failed: 2 });
    await send([{ ...one, status: 'passed', flaky: true }]);
    expect((await run(r.number)).counts).toMatchObject({ total: 2, passed: 2 });
    const { data: a } = await lead('GET', `${S}/cases/${k.number}/automation`);
    expect(a.recent).toHaveLength(2);
    expect(a.flaky).toMatchObject([{ retried: 1, runs: 2 }]);
  });
});
