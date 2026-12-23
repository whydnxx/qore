import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { startBackground } from '../src/background.ts';
import { followPipelines } from '../src/modules/automation/pipelines.ts';
import { storageFrom } from '../src/modules/files/storage.ts';
import { sendAlerts } from '../src/modules/integrations/alerts.ts';
import { KINDS, fakeServices } from './fake-services.ts';
import { eventually, seed, signUp, testApp } from './helpers.ts';

// One workspace can be busy, slow or full without the others noticing.
const world = fakeServices();
const held = new Map<string, Uint8Array>();
let t: Awaited<ReturnType<typeof testApp>>;
let busy: Awaited<ReturnType<typeof signUp>>, calm: Awaited<ReturnType<typeof signUp>>;
beforeAll(async () => {
  t = await testApp({
    fetch: world.fetch,
    files: {
      maxBytes: 1000,
      maxTotal: 1500,
      put: async (key: string, bytes: Uint8Array) => void held.set(key, bytes),
      get: async () => null,
      remove: async () => {},
    } as any,
  });
  busy = await signUp(t.app, 'Busy');
  calm = await signUp(t.app, 'Calm');
  await seed(busy.as);
  await seed(calm.as);
}, 60_000);
afterAll(() => t.db.close());

it('a module that hangs does not hold up the others, and does not start twice', async () => {
  let slow = 0,
    quick = 0;
  const stop = startBackground(
    t.env,
    [
      { name: 'slow', tick: () => (slow++, new Promise(() => {})) },
      { name: 'quick', tick: async () => void quick++ },
    ] as any,
    5,
  );
  try {
    await eventually(() => expect(quick).toBeGreaterThan(3));
    expect(slow).toBe(1);
  } finally {
    stop();
  }
});

it('a long queue of alerts leaves room for the alerts of others', async () => {
  const hook = async (p: typeof busy, name: string, host: string) =>
    (
      await p.as('POST', '/connections', {
        ...KINDS.webhook,
        name,
        values: { ...KINDS.webhook.values, url: `https://${host}/in` },
      })
    ).data.id as string;
  const queue = (connection: string, count: number, age: string) =>
    t.db.tx((sql) =>
      sql(
        `insert into alert_deliveries (workspace_id, connection_id, event, payload, next_at)
         select workspace_id, id, 'test', '{}', now() - $3::interval from connections, generate_series(1, $2::int) where id = $1`,
        [connection, count, age],
      ),
    );
  for (let i = 0; i < 6; i++) await queue(await hook(busy, `Hook ${i}`, `busy${i}.example.com`), 40, '1 hour');
  await queue(await hook(calm, 'Hook', 'calm.example.com'), 1, '1 second');
  await sendAlerts(t.env, 0); // One batch
  const left = await t.db.tx((sql) =>
    sql(`select w.name, count(*)::int as n from alert_deliveries d join workspaces w on w.id = d.workspace_id
         where d.attempts > 0 group by w.name order by w.name`),
  );
  expect(left).toEqual([
    { name: 'Busy Co', n: 24 },
    { name: 'Calm Co', n: 1 },
  ]);
});

describe('pipelines', () => {
  it('on a server that does not answer do not hold up those of others', async () => {
    const start = async (p: typeof busy, host: string, count: number) => {
      const c = (await p.as('POST', '/connections', { kind: 'gitlab', values: { token: 'x', url: `https://${host}` } }))
        .data.id;
      const { data: run } = await p.as('POST', '/projects/SHOP/runs', { name: 'Night' });
      expect(run.number).toBeGreaterThan(0);
      await t.db.tx((sql) =>
        sql(
          `insert into pipeline_runs (workspace_id, project_id, run_id, connection_id, name, provider, repository, ref, status, external_id, next_check_at)
           select c.workspace_id, r.project_id, r.id, c.id, 'E2E', 'gitlab', 'acme/web', 'main', 'queued', '7', now() - interval '1 minute'
           from connections c join runs r on r.workspace_id = c.workspace_id and r.number = $2, generate_series(1, $3::int) where c.id = $1`,
          [c, run.number, count],
        ),
      );
      return c as string;
    };
    let release = () => {};
    const hang = new Promise<void>((r) => (release = r));
    let asked = 0;
    world.broken.set('hang.example.com', async () => (asked++, await hang, new Response('{}', { status: 503 })));
    world.broken.set(
      'quick.example.com',
      () => new Response(JSON.stringify({ id: 7, status: 'running', web_url: 'https://quick.example.com/7' })),
    );
    await start(busy, 'hang.example.com', 60);
    const quick = await start(calm, 'quick.example.com', 1);
    await followPipelines(t.env, 200);
    const state = () => t.db.tx((sql) => sql(`select status from pipeline_runs where connection_id = $1`, [quick]));
    await eventually(async () => expect(await state()).toEqual([{ status: 'running' }]));
    // Only a share of the busy workspace's was asked about, and none more while those still wait.
    expect(asked).toBe(10);
    await followPipelines(t.env, 200);
    expect(asked).toBe(10);
    release();
  });
});

describe('storage', () => {
  const upload = (p: typeof busy, size: number) => {
    const f = new FormData();
    f.append('file', new Blob([new Uint8Array(size)]), 'a.bin');
    return p.as('POST', '/projects/SHOP/attachments', f);
  };
  it('has a limit for each workspace, also for uploads at the same moment', async () => {
    const all = await Promise.all([upload(busy, 900), upload(busy, 900), upload(busy, 900)]);
    expect(all.map((r) => r.status).sort()).toEqual([201, 413, 413]);
    expect(all.find((r) => r.status === 413)!.data.error.code).toBe('storage_full');
    expect(held.size).toBe(1);
    expect((await upload(calm, 900)).status).toBe(201);
  });
  it('reads the limit from the settings', () => {
    expect(storageFrom({ FILES_TOTAL_MB: '100' }).maxTotal).toBe(100e6);
    expect(() => storageFrom({ FILES_TOTAL_MB: '10' })).toThrow('FILES_TOTAL_MB');
    expect(() => storageFrom({ FILES_TOTAL_MB: 'big' })).toThrow('FILES_TOTAL_MB');
  });
});
