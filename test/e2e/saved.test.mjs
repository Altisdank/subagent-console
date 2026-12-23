// The two ways to use the page without the server: a saved copy (one HTML file) and the start
// screen of the stand-alone page, where a person hands over the .claude folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderStandalone } from '../../app/scripts/build-standalone.mjs';
import { say } from '../fixtures/gen-fixtures.mjs';
import { workspace, fileUrl, openPage, openAgent, row, roster, steps, showAll, agentPane, loose, assertQuiet, until, T, skip } from './harness.mjs';

const w = workspace();
test.after(() => w.close());
const fx = w.fixtures(['core']);
const M = fx.manifest;
const A = M.agents;
const name = (key) => A[key].description;
const browser = skip ? null : await w.browser();
// built from the sources as they are now; another test checks that the committed file is the same
const STANDALONE = path.join(w.dir, 'standalone.html');
fs.writeFileSync(STANDALONE, renderStandalone().html);

test('a saved copy: one file, readable without a server or a network', { skip }, async () => {
  const file = await w.exportCopy(fx, ['--session', M.sessions.current.id, '--lang', 'sv']);
  const html = fs.readFileSync(file, 'utf8');
  assert.ok(/<title>[^<]+<\/title>\s*<meta name="claude:search" content="[^"]+"/.test(html), 'the description follows the title');
  assert.ok(!html.includes('\ufffd'), 'no broken characters');
  const { page, seen, close } = await openPage(browser, fileUrl(file));
  await row(page, A.report).waitFor();
  assert.match(await page.locator('body').innerText(), loose(T('app.savedCopy')));
  await showAll(page);
  for (const key of M.sessions.current.agents) assert.ok(await row(page, A[key]).count(), key);
  await openAgent(page, A.report);
  await steps(page).getByText(M.agents.report.report).first().waitFor();
  await openAgent(page, A.running);
  assert.match(await agentPane(page).innerText(), loose(T('status.wasRunning')), 'honest about agents that were not finished');
  assert.equal(await page.getByRole('button', { name: loose(T('agent.followLive')) }).count(), 0, 'nothing to follow in a copy');
  assertQuiet(assert, seen);
  await close();
});

const noLocale = { LANG: '', LC_ALL: '', LC_MESSAGES: '' };
test('a saved copy is in Swedish unless asked otherwise', async () => {
  const html = fs.readFileSync(await w.exportCopy(fx, ['--session', M.sessions.current.id], noLocale), 'utf8');
  assert.equal(/<html[^>]* lang="(\w+)"/.exec(html)[1], 'sv');
});

test('a saved copy names the project by its folder, without the way to it', async () => {
  const html = fs.readFileSync(await w.exportCopy(fx, ['--session', M.sessions.current.id, '--lang', 'sv']), 'utf8');
  assert.ok(!html.includes('/home/demo'), 'no home folder');
  assert.match(/"projects":\[\{.{0,200}?"label":"([^"]*)"/.exec(html)[1], /(^|[\\/])kaffelager$/);
});

test('a saved copy works on a phone', { skip }, async () => {
  const file = await w.exportCopy(fx, ['--session', M.sessions.current.id, '--lang', 'sv']);
  const { page, close } = await openPage(browser, fileUrl(file), { size: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await row(page, A.report).tap();
  await steps(page).getByText(M.agents.report.report).first().waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await close();
});

const openStandalone = (url = fileUrl(STANDALONE)) => openPage(browser, url);
async function drop({ page, context }, dir) {
  await page.getByText(/\.claude/).first().waitFor();
  const cdp = await context.newCDPSession(page);
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 700, y: 400, data: { items: [], files: [dir], dragOperationsMask: 1 } });
}
test('start screen: says what to do, in Swedish, and works offline', { skip }, async () => {
  const { page, seen, close } = await openStandalone();
  await page.getByText(/\.claude/).first().waitFor();
  assert.ok((await page.locator('body').innerText()).includes(T('start.private')), 'says that nothing leaves the computer');
  assert.ok(await page.getByRole('button', { name: T('start.pick') }).isVisible());
  assert.ok(await page.locator('input[type="file"]').count(), 'and there is a file picker');
  assertQuiet(assert, seen);
  await close();
});

test('start screen: choosing the folder shows the subagents', { skip }, async () => {
  const { page, seen, close } = await openStandalone();
  await page.locator('input[type="file"]').first().setInputFiles(fx.claudeDir);
  await row(page, A.report).waitFor({ timeout: 10_000 });
  await openAgent(page, A.report);
  await steps(page).getByText(M.agents.report.report).first().waitFor();
  await openAgent(page, A.child);
  await until(async () => (await page.locator('body').innerText()).includes(name('parent')), 'who started it');
  assertQuiet(assert, seen);
  await close();
});

test('start screen on the web: a dropped folder is read and keeps updating', { skip }, async () => {
  const p = await openStandalone(await w.plainSite(STANDALONE));
  const { page, seen, close } = p;
  await page.getByText(T('start.title', { folder: '.claude' })).first().waitFor();
  await drop(p, fx.claudeDir);
  await row(page, A.running).waitFor({ timeout: 10_000 });
  await openAgent(page, A.running);
  fx.live.append('running', [say('Skrivet efter att mappen släpptes.')]);
  await steps(page).getByText('Skrivet efter att mappen släpptes.').waitFor({ timeout: 10_000 });
  assert.deepEqual(seen.errors.filter((e) => !/404/.test(e)), []); // the page asks once whether a console answers here
  assertQuiet(assert, { ...seen, errors: [] });
  await close();
});

test('start screen from disk: browsers refuse dropped folders there, so the page leads to the button', { skip }, async () => {
  const p = await openStandalone();
  const { page, close } = p;
  await drop(p, fx.claudeDir);
  await page.waitForTimeout(800);
  if (!(await row(page, A.report).count())) {
    const body = await page.locator('body').innerText();
    assert.ok(!body.includes(T('start.wrongTitle')), 'the folder is right, so the page must not call it wrong');
    assert.ok(await page.getByRole('button', { name: T('start.pick') }).isVisible(), 'the button that does work is right there');
  }
  await close();
});

test('start screen: a folder without logs gets a friendly answer', { skip }, async () => {
  const { page, close } = await openStandalone();
  const empty = path.join(w.dir, 'tom', '.claude');
  fs.mkdirSync(empty, { recursive: true });
  fs.writeFileSync(path.join(empty, 'settings.json'), '{}');
  await page.locator('input[type="file"]').first().setInputFiles(empty);
  await until(async () => { const t = await page.locator('body').innerText(); return [T('error.noFolderTitle'), T('empty.noConversationsTitle')].some((s) => t.includes(s)) || /(inga|hittade|hittar).{0,40}(loggar|samtal|mappen)/i.test(t); }, 'an explanation');
  assert.equal(await roster(page).locator('[aria-current]').count(), 0);
  await close();
});
