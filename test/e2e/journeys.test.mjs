// What a person does with the console, in a real browser against the real server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { workspace, openPage, openAgent, title, showAll, roster, row, steps, step, openStep, isOpen, agentPane, words, loose, assertQuiet, until, T, skip, devices } from './harness.mjs';

const w = workspace();
test.after(() => w.close());
const fx = w.fixtures(['core']);
const M = fx.manifest;
const A = M.agents;
const name = (key) => A[key].description;
const srv = await w.server(fx);
const browser = skip ? null : await w.browser();
const journey = (title, fn, options = {}) => test(title, { skip }, async () => {
  const p = await openPage(browser, srv.url, options);
  try { await fn(p.page, p); assertQuiet(assert, p.seen); } finally { await p.close(); }
});
const text = async (locator) => (await locator.innerText()).replace(/\u00a0/g, ' ');
/** Pick a filter; its label may be followed by a number. */
const choose = (scope, label) => scope.getByRole('button', { name: new RegExp(`^${label}(\\s+\\d+)?$`) }).click();

journey('the newest conversation opens by itself and lists every subagent with its state', async (page) => {
  assert.match(await page.title(), /Subagent Console for Claude/);
  await row(page, A.running).waitFor();
  await showAll(page);
  const list = await text(roster(page));
  for (const key of M.sessions.current.agents) {
    const words = name(key).replace(/^Granska: /, ''); // under the heading "Granska" the row only says the rest
    assert.ok((await text(row(page, A[key]))).includes(words), 'not in the list: ' + key);
  }
  const has = async (key, word) => assert.ok((await text(row(page, A[key]))).match(loose(word)) || (await row(page, A[key]).getAttribute('aria-label') || '').match(loose(word)), `${key} should say "${word}": ${await text(row(page, A[key]))}`);
  await has('running', T('status.running'));
  await has('stopped-user', T('status.killed'));
  await has('stopped-marker', T('status.killed'));
  await has('failed', T('status.failed'));
  await has('stalled', T('status.quietFor'));
  assert.ok(!list.includes('Summarise the conversation'), 'internal agents are not in the list');
  assert.ok(list.includes('granska lagret') || list.includes('granska-lagret'), 'the workflow run has its name');
});

journey('internal subagents can be shown on request', async (page) => {
  await row(page, A.report).waitFor();
  await roster(page).getByRole('button', { name: loose(T('roster.internalShow_other')) }).click();
  await until(async () => (await text(roster(page))).includes('Summarise the conversation'), 'the internal agents');
});

journey('open one subagent: task, steps and report', async (page) => {
  await openAgent(page, A.report);
  assert.match(new URL(page.url()).hash, /^#\S+/, 'the address remembers the open agent');
  const all = await until(async () => { const t = await text(steps(page)); return t.includes('Listan har 42 rader') && t; }, 'the report');
  const at = (x) => all.toLowerCase().indexOf(x.toLowerCase());
  for (const x of [T('block.promptTitle'), A.report.prompt, 'Två rader saknar pris. Jag kontrollerar dem.']) assert.ok(at(x) >= 0, 'missing: ' + x);
  assert.ok(at(A.report.prompt) < at('Två rader saknar pris'), 'the task comes before the work');
  assert.ok(all.toLowerCase().includes(T('block.reportTitle').toLowerCase()));
  assert.ok(all.includes('lager.csv'), 'steps name the file');
  assert.match(await text(agentPane(page)), loose(T('status.completed')));
});

journey('open a step: what was sent and what came back, failures marked', async (page) => {
  await openAgent(page, A.report);
  const failed = step(page, /Count rows without a price/);
  await failed.waitFor();
  assert.match(await text(failed), loose(T('block.toolFailed')));
  await openStep(page, /Count rows without a price/);
  await steps(page).getByText('grep -c ";;" lager.csv').first().waitFor();
  await steps(page).getByText('No such file or directory').first().waitFor();
  await failed.click();
  assert.equal(await isOpen(failed), false);
  const other = step(page, /lager\.csv/);
  await other.focus();
  await page.keyboard.press('Enter'); // the keyboard opens steps too
  assert.equal(await isOpen(other), true);
});

journey('thinking: the words when the log has them, else how long and one explanation', async (page) => {
  await openAgent(page, A['thinking-text']);
  await steps(page).getByText('Sorting by shelf would match how people walk through the store.').waitFor();
  assert.ok(!(await text(agentPane(page))).includes('showThinkingSummaries'), 'nothing to explain when the words are there');
  await openAgent(page, A.report);
  const pane = await until(async () => { const t = await text(agentPane(page)); return t.includes('Listan har 42 rader') && t; }, 'the report');
  assert.match(pane, loose(T('block.thinkingBannerAll').split('.')[0]));
  const why = agentPane(page).getByRole('button', { name: T('block.thinkingWhy') });
  if (await why.count()) await why.first().click();
  await until(async () => (await text(page.locator('body'))).includes('showThinkingSummaries'), 'how to turn thinking on');
  assert.equal((await text(page.locator('body'))).split('showThinkingSummaries').length - 1, 1, 'explained once, not per step');
  await openAgent(page, A['thinking-mixed']);
  await steps(page).getByText('Short names are easier to read on a phone.').waitFor();
  assert.match(await text(agentPane(page)), loose(T('block.thinkingBannerSome').split('.')[0]));
});

journey('a subagent that started its own subagent: both directions', async (page) => {
  await openAgent(page, A.child);
  await until(async () => (await text(page.locator('body'))).includes(name('parent')), 'who started it');
  const pane = agentPane(page).or(page.getByLabel(T('a11y.facts')));
  await pane.locator('button, a').filter({ hasText: name('parent') }).first().click();
  await title(page, A.parent).waitFor();
  await steps(page).getByRole('button', { name: loose(name('child')) }).first().click(); // and down again from the step that started it
  await title(page, A.child).waitFor();
});

journey('stopped, failed and silent agents say so and show no made-up report', async (page) => {
  for (const [key, word] of [['stopped-user', T('agent.lineKilled')], ['failed', T('agent.lineFailed')], ['stalled', T('agent.lineQuiet')]]) {
    await openAgent(page, A[key]);
    const pane = await until(async () => { const t = await text(agentPane(page)); return loose(word).test(t) && t; }, key + ': ' + word);
    assert.ok(!pane.includes(T('block.reportNote')), key + ' has no report');
  }
  await openAgent(page, A.failed);
  await steps(page).getByText('API Error: 529 Overloaded.', { exact: false }).first().waitFor();
});

journey('workflow agents: the task is the computed one, a structured answer is readable', async (page) => {
  await openAgent(page, A['wf-schema']);
  await until(async () => (await text(steps(page))).includes('Granska antalet i listan.'), 'the task');
  assert.match(await text(steps(page)), /fel\W*2\b/i);
});

journey('a result that was saved to its own file, and a picture', async (page, p) => {
  await openAgent(page, A.spilled);
  await openStep(page, /cat server\.log/);
  await steps(page).getByRole('button', { name: loose(T('block.toolShowWhole')) }).first().click();
  await until(async () => (await steps(page).textContent()).includes('slutet av loggen'), 'the whole result');
  await openStep(page, /skarmbild\.png/);
  const img = steps(page).locator('img').first();
  await img.waitFor();
  assert.match(await img.getAttribute('src'), /^data:image\/png;base64,/);
  assert.equal(await img.evaluate((i) => i.decode().then(() => i.naturalWidth)), 8);
  assert.deepEqual(p.seen.outside, []);
});

journey('search: among the subagents and inside one', async (page) => {
  await row(page, A.report).waitFor();
  const find = page.getByPlaceholder(T('agent.searchAgentsPlaceholder'));
  await find.fill('äppelmust');
  await until(async () => (await row(page, A.report).count()) === 0, 'the list to narrow');
  assert.ok(await row(page, A.swedish).count());
  await find.fill('finns inte alls');
  await until(async () => /Hittade inget/.test(await text(roster(page))) || (await text(roster(page))).includes(T('roster.clearSearch')), 'a word about no hits');
  await find.fill('');
  await openAgent(page, A.report);
  const inside = page.getByPlaceholder(T('agent.searchPlaceholder'));
  await inside.waitFor(); // appears together with the steps
  await inside.fill('LAGER.CSV:19');
  await until(async () => loose(T('agent.searchHits_one', { n: 1 })).test(await text(agentPane(page))), '1 hit');
  assert.ok(!(await text(steps(page))).includes('Två rader saknar pris'), 'other steps are out of the way');
  await inside.fill('zzz-inget');
  await until(async () => (await text(agentPane(page))).includes(T('empty.searchNoHit', { query: 'zzz-inget' })), 'a word about no hits');
});

journey('filters narrow the list', async (page) => {
  await row(page, A.report).waitFor();
  await choose(roster(page), T('roster.filterEnded'));
  await until(async () => (await row(page, A.report).count()) === 0, 'finished agents to leave');
  for (const key of ['failed', 'stopped-user', 'stopped-marker']) assert.ok(await row(page, A[key]).count(), key);
  await choose(roster(page), T('roster.filterActive'));
  await row(page, A.running).waitFor();
  assert.equal(await row(page, A.failed).count(), 0);
  await choose(roster(page), T('roster.filterDone'));
  await row(page, A.report).waitFor();
  assert.equal(await row(page, A.running).count(), 0);
  await choose(roster(page), T('roster.filterAll'));
  await showAll(page);
  await row(page, A.running).waitFor();
});

journey('language: English everywhere, and it is remembered', async (page) => {
  await openAgent(page, A.report);
  const E = words('en');
  await page.getByRole('button', { name: T('app.otherLanguageLabel') }).or(page.getByRole('button', { name: T('app.otherLanguage'), exact: true })).first().click();
  await roster(page, E).waitFor();
  assert.equal(await page.getAttribute('html', 'lang'), 'en');
  const body = await text(page.locator('body'));
  assert.ok(body.toLowerCase().includes(E('block.reportTitle').toLowerCase()));
  for (const sv of ['app.live', 'block.promptTitle', 'block.reportNote', 'facts.started', 'roster.sectionActive', 'agent.depthMedium']) if (T(sv) !== E(sv)) assert.ok(!body.includes(T(sv)), 'Swedish left on the page: ' + T(sv));
  assert.doesNotMatch(body, /\{\w+\}|\b(app|agent|block|roster|status|tool|facts)\.[a-z]+[A-Za-z_]*\b/, 'no raw placeholders or keys');
  await page.reload();
  await roster(page, E).waitFor();
});

journey('theme: switches, is remembered, and both are readable', async (page) => {
  await openAgent(page, A.report);
  const look = () => page.evaluate(() => {
    const px = (c) => { const x = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const lum = (c) => { const [r, g, b] = px(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const cs = getComputedStyle(document.body); const bg = lum(cs.backgroundColor); const fg = lum(cs.color);
    return { bg, contrast: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) };
  });
  const dark = await look();
  assert.ok(dark.bg < 0.1, 'follows the computer: dark');
  await page.getByRole('button', { name: T('app.themeToLight') }).click();
  const light = await until(async () => { const l = await look(); return l.bg > 0.6 && l; }, 'the light theme');
  assert.ok(dark.contrast >= 7 && light.contrast >= 7, `contrast ${dark.contrast} / ${light.contrast}`);
  await page.reload();
  await row(page, A.report).waitFor();
  assert.ok((await look()).bg > 0.6, 'remembered');
});

journey('other conversations: Windows, old layouts and one without subagents', async (page) => {
  await row(page, A.report).waitFor();
  const pick = async (key) => {
    await page.getByRole('button', { name: T('conversation.pick') }).or(page.getByRole('button', { name: /^(Gå igenom|Kolla att|Vad betyder|Hitta felet|Jämför två)/ })).first().click();
    await page.getByRole('dialog').or(page.getByRole('listbox')).or(page.getByRole('menu')).first().locator('button, a, [role="option"], [role="menuitem"]').filter({ hasText: M.sessions[key].title }).first().click();
  };
  await pick('windows');
  await openAgent(page, A.windows);
  await steps(page).getByText('Två filer: lager.csv och kvitton.txt.').waitFor();
  await pick('flat');
  await until(async () => (await text(roster(page))).includes('Varför går det inte') || (await text(roster(page))).includes('Sök efter felet'), 'the agent of the flat layout');
  assert.ok(!(await text(roster(page))).includes('Warmup'), 'warm-up agents stay hidden');
  await pick('inline');
  await until(async () => /Beskriv det första|Undersök det första/.test(await text(roster(page))), 'the agents stored inside the conversation');
  assert.match(await text(roster(page)), /Beskriv det andra|Undersök det andra/);
  await pick('empty').catch(async () => { await page.getByRole('button', { name: loose(T('conversation.withoutAgents')) }).first().click(); await pick('empty'); });
  await until(async () => (await text(page.locator('body'))).includes(T('empty.noSubagentsTitle')), 'a friendly empty page');
});

journey('an address opens the same agent again', async (page) => {
  await openAgent(page, A.background);
  const url = page.url();
  await openAgent(page, A.failed);
  await page.goBack().catch(() => {});
  await page.goto('about:blank');
  await page.goto(url);
  await title(page, A.background).waitFor();
});

const phone = skip ? {} : { size: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: devices['iPhone 14'].userAgent };
journey('phone: list, into one subagent, and back again', async (page) => {
  await row(page, A.report).waitFor();
  assert.equal(await agentPane(page).isVisible(), false, 'the list has the screen to itself');
  const fits = async (where) => { const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(wide <= 0, `${where}: ${wide}px too wide`); };
  await fits('list');
  if (!(await row(page, A.report).isVisible())) await showAll(page);
  await row(page, A.report).tap();
  await title(page, A.report).waitFor();
  assert.equal(await roster(page).isVisible(), false, 'the subagent has the screen to itself');
  await until(async () => (await text(steps(page))).includes('Listan har 42 rader'), 'the report');
  await fits('agent');
  for (const b of await agentPane(page).getByRole('button').all()) { if (!(await b.isVisible())) continue; const box = await b.boundingBox(); assert.ok(box.height >= 24, 'too small to tap: ' + await b.innerText()); }
  await page.getByRole('button', { name: T('app.backToAll') }).or(page.getByRole('link', { name: T('app.backToAll') })).or(page.getByRole('button', { name: T('app.back') })).first().tap();
  await row(page, A.report).waitFor();
  assert.equal(await agentPane(page).isVisible(), false);
  await row(page, A.failed).tap();
  await title(page, A.failed).waitFor();
  await page.goBack(); // the phone's own back gesture
  await until(() => roster(page).isVisible(), 'the list after going back');
}, phone);
