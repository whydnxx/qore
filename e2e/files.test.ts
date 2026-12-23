import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { memoryStore } from '@qore/api/modules/files/services';
import { page as web } from '@qore/api/web';
import { seed, signUp, testApp } from '@qore/api/test/helpers';

// Attachments, mentions and notifications in the built app. See app.test.ts for how to run it.
let browser: Browser, url: string, close: () => void, ana: Page, ben: Page;
const problems: string[] = [];
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const shot = (name: string) => ({ name, mimeType: 'image/png', buffer: PNG });
const button = (p: Page, name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' });
const dialog = (p: Page) => p.getByRole('dialog');
const pick = (p: Page, files: Parameters<ReturnType<Page['locator']>['setInputFiles']>[0], within = 'body') =>
  p.locator(`${within} input[type=file]`).last().setInputFiles(files);

beforeAll(async () => {
  let handle: (r: Request) => Response | Promise<Response> = () => new Response('Starting', { status: 503 });
  const server = Bun.serve({ port: 0, idleTimeout: 255, fetch: (r) => handle(r) });
  url = `http://localhost:${server.port}`;
  close = () => server.stop(true);
  const { app } = await testApp({ files: memoryStore(100_000), mail: async () => {} });
  handle = (r) => {
    const path = new URL(r.url).pathname;
    return path.startsWith('/api/') ? app.fetch(r) : web(path);
  };
  const a = await signUp(app, 'Ana');
  await seed(a.as);
  const { data } = await a.as('POST', '/invites', { email: 'ben@example.com', role: 'tester' });
  const b = await signUp(app, 'Ben', { invite: data.url.split('/').pop() });
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] }
      : { channel: 'chrome' },
  );
  const open = async (token: string, phone = false) => {
    const c = await browser.newContext(
      phone
        ? { viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: 'dark' }
        : { viewport: { width: 1440, height: 900 } },
    );
    await c.addCookies([{ name: 'qore_session', value: token, url }]);
    const p = await c.newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror', (e) => problems.push(`${p.url()}: ${e.message}`));
    return p;
  };
  ana = await open(a.token);
  ben = await open(b.token, true);
}, 60_000);
afterAll(async () => {
  await browser?.close();
  close?.();
});

test('files on a case: attach, view, download, refuse, delete', async () => {
  await ana.goto(`${url}/w/ana-co/SHOP/cases/1`);
  const files = ana.getByRole('region', { name: 'Files' });
  await files.waitFor();
  await pick(
    ana,
    [shot('screen.png'), { name: 'app.log', mimeType: 'text/plain', buffer: Buffer.from('it broke') }],
    'section[aria-label=Files]',
  );
  await files.getByRole('heading', { name: '2 files' }).waitFor();
  await files.locator('.thumb img').waitFor();
  await button(ana, 'Open app.log').click();
  await dialog(ana).getByText('it broke').waitFor();
  const [saved] = await Promise.all([ana.waitForEvent('download'), button(ana, 'Download').click()]);
  expect(saved.suggestedFilename()).toBe('app.log');
  await button(ana, 'Close').click();
  await pick(ana, { name: 'huge.bin', mimeType: '', buffer: Buffer.alloc(100_001) }, 'section[aria-label=Files]');
  await files.getByText('Over the limit of 100 KB.').waitFor();
  await button(ana, 'Remove huge.bin').click();
  await button(ana, 'Delete app.log').click();
  await dialog(ana).getByRole('button', { name: 'Delete file' }).click();
  await files.getByRole('heading', { name: '1 file' }).waitFor();
});

test('mention someone with the keyboard, with a pasted screenshot', async () => {
  const box = ana.getByLabel('Write a comment');
  await box.fill('');
  await box.pressSequentially('Can @be');
  await ana.getByRole('option', { name: /Ben/ }).waitFor();
  await ana.keyboard.press('Enter');
  await box.pressSequentially('check this?');
  expect(await box.inputValue()).toBe('Can @Ben check this?');
  await box.evaluate(
    (el, bytes) => {
      const d = new DataTransfer();
      d.items.add(new File([new Uint8Array(bytes)], 'pasted.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
    },
    [...PNG],
  );
  await button(ana, 'Remove pasted.png').waitFor();
  await button(ana, 'Comment').click();
  const said = ana.locator('.comment', { hasText: 'check this?' });
  await said.locator('.mention', { hasText: '@Ben' }).waitFor();
  await button(ana, 'Open pasted.png').waitFor();
  await said.getByRole('button', { name: 'Edit comment' }).click();
  await ana.getByLabel('Edit your comment').fill('Can @Ben check this today?');
  await button(ana, 'Save comment').click();
  await ana.locator('.comment', { hasText: 'this today?' }).getByText(', edited').waitFor();
});

test('the inbox on a phone: badge, open the comment, read, live update', async () => {
  await ben.goto(`${url}/w/ana-co/SHOP/overview`);
  await button(ben, 'Notifications, 1 unread').click();
  await dialog(ben)
    .getByRole('link', { name: /Ana mentioned you on SHOP-1/ })
    .click();
  await ben.waitForURL(/cases\/1\?comment=/);
  await ben.locator('.comment.target .mention.me').waitFor();
  await button(ben, 'Notifications').waitFor();
  await ana.getByLabel('Write a comment').fill('@Ben one more thing');
  await button(ana, 'Comment').click();
  await button(ben, 'Notifications, 1 unread').click();
  await button(ben, 'Mark all as read').click();
  await dialog(ben).getByRole('button', { name: 'Mark as unread' }).first().waitFor();
  await dialog(ben).getByLabel('Show').selectOption('unread');
  await dialog(ben).getByText('You have read everything').waitFor();
  const wide = await ben.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  expect(wide).toBe(false);
  await dialog(ben).getByRole('link', { name: 'Notification settings' }).click();
  const email = ben.getByLabel('Someone mentions me, by email');
  expect(await email.isChecked()).toBe(true);
  await email.click();
  await ben.getByText('Saved').waitFor();
  await ben.reload();
  await email.waitFor();
  expect(await email.isChecked()).toBe(false);
});

test('evidence goes with the result and shows on the defect', async () => {
  await ana.goto(`${url}/w/ana-co/SHOP/runs`);
  await button(ana, 'Start run').first().click();
  await dialog(ana).getByLabel('Name').fill('Smoke');
  await dialog(ana)
    .getByRole('button', { name: /^Start/ })
    .click();
  await ana.waitForURL(/runs\/1/);
  await ana.getByLabel('Files for this case').getByText('screen.png').waitFor();
  await pick(ana, shot('declined.png'), '.run-case .add-files:not([aria-label=Discussion] *)');
  await button(ana, 'Remove declined.png').waitFor();
  await ana.keyboard.press('Escape');
  await ana.locator('.verdicts .failed').click();
  await button(ana, 'Log defect').first().click();
  await pick(ana, shot('console.png'), 'dialog');
  await dialog(ana).getByText('console.png').waitFor();
  await dialog(ana).getByRole('button', { name: 'Log defect' }).click();
  await dialog(ana).waitFor({ state: 'detached' });
  await ana.goto(`${url}/w/ana-co/SHOP/defects/1`);
  await ana.getByLabel('Files from the test result').getByText('declined.png').waitFor();
  await ana.getByLabel('Attached files').getByText('console.png').waitFor();
});

test('nothing broke on the way', () => {
  expect(problems).toEqual([]);
});
