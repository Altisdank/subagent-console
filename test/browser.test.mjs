// The same promises as sources.test.mjs, now in a real browser: real EventSource, a real drop of a real
// folder, a real folder input, pages opened from disk. Plus the security rules only a browser can prove:
// text from the logs never becomes markup, one-file pages make no request, other origins get nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Index } from '../app/server/index.mjs';
import { createApp, staticTable } from '../app/server/http.mjs';
import { exportSnapshot } from '../app/server/snapshot.mjs';
import { normalizeJsonl } from '../app/core/normalize.mjs';
import { renderStandalone } from '../app/scripts/build-standalone.mjs';
import { say, tool, CANARIES } from './fixtures/gen-fixtures.mjs';
import { ROOT, workspace, openPage, openAgent, agentPane, assertQuiet, steps, roster, skip, until, wait } from './e2e/harness.mjs';

const w = workspace();
test.after(() => w.close());
const APP = path.join(ROOT, 'app');

async function serve(projects, port = 0) {
  const index = new Index({ roots: [{ id: 'r0', dir: projects, label: 'fixtures' }], watch: true, tuning: { tickMs: 100 } });
  const files = staticTable({ web: path.join(APP, 'web'), core: path.join(APP, 'core') });
  const blank = path.join(w.dir, 'blank.html');
  fs.writeFileSync(blank, '<!doctype html><title>blank</title><p>drop here</p><input type="file" webkitdirectory>');
  files['/blank.html'] = { file: blank, type: 'text/html; charset=utf-8' };
  const app = createApp({ index, version: 'test', staticFiles: files });
  await new Promise((r) => app.server.listen(port, '127.0.0.1', r));
  app.setPort(app.server.address().port);
  index.start();
  let up = true;
  const stop = async () => { if (!up) return; up = false; index.stop(); app.closeStreams(); app.server.closeAllConnections(); await new Promise((r) => app.server.close(r)); };
  w.onClose(stop);
  return { index, stop, port: app.server.address().port, url: 'http://127.0.0.1:' + app.server.address().port };
}
/** Drop real paths on the page: Chromium builds the same DataTransfer as for a drop from the desktop. */
async function drop(page, ...paths) {
  const cdp = await page.context().newCDPSession(page);
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 200, y: 200, data: { items: [], files: paths, dragOperationsMask: 1 } });
}
/** A blank page of the server, with the modules loaded and three sources open: window.src = { name: source }. */
async function lab(srv, fx, dropped = fx.claudeDir) {
  const { page, seen, close } = await openPage(await browser(), srv.url, { hash: 'blank.html' });
  await page.evaluate(async () => {
    const [server, folder] = [await import('/sources/server.mjs'), await import('/sources/folder.mjs')];
    window.src = { server: server.createServerSource() };
    const got = {};
    window.dropped = new Promise((ok, no) => { got.drop = [ok, no]; });
    window.picked = new Promise((ok, no) => { got.pick = [ok, no]; });
    addEventListener('dragover', (e) => e.preventDefault());
    addEventListener('drop', (e) => { e.preventDefault(); folder.folderSourceFromDrop(e.dataTransfer, { pollMs: 100, fullMs: 500 }).then(...got.drop); });
    document.querySelector('input').addEventListener('change', (e) => folder.folderSourceFromInput(e.target.files).then(...got.pick));
  });
  await drop(page, dropped);
  await page.setInputFiles('input', dropped);
  await page.evaluate(async () => { window.src['dropped folder'] = await window.dropped; window.src['picked folder'] = await window.picked; });
  return { page, seen, close };
}
let shared = null;
const browser = () => shared || (shared = w.browser());

const fx = w.fixtures(['core', 'xss']);
const M = fx.manifest;
const srv = await serve(fx.projects);

test('every source gives the same events in the browser as the core gives in Node', { skip }, async () => {
  const { page, seen, close } = await lab(srv, fx);
  const ids = ['report', 'xss', 'running'].map((k) => M.agents[k].id);
  for (const id of [...ids, M.sessions.current.mainId]) {
    const got = await page.evaluate(async (agent) => {
      const out = {};
      for (const [name, s] of Object.entries(window.src)) out[name] = (await s.events(agent, { limit: 2000 })).events;
      return out;
    }, id);
    const a = srv.index.agents.get(id);
    await srv.index.ensureScanned(a);
    const text = fs.readFileSync(a.path, 'latin1'); // one character per byte, so that positions are byte offsets
    const at = normalizeJsonl(text, { skipAttachments: true }).events.map((e) => e.id + '@' + e.at);
    assert.ok(at.length > 3);
    for (const [name, events] of Object.entries(got)) {
      assert.deepEqual(events.map((e) => e.id + '@' + e.at), at, `${name}: ${id}`);
      assert.deepEqual(events, got.server, `${name}: ${id}`);
    }
  }
  const kinds = await page.evaluate(() => Object.fromEntries(Object.entries(window.src).map(([n, s]) => [n, [s.kind, s.live, s.savedAt === null]])));
  assert.deepEqual(kinds, { server: ['server', true, true], 'dropped folder': ['folder', true, true], 'picked folder': ['folder', false, false] });
  assertQuiet(assert, seen);
  await close();
});

test('live: appended rows reach the page through the event stream and through a dropped folder', { skip }, async () => {
  const f2 = w.fixtures(['core'], 'live');
  const a = f2.manifest.agents.running;
  let s2 = await serve(f2.projects);
  const { page, close } = await lab(s2, f2);
  await page.evaluate(async (id) => {
    window.log = {};
    for (const [name, s] of Object.entries(window.src)) {
      const l = window.log[name] = { texts: [], ids: [], states: [], agents: 0, resets: 0 };
      const { next } = await s.events(id, { tail: 1 });
      s.subscribe({ agentId: id, from: next }, (m) => {
        if (m.type === 'append') for (const e of m.events) { l.ids.push(e.id); if (e.kind === 'text') l.texts.push(e.text); }
        if (m.type === 'connection') l.states.push(m.state);
        if (m.type === 'agent') l.agents++;
        if (m.type === 'reset') l.resets++;
      });
    }
  }, a.id);
  const log = () => page.evaluate(() => window.log);
  const both = async (n, what) => { await until(async () => { const l = await log(); return l.server.texts.length >= n && l['dropped folder'].texts.length >= n; }, what, 10_000); return log(); };
  f2.live.append('running', [say('one 🦐'), tool('Read', { file_path: '/x' }, 'y'), say('two')]);
  await both(2, 'the new rows');
  await until(async () => { const l = await log(); return l.server.agents > 0 && l['dropped folder'].agents > 0; }, 'the new state of the agent');
  let l = await log();
  for (const name of ['server', 'dropped folder']) assert.deepEqual([l[name].texts, new Set(l[name].ids).size === l[name].ids.length, l[name].states[0], l[name].agents > 0], [['one 🦐', 'two'], true, 'live', true], name);
  assert.deepEqual(l['picked folder'].texts, [], 'a picked folder is a copy');

  // the server stops, the log grows, the server comes back on the same port
  await s2.stop();
  await until(async () => (await log()).server.states.includes('reconnecting'), 'the lost connection');
  f2.live.append('running', [say('three')]);
  s2 = await serve(f2.projects, s2.port);
  l = await both(3, 'the row written meanwhile');
  f2.live.append('running', [say('four')]);
  l = await both(4, 'the row after that');
  for (const name of ['server', 'dropped folder']) assert.deepEqual([l[name].texts, new Set(l[name].ids).size === l[name].ids.length, l[name].resets], [['one 🦐', 'two', 'three', 'four'], true, 0], name);
  assert.equal(l.server.states[l.server.states.length - 1], 'live');
  await close();
});

/* ------------------------------------------------------------- whole pages */

const hostileHash = `#agent-${M.agents.xss.sessionId.slice(0, 8)}-${M.agents.xss.agentId}`;
const hostile = async (page) => { // the agent whose every field is hostile, with its steps opened
  await agentPane(page).getByRole('heading', { name: M.agents.xss.description, exact: true }).first().waitFor();
  await until(async () => (await steps(page).locator('button').count()) > 5, 'its steps');
  for (const b of await steps(page).locator('button[aria-expanded="false"]').all()) await b.click({ timeout: 1000 }).catch(() => {});
  await wait(300);
  return page.evaluate(() => ({
    made: document.querySelectorAll('iframe, object, embed, form, base, meta[http-equiv="refresh"], script[src]:not([type="module"]), [onerror], [onload], [onclick], [srcdoc], a[href^="javascript" i], a[href^="data" i], img:not([src^="data:image/"])').length,
    scripts: document.querySelectorAll('script:not([type="application/json"])').length,
  }));
};

test('page from the server: hostile text stays text', { skip }, async () => {
  const { page, seen, close } = await openPage(await browser(), srv.url, { hash: hostileHash });
  assert.deepEqual(await hostile(page), { made: 0, scripts: 1 });
  assert.ok((await page.content()).includes('&lt;script&gt;'), 'it is there, as text');
  assertQuiet(assert, seen);
  await close();
});

test('saved copy from file://: same content, hostile text stays text, not one request', { skip }, async () => {
  const file = path.join(w.dir, 'copy.html');
  await exportSnapshot(new Index({ roots: [{ id: 'r0', dir: fx.projects, label: 'x' }], watch: false, redact: true }).rescan(), { file, session: M.agents.xss.sessionId });
  const { page, seen, close } = await openPage(await browser(), pathToFileURL(file).href, { hash: hostileHash });
  const requests = [];
  page.on('request', (r) => { if (!/^(data|blob):/.test(r.url())) requests.push(r.url()); });
  await page.reload();
  assert.deepEqual(await hostile(page), { made: 0, scripts: 1 });
  assertQuiet(assert, seen);
  assert.deepEqual(requests.map((u) => u.split('#')[0]), [pathToFileURL(file).href]);
  const tried = await page.evaluate(async () => {
    const out = {};
    try { await fetch('https://evil.invalid/x'); out.fetch = 'allowed'; } catch { out.fetch = 'blocked'; }
    out.image = await new Promise((r) => { const i = new Image(); i.onload = () => r('loaded'); i.onerror = () => r('blocked'); i.src = 'https://evil.invalid/x.png'; });
    const s = document.createElement('script'); s.textContent = 'window.ran = 1'; document.body.append(s);
    out.script = window.ran === 1 ? 'ran' : 'blocked';
    return out;
  });
  assert.deepEqual(tried, { fetch: 'blocked', image: 'blocked', script: 'blocked' });
  assert.equal(requests.filter((u) => !u.startsWith('file:') && !u.includes('evil.invalid')).length, 0);
  assert.deepEqual(seen.outside, [], 'the policy stops a request before it leaves');
  await close();
});

/** Any web server that just hands out files, such as GitHub Pages. */
async function staticHost(pages) {
  const host = http.createServer((q, r) => { const p = pages[q.url.split('?')[0]]; r.writeHead(p ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', ...(p && p.headers) }); r.end(p ? p.body : 'no'); });
  await new Promise((r) => host.listen(0, '127.0.0.1', r));
  w.onClose(() => { host.closeAllConnections(); host.close(); });
  return 'http://127.0.0.1:' + host.address().port;
}
const firstWords = (text) => text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 30);

test('standalone page on any web address: drop the .claude folder, read, and follow it live', { skip }, async () => {
  const f3 = w.fixtures(['core'], 'standalone');
  const url = await staticHost({ '/': { body: renderStandalone().html } });
  const { page, seen, close } = await openPage(await browser(), url);
  await page.locator('input[webkitdirectory]').waitFor({ state: 'attached' });
  await drop(page, f3.claudeDir);
  await roster(page).waitFor();
  const a = f3.manifest.agents.running;
  await openAgent(page, a.description);
  f3.live.append('running', [say('A new step after the folder was dropped.')]);
  await steps(page).getByText('A new step after the folder was dropped.').first().waitFor({ timeout: 10_000 });
  await openAgent(page, f3.manifest.agents.report.description);
  await steps(page).getByText(firstWords(f3.manifest.agents.report.report)).first().waitFor();
  const text = await page.content();
  for (const [name, v] of Object.entries(CANARIES.never)) assert.ok(!text.includes(v), name);
  assert.deepEqual([seen.outside, seen.csp, seen.dialogs, seen.errors.filter((e) => !/404/.test(e))], [[], [], [], []]); // the one 404: "is there a console server here?"
  await close();
});

test('standalone page from disk: the folder input works; a drop is refused by the browser and the page survives it', { skip }, async () => {
  const f4 = w.fixtures(['core'], 'fromdisk');
  const file = path.join(w.dir, 'standalone.html');
  fs.writeFileSync(file, renderStandalone().html);
  const { page, seen, close } = await openPage(await browser(), pathToFileURL(file).href);
  const input = page.locator('input[webkitdirectory]');
  await input.waitFor({ state: 'attached' });
  await drop(page, f4.claudeDir);
  await page.getByRole('alert').first().waitFor();
  await input.setInputFiles(f4.claudeDir);
  await roster(page).waitFor();
  // the log goes on after the folder was picked: what was there at that moment can still be read
  f4.live.append('running', [say('After the folder was picked.')]);
  await openAgent(page, f4.manifest.agents.running.description);
  await until(async () => (await steps(page).locator('button').count()) > 0, 'its steps');
  await openAgent(page, f4.manifest.agents.report.description);
  await steps(page).getByText(firstWords(f4.manifest.agents.report.report)).first().waitFor();
  assertQuiet(assert, seen);
  await close();
});

test('the page as an artifact: in a sandboxed frame, without storage, network or a policy of its own', { skip }, async () => {
  const { html } = await exportSnapshot(new Index({ roots: [{ id: 'r0', dir: fx.projects, label: 'x' }], watch: false, redact: true }).rescan(), { session: M.sessions.current.id, csp: false });
  assert.ok(!html.includes('Content-Security-Policy'));
  const url = await staticHost({
    '/': { body: '<!doctype html><title>host</title><iframe src="/page" sandbox="allow-scripts" style="width:1200px;height:800px"></iframe>' },
    '/page': { body: html, headers: { 'content-security-policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:" } },
  });
  const { page, seen, close } = await openPage(await browser(), url);
  const frame = page.frameLocator('iframe');
  await frame.getByRole('navigation').first().waitFor();
  await frame.getByText(M.agents.report.description).first().click();
  await frame.getByText(firstWords(M.agents.report.report)).first().waitFor();
  assert.deepEqual([seen.errors, seen.outside, seen.dialogs, seen.popups], [[], [], [], []]);
  await close();
});

/* ---------------------------------------------------------- the server's page */

test('policy of the served page: strings cannot become markup or script', { skip }, async () => {
  const { page, close } = await openPage(await browser(), srv.url);
  await roster(page).waitFor();
  const r = await page.evaluate(() => {
    const out = {};
    const attempt = (name, fn) => { try { fn(); out[name] = 'ALLOWED'; } catch (e) { out[name] = e.name; } };
    const el = document.createElement('div');
    attempt('innerHTML', () => { el.innerHTML = '<b>x</b>'; });
    attempt('insertAdjacentHTML', () => el.insertAdjacentHTML('beforeend', '<i>y</i>'));
    attempt('document.write', () => document.write('<p>z</p>'));
    attempt('script text', () => { document.createElement('script').textContent = 'window.ran = 1'; });
    attempt('script src', () => { document.createElement('script').src = 'data:text/javascript,window.ran=2'; });
    // from a task of its own: code sent by the test tool itself is not held to the eval rule
    return new Promise((done) => setTimeout(() => { attempt('eval', () => (0, eval)('1')); attempt('Function', () => new Function('return 1')()); done(out); }, 0));
  });
  assert.deepEqual(r, { innerHTML: 'TypeError', insertAdjacentHTML: 'TypeError', 'document.write': 'TypeError', 'script text': 'TypeError', 'script src': 'TypeError', eval: 'EvalError', Function: 'EvalError' });
  await close();
});

test('another origin can neither read the API, nor subscribe, nor frame the page', { skip }, async () => {
  const evil = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(`<!doctype html><title>other</title><iframe id="f" src="${srv.url}/"></iframe>`); });
  await new Promise((r) => evil.listen(0, '127.0.0.1', r));
  w.onClose(() => { evil.closeAllConnections(); evil.close(); });
  const page = await (await (await browser()).newContext()).newPage();
  await page.goto('http://127.0.0.1:' + evil.address().port + '/');
  const r = await page.evaluate(async (origin) => {
    const out = {};
    for (const mode of ['cors', 'no-cors']) { try { const x = await fetch(origin + '/api/tree', { mode }); out[mode] = x.type + ' ' + x.status; } catch { out[mode] = 'blocked'; } }
    out.stream = await new Promise((ok) => { const es = new EventSource(origin + '/api/stream'); es.onopen = () => { es.close(); ok('OPEN'); }; es.onerror = () => { es.close(); ok('blocked'); }; });
    out.script = await new Promise((ok) => { const s = document.createElement('script'); s.src = origin + '/api/tree'; s.onload = () => ok('LOADED'); s.onerror = () => ok('blocked'); document.head.append(s); });
    await new Promise((ok) => setTimeout(ok, 300));
    try { out.frame = document.getElementById('f').contentDocument ? 'READABLE' : 'blocked'; } catch { out.frame = 'blocked'; }
    return out;
  }, srv.url);
  assert.deepEqual(r, { cors: 'blocked', 'no-cors': 'blocked', stream: 'blocked', script: 'blocked', frame: 'blocked' });
  await page.context().close();
});
