// What a person does with the console, in a real browser against the real server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { workspace, openPage, openAgent, title, showAll, roster, row, steps, step, openStep, isOpen, agentPane, expandAll, loose, assertQuiet, until, T, skip, devices } from './harness.mjs';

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
    const words = name(key).replace(/^Review: /, ''); // under the heading "Review" the row only says the rest
    assert.ok((await text(row(page, A[key]))).includes(words), 'not in the list: ' + key);
  }
  const has = async (key, word) => assert.ok((await text(row(page, A[key]))).match(loose(word)) || (await row(page, A[key]).getAttribute('aria-label') || '').match(loose(word)), `${key} should say "${word}": ${await text(row(page, A[key]))}`);
  await has('running', T('status.running'));
  await has('stopped-user', T('status.killed'));
  await has('stopped-marker', T('status.killed'));
  await has('failed', T('status.failed'));
  await has('stalled', T('status.quietFor'));
  assert.ok(!list.includes('Summarise the conversation'), 'internal agents are not in the list');
  assert.ok(list.includes('review stock') || list.includes('review-stock'), 'the workflow run has its name');
});

journey('internal subagents can be shown on request', async (page) => {
  await row(page, A.report).waitFor();
  await roster(page).getByRole('button', { name: loose(T('roster.internalShow_other')) }).click();
  await until(async () => (await text(roster(page))).includes('Summarise the conversation'), 'the internal agents');
});

journey('open one subagent: task, steps and report', async (page) => {
  await openAgent(page, A.report);
  assert.match(new URL(page.url()).hash, /^#\S+/, 'the address remembers the open agent');
  const all = await until(async () => { const t = await text(steps(page)); return t.includes('The list has 42 rows') && t; }, 'the report');
  const at = (x) => all.toLowerCase().indexOf(x.toLowerCase());
  for (const x of [T('block.promptTitle'), A.report.prompt, 'Two rows have no price. I will check them.']) assert.ok(at(x) >= 0, 'missing: ' + x);
  assert.ok(at(A.report.prompt) < at('Two rows have no price'), 'the task comes before the work');
  assert.ok(all.toLowerCase().includes(T('block.reportTitle').toLowerCase()));
  assert.ok(all.includes('stock.csv'), 'steps name the file');
  assert.match(await text(agentPane(page)), loose(T('status.completed')));
});

journey('open a step: what was sent and what came back, failures marked', async (page) => {
  await openAgent(page, A.report);
  const failed = step(page, /Count rows without a price/);
  await failed.waitFor();
  assert.match(await text(failed), loose(T('block.toolFailed')));
  await openStep(page, /Count rows without a price/);
  await steps(page).getByText('grep -c ";;" stock.csv').first().waitFor();
  await steps(page).getByText('No such file or directory').first().waitFor();
  await failed.click();
  assert.equal(await isOpen(failed), false);
  const other = step(page, /stock\.csv/);
  await other.focus();
  await page.keyboard.press('Enter'); // the keyboard opens steps too
  assert.equal(await isOpen(other), true);
});

journey('one press to what an agent concluded, or to what stopped it', async (page) => {
  const inView = (loc) => loc.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight - 40; });
  await openAgent(page, A.report);
  await steps(page).getByText(A.report.prompt).waitFor(); // it opens at the task
  await agentPane(page).getByRole('button', { name: T('agent.jumpToReport'), exact: true }).click();
  await until(() => inView(steps(page).getByRole('heading', { name: T('block.reportTitle'), exact: true })), 'the final report on screen');
  await openAgent(page, A.failed);
  await agentPane(page).getByRole('button', { name: T('agent.jumpToError'), exact: true }).click();
  await until(() => inView(steps(page).getByText('API Error: 529 Overloaded.', { exact: false }).first()), 'the error on screen');
  assert.equal(await agentPane(page).getByRole('button', { name: T('agent.jumpToReport') }).count(), 0, 'no report to go to');
}, { size: { width: 1280, height: 560 } });

journey('what to show: tools, thoughts and system info can be put away, and stay away', async (page) => {
  await openAgent(page, A['thinking-text']);
  const chip = (key) => agentPane(page).getByRole('button', { name: T('agent.' + key), exact: true });
  const thought = steps(page).getByText('Sorting by shelf would match how people walk through the store.');
  await thought.waitFor();
  await chip('showThoughts').click();
  await until(async () => (await thought.count()) === 0, 'the thoughts to go');
  await openAgent(page, A.report);
  await step(page, /stock\.csv/).waitFor();
  await chip('showTools').click();
  await until(async () => (await step(page, /stock\.csv/).count()) === 0, 'the tools to go');
  await page.reload();
  await title(page, A.report).waitFor();
  assert.equal(await chip('showTools').getAttribute('aria-pressed'), 'false', 'remembered');
  await chip('showTools').click();
  await step(page, /stock\.csv/).waitFor();
  await expandAll(page);
  await steps(page).getByText('grep -c ";;" stock.csv').first().waitFor();
  await agentPane(page).getByRole('button', { name: T('agent.collapseAll'), exact: true }).click();
  await until(async () => !(await isOpen(step(page, /Count rows without a price/))), 'the steps to fold');
});

journey('only the steps that failed, from the facts', async (page) => {
  await openAgent(page, A.report);
  await step(page, /Count rows without a price/).waitFor();
  const facts = page.getByLabel(T('a11y.facts'));
  await facts.getByRole('button', { name: T('facts.errorsShow'), exact: true }).click();
  await until(async () => !(await text(steps(page))).includes('Two rows have no price'), 'the rest to go');
  await step(page, /Count rows without a price/).waitFor();
  await agentPane(page).getByRole('button', { name: T('agent.onlyErrors'), exact: true }).click();
  await steps(page).getByText('Two rows have no price. I will check them.').waitFor();
});

journey('thinking: the words when the log has them, else how long and one explanation', async (page) => {
  await openAgent(page, A['thinking-text']);
  await steps(page).getByText('Sorting by shelf would match how people walk through the store.').waitFor();
  assert.ok(!(await text(agentPane(page))).includes('showThinkingSummaries'), 'nothing to explain when the words are there');
  await openAgent(page, A.report);
  const pane = await until(async () => { const t = await text(agentPane(page)); return t.includes('The list has 42 rows') && t; }, 'the report');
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
  await until(async () => (await text(steps(page))).includes('Review the amounts in the list.'), 'the task');
  assert.match(await text(steps(page)), /mistakes\W*2\b/i);
});

journey('a result that was saved to its own file, and a picture', async (page, p) => {
  await openAgent(page, A.spilled);
  await openStep(page, /cat server\.log/);
  await steps(page).getByRole('button', { name: loose(T('block.toolShowWhole')) }).first().click();
  await until(async () => (await steps(page).textContent()).includes('end of the log'), 'the whole result');
  await openStep(page, /screenshot\.png/);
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
  assert.ok(await row(page, A.unicode).count());
  await find.fill('not there at all');
  await until(async () => (await text(roster(page))).includes(T('empty.searchNoHit', { query: 'not there at all' })), 'a word about no hits');
  await find.fill('');
  await openAgent(page, A.report);
  const inside = page.getByPlaceholder(T('agent.searchPlaceholder'));
  await inside.waitFor(); // appears together with the steps
  await inside.fill('STOCK.CSV:19');
  await until(async () => loose(T('agent.searchHits_one', { n: 1 })).test(await text(agentPane(page))), '1 hit');
  assert.ok(!(await text(steps(page))).includes('Two rows have no price'), 'other steps are out of the way');
  await inside.fill('zzz-nothing');
  await until(async () => (await text(agentPane(page))).includes(T('empty.searchNoHit', { query: 'zzz-nothing' })), 'a word about no hits');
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

journey('English everywhere: no raw keys, no empty places, whatever the browser prefers', async (page) => {
  await openAgent(page, A.report);
  assert.equal(await page.getAttribute('html', 'lang'), 'en');
  const body = await text(page.locator('body'));
  assert.doesNotMatch(body, /\{\w+\}|\b(app|agent|block|roster|status|tool|cmd|facts)\.[a-z]+[A-Za-z_]*\b/, 'no raw placeholders or keys');
  assert.equal(await page.getByRole('button', { name: /svenska|language/i }).count(), 0);
}, { locale: 'sv-SE' });

journey('theme: dark from the start, light only when picked, remembered, and both are readable', async (page) => {
  await openAgent(page, A.report);
  const look = () => page.evaluate(() => {
    const px = (c) => { const x = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const lum = (c) => { const [r, g, b] = px(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const cs = getComputedStyle(document.body); const bg = lum(cs.backgroundColor); const fg = lum(cs.color);
    return { bg, contrast: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) };
  });
  const dark = await look();
  assert.ok(dark.bg < 0.1, 'dark, also on a computer set to light');
  await page.getByRole('button', { name: T('app.themeToLight') }).click();
  const light = await until(async () => { const l = await look(); return l.bg > 0.6 && l; }, 'the light theme');
  assert.ok(dark.contrast >= 7 && light.contrast >= 7, `contrast ${dark.contrast} / ${light.contrast}`);
  await page.reload();
  await row(page, A.report).waitFor();
  assert.ok((await look()).bg > 0.6, 'remembered');
}, { colorScheme: 'light' });

journey('other conversations: Windows, old layouts and one without subagents', async (page) => {
  await row(page, A.report).waitFor();
  const pick = async (key) => {
    await page.getByRole('button', { name: T('conversation.pick') }).or(page.getByRole('button', { name: /^(Go through|Check that|What does|Find the mistake|Compare two)/ })).first().click();
    await page.getByRole('dialog').or(page.getByRole('listbox')).or(page.getByRole('menu')).first().locator('button, a, [role="option"], [role="menuitem"]').filter({ hasText: M.sessions[key].title }).first().click();
  };
  await pick('windows');
  await openAgent(page, A.windows);
  await steps(page).getByText('Two files: stock.csv and receipts.txt.').waitFor();
  await pick('flat');
  await until(async () => (await text(roster(page))).includes('Why is it impossible') || (await text(roster(page))).includes('Search for the mistake'), 'the agent of the flat layout');
  assert.ok(!(await text(roster(page))).includes('Warmup'), 'warm-up agents stay hidden');
  await pick('inline');
  await until(async () => /Describe the first|Look into the first one/.test(await text(roster(page))), 'the agents stored inside the conversation');
  assert.match(await text(roster(page)), /Describe the second|Look into the second one/);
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
  const tooTall = () => page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight);
  assert.equal(await tooTall(), 0, 'one scrollbar, not two');
  await row(page, A.report).waitFor();
  assert.equal(await agentPane(page).isVisible(), false, 'the list has the screen to itself');
  const fits = async (where) => { const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(wide <= 0, `${where}: ${wide}px too wide`); };
  await fits('list');
  if (!(await row(page, A.report).isVisible())) await showAll(page);
  await row(page, A.report).tap();
  await title(page, A.report).waitFor();
  assert.equal(await roster(page).isVisible(), false, 'the subagent has the screen to itself');
  await until(async () => (await text(steps(page))).includes('The list has 42 rows'), 'the report');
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
