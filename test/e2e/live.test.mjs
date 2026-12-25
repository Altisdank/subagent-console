// Things that happen while somebody watches: new steps, a new subagent, the end, a lost connection.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { answer, handback, say, think, tool } from '../fixtures/gen-fixtures.mjs';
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
const many = (n) => Array.from({ length: n }, (_, i) => say(`Line ${i + 1} of many.\n\n` + 'Some more text to make the page long. '.repeat(6)));

test('following: new steps appear by themselves and the view stays at the newest', { skip }, async () => {
  const { fx, page, seen, close, box } = await watch('running', 'follow');
  await steps(page).getByText('I will start with the table.').waitFor();
  assert.ok(!(await agentPane(page).innerText()).includes(T('block.reportNote')), 'no report before there is one');
  fx.live.append('running', many(12));
  await steps(page).getByText('Line 12 of many.').waitFor();
  const follow = page.getByRole('button', { name: loose(T('agent.followLive')) }).first();
  if (await follow.count() && await follow.getAttribute('aria-pressed') === 'false') await follow.click();
  await until(async () => (await place(await box())).fromEnd < 60, 'the view at the newest step');
  const t0 = Date.now();
  fx.live.append('running', [think('', 900), say('This came in just now.')]);
  await steps(page).getByText('This came in just now.').waitFor();
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
  await until(async () => (await place(await box())).fromEnd < 60, 'the view to follow');
  fx.live.finish('running', 'The stock page is done and easy to read on a phone.');
  await until(async () => (await agentPane(page).innerText()).includes('The stock page is done'), 'the final report');
  await until(async () => loose(T('status.completed')).test(await row(page, 'Rebuild the stock page').innerText().catch(() => '')) || loose(T('agent.lineCompleted').split('.')[0]).test(await agentPane(page).innerText()), 'the state "done"');
  assertQuiet(assert, seen);
  await close();
});

test('paused: reading further up is never disturbed; a button counts the new steps and leads there', { skip }, async () => {
  const { fx, page, seen, close, box } = await watch('running', 'paused');
  fx.live.append('running', many(25));
  await steps(page).getByText('Line 25 of many.').waitFor();
  const b = await box();
  await wait(500);
  await page.mouse.move(700, 450);
  await page.mouse.wheel(0, -1800);
  await wait(500);
  const line = await page.evaluateHandle(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2));
  const y = () => line.evaluate((e) => Math.round(e.getBoundingClientRect().top));
  const before = await y();
  fx.live.append('running', [say('A new step while I am reading.'), say('And one more.')]);
  const pill = page.getByRole('button', { name: loose(T('agent.newSteps_other', { n: 2 })) }).or(page.getByRole('button', { name: loose(T('agent.jumpToLatest')) })).first();
  await pill.waitFor();
  assert.ok(Math.abs((await y()) - before) <= 2, `the text moved ${(await y()) - before}px while reading`);
  await until(async () => /2/.test(await pill.innerText()), 'the number of new steps');
  await pill.click();
  await until(async () => (await place(b)).fromEnd < 60, 'the newest step');
  await steps(page).getByText('And one more.').waitFor();
  assertQuiet(assert, seen);
  await close();
});

test('scrolling up in the same moment as a step arrives also counts as "I am reading"', { skip }, async () => {
  const { fx, page, close, box } = await watch('running', 'race');
  fx.live.append('running', many(25));
  await steps(page).getByText('Line 25 of many.').waitFor();
  await page.mouse.move(700, 450);
  await page.mouse.wheel(0, -1800); // straight after the page scrolled by itself
  await wait(600);
  const b = await box();
  assert.ok((await place(b)).fromEnd > 1000, `the page jumped back to ${(await place(b)).fromEnd}px from the end`);
  fx.live.append('running', [say('Yet another step.')]);
  await wait(1200);
  assert.ok((await place(b)).fromEnd > 1000, 'and it stays there when the next step comes');
  await close();
});

test('an opened step stays open while new steps arrive', { skip }, async () => {
  const { fx, page, close } = await watch('running', 'opened');
  const edit = await openStep(page, /page\.html/);
  await edit.focus();
  fx.live.append('running', [say('One more step.'), tool('Bash', { command: 'ls' }, 'ok')]);
  await steps(page).getByText('One more step.').waitFor();
  assert.equal(await isOpen(step(page, /page\.html/)), true);
  assert.match(await page.evaluate(() => document.activeElement.textContent), /page\.html/, 'keyboard focus stays where it was');
  await close();
});

test('a new subagent turns up in the list without a reload; the open one stays open', { skip }, async () => {
  const { fx, page, seen, close } = await watch('report', 'newcomer');
  fx.live.addAgent('current', { key: 'newcomer', desc: 'Came in late', prompt: 'Help out at the end.', steps: [say('Here I am.')] });
  await row(page, 'Came in late').waitFor({ timeout: 8000 });
  await agentPane(page).getByRole('heading', { name: 'Count the rows in the stock list', exact: true }).waitFor();
  await openAgent(page, 'Came in late');
  await steps(page).getByText('Here I am.').waitFor();
  assertQuiet(assert, seen);
  await close();
});

test('time bars: seconds of work do not fill the track', { skip }, async () => {
  const fx = w.fixtures(['core'], 'bars');
  const srv = await w.server(fx);
  const { page, seen, close } = await openPage(browser, srv.url, { hash: '#list-' + fx.manifest.sessions.empty.id.slice(0, 8) });
  fx.live.addAgent('empty', { key: 'fresh', desc: 'Just begun', prompt: 'Begin.', steps: [say('Here I am.')] });
  await row(page, 'Just begun').waitFor({ timeout: 8000 });
  await wait(6500); // the page moves the end of the time axis every five seconds
  const part = await page.evaluate(() => { const b = document.querySelector('.row__bar'); return b.getBoundingClientRect().width / b.parentElement.getBoundingClientRect().width; });
  assert.ok(part < 0.5, `the bar fills ${Math.round(part * 100)} % of a minute`);
  assertQuiet(assert, seen);
  await close();
});

test('silence: quiet for a while is still active; an hour after it stalled it is given up, without a reload', { skip }, async () => {
  const fx = w.fixtures(['core'], 'silence');
  const srv = await w.server(fx);
  const { page, close } = await openPage(browser, srv.url, { go: false });
  const a = fx.manifest.agents.stalled; // its log ends 51 minutes ago
  await page.clock.install({ time: Date.now() });
  await page.goto(srv.url + '/');
  await openAgent(page, a);
  const active = roster(page).getByRole('button', { name: new RegExp('^' + T('roster.filterActive')) });
  const count = async () => Number(/\d+/.exec(await active.innerText())[0]);
  const before = await count();
  assert.match(await row(page, a).innerText(), loose(T('status.quietFor')));
  await page.clock.fastForward(20 * 60_000);
  await until(async () => { await page.clock.runFor(1100); return (await row(page, a).innerText()).includes(T('status.noResult')); }, 'the agent to be given up');
  assert.equal(await count(), before - 1, 'it is no longer counted as active');
  assert.ok((await agentPane(page).innerText()).includes(T('statusHelp.noResult')), 'the open agent says so too');
  const follow = agentPane(page).getByRole('button', { name: T('agent.followLive') });
  assert.equal(await follow.count(), 0, 'nothing left to follow');
  fx.live.append('stalled', [say('Awake again.')]);
  await until(async () => { await page.clock.runFor(1100); return (await follow.count()) && (await follow.getAttribute('aria-pressed')) === 'true'; }, 'the view to follow again when it goes on');
  await close();
});

test('a press on a row counts, also when the row changes while the button is down', { skip }, async () => {
  const { fx, page, close } = await watch('report', 'press');
  const a = fx.manifest.agents.running;
  await row(page, a).scrollIntoViewIfNeeded();
  await row(page, a).hover();
  await page.mouse.down();
  fx.live.append('running', [answer('ok'), tool('Bash', { command: 'npm test', description: 'Run one more round' })]);
  await wait(700);
  await page.mouse.up();
  await agentPane(page).getByRole('heading', { name: a.description, exact: true }).waitFor();
  await row(page, a).getByText('one more round').waitFor();
  await close();
});

test('a conversation that is deleted while it is open is gone, not "working"', { skip }, async () => {
  const { fx, page, close } = await watch('report', 'deleted');
  await wait(3000); // the page has settled
  const s = fx.manifest.sessions.current;
  fs.rmSync(path.join(fx.projects, s.slug, s.id), { recursive: true });
  fs.rmSync(path.join(fx.projects, s.slug, s.id + '.jsonl'));
  await until(async () => !(await roster(page).innerText()).includes(T('status.running')), 'the list to stop saying that it works');
  await page.locator('#session-btn').click();
  await page.locator('#picker .pick__title').first().waitFor();
  assert.equal(await page.locator('#picker').getByText(s.title).count(), 0, 'it left the menu');
  await close();
});

test('the menu keeps the keyboard where it was when it is redrawn', { skip }, async () => {
  const { fx, page, close } = await watch('running', 'menu');
  const s = fx.manifest.sessions.empty;
  await page.locator('#session-btn').click();
  await page.locator('#picker .pick__row').filter({ hasText: s.title }).focus();
  fs.appendFileSync(path.join(fx.projects, s.slug, s.id + '.jsonl'), JSON.stringify({ type: 'ai-title', aiTitle: 'A new name', sessionId: s.id }) + '\n');
  await page.locator('#picker').getByText('A new name').waitFor();
  assert.match(await page.evaluate(() => document.activeElement.textContent), /^A new name/);
  await close();
});

test('every finished row says what came out, also after a quick look at another conversation', { skip }, async () => {
  const fx = w.fixtures(['core'], 'outcomes');
  for (let i = 0; i < 14; i++) fx.live.addAgent('empty', { key: 'job' + i, desc: 'Job ' + i, prompt: 'Do it.', endsSecondsAgo: 200 + i, status: 'completed', steps: [handback(`Answer ${i} is that all is well.`)] });
  const srv = await w.server(fx);
  const { page, seen, close } = await openPage(browser, srv.url, { hash: '#list-' + fx.manifest.sessions.empty.id.slice(0, 8) });
  await roster(page).getByText('Answer').first().waitFor();
  for (const key of ['windows', 'empty']) {
    await page.locator('#session-btn').click();
    await page.locator('#picker .pick__row').filter({ hasText: fx.manifest.sessions[key].title }).click();
    await wait(300);
  }
  await until(async () => (await roster(page).getByText(/^Answer \d+ is/).count()) === 14, 'the answer in every row');
  assertQuiet(assert, seen);
  await close();
});

test('a name in Hebrew begins at the right and ends at the left', { skip }, async () => {
  const name = 'בדוק את הרשימה (stock.csv)!';
  const { fx, page, close } = await watch('running', 'hebrew');
  fx.live.addAgent('current', { key: 'hebrew', desc: name, prompt: 'Do it.', steps: [say('Here I am.')] });
  await row(page, name).waitFor({ timeout: 8000 });
  const [first, last] = await row(page, name).locator('.row__name').evaluate((el) => { const x = el.firstChild; return [0, x.data.length - 1].map((i) => { const r = new Range(); r.setStart(x, i); r.setEnd(x, i + 1); return r.getBoundingClientRect().left; }); });
  assert.ok(last < first, 'the sentence ends at the left');
  await close();
});

test('a row that is written in two halves shows up once, whole, without an error', { skip }, async () => {
  const { fx, page, close } = await watch('torn', 'torn');
  await steps(page).getByText('The first sum is 300 euros.').waitFor();
  assert.ok(!(await steps(page).innerText()).includes(T('block.errorTitle')));
  fx.live.completeTorn('torn');
  fx.live.append('torn', [say('The second sum is 450 euros.')]);
  await steps(page).getByText('The second sum is 450 euros.').waitFor();
  assert.equal(await steps(page).getByText('The first sum is 300 euros.').count(), 1);
  assert.ok(!(await steps(page).innerText()).includes(T('block.errorTitle')));
  await close();
});

test('the program stops: the page says so, keeps what it had, and picks up again by itself', { skip }, async () => {
  const { fx, srv, page, close } = await watch('running', 'offline');
  await steps(page).getByText('I will start with the table.').waitFor();
  const port = new URL(srv.url).port;
  await srv.stop();
  const lost = [T('app.reconnecting'), T('error.offlineTitle')].map((s) => s.replace(/[….]+$/, ''));
  await until(async () => { const t = await page.locator('body').innerText(); return lost.some((s) => t.includes(s)); }, 'a word about the lost connection', 15_000);
  assert.ok((await steps(page).innerText()).includes('I will start with the table.'), 'the steps are still readable');
  await w.server(fx, ['--port', port]);
  fx.live.append('running', [say('Back again.')]);
  await steps(page).getByText('Back again.').waitFor({ timeout: 30_000 });
  await until(async () => { const t = await page.locator('body').innerText(); return !lost.some((s) => t.includes(s)); }, 'the notice to go away', 10_000);
  assert.equal(await steps(page).getByText('I will start with the table.').count(), 1, 'nothing is shown twice');
  await close();
});

test('the list keeps its order and scroll while states change', { skip }, async () => {
  const { fx, page, close } = await watch('report', 'steady');
  const top = () => roster(page).evaluate((e) => { let s = e; while (s && s.scrollHeight <= s.clientHeight) s = s.parentElement; return s ? s.scrollTop : 0; });
  await roster(page).evaluate((e) => { for (let s = e; s; s = s.parentElement) if (s.scrollHeight > s.clientHeight && /auto|scroll/.test(getComputedStyle(s).overflowY)) { s.scrollTop = 120; break; } });
  const before = await top();
  for (let i = 0; i < 5; i++) { fx.live.append('running', [say('step ' + i)]); await wait(200); }
  assert.equal(await top(), before);
  await close();
});

/** A console opened beside a Claude that nobody has asked anything yet: one conversation, and it is empty. */
async function emptyFirst(dir) {
  const fx = w.fixtures(['core'], dir);
  const aside = fx.projects + '-later';
  fs.renameSync(fx.projects, aside);
  const id = 'e0e0e0e0-0000-4000-8000-000000000001';
  const cwd = '/home/demo/coffee-stock';
  const folder = path.join(fx.projects, '-home-demo-just-opened');
  fs.mkdirSync(folder, { recursive: true });
  const at = new Date(Date.now() - 3 * 3600_000);
  const file = path.join(folder, id + '.jsonl');
  fs.writeFileSync(file, JSON.stringify({ parentUuid: null, isSidechain: false, type: 'system', subtype: 'local_command', content: '<command-name>/theme</command-name>', level: 'info', timestamp: at.toISOString(), uuid: 'e0e0e0e0-0000-4000-8000-000000000002', cwd, sessionId: id }) + '\n');
  fs.utimesSync(file, at, at);
  const srv = await w.server(fx);
  const p = await openPage(browser, srv.url);
  await roster(p.page).getByText(T('empty.noSubagentsTitle')).waitFor();
  /** Take the subagents out of what begin() will show. The function it gives puts them in place. */
  const hold = () => {
    const moved = [];
    for (const d of fs.readdirSync(aside)) for (const x of fs.readdirSync(path.join(aside, d))) {
      const from = path.join(aside, d, x);
      if (fs.statSync(from).isDirectory()) { const to = `${aside}-held-${moved.length}`; fs.renameSync(from, to); moved.push([to, path.join(fx.projects, d, x)]); }
    }
    return () => { for (const [from, to] of moved) fs.renameSync(from, to); };
  };
  return { ...p, fx, hold, begin() { for (const d of fs.readdirSync(aside)) fs.renameSync(path.join(aside, d), path.join(fx.projects, d)); } };
}

test('an empty conversation gives way when Claude starts subagents in a newer one', { skip }, async () => {
  const { page, seen, close, begin } = await emptyFirst('empty-first');
  begin();
  await row(page, 'Rebuild the stock page').waitFor({ timeout: 10_000 });
  assertQuiet(assert, seen);
  await close();
});

test('an empty conversation gives way when the first subagent starts in a conversation that is already listed', { skip }, async () => {
  const { page, seen, close, begin, hold } = await emptyFirst('empty-listed');
  const release = hold(); // the other conversation is there, but none of its subagents yet
  begin();
  await page.locator('#session-btn').click();
  await page.getByRole('dialog').locator('.pick__row').nth(1).waitFor({ timeout: 10_000 }); // the other conversation is in the menu
  await page.keyboard.press('Escape');
  release();
  await row(page, 'Rebuild the stock page').waitFor({ timeout: 10_000 });
  assertQuiet(assert, seen);
  await close();
});

test('an empty conversation opened by its address stays', { skip }, async () => {
  const { page, seen, close, begin } = await emptyFirst('empty-address');
  await page.evaluate(() => { location.hash = ''; });
  await page.evaluate(() => { location.hash = '#list-e0e0e0e0'; });
  begin();
  await roster(page).getByRole('button', { name: T('conversation.switchTo') }).waitFor({ timeout: 10_000 });
  await wait(1200);
  assert.equal(await row(page, 'Rebuild the stock page').count(), 0, 'it did not switch by itself');
  assertQuiet(assert, seen);
  await close();
});

test('an empty conversation the page opened by itself still gives way after a reload', { skip }, async () => {
  const { page, seen, close, begin } = await emptyFirst('empty-reload');
  await page.reload();
  await roster(page).getByText(T('empty.noSubagentsTitle')).waitFor();
  begin();
  await row(page, 'Rebuild the stock page').waitFor({ timeout: 10_000 });
  assertQuiet(assert, seen);
  await close();
});

test('an empty conversation that somebody picked stays, and the newer one is offered', { skip }, async () => {
  const { page, seen, close, begin } = await emptyFirst('empty-picked');
  await page.locator('#session-btn').click();
  await page.getByRole('dialog').getByText('New conversation').click();
  begin();
  await roster(page).getByRole('button', { name: T('conversation.switchTo') }).waitFor({ timeout: 10_000 });
  assert.equal(await row(page, 'Rebuild the stock page').count(), 0, 'it did not switch by itself');
  await roster(page).getByRole('button', { name: T('conversation.switchTo') }).click();
  await row(page, 'Rebuild the stock page').waitFor();
  assertQuiet(assert, seen);
  await close();
});
