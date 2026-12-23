// Things that happen while somebody watches: new steps, a new subagent, the end, a lost connection.
import test from 'node:test';
import assert from 'node:assert/strict';
import { say, think, tool } from '../fixtures/gen-fixtures.mjs';
import { workspace, openPage, openAgent, roster, row, steps, step, openStep, isOpen, agentPane, scroller, place, loose, assertQuiet, until, wait, T, skip } from './harness.mjs';

const w = workspace();
test.after(() => w.close());
const browser = skip ? null : await w.browser();
/** Every test gets its own folder and server: they change the logs. */
async function watch(key, dir) {
  const fx = w.fixtures(['core'], dir);
  const srv = await w.server(fx);
  const p = await openPage(browser, srv.url);
  await openAgent(p.page, fx.manifest.agents[key]);
  return { fx, srv, ...p, box: () => scroller(p.page) };
}
const many = (n) => Array.from({ length: n }, (_, i) => say(`Rad ${i + 1} av många.\n\n` + 'Lite mer text så att sidan blir lång. '.repeat(6)));

test('following: new steps appear by themselves and the view stays at the newest', { skip }, async () => {
  const { fx, page, seen, close, box } = await watch('running', 'follow');
  await steps(page).getByText('Jag börjar med tabellen.').waitFor();
  assert.ok(!(await agentPane(page).innerText()).includes(T('block.reportNote')), 'no report before there is one');
  fx.live.append('running', many(12));
  await steps(page).getByText('Rad 12 av många.').waitFor();
  const follow = page.getByRole('button', { name: loose(T('agent.followLive')) }).or(page.getByRole('button', { name: loose(T('agent.followingLive')) })).first();
  if (await follow.count() && await follow.getAttribute('aria-pressed') === 'false') await follow.click();
  await until(async () => (await place(await box())).fromEnd < 60, 'the view at the newest step');
  const t0 = Date.now();
  fx.live.append('running', [think('', 900), say('Det här kom precis nu.')]);
  await steps(page).getByText('Det här kom precis nu.').waitFor();
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
  await until(async () => (await place(await box())).fromEnd < 60, 'the view to follow');
  fx.live.finish('running', 'Lagersidan är klar och går att läsa i mobilen.');
  await until(async () => (await agentPane(page).innerText()).includes('Lagersidan är klar'), 'the final report');
  await until(async () => loose(T('status.completed')).test(await row(page, 'Bygg om lagersidan').innerText().catch(() => '')) || loose(T('agent.lineCompleted').split('.')[0]).test(await agentPane(page).innerText()), 'the state "done"');
  assertQuiet(assert, seen);
  await close();
});

test('paused: reading further up is never disturbed; a button counts the new steps and leads there', { skip }, async () => {
  const { fx, page, seen, close, box } = await watch('running', 'paused');
  fx.live.append('running', many(25));
  await steps(page).getByText('Rad 25 av många.').waitFor();
  const b = await box();
  await wait(500);
  await page.mouse.move(700, 450);
  await page.mouse.wheel(0, -1800);
  await wait(500);
  const line = await page.evaluateHandle(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2));
  const y = () => line.evaluate((e) => Math.round(e.getBoundingClientRect().top));
  const before = await y();
  fx.live.append('running', [say('Nytt steg medan jag läser.'), say('Och ett till.')]);
  const pill = page.getByRole('button', { name: loose(T('agent.newSteps_other', { n: 2 })) }).or(page.getByRole('button', { name: loose(T('agent.jumpToLatest')) })).first();
  await pill.waitFor();
  assert.ok(Math.abs((await y()) - before) <= 2, `the text moved ${(await y()) - before}px while reading`);
  await until(async () => /2/.test(await pill.innerText()), 'the number of new steps');
  await pill.click();
  await until(async () => (await place(b)).fromEnd < 60, 'the newest step');
  await steps(page).getByText('Och ett till.').waitFor();
  assertQuiet(assert, seen);
  await close();
});

test('scrolling up in the same moment as a step arrives also counts as "I am reading"', { skip }, async () => {
  const { fx, page, close, box } = await watch('running', 'race');
  fx.live.append('running', many(25));
  await steps(page).getByText('Rad 25 av många.').waitFor();
  await page.mouse.move(700, 450);
  await page.mouse.wheel(0, -1800); // straight after the page scrolled by itself
  await wait(600);
  const b = await box();
  assert.ok((await place(b)).fromEnd > 1000, `the page jumped back to ${(await place(b)).fromEnd}px from the end`);
  fx.live.append('running', [say('Ännu ett steg.')]);
  await wait(1200);
  assert.ok((await place(b)).fromEnd > 1000, 'and it stays there when the next step comes');
  await close();
});

test('an opened step stays open while new steps arrive', { skip }, async () => {
  const { fx, page, close } = await watch('running', 'opened');
  const edit = await openStep(page, /sida\.html/);
  await edit.focus();
  fx.live.append('running', [say('Ett steg till.'), tool('Bash', { command: 'ls' }, 'ok')]);
  await steps(page).getByText('Ett steg till.').waitFor();
  assert.equal(await isOpen(step(page, /sida\.html/)), true);
  assert.match(await page.evaluate(() => document.activeElement.textContent), /sida\.html/, 'keyboard focus stays where it was');
  await close();
});

test('a new subagent turns up in the list without a reload; the open one stays open', { skip }, async () => {
  const { fx, page, seen, close } = await watch('report', 'newcomer');
  fx.live.addAgent('current', { key: 'newcomer', desc: 'Kom in sent', prompt: 'Hjälp till på slutet.', steps: [say('Nu är jag här.')] });
  await row(page, 'Kom in sent').waitFor({ timeout: 8000 });
  await agentPane(page).getByRole('heading', { name: 'Räkna raderna i lagerlistan', exact: true }).waitFor();
  await openAgent(page, 'Kom in sent');
  await steps(page).getByText('Nu är jag här.').waitFor();
  assertQuiet(assert, seen);
  await close();
});

test('a row that is written in two halves shows up once, whole, without an error', { skip }, async () => {
  const { fx, page, close } = await watch('torn', 'torn');
  await steps(page).getByText('Första summan är 300 kronor.').waitFor();
  assert.ok(!(await steps(page).innerText()).includes(T('block.errorTitle')));
  fx.live.completeTorn('torn');
  fx.live.append('torn', [say('Andra summan är 450 kronor.')]);
  await steps(page).getByText('Andra summan är 450 kronor.').waitFor();
  assert.equal(await steps(page).getByText('Första summan är 300 kronor.').count(), 1);
  assert.ok(!(await steps(page).innerText()).includes(T('block.errorTitle')));
  await close();
});

test('the program stops: the page says so, keeps what it had, and picks up again by itself', { skip }, async () => {
  const { fx, srv, page, close } = await watch('running', 'offline');
  await steps(page).getByText('Jag börjar med tabellen.').waitFor();
  const port = new URL(srv.url).port;
  await srv.stop();
  const lost = [T('app.reconnecting'), T('error.offlineTitle')].map((s) => s.replace(/[….]+$/, ''));
  await until(async () => { const t = await page.locator('body').innerText(); return lost.some((s) => t.includes(s)); }, 'a word about the lost connection', 15_000);
  assert.ok((await steps(page).innerText()).includes('Jag börjar med tabellen.'), 'the steps are still readable');
  await w.server(fx, ['--port', port]);
  fx.live.append('running', [say('Tillbaka igen.')]);
  await steps(page).getByText('Tillbaka igen.').waitFor({ timeout: 30_000 });
  await until(async () => { const t = await page.locator('body').innerText(); return !lost.some((s) => t.includes(s)); }, 'the notice to go away', 10_000);
  assert.equal(await steps(page).getByText('Jag börjar med tabellen.').count(), 1, 'nothing is shown twice');
  await close();
});

test('the list keeps its order and scroll while states change', { skip }, async () => {
  const { fx, page, close } = await watch('report', 'steady');
  const top = () => roster(page).evaluate((e) => { let s = e; while (s && s.scrollHeight <= s.clientHeight) s = s.parentElement; return s ? s.scrollTop : 0; });
  await roster(page).evaluate((e) => { for (let s = e; s; s = s.parentElement) if (s.scrollHeight > s.clientHeight && /auto|scroll/.test(getComputedStyle(s).overflowY)) { s.scrollTop = 120; break; } });
  const before = await top();
  for (let i = 0; i < 5; i++) { fx.live.append('running', [say('steg ' + i)]); await wait(200); }
  assert.equal(await top(), before);
  await close();
});
