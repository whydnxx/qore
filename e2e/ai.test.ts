import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { page as web } from '@qore/api/web';
import { DRAFT, claudeSays, fakeNetwork, json } from '@qore/api/test/ai-fake';
import { seed, signUp, testApp, type Client, eventually } from '@qore/api/test/helpers';

// The AI screens in Chrome, with a made-up service behind them. Set SHOTS to a folder to keep pictures.
let browser: Browser, url: string, close: () => void, p: Page, phone: Page, as: Client;
const problems: string[] = [];
const answers: Record<string, unknown> = {
  Draft: {
    cases: [
      DRAFT,
      { ...DRAFT, title: 'A card is declined by the bank' },
      { ...DRAFT, title: 'A saved card is removed' },
    ],
    questions: ['Can a buyer save more than one card?'],
  },
  Improve: {
    title: 'Pay with a saved card',
    description: 'Checks the shortest way to pay.',
    preconditions: 'An account with a saved Visa card',
    steps: [
      { action: 'Open the cart and choose Pay', expected: 'The saved card is shown, ending in 4242' },
      { action: 'Choose Pay now', expected: 'The page says “Order placed” with an order number' },
    ],
    changes: ['Named the button and the message', 'Added the card the tester needs'],
  },
  Review: { gaps: [DRAFT], duplicates: [{ numbers: [1, 2], why: 'Both pay with a card.' }] },
  Explain: {
    cause: 'product',
    explanation: 'The payment page never gets an answer, and shows no error.',
    evidence: ['The spinner never ends'],
    checks: ['The network log of the payment request'],
    defect: {
      title: 'Paying with a saved card never ends',
      description: '1. Pay with a saved card',
      severity: 'critical',
    },
    related_defects: [],
  },
  Summarise: {
    advice: 'not_ready',
    summary: 'One of three cases failed.',
    risks: ['Buyers cannot pay'],
    next: ['Fix it'],
  },
};
const net = fakeNetwork(async (c) => {
  if (c.url.includes('/models'))
    return json({
      data: [
        { id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6' },
        { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' },
      ],
    });
  await new Promise((r) => setTimeout(r, 300));
  const found = Object.keys(answers).find((k) => c.body.system.includes(`\n\n${k}`))!;
  return claudeSays(JSON.stringify(answers[found]));
});

beforeAll(async () => {
  let handle: (r: Request) => Response | Promise<Response> = () => new Response('Starting', { status: 503 });
  const server = Bun.serve({ port: 0, idleTimeout: 255, fetch: (r) => handle(r) });
  url = `http://localhost:${server.port}`;
  const { app } = await testApp({ publicUrl: 'http://qore.test', fetch: net.fetch });
  handle = (r) => {
    const path = new URL(r.url).pathname;
    return path.startsWith('/api/') ? app.fetch(r) : web(path);
  };
  close = () => server.stop(true);
  const ana = await signUp(app, 'Ana');
  as = ana.as;
  const { cases } = await seed(as);
  await as('POST', '/projects/SHOP/runs', {
    name: 'Release 2.4',
    environment: 'staging',
    caseIds: cases.map((k) => k.id),
  });
  await as('POST', '/projects/SHOP/runs/1/results', {
    results: [{ case: 1, status: 'failed', comment: 'The spinner never ends' }],
  });
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] }
      : { channel: 'chrome' },
  );
  const tab = async (options: object) => {
    const context = await browser.newContext(options);
    await context.addCookies([{ name: 'qore_session', value: ana.token, url }]);
    const t = await context.newPage();
    t.setDefaultTimeout(6000);
    t.on('pageerror', (e) => problems.push(`${t.url()}: ${e.message}`));
    return t;
  };
  p = await tab({ viewport: { width: 1440, height: 900 } });
  phone = await tab({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  close?.();
});
const button = (t: Page, name: string | RegExp) => t.getByRole('button', { name, exact: typeof name === 'string' });
const see = (t: Page, text: string | RegExp) => t.getByText(text).first().waitFor();
const open = (t: Page, path: string) => t.goto(`${url}/w/ana-co/${path}`);
const shot = async (t: Page, name: string) =>
  process.env.SHOTS && (await t.screenshot({ path: `${process.env.SHOTS}/${name}.png` }));
const fits = async (t: Page) => {
  expect(await t.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  const over = await t.evaluate(() =>
    [...document.querySelectorAll('dialog')].map((d) => d.scrollWidth - d.clientWidth),
  );
  expect(over.filter((n) => n > 0)).toEqual([]);
};

test('an admin is led to the setup, connects a service and chooses a model', async () => {
  await open(p, 'SHOP/cases');
  await button(p, 'Ask AI').click();
  await p.getByRole('link', { name: 'Set up AI' }).click();
  await button(p, 'New connection').click();
  await shot(p, 'connect');
  await button(p, 'Connect').click();
  await p.locator('.field.bad').waitFor();
  await p.getByLabel('API key').fill('sk-ant-test');
  await button(p, 'Connect').click();
  await see(p, 'Claude is connected');
  await eventually(async () =>
    expect(await p.getByLabel('Model', { exact: false }).last().inputValue()).toBe('claude-opus-5-6'),
  );
  await p.getByLabel('Most tokens per month').fill('5');
  await button(p, 'Save AI settings').click();
  await see(p, 'Enter at least 1,000');
  await p.getByLabel('Most tokens per month').fill('2000000');
  await button(p, 'Save AI settings').click();
  await see(p, 'AI settings saved');
  await see(p, 'In use');
});
test('draft cases from a story, correct one, leave one out and add the rest', async () => {
  await open(p, 'SHOP/cases');
  await button(p, 'Ask AI').click();
  await button(p, 'Draft cases').last().click();
  await see(p, 'at least a sentence');
  await p.getByLabel('Requirement or story').fill('A buyer can pay with a card they saved before.');
  await shot(p, 'draft-form');
  await button(p, 'Draft cases').last().click();
  await see(p, 'The model is working');
  await see(p, 'Can a buyer save more than one card?');
  await p.getByLabel('Draft 1, title').fill('An expired card is refused with a reason');
  await p.getByLabel('Add A saved card is removed').uncheck();
  await button(p, 'Show details of draft 1').click();
  await p.getByLabel('Draft 1, step 1, what should happen').fill('The page says when it expired');
  await shot(p, 'draft-review');
  await p.keyboard.press('Escape');
  await see(p, 'Close and lose 3 drafts?');
  await button(p, 'Cancel').click();
  await p.getByLabel('Add them to').selectOption({ label: 'Checkout' });
  await button(p, 'Add 2 cases').click();
  await p.getByRole('row', { name: /An expired card is refused with a reason/ }).waitFor();
  const k = (await as('GET', '/projects/SHOP/cases/4')).data;
  expect(k).toMatchObject({
    suiteName: 'Checkout',
    priority: 'high',
    steps: [{ expected: 'The page says when it expired' }],
  });
});
test('improve an open case, using only some of the suggestion', async () => {
  await open(p, 'SHOP/cases/1');
  await button(p, 'Improve with AI').click();
  await button(p, 'Suggest improvements').click();
  await see(p, 'Named the button and the message');
  await p.getByLabel('Use this description').uncheck();
  await shot(p, 'improve');
  await button(p, 'Use in this case').click();
  expect(await p.getByLabel('Step 2, what to do').inputValue()).toBe('Choose Pay now');
  expect(await p.getByLabel('Description').inputValue()).toBe('');
  expect((await as('GET', '/projects/SHOP/cases/1')).data.version).toBe(1);
  await button(p, 'Save changes').click();
  await see(p, 'Changes saved');
});
test('shared steps survive a rewrite, and drafts ask for the fields a case must have', async () => {
  const shared = (
    await as('POST', '/projects/SHOP/shared-steps', {
      title: 'Sign in',
      steps: [{ action: 'Open /login', expected: '' }],
    })
  ).data;
  const steps = (await as('GET', '/projects/SHOP/cases/2')).data.steps;
  await as('PATCH', '/projects/SHOP/cases/2', { steps: [{ action: '', expected: '', shared: shared.id }, ...steps] });
  await open(p, 'SHOP/cases/2');
  await button(p, 'Improve with AI').click();
  await button(p, 'Suggest improvements').click();
  // The made-up model forgot the shared step.
  await see(p, 'This leaves out your shared steps "Sign in"');
  expect(JSON.stringify(net.calls.at(-1)!.body)).toContain('[[shared 1]] Sign in: Open /login');
  expect(await p.getByLabel('Use this steps').or(p.getByLabel('Use these steps')).isChecked()).toBe(false);
  await shot(p, 'improve-shared');
  await button(p, 'Use in this case').click();
  await button(p, 'Save changes').click();
  await see(p, 'Changes saved');
  expect((await as('GET', '/projects/SHOP/cases/2')).data.steps[0]).toMatchObject({ shared: shared.id });

  const field = (await as('POST', '/custom-fields', { name: 'Area', type: 'text', required: true })).data;
  await open(p, 'SHOP/cases');
  await button(p, 'Ask AI').click();
  await p.getByLabel('Requirement or story').fill('A buyer can pay with a card they saved before.');
  await button(p, 'Draft cases').last().click();
  await p.getByLabel('Add A saved card is removed').uncheck();
  await p.getByLabel('Add A card is declined by the bank').uncheck();
  await button(p, 'Add 1 case').click();
  await see(p, 'Fill in Area.');
  await p.getByLabel('Area').fill('Payments');
  await shot(p, 'draft-required');
  await button(p, 'Add 1 case').click();
  await p.getByRole('dialog').waitFor({ state: 'detached' });
  const all = (await as('GET', '/projects/SHOP/cases')).data;
  const last = Math.max(...(all.cases ?? all.items ?? all).map((k: { number: number }) => k.number));
  expect((await as('GET', `/projects/SHOP/cases/${last}`)).data.custom).toEqual({ [field.id]: 'Payments' });
  await as('DELETE', `/custom-fields/${field.id}`);
});
test('find gaps and duplicates', async () => {
  await open(p, 'SHOP/cases');
  await button(p, 'Ask AI').click();
  await button(p, 'Find gaps and duplicates').click();
  await button(p, 'Check the cases').click();
  await see(p, 'Both pay with a card.');
  await shot(p, 'coverage');
  await button(p, 'Add 1 case').click();
  await see(p, 'All added.');
});
test('on a phone: explain a failure, log the defect, summarise the run and post it', async () => {
  await open(phone, 'SHOP/runs/1?case=1');
  await button(phone, 'Explain this failure').click();
  await button(phone, 'Explain it').click();
  await see(phone, 'Probably a product defect');
  await fits(phone);
  await shot(phone, 'failure-phone');
  await button(phone, 'Edit and log defect').click();
  const form = phone.getByRole('dialog');
  expect(await form.getByLabel('Title').inputValue()).toBe('Paying with a saved card never ends');
  expect(await form.getByLabel('Severity').inputValue()).toBe('critical');
  await form.getByRole('button', { name: 'Log defect' }).click();
  await see(phone, 'BUG-1 logged');
  await button(phone, 'Summarise with AI').click();
  await see(phone, '2 of 3 cases have no result yet');
  await button(phone, 'Write a summary').click();
  await see(phone, 'Not ready to release');
  await fits(phone);
  await shot(phone, 'summary-phone');
  await button(phone, 'Post as a comment').click();
  await phone.locator('.comment', { hasText: 'Buyers cannot pay' }).waitFor();
});
test('drafts and settings fit a phone, and turning AI off hides it', async () => {
  await open(phone, 'SHOP/cases');
  await button(phone, 'Ask AI').click();
  await phone.getByLabel('Requirement or story').fill('A buyer can pay with a card they saved before.');
  await button(phone, 'Draft cases').last().click();
  await button(phone, 'Show details of draft 1').click();
  await fits(phone);
  await shot(phone, 'draft-phone');
  await open(phone, 'settings/ai');
  await see(phone, 'Latest requests');
  await fits(phone);
  process.env.SHOTS && (await phone.screenshot({ path: `${process.env.SHOTS}/settings-phone.png`, fullPage: true }));
  await open(p, 'settings/ai');
  await see(p, 'Latest requests');
  process.env.SHOTS && (await p.screenshot({ path: `${process.env.SHOTS}/settings.png`, fullPage: true }));
  await p.getByLabel('Use AI in this workspace').click();
  await see(p, 'AI is off for everyone');
  await open(p, 'SHOP/cases');
  await p.getByRole('link', { name: 'New case' }).waitFor();
  expect(await button(p, 'Ask AI').count()).toBe(0);
  expect(problems).toEqual([]);
});
