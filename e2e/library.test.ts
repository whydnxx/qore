import { readFile } from 'node:fs/promises';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { page as web } from '@qore/api/web';
import { seed, signUp, testApp, type Client, eventually } from '@qore/api/test/helpers';

// Like app.test.ts, for the library feature. SHOTS=<folder> also saves a picture of each screen.
let browser: Browser, url: string, close: () => void, ana: Page, phone: Page, as: Client;
const problems: string[] = [];

beforeAll(async () => {
  let handle: (r: Request) => Response | Promise<Response> = () => new Response('Starting', { status: 503 });
  const server = Bun.serve({ port: 0, idleTimeout: 255, fetch: (r) => handle(r) });
  url = `http://localhost:${server.port}`;
  const { app } = await testApp({ publicUrl: 'http://qore.test' });
  handle = (r) => {
    const path = new URL(r.url).pathname;
    return path.startsWith('/api/') ? app.fetch(r) : web(path);
  };
  close = () => server.stop(true);
  const user = await signUp(app, 'Ana');
  as = user.as;
  await seed(as);
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] }
      : { channel: 'chrome' },
  );
  const open = async (o: Parameters<Browser['newContext']>[0]) => {
    const c = await browser.newContext(o);
    // The server is told its address is qore.test, so give the browser a way past the origin check.
    await c.addCookies([{ name: 'qore_session', value: user.token, url }]);
    await c.route('**/api/**', (r) =>
      r.continue({ headers: { ...r.request().headers(), authorization: `Bearer ${user.token}` } }),
    );
    const p = await c.newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror', (e) => problems.push(`${p.url()}: ${e.message}`));
    return p;
  };
  ana = await open({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  close?.();
});
const button = (p: Page, name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' });
const see = (p: Page, text: string | RegExp) => p.getByText(text).first().waitFor();
const dialog = (p: Page) => p.getByRole('dialog');
const at = (path: string) => `${url}/w/ana-co/${path}`;
const rows = () => ana.locator('tbody tr th').allTextContents();
const shot = async (p: Page, name: string) => {
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const fits = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);

test('custom fields: add, edit, order, and fill in on a case', async () => {
  await ana.goto(at('settings/fields'));
  await button(ana, 'New field').click();
  await dialog(ana).getByLabel('Name').fill('Squad');
  await dialog(ana).getByLabel('Type').selectOption('choice');
  await button(ana, 'Add field').click();
  await see(ana, 'Add at least one option.');
  await ana.getByLabel('Option 1', { exact: true }).fill('Payments');
  await ana.keyboard.press('Enter');
  await ana.getByLabel('Option 2', { exact: true }).fill('Search');
  await ana.getByLabel('Must be filled in to save a case').check();
  await shot(ana, 'field-form');
  await button(ana, 'Add field').click();
  await see(ana, 'One choice: Payments, Search');
  for (const [name, type] of [
    ['Browsers', 'choices'],
    ['Reviewer', 'person'],
    ['Review by', 'date'],
    ['Flag', 'checkbox'],
  ]) {
    await button(ana, 'New field').click();
    await dialog(ana).getByLabel('Name').fill(name);
    await dialog(ana).getByLabel('Type').selectOption(type);
    if (type === 'choices') await ana.getByLabel('Option 1', { exact: true }).fill('Safari');
    await button(ana, 'Add field').click();
    await button(ana, `Edit ${name}`).waitFor();
  }
  await button(ana, 'Move Flag up').click();
  await eventually(async () =>
    expect(await ana.locator('.list strong').allTextContents()).toEqual([
      'Squad',
      'Browsers',
      'Reviewer',
      'Flag',
      'Review by',
    ]),
  );
  await button(ana, 'Edit Squad').click();
  await dialog(ana).getByLabel('Name').fill('Team');
  await button(ana, 'Save field').click();
  await button(ana, 'Edit Team').waitFor();
  await shot(ana, 'fields');

  await ana.goto(at('SHOP/cases/1'));
  await ana.getByLabel('Flag').check();
  await button(ana, 'Save changes').click();
  await see(ana, 'Fill in Team.');
  await ana.getByLabel(/^Team/).selectOption({ label: 'Payments' });
  await ana.getByLabel('Safari').check();
  await ana.getByLabel('Reviewer').selectOption({ label: 'Ana' });
  await ana.getByLabel('Review by').fill('2027-03-04');
  await button(ana, 'Save changes').click();
  await see(ana, 'Changes saved');
  expect(await button(ana, 'Save changes').isDisabled()).toBe(true);
  await ana.reload();
  await ana.getByLabel('Flag').waitFor();
  expect(await ana.getByLabel('Flag').isChecked()).toBe(true);
  // A title alone is not enough now, so the quick form hands over to the full one.
  await ana.goto(at('SHOP/cases'));
  await ana.getByLabel('Add a case').fill('Quick one');
  await ana.keyboard.press('Enter');
  await ana.waitForURL(/cases\/new\?title=Quick/);
  expect(await ana.getByLabel('Title').inputValue()).toBe('Quick one');
  await ana.getByLabel(/^Team/).selectOption({ label: 'Search' });
  await button(ana, 'Add case').click();
  await ana.waitForURL(/cases\/4$/);
});

test('shared steps and parameters, from the editor into a run', async () => {
  await ana.goto(at('SHOP/cases/1'));
  await ana.getByLabel('Step 1, what to do').fill('Sign in as {{role}}');
  await button(ana, 'Share steps').click();
  await dialog(ana).getByLabel('Name').fill('Sign in');
  await button(ana, 'Share these steps').click();
  await ana.locator('.shared-step', { hasText: 'Sign in as {{role}}' }).waitFor();
  await button(ana, 'Add step').click();
  await ana.getByLabel('Step 2, what to do').fill('Pay in {{browser}}');
  await button(ana, 'Add parameters').click();
  expect(await ana.getByLabel('Parameter 1 name').inputValue()).toBe('role');
  await ana.getByLabel('role, row 1').fill('guest');
  await ana.getByLabel('browser, row 1').fill('Safari');
  await button(ana, 'Add row').click();
  await ana.getByLabel('role, row 2').fill('member');
  await ana.getByLabel('browser, row 2').fill('Chrome');
  await button(ana, 'Fill in all 4 combinations').click();
  await shot(ana, 'case');
  await button(ana, 'Save changes').click();
  await see(ana, 'Changes saved');
  await ana.goto(at('SHOP/cases/2'));
  await button(ana, 'Use shared steps').click();
  await dialog(ana)
    .getByRole('button', { name: /^Sign in/ })
    .click();
  await ana.getByLabel(/^Team/).selectOption({ label: 'Payments' });
  await button(ana, 'Save changes').click();
  await see(ana, 'Changes saved');

  await ana.goto(at('SHOP/shared-steps'));
  await button(ana, 'Used in 2 cases').click();
  await dialog(ana)
    .getByRole('link', { name: /Card declined/ })
    .waitFor();
  await button(ana, 'Close').click();
  await button(ana, 'Edit Sign in').click();
  await dialog(ana).getByLabel('Step 1, what should happen').fill('Hello {{role}}');
  await shot(ana, 'shared-form');
  await button(ana, 'Save shared steps').click();
  await see(ana, 'updated 2 cases');
  await shot(ana, 'shared');

  const { data: run } = await as('POST', '/projects/SHOP/runs', { name: 'Release' });
  expect(run.counts.total).toBe(7);
  await ana.goto(at(`SHOP/runs/${run.number}?case=1.2`));
  await see(ana, 'Sign in as member');
  await see(ana, 'Hello member');
  await ana.keyboard.press('f');
  await see(ana, 'Marked as failed');
  await button(ana, 'Log defect').click();
  await button(ana, 'Log defect').last().click();
  await see(ana, 'BUG-1');
  await shot(ana, 'run');
  const { data: after } = await as('GET', `/projects/SHOP/runs/${run.number}`);
  expect(after.cases.filter((c: any) => c.number === 1).map((c: any) => [c.status, c.defects.length])).toEqual([
    ['untested', 0],
    ['untested', 0],
    ['failed', 1],
    ['untested', 0],
  ]);
});

test('drag to reorder and to another suite, by mouse, touch and keyboard', async () => {
  await ana.goto(at('SHOP/cases'));
  await ana.getByRole('row', { name: /Add an item/ }).waitFor();
  const grip = (p: Page, name: string) => p.getByRole('button', { name: new RegExp(`^Move ${name}`) });
  const drag = async (from: string, to: string, part: number) => {
    const [a, b] = [(await grip(ana, from).boundingBox())!, (await ana.locator(to).boundingBox())!];
    await ana.mouse.move(a.x + 8, a.y + 12);
    await ana.mouse.down();
    await ana.mouse.move(a.x + 30, a.y + 30, { steps: 3 });
    await ana.mouse.move(b.x + 40, b.y + b.height * part, { steps: 5 });
    if (part === 0.2) await shot(ana, 'drag');
    await ana.mouse.up();
  };
  await eventually(async () =>
    expect(await rows()).toEqual(['Quick one', 'Pay with a saved card', 'Card declined shows a reason', 'Add an item']),
  );
  await drag('Card declined', 'tr[data-drop="case:1"]', 0.2);
  await eventually(async () =>
    expect(await rows()).toEqual(['Quick one', 'Card declined shows a reason', 'Pay with a saved card', 'Add an item']),
  );
  await grip(ana, 'Card declined').focus();
  await ana.keyboard.press('ArrowDown');
  await eventually(async () =>
    expect(await rows()).toEqual(['Quick one', 'Pay with a saved card', 'Card declined shows a reason', 'Add an item']),
  );
  await eventually(async () =>
    expect(await ana.evaluate(() => document.activeElement?.getAttribute('data-grip'))).toBe('case2'),
  );
  await drag('Quick one', '.suite-row:has-text("Cart")', 0.5);
  await eventually(async () =>
    expect(await rows()).toEqual(['Pay with a saved card', 'Card declined shows a reason', 'Add an item', 'Quick one']),
  );
  await drag('Cart', '.suite-row:has-text("Checkout")', 0.1);
  await eventually(async () =>
    expect(await ana.locator('.suite-row').allTextContents()).toEqual(['Cart2', 'Checkout2']),
  );
  // Dropped inside another suite, then taken out again.
  await drag('Cart', '.suite-row:has-text("Checkout")', 0.5);
  await eventually(async () =>
    expect(await ana.locator('.suite-row').allTextContents()).toEqual(['Checkout4', 'Cart2']),
  );
  await as(
    'POST',
    `/projects/SHOP/suites/${(await as('GET', '/projects/SHOP/suites')).data.find((s: any) => s.name === 'Cart').id}/arrange`,
    {},
  );

  await phone.goto(at('SHOP/cases'));
  await phone.locator('tr[data-drop="case:4"]').waitFor();
  const cdp = await phone.context().newCDPSession(phone);
  const [a, b] = [
    (await grip(phone, 'Quick one').boundingBox())!,
    (await phone.locator('tr[data-drop="case:1"]').boundingBox())!,
  ];
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: a.x + 10, y }] });
  await touch('touchStart', a.y + 20);
  for (let i = 1; i <= 6; i++) await touch('touchMove', a.y + 20 + ((b.y + 5 - a.y - 20) * i) / 6);
  await shot(phone, 'phone-drag');
  await touch('touchEnd');
  await eventually(async () => expect(await phone.locator('tbody tr th').first().textContent()).toBe('Quick one'));
});

test('copy, move, filter and save a filter', async () => {
  await ana.goto(at('SHOP/cases'));
  await ana.getByLabel('Select Add an item').check();
  await ana.getByLabel('Copy to suite').selectOption('here');
  await ana.getByRole('row', { name: /Add an item \(copy\)/ }).waitFor();
  await ana.getByLabel('Select Add an item (copy)').check();
  await ana.getByLabel('Move to suite').selectOption({ label: 'Checkout' });
  await see(ana, 'Moved 1 case');
  await button(ana, 'More filters').click();
  await ana.getByLabel('Team', { exact: true }).selectOption({ label: 'Payments' });
  await eventually(async () => expect(await rows()).toHaveLength(2));
  await button(ana, 'Save filter').click();
  await dialog(ana).getByLabel('Name').fill('Payments team');
  await button(ana, 'Save filter').last().click();
  await see(ana, 'Saved Payments team');
  await shot(ana, 'filters');
  await ana.reload();
  await ana.getByRole('row', { name: /Add an item \(copy\)/ }).waitFor();
  await ana.getByLabel('Saved filters').selectOption({ label: 'Payments team' });
  await eventually(async () => expect(await rows()).toHaveLength(2));
  await ana.getByLabel('Saved filters').selectOption('manage');
  await dialog(ana).getByLabel('Name of Payments team').fill('Pay');
  await dialog(ana)
    .getByLabel(/^Shared with everyone/)
    .check();
  await shot(ana, 'filters-manage');
  await eventually(async () =>
    expect((await as('GET', '/projects/SHOP/filters')).data[0]).toMatchObject({ name: 'Pay', shared: true }),
  );
  await button(ana, 'Delete Pay').click();
  await see(ana, 'No saved filters');
});

test('import a CSV with its columns, then export', async () => {
  await ana.goto(at('SHOP/cases'));
  await button(ana, 'Import').click();
  const file = {
    name: 'old cases.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Case name,Section,Do,See,Urgency\nLog in,Account > Web,Go,In,High\n,,Leave,Out,\nLog out,Account > Web,Click,Bye,Sometime\n',
    ),
  };
  await ana.getByLabel('File with test cases').setInputFiles(file);
  await see(ana, 'Choose which column holds the title.');
  expect(await button(ana, 'Import').last().isDisabled()).toBe(true);
  for (const [c, to] of [
    ['Case name', 'title'],
    ['Section', 'suite'],
    ['Do', 'step'],
    ['See', 'expected'],
    ['Urgency', 'priority'],
  ])
    await ana.getByLabel(`${c} becomes`).selectOption(to);
  await see(ana, '2 cases to add, in 2 new suites');
  await see(ana, /The priority "Sometime" is not used here/);
  await shot(ana, 'import');
  await button(ana, 'Import 2 cases').click();
  await see(ana, 'Imported 2 cases');
  await ana.getByRole('row', { name: /Log out/ }).waitFor();
  await button(ana, 'Import').click();
  await ana
    .getByLabel('File with test cases')
    .setInputFiles({ ...file, name: 'x.csv', buffer: Buffer.from('PK\u0003\u0004') });
  await see(ana, 'That is an Excel file');
  await button(ana, 'Cancel').click();
  await button(ana, 'Export').click();
  const [d] = await Promise.all([ana.waitForEvent('download'), button(ana, 'Download CSV').click()]);
  expect(d.suggestedFilename()).toBe('SHOP-cases.csv');
  expect(await readFile(await d.path(), 'utf8')).toContain('Account / Web,Log in');
});

test('nothing is wider than a phone, and its dialogs open', async () => {
  for (const path of [
    'SHOP/cases',
    'SHOP/cases/1',
    'SHOP/cases/new',
    'SHOP/shared-steps',
    'settings/fields',
    'SHOP/runs/1',
  ]) {
    await phone.goto(at(path));
    await phone.locator('h1').waitFor();
    await eventually(async () => expect(await phone.locator('.loading').count()).toBe(0));
    await phone.waitForTimeout(300); // lists arrive after the heading
    expect([path, await fits(phone)]).toEqual([path, 0]);
    await shot(phone, `phone-${path.replace(/\W/g, '-')}`);
    if (process.env.SHOTS && path === 'SHOP/cases/1') {
      await phone.getByRole('region', { name: 'Parameters' }).scrollIntoViewIfNeeded();
      await shot(phone, 'phone-parameters');
      await phone.getByLabel(/^Team/).scrollIntoViewIfNeeded();
      await shot(phone, 'phone-case-fields');
    }
  }
  await phone.goto(at('SHOP/cases'));
  await button(phone, 'More filters').click();
  await shot(phone, 'phone-filters');
  await button(phone, 'Import').click();
  await phone.getByLabel('File with test cases').setInputFiles({
    name: 'a.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Title,Suite,Mystery\nOne,A / B,x\n'),
  });
  await see(phone, '1 case to add');
  await shot(phone, 'phone-import');
  expect(await fits(phone)).toBe(0);
  await phone.goto(at('settings/fields'));
  await button(phone, 'New field').click();
  await phone.getByLabel('Type').selectOption('choice');
  await shot(phone, 'phone-field-form');
  expect(problems).toEqual([]);
});
