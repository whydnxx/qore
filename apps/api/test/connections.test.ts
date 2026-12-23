import { createServer } from 'node:http';
import { afterEach, describe, expect, test, vi } from 'bun:test';
import { outboundProblem, type Fetch } from '../src/kernel.ts';
import { guardedFetch, outboundRules } from '../src/outbound.ts';
import webhooks from '../src/modules/integrations/index.ts';
import { client, eventually, signUp, testApp } from './helpers.ts';

const { app, db } = await testApp();
// A made-up kind, so these tests don't depend on what the real services need.
const probe = vi.fn(async () => {});
webhooks.connections = [
  ...(webhooks.connections ?? []),
  {
    kind: 'probe',
    group: 'tools',
    label: 'Probe',
    about: '',
    fields: [
      { name: 'url', label: 'Address', type: 'url' },
      { name: 'token', label: 'Token', type: 'secret' },
      { name: 'note', label: 'Note', type: 'text', optional: true },
    ],
    test: probe,
  },
];
afterEach(() => void probe.mockClear());
const values = { url: 'https://git.example.com/', token: 'very-secret-token' };

describe('connections', async () => {
  const ana = await signUp(app, 'Cora'),
    other = await signUp(app, 'Odd');
  test('stores the secret encrypted and never returns it', async () => {
    const made = await ana.as('POST', '/connections', { kind: 'probe', values });
    expect(made.status).toBe(201);
    expect(made.data).toMatchObject({ name: 'Probe', config: { url: 'https://git.example.com' }, secrets: ['token'] });
    const list = await ana.as('GET', '/connections?group=tools');
    expect(JSON.stringify([made.data, list.data])).not.toContain('very-secret');
    const [row] = await db.tx((sql) => sql(`select secrets from connections where id = $1`, [made.data.id]));
    expect(row.secrets).toMatch(/^v1\./);
    expect(row.secrets).not.toContain('very-secret');
    expect((await other.as('GET', '/connections')).data).toEqual([]);
    expect((await other.as('POST', `/connections/${made.data.id}/test`)).status).toBe(404);
  });
  test('checks fields, and says what is wrong when the service refuses', async () => {
    const bad = await ana.as('POST', '/connections', { kind: 'probe', values: { url: 'ftp://x' } });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.data.error.fields)).toEqual(['url', 'token']);
    const [c] = (await ana.as('GET', '/connections')).data;
    probe.mockRejectedValueOnce(new Error('The token was refused.'));
    expect((await ana.as('POST', `/connections/${c.id}/test`)).data).toEqual({
      ok: false,
      error: 'The token was refused.',
    });
    expect((await ana.as('GET', '/connections')).data[0].lastError).toBe('The token was refused.');
    expect((await ana.as('POST', `/connections/${c.id}/test`)).data.ok).toBe(true);
    expect(probe).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ secrets: { token: 'very-secret-token' } }),
    );
  });
  test('keeps the secret on an edit, but not when the address changes', async () => {
    const [c] = (await ana.as('GET', '/connections')).data;
    const same = await ana.as('PATCH', `/connections/${c.id}`, { values: { ...values, token: '', note: 'hi' } });
    expect(same.data).toMatchObject({ secrets: ['token'], config: { note: 'hi' } });
    const moved = await ana.as('PATCH', `/connections/${c.id}`, { values: { url: 'https://evil.example', token: '' } });
    expect(moved.status).toBe(422);
    expect(moved.data.error.fields).toHaveProperty('token');
  });
  test('needs an admin', async () => {
    const t = (await ana.as('POST', '/tokens', { name: 'x', role: 'lead' })).data.token;
    expect((await client(app, t)('POST', '/connections', { kind: 'probe', values })).status).toBe(403);
  });
});

describe('outbound calls', () => {
  test('refuse private addresses unless they are allowed', () => {
    const none = outboundRules(),
      some = outboundRules('gitlab.internal, 10.20.0.0/16');
    for (const ip of [
      '127.0.0.1',
      '10.0.0.1',
      '169.254.169.254',
      '192.168.1.1',
      '172.31.0.1',
      '0.0.0.0',
      '::1',
      '::ffff:127.0.0.1',
      'fd00::1',
      'fe80::1',
      '64:ff9b::a00:1',
      '2002:a00:1::',
    ])
      expect([ip, none.allows('x.test', ip)]).toEqual([ip, false]);
    for (const ip of ['140.82.112.3', '2606:4700::1111']) expect(none.allows('x.test', ip)).toBe(true);
    expect(some.allows('gitlab.internal', '192.168.1.1')).toBe(true);
    expect(some.allows('other.test', '10.20.3.4')).toBe(true);
    expect(some.allows('other.test', '10.21.3.4')).toBe(false);
  });
  test('are checked when connecting, by name, by address and after a redirect', async () => {
    const server = createServer((req, res) =>
      req.url === '/go' ? res.writeHead(302, { location: `http://127.0.0.1:${port}/` }).end() : res.end('inside'),
    );
    await new Promise<void>((r) => server.listen(0, () => r()));
    const { port } = server.address() as { port: number };
    const said = (f: Fetch, url: string) => f(url).then((r) => r.text(), outboundProblem);
    try {
      for (const host of ['localhost', '127.0.0.1', '[::1]', '2130706433'])
        expect(await said(guardedFetch(), `http://${host}:${port}/`)).toMatch(/private network/);
      expect(await said(guardedFetch('localhost'), `http://localhost:${port}/`)).toBe('inside');
      expect(await said(guardedFetch('localhost'), `http://localhost:${port}/go`)).toMatch(/private network/);
    } finally {
      server.close();
    }
  });
  test('act like fetch otherwise', async () => {
    let port = 0,
      hungUp = false;
    const server = createServer((req, res) => {
      if (req.url === '/old') return void res.writeHead(302, { location: '/' }).end();
      if (req.url === '/away') return void res.writeHead(307, { location: `http://127.0.0.1:${port}/` }).end();
      if (req.url === '/large') return void res.end(new Uint8Array(21 * 1024 * 1024));
      if (req.url === '/live') return void res.on('close', () => (hungUp = true)).write('one');
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => res.end(`${req.method} ${body} ${req.headers.authorization ?? 'no key'}`));
    });
    await new Promise<void>((r) => server.listen(0, () => r()));
    port = (server.address() as { port: number }).port;
    const call = guardedFetch('localhost, 127.0.0.1'),
      at = `http://localhost:${port}`,
      post = { method: 'POST', body: 'é', headers: { authorization: 'key' } },
      said = (path: string, init?: RequestInit) => call(at + path, init).then((r) => r.text());
    try {
      expect(await said('/', post)).toBe('POST é key');
      expect(await said('/old', post)).toBe('GET  key');
      expect(await said('/away', post)).toBe('POST é no key');
      expect((await call(at + '/old', { redirect: 'manual' })).status).toBe(302);
      await expect(said('/large')).rejects.toThrow('ANSWER_TOO_LARGE');
      const stop = new AbortController(),
        live = (await call(at + '/live', { signal: stop.signal })).body!.getReader();
      expect(new TextDecoder().decode((await live.read()).value)).toBe('one');
      stop.abort(new Error('stopped'));
      await expect(live.read()).rejects.toThrow('stopped');
      await eventually(() => expect(hungUp).toBe(true));
    } finally {
      server.close();
    }
  });
});
