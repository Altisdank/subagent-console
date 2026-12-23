// A subagent with 5,000 steps must open quickly and must not fill the DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BIG_STEPS } from '../fixtures/gen-fixtures.mjs';
import { workspace, openPage, openAgent, row, steps, scroller, place, assertQuiet, until, wait, T, skip } from './harness.mjs';

const BUDGET_MS = 1500;
const MAX_NODES = 12_000;
const w = workspace();
test.after(() => w.close());

test(`${BIG_STEPS} steps: open in under ${BUDGET_MS} ms, bounded DOM, older steps on demand`, { skip }, async () => {
  const fx = w.fixtures(['big']);
  const srv = await w.server(fx);
  const { page, seen, close } = await openPage(await w.browser(), srv.url);
  const big = fx.manifest.agents.big;
  const small = fx.manifest.agents.small;
  const nodes = () => page.evaluate(() => document.querySelectorAll('*').length);
  await openAgent(page, small.description);
  await steps(page).getByText(small.report).first().waitFor();
  const target = row(page, big.description);
  await target.waitFor();
  // click -> the newest part of the log is painted (cold: the server has not read this file yet)
  const ms = await target.evaluate((el, [report, label]) => new Promise((resolve) => {
    const t0 = performance.now();
    const look = () => {
      const box = document.querySelector(`[aria-label="${label}"]`);
      if (box && box.textContent.includes(report)) requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round(performance.now() - t0))));
      else setTimeout(look, 10);
    };
    el.click();
    look();
  }), [big.report, T('a11y.steps')]);
  console.log(`# opened ${BIG_STEPS} steps in ${ms} ms, ${await nodes()} DOM nodes`);
  assert.ok(ms < BUDGET_MS, `${ms} ms`);
  assert.ok(await nodes() < MAX_NODES, `${await nodes()} DOM nodes`);

  // scroll back through a good part of the log: older steps load, the DOM stays bounded
  const box = await scroller(page);
  let most = 0;
  for (let i = 0; i < 40; i++) { await box.evaluate((e) => { e.scrollTop = 0; }); await wait(60); most = Math.max(most, await nodes()); }
  assert.ok(most < MAX_NODES, `${most} DOM nodes after scrolling back`);
  assert.ok(!(await steps(page).textContent()).includes(big.report) || (await place(box)).fromEnd > 0);
  const older = await steps(page).textContent();
  assert.ok(!older.includes(`part ${BIG_STEPS - 1} `), 'older steps replaced the newest ones on screen');
  const t0 = Date.now();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  assert.ok(Date.now() - t0 < 500, 'the page still answers');
  await openAgent(page, small.description);
  await until(async () => (await steps(page).textContent()).includes(small.report), 'the small agent again');
  assertQuiet(assert, seen);
  await close();
});
