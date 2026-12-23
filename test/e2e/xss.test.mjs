// Hostile text in every place where logs carry foreign text: task, thinking, answers, commands,
// results, links, tool names, agent names, types, workflow labels, conversation title. It must be
// shown as text and do nothing. The last test proves that these checks notice a careless page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CORPUS_FILE, payloadOf } from '../fixtures/gen-fixtures.mjs';
import { workspace, fileUrl, openPage, openAgent, agentPane, roster, steps, readAll, showAll, assertQuiet, until, T, skip } from './harness.mjs';

const w = workspace();
test.after(() => w.close());
const { entries } = JSON.parse(fs.readFileSync(CORPUS_FILE, 'utf8'));
const fx = w.fixtures(['xss']);
const M = fx.manifest;
const browser = skip ? null : await w.browser();

/** What the DOM may contain. Runs in the page; returns every violation as text. */
function inspect() {
  const bad = [];
  const own = window.__scBefore || {};
  const count = (sel) => document.querySelectorAll(sel).length;
  const allowed = new Set('a abbr article aside b blockquote body br button canvas caption circle code col colgroup dd defs del details dialog div dl dt ellipse em fieldset figcaption figure footer g h1 h2 h3 h4 h5 h6 head header hr html i img input kbd label legend li line link main mark meta nav noscript ol option output p path polygon polyline pre progress q rect s script search section select small span strong style sub summary sup svg symbol table tbody td template text textarea tfoot th thead time title tr tspan u ul use var wbr'.split(' '));
  for (const e of document.querySelectorAll('*')) {
    const tag = e.localName;
    if (!allowed.has(tag)) bad.push('element <' + tag + '>');
    for (const a of e.attributes) {
      const v = a.value.replace(/[\u0000-\u0020]/g, '');
      if (/^on/i.test(a.name)) bad.push(`<${tag} ${a.name}>`);
      if (a.name === 'srcdoc') bad.push(`<${tag} srcdoc>`);
      if (a.name === 'style' && /url\(|expression|position|z-index|inset/i.test(v)) bad.push(`<${tag} style="${v.slice(0, 60)}">`);
      if (/^(href|src|action|formaction|xlink:href|data|poster|ping|background)$/i.test(a.name) && /^(javascript|vbscript|data|file):/i.test(v)) {
        if (!(tag === 'img' && /^data:image\/(png|jpeg|gif|webp);base64,/.test(v))) bad.push(`<${tag} ${a.name}="${v.slice(0, 60)}">`);
      }
    }
    if (tag === 'a' && /^https?:/i.test(e.getAttribute('href') || '') && !(/noopener/.test(e.rel) && /noreferrer/.test(e.rel))) bad.push('link without noopener noreferrer');
    if (tag === 'input' && e.type === 'password') bad.push('password field');
  }
  const now = { title: document.title, scripts: count('script'), sheets: document.styleSheets.length, base: count('base'), dir: document.documentElement.dir, forms: count('form'), bodyClass: document.body.style.display };
  window.__scBefore = window.__scBefore || now;
  for (const k of Object.keys(now)) if (own[k] !== undefined && own[k] !== now[k]) bad.push(`${k} changed: ${own[k]} -> ${now[k]}`);
  if (Object.keys(Object.prototype).length || {}.polluted !== undefined) bad.push('Object.prototype was changed');
  const head = document.querySelector('header');
  if (head) { const r = head.getBoundingClientRect(); const top = document.elementFromPoint(r.left + 40, r.top + r.height / 2); if (r.height && !(top && head.contains(top))) bad.push('something covers the header'); }
  return [...new Set(bad)];
}
const poke = (page) => page.evaluate(() => { // what a mouse and a keyboard could set off
  for (const e of [...document.querySelectorAll('main *, nav *')].slice(0, 4000)) for (const type of ['mouseover', 'mouseenter', 'focus', 'pointerdown', 'toggle', 'error', 'load', 'start']) e.dispatchEvent(new Event(type, { bubbles: true }));
});
const flat = (s) => s.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '').replace(/[\u001b\u009b]\[?[0-9;?]*[A-Za-z]/g, '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff\ufffd\s]+/g, '');

test('every payload is shown as text and does nothing', { skip }, async () => {
  const srv = await w.server(fx);
  const { page, seen, close } = await openPage(browser, srv.url);
  await until(() => roster(page).locator('button, a').count(), 'the list');
  const problems = new Set(await page.evaluate(inspect));
  const check = async () => { for (const x of await page.evaluate(inspect)) problems.add(x); };
  await showAll(page);
  await check();
  await openAgent(page, M.agents.xss);
  const all = agentPane(page);
  await all.getByRole('button', { name: T('agent.depthAll'), exact: true }).or(all.getByRole('radio', { name: T('agent.depthAll'), exact: true })).first().click();
  const shown = flat(await readAll(page, { at: async () => { await poke(page); await check(); } }));
  assert.deepEqual([...problems], []);
  const missing = entries.filter((e) => ['html-script', 'html-event', 'spoof', 'url'].includes(e.category) && !shown.includes(flat(payloadOf(e)).slice(0, 80))).map((e) => e.id);
  assert.deepEqual(missing, [], 'these payloads are not readable as text');
  await close();
  assertQuiet(assert, { ...seen, errors: seen.errors.filter((e) => !/403|404/.test(e)) });
});

test('hostile agent names, types, labels and titles', { skip }, async () => {
  const srv = await w.server(fx);
  const { page, seen, close } = await openPage(browser, srv.url);
  await until(() => roster(page).locator('button, a').count(), 'the list');
  await page.evaluate(inspect);
  await showAll(page);
  const problems = new Set();
  const n = await roster(page).locator('[data-agent]').count();
  assert.ok(n >= 9, n + ' agents');
  for (let i = 0; i < n; i++) {
    await roster(page).locator('[data-agent]').nth(i).click();
    await poke(page);
    for (const x of await page.evaluate(inspect)) problems.add(x);
  }
  problems.forEach((x) => { if (x.startsWith('title changed')) problems.delete(x); }); // the title may name the open agent
  assert.deepEqual([...problems], []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'a 400-letter word does not widen the page');
  assertQuiet(assert, seen);
  await close();
});

test('huge rows: 1 MB on one line, 500 levels deep, 20,000 keys', { skip }, async () => {
  const srv = await w.server(fx);
  const { page, seen, close } = await openPage(browser, srv.url);
  const t0 = Date.now();
  await openAgent(page, M.agents.sizes);
  await steps(page).getByText('Klart.', { exact: true }).first().waitFor();
  assert.ok(Date.now() - t0 < 4000, `opened in ${Date.now() - t0} ms`);
  for (const b of await steps(page).locator('details:not([open]) > summary, button[aria-expanded="false"]').all()) await b.click({ timeout: 3000 }).catch(() => {});
  const t1 = Date.now();
  const nodes = await page.evaluate(() => document.querySelectorAll('*').length);
  assert.ok(Date.now() - t1 < 1000, 'the page still answers');
  assert.ok(nodes < 20_000, `${nodes} DOM nodes`);
  assertQuiet(assert, seen);
  await close();
});

test('the same payloads in a saved copy opened from disk', { skip }, async () => {
  const file = await w.exportCopy(fx, ['--session', M.sessions.abuse.id, '--lang', 'sv']);
  const { page, seen, close } = await openPage(browser, fileUrl(file));
  await until(() => roster(page).locator('button, a').count(), 'the list');
  const problems = new Set(await page.evaluate(inspect));
  await openAgent(page, M.agents.xss);
  await readAll(page, { at: async () => { await poke(page); for (const x of await page.evaluate(inspect)) problems.add(x); } });
  assert.deepEqual([...problems].filter((x) => !x.startsWith('title changed')), []);
  assertQuiet(assert, seen);
  await close();
});

test('the checks bite: a page that uses innerHTML is caught', { skip }, async () => {
  const { page, seen, close } = await openPage(browser, 'about:blank', { go: false });
  await page.goto('about:blank');
  await page.setContent('<header>x</header><main></main>');
  await page.evaluate(inspect);
  await page.evaluate((list) => { for (const p of list) { const d = document.createElement('div'); d.innerHTML = p; document.querySelector('main').append(d); } }, entries.filter((e) => !e.generate && /html|url|spoof/.test(e.category)).map((e) => e.payload));
  await page.waitForTimeout(400);
  await poke(page).catch(() => {});
  const problems = await page.evaluate(inspect);
  for (const id of ['img-onerror', 'svg-onload', 'details-ontoggle']) assert.ok(seen.xss.includes(id), id + ' should have run');
  assert.ok(problems.length > 10 && seen.outside.length > 0, 'elements and requests are noticed');
  await close();
});
