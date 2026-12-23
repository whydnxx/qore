import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'bun:test';
// First, because it loads the modules in the order the server does.
import { testApp, eventually } from '@qore/api/test/helpers';
import automation from '@qore/api/modules/automation/index';
import { page as web } from '@qore/api/web';
import type { Env, Fetch } from '@qore/api/kernel';

let browser: Browser, url: string, close: () => void, p: Page, phone: Page, env: Env, state: object;
const problems: string[] = [];
const reply = (d: unknown) => Response.json(d);
// Answers like GitHub does for one repository.
const github = (async (to: string) =>
  to.includes('/branches')
    ? reply([{ name: 'main' }, { name: 'develop' }])
    : to.endsWith('/dispatches')
      ? reply({ workflow_run_id: 9, html_url: 'https://github.com/acme/web/actions/runs/9' })
      : to.includes('/actions/runs/')
        ? reply({ id: 9, html_url: 'https://github.com/acme/web/actions/runs/9', ...state })
        : to.includes('/actions/workflows')
          ? reply({ workflows: [{ name: 'End to end', path: '.github/workflows/e2e.yml', state: 'active' }] })
          : reply({ default_branch: 'main' })) as unknown as Fetch;
const shot = (name: string, on = p) =>
  process.env.SHOTS ? on.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : undefined;

beforeAll(async () => {
  let handle: (r: Request) => Response | Promise<Response> = () => new Response('Starting', { status: 503 });
  const server = Bun.serve({ port: 0, idleTimeout: 255, fetch: (r) => handle(r) });
  url = `http://localhost:${server.port}`;
  const t = await testApp({ publicUrl: url, fetch: github });
  env = t.env;
  handle = (r) => {
    const path = new URL(r.url).pathname;
    return path.startsWith('/api/') ? t.app.fetch(r) : web(path);
  };
  close = () => server.stop(true);
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] }
      : { channel: 'chrome' },
  );
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  p = await context.newPage();
  const api = async (path: string, data: unknown) => {
    const r = await context.request.post(`${url}/api/v1${path}`, {
      data: data as any,
      headers: { origin: url, 'x-qore-workspace': 'acme' },
    });
    expect([path, r.status()]).toEqual([path, 201]);
    return r.json();
  };
  await api('/auth/signup', {
    name: 'Ana',
    email: 'ana@example.com',
    password: 'correct horse battery',
    workspaceName: 'Acme',
  });
  await api('/projects', { name: 'Web Shop', key: 'SHOP' });
  const suite = await api('/projects/SHOP/suites', { name: 'Checkout' });
  const cases = [];
  for (const title of ['Pay by card', 'Card declined shows a reason', 'Wobbles between states', 'Look at the receipt'])
    cases.push(await api('/projects/SHOP/cases', { title, suiteId: suite.id }));
  await api('/projects/SHOP/plans', { name: 'Release', caseIds: cases.map((c) => c.id) });
  await api('/connections', {
    kind: 'github',
    name: 'Our GitHub',
    values: { url: 'https://api.github.com', token: 'x' },
  });
  phone = await (
    await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      colorScheme: 'dark',
      storageState: await context.storageState(),
    })
  ).newPage();
  for (const x of [p, phone]) {
    x.setDefaultTimeout(6000);
    x.on('pageerror', (e) => problems.push(`${x.url()}: ${e.message}`));
  }
}, 60_000);
afterAll(async () => {
  await browser?.close();
  close?.();
});
const button = (name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' });
const see = (text: string | RegExp) => p.getByText(text).first().waitFor();
const dialog = () => p.getByRole('dialog');
const tab = (name: string | RegExp) =>
  p.getByRole('navigation', { name: 'Automation' }).getByRole('link', { name }).click();

test('upload a report, and see what is missing when there is none', async () => {
  await p.goto(`${url}/w/acme/SHOP/automation`);
  await see('0% of cases are automated');
  await button('Upload report').click();
  await dialog().getByRole('button', { name: 'Upload report' }).click();
  await dialog().getByText('Choose a report.').waitFor();
  await dialog()
    .locator('input[type=file]')
    .setInputFiles(fileURLToPath(new URL('../apps/api/test/fixtures/playwright.json', import.meta.url)));
  await dialog().getByLabel('Name of the run').fill('Nightly');
  await shot('upload');
  await dialog().getByRole('button', { name: 'Upload report' }).click();
  await p.waitForURL(/runs\/1/);
  await see('3 automated tests in this run match no case.');
  await p.getByRole('region', { name: 'Automated tests' }).getByText('[firefox]').waitFor();
  await shot('run');
});

test('match tests: link one, create one, ignore one', async () => {
  await p.getByRole('link', { name: 'Match them' }).click();
  await see('Tests to match (3)');
  await shot('match');
  await p.getByRole('listitem').filter({ hasText: 'wobbles' }).getByRole('button', { name: 'Link' }).click();
  await dialog().getByText('Similar name').waitFor();
  await dialog().getByRole('button', { name: 'Link to case' }).click();
  await dialog().getByText('Choose a case.').waitFor();
  await dialog()
    .getByLabel(/Wobbles between states/)
    .check();
  await shot('link');
  await dialog().getByRole('button', { name: 'Link to case' }).click();
  await see('Linked to SHOP-3');
  await p.getByRole('listitem').filter({ hasText: 'known bug' }).getByRole('button', { name: 'Create case' }).click();
  await dialog().getByLabel('Title').fill('Known bug');
  await dialog().getByLabel('Suite').selectOption({ label: 'Checkout' });
  await dialog().getByRole('button', { name: 'Create case' }).click();
  await see('Created 1 case');
  await button('Ignore').click();
  await see('Every test has a case');
  await button('Undo').click();
  await p.getByRole('listitem').filter({ hasText: 'later' }).waitFor();
  await tab('Coverage');
  await see('80% of cases are automated');
  await see('Passed on a retry once in 1 result');
  await shot('coverage');
});

test('a case shows its tests, and can be given another', async () => {
  await p.goto(`${url}/w/acme/SHOP/cases/3`);
  const tests = p.getByRole('region', { name: 'Automated tests' });
  await tests.getByText('a.spec.ts > Checkout › wobbles', { exact: true }).waitFor();
  await tests.getByRole('button', { name: 'Link a test' }).click();
  await dialog().getByLabel('Name of the test').fill('a.spec.ts > Checkout › later');
  await dialog().getByRole('button', { name: 'Link test' }).click();
  await tests.getByText('a.spec.ts > Checkout › later', { exact: true }).waitFor();
  await shot('case');
  await tests.getByRole('button', { name: /^Unlink .*later/ }).click();
  await eventually(async () => expect(await tests.getByText(/later/).count()).toBe(0));
});

test('add a pipeline, start it from a plan, follow it and stop it', async () => {
  await p.goto(`${url}/w/acme/SHOP/automation/pipelines`);
  await button('New pipeline').click();
  await dialog().getByLabel('Repository').fill('https://github.com/acme/web');
  await dialog().getByRole('button', { name: 'Add pipeline' }).click();
  await dialog().getByText('Enter a name.').waitFor();
  await dialog().getByRole('button', { name: 'Find workflows and branches' }).click();
  await dialog().getByText('Found 2 branches and 1 workflow').waitFor();
  expect(await dialog().getByLabel('Branch or tag').inputValue()).toBe('main');
  await dialog().getByLabel(/^Name/).fill('End-to-end');
  await dialog().getByRole('button', { name: 'Add value' }).click();
  await dialog().getByLabel('Name 1').fill('browser');
  await dialog().getByLabel('Value 1', { exact: true }).fill('firefox');
  await shot('pipeline-form');
  await dialog().getByRole('button', { name: 'Add pipeline' }).click();
  await see('Not started from QORE yet');
  await button('Edit End-to-end').click();
  expect(await dialog().getByLabel('Value 1', { exact: true }).inputValue()).toBe('firefox');
  await dialog().getByLabel('Environment').fill('staging');
  await dialog().getByRole('button', { name: 'Save pipeline' }).click();
  await dialog().waitFor({ state: 'detached' });
  await p.goto(`${url}/w/acme/SHOP/plans`);
  await button('Run in CI').click();
  expect(await dialog().getByLabel('Environment').inputValue()).toBe('staging');
  await shot('start');
  await dialog().getByRole('button', { name: 'Start pipeline' }).click();
  await p.waitForURL(/runs\/2/);
  const list = p.getByRole('region', { name: 'Pipelines' });
  await list.getByText('Waiting').waitFor();
  const tick = async () => {
    await env.db.tx((sql) => sql(`update pipeline_runs set next_check_at = now() - interval '1 second'`));
    await automation.tick!(env);
  };
  state = { status: 'in_progress', conclusion: null };
  await tick();
  await list.getByText('Running').waitFor();
  await shot('running');
  await list.getByRole('button', { name: 'Stop' }).click();
  await see('Asked End-to-end to stop');
  state = { status: 'completed', conclusion: 'failure' };
  await tick();
  await list.getByText('Failed').waitFor();
  await list.getByRole('button', { name: 'Start again' }).click();
  await dialog().getByRole('button', { name: 'Start pipeline' }).click();
  await list.getByText('Waiting').waitFor();
});

test('a run with no cases yet can be opened', async () => {
  await p.goto(`${url}/w/acme/SHOP/automation/pipelines`);
  await button('Start').click();
  await dialog().getByLabel('Only what the pipeline reports').check();
  await dialog().getByRole('button', { name: 'Start pipeline' }).click();
  await p.waitForURL(/runs\/3/);
  await see('0 of 0 done');
  await shot('empty-run');
});

test('fits a phone, in the dark', async () => {
  for (const path of [
    'automation',
    'automation/match',
    'automation/pipelines',
    'automation/setup',
    'runs/1',
    'runs/2',
    'runs/3',
    'cases/3',
    'plans',
  ])
    for (const x of [p, phone]) {
      await x.goto(`${url}/w/acme/SHOP/${path}`);
      await x.locator('h1').waitFor();
      await x.waitForTimeout(300);
      expect([path, await x.evaluate(() => document.documentElement.scrollWidth - innerWidth)]).toEqual([path, 0]);
      await shot(`${x === p ? 'desk' : 'phone'}-${path.replaceAll('/', '-')}`, x);
    }
  await phone.goto(`${url}/w/acme/SHOP/automation/pipelines`);
  await phone.getByRole('button', { name: 'New pipeline' }).click();
  await shot('phone-form', phone);
  expect(problems).toEqual([]);
});
