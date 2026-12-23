import { afterAll, beforeAll, expect, test } from 'bun:test';
import { PHONE, button, see, wider, world } from './world.ts';

let w: Awaited<ReturnType<typeof world>>;
beforeAll(async () => {
  w = await world({ sample: true });
}, 60_000);
afterAll(() => w?.close());

test('filter a report, save it, change it and download it', async () => {
  const p = await w.as('Maya Chen', 'SHOP/reports');
  await see(p, /results from 7 runs/);
  await p.getByRole('combobox', { name: /^Period/ }).selectOption('7');
  await see(p, /results from [1-6] run/);
  await button(p, 'Save report').click();
  await p.getByRole('dialog').getByLabel('Name').fill('This week');
  await p.getByRole('dialog').getByRole('button', { name: 'Save report' }).click();
  await p.getByRole('heading', { name: 'This week', exact: true }).waitFor();
  await button(p, 'Edit This week').click();
  await p.getByRole('dialog').getByLabel('Name').fill('Last seven days');
  await button(p, 'Save changes').click();
  await p.getByRole('heading', { name: 'Last seven days', exact: true }).waitFor();
  const [file] = await Promise.all([p.waitForEvent('download'), button(p, 'CSV').click()]);
  expect(file.suggestedFilename()).toMatch(/^shop-results-.*\.csv$/);
  await button(p, 'Delete Last seven days').click();
  await button(p, 'Delete report').click();
  await p.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
});
test('the API reference lists every endpoint and works on a phone', async () => {
  const p = await w.as('Maya Chen', 'settings/reference', PHONE);
  await p.getByLabel('Find an endpoint').fill('import/junit');
  await see(p, '1 endpoint');
  await p.locator('summary').click();
  await see(p, 'In the address');
  expect(await wider(p)).toBe(0);
});
test('compare a run, and share it with someone who has no account', async () => {
  const p = await w.as('Maya Chen', 'SHOP/runs/7');
  await button(p, 'Compare').click();
  await see(p, 'Newly failing');
  await button(p, 'Close').click();
  await button(p, 'Share').click();
  await button(p, 'Make link').click();
  const url = await p.getByRole('textbox', { name: 'Share link' }).inputValue(),
    guest = await w.open(PHONE);
  await guest.goto(url);
  await guest.getByRole('heading', { name: 'Release 4.2 regression' }).waitFor();
  expect(await wider(guest)).toBe(0);
  await button(p, 'Turn off this link').click();
  await see(p, 'That link no longer works');
  await guest.reload();
  await see(guest, 'This link does not work');
  const phone = await w.as('Dito Prasetya', 'SHOP/reports', PHONE);
  await see(phone, /results from 7 runs/);
  expect(await wider(phone)).toBe(0);
  expect(w.problems).toEqual([]);
});
test("see what a role would change, give it to someone, and keep the only owner's", async () => {
  const p = await w.as('Maya Chen', 'settings/members');
  await button(p, 'Sam Okafor').click();
  await p.getByLabel('Role for Sam Okafor').selectOption('lead');
  await see(p, /Sam could also: create and edit cases/);
  await button(p, 'Make Sam a lead').click();
  await see(p, 'Sam Okafor is now a lead');
  await p.getByLabel('Role for Sam Okafor').selectOption('viewer');
  await see(p, /Sam could no longer: comment/);
  await button(p, /^Maya Chen/)
    .first()
    .click();
  await see(p, /Maya is the only owner/);
});
