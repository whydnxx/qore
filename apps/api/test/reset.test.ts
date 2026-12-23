import { expect, test, vi } from 'bun:test';
import { signUp, testApp, eventually } from './helpers.ts';

const mail = vi.fn(async (_: { to: string; text: string }) => {});
const { app } = await testApp({ mail });
const post = (path: string, body: unknown) =>
  app.request(`/api/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://qore.test' },
    body: JSON.stringify(body),
  });

test('a mailed link changes the password once and signs every device out', async () => {
  const mo = await signUp(app, 'Mo');
  expect(await (await post('/auth/forgot', { email: 'nobody@example.com' })).json()).toEqual({ mail: true });
  expect(await (await post('/auth/forgot', { email: mo.email })).json()).toEqual({ mail: true });
  await eventually(() => expect(mail).toHaveBeenCalledOnce());
  expect(mail.mock.calls[0][0].to).toBe(mo.email);
  const token = /reset\/(\S+)/.exec(mail.mock.calls[0][0].text)![1];
  expect((await post('/auth/reset', { token, password: 'short' })).status).toBe(422);
  expect((await post('/auth/reset', { token, password: 'a brand new password' })).status).toBe(200);
  expect((await mo.as('GET', '/projects')).status).toBe(401);
  expect((await post('/auth/reset', { token, password: 'another new password' })).status).toBe(410);
  expect((await post('/auth/login', { email: mo.email, password: 'a brand new password' })).status).toBe(200);
});
test('a server without mail says so', async () => {
  const plain = await testApp();
  const r = await plain.app.request('/api/v1/auth/forgot', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://qore.test' },
    body: '{"email":"a@example.com"}',
  });
  expect(await r.json()).toEqual({ mail: false });
});
test('an invitation is mailed when the server can, and the link is shown either way', async () => {
  mail.mockClear();
  const boss = await signUp(app, 'Boss');
  const ok = await boss.as('POST', '/invites', { email: 'new@example.com', role: 'tester' });
  expect(ok.data.mailed).toBe(true);
  expect(mail.mock.calls[0][0]).toMatchObject({ to: 'new@example.com', text: expect.stringContaining(ok.data.url) });
  mail.mockRejectedValueOnce(new Error('refused'));
  const bad = await boss.as('POST', '/invites', { email: 'two@example.com', role: 'tester' });
  expect(bad.data).toMatchObject({ mailed: false, url: expect.stringContaining('/invite/') });
});
