import { expect, test } from 'bun:test';
import { seed, signUp, testApp } from './helpers.ts';

const { app } = await testApp();
const rae = await signUp(app, 'Rae'),
  out = await signUp(app, 'Out');
await seed(rae.as);
const P = '/projects/SHOP',
  today = new Date().toISOString().slice(0, 10),
  period = `from=${today}&to=${today}`;
await rae.as('POST', `${P}/runs`, { name: 'One', environment: 'staging' });
await rae.as('POST', `${P}/runs/1/results`, {
  results: [
    { case: 1, status: 'passed' },
    { case: 2, status: 'failed', comment: 'private note' },
    { case: 3, status: 'failed' },
  ],
});
await rae.as('POST', `${P}/runs`, { name: '=cmd()', environment: 'prod' });
await rae.as('POST', `${P}/runs/2/results`, {
  results: [
    { case: 1, status: 'failed' },
    { case: 2, status: 'passed' },
    { case: 3, status: 'failed' },
  ],
});
await rae.as('POST', `${P}/defects`, { title: 'Broken', severity: 'major' });

test('counts results in the period, by day, suite and person, and filters', async () => {
  const { data, status } = await rae.as('GET', `${P}/reports/results?${period}&tz=UTC`);
  expect(status).toBe(200);
  expect(data.totals).toEqual({ passed: 2, failed: 4, blocked: 0, skipped: 0, total: 6, runs: 2, cases: 3 });
  expect(data.days).toEqual([{ day: today, passed: 2, failed: 4, blocked: 0, skipped: 0, opened: 1, closed: 0 }]);
  expect(data.suites.map((s: any) => [s.name, s.passed, s.failed])).toEqual([
    ['Checkout', 2, 2],
    ['Cart', 0, 2],
  ]);
  expect(data.people[0].person.name).toBe('Rae');
  expect(data.defects).toEqual([{ severity: 'major', open: 1, closed: 0 }]);
  expect(data.environments).toEqual(['prod', 'staging']);
  const prod = (await rae.as('GET', `${P}/reports/results?${period}&environment=prod`)).data;
  expect(prod.totals.total).toBe(3);
  await rae.as('PATCH', `${P}/defects/1`, { status: 'rejected' });
  expect((await rae.as('GET', `${P}/reports/results?${period}`)).data.days[0].closed).toBe(1);
});
test('refuses a backwards period, one too long, and an unknown time zone', async () => {
  for (const q of [`from=2026-02-02&to=2026-02-01`, `from=2020-01-01&to=2026-01-01`, `${period}&tz=Mars/Base`])
    expect((await rae.as('GET', `${P}/reports/results?${q}`)).status).toBe(422);
});
test('a day follows the reader, not the server', async () => {
  const r = await rae.as('GET', `${P}/reports/results?from=2026-01-01&to=2026-01-03&tz=Asia/Jakarta`);
  expect(r.data.days.map((d: any) => d.day)).toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);
});
test('the CSV cannot run a formula', async () => {
  const r = await app.request(`/api/v1${P}/reports/results.csv?${period}`, {
    headers: { authorization: `Bearer ${rae.token}`, 'x-qore-workspace': rae.me.workspaces[0].slug },
  });
  const t = await r.text();
  expect(r.headers.get('content-disposition')).toContain('attachment');
  expect(t.trim().split('\r\n')).toHaveLength(7);
  expect(t).toContain(`"'=cmd()"`);
});
test('compares two runs', async () => {
  const { data } = await rae.as('GET', `${P}/runs/2/compare?with=1`);
  expect(data.cases.map((k: any) => [k.number, k.before, k.after])).toEqual([
    [1, 'passed', 'failed'],
    [2, 'failed', 'passed'],
    [3, 'failed', 'failed'],
  ]);
  expect(data).toMatchObject({ onlyBefore: 0, onlyAfter: 0 });
});
test('saves, edits and deletes a report, and keeps it in its workspace', async () => {
  expect((await rae.as('POST', `${P}/reports`, { name: '', lastDays: 7, filter: {} })).status).toBe(422);
  const made = await rae.as('POST', `${P}/reports`, { name: 'Weekly', lastDays: 7, filter: { environment: 'prod' } });
  expect(made.status).toBe(201);
  const url = `${P}/reports/${made.data.id}`;
  expect((await rae.as('PATCH', url, { name: 'Monthly', lastDays: 30 })).data).toMatchObject({
    name: 'Monthly',
    lastDays: 30,
    filter: { environment: 'prod' },
  });
  await seed(out.as);
  expect((await out.as('PATCH', url, { name: 'x' })).status).toBe(404);
  expect((await rae.as('DELETE', url)).status).toBe(204);
  expect((await rae.as('GET', `${P}/reports`)).data).toEqual([]);
});
test('a share link shows the run without names or comments, until it is turned off', async () => {
  const s = (await rae.as('POST', `${P}/runs/1/shares`, { days: 7 })).data,
    token = s.url.split('/share/')[1],
    open = () => app.request(`/api/v1/shared/${token}`);
  const r = await open(),
    t = await r.text();
  expect(r.status).toBe(200);
  expect(JSON.parse(t).cases).toHaveLength(3);
  expect(t).not.toMatch(/Rae|private note/);
  expect(JSON.stringify((await rae.as('GET', `${P}/runs/1/shares`)).data)).not.toContain(token);
  expect((await out.as('DELETE', `${P}/runs/1/shares/${s.id}`)).status).toBe(404);
  expect((await rae.as('DELETE', `${P}/runs/1/shares/${s.id}`)).status).toBe(204);
  expect((await open()).status).toBe(404);
});
