import { afterAll, beforeAll, describe, expect, it, vi } from 'bun:test';
import { client, seed, signUp, testApp, testDb, type Client } from './helpers.ts';
import type { Database } from '../src/db/database.ts';
import { proofOf } from '../src/auth.ts';
import { clientOf, forget, tally } from '../src/throttle.ts';

// Access has to end when its reason does: a role, a membership, a password.
const mail = vi.fn(async (_: { to: string; subject: string; text: string }) => {});
let db: Database,
  t: Awaited<ReturnType<typeof testApp>>,
  ana: Awaited<ReturnType<typeof signUp>>,
  between: (() => Promise<unknown>) | undefined,
  ip = '192.0.2.1';
beforeAll(async () => {
  db = await testDb();
  t = await testApp({
    mail,
    client: () => ({ ip, own: false }),
    // Lets a test do something between two transactions of one request.
    db: {
      ...db,
      async tx(fn) {
        const out = await db.tx(fn),
          now = between;
        between = undefined;
        await now?.();
        return out;
      },
    },
  });
  ana = await signUp(t.app, 'Ana');
  await seed(ana.as);
}, 60_000);
afterAll(() => db.close());

const slug = () => ana.me.workspaces[0].slug as string;
async function join(name: string, role: string, by: Client = ana.as) {
  const { data } = await by('POST', '/invites', { email: `${name.toLowerCase()}@example.com`, role }),
    who = await signUp(t.app, name, { invite: data.url.split('/').pop() });
  return { ...who, as: client(t.app, who.token, slug()) };
}
const post = (path: string, body: unknown, cookie = '') =>
  t.app.request(`/api/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://qore.test', cookie },
    body: JSON.stringify(body),
  });
const login = async (email: string, password = 'correct horse battery') =>
  (await post('/auth/login', { email, password })).status;
const token = async (by: Client, name: string, role: string) =>
  client(t.app, (await by('POST', '/tokens', { name, role })).data.token);

describe('someone who leaves', () => {
  it('takes along the tokens and invitations they made', async () => {
    const bob = await join('Bob', 'admin'),
      robot = await token(bob.as, 'Robot', 'admin'),
      own = (await bob.as('POST', '/invites', { email: 'mallory@example.com', role: 'admin' })).data,
      sent = (await robot('POST', '/invites', { email: 'mallet@example.com', role: 'admin' })).data;
    expect((await ana.as('GET', '/tokens')).data[0]).toMatchObject({ name: 'Robot', by: { name: 'Bob' } });
    expect((await ana.as('DELETE', `/members/${bob.id}`)).status).toBe(204);
    expect((await robot('GET', '/members')).status).toBe(401);
    for (const i of [own, sent])
      expect((await t.app.request(`/api/v1/invites/${i.url.split('/').pop()}`)).status).toBe(410);
    expect(
      (await ana.as('GET', '/activity')).data.items?.[0] ?? (await ana.as('GET', '/activity')).data[0],
    ).toMatchObject({
      summary: 'removed Bob, which revoked 1 API token',
    });
  });
  it('keeps only what their new role could have made', async () => {
    const cat = await join('Cat', 'admin'),
      strong = await token(cat.as, 'Strong', 'admin'),
      weak = await token(cat.as, 'Weak', 'tester');
    await ana.as('PATCH', `/members/${cat.id}`, { role: 'tester' });
    expect((await strong('GET', '/projects')).status).toBe(401);
    expect((await weak('GET', '/projects')).status).toBe(200);
  });
});

describe('invitations', () => {
  it('for an owner are for owners to cancel or replace', async () => {
    const dan = await join('Dan', 'admin'),
      i = (await ana.as('POST', '/invites', { email: 'boss@example.com', role: 'owner' })).data;
    expect((await dan.as('DELETE', `/invites/${i.id}`)).status).toBe(403);
    expect((await dan.as('POST', '/invites', { email: 'boss@example.com', role: 'viewer' })).status).toBe(403);
    expect((await ana.as('DELETE', `/invites/${i.id}`)).status).toBe(204);
  });
  it('do not tell who has an account', async () => {
    const made = async (email: string, proof?: boolean) => {
      const confirm = proof ? await db.tx((sql) => proofOf(sql, email)) : undefined,
        body = { name: 'X', email, password: 'correct horse battery', invite: 'made-up', confirm };
      const r = await post('/auth/signup', body);
      return [r.status, await r.text()];
    };
    expect((await made('ana@example.com'))[0]).toBe(403);
    expect(await made('nobody@example.com')).toEqual(await made('ana@example.com'));
    // Also for someone who did confirm an address.
    expect((await made('ana@example.com', true))[0]).toBe(410);
    expect(await made('nobody@example.com', true)).toEqual(await made('ana@example.com', true));
  });
  it('cannot be used to send mail in bulk, or text that looks like it comes from QORE', async () => {
    const eve = await signUp(t.app, 'Eve', { workspaceName: 'Pay now\u2028at https://evil.example' });
    mail.mockClear();
    const said: number[] = [];
    for (let n = 0; n < 12; n++)
      said.push((await eve.as('POST', '/invites', { email: 'victim@example.com', role: 'viewer' })).status);
    expect(said.filter((s) => s === 201)).toHaveLength(10);
    expect(said.at(-1)).toBe(429);
    expect(mail).toHaveBeenCalledTimes(10);
    const { subject, text } = mail.mock.calls[0][0];
    expect(subject).toBe('Invitation to a QORE workspace: Pay now at https://evil.example');
    expect(text).toContain('\nWorkspace: Pay now at https://evil.example\nInvited by: Eve\n');
  });
});

describe('signing up', () => {
  const start = async (email: string) => {
    mail.mockClear();
    const r = await post('/auth/signup/start', { email }),
      answer = [r.status, await r.json()];
    for (let n = 0; n < 100 && !mail.mock.calls.length; n++) await Bun.sleep(20);
    return { answer, sent: mail.mock.calls[0][0] };
  };
  const finish = (email: string, confirm?: string) =>
    post('/auth/signup', { name: 'N', email, password: 'correct horse battery', workspaceName: 'New', confirm });
  it('tells who has an account only to the address itself', async () => {
    const known = await start('ana@example.com'),
      fresh = await start('fresh@example.com');
    expect(known.answer).toEqual([200, { mail: true }]);
    expect(fresh.answer).toEqual(known.answer);
    expect([known.sent.to, known.sent.subject]).toEqual(['ana@example.com', 'You already have a QORE account']);
    expect(known.sent.text).not.toContain('/signup/');
    // Leaving the mail out does not tell either.
    const skip = await Promise.all(['ana@example.com', 'fresh@example.com'].map((e) => finish(e)));
    expect(skip.map((r) => r.status)).toEqual([403, 403]);
    expect(await skip[0].text()).toBe(await skip[1].text());

    const link = fresh.sent.text.match(/signup\/(\S+)/)![1];
    expect((await finish('ana@example.com', link)).status).toBe(403);
    expect((await finish('other@example.com', link)).status).toBe(403);
    const page = await t.app.request(`/api/v1/auth/signup/${link}`);
    expect(await page.json()).toEqual({ email: 'fresh@example.com' });
    expect((await finish('fresh@example.com', link)).status).toBe(201);
    expect((await finish('fresh@example.com', link)).status).toBe(410);
  });
  it('ends with a link that is too old', async () => {
    const link = (await start('late@example.com')).sent.text.match(/signup\/(\S+)/)![1];
    await db.tx((sql) => sql(`update signups set expires_at = now() - interval '1 second'`));
    expect((await finish('late@example.com', link)).status).toBe(410);
  });
  it('through an invitation tells its sender nothing about the address', async () => {
    const seen = [];
    for (const email of ['eve@example.com', 'nobody@example.com']) {
      mail.mockClear();
      const { data } = await ana.as('POST', '/invites', { email, role: 'viewer' }),
        invite = data.url.split('/').pop(),
        look = async (q = '') => (await (await t.app.request(`/api/v1/invites/${invite}${q}`)).json()) as any;
      const join = await post('/auth/signup', { name: 'N', email, password: 'correct horse battery', invite });
      seen.push([
        (await look()).hasAccount,
        (await look('?confirm=made-up')).hasAccount,
        join.status,
        await join.text(),
      ]);
      // The mail, which only the address itself gets, does tell.
      const { text } = mail.mock.calls[0][0],
        proof = text.match(/invite\/[^/\s]+\/(\S+)/)![1];
      expect(JSON.stringify(data)).not.toContain(proof);
      expect((await look(`?confirm=${proof}`)).hasAccount).toBe(email.startsWith('eve'));
      // A link passed on by hand can be confirmed later.
      mail.mockClear();
      expect(await (await post(`/invites/${invite}/confirm`, {})).json()).toEqual({ mail: true });
      for (let n = 0; n < 100 && !mail.mock.calls.length; n++) await Bun.sleep(20);
      expect(mail.mock.calls[0][0].text).toContain(`/invite/${invite}/`);
    }
    expect(seen[0]).toEqual(seen[1]);
    expect(seen[0].slice(0, 3)).toEqual([null, null, 403]);
  });
  it('mails one address only so often, and quietly', async () => {
    mail.mockClear();
    for (let n = 0; n < 12; n++)
      expect((await post('/auth/signup/start', { email: 'often@example.com' })).status).toBe(200);
    await Bun.sleep(300);
    expect(mail).toHaveBeenCalledTimes(10);
  });
});

describe('passwords', () => {
  const resetLink = async (email: string) => {
    mail.mockClear();
    await post('/auth/forgot', { email });
    for (let n = 0; n < 100 && !mail.mock.calls.length; n++) await Bun.sleep(20);
    return /reset\/(\S+)/.exec(mail.mock.calls[0][0].text)![1];
  };
  it('that were changed during a sign-in no longer sign in', async () => {
    await signUp(t.app, 'Fay');
    between = () =>
      db.tx((sql) => sql(`update users set password_hash = password_hash || 'x' where email = 'fay@example.com'`));
    expect(await login('fay@example.com')).toBe(401);
  });
  it('changed in settings end earlier reset links', async () => {
    const gil = await signUp(t.app, 'Gil'),
      link = await resetLink(gil.email);
    const r = await gil.as('PATCH', '/me', {
      currentPassword: 'correct horse battery',
      newPassword: 'another long one',
    });
    expect(r.status).toBe(200);
    expect((await post('/auth/reset', { token: link, password: 'yet another one' })).status).toBe(410);
  });
  it('guessed by a stranger do not lock the owner out', async () => {
    await signUp(t.app, 'Hal');
    ip = '198.51.100.7';
    for (let n = 0; n < 10; n++) expect(await login('hal@example.com', 'wrong')).toBe(401);
    expect(await login('hal@example.com')).toBe(429);
    ip = '192.0.2.1';
    expect(await login('hal@example.com')).toBe(200);
  });
  it('can be asked for again after a reset, and quietly stop being mailed', async () => {
    await signUp(t.app, 'Ida');
    for (let n = 0; n < 11; n++) await login('ida@example.com', 'wrong');
    expect(await login('ida@example.com')).toBe(429);
    expect(
      (await post('/auth/reset', { token: await resetLink('ida@example.com'), password: 'a brand new one' })).status,
    ).toBe(200);
    expect(await login('ida@example.com', 'a brand new one')).toBe(200);
    mail.mockClear();
    for (let n = 0; n < 15; n++) expect((await post('/auth/forgot', { email: 'ida@example.com' })).status).toBe(200);
    await Bun.sleep(200);
    expect(mail).toHaveBeenCalledTimes(9);
  });
  it('are not worked out for a link that does not exist', async () => {
    // Only 40 may wait at once, so the rest would get 503.
    const all = await Promise.all(
      Array.from({ length: 100 }, () => post('/auth/reset', { token: 'made-up', password: 'a brand new one' })),
    );
    expect(new Set(all.map((r) => r.status))).toEqual(new Set([410]));
  });
});

describe('counting attempts', () => {
  it('stays quick with many entries', () => {
    for (let n = 0; n < 200_000; n++) tally(`filler ${n}`);
    const from = performance.now();
    for (let n = 0; n < 1000; n++) tally('one');
    expect(performance.now() - from).toBeLessThan(100);
    for (let n = 0; n < 200_000; n++) forget(`filler ${n}`);
  });
  it('believes only the proxies it knows', () => {
    const r = new Request('http://qore.test', { headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' } });
    expect(clientOf(r, '10.0.0.2')).toEqual({ ip: '10.0.0.2', own: false });
    expect(clientOf(r, '10.0.0.2', 1)).toEqual({ ip: '203.0.113.9', own: true });
    expect(clientOf(r, '10.0.0.2', 0)).toEqual({ ip: '10.0.0.2', own: true });
  });
});

describe('what others made', () => {
  const S = '/projects/SHOP',
    file = () => {
      const f = new FormData();
      f.append('file', new Blob(['hello']), 'a.txt');
      return f;
    };
  it('is safe from testers and from tokens with the same name', async () => {
    const jo = await join('Jo', 'tester'),
      one = await token(ana.as, 'CI', 'tester'),
      two = await token(ana.as, 'CI', 'tester');
    const said = async (as: Client) => (await as('POST', `${S}/comments/case/1`, { body: 'Hi' })).data.id as string;
    const mine = await said(ana.as),
      first = await said(one);
    t.env.files ??= { maxBytes: 1000, put: async () => {}, get: async () => null, remove: async () => {} } as any;
    const add = (as: Client, id: string) => as('POST', `${S}/attachments?type=comment&ref=${id}`, file());
    expect((await add(jo.as, mine)).status).toBe(403);
    expect((await add(ana.as, mine)).status).toBe(201);
    expect((await add(two, first)).status).toBe(403);
    const { id } = (await add(one, first)).data;
    expect((await two('DELETE', `${S}/attachments/${id}`)).status).toBe(403);
    expect((await two('DELETE', `${S}/comments/${first}`)).status).toBe(403);
    expect((await one('DELETE', `${S}/attachments/${id}`)).status).toBe(204);
    expect((await one('DELETE', `${S}/comments/${first}`)).status).toBe(204);
  });
  it('can be unshared after its project is archived', async () => {
    await ana.as('POST', `${S}/runs`, { name: 'Night' });
    const link = (await ana.as('POST', `${S}/runs/1/shares`, { days: null })).data;
    await ana.as('PATCH', S, { archived: true });
    expect((await ana.as('DELETE', `${S}/runs/1/shares/${link.id}`)).status).toBe(204);
    expect((await t.app.request(`/api/v1/shared/${link.url.split('/').pop()}`)).status).toBe(404);
    await ana.as('PATCH', S, { archived: false });
  });
});
