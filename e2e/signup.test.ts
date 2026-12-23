import { afterAll, beforeAll, expect, test } from 'bun:test';
import { eventually, signUp } from '@qore/api/test/helpers';
import { button, see, wider, world, PHONE } from './world.ts';

let w: Awaited<ReturnType<typeof world>>;
const mails: { to: string; text: string }[] = [];
beforeAll(async () => {
  w = await world({ env: { mail: async (m) => void mails.push(m) } });
}, 60_000);
afterAll(() => w?.close());

test('on a server that sends mail, a new workspace starts with a link', async () => {
  const p = await w.open(PHONE);
  await p.goto(`${w.url}/signup`);
  await p.getByLabel('Email').fill('nora@example.com');
  await button(p, 'Continue').click();
  await see(p, 'We sent a message to nora@example.com.');
  await eventually(() => expect(mails).toHaveLength(1));
  const link = mails[0].text.match(/http\S+/)![0];
  await p.goto(link);
  expect(await p.getByLabel('Email').inputValue()).toBe('nora@example.com');
  expect(await wider(p)).toBeLessThanOrEqual(0);
  await p.getByLabel('Workspace name').fill('Nora Co');
  await p.getByLabel('Your name').fill('Nora');
  await p.getByLabel('Password').fill('correct horse battery');
  await button(p, 'Create workspace').click();
  await p.waitForURL(/\/w\/nora-co/);

  const later = await w.open();
  await later.goto(link);
  await see(later, 'This link no longer works');
  expect(w.problems).toEqual([]);
});

test('an invitation passed on by hand is confirmed by mail', async () => {
  const boss = await signUp(w.app, 'Boss');
  const { data } = await boss.as('POST', '/invites', { email: 'kim@example.com', role: 'tester' });
  mails.length = 0;
  const p = await w.open(PHONE);
  await p.goto(data.url);
  await see(p, 'New to QORE?');
  expect(await wider(p)).toBeLessThanOrEqual(0);
  await button(p, 'Send me a link').click();
  await see(p, 'We sent a message to kim@example.com.');
  await eventually(() => expect(mails).toHaveLength(1));
  await p.goto(mails[0].text.match(/http\S+/)![0]);
  await p.getByLabel('Your name').fill('Kim');
  await p.getByLabel('Password').fill('correct horse battery');
  await button(p, 'Join Boss Co').click();
  await p.waitForURL(/\/w\/boss-co/);
  expect(w.problems).toEqual([]);
});
