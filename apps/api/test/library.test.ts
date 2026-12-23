import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { client, seed, signUp, testApp, type Client } from './helpers.ts';
import { parseCsv, toCsv } from '../src/modules/library/csv.ts';
import { combinations, fill, markShared, unmarkShared } from '@qore/shared/library';
import { numbered, readParameters } from '../src/modules/library/parse/draft.ts';

let t: Awaited<ReturnType<typeof testApp>>,
  ana: Awaited<ReturnType<typeof signUp>>,
  eve: Awaited<ReturnType<typeof signUp>>,
  tess: Awaited<ReturnType<typeof signUp>>,
  s: Awaited<ReturnType<typeof seed>>;
const P = '/projects/SHOP';
const get = async (path: string, as: Client = ana.as) => (await as('GET', path)).data;
const post = (path: string, body: unknown, as: Client = ana.as) => as('POST', path, body);
const titles = async (q = '') => (await get(`${P}/cases${q}`)).items.map((k: any) => k.title);

beforeAll(async () => {
  t = await testApp();
  ana = await signUp(t.app, 'Ana');
  eve = await signUp(t.app, 'Eve');
  s = await seed(ana.as);
  await eve.as('POST', '/projects', { name: 'Mine', key: 'EVE' });
  const { data } = await post('/invites', { email: 'tess@example.com', role: 'tester' });
  tess = await signUp(t.app, 'Tess', { invite: data.url.split('/').pop() });
}, 60_000);
afterAll(() => t.db.close());

describe('custom fields', () => {
  let browser: any, squad: any, owner: any, due: any;
  it('are added to every project or one, by an admin', async () => {
    browser = (
      await post('/custom-fields', {
        name: 'Browser',
        type: 'choices',
        options: [{ label: 'Chrome' }, { label: 'Safari' }],
      })
    ).data;
    squad = (
      await post('/custom-fields', {
        name: 'Squad',
        type: 'choice',
        options: [{ label: 'Pay' }, { label: 'Search' }],
        projectKey: 'shop',
      })
    ).data;
    owner = (await post('/custom-fields', { name: 'Owner', type: 'person' })).data;
    due = (await post('/custom-fields', { name: 'Review by', type: 'date' })).data;
    expect(browser).toMatchObject({ projectKey: null, used: 0, options: [{ label: 'Chrome' }, { label: 'Safari' }] });
    expect(squad.projectKey).toBe('SHOP');
    await post('/projects', { name: 'Other', key: 'OTHER' });
    expect((await get('/custom-fields?project=OTHER')).map((f: any) => f.name)).toEqual([
      'Browser',
      'Owner',
      'Review by',
    ]);
    expect((await post('/custom-fields', { name: 'browser', type: 'text' })).data.error.fields.name).toBeTruthy();
    expect((await post('/custom-fields', { name: 'X', type: 'choice' })).data.error.fields.options).toBeTruthy();
    expect((await post('/custom-fields', { name: 'X', type: 'text' }, tess.as)).status).toBe(403);
    expect((await eve.as('PATCH', `/custom-fields/${browser.id}`, { name: 'Mine' })).status).toBe(404);
    expect(await get('/custom-fields', eve.as)).toEqual([]);
  });
  it('check values, take labels and names, and merge', async () => {
    const r = await ana.as('PATCH', `${P}/cases/1`, {
      custom: { browser: ['safari', 'Chrome'], [squad.id]: 'Pay', Owner: tess.id, 'Review by': '2026-02-28' },
    });
    const [chrome, safari] = browser.options.map((o: any) => o.id);
    expect(r.data.custom).toEqual({
      [browser.id]: [chrome, safari],
      [squad.id]: squad.options[0].id,
      [owner.id]: tess.id,
      [due.id]: '2026-02-28',
    });
    const version = r.data.version;
    expect((await ana.as('PATCH', `${P}/cases/1`, { custom: r.data.custom })).data.version).toBe(version);
    expect((await ana.as('PATCH', `${P}/cases/1`, { custom: { [due.id]: null } })).data.custom).not.toHaveProperty(
      due.id,
    );
    const bad = await ana.as('PATCH', `${P}/cases/1`, {
      custom: { [due.id]: '2026-02-30', [owner.id]: eve.id, [squad.id]: 'Nope' },
    });
    expect(Object.keys(bad.data.error.fields).sort()).toEqual(
      [due.id, owner.id, squad.id].map((i) => `custom.${i}`).sort(),
    );
    expect((await ana.as('PATCH', `${P}/cases/1`, { custom: { Nonsense: 1 } })).status).toBe(422);
  });
  it('filter the list', async () => {
    const q = (o: unknown) => `?custom=${encodeURIComponent(JSON.stringify(o))}`;
    expect(await titles(q({ [browser.id]: browser.options[1].id }))).toEqual(['Pay with a saved card']);
    expect(await titles(q({ [squad.id]: squad.options[1].id }))).toEqual([]);
    expect(await titles(q({ gone: 'x' }))).toEqual([]);
    expect((await ana.as('GET', `${P}/cases?custom=nope`)).status).toBe(422);
  });
  it('an option that is removed leaves the cases, and a renamed one stays', async () => {
    await ana.as('PATCH', `/custom-fields/${browser.id}`, {
      options: [{ id: browser.options[1].id, label: 'WebKit' }],
    });
    expect((await get(`${P}/cases/1`)).custom[browser.id]).toEqual([browser.options[1].id]);
    await ana.as('PATCH', `/custom-fields/${squad.id}`, { options: [{ label: 'New' }] });
    expect((await get(`${P}/cases/1`)).custom).not.toHaveProperty(squad.id);
  });
  it('when required, are asked for in a form but never block other changes', async () => {
    const { data: f } = await post('/custom-fields', {
      name: 'Ticket',
      type: 'text',
      required: true,
      projectKey: 'SHOP',
    });
    expect((await post(`${P}/cases`, { title: 'x' })).data.error.fields).toHaveProperty([`custom.${f.id}`]);
    expect((await ana.as('PATCH', `${P}/cases/2`, { priority: 'low' })).status).toBe(200);
    expect((await ana.as('PATCH', `${P}/cases/2`, { custom: {} })).status).toBe(422);
    const v = (await get(`${P}/cases/2/versions`))[0].version;
    expect((await ana.as('POST', `${P}/cases/2/versions/${v}/restore`)).status).toBe(201);
    await ana.as('PATCH', `${P}/cases/2`, { custom: { Ticket: 'T-1' } });
    await ana.as('DELETE', `/custom-fields/${f.id}`);
    expect((await get(`${P}/cases/2`)).custom).toEqual({});
    // A version from before the field was deleted can still be restored.
    const w = (await get(`${P}/cases/2/versions`))[0].version;
    expect((await ana.as('POST', `${P}/cases/2/versions/${w}/restore`)).status).toBe(201);
  });
});

describe('shared steps and parameters', () => {
  let login: any;
  it('are used by a case, read with their content, and copied into a run', async () => {
    login = (
      await post(`${P}/shared-steps`, {
        title: 'Sign in',
        steps: [{ action: 'Open {{site}}' }, { action: 'Sign in as {{ Role }}', expected: 'Hello {{role}}' }],
      })
    ).data;
    expect((await post(`${P}/shared-steps`, { title: 'x', steps: [] })).status).toBe(422);
    expect((await post(`${P}/shared-steps`, { title: 'x', steps: [{ action: 'a' }] }, tess.as)).status).toBe(403);
    expect((await eve.as('POST', '/projects/EVE/cases', { title: 'x', steps: [{ shared: login.id }] })).status).toBe(
      422,
    );
    const k = (
      await ana.as('PATCH', `${P}/cases/3`, {
        steps: [{ shared: login.id }, { action: 'Add {{item}}', expected: 'Done' }],
        parameters: {
          names: ['role', 'site', ''],
          rows: [
            ['admin', 'one'],
            ['guest', 'two', ''],
            ['', ''],
          ],
        },
      })
    ).data;
    expect(k.steps[0]).toMatchObject({ shared: login.id, action: 'Sign in', steps: [{ action: 'Open {{site}}' }, {}] });
    expect(k.parameters).toEqual({
      names: ['role', 'site'],
      rows: [
        ['admin', 'one'],
        ['guest', 'two'],
      ],
    });
    expect((await ana.as('PATCH', `${P}/cases/3`, { steps: k.steps, parameters: k.parameters })).data.version).toBe(
      k.version,
    );
    expect((await get(`${P}/shared-steps`))[0].used).toBe(1);
    expect(await titles(`?shared=${login.id}`)).toEqual(['Add an item']);

    const run = (await post(`${P}/runs`, { name: 'R', caseIds: s.cases.map((c) => c.id) })).data;
    expect(run).toMatchObject({ strip: 'uu|uu', counts: { total: 4 } });
    const full = await get(`${P}/runs/${run.number}`);
    expect(full.cases.map((c: any) => [c.number, c.variant])).toEqual([
      [1, 0],
      [2, 0],
      [3, 0],
      [3, 1],
    ]);
    expect(full.cases[3]).toMatchObject({
      title: 'Add an item (role: guest, site: two)',
      steps: [
        { action: 'Open two' },
        { action: 'Sign in as guest', expected: 'Hello guest' },
        { action: 'Add {{item}}' },
      ],
    });
    const rec = (results: unknown[]) => post(`${P}/runs/${run.number}/results`, { results });
    expect((await rec([{ case: 3, variant: 1, status: 'failed' }])).data.strip).toBe('uu|uf');
    expect((await rec([{ case: 3, variant: 9, status: 'failed' }])).status).toBe(422);
    expect((await rec([{ case: 3, status: 'passed' }])).data.strip).toBe('uu|pp');
    expect((await get(`${P}/runs/${run.number}/cases/3/results?variant=0`)).length).toBe(1);
    const d = await post(`${P}/defects`, { title: 'Bad', caseNumber: 3, runNumber: run.number, variant: 1 });
    expect((await get(`${P}/runs/${run.number}`)).cases.map((c: any) => c.defects)).toEqual([
      [],
      [],
      [],
      [d.data.number],
    ]);
  });
  it('an edit reaches every case, but not a run that has started', async () => {
    await ana.as('PATCH', `${P}/shared-steps/${login.id}`, { steps: [{ action: 'Go in' }], version: 1 });
    expect((await ana.as('PATCH', `${P}/shared-steps/${login.id}`, { title: 'x', version: 1 })).status).toBe(409);
    expect((await get(`${P}/cases/3`)).steps[0].steps).toEqual([{ action: 'Go in', expected: '' }]);
    expect((await get(`${P}/runs/1`)).cases[2].steps[0].action).toBe('Open one');
  });
  it('deleting them leaves the steps in the case, and old versions readable', async () => {
    expect((await ana.as('DELETE', `${P}/shared-steps/${login.id}`)).status).toBe(204);
    expect((await get(`${P}/cases/3`)).steps.map((x: any) => x.action)).toEqual(['Go in', 'Add {{item}}']);
    const [v] = await get(`${P}/cases/3/versions`);
    expect((await get(`${P}/cases/3/versions/${v.version}`)).snapshot.steps[0]).toMatchObject({
      action: 'Sign in',
      steps: [{ action: 'Go in' }],
    });
    await ana.as('POST', `${P}/cases/3/versions/${v.version}/restore`);
    expect((await get(`${P}/cases/3`)).steps[0]).toEqual({ action: 'Go in', expected: '' });
  });
  it('refuses two parameters with one name', async () => {
    const r = await ana.as('PATCH', `${P}/cases/3`, { parameters: { names: ['a', 'A'], rows: [['1', '2']] } });
    expect(r.data.error.fields.parameters).toMatch(/same name/);
  });
  it('fills and combines values', () => {
    expect(fill('{{A}} and {{ b }} and {{c}}', ['a', 'B'], ['$1', '2'])).toBe('$1 and 2 and {{c}}');
    expect(
      combinations(
        [
          ['1', 'x'],
          ['2', ''],
        ],
        2,
      ),
    ).toEqual([
      ['1', 'x'],
      ['2', 'x'],
    ]);
  });
});

describe('arranging', () => {
  it('reorders, moves and copies cases', async () => {
    const [checkout, cart] = s.suites;
    expect(await titles()).toEqual(['Pay with a saved card', 'Card declined shows a reason', 'Add an item']);
    await post(`${P}/cases/arrange`, { numbers: [2], before: 1 });
    expect(await titles()).toEqual(['Card declined shows a reason', 'Pay with a saved card', 'Add an item']);
    await post(`${P}/cases/arrange`, { numbers: [2], after: 3 });
    expect(await titles(`?suite=${cart.id}`)).toEqual(['Add an item', 'Card declined shows a reason']);
    await post(`${P}/cases/arrange`, { numbers: [2, 3], suiteId: checkout.id });
    expect(await titles(`?suite=${checkout.id}`)).toEqual([
      'Pay with a saved card',
      'Card declined shows a reason',
      'Add an item',
    ]);
    expect((await post(`${P}/cases/arrange`, { numbers: [1], before: 1 })).status).toBe(422);
    expect((await post(`${P}/cases/arrange`, { numbers: [1], before: 99 })).status).toBe(404);
    expect((await post(`${P}/cases/arrange`, { numbers: [1], suiteId: null }, tess.as)).status).toBe(403);
    const { data } = await post(`${P}/cases/copy`, { numbers: [1, 2] });
    expect(await titles(`?q=copy`)).toEqual(['Pay with a saved card (copy)', 'Card declined shows a reason (copy)']);
    expect((await get(`${P}/cases/${data.numbers[0]}`)).custom).toEqual((await get(`${P}/cases/1`)).custom);
    await post(`${P}/cases/copy`, { numbers: [1], suiteId: cart.id });
    expect(await titles(`?suite=${cart.id}`)).toEqual(['Pay with a saved card']);
  });
  it('reorders and nests suites', async () => {
    const [checkout, cart] = s.suites;
    const names = async () => (await get(`${P}/suites`)).map((x: any) => x.name);
    await post(`${P}/suites/${cart.id}/arrange`, { before: checkout.id });
    expect(await names()).toEqual(['Cart', 'Checkout']);
    await post(`${P}/suites/${cart.id}/arrange`, { parentId: checkout.id });
    expect((await post(`${P}/suites/${checkout.id}/arrange`, { parentId: cart.id })).status).toBe(422);
    expect((await get(`${P}/cases?suite=${checkout.id}`)).total).toBe(6);
    await post(`${P}/suites/${cart.id}/arrange`, { after: checkout.id });
    expect(await names()).toEqual(['Checkout', 'Cart']);
  });
});

describe('saved filters', () => {
  it('are private until shared', async () => {
    const mine = (await post(`${P}/filters`, { name: 'Low', query: { priority: 'low' } }, tess.as)).data;
    expect(mine).toMatchObject({ mine: true, shared: false, query: { priority: 'low' } });
    expect((await post(`${P}/filters`, { name: 'x', query: {} })).status).toBe(422);
    expect((await post(`${P}/filters`, { name: 'x', query: { priority: 'low' }, shared: true }, tess.as)).status).toBe(
      403,
    );
    expect(await get(`${P}/filters`)).toEqual([]);
    expect((await ana.as('PATCH', `${P}/filters/${mine.id}`, { name: 'x' })).status).toBe(404);
    const team = (await post(`${P}/filters`, { name: 'Team', query: { method: 'manual' }, shared: true })).data;
    expect((await get(`${P}/filters`, tess.as)).map((f: any) => [f.name, f.mine])).toEqual([
      ['Low', true],
      ['Team', false],
    ]);
    expect((await tess.as('DELETE', `${P}/filters/${team.id}`)).status).toBe(403);
    expect((await ana.as('PATCH', `${P}/filters/${team.id}`, { query: { method: 'automated' } })).data.query).toEqual({
      method: 'automated',
    });
    expect((await ana.as('DELETE', `${P}/filters/${team.id}`)).status).toBe(204);
  });
});

describe('import and export', () => {
  const send = async (content: string | Uint8Array, extra: Record<string, string> = {}, key = 'IMP', as = ana.as) => {
    const f = new FormData();
    f.append('file', new Blob([content as any]), 'cases');
    for (const [k, v] of Object.entries(extra)) f.append(k, v);
    return as('POST', `/projects/${key}/import/cases`, f);
  };
  const download = async (query: string) =>
    (
      await t.app.request(`/api/v1/projects/IMP/export/cases?${query}`, {
        headers: { authorization: `Bearer ${ana.token}`, 'x-qore-workspace': 'ana-co' },
      })
    ).text();
  const all = async (key = 'IMP') =>
    Promise.all((await get(`/projects/${key}/cases`)).items.map((k: any) => get(`/projects/${key}/cases/${k.number}`)));
  beforeAll(async () => {
    await post('/projects', { name: 'Imports', key: 'IMP' });
  });

  it('CSV: previews with guessed columns, then adds, and skips what is here', async () => {
    const csv =
      'Name;Folder;Squad lead;Prio;Test Steps;Expected Result;Labels\r\n' +
      'Pay;Shop > Checkout;Ana;Urgent;"1. Open; the page\n2. Pay";Paid;"a, b"\r\n' +
      ';;;;Then this;Seen;\r\n' +
      'Sign in;Account;;P1;Go;In;\r\n' +
      ';;;;;;lost?\r\n';
    const p = (await send(csv, { preview: 'true' })).data;
    expect(p).toMatchObject({ format: 'csv', total: 2, created: null, suites: 3 });
    expect(p.columns.map((c: any) => c.target)).toEqual(['title', 'suite', '', '', 'step', 'expected', 'tags']);
    expect((await get('/projects/IMP/cases')).total).toBe(0);
    const mapping = JSON.stringify(['title', 'suite', 'note', 'priority', 'step', 'expected', 'tags']);
    expect((await send(csv, { mapping })).data).toMatchObject({ created: 2, warnings: [] });
    const [signIn, pay] = (await all()).sort((a, b) => b.title.localeCompare(a.title));
    expect(pay).toMatchObject({
      suiteName: 'Checkout',
      priority: 'high',
      tags: ['a', 'b'],
      description: 'Squad lead: Ana',
    });
    expect(pay.steps).toHaveLength(2);
    expect(signIn).toMatchObject({ suiteName: 'Account', priority: 'high', steps: [{ action: 'Go', expected: 'In' }] });
    expect((await send(csv, { mapping, preview: 'true' })).data).toMatchObject({ total: 0, existing: 2, suites: 0 });
    expect((await send(csv, { mapping })).status).toBe(422);
    expect((await send(csv, { mapping: '["title","title","","","","",""]' })).data.error.message).toMatch(
      /Two columns/,
    );
    expect((await send(csv, { mapping: '["title"]' })).status).toBe(422);
    expect((await send(csv, {}, 'SHOP', tess.as)).status).toBe(403);
    expect((await send(csv, {}, 'IMP', eve.as)).status).toBe(404);
  });
  it('explains files it cannot read', async () => {
    const msg = async (x: string | Uint8Array) => (await send(x)).data.error.message;
    expect(await msg('')).toMatch(/empty/);
    expect(await msg(new Uint8Array([0x50, 0x4b, 3, 4]))).toMatch(/Save it as CSV/);
    expect(await msg('{"a":1}')).toMatch(/not an export/);
    expect(await msg('{oops')).toMatch(/not valid JSON/);
    expect(await msg('<a/>')).toMatch(/not a TestRail/);
    expect(await msg('<!DOCTYPE x [<!ENTITY a "b">]><suite/>')).toMatch(/DOCTYPE/);
    expect((await send('Foo,Bar\n1,2', { preview: 'true' })).data).toMatchObject({
      total: 0,
      warnings: [expect.stringMatching(/title/)],
    });
  });
  it('TestRail XML: nested sections, both step templates, choices by name', async () => {
    await post('/projects', { name: 'TR', key: 'TR' });
    await post('/custom-fields', { name: 'Device', type: 'choice', options: [{ label: 'Phone' }], projectKey: 'TR' });
    const xml = `<?xml version="1.0" encoding="UTF-8"?><suite><id>S1</id><name>Master</name><description></description><sections>
      <section><name>Login</name><description></description><cases>
        <case><id>C1</id><title>Reset &amp; sign in</title><template>Test Case (Steps)</template><type>Smoke &amp; Sanity</type><priority>4 - Must Test</priority><estimate></estimate><references>REQ-1</references>
          <custom><preconds>An account</preconds><automation_type><id>0</id><value> None</value></automation_type><device><id>1</id><value> Phone</value></device><risk>High</risk>
          <steps_separated><step><index>1</index><content>Open</content><expected>&lt;p&gt;Form&lt;/p&gt;</expected></step><step><index>2</index><content>Send</content><expected></expected></step></steps_separated></custom></case>
      </cases><sections><section><name>Email</name><cases>
        <case><id>C2</id><title>Mail</title><type>Other</type><priority>Low</priority><custom><steps>Do all of it</steps><expected>Mail comes</expected></custom></case>
      </cases></section></sections></section></sections></suite>`;
    const { data } = await send(xml, {}, 'TR');
    expect(data).toMatchObject({ format: 'testrail-xml', created: 2, suites: 2 });
    expect(data.warnings.join()).toMatch(/"risk" is left out/);
    const [a, b] = await all('TR');
    expect(a).toMatchObject({
      title: 'Reset & sign in',
      type: 'smoke',
      priority: 'high',
      method: 'manual',
      preconditions: 'An account',
      description: 'References: REQ-1',
      steps: [{ action: 'Open', expected: 'Form' }, { action: 'Send' }],
    });
    expect(Object.values(a.custom)).toHaveLength(1);
    expect(b).toMatchObject({
      suiteName: 'Email',
      priority: 'low',
      steps: [{ action: 'Do all of it', expected: 'Mail comes' }],
    });
  });
  it('TestRail CSV: separated steps on rows of their own', async () => {
    await post('/projects', { name: 'TC', key: 'TC' });
    const csv =
      '"ID","Title","Expected Result","Preconditions","Priority","References","Section","Section Hierarchy","Steps","Steps (Expected Result)","Steps (Step)","Type"\n' +
      '"C1","One","","Ready","1 - Don\'t Test","R1","B","A > B","","Seen","Look","Regression"\n' +
      '"","","","","","","","","","Heard","Listen",""\n' +
      '"C2","Two","","","High","","B","A > B","","","","Other"\n';
    const { data } = await send(csv, {}, 'TC');
    expect(data).toMatchObject({ format: 'testrail-csv', created: 2, suites: 2, warnings: [] });
    expect((await all('TC'))[0]).toMatchObject({
      priority: 'low',
      type: 'regression',
      description: 'References: R1',
      steps: [
        { action: 'Look', expected: 'Seen' },
        { action: 'Listen', expected: 'Heard' },
      ],
    });
  });
  it('Qase CSV and JSON', async () => {
    await post('/projects', { name: 'QA', key: 'QA' });
    const csv =
      'v2.id,title,description,preconditions,postconditions,tags,priority,severity,type,automation,status,steps_type,steps_actions,steps_result,steps_data,suite_id,suite_parent_id,suite,suite_without_cases,parameters,cf_1\n' +
      ',,,,,,,,,,,,,,,1,,Shop,1,,\n,,,,,,,,,,,,,,,2,1,Cart,1,,\n' +
      '5,Add it,Text,,Tidy up,"x,y",high,blocker,functional,automated,actual,classic,"1. ""Say ""hi""\nand wait""\n2. ""Add""\n\t1. ""Inner""","2. ""Added""","1. ""42""",2,1,Cart,,"{""size"":[""S"",""M""]}",7\n'.replace(
        '""Say ""hi""',
        '""Say """"hi""""',
      );
    const r = (await send(csv, {}, 'QA')).data;
    expect(r).toMatchObject({ format: 'qase-csv', created: 1, suites: 2 });
    expect(r.warnings.join()).toMatch(/cf_1/);
    expect((await all('QA'))[0]).toMatchObject({
      suiteName: 'Cart',
      severity: 'critical',
      method: 'automated',
      status: 'ready',
      description: 'Text\n\nAfterwards: Tidy up',
      parameters: { names: ['size'], rows: [['S'], ['M']] },
      steps: [{ action: 'Say "hi"\nand wait\nData: 42' }, { action: 'Add', expected: 'Added' }, { action: 'Inner' }],
    });
    const json = {
      suites: [
        {
          id: 1,
          title: 'Top',
          cases: [
            {
              id: 1,
              title: 'From JSON',
              priority: 'undefined',
              severity: 2,
              automation: 'is-not-automated',
              status: 'deprecated',
              tags: [{ title: 'one' }],
              steps: [{ position: 1, action: 'A', expected_result: 'B', data: null, steps: [] }],
              params: { a: ['1', '2'], b: ['x', 'y'] },
              attachments: [{}],
            },
          ],
          suites: [{ id: 2, title: 'Empty', cases: [], suites: [] }],
        },
      ],
      cases: [{ id: 9, title: 'Loose' }],
    };
    const j = (await send(JSON.stringify(json), {}, 'QA')).data;
    expect(j).toMatchObject({ format: 'qase-json', created: 2, suites: 2 });
    expect((await all('QA')).find((k) => k.title === 'From JSON')).toMatchObject({
      severity: 'critical',
      priority: 'medium',
      status: 'retired',
      tags: ['one'],
      parameters: {
        rows: [
          ['1', 'x'],
          ['1', 'y'],
          ['2', 'x'],
          ['2', 'y'],
        ],
      },
    });
  });
  it('what is exported comes back the same, from either format', async () => {
    const shared = (
      await post('/projects/IMP/shared-steps', { title: 'Start', steps: [{ action: 'Go', expected: '' }] })
    ).data;
    const note = (await post('/custom-fields', { name: 'Note', type: 'text', projectKey: 'IMP' })).data;
    await post('/projects/IMP/cases', {
      title: '=1+1, "quoted"',
      preconditions: '- first\n- second',
      steps: [{ shared: shared.id }, { action: '-5 degrees', expected: 'Über' }],
      parameters: { names: ['x'], rows: [['1'], ['2']] },
      custom: { [note.id]: 'yes; really' },
      tags: ['deep'],
      automationId: 'a > b',
    });
    const content = (k: any) => ({ ...k, steps: k.steps.map((x: any) => [x.action, x.expected]) });
    const pickOut = (l: any[]) =>
      l.map(content).map(({ title, preconditions, steps, tags, parameters, priority, suiteName }) => ({
        title,
        preconditions,
        steps,
        tags,
        parameters,
        priority,
        suiteName,
      }));
    const before = await all();
    const csv = await download('format=csv'),
      json = await download('format=json');
    expect(csv).toContain(`"'=1+1, ""quoted"""`);
    expect((await download('format=csv&q=quoted')).split('\r\n')).toHaveLength(4);
    for (const [key, file] of [
      ['BACKA', csv],
      ['BACKB', json],
    ]) {
      await post('/projects', { name: key, key });
      await post('/custom-fields', { name: 'Note', type: 'text', projectKey: key });
      expect((await send(file, {}, key)).data).toMatchObject({ created: before.length, warnings: [] });
      const back = await all(key),
        last = back.find((k) => k.title.startsWith('='));
      expect(Object.values(last.custom)).toEqual(['yes; really']);
      expect(last.automationId).toBe('a > b');
      if (key === 'BACKB') {
        expect(last.steps[0]).toMatchObject({ action: 'Start', steps: [{ action: 'Go' }] });
        expect(pickOut(back)).toEqual(pickOut(before));
      } else expect(last.steps.map((x: any) => x.action)).toEqual(['Go', '-5 degrees']);
    }
  });
  it('takes a few thousand cases', async () => {
    await post('/projects', { name: 'Big', key: 'BIG' });
    const rows = Array.from({ length: 3000 }, (_, i) => `Case ${i},Suite ${i % 40}`);
    expect((await send(`Title,Suite\n${rows.join('\n')}`, {}, 'BIG')).data).toMatchObject({
      created: 3000,
      suites: 40,
    });
  });
});

describe('reading files', () => {
  it('CSV with quotes, line breaks and other separators', () => {
    expect(parseCsv('a,b\r\n"x ""y""\nz",2\n\n,\n')).toEqual([
      ['a', 'b'],
      ['x "y"\nz', '2'],
    ]);
    expect(parseCsv('a\tb\n1,5\t2')).toEqual([
      ['a', 'b'],
      ['1,5', '2'],
    ]);
    const odd = [
      ['+1', ' x ', "'=q", 'a;b'],
      ['@a', '', '-', '"'],
    ];
    expect(parseCsv(toCsv(odd).slice(1))).toEqual(odd);
  });
  it('steps in one cell', () => {
    expect(numbered('1. Open\n2. Close\nslowly').map((x) => x.text)).toEqual(['Open', 'Close\nslowly']);
    expect(numbered('1. "Do\n2. not split"\n2. "Next"').map((x) => x.text)).toEqual(['Do\n2. not split', 'Next']);
    expect(numbered('1. "A"\n\t1. "B"\n2. "C"').map((x) => x.at)).toEqual(['1', '1.1', '2']);
  });
  it('grouped parameters stay in rows', () => {
    expect(
      readParameters([
        {
          type: 'group',
          items: [
            { title: 'user', values: ['a', 'b'] },
            { title: 'pass', values: ['1', '2'] },
          ],
        },
        { type: 'single', item: { title: 'os', values: ['mac'] } },
      ]),
    ).toEqual({
      names: ['user', 'pass', 'os'],
      rows: [
        ['a', '1', 'mac'],
        ['b', '2', 'mac'],
      ],
    });
  });
});

it('an API token can use all of it', async () => {
  const { data } = await post('/tokens', { name: 'Sync', role: 'lead' });
  const bot = client(t.app, data.token);
  expect((await bot('POST', `${P}/filters`, { name: 'x', query: { q: 'pay' } })).status).toBe(422);
  expect((await bot('POST', `${P}/filters`, { name: 'x', query: { q: 'pay' }, shared: true })).status).toBe(201);
  expect((await bot('POST', `${P}/cases/copy`, { numbers: [1] })).status).toBe(201);
});

describe('with the other features', () => {
  it('a rewritten case keeps its shared steps, whatever the model does with them', () => {
    const own = { action: 'Pay', expected: 'Paid' },
      a = { shared: 'a', action: 'Sign in', expected: '', steps: [{ action: 'Go', expected: '' }] },
      b = { ...a, shared: 'b', action: 'Clean up' };
    const [x, , z] = markShared([a, own, b]);
    expect(x.action).toBe('[[shared 1]] Sign in: Go');
    expect(unmarkShared([x, { action: 'Open', expected: '' }, own, z], [a, own, b])).toEqual({
      steps: [a, { action: 'Open', expected: '' }, own, b],
      lost: [],
    });
    expect(unmarkShared([own, x, x, { action: '[[shared 2]] made up', expected: '' }], [a, own, b])).toEqual({
      steps: [own, a],
      lost: [b],
    });
  });
  it('runs with parameters compare entry by entry, and a file goes with one result', async () => {
    await post('/projects', { name: 'Mix', key: 'MIX' });
    await post('/projects/MIX/cases', { title: 'Pay', parameters: { names: ['by'], rows: [['card'], ['cash']] } });
    for (const status of ['passed', 'failed']) {
      const { data: run } = await post('/projects/MIX/runs', { name: status });
      const r = await post(`/projects/MIX/runs/${run.number}/results`, { results: [{ case: 1, variant: 1, status }] });
      expect(r.status).toBe(201);
    }
    const d = (await post('/projects/MIX/defects', { title: 'x', caseNumber: 1, runNumber: 2, variant: 1 })).data;
    expect(d.runVariant).toBe(1);
    const diff = await get('/projects/MIX/runs/2/compare?with=1');
    expect(diff).toMatchObject({ onlyBefore: 0, onlyAfter: 0 });
    expect(diff.cases).toMatchObject([{ variant: 1, title: 'Pay (by: cash)', before: 'passed', after: 'failed' }]);
  });
});
