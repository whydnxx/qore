import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'bun:test';
import files from '../src/modules/files/index.ts';
import { dispositionOf, fileName, fileType } from '../src/modules/files/attachments.ts';
import { emailFor } from '../src/modules/files/notifications.ts';
import { memoryStore, type Message } from '../src/modules/files/services.ts';
import { mailerFrom } from '../src/modules/files/smtp.ts';
import { diskStore, s3Store, storageFrom } from '../src/modules/files/storage.ts';
import { splitMentions, withDefaults, type Notification } from '@qore/shared/files';
import { client, seed, signUp, testApp, type Client } from './helpers.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
type Content = string | Uint8Array<ArrayBuffer>;
const form = (content: Content, name = 'shot.png', type = '') => {
  const f = new FormData();
  f.append('file', new File([content], name, { type }));
  return f;
};
type Person = Awaited<ReturnType<typeof signUp>>;
let t: Awaited<ReturnType<typeof testApp>>,
  store: ReturnType<typeof memoryStore>,
  sent: Message[],
  mailFails = false;
let ana: Person, tess: Person, tom: Person, vic: Person, eve: Person;
const P = '/projects/SHOP';
const upload = (as: Client, query = '', content: Content = PNG, name?: string) =>
  as('POST', `${P}/attachments${query}`, form(content, name));
const inbox = async (p: Person, q = '') => (await p.as('GET', `/notifications${q}`)).data as Notification[];
const clear = async () => {
  for (const p of [ana, tess, tom, vic]) await p.as('POST', '/notifications/read', {});
  await t.db.tx((sql) => sql(`delete from notifications`));
  sent.length = 0;
};
const raw = (as: Client, path: string) =>
  t.app.request(`/api/v1${path}`, { headers: { authorization: `Bearer ${as.token}` } });

beforeAll(async () => {
  store = memoryStore(1000);
  sent = [];
  t = await testApp({
    files: store,
    async mail(m) {
      if (mailFails) throw new Error('mailbox on fire');
      sent.push(m);
    },
  });
  ana = await signUp(t.app, 'Ana');
  const join = async (name: string, role: string) => {
    const { data } = await ana.as('POST', '/invites', { email: `${name.toLowerCase()}@example.com`, role });
    return signUp(t.app, name, { invite: data.url.split('/').pop() });
  };
  tess = await join('Tess', 'tester');
  tom = await join('Tom', 'tester');
  vic = await join('Vic', 'viewer');
  eve = await signUp(t.app, 'Eve');
  await seed(ana.as);
  await seed(eve.as);
});

describe('attachments', () => {
  it('attach to a case, list, download and delete', async () => {
    const up = await upload(ana.as, '?type=case&ref=1', PNG, 'C:\\shots\\Pay "now".png');
    expect(up).toMatchObject({
      status: 201,
      data: { name: 'Pay "now".png', type: 'image/png', size: PNG.length, on: 'case', by: { name: 'Ana' } },
    });
    expect((await vic.as('GET', `${P}/attachments?type=case&ref=1`)).data).toHaveLength(1);
    const got = await raw(vic.as, `${P}/attachments/${up.data.id}`);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG);
    expect(got.headers.get('content-disposition')).toBe(
      `attachment; filename="Pay _now_.png"; filename*=UTF-8''Pay%20%22now%22.png`,
    );
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await ana.as('GET', '/activity')).data[0].summary).toBe('attached Pay "now".png to SHOP-1');
    expect((await tess.as('DELETE', `${P}/attachments/${up.data.id}`)).status).toBe(403);
    expect((await ana.as('DELETE', `${P}/attachments/${up.data.id}`)).status).toBe(204);
    expect((await ana.as('GET', `${P}/attachments/${up.data.id}`)).status).toBe(404);
    expect(store.held.size).toBe(1);
    await files.tick(t.env);
    expect(store.held.size).toBe(0);
  });
  it('follow roles and workspaces', async () => {
    expect((await upload(vic.as)).status).toBe(403);
    expect((await upload(tess.as, '?type=case&ref=1')).status).toBe(403);
    const f = (await upload(ana.as, '?type=case&ref=2')).data;
    expect((await eve.as('GET', `${P}/attachments/${f.id}`)).status).toBe(404);
    expect((await eve.as('DELETE', `${P}/attachments/${f.id}`)).status).toBe(404);
    expect((await eve.as('GET', `${P}/attachments?type=case&ref=2`)).data).toEqual([]);
    const { data } = await ana.as('POST', `${P}/comments/case/2`, { body: 'x' });
    expect((await upload(eve.as, `?type=comment&ref=${data.id}`)).status).toBe(404);
  });
  it('refuse what is too large, empty or not a file', async () => {
    expect((await upload(ana.as, '', new Uint8Array(1001))).status).toBe(413);
    // Without a length header, the bytes themselves are counted.
    const over = await t.app.request(`/api/v1${P}/attachments`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ana.token}`, 'content-type': 'multipart/form-data; boundary=x' },
      body: new ReadableStream({
        pull: (c) => c.enqueue(new Uint8Array(50_000)),
      }),
      duplex: 'half',
    } as RequestInit);
    expect(over.status).toBe(413);
    expect((await upload(ana.as, '', new Uint8Array(0))).status).toBe(422);
    expect((await ana.as('POST', `${P}/attachments`, { file: 'no' })).status).toBe(422);
    expect((await upload(ana.as, '?type=case')).status).toBe(422);
    expect((await upload(ana.as, '?type=defect&ref=999')).status).toBe(404);
    expect((await ana.as('GET', '/attachment-limits')).data).toEqual({ maxBytes: 1000 });
  });
  it('take the type from the content', () => {
    const text = (s: string) => fileType(new TextEncoder().encode(s));
    expect(fileType(PNG)).toBe('image/png');
    expect(text('<svg onload="alert(1)">')).toBe('text/plain');
    expect(text('<html><script>')).toBe('text/plain');
    expect(text('héllo')).toBe('text/plain');
    expect(fileType(new Uint8Array([1, 0, 2]))).toBe('application/octet-stream');
    // A character cut by the end of the sample is still text.
    expect(text('a'.repeat(8191) + 'é')).toBe('text/plain');
  });
  it('clean names', () => {
    expect(fileName('../../etc/passwd')).toBe('passwd');
    expect(fileName('a\r\nb\u202egnp.exe')).toBe('abgnp.exe');
    expect(fileName('..')).toBe('file');
    expect(fileName(`${'x'.repeat(300)}.png`)).toMatch(/^x{176}\.png$/);
    expect(dispositionOf('résumé.pdf')).toBe(
      `attachment; filename="r_sum_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`,
    );
  });
  it('are posted with a comment, and only by the one who uploaded them', async () => {
    const f = (await upload(tess.as)).data;
    expect(f.on).toBeNull();
    expect((await tom.as('GET', `${P}/attachments/${f.id}`)).status).toBe(404);
    expect((await tom.as('DELETE', `${P}/attachments/${f.id}`)).status).toBe(404);
    expect((await tom.as('POST', `${P}/comments/case/1`, { body: 'mine', attachmentIds: [f.id] })).status).toBe(422);
    const c = await tess.as('POST', `${P}/comments/case/1`, { attachmentIds: [f.id] });
    expect(c).toMatchObject({ status: 201, data: { body: '', files: [{ id: f.id, on: 'comment' }] } });
    expect((await tess.as('POST', `${P}/comments/case/1`, { body: 'twice', attachmentIds: [f.id] })).status).toBe(422);
    expect((await tess.as('POST', `${P}/comments/case/1`, { body: ' ' })).status).toBe(422);
    expect((await tom.as('GET', `${P}/comments/case/1`)).data.at(-1).files[0].name).toBe('shot.png');
    await tess.as('DELETE', `${P}/comments/${c.data.id}`);
    expect((await tess.as('GET', `${P}/attachments/${f.id}`)).status).toBe(404);
  });
  it('go with a result, show on its defect, and with an API token', async () => {
    const run = (await ana.as('POST', `${P}/runs`, { name: 'Smoke' })).data.number;
    const token = (await ana.as('POST', '/tokens', { name: 'CI', role: 'tester' })).data.token,
      ci = client(t.app, token);
    const a = (await upload(ci)).data;
    expect(
      (
        await tess.as('POST', `${P}/runs/${run}/results`, {
          results: [{ case: 1, status: 'failed', attachmentIds: [a.id] }],
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await ci('POST', `${P}/runs/${run}/results`, {
          results: [{ case: 1, status: 'failed', attachmentIds: [a.id] }],
        })
      ).status,
    ).toBe(201);
    const [r] = (await ana.as('GET', `${P}/runs/${run}/cases/1/results`)).data;
    expect(r.files).toMatchObject([{ id: a.id, by: null, on: 'result' }]);
    const b = (await upload(tess.as, '', 'log line', 'app.log')).data;
    const d = (
      await tess.as('POST', `${P}/defects`, { title: 'Broken', caseNumber: 1, runNumber: run, attachmentIds: [b.id] })
    ).data;
    expect(
      (await ana.as('GET', `${P}/attachments?type=defect&ref=${d.number}`)).data.map((f: any) => [f.name, f.on]),
    ).toEqual([
      ['shot.png', 'result'],
      ['app.log', 'defect'],
    ]);
    // More can be added to a result later.
    expect((await upload(tess.as, `?type=result&ref=${r.id}`)).status).toBe(201);
  });
  it('leave storage when a parent goes, and when a draft is a day old', async () => {
    await files.tick(t.env);
    const before = store.held.size,
      d = (await ana.as('POST', `${P}/defects`, { title: 'Short-lived' })).data;
    await upload(ana.as, `?type=defect&ref=${d.number}`);
    const c = (
      await ana.as('POST', `${P}/comments/defect/${d.number}`, {
        body: 'x',
        attachmentIds: [(await upload(ana.as)).data.id],
      })
    ).data;
    const draft = (await upload(ana.as)).data;
    expect(store.held.size).toBe(before + 3);
    await ana.as('DELETE', `${P}/defects/${d.number}`);
    await t.db.tx((sql) =>
      sql(`update attachments set created_at = now() - interval '2 days' where id = $1`, [draft.id]),
    );
    await files.tick({ ...t.env }); // A new object, so the hourly part runs too.
    expect(store.held.size).toBe(before);
    expect(await t.db.tx((sql) => sql(`select 1 from comments where id = $1`, [c.id]))).toEqual([]);
  });
  it('say so when storage fails, and try removing again later', async () => {
    const broken = await testApp({
      files: {
        ...store,
        put: async () => {
          throw new Error('disk full');
        },
      },
    });
    const z = await signUp(broken.app, 'Zed');
    await seed(z.as);
    const quiet = console.error;
    console.error = () => {};
    expect((await z.as('POST', `${P}/attachments`, form(PNG))).status).toBe(502);
    expect(await broken.db.tx((sql) => sql(`select 1 from attachments`))).toEqual([]);
    const f = (await upload(ana.as)).data;
    await ana.as('DELETE', `${P}/attachments/${f.id}`);
    await files.tick({
      ...t.env,
      files: {
        ...store,
        remove: async () => {
          throw new Error('down');
        },
      },
    });
    console.error = quiet;
    expect(await t.db.tx((sql) => sql(`select next_try_at > now() as later from file_trash`))).toEqual([
      { later: true },
    ]);
    await t.db.tx((sql) => sql(`update file_trash set next_try_at = now()`));
    await files.tick(t.env);
    expect(await t.db.tx((sql) => sql(`select 1 from file_trash`))).toEqual([]);
  });
});

describe('mentions', () => {
  it('match people in this workspace by name or email', async () => {
    const say = async (body: string, extra = {}) =>
      (await ana.as('POST', `${P}/comments/case/3`, { body, ...extra })).data.mentions.map((m: any) => m.name);
    expect(await say('@tess and @Tom, look')).toEqual(['Tess', 'Tom']);
    expect(await say('@tom@example.com')).toEqual(['tom@example.com']);
    expect(await say('mail me@tom or @Tommy or @Eve')).toEqual([]);
    expect(await say('no one')).toEqual([]);
  });
  it('prefer the longest name, and the person who was picked', async () => {
    const add = async (name: string, email: string) => {
      const { data } = await ana.as('POST', '/invites', { email, role: 'tester' });
      const r = await signUp(t.app, email.split('@')[0], { name, invite: data.url.split('/').pop() });
      return r.id;
    };
    const one = await add('Tess Lima', 'lima1@example.com'),
      two = await add('Tess Lima', 'lima2@example.com');
    const ids = async (mentions?: string[]) =>
      (await ana.as('POST', `${P}/comments/case/3`, { body: 'Ask @Tess Lima.', mentions })).data.mentions
        .map((m: any) => m.id)
        .sort();
    expect(await ids()).toEqual([one, two].sort());
    expect(await ids([two])).toEqual([two]);
    expect(await ids([tom.id])).toEqual([one, two].sort());
  });
  it('are split for display', () => {
    expect(splitMentions('Hi @Ana Lima, a@ana', ['Ana', 'Ana Lima'])).toEqual([
      { text: 'Hi ', mention: false },
      { text: '@Ana Lima', mention: true },
      { text: ', a@ana', mention: false },
    ]);
  });
  it('can be added by editing your own comment', async () => {
    await clear();
    const c = (await ana.as('POST', `${P}/comments/case/3`, { body: 'Hi @Tess' })).data;
    expect((await tess.as('PATCH', `${P}/comments/${c.id}`, { body: 'x' })).status).toBe(403);
    expect((await eve.as('PATCH', `${P}/comments/${c.id}`, { body: 'x' })).status).toBe(404);
    expect((await ana.as('PATCH', `${P}/comments/${c.id}`, { body: '' })).status).toBe(422);
    const e = await ana.as('PATCH', `${P}/comments/${c.id}`, { body: 'Hi @Tess and @Tom' });
    expect(e.data.editedAt).toBeTruthy();
    expect(e.data.mentions).toHaveLength(2);
    expect((await inbox(tess)).filter((n) => n.commentId === c.id)).toHaveLength(1);
    expect((await inbox(tom)).filter((n) => n.kind === 'mentioned')).toHaveLength(1);
  });
});

describe('notifications', () => {
  it('tell people about mentions and replies, once each and never about themselves', async () => {
    await clear();
    const d = (await tess.as('POST', `${P}/defects`, { title: 'Total is wrong', assigneeId: tom.id })).data;
    expect(await inbox(tom)).toMatchObject([
      { kind: 'assigned', actor: 'Tess', subject: 'defect', number: d.number, title: 'Total is wrong', read: false },
    ]);
    await tom.as('POST', `${P}/comments/defect/${d.number}`, { body: '@Tess @Ana @Tom which cart?' });
    expect((await inbox(tess)).map((n) => n.kind)).toEqual(['mentioned']);
    expect((await inbox(ana)).map((n) => n.kind)).toEqual(['mentioned']);
    expect(await inbox(tom)).toHaveLength(1);
    await ana.as('POST', `${P}/comments/defect/${d.number}`, { body: 'The big one' });
    expect((await inbox(tess))[0]).toMatchObject({ kind: 'commented', excerpt: 'The big one', actor: 'Ana' });
  });
  it('do not repeat an assignment when other fields are saved', async () => {
    const d = (await ana.as('POST', `${P}/defects`, { title: 'Slow page', assigneeId: tom.id })).data;
    await clear();
    await ana.as('PATCH', `${P}/defects/${d.number}`, { title: 'Slow pages', assigneeId: tom.id });
    expect(await inbox(tom)).toEqual([]);
    await ana.as('PATCH', `${P}/defects/${d.number}`, { status: 'confirmed', assigneeId: tess.id });
    expect((await inbox(tess)).map((n) => n.kind)).toEqual(['assigned']);
    await tess.as('PATCH', `${P}/defects/${d.number}`, { status: 'in_progress' });
    expect(await inbox(ana)).toMatchObject([{ kind: 'moved', excerpt: 'Now In progress' }]);
  });
  it('join cases of one run together, and report the run when it ends', async () => {
    await clear();
    const run = (await ana.as('POST', `${P}/runs`, { name: 'Release' })).data.number;
    for (const n of [1, 2]) await ana.as('POST', `${P}/runs/${run}/assign`, { cases: [n], assigneeId: tess.id });
    expect(await inbox(tess)).toMatchObject([{ kind: 'assigned', subject: 'run', count: 2, title: 'Release' }]);
    await ana.as('POST', `${P}/runs/${run}/assign`, { cases: [2], assigneeId: null });
    await tess.as('POST', `${P}/runs/${run}/results`, { results: [{ case: 1, status: 'failed' }] });
    await ana.as('PATCH', `${P}/runs/${run}`, { status: 'finished' });
    expect((await inbox(tess))[0]).toMatchObject({ kind: 'run_finished', excerpt: '1 failed, 2 untested' });
    expect(await inbox(tom)).toEqual([]);
    const all = (await ana.as('POST', `${P}/runs`, { name: 'Full', assigneeId: tom.id })).data.number;
    expect(await inbox(tom)).toMatchObject([{ kind: 'assigned', number: all, count: 3 }]);
    // Deleting the run takes its notifications along.
    await ana.as('DELETE', `${P}/runs/${all}`);
    expect(await inbox(tom)).toEqual([]);
  });
  it('are private, and can be marked read and unread', async () => {
    await clear();
    for (const body of ['@Tess 1', '@Tess 2']) await ana.as('POST', `${P}/comments/case/1`, { body });
    const [b, a] = await inbox(tess);
    await tom.as('POST', '/notifications/read', { ids: [a.id] });
    expect((await tess.as('GET', '/notifications/count')).data).toEqual({ unread: 2 });
    await tess.as('POST', '/notifications/read', { ids: [a.id] });
    expect((await inbox(tess, '?unread=true')).map((n) => n.id)).toEqual([b.id]);
    expect((await inbox(tess, `?before=${b.id}`)).map((n) => n.id)).toEqual([a.id]);
    await tess.as('POST', '/notifications/read', { ids: [a.id], read: false });
    expect((await tess.as('GET', '/notifications/count')).data).toEqual({ unread: 2 });
    await tess.as('POST', '/notifications/read', {});
    expect((await tess.as('GET', '/notifications/count')).data).toEqual({ unread: 0 });
    expect(await inbox(eve)).toEqual([]);
    const token = (await ana.as('POST', '/tokens', { name: 'Bot', role: 'viewer' })).data.token;
    expect((await client(t.app, token)('GET', '/notifications')).status).toBe(403);
  });
  it('follow each person’s choices', async () => {
    await clear();
    const choices = withDefaults();
    choices.mentioned = { app: false, email: false };
    choices.any_run_finished = { app: true, email: false };
    expect((await tom.as('PUT', '/notification-settings', { choices })).data).toEqual({ choices, email: true });
    expect((await tess.as('GET', '/notification-settings')).data.choices).toEqual(withDefaults());
    expect((await tom.as('PUT', '/notification-settings', { choices: { mentioned: true } })).status).toBe(422);
    const c = (await ana.as('POST', `${P}/cases`, { title: 'Quiet' })).data;
    await ana.as('POST', `${P}/comments/case/${c.number}`, { body: '@Tom @Tess' });
    expect(await inbox(tom)).toEqual([]);
    expect(await inbox(tess)).toHaveLength(1);
    const xml = '<testsuite name="s"><testcase name="[SHOP-1] pays"/></testsuite>';
    const f = new FormData();
    f.append('file', new File([xml], 'junit.xml'));
    await ana.as('POST', `${P}/import/junit`, f);
    expect(await inbox(tom)).toMatchObject([{ kind: 'any_run_finished', excerpt: '1 passed' }]);
    expect(await inbox(tess)).toHaveLength(1);
  });
  it('stop for someone who left', async () => {
    await clear();
    const { data } = await ana.as('POST', '/invites', { email: 'lee@example.com', role: 'tester' });
    const lee = await signUp(t.app, 'Lee', { invite: data.url.split('/').pop() });
    const d = (await lee.as('POST', `${P}/defects`, { title: 'Lee was here' })).data;
    await ana.as('DELETE', `/members/${lee.id}`);
    await ana.as('POST', `${P}/comments/defect/${d.number}`, { body: '@Lee ping' });
    expect(await t.db.tx((sql) => sql(`select 1 from notifications where user_id = $1`, [lee.id]))).toEqual([]);
  });
});

describe('email', () => {
  const hurry = () =>
    t.db.tx((sql) => sql(`update notifications set email_due_at = now() where email_due_at is not null`));
  it('waits, joins what is due, and skips what was read', async () => {
    await clear();
    await ana.as('POST', `${P}/comments/case/1`, { body: '@Tess first' });
    await files.tick(t.env);
    expect(sent).toEqual([]);
    await ana.as('POST', `${P}/comments/case/2`, { body: '@Tess second <b>' });
    await hurry();
    await files.tick(t.env);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'tess@example.com', subject: '2 notifications from Ana Co' });
    expect(sent[0].text).toContain(
      'Ana mentioned you on SHOP-1: Pay with a saved card\n@Tess first\nhttp://qore.test/w/ana-co/SHOP/cases/1?comment=',
    );
    expect(sent[0].html).toContain('second &#60;b&#62;');
    await files.tick(t.env);
    expect(sent).toHaveLength(1);
    await ana.as('POST', `${P}/comments/case/1`, { body: '@Tess third' });
    await tess.as('POST', '/notifications/read', {});
    await hurry();
    await files.tick(t.env);
    expect(sent).toHaveLength(1);
  });
  it('is tried again, then given up', async () => {
    await clear();
    await ana.as('POST', `${P}/comments/case/1`, { body: '@Tess' });
    const quiet = console.error;
    console.error = () => {};
    mailFails = true;
    for (let i = 0; i < 7; i++) {
      await hurry();
      await files.tick(t.env);
    }
    mailFails = false;
    console.error = quiet;
    const [n] = await t.db.tx((sql) =>
      sql(`select email_tries, email_due_at, emailed_at from notifications where kind = 'mentioned'`),
    );
    expect(n).toEqual({ email_tries: 5, email_due_at: null, emailed_at: null });
  });
  it('can go out without the app, and be tested by an admin', async () => {
    await clear();
    const choices = withDefaults();
    choices.assigned = { app: false, email: true };
    await tess.as('PUT', '/notification-settings', { choices });
    await ana.as('POST', `${P}/defects`, { title: 'By\nmail', assigneeId: tess.id });
    expect(await inbox(tess)).toEqual([]);
    await hurry();
    await files.tick(t.env);
    expect(sent.map((m) => m.subject)).toEqual([expect.stringMatching(/^Ana assigned BUG-\d+ to you: By mail$/)]);
    expect((await tess.as('POST', '/notification-settings/test-email')).status).toBe(403);
    expect((await ana.as('POST', '/notification-settings/test-email')).data).toEqual({ to: 'ana@example.com' });
  });
  it('escapes what people typed', () => {
    const m = emailFor(
      [
        {
          kind: 'mentioned',
          actor: '<i>A</i>',
          projectKey: 'X',
          subject: 'case',
          number: 1,
          title: '"><script>',
          excerpt: '',
          count: 1,
          commentId: null,
        } as Notification,
      ],
      { name: 'W', url: 'http://q' },
    );
    expect(m.html).not.toMatch(/<script|<i>/);
  });
  it('leaves over SMTP', async () => {
    let got = '';
    const smtp = createServer((s) => {
      let data = false;
      s.write('220 test\r\n');
      s.on('data', (b) => {
        const line = b.toString();
        if (data) {
          got += line;
          if (got.endsWith('\r\n.\r\n')) {
            data = false;
            s.write('250 ok\r\n');
          }
        } else if (/^DATA/i.test(line)) {
          data = true;
          s.write('354 go\r\n');
        } else if (/^QUIT/i.test(line)) s.end('221 bye\r\n');
        else s.write('250 ok\r\n');
      });
    });
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
    const port = (smtp.address() as AddressInfo).port;
    const mail = mailerFrom({ SMTP_URL: `smtp://127.0.0.1:${port}`, MAIL_FROM: 'QORE <qore@example.com>' })!;
    await mail({ to: 'ana@example.com', subject: 'Héllo', text: 'plain part', html: '<p>rich part</p>' });
    expect(got).toMatch(/From: QORE <qore@example.com>/);
    expect(got).toMatch(/plain part[\s\S]*rich part/);
    // A password is never sent to a server that does not offer encryption.
    const open = mailerFrom({ SMTP_URL: `smtp://u:p@127.0.0.1:${port}`, MAIL_FROM: 'q@example.com' })!;
    await expect(open({ to: 'a@example.com', subject: 's', text: 't', html: 'h' })).rejects.toThrow();
    smtp.close();
    expect(mailerFrom({})).toBeUndefined();
    expect(() => mailerFrom({ SMTP_URL: 'smtp://x' })).toThrow('MAIL_FROM');
  });
});

describe('storage', () => {
  const key = '0a-1/2b-3',
    read = async (x: unknown) => new Response(x as Uint8Array<ArrayBuffer> | ReadableStream).text();
  it('keeps files on disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'qore-')),
      s = diskStore(dir, 1e6);
    expect(await s.get(key)).toBeNull();
    await s.put(key, new TextEncoder().encode('hello'), 'text/plain');
    expect(await read(await s.get(key))).toBe('hello');
    expect(await readdir(join(dir, '0a-1'))).toEqual(['2b-3']);
    await s.remove(key);
    await s.remove(key);
    expect(await s.get(key)).toBeNull();
    await expect(s.put('../x', new Uint8Array(1), '')).rejects.toThrow('Not a file key');
    await rm(dir, { recursive: true });
  });
  it('speaks S3', async () => {
    const calls: Request[] = [];
    let answer = () => new Response('hello');
    const s = s3Store(
      { endpoint: 'http://minio:9000/', bucket: 'qore', region: 'eu-1', accessKeyId: 'KEY', secretAccessKey: 'shh' },
      1e6,
      async (r) => {
        calls.push(r);
        return answer();
      },
    );
    await s.put(key, new TextEncoder().encode('hi'), 'text/plain');
    expect(calls[0]).toMatchObject({ method: 'PUT', url: `http://minio:9000/qore/${key}` });
    expect(calls[0].headers.get('authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=KEY\/\d{8}\/eu-1\/s3\/aws4_request, SignedHeaders=/,
    );
    expect(await read(await s.get(key))).toBe('hello');
    answer = () => new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
    expect(await s.get(key)).toBeNull();
    await s.remove(key);
    answer = () => new Response('<Error><Code>NoSuchBucket</Code></Error>', { status: 404 });
    await expect(s.get(key)).rejects.toThrow('NoSuchBucket');
    answer = () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
    await expect(s.put(key, new Uint8Array(1), '')).rejects.toThrow('403 AccessDenied');
  });
  it('reads its settings', () => {
    expect(storageFrom({ FILES_MAX_MB: '2' }).maxBytes).toBe(2e6);
    expect(() => storageFrom({ FILES_MAX_MB: 'big' })).toThrow('FILES_MAX_MB');
    expect(() => storageFrom({ S3_BUCKET: 'b' })).toThrow('S3_ACCESS_KEY_ID');
  });
});
