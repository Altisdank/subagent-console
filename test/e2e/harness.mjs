// Shared plumbing for the browser tests: a fake .claude folder, the real server as its own process,
// and Chromium. Without Playwright (or on Node 18) the browser tests are skipped, never failed;
// set SC_REQUIRE_E2E=1 to turn a missing browser into an error.
import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generate } from '../fixtures/gen-fixtures.mjs';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'app', 'cli.mjs');

let playwright = null;
let why = '';
try { playwright = createRequire(import.meta.url)('playwright'); } catch (e) { why = 'Playwright is not available: ' + String(e.message).spliT('\n')[0]; }
if (!playwright && process.env.SC_REQUIRE_E2E === '1') throw new Error(why);
export const skip = playwright ? false : why;
export const devices = playwright ? playwright.devices : {};

/** Everything opened here is closed by `close()`, in reverse order. */
export function workspace() {
  const undo = [];
  const w = {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-console-test-')),
    onClose(fn) { undo.push(fn); },
    async close() { for (const fn of undo.reverse()) await fn(); fs.rmSync(w.dir, { recursive: true, force: true, maxRetries: 5 }); },
    fixtures(sets, sub = 'fx') { return generate({ out: path.join(w.dir, sub), sets }); },
    async browser() { const b = await playwright.chromium.launch(); w.onClose(() => b.close()); return b; },
    /** Start app/cli.mjs so that it sees ONLY the fake folder, never the real ~/.claude. */
    async server(fx, args = []) {
      const p = spawn(process.execPath, [CLI, '--port', '0', '--no-open', ...args], { env: envFor(fx), stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      const url = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server did not start:\n' + out)), 15_000);
        const see = (d) => { out += d; const m = /https?:\/\/127\.0\.0\.1:\d+/.exec(out); if (m) { clearTimeout(timer); resolve(m[0]); } };
        p.stdout.on('data', see); p.stderr.on('data', see);
        p.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server ended with code ${code}:\n${out}`)); });
      });
      const stop = () => new Promise((r) => { if (p.exitCode !== null || p.signalCode) r(); else { p.once('exit', r); p.kill(); } });
      w.onClose(stop);
      return { url, stop, output: () => out, get: async (q) => { const r = await fetch(url + q); return { status: r.status, text: await r.text() }; } };
    },
    /** Any web server that knows nothing about the console: how the single page behaves on the web. */
    async plainSite(file) {
      const s = http.createServer((q, r) => { if (q.url === '/') { r.setHeader('Content-Type', 'text/html; charset=utf-8'); fs.createReadStream(file).pipe(r); } else { r.statusCode = 404; r.end(); } });
      await new Promise((r) => s.listen(0, '127.0.0.1', r));
      w.onClose(() => new Promise((r) => { s.close(r); s.closeAllConnections(); }));
      return 'http://127.0.0.1:' + s.address().port;
    },
    /** Write a saved copy with the real command line tool. */
    exportCopy(fx, args = [], env = {}) {
      const file = path.join(w.dir, 'copy-' + Math.random().toString(36).slice(2) + '.html');
      return new Promise((resolve, reject) => execFile(process.execPath, [CLI, '--export', file, ...args], { env: { ...envFor(fx), ...env } }, (e, so, se) => (e ? reject(new Error(e.message + so + se)) : resolve(file))));
    },
  };
  return w;
}
function envFor(fx) {
  const env = { ...process.env, HOME: fx.out, USERPROFILE: fx.out, CLAUDE_CONFIG_DIR: fx.claudeDir };
  for (const k of Object.keys(env)) if (/^(LOCALAPPDATA|APPDATA|XDG_)/.test(k)) env[k] = path.join(fx.out, 'appdata');
  return env;
}

export const fileUrl = (file) => pathToFileURL(file).href;

/* ------------------------------------------------------------------- words */

const COPY = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'web', 'copy.json'), 'utf8'));
/** The page's own words, so a test never repeats a label that may be reworded. */
export function T(key, vars = {}) {
  const s = key.split('.').reduce((o, k) => o && o[k], COPY);
  if (typeof s !== 'string') throw new Error('copy.json has no ' + key);
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
export const loose = (s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{\w+\\\}/g, '.+?').replace(/\s/g, '\\s'));

/* -------------------------------------------------------------------- page */

/**
 * A page that records everything that must not happen: script errors, CSP reports, dialogs, pop-ups
 * and requests to any other place than the console itself.
 */
export async function openPage(browser, url, { size = { width: 1440, height: 900 }, hash = '', go = true, ...ctx } = {}) {
  const context = await browser.newContext({ viewport: size, locale: 'en-GB', timezoneId: 'Europe/Stockholm', colorScheme: 'dark', ...ctx });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const seen = { errors: [], outside: [], xss: [], dialogs: [], popups: [], csp: [] };
  await context.exposeBinding('__xssReport', (_s, id) => { seen.xss.push(String(id)); });
  await context.exposeBinding('__cspReport', (_s, v) => { seen.csp.push(v); });
  await context.addInitScript(() => {
    window.__xss = (id) => window.__xssReport(id);
    document.addEventListener('securitypolicyviolation', (e) => window.__cspReport(e.violatedDirective + ' ' + e.blockedURI + ' ' + (e.sample || '')));
  });
  page.on('pageerror', (e) => seen.errors.push('error: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') seen.errors.push('console: ' + m.text()); });
  page.on('dialog', (d) => { seen.dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  context.on('page', (p) => { if (p !== page) seen.popups.push(p.url()); });
  const origin = url.startsWith('file:') ? 'file:' : url;
  await context.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(origin) || /^(about|data|blob):/.test(u)) return route.continue();
    seen.outside.push(u);
    return route.abort();
  });
  if (go) await page.goto(url + (url.startsWith('file:') ? '' : '/') + hash);
  return { page, context, seen, close: () => context.close() };
}
export function assertQuiet(assert, seen) {
  assert.deepEqual(seen, { errors: [], outside: [], xss: [], dialogs: [], popups: [], csp: [] });
}

/* ------------------------------------------------- finding things by role */

export const roster = (page) => page.getByRole('navigation', { name: T('a11y.roster') });
export const steps = (page) => page.locator('#steps'); // the "skip to steps" target
export const agentPane = (page) => page.getByRole('main');
/** The row of one agent in the list: by manifest entry, or by name for an agent without a known id. */
export const row = (page, a) => (a.id ? roster(page).locator(`[data-agent="${a.id}"]`) : roster(page).locator('[data-agent]').filter({ hasText: a.description || a })).first();
export async function showAll(page) {
  const more = roster(page).getByRole('button', { name: new RegExp([T('roster.showAllAgents'), T('roster.showMore_other')].map((s) => '^' + s.replace('{n}', '\\d+') + '$').join('|')) });
  for (let i = 0; i < 20 && (await more.count()); i++) { await more.first().click({ timeout: 1500 }).catch(() => {}); await wait(80); } // the list is redrawn in the next frame
}
export const title = (page, a) => agentPane(page).getByRole('heading', { name: a.description || a, exact: true }).first();
export async function openAgent(page, a) {
  await roster(page).locator('[data-agent]').first().waitFor();
  await row(page, a).waitFor({ timeout: 800 }).catch(() => {}); // another conversation may still be on its way in
  if (!(await row(page, a).count())) await showAll(page);
  await row(page, a).click();
  await title(page, a).waitFor();
}
/** One step of the open agent: the thing to press, and whether it is open (a <details> or a button). */
export const step = (page, words) => steps(page).locator('summary, button[aria-expanded]').filter({ hasText: words }).first();
export const isOpen = (s) => s.evaluate((e) => (e.localName === 'summary' ? e.parentElement.open : e.getAttribute('aria-expanded') === 'true'));
export async function openStep(page, words) { const s = step(page, words); await s.waitFor(); if (!(await isOpen(s))) await s.click(); return s; }
/** Unfold everything of the open agent. */
export const expandAll = (page) => agentPane(page).getByRole('button', { name: T('agent.expandAll'), exact: true }).click();
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Poll until `fn` returns something truthy. */
export async function until(fn, what, ms = 6000) {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await wait(50); }
}

/** The element that scrolls the steps (the pane itself or the whole page). */
export function scroller(page) {
  return steps(page).evaluateHandle((el) => { for (let e = el; e; e = e.parentElement) { const o = getComputedStyle(e).overflowY; if ((o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight) return e; } return document.scrollingElement; });
}
export const place = (box) => box.evaluate((e) => ({ top: Math.round(e.scrollTop), fromEnd: Math.round(e.scrollHeight - e.clientHeight - e.scrollTop), height: e.clientHeight }));

/**
 * Read the whole open agent like a person who scrolls from the top to the end. The page may load
 * older steps on the way and may keep only a window of them in the DOM.
 */
export async function readAll(page, { max = 400, at } = {}) {
  const box = await scroller(page);
  let height = -1;
  for (let i = 0; i < max; i++) { // up, until nothing older is loaded
    const h = await box.evaluate((e) => { e.scrollTop = 0; return e.scrollHeight; });
    await wait(120);
    if (h === height && (await place(box)).top === 0) break;
    height = h;
  }
  const seen = new Set();
  for (let i = 0; i < max; i++) {
    for (const s of await steps(page).evaluate((el) => { const out = []; const it = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT); for (let n = it.nextNode(); n; n = it.nextNode()) if (n.children.length === 0 || n.matches('p, li, pre, code, td')) out.push(n.textContent); return out; })) seen.add(s);
    if (at) await at();
    const p = await place(box);
    if (p.fromEnd <= 2) { await wait(120); if ((await place(box)).fromEnd <= 2) break; }
    await box.evaluate((e) => { e.scrollTop += e.clientHeight * 0.8; });
    await wait(60);
  }
  return [...seen].join('\n');
}
