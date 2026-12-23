import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { KINDS } from './fake-services.ts';
import { eventually, seed, signUp, testApp } from './helpers.ts';
import { sendAlerts } from '../src/modules/integrations/alerts.ts';
import { fill } from '@qore/shared/library';
import { parseReport } from '../src/modules/automation/reports.ts';
import { guardedFetch } from '../src/outbound.ts';
import { parseCases } from '../src/modules/library/parse/index.ts';
import { numbered, plain, readParameters, suitePath, zipSteps } from '../src/modules/library/parse/draft.ts';

// Every workspace shares one process, so what one of them sends must stay small in time and memory.
const S = '/projects/SHOP';
let t: Awaited<ReturnType<typeof testApp>>, ana: Awaited<ReturnType<typeof signUp>>;
beforeAll(async () => {
  t = await testApp();
  ana = await signUp(t.app, 'Ana');
  await seed(ana.as);
}, 60_000);
afterAll(() => t.db.close());

/** A body that is sent in parts and says nothing about its length. */
const stream = (chunk: Uint8Array | null, times = 0) =>
  new ReadableStream<Uint8Array>({
    pull(out) {
      if (chunk && times-- > 0) out.enqueue(chunk);
      else if (chunk) out.close();
    },
  });
const send = async (path: string, body: ReadableStream | string, type: string) =>
  t.app.request(`/api/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': type, origin: 'http://qore.test', authorization: `Bearer ${ana.token}` },
    body,
    duplex: 'half',
  } as RequestInit);
const MB = new Uint8Array(1024 * 1024).fill(97);

describe('request bodies', () => {
  it('leave the server free while they are still arriving', async () => {
    for (let i = 0; i < 12; i++) {
      void send(`${S}/import/report`, stream(null), 'multipart/form-data; boundary=x').catch(() => {});
      void send(`${S}/import/cases`, stream(null), 'multipart/form-data; boundary=x').catch(() => {});
    }
    await Bun.sleep(50);
    expect((await t.app.request('/api/v1/health')).status).toBe(200);
  });
  it('have a limit, whether or not they say how long they are', async () => {
    const big = JSON.stringify({ email: 'a@example.com', password: 'x'.repeat(2 * 1024 * 1024) });
    expect((await send('/auth/login', big, 'application/json')).status).toBe(413);
    expect((await send('/auth/login', stream(MB, 200), 'application/json')).status).toBe(413);
    expect((await send(`${S}/import/report`, stream(MB, 200), 'application/json')).status).toBe(413);
    expect((await send(`${S}/cases`, stream(MB, 200), 'application/json')).status).toBe(413);
  });
});

describe('a called server', () => {
  it('only fails its own call when its answer makes no sense', async () => {
    const server = createServer((s) => {
      s.on('error', () => {});
      s.once('data', () => s.end('HTTP/1.1 700 Odd\r\ncontent-length: 0\r\n\r\n'));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as { port: number };
    try {
      await expect(guardedFetch('127.0.0.1')(`http://127.0.0.1:${port}/`)).rejects.toThrow('fetch failed');
    } finally {
      server.close();
    }
  });
  it('is not sent the same alert for ever when that stops QORE each time', async () => {
    const hook = (await ana.as('POST', '/connections', { ...KINDS.webhook, name: 'Hook' })).data;
    const made = await ana.as('POST', '/alerts', { connectionId: hook.id, events: ['run.created'] });
    expect(made.status).toBe(201);
    await ana.as('POST', `${S}/runs`, { name: 'Night' });
    await t.db.tx((sql) => sql(`update alert_deliveries set attempts = 6`));
    await sendAlerts(t.env);
    await eventually(async () => {
      const [d] = (await ana.as('GET', '/alert-deliveries')).data;
      expect(d).toMatchObject({ status: 'failed', attempts: 7 });
    });
  });
});

/** Runs something and gives how long it took, in ms. The limits below are far from both the old times and the new ones. */
const timed = async (fn: () => unknown) => {
  const from = performance.now();
  await fn();
  return performance.now() - from;
};
const file = async (text: string, extra: Record<string, string> = { preview: 'true' }) => {
  const f = new FormData();
  f.append('file', new Blob([text]), 'cases');
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return ana.as('POST', `${S}/import/cases`, f);
};
const csv = (text: string) => parseCases(new TextEncoder().encode(text), [], null);

describe('files of cases', () => {
  it('with long text are read in one go', async () => {
    const mb = (s: string) => s.repeat(Math.ceil(1_000_000 / s.length));
    for (const [name, read] of Object.entries({
      'tags that never end': () => plain(`<b>x</b> ${mb('<p ')}`),
      'list tags that never end': () => plain(`<b>x</b> ${mb('<li ')}`),
      'spaces before a suite': () => suitePath(`a${mb(' ')}b`),
      'an open quote': () => numbered(`1. "${mb('a\n')}`),
      'plain lines': () => numbered(`1. a\n${mb('b\n')}`),
      'spaces before a line separator': () => numbered(`1.${mb(' ')}\u2028x`),
      'a long number': () => numbered(`${mb('1')}. a\n${'\t1. b\n'.repeat(1000)}`),
      'one entry of data for many steps': () => zipSteps('1. a\n'.repeat(200), '', `1. ${mb('x')}`),
      'blank lines in a step': () => csv(`title,steps\nA,"1. x${mb('\n')}"`),
    })) {
      const took = await timed(read);
      expect(took, name).toBeLessThan(1000);
    }
  });
  it('still read the same words, quotes and numbers', () => {
    expect(plain('<ul><li>One</li><li class="x">Two</li></ul><p>a &lt; b')).toBe('- One\n- Two\na < b');
    expect(plain('<b>x</b> 3 <p and more')).toBe('x 3 <p and more');
    expect(suitePath('A > B / C>D')).toEqual(['A', 'B', 'C', 'D']);
    expect(numbered('1. "Say ""hi""\n2. not a step"\n2. Next\n\t1. Inside')).toEqual([
      { at: '1', text: 'Say "hi"\n2. not a step' },
      { at: '2', text: 'Next' },
      { at: '2.1', text: 'Inside' },
    ]);
    expect(zipSteps('1. a\n2. b', '1. x', '2. d')).toEqual([
      { action: 'a', expected: 'x' },
      { action: 'b\nData: d', expected: '' },
    ]);
    expect(readParameters({ os: ['mac', 'win'], browser: ['ff'] })).toEqual({
      names: ['os', 'browser'],
      rows: [
        ['mac', 'ff'],
        ['win', 'ff'],
      ],
    });
  });
  it('say no to too many columns, levels and combinations before working on them', async () => {
    const wide = (cols: number, rows: number) =>
      `title,${Array.from({ length: cols - 1 }, (_, i) => `c${i}`).join(',')}\n${'a\n'.repeat(rows)}`;
    let r = await file(wide(8000, 8000));
    expect([r.status, r.data.error.message]).toEqual([422, expect.stringContaining('1,000 columns')]);
    expect(await timed(() => csv(wide(1000, 8000)))).toBeLessThan(1500);
    r = await file(`title,suite\nA,${'a>'.repeat(4000)}`);
    expect([r.status, r.data.error.message]).toEqual([422, expect.stringContaining('20 levels')]);
    const chain = Array.from({ length: 800 }, (_, i) => `${i},s,${i + 1},1,`).join('\n');
    r = await file(`suite_id,suite,suite_parent_id,suite_without_cases,title\n${chain}\n0,,,,A`);
    expect([r.status, r.data.error.message]).toEqual([422, expect.stringContaining('20 levels')]);
    const steps = `{"action":"a","steps":[`.repeat(4000) + ']}'.repeat(4000);
    r = await file(`{"suites":[],"cases":[{"title":"A","steps":[${steps}]}]}`);
    expect([r.status, r.data.error.message]).toEqual([422, expect.stringContaining('Steps')]);
    const parameters = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`p${i}`, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]]),
    );
    r = await file(JSON.stringify({ suites: [], cases: [{ title: 'A', parameters }] }));
    expect(r.status).toBe(201);
    expect(r.data.warnings.join()).toContain('100 combinations');
  });
  it('repeat only the start of a heading in every case', () => {
    const { drafts } = parseCases(new TextEncoder().encode(`title,${'h'.repeat(5000)}\nA,x`), [], ['title', 'note']);
    expect(drafts[0].description).toBe(`${'h'.repeat(120)}: x`);
  });
  it('cannot bring in a status that every object has', async () => {
    const r = await file('title,status\nOdd one,constructor', {});
    expect(r.data.warnings.join()).toContain('"constructor"');
    const w = (await ana.as('GET', '/workflows')).data.case;
    expect((await ana.as('PUT', '/workflows/case', w)).status).toBeLessThan(300);
  });
});

it('suites are at most 20 levels deep, however they get there', async () => {
  const add = (parentId: string | null) => ana.as('POST', `${S}/suites`, { name: 'x', parentId });
  let id: string | null = null;
  for (let n = 0; n < 20; n++) id = (await add(id)).data.id;
  expect((await add(id)).status).toBe(422);
  const top = (await add(null)).data.id;
  await add(top);
  expect((await ana.as('PATCH', `${S}/suites/${id}`, { parentId: top })).status).toBe(200);
  expect((await ana.as('PATCH', `${S}/suites/${top}`, { parentId: id })).status).toBe(422);
});

async function setParameters(n: number, parameters: unknown) {
  const { version } = (await ana.as('GET', `${S}/cases/${n}`)).data;
  expect((await ana.as('PATCH', `${S}/cases/${n}`, { version, parameters })).status).toBe(200);
}
describe('reports', () => {
  const test = (status = 'expected') => ({ status, results: [{ duration: 1 }] });
  it('with long or deep titles stay small', async () => {
    const nested = (levels: number, title: string): any =>
      levels ? { title, suites: [nested(levels - 1, title)] } : { title, specs: [{ title: 'last', tests: [test()] }] };
    const out = parseReport(JSON.stringify({ suites: [nested(50, 'g'.repeat(5000))] }));
    expect(out[0].title).toHaveLength(400);
    expect(() => parseReport(JSON.stringify({ suites: [nested(500, 'g')] }))).toThrow('nested too deeply');
    const spec = (tests: number) => ({
      title: 't'.repeat(100_000),
      tags: ['x'.repeat(100_000)],
      tests: Array(tests).fill(test()),
    });
    expect(
      await timed(() => parseReport(JSON.stringify({ suites: [{ title: 'a', specs: [spec(9000)] }] }))),
    ).toBeLessThan(2000);
    expect(() => parseReport(JSON.stringify({ suites: [{ title: 'a', specs: [spec(10_001)] }] }))).toThrow('10,000');
  });
  it('do not take a status from what every object has', () => {
    const [one] = parseReport(
      JSON.stringify({ suites: [{ title: 'a', specs: [{ title: 'b', tests: [test('constructor')] }] }] }),
    );
    expect(one.status).toBe('failed');
  });
  it('cannot turn one test into thousands of results', async () => {
    const send = (body: unknown) => ana.as('POST', `${S}/import/report`, form(JSON.stringify(body)));
    const form = (text: string) => {
      const f = new FormData();
      f.append('file', new Blob([text]), 'report');
      return f;
    };
    const names = (n: number) => Array.from({ length: n }, (_, i) => `SHOP-${i + 1}`).join(' ');
    const many = (tests: number, title: (i: number) => string) => ({
      suites: [
        { title: 'a.spec.ts', specs: Array.from({ length: tests }, (_, i) => ({ title: title(i), tests: [test()] })) },
      ],
    });
    const wide = {
      ...many(1, () => 'x'),
      suites: [{ title: 'a', specs: [{ title: 'x', tags: names(51).split(' '), tests: [test()] }] }],
    };
    let r = await send(wide);
    // 50 tags are read at most, and the title could name more.
    expect(r.status).toBe(201);
    wide.suites[0].specs[0].title = 'SHOP-99';
    r = await send(wide);
    expect([r.status, r.data.error.message]).toEqual([422, 'One test can name up to 50 cases.']);

    const rows = Array.from({ length: 100 }, (_, i) => [String(i)]);
    for (const n of [1, 2, 3]) await setParameters(n, { names: ['n'], rows });
    const before = (await ana.as('GET', `${S}/runs`)).data.length;
    r = await send(many(100, (i) => `SHOP-1 SHOP-2 SHOP-3 no ${i}`));
    expect([r.status, r.data.error?.message]).toEqual([422, expect.stringContaining('names too many cases')]);
    expect((await ana.as('GET', `${S}/runs`)).data.length).toBe(before);
  });
  it('keep what a test said once, however many results it counts for', async () => {
    const run = (await ana.as('POST', `${S}/automation/runs`, { name: 'Loud' })).data,
      message = 'It broke. '.repeat(400).trim();
    await ana.as('POST', `${S}/runs/${run.number}/automation/results`, {
      results: [{ title: 'SHOP-1 SHOP-2 SHOP-3 loud', status: 'failed', message }],
    });
    const [kept] = await t.db.tx((sql) =>
      sql(
        `select (select count(*)::int from results where run_id = r.id) as results, (select count(*)::int from result_messages where run_id = r.id) as messages,
          (select sum(length(comment))::int from results where run_id = r.id) + (select coalesce(sum(length(comment)), 0)::int from run_cases where run_id = r.id) as copies
        from runs r join projects p on p.id = r.project_id where r.number = $1`,
        [run.number],
      ),
    );
    expect(kept).toEqual({ results: 300, messages: 1, copies: 0 });
    // Everyone who reads it still sees it.
    const seen = async () => (await ana.as('GET', `${S}/runs/${run.number}`)).data.cases;
    expect(new Set((await seen()).map((k: any) => k.comment))).toEqual(new Set([message]));
    const history = (await ana.as('GET', `${S}/runs/${run.number}/cases/2/results`)).data;
    expect(history[0].comment).toBe(message);
    expect((await ana.as('GET', `${S}/cases/2/automation`)).data.recent[0].message).toBe(message);
    // A person's own comment, or none, takes its place.
    await ana.as('POST', `${S}/runs/${run.number}/results`, { results: [{ case: 2, status: 'passed' }] });
    expect((await seen()).filter((k: any) => k.number === 2 && k.comment)).toEqual([]);
    expect((await ana.as('DELETE', `${S}/runs/${run.number}`)).status).toBeLessThan(300);
    expect(
      await t.db.tx((sql) => sql(`select 1 from result_messages where run_id not in (select id from runs)`)),
    ).toEqual([]);
  });
  it('for one case cost in line with their number, and a person still decides', async () => {
    const run = (await ana.as('POST', `${S}/automation/runs`, { name: 'Load' })).data,
      add = (from: number, n: number) =>
        ana.as('POST', `${S}/runs/${run.number}/automation/results`, {
          results: Array.from({ length: n }, (_, i) => ({ title: `SHOP-1 no ${from + i}`, status: 'passed' })),
        });
    await setParameters(1, { names: [], rows: [] });
    for (let n = 0; n < 4; n++) expect((await add(n * 1000, 1000)).status).toBe(201);
    expect(await timed(() => add(4000, 1000))).toBeLessThan(3000);
    await ana.as('POST', `${S}/runs/${run.number}/results`, { results: [{ case: 1, status: 'blocked' }] });
    expect((await ana.as('GET', `${S}/runs/${run.number}`)).data.cases[0].status).toBe('blocked');
    // Only what arrives after the person's result counts.
    await add(0, 1);
    expect((await ana.as('GET', `${S}/runs/${run.number}`)).data.cases[0].status).toBe('passed');
  }, 60_000);
});

describe('a run', () => {
  const start = (caseIds: string[]) => ana.as('POST', `${S}/runs`, { name: 'Big', caseIds });
  const count = async () => (await ana.as('GET', `${S}/runs?limit=100`)).data.length;
  const add = async (body: object) => (await ana.as('POST', `${S}/cases`, { title: 'Big', ...body })).data;
  const sets = Array.from({ length: 100 }, () => ['v'.repeat(1000)]);

  it('is refused before it is built when filling in the values makes it too large', async () => {
    const before = await count(),
      one = await add({
        parameters: { names: ['a'], rows: sets },
        steps: Array.from({ length: 5 }, () => ({ action: '{{a}}'.repeat(1000), expected: '' })),
      });
    let r = await start([one.id]);
    expect([r.status, r.data.error.message]).toEqual([422, expect.stringContaining('over 1 MB')]);
    const some = [];
    for (let i = 0; i < 6; i++)
      some.push(
        await add({
          parameters: { names: ['a'], rows: sets },
          steps: [{ action: '{{ A }}'.repeat(100), expected: '' }],
        }),
      );
    r = await start(some.map((k) => k.id));
    expect([r.status, r.data.error.message]).toEqual([422, expect.stringContaining('50 MB')]);
    expect(await count()).toBe(before);
    r = await start([some[0].id]);
    expect(r.status).toBe(201);
    const { cases } = (await ana.as('GET', `${S}/runs/${r.data.number}`)).data;
    expect(cases).toHaveLength(100);
    expect(cases.map((k: any) => k.variant)).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(cases[99].steps[0].action).toBe('v'.repeat(100_000));
  });
  it('takes a limited number of results at once, and shows the last of two for one case', async () => {
    const k = await add({ parameters: { names: ['a'], rows: sets.map((_, i) => [String(i)]) } }),
      { number } = (await start([k.id])).data,
      send = (n: number, last = {}) =>
        ana.as('POST', `${S}/runs/${number}/results`, {
          results: [
            ...Array.from({ length: n }, () => ({ case: k.number, status: 'passed' })),
            { case: k.number, status: 'failed', comment: 'no', ...last },
          ],
        });
    const r = await send(100);
    expect([r.status, r.data.error.message]).toEqual([422, expect.stringContaining('10,000')]);
    expect((await send(1, { variant: 3 })).data.counts).toMatchObject({ passed: 99, failed: 1 });
    expect((await ana.as('GET', `${S}/runs/${number}/cases/${k.number}/results?variant=3`)).data).toHaveLength(2);
  });
});

describe('shared steps', () => {
  it('are not sent hundreds of times over, and are counted once for each case', async () => {
    const steps = Array.from({ length: 100 }, () => ({ action: 'a'.repeat(5000), expected: 'b'.repeat(5000) })),
      { id } = (await ana.as('POST', `${S}/shared-steps`, { title: 'Long', steps })).data;
    const k = (
      await ana.as('POST', `${S}/cases`, {
        title: 'Repeats',
        steps: Array.from({ length: 200 }, () => ({ action: '', expected: '', shared: id })),
      })
    ).data;
    const read = JSON.stringify((await ana.as('GET', `${S}/cases/${k.number}`)).data);
    expect(read.length).toBeLessThan(7e6);
    expect(read).toContain('Too long to show here');
    expect((await ana.as('GET', `${S}/shared-steps`)).data.find((s: any) => s.id === id).used).toBe(1);
    const all = await ana.as('GET', `${S}/export/cases?format=json`);
    expect([all.status, all.data.error.message]).toEqual([422, expect.stringContaining('50 MB')]);
  });
  it('have a pattern for values that stays quick', async () => {
    const text = `{{${' '.repeat(100_000)}`;
    expect(await timed(() => fill(text, ['a'], ['b']))).toBeLessThan(200);
    expect(fill('{{ a }}{{A}}{{b}}{{ }}', ['a'], ['x'])).toBe('xx{{b}}{{ }}');
  });
});

it('copying and changing cases has a limit on their text', async () => {
  const steps = Array.from({ length: 200 }, () => ({ action: 'a'.repeat(5000), expected: 'b'.repeat(5000) })),
    { number } = (await ana.as('POST', `${S}/cases`, { title: 'Large', steps })).data,
    all: number[] = [number];
  while (all.length < 11) {
    const r = await ana.as('POST', `${S}/cases/copy`, { numbers: all.slice(0, 4) });
    expect(r.status).toBe(201);
    all.push(...r.data.numbers);
  }
  expect((await ana.as('POST', `${S}/cases/copy`, { numbers: all })).status).toBe(422);
  expect((await ana.as('POST', `${S}/cases/bulk`, { numbers: all, set: { priority: 'low' } })).status).toBe(422);
}, 60_000);
