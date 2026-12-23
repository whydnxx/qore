import { createHmac } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { gitConnection, tracker } from '../src/modules/integrations/trackers/index.ts';
import { BACKOFF, sendAlerts } from '../src/modules/integrations/alerts.ts';
import { slackMessage } from '../src/modules/integrations/senders.ts';
import { KINDS, fakeServices } from './fake-services.ts';
import { client, seed, signUp, testApp, type Client } from './helpers.ts';
import { githubAddresses } from '../src/modules/integrations/trackers/github.ts';
import { wiki } from '../src/modules/integrations/trackers/base.ts';
import { syncIssues } from '../src/modules/integrations/issue-sync.ts';

const world = fakeServices();
const { app, db, env } = await testApp({ fetch: world.fetch });
let as: Client, lead: Client, viewer: Client, other: Client, projectId: string, caseIds: string[];
const ids: Record<string, string> = {};
const defect = async (title: string, extra = {}) =>
  (await as('POST', '/projects/SHOP/defects', { title, description: 'It breaks', ...extra })).data.number as number;
const issue = (n: number) => `/projects/SHOP/defects/${n}/issue`;
/** Makes everything that waits due now. */
const hurry = () =>
  db.tx(async (sql) => {
    await sql(`update issue_links set next_sync_at = now() - interval '1 second'`);
    await sql(`update alert_deliveries set next_at = now() - interval '1 second' where status = 'waiting'`);
  });

beforeAll(async () => {
  as = (await signUp(app, 'Ana')).as;
  other = (await signUp(app, 'Odd')).as;
  caseIds = (await seed(as)).cases.slice(0, 2).map((c) => c.id);
  projectId = (await as('GET', '/projects')).data[0].id;
  lead = client(app, (await as('POST', '/tokens', { name: 'lead', role: 'lead' })).data.token);
  viewer = client(app, (await as('POST', '/tokens', { name: 'viewer', role: 'viewer' })).data.token);
  for (const [k, v] of Object.entries(KINDS)) ids[k] = (await as('POST', '/connections', v)).data.id;
});
beforeEach(() => world.broken.clear());

describe('connections', () => {
  test.each(Object.keys(KINDS))('%s passes its check', async (k) => {
    expect((await as('POST', `/connections/${ids[k]}/test`)).data).toEqual({ ok: true, error: null });
  });
  test('a failed check says what to do', async () => {
    const said = async (c: object) => {
      const { id } = (await as('POST', '/connections', c)).data,
        r = (await as('POST', `/connections/${id}/test`)).data.error;
      await as('DELETE', `/connections/${id}`);
      return r;
    };
    expect(await said({ kind: 'github', values: { ...KINDS.github.values, token: 'x' } })).toMatch(/refused the token/);
    expect(await said({ kind: 'gitlab', values: { token: 'x', url: 'https://nowhere.example' } })).toMatch(
      /address does not exist/,
    );
    expect(await said({ kind: 'jira', values: { token: 'x', url: 'https://acme.atlassian.net' } })).toMatch(/email/);
    expect(await said({ kind: 'slack', values: { webhook: 'https://hooks.slack.com/services/bad' } })).toMatch(
      /no_service/,
    );
    world.broken.set('git.example.com', () => new Response('<html>Sign in</html>'));
    expect(await said(KINDS.gitlab)).toMatch(/web page/);
    world.broken.set(
      'git.example.com',
      () => new Response(null, { status: 301, headers: { location: 'https://new.example.com/api' } }),
    );
    expect(await said(KINDS.gitlab)).toMatch(/https:\/\/new\.example\.com/);
  });
  test('people who only view do not see a webhook address or an email', async () => {
    const seen = JSON.stringify((await viewer('GET', '/connections')).data);
    expect(seen).toContain('git.example.com');
    expect(seen).not.toMatch(/hook\.example\.com|qa@example\.com|hooks\.slack/);
  });
  test('finds the GitHub API from what people paste', () => {
    expect(githubAddresses('https://github.com').api).toBe('https://api.github.com');
    expect(githubAddresses('https://acme.ghe.com')).toEqual({
      api: 'https://api.acme.ghe.com',
      web: 'https://acme.ghe.com',
    });
    for (const u of ['https://git.acme.test', 'https://git.acme.test/api/v3'])
      expect(githubAddresses(u)).toEqual({ api: 'https://git.acme.test/api/v3', web: 'https://git.acme.test' });
  });
  test('understands issue addresses, and only from the right server', () => {
    const t = (k: keyof typeof KINDS) => {
      const { url = '', ...secrets } = KINDS[k].values as any;
      return tracker(env, { id: '', name: k, kind: k, config: { url }, secrets });
    };
    expect(t('github').parse('https://github.com/acme/shop/pull/7#note')).toBe('acme/shop#7');
    expect(t('github').parse('#7', 'acme/shop')).toBe('acme/shop#7');
    expect(t('github').parse('https://evil.test/acme/shop/issues/7')).toBeNull();
    expect(t('gitlab').parse('https://git.example.com/gitlab/web/team/shop/-/work_items/3')).toBe('web/team/shop#3');
    expect(t('gitlab').parse('https://git.example.com/web/team/shop/-/issues/3')).toBeNull();
    expect(t('jira').parse('https://acme.atlassian.net/browse/web-4')).toBe('WEB-4');
    expect(t('jira').parse('https://acme.atlassian.net/jira/boards/1?selectedIssue=WEB-4')).toBe('WEB-4');
    expect(t('jira').parse('12', 'WEB')).toBe('WEB-12');
  });
  test('gitConnection gives other features the API, and refuses a path that climbs out', async () => {
    const git = gitConnection(env, {
      id: '',
      name: '',
      kind: 'github',
      config: { owner: 'acme' },
      secrets: { token: 'gh-token' },
    });
    expect((await git.repositories('sh')).map((r) => r.value)).toEqual(['acme/shop']);
    expect((await git.api('GET', '/user')).data.login).toBe('qa');
    await expect(git.branches('../..')).rejects.toThrow(/owner\/name/);
  });
});

describe('issues', () => {
  test('destinations: create, check, edit, delete, and who may', async () => {
    const make = (b: object) => as('POST', '/issue-destinations', { projectId, ...b });
    const hub = await make({
      connectionId: ids.github,
      target: 'ACME/shop',
      labels: ['bug'],
      onDone: 'fixed',
      onReopen: 'in_progress',
    });
    expect(hub.data).toMatchObject({ target: 'acme/shop', kind: 'github', projectKey: 'SHOP' });
    ids.toHub = hub.data.id;
    ids.toLab = (await make({ connectionId: ids.gitlab, target: 'web/team/shop', labels: ['a', 'b'] })).data.id;
    const jira = await make({ connectionId: ids.jira, target: 'WEB', issueType: 'bug', labels: ['two words'] });
    expect(jira.data.issueType).toBe('Bug');
    ids.toJira = jira.data.id;
    const bad = async (b: object) => (await make(b)).data.error.fields;
    expect(await bad({ connectionId: ids.github, target: 'acme/quiet' })).toHaveProperty('target');
    expect(await bad({ connectionId: ids.github, target: '../..' })).toHaveProperty('target');
    expect(await bad({ connectionId: ids.slack, target: 'x' })).toHaveProperty('connectionId');
    expect(await bad({ connectionId: ids.github, target: 'acme/shop', onDone: 'nope' })).toHaveProperty('onDone');
    expect((await bad({ connectionId: ids.jira, target: 'WEB', issueType: 'Epic' })).issueType).toMatch(/Bug, Task/);
    expect((await make({ connectionId: ids.github, target: 'acme/shop' })).status).toBe(409);
    const edited = await as('PATCH', `/issue-destinations/${ids.toJira}`, { issueType: 'Task' });
    expect(edited.data).toMatchObject({ issueType: 'Task', labels: ['two words'] });
    expect((await lead('PATCH', `/issue-destinations/${ids.toJira}`, { issueType: 'Bug' })).status).toBe(403);
    expect((await other('PATCH', `/issue-destinations/${ids.toJira}`, { issueType: 'Bug' })).status).toBe(404);
    expect((await as('GET', `/connections/${ids.jira}/issue-targets?search=web`)).data[0].value).toBe('WEB');
    expect((await as('GET', `/connections/${ids.jira}/issue-types?target=WEB`)).data).toEqual(['Bug', 'Task']);
  });
  test('makes a GitHub issue once, with the steps and a way back', async () => {
    const n = await defect('Card is charged twice', { caseNumber: 1 });
    const both = await Promise.all([1, 2].map(() => as('POST', issue(n), { destinationId: ids.toHub })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(world.issues.size).toBe(1);
    const sent = world.issues.get('acme/shop#1')!;
    expect(sent.body.labels).toEqual(['bug']);
    expect(sent.body.body).toContain('It breaks');
    expect(sent.body.body).toContain('1. Do it\n   Expected: It works');
    expect(sent.body.body).toContain(`http://qore.test/w/ana-co/SHOP/defects/${n}`);
    expect((await as('GET', issue(n))).data.link).toMatchObject({ ref: 'acme/shop#1', state: 'open', status: 'Open' });
    expect((await as('GET', `/projects/SHOP/defects/${n}`)).data).toMatchObject({
      externalKey: 'acme/shop#1',
      externalUrl: 'https://github.com/acme/shop/issues/1',
    });
    expect((await viewer('GET', issue(n))).status).toBe(200);
    expect((await viewer('DELETE', issue(n))).status).toBe(403);
    expect((await other('GET', issue(n))).status).toBe(404);
  });
  test('GitLab: does not let a description run a command', async () => {
    const n = await defect('Slow', { description: 'See:\n/close\n/assign @boss' });
    expect((await as('POST', issue(n), { destinationId: ids.toLab })).data.link.ref).toBe('web/team/shop#1');
    const { body } = world.issues.get('web/team/shop#1')!;
    expect(body.description).toContain('\n\\/close\n\\/assign');
    expect(body.labels).toBe('a,b');
  });
  test('Jira: uses its own markup, and passes on what it refuses', async () => {
    const n = await defect('Totals are wrong', { caseNumber: 2 });
    const r = await as('POST', issue(n), { destinationId: ids.toJira });
    expect(r.data.link).toMatchObject({
      ref: 'WEB-1',
      status: 'To Do',
      url: 'https://acme.atlassian.net/browse/WEB-1',
    });
    const { fields } = world.issues.get('WEB-1')!.body;
    expect(fields).toMatchObject({ issuetype: { name: 'Task' }, labels: ['two-words'], project: { key: 'WEB' } });
    expect(fields.description).toContain('h3. Steps\n# Do it\n#* Expected: It works');
    const m = await defect('A strict project');
    const refused = await as('POST', issue(m), { destinationId: ids.toJira });
    expect(refused.status).toBe(422);
    expect(refused.data.error.message).toContain('Team is required.');
    // The claim is gone, so trying again works.
    expect((await as('POST', issue(m), { destinationId: ids.toJira, title: 'Ok now' })).status).toBe(201);
  });
  test('stays under the length Jira allows', () => {
    const steps = Array.from({ length: 500 }, () => ({ action: 'a'.repeat(200), expected: 'b' }));
    const long = wiki({ title: '', description: 'x'.repeat(30_000), steps, links: [], labels: [], issueType: '' });
    expect(long.length).toBeLessThan(32_767);
  });
  test('links an existing issue by address or number, and says when it can not', async () => {
    const n = await defect('Seen before');
    const link = (b: object) => as('PUT', issue(n), b);
    expect((await link({ issue: 'https://example.com/1' })).data.error.fields.issue).toMatch(/full address/);
    expect((await link({ issue: 'https://github.com/acme/shop/issues/99' })).data.error.fields.issue).toMatch(
      /can't find/,
    );
    expect((await link({ issue: '#1', destinationId: ids.toLab })).data.link.ref).toBe('web/team/shop#1');
    expect((await link({ issue: 'WEB-1' })).status).toBe(409);
    expect((await as('DELETE', issue(n))).status).toBe(204);
    expect((await as('GET', `/projects/SHOP/defects/${n}`)).data).toMatchObject({
      externalUrl: null,
      externalKey: null,
    });
    expect((await link({ issue: 'https://acme.atlassian.net/browse/WEB-1' })).data.link.ref).toBe('WEB-1');
    // Typing another address over it drops what QORE knew about the old one.
    await as('PATCH', `/projects/SHOP/defects/${n}`, { externalUrl: 'https://example.com/5' });
    expect((await as('GET', issue(n))).data.link).toBeNull();
    expect((await as('GET', `/projects/SHOP/defects/${n}`)).data.externalKey).toBeNull();
    expect((await as('POST', issue(n), { destinationId: ids.toHub })).status).toBe(409);
  });
  test('brings the status back, and moves the defect as the destination asks', async () => {
    const status = async () => (await as('GET', '/projects/SHOP/defects/1')).data.status;
    const i = world.issues.get('acme/shop#1')!;
    await syncIssues(env);
    expect(await status()).toBe('new');
    i.closed = true;
    i.reason = 'completed';
    await syncIssues(env);
    expect(await status()).toBe('new'); // not due yet
    await hurry();
    await syncIssues(env);
    expect(await status()).toBe('fixed');
    expect((await as('GET', issue(1))).data.link).toMatchObject({ state: 'done', status: 'Closed', error: null });
    const [last] = (await as('GET', '/activity?project=SHOP')).data;
    expect(last).toMatchObject({ summary: 'moved BUG-1 to Fixed because acme/shop#1 was closed' });
    expect(JSON.stringify(last)).toContain('GitHub');
    i.closed = false;
    expect((await as('POST', `${issue(1)}/refresh`)).data.link.state).toBe('open');
    expect(await status()).toBe('in_progress');
    // Someone rejected it in QORE. Closing the issue must not change that.
    await as('PATCH', '/projects/SHOP/defects/1', { status: 'confirmed' });
    await as('PATCH', '/projects/SHOP/defects/1', { status: 'rejected' });
    i.closed = true;
    await as('POST', `${issue(1)}/refresh`);
    expect(await status()).toBe('rejected');
  });
  test('a missing issue marks one link, a bad token or a limit pauses the whole connection', async () => {
    world.issues.delete('acme/shop#1');
    await hurry();
    await syncIssues(env);
    expect((await as('GET', issue(1))).data.link.error).toMatch(/can't find/);
    const state = async (k: string) =>
      (await as('GET', '/connections')).data.find((c: any) => c.id === ids[k]).lastError;
    expect(await state('github')).toBeNull();
    world.broken.set('git.example.com', () => new Response('{}', { status: 429, headers: { 'retry-after': '7200' } }));
    await hurry();
    await syncIssues(env);
    expect(await state('gitlab')).toMatch(/slow down/);
    const [l] = await db.tx((sql) =>
      sql(`select extract(epoch from next_sync_at - now())::int as s from issue_links where connection_id = $1`, [
        ids.gitlab,
      ]),
    );
    expect(l.s).toBeGreaterThan(7100);
    world.broken.clear();
    await hurry();
    await syncIssues(env);
    expect(await state('gitlab')).toBeNull();
  });
  test('removing a connection keeps the link', async () => {
    const n = await defect('Kept'),
      { id } = (await as('POST', '/connections', { ...KINDS.gitlab, name: 'Old' })).data,
      d = (await as('POST', '/issue-destinations', { projectId, connectionId: id, target: 'web/team/shop' })).data;
    const { ref } = (await as('POST', issue(n), { destinationId: d.id })).data.link;
    await as('DELETE', `/connections/${id}`);
    expect((await as('GET', issue(n))).data.link).toMatchObject({ ref, connectionId: null });
    expect((await as('POST', `${issue(n)}/refresh`)).status).toBe(409);
    await hurry();
    await syncIssues(env);
    expect((await as('DELETE', issue(n))).status).toBe(204);
  });
});

describe('alerts', () => {
  const log = async (q = '') => (await as('GET', `/alert-deliveries${q}`)).data;
  const slack = () => world.to('hooks.slack.com').map((c) => c.body);
  let run: number;
  test('create, edit, and who may', async () => {
    const bad = await as('POST', '/alerts', { connectionId: ids.slack, events: [] });
    expect(bad.data.error.fields).toHaveProperty('events');
    expect((await as('POST', '/alerts', { connectionId: ids.github, events: ['run.created'] })).status).toBe(422);
    const a = await as('POST', '/alerts', {
      connectionId: ids.slack,
      projectId,
      events: ['run.finished', 'result.failed'],
      onlyFailures: true,
    });
    expect(a.data).toMatchObject({ enabled: true, projectKey: 'SHOP' });
    ids.alert = a.data.id;
    await as('POST', '/alerts', { connectionId: ids.webhook, events: ['defect.created', 'defect.updated'] });
    // A second alert for the same place must not send the same thing twice.
    await as('POST', '/alerts', { connectionId: ids.webhook, events: ['defect.created'] });
    expect((await lead('GET', '/alerts')).status).toBe(403);
    expect((await other('GET', '/alerts')).data).toEqual([]);
    expect((await other('DELETE', `/alerts/${ids.alert}`)).status).toBe(404);
  });
  test('tells Slack about failures only', async () => {
    const before = slack().length;
    run = (await as('POST', '/projects/SHOP/runs', { name: 'Nightly <!channel>', caseIds })).data.number;
    const record = (results: object[]) => as('POST', `/projects/SHOP/runs/${run}/results`, { results });
    await record([{ case: 1, status: 'passed' }]);
    await sendAlerts(env);
    expect(slack().length).toBe(before);
    await record([
      { case: 1, status: 'failed' },
      { case: 2, status: 'passed' },
    ]);
    await as('PATCH', `/projects/SHOP/runs/${run}`, { status: 'finished' });
    await sendAlerts(env);
    const sent = slack()
      .slice(before)
      .map((b) => JSON.stringify(b));
    expect(sent).toHaveLength(2);
    expect(sent.join()).toContain('SHOP-1 Pay with a saved card failed');
    expect(sent.join()).toContain('1 passed, 1 failed');
    expect(sent.join()).toContain('&lt;!channel&gt;');
    expect(sent.join()).not.toContain('<!channel>');
    expect(sent.join()).toContain(`<http://qore.test/w/ana-co/SHOP/runs/${run}|Open in QORE>`);
  });
  test('signs each webhook, once per place', async () => {
    const before = world.to('hook.example.com').length,
      n = await defect('Signed');
    await sendAlerts(env);
    const got = world.to('hook.example.com').slice(before);
    expect(got).toHaveLength(1);
    const [{ headers, raw, body }] = got;
    expect(headers.get('x-qore-signature')).toBe(
      `sha256=${createHmac('sha256', 'signing-secret')
        .update(`${headers.get('x-qore-timestamp')}.${raw}`)
        .digest('hex')}`,
    );
    expect(headers.get('x-qore-event')).toBe('defect.created');
    expect(body).toMatchObject({
      event: 'defect.created',
      project: 'SHOP',
      url: `http://qore.test/w/ana-co/SHOP/defects/${n}`,
      data: { number: n, title: 'Signed' },
    });
    expect((await log())[0]).toMatchObject({ status: 'sent', attempts: 1, responseStatus: 204 });
  });
  test('tries again with growing waits, then gives up, and a person can resend', async () => {
    world.broken.set('hook.example.com', () => new Response('busy', { status: 503 }));
    await defect('Unlucky');
    for (let i = 0; i <= BACKOFF.length; i++) {
      await sendAlerts(env);
      const [d] = await log();
      expect(d).toMatchObject({
        attempts: i + 1,
        responseStatus: 503,
        status: i < BACKOFF.length ? 'waiting' : 'failed',
      });
      if (i < BACKOFF.length)
        expect(Math.abs((Date.parse(d.nextAt) - Date.now()) / 60_000 - BACKOFF[i])).toBeLessThan(0.2);
      await hurry();
    }
    const calls = world.to('hook.example.com').length;
    await sendAlerts(env);
    expect(world.to('hook.example.com').length).toBe(calls);
    const [d] = await log('?status=failed');
    world.broken.clear();
    expect((await lead('POST', `/alert-deliveries/${d.id}/retry`)).status).toBe(403);
    expect((await other('POST', `/alert-deliveries/${d.id}/retry`)).status).toBe(404);
    await as('POST', `/alert-deliveries/${d.id}/retry`);
    await sendAlerts(env);
    expect((await log())[0]).toMatchObject({ id: d.id, status: 'sent', error: null });
    expect((await as('POST', `/alert-deliveries/${d.id}/retry`)).status).toBe(409);
  });
  test('does not repeat what can never work', async () => {
    await as('PATCH', `/connections/${ids.slack}`, { values: { webhook: 'https://hooks.slack.com/services/gone' } });
    await as('PATCH', `/projects/SHOP/runs/${run}`, { status: 'open' });
    await as('PATCH', `/projects/SHOP/runs/${run}`, { status: 'finished' });
    await sendAlerts(env);
    expect((await log())[0]).toMatchObject({ status: 'failed', attempts: 1 });
    expect((await log())[0].error).toMatch(/no_service/);
  });
  test('two servers never send the same message twice, and one dead place does not block another', async () => {
    const before = world.to('hook.example.com').length;
    for (let i = 0; i < 12; i++) await defect(`Many ${i}`);
    await Promise.all([sendAlerts(env), sendAlerts(env)]);
    expect(world.to('hook.example.com').length - before).toBe(12);
  });
  test('an alert that is off, or gone with its connection, sends nothing', async () => {
    await as('PATCH', `/alerts/${ids.alert}`, { enabled: false });
    const n = (await log()).length;
    await as('PATCH', `/projects/SHOP/runs/${run}`, { status: 'open' });
    await as('PATCH', `/projects/SHOP/runs/${run}`, { status: 'finished' });
    expect((await log()).length).toBe(n);
    await as('DELETE', `/connections/${ids.webhook}`);
    await defect('Quiet');
    expect((await as('GET', '/alerts')).data).toHaveLength(1);
  });
  test('says how many more failed when the list is cut', () => {
    const results = Array.from({ length: 8 }, (_, i) => ({ case: i + 1, title: 't', status: 'failed' }));
    const m = slackMessage({
      event: 'result.recorded',
      at: '',
      workspace: 'W',
      project: 'P',
      actor: { id: null, name: 'CI' },
      summary: 's',
      url: 'http://x.test',
      data: { failed: 60, results },
    });
    expect(JSON.stringify(m)).toContain('and 55 more failed');
  });
});
