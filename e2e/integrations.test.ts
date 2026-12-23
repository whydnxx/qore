import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { page as web } from '@qore/api/web';
import { sendAlerts } from '@qore/api/modules/integrations/alerts';
import { fakeServices } from '@qore/api/test/fake-services';
import { seed, signUp, testApp, eventually } from '@qore/api/test/helpers';

let browser: Browser, url: string, close: () => void, ana: Page, env: Awaited<ReturnType<typeof testApp>>['env'];
const world = fakeServices(),
  problems: string[] = [];
const button = (name: string | RegExp) => ana.getByRole('button', { name, exact: typeof name === 'string' });
const dialog = () => ana.getByRole('dialog');
const see = (text: string | RegExp) => ana.getByText(text).first().waitFor();
const shot = (name: string) =>
  process.env.SHOTS ? ana.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : null;

beforeAll(async () => {
  let handle: (r: Request) => Response | Promise<Response> = () => new Response('Starting', { status: 503 });
  const server = Bun.serve({ port: 0, idleTimeout: 255, fetch: (r) => handle(r) });
  url = `http://localhost:${server.port}`;
  const made = await testApp({ publicUrl: 'http://qore.test', fetch: world.fetch });
  env = made.env;
  const who = await signUp(made.app, 'Ana');
  await seed(who.as);
  await who.as('POST', '/projects/SHOP/defects', {
    title: 'Card is charged twice',
    description: 'Twice',
    caseNumber: 1,
  });
  handle = (r) => {
    const path = new URL(r.url).pathname;
    return path.startsWith('/api/') ? made.app.fetch(r) : web(path);
  };
  close = () => server.stop(true);
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] }
      : { channel: 'chrome' },
  );
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addCookies([{ name: 'qore_session', value: who.token, url }]);
  ana = await context.newPage();
  ana.setDefaultTimeout(6000);
  ana.on('pageerror', (e) => problems.push(`${ana.url()}: ${e.message}`));
}, 60_000);
afterAll(async () => {
  await browser?.close();
  close?.();
});

test('connect a self-hosted GitLab, with an error first, then edit it', async () => {
  await ana.goto(`${url}/w/ana-co/SHOP/defects/1`);
  await see(/Connect GitHub, GitLab or Jira in/);
  await ana.getByRole('link', { name: 'Settings, Integrations' }).click();
  await see('Nothing connected yet');
  await button('New connection').click();
  await dialog().getByLabel('Service').selectOption('gitlab');
  await dialog().getByLabel('Address').fill('https://git.example.com/gitlab');
  await button('Connect').click();
  await see('Enter the access token.');
  await dialog().getByLabel('Access token').fill('wrong');
  await button('Connect').click();
  await see(/Saved, but it does not work yet/);
  await see('Needs attention');
  await button('Edit GitLab').click();
  await dialog().getByLabel('Access token').fill('gl-token');
  await button('Save and check').click();
  await ana.locator('.tag', { hasText: 'Working' }).waitFor();
});
test('choose where defects go, change it, and see a mistake beside the field', async () => {
  await button('New destination').click();
  await dialog().locator('[name=target]').fill('web/team/nope');
  await button('Add destination').click();
  await dialog().locator('.field.bad').waitFor();
  await dialog().locator('[name=target]').fill('web/team/shop');
  await dialog().getByLabel('Labels').fill('bug, qa');
  await dialog().getByLabel('When the issue is closed').selectOption({ label: 'Move to Fixed' });
  await shot('destination-form');
  await button('Add destination').click();
  await see('SHOP to web/team/shop');
  await button('Edit web/team/shop').click();
  expect(await dialog().getByLabel('When the issue is closed').inputValue()).toBe('fixed');
  await dialog().getByLabel('Labels').fill('bug');
  await button('Save destination').click();
  await eventually(async () => expect(await ana.locator('.tag', { hasText: 'qa' }).count()).toBe(0));
});
test('add an alert to Slack, and read the delivery log', async () => {
  await button('New connection').click();
  await dialog().getByLabel('Service').selectOption('slack');
  await dialog().getByLabel('Webhook address').fill('https://hooks.slack.com/services/good');
  await button('Connect').click();
  await see('Slack is connected');
  await button('New alert').click();
  for (const l of ['A run finishes', 'A defect is logged']) await dialog().getByLabel(l).uncheck();
  await button('Add alert').click();
  await see('Choose at least one thing to hear about.');
  await dialog().getByLabel('A defect changes status').check();
  await shot('alert-form');
  await button('Add alert').click();
  await see('Every project to Slack');
  await button('Turn off the alert to Slack').click();
  await button('Turn on the alert to Slack').click();
  await button('Turn off the alert to Slack').waitFor();
});
test('create an issue from a defect, follow its status, unlink it and link it again', async () => {
  await ana.goto(`${url}/w/ana-co/SHOP/defects/1`);
  await button('Create issue').click();
  expect(await dialog().getByLabel('Title').inputValue()).toBe('Card is charged twice');
  await dialog().getByRole('button', { name: 'Create issue' }).click();
  await see('Created web/team/shop#1');
  await ana.getByRole('region', { name: 'Issue' }).getByRole('link', { name: 'web/team/shop#1' }).waitFor();
  world.issues.get('web/team/shop#1')!.closed = true;
  await button('Check status').click();
  await ana.locator('.linked-issue .tag', { hasText: 'Closed' }).waitFor();
  await ana.getByRole('heading', { name: 'Fixed' }).waitFor();
  await shot('defect-linked');
  await button('Unlink').click();
  await button('Unlink issue').click();
  await button('Link existing issue').click();
  await dialog().locator('[name=issue]').fill('#9');
  await dialog().getByRole('button', { name: 'Link issue' }).click();
  await dialog().locator('.field.bad').waitFor();
  await dialog().locator('[name=issue]').fill('#1');
  await dialog().getByRole('button', { name: 'Link issue' }).click();
  await see('Linked to web/team/shop#1');
  await sendAlerts(env);
  await ana.goto(`${url}/w/ana-co/settings/integrations`);
  await see(/moved BUG-1 to Fixed because/);
  await ana.locator('.tag', { hasText: 'Delivered' }).first().waitFor();
  await button(/^Details of/)
    .first()
    .click();
  await see(/"event": "defect.moved"/);
  await button('Close').click();
});
test('fits a phone, in light and dark', async () => {
  await ana.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['light', 'dark'] as const) {
    await ana.emulateMedia({ colorScheme: theme });
    for (const path of ['settings/integrations', 'SHOP/defects/1']) {
      await ana.goto(`${url}/w/ana-co/${path}`);
      await see(path.startsWith('S') ? 'Check status' : 'Every project to Slack');
      await (path.startsWith('S') ? button('Unlink') : ana.locator('.tag', { hasText: 'Delivered' }).first()).waitFor();
      expect(await ana.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
      if (path.startsWith('settings'))
        // The tabs once shrank to nothing above a long page.
        expect((await ana.getByRole('navigation', { name: 'Settings' }).boundingBox())!.height).toBeGreaterThan(30);
      await shot(`phone-${theme}-${path.replace(/\W/g, '-')}`);
    }
  }
  await ana.goto(`${url}/w/ana-co/settings/integrations`);
  await button('New alert').click();
  await shot('phone-alert-form');
  expect(problems).toEqual([]);
});
