import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { page as web } from '@qore/api/web';
import { testApp, eventually } from '@qore/api/test/helpers';

// Drives the built web app in Chrome against a real server. Run "bun run build" first.
// Set CHROME_PATH if Chrome is not where Playwright looks for it.
let browser: Browser, url: string, close: () => void, ana: Page, ben: Page;
const problems: string[] = [];

beforeAll(async () => {
  let handle: (r: Request) => Response | Promise<Response> = () => new Response('Starting', { status: 503 });
  const server = Bun.serve({ port: 0, idleTimeout: 255, fetch: (r) => handle(r) });
  url = `http://localhost:${server.port}`;
  const { app } = await testApp({ publicUrl: url });
  handle = (r) => {
    const path = new URL(r.url).pathname;
    return path.startsWith('/api/') ? app.fetch(r) : web(path);
  };
  close = () => server.stop(true);
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] }
      : { channel: 'chrome' },
  );
  ana = await tab(await browser.newContext({ viewport: { width: 1440, height: 900 } }));
}, 60_000);
afterAll(async () => {
  await browser?.close();
  close?.();
});

async function tab(context: BrowserContext) {
  const p = await context.newPage();
  p.setDefaultTimeout(6000);
  p.on('pageerror', (e) => problems.push(`${p.url()}: ${e.message}`));
  return p;
}
const button = (p: Page, name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' });
const nav = (p: Page, name: string) => p.getByRole('navigation').getByRole('link', { name, exact: true }).click();
const see = (p: Page, text: string | RegExp) => p.getByText(text).first().waitFor();
const dialog = (p: Page) => p.getByRole('dialog');

test('sign up and create the first project', async () => {
  await ana.goto(url);
  await ana.getByRole('link', { name: 'Powered by WYCA' }).click();
  await ana.getByRole('heading', { name: 'About QORE' }).waitFor();
  await see(ana, /without any warranty/);
  await ana.getByRole('link', { name: 'Back to QORE' }).click();
  await ana.getByRole('link', { name: 'Create a workspace' }).click();
  await ana.getByLabel('Email').fill('ana@example.com');
  await button(ana, 'Continue').click();
  await ana.getByLabel('Workspace name').fill('Acme');
  await ana.getByLabel('Your name').fill('Ana');
  await ana.getByLabel('Password').fill('short');
  await button(ana, 'Create workspace').click();
  await ana.locator('.field.bad').waitFor();
  await ana.getByLabel('Password').fill('correct horse battery');
  await button(ana, 'Create workspace').click();
  await ana.locator('.side').getByRole('link', { name: 'Powered by WYCA' }).waitFor();
  await ana.getByLabel('Name', { exact: true }).fill('Web Shop');
  expect(await ana.getByLabel('Key').inputValue()).toBe('WS');
  await ana.getByLabel('Key').fill('SHOP');
  await button(ana, 'Create project').click();
  await ana.waitForURL(/\/SHOP\/cases$/);
  await see(ana, 'No cases here yet');
});

test('suites and cases: add, edit, reorder steps, filter, bulk change, delete and undo', async () => {
  await button(ana, 'Add suite').click();
  await dialog(ana).getByLabel('Name').fill('Checkout');
  await button(ana, 'Add suite').last().click();
  await ana.locator('.suite', { hasText: 'Checkout' }).click();
  for (const t of ['Pay by card', 'Pay by wallet', 'Card declined']) {
    await ana.getByLabel('Add a case').fill(t);
    await ana.keyboard.press('Enter');
    await ana.getByRole('row', { name: t }).waitFor();
  }
  await ana.getByRole('link', { name: 'New case' }).click();
  await ana.getByLabel('Title').fill('Receipt is sent');
  await ana.getByLabel('Step 1, what to do').fill('Buy something');
  await button(ana, 'Add step').click();
  await ana.getByLabel('Step 2, what to do').fill('Open the inbox');
  await ana.getByLabel('Step 2, what should happen').fill('One receipt');
  await button(ana, 'Move step 2 up').click();
  await ana.getByLabel('Tags').fill('email, receipts');
  await ana.getByLabel('Priority').selectOption('high');
  await button(ana, 'Add case').click();
  await ana.waitForURL(/cases\/4$/);
  expect(await ana.getByLabel('Step 1, what to do').inputValue()).toBe('Open the inbox');
  expect(
    await ana
      .getByRole('combobox', { name: /^Suite/ })
      .locator('option:checked')
      .textContent(),
  ).toBe('Checkout');
  await ana.getByLabel('Title').fill('Receipt is emailed once');
  await button(ana, 'Save changes').click();
  await see(ana, 'Changes saved');
  await ana.getByRole('button', { name: /^Changed title/ }).click();
  await button(ana, 'Restore this version').click();
  await see(ana, 'Restored version');
  expect(await ana.getByLabel('Title').inputValue()).toBe('Receipt is sent');
  await button(ana, 'In review').click();
  await ana.locator('.statuses button[aria-pressed=true]', { hasText: 'In review' }).waitFor();
  await ana.getByLabel('Write a comment').fill('Check the spam folder too');
  await button(ana, 'Comment').click();
  await ana.locator('.comment', { hasText: 'spam folder' }).waitFor();
  await button(ana, 'Delete case').click();
  await button(ana, 'Delete case').last().click();
  await ana.waitForURL(/cases$/);
  await button(ana, 'Undo').click();
  await ana.waitForURL(/cases\/4$/);
  await nav(ana, 'Test cases');
  await ana.getByLabel('Search cases').fill('#receipts');
  await ana.getByRole('row', { name: /Receipt/ }).waitFor();
  await ana.getByLabel('Search cases').fill('declined');
  await eventually(async () => expect(await ana.locator('tbody tr').count()).toBe(1));
  await ana.getByLabel('Search cases').fill('');
  await eventually(async () => expect(await ana.locator('tbody tr').count()).toBe(4));
  await ana.getByLabel('Select all shown').check();
  await ana.getByLabel('Set status').selectOption('ready');
  await see(ana, 'Changed 4 cases');
});

test('invite a colleague, who joins with their own account', async () => {
  await nav(ana, 'Settings');
  await button(ana, 'Invite someone').click();
  await dialog(ana).getByLabel('Email').fill('ben@example.com');
  await button(ana, 'Create invitation').click();
  const link = await ana.getByLabel('Invitation link').inputValue();
  await button(ana, 'Done').click();
  await see(ana, 'Waiting to join');
  ben = await tab(await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }));
  await ben.goto(link);
  await ben.getByLabel('Your name').fill('Ben');
  await ben.getByLabel('Password').fill('correct horse battery');
  await button(ben, 'Join Acme').click();
  await ben.waitForURL(/overview$/);
  await button(ana, 'Ben').waitFor();
});

test('a plan becomes a run, results appear for a colleague at once, and a failure becomes a defect', async () => {
  await nav(ana, 'Test plans');
  await button(ana, 'New plan').first().click();
  await dialog(ana).getByLabel('Name', { exact: true }).fill('Smoke');
  await dialog(ana).getByRole('button', { name: 'Show cases in Checkout' }).click();
  for (const c of ['Pay by card', 'Pay by wallet', 'Card declined']) await dialog(ana).getByLabel(c).check();
  await button(ana, 'Create plan').click();
  await see(ana, /3 cases/);
  await button(ana, 'Start run').click();
  await dialog(ana).getByLabel('Environment').fill('staging');
  await button(ana, 'Start run').last().click();
  await ana.waitForURL(/runs\/1/);
  await ben.goto(`${url}/w/acme/SHOP/runs/1`);
  await see(ben, '0 of 3 done');
  await ana.getByRole('heading', { name: 'Pay by card' }).waitFor();
  await ana.keyboard.press('p');
  await ana.getByRole('heading', { name: 'Pay by wallet' }).waitFor();
  await see(ben, '1 of 3 done');
  await ana.getByLabel('Comment').first().fill('The wallet never opens');
  await button(ana, /^Fail/).click();
  await see(ana, 'Marked as failed');
  await button(ana, 'Log defect').first().click();
  expect(await dialog(ana).getByLabel('What happens').inputValue()).toContain('The wallet never opens');
  await dialog(ana).getByLabel('Assign to').selectOption({ label: 'Ben' });
  await dialog(ana).getByRole('button', { name: 'Log defect' }).click();
  await see(ana, 'BUG-1 logged');
  await see(ben, '2 of 3 done');
  await button(ben, 'All cases').click();
  await ben
    .getByRole('region', { name: 'Cases in this run' })
    .getByRole('button', { name: /Card declined/ })
    .click();
  await button(ben, /^Skip/).click();
  await see(ben, '3 of 3 done');
  await see(ana, '3 of 3 done');
  await button(ana, 'Finish run').click();
  await button(ana, 'Reopen run').waitFor();
  await see(ben, 'This run is finished');
});

test('defects: move, edit and drag', async () => {
  await nav(ana, 'Defects');
  await ana.locator('.card', { hasText: 'BUG-1' }).dragTo(ana.getByRole('region', { name: 'In progress' }));
  await ana.getByRole('region', { name: 'In progress' }).getByText('BUG-1').waitFor();
  await ana.locator('.card').click();
  await button(ana, 'Move to Fixed').click();
  await button(ana, 'Edit').click();
  await dialog(ana).getByLabel('Severity').selectOption('critical');
  await dialog(ana).getByLabel('Link to an issue elsewhere').fill('https://example.com/issues/9');
  await button(ana, 'Save defect').click();
  await ana.getByRole('link', { name: 'example.com' }).waitFor();
});

test('settings: change a workflow, make and revoke a token, rename the workspace', async () => {
  await nav(ana, 'Settings');
  await ana.getByRole('link', { name: 'Workflows' }).click();
  const defects = ana.getByRole('group', { name: 'From New to' });
  await defects.getByRole('button', { name: 'Closed' }).click();
  await ana.getByRole('group', { name: 'From Closed to' }).getByRole('checkbox', { name: 'Confirmed' }).check();
  await ana.getByRole('img', { name: /Closed to Confirmed/ }).waitFor();
  await button(ana, 'Discard changes').click();
  await button(ana, 'Add status').first().click();
  await ana.getByLabel('Status name').first().fill('Later');
  await button(ana, 'Save workflow').click();
  await see(ana, 'Workflow saved');
  await ana.getByRole('link', { name: 'API and CI' }).click();
  await button(ana, 'New token').click();
  await dialog(ana).getByLabel('Name').fill('CI');
  await button(ana, 'Create token').click();
  const token = await ana.getByRole('textbox', { name: 'API token' }).inputValue();
  await button(ana, 'Done').click();
  const xml =
      '<testsuite name="shop"><testcase classname="shop" name="SHOP-1 pays"/><testcase classname="shop" name="new one"><failure message="boom"/></testcase></testsuite>',
    form = new FormData();
  form.set('file', new File([xml], 'r.xml'));
  form.set('run', 'Nightly');
  expect(
    (
      await fetch(`${url}/api/v1/projects/SHOP/import/junit`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: form,
      })
    ).status,
  ).toBe(201);
  await ben.goto(`${url}/w/acme/SHOP/runs`);
  await see(ben, 'Nightly');
  await button(ana, 'Revoke').click();
  await button(ana, 'Revoke token').click();
  await see(ana, 'A token lets CI');
  await ana.getByRole('link', { name: 'General' }).click();
  await ana.getByLabel('Workspace name').fill('Acme QA');
  await button(ana, 'Save name').click();
  await see(ana, 'Workspace renamed');
});

test('no page is wider than the screen, on a phone or a desktop', async () => {
  for (const p of [ana, ben])
    for (const path of [
      'overview',
      'cases',
      'cases/1',
      'cases/new',
      'plans',
      'runs',
      'runs/1',
      'defects',
      'defects/1',
    ]) {
      await p.goto(`${url}/w/acme/SHOP/${path}`);
      await p.locator('h1').waitFor();
      expect([path, await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)]).toEqual([path, 0]);
    }
  await ben.goto(`${url}/w/acme/SHOP/cases`);
  expect(await ben.getByRole('link', { name: 'New case' }).count()).toBe(0);
});

test('dialogs, the phone menu and the tab title work for people on a keyboard', async () => {
  await ana.goto(`${url}/w/acme/SHOP/plans`);
  await eventually(async () => expect(await ana.title()).toBe('Test plans - QORE'));
  const open = button(ana, 'New plan').first();
  await open.press('Enter');
  await ana.keyboard.type('Nightly');
  expect(await dialog(ana).getByLabel('Name', { exact: true }).inputValue()).toBe('Nightly');
  await ana.keyboard.press('Escape');
  await dialog(ana).waitFor({ state: 'detached' });
  expect(await open.evaluate((e) => e === document.activeElement)).toBe(true);
  await ana.keyboard.press('ControlOrMeta+k');
  await ana.keyboard.type('defects');
  await ana.keyboard.press('Enter');
  await ana.waitForURL(/defects$/);

  await ben.goto(`${url}/w/acme/SHOP/plans`);
  await button(ben, 'Open menu').click();
  expect(await ben.locator('main').evaluate((e) => (e as HTMLElement).inert)).toBe(true);
  await ben.keyboard.press('Escape');
  expect(await button(ben, 'Open menu').evaluate((e) => e === document.activeElement)).toBe(true);
});

test('sign out', async () => {
  await button(ana, 'Sign out').click();
  await ana.getByRole('heading', { name: 'Sign in to QORE' }).waitFor();
  await ana.getByRole('link', { name: 'I forgot my password' }).click();
  await ana.getByLabel('Email').fill('ana@example.com');
  await button(ana, 'Send me a link').click();
  await see(ana, 'does not send email');
  expect(problems).toEqual([]);
});
