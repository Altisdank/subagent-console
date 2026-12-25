// The terrarium: the same subagents as in the list, as small animals at work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { workspace, openPage, row, assertQuiet, title, until, T, skip } from './harness.mjs';

const w = workspace();
test.after(() => w.close());
const fx = w.fixtures(['core']);
const M = fx.manifest;
const A = M.agents;
const browser = skip ? null : await w.browser();
const server = skip ? null : await w.server(fx);
const terrarium = (page) => page.getByRole('region', { name: T('terrarium.title') });

test('everybody in the list has a place, a name of their own and the same status', { skip }, async () => {
  const { page, seen, close } = await openPage(browser, server.url);
  await row(page, A.report).waitFor();
  await page.getByRole('button', { name: T('terrarium.title'), exact: true }).click();
  const staff = terrarium(page).locator('.staff__btn');
  await until(async () => (await staff.count()) > M.sessions.current.agents.length, 'everybody');
  const names = await staff.locator('b').allTextContents();
  assert.equal(new Set(names).size, names.length, 'no two people share a name');

  await staff.filter({ hasText: A.report.description }).first().click();
  const side = terrarium(page).getByRole('complementary');
  await side.getByText(A.report.description).waitFor();
  await side.getByText(T('status.completed'), { exact: true }).waitFor();
  await side.getByText(T('block.reportTitle')).waitFor();
  assert.equal(await side.getByText('null', { exact: true }).count(), 0);
  const name = await side.getByRole('heading', { level: 2 }).textContent();
  await terrarium(page).locator('.sign[aria-pressed="true"]', { hasText: name }).waitFor(); // the right tank is shown

  await side.getByRole('button', { name: T('terrarium.allSteps') }).click();
  await title(page, A.report).waitFor();
  assertQuiet(assert, seen);
  await close();
});

test('the terrarium is remembered, and fits a phone', { skip }, async () => {
  const { page, seen, close } = await openPage(browser, server.url, { size: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.getByRole('button', { name: T('terrarium.title'), exact: true }).tap();
  await terrarium(page).locator('.sign').first().waitFor();
  await page.reload();
  await terrarium(page).locator('.sign').first().tap();
  await terrarium(page).getByRole('button', { name: T('terrarium.allSteps') }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assertQuiet(assert, seen);
  await close();
});
