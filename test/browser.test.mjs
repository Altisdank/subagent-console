// Real-browser proof (Chromium via Playwright): strict CSP page works, hostile transcript text stays
// text, Trusted Types blocks innerHTML, the shared core gives identical output in Node and in the
// browser, a snapshot works from file:// with no network, and other origins can neither read nor frame us.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Index } from '../app/server/index.mjs';
import { createApp, listenWithFallback } from '../app/server/http.mjs';
import { exportSnapshot } from '../app/server/snapshot.mjs';
import { normalizeJsonl } from '../app/core/normalize.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const AID = SID + '.a1';
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const ts = () => new Date(1750000000000 + n * 1000).toISOString();
const J = JSON.stringify;
const HOSTILE = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script><a href="javascript:window.__pwned=3">x</a></div><svg onload=window.__pwned=4>';
const prompt = (t) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: t }, uuid: uuid(), timestamp: ts() });
const call = (id, name, input) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', message: { model: 'claude-test', id: 'msg_' + n, type: 'message', role: 'assistant', content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 3, output_tokens: 20 } }, type: 'assistant', uuid: uuid(), timestamp: ts() });
const result = (id, text) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] }, uuid: uuid(), timestamp: ts() });

async function boot() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-browser-'));
  const root = path.join(base, 'projects');
  const sdir = path.join(root, '-work-invented', SID);
  fs.mkdirSync(path.join(sdir, 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(root, '-work-invented', SID + '.jsonl'), J({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: 'Invented main prompt ' + HOSTILE }, uuid: uuid(), timestamp: ts() }) + '\n');
  const file = path.join(sdir, 'subagents', 'agent-a1.jsonl');
  const jsonl = [prompt('Hostile prompt: ' + HOSTILE), call('toolu_1', 'Bash', { command: 'echo ' + HOSTILE, description: HOSTILE }), result('toolu_1', HOSTILE + ' räksmörgås 🦐')].join('\n') + '\n';
  fs.writeFileSync(file, jsonl);
  fs.writeFileSync(path.join(sdir, 'subagents', 'agent-a1.meta.json'), J({ agentType: 'general-purpose', description: 'Hostile ' + HOSTILE }));
  const index = new Index({ roots: [{ id: 'r0', dir: root, label: 'fixture' }], watch: true, tuning: { tickMs: 100 } });
  const web = path.join(HERE, '..', 'app', 'web');
  const app = createApp({ index, version: 'test', staticFiles: {
    '/': { file: path.join(web, 'index.html'), type: 'text/html; charset=utf-8' },
    '/app.mjs': { file: path.join(web, 'app.mjs'), type: 'text/javascript; charset=utf-8' },
    '/style.css': { file: path.join(web, 'style.css'), type: 'text/css; charset=utf-8' },
    '/core/normalize.mjs': { file: path.join(HERE, '..', 'app', 'core', 'normalize.mjs'), type: 'text/javascript; charset=utf-8' },
  } });
  const port = await listenWithFallback(app.server, { port: 47460 });
  app.setPort(port);
  index.start();
  return { base, root, file, jsonl, index, app, port, origin: 'http://127.0.0.1:' + port, close: () => new Promise((r) => { index.stop(); app.closeStreams(); app.server.close(r); app.server.closeAllConnections(); }) };
}

test('browser suite', async (t) => {
  const s = await boot();
  const browser = await chromium.launch();
  try {
    await t.test('page works under the strict CSP; hostile text is inert; live append reaches the DOM', async () => {
      const page = await browser.newPage();
      const problems = [];
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
      page.on('dialog', (d) => { problems.push('dialog: ' + d.message()); d.dismiss(); });
      await page.goto(s.origin + '/');
      await page.waitForSelector('#tree button');
      await page.click('#tree button[data-id="' + AID + '"]');
      await page.waitForFunction(() => document.querySelectorAll('#events .ev').length === 3);
      const dom = await page.evaluate(() => ({
        injected: document.querySelectorAll('#events img, #events script, #events a, #events svg, #tree img, #tree script, #tree svg').length,
        pwned: window.__pwned === undefined,
        text: document.querySelector('#events .ev.tool_result').textContent,
        firstButton: document.querySelector('#tree button[data-id$=".a1"]').textContent,
      }));
      assert.equal(dom.injected, 0, 'no element was created from transcript text');
      assert.equal(dom.pwned, true, 'no handler ran');
      assert.ok(dom.text.includes('<img src=x onerror=') && dom.text.includes('räksmörgås 🦐'), 'the markup is shown as literal text');
      assert.ok(dom.firstButton.includes('<script>'));
      // live: append a row on disk, expect it in the DOM without reload
      fs.appendFileSync(s.file, call('toolu_2', 'Read', { file_path: '/work/invented/live.txt' }) + '\n');
      await page.waitForFunction(() => [...document.querySelectorAll('#events .ev.tool_call')].some((e) => e.textContent.includes('live.txt')), null, { timeout: 5000 });
      assert.deepEqual(problems, [], 'no console errors, CSP violations or dialogs');
      await page.close();
    });

    await t.test('Trusted Types: innerHTML with a string throws; eval is blocked; inline script is blocked', async () => {
      const page = await browser.newPage();
      const violations = [];
      await page.goto(s.origin + '/');
      await page.waitForSelector('#tree button');
      const r = await page.evaluate(() => {
        const out = {};
        document.addEventListener('securitypolicyviolation', (e) => (window.__v = (window.__v || []).concat(e.violatedDirective)));
        try { document.getElementById('events').innerHTML = '<b>x</b>'; out.innerHTML = 'ALLOWED'; } catch (e) { out.innerHTML = e.name; }
        try { document.getElementById('events').insertAdjacentHTML('beforeend', '<i>y</i>'); out.insertAdjacentHTML = 'ALLOWED'; } catch (e) { out.insertAdjacentHTML = e.name; }
        try { document.write('<p>z</p>'); out.documentWrite = 'ALLOWED'; } catch (e) { out.documentWrite = e.name; }
        // eval must be tried from a normal task: code run through the DevTools protocol (which is how
        // this test drives the page) is exempt from the CSP eval restriction.
        out.later = new Promise((resolve) => setTimeout(() => {
          const r = {};
          try { (0, eval)('1+1'); r.eval = 'ALLOWED'; } catch (e) { r.eval = e.name; }
          try { new Function('return 1')(); r.Function = 'ALLOWED'; } catch (e) { r.Function = e.name; }
          resolve(r);
        }, 0));
        const sc = document.createElement('script');
        try { sc.textContent = 'window.__inline = 1'; out.scriptText = 'ALLOWED'; } catch (e) { out.scriptText = e.name; }
        try { sc.src = 'data:text/javascript,window.__inline=2'; out.scriptSrc = 'ALLOWED'; } catch (e) { out.scriptSrc = e.name; }
        document.body.append(sc);
        out.inlineScriptRan = window.__inline !== undefined;
        const el = document.createElement('div'); el.setAttribute('style', 'color:red'); document.body.append(el);
        out.safeApisWork = (() => { const d = document.createElement('div'); d.textContent = '<b>ok</b>'; return d.children.length === 0 && d.textContent === '<b>ok</b>'; })();
        out.markupCreated = document.querySelectorAll('#events b, #events i').length;
        return out.later.then((l) => { delete out.later; return Object.assign(out, l); });
      });
      assert.equal(r.innerHTML, 'TypeError');
      assert.equal(r.insertAdjacentHTML, 'TypeError');
      assert.equal(r.documentWrite, 'TypeError');
      assert.equal(r.eval, 'EvalError');
      assert.equal(r.Function, 'EvalError');
      assert.equal(r.scriptText, 'TypeError', 'script text needs a TrustedScript');
      assert.equal(r.scriptSrc, 'TypeError', 'script src needs a TrustedScriptURL');
      assert.equal(r.inlineScriptRan, false);
      assert.equal(r.markupCreated, 0);
      assert.equal(r.safeApisWork, true);
      void violations;
      await page.close();
    });

    await t.test('same core module, same output: Node vs browser', async () => {
      const page = await browser.newPage();
      await page.goto(s.origin + '/');
      await page.waitForFunction(() => typeof window.__scNormalizeJsonl === 'function');
      for (const opts of [{}, { skipAttachments: true }, { redact: true }, { full: true }]) {
        const inBrowser = await page.evaluate(([text, o]) => window.__scNormalizeJsonl(text, o), [s.jsonl, opts]);
        const inNode = JSON.parse(JSON.stringify(normalizeJsonl(s.jsonl, opts)));
        assert.deepEqual(inBrowser, inNode, 'options ' + JSON.stringify(opts));
      }
      // and on a real-sized synthetic transcript, if it exists
      const synth = path.join(HERE, '..', 'synth', 's1000', 'projects');
      if (fs.existsSync(synth)) {
        const proj = fs.readdirSync(synth)[0];
        const sess = fs.readdirSync(path.join(synth, proj)).find((x) => !x.endsWith('.jsonl'));
        const f = fs.readdirSync(path.join(synth, proj, sess, 'subagents')).find((x) => x.endsWith('.jsonl'));
        const text = fs.readFileSync(path.join(synth, proj, sess, 'subagents', f), 'utf8');
        const a = await page.evaluate((x) => { const r = window.__scNormalizeJsonl(x, { skipAttachments: true }); return { n: r.events.length, stats: r.stats, ids: r.events.map((e) => e.id).join(',') }; }, text);
        const b = normalizeJsonl(text, { skipAttachments: true });
        assert.equal(a.n, b.events.length);
        assert.equal(a.ids, b.events.map((e) => e.id).join(','));
        assert.deepEqual(a.stats, JSON.parse(JSON.stringify(b.stats)));
      }
      await page.close();
    });

    await t.test('another origin can neither read the API, nor subscribe, nor frame the page', async () => {
      // a second local server on another port = "some other web page"
      const evil = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>other origin</title><iframe id="f" src="' + s.origin + '/"></iframe>'); });
      await new Promise((r) => evil.listen(0, '127.0.0.1', r));
      t.after(() => evil.close()); // a failed assertion must not leave a listening server behind
      const page = await browser.newPage();
      await page.goto('http://127.0.0.1:' + evil.address().port + '/');
      const r = await page.evaluate(async (origin) => {
        const out = {};
        try { const x = await fetch(origin + '/api/tree'); out.fetch = 'status ' + x.status + ' readable'; } catch (e) { out.fetch = 'blocked'; }
        try { const x = await fetch(origin + '/api/tree', { mode: 'no-cors' }); out.noCors = x.type + ' status ' + x.status; } catch (e) { out.noCors = 'blocked'; }
        out.sse = await new Promise((resolve) => { const es = new EventSource(origin + '/api/stream'); es.onopen = () => { es.close(); resolve('OPEN'); }; es.onerror = () => { es.close(); resolve('blocked'); }; });
        out.script = await new Promise((resolve) => { const sc = document.createElement('script'); sc.src = origin + '/api/tree'; sc.onload = () => resolve('LOADED'); sc.onerror = () => resolve('blocked'); document.head.append(sc); });
        const f = document.getElementById('f');
        await new Promise((res) => setTimeout(res, 300));
        try { out.frame = f.contentDocument && f.contentDocument.getElementById('tree') ? 'FRAMED' : 'blocked'; } catch (e) { out.frame = 'blocked'; }
        return out;
      }, s.origin);
      assert.equal(r.fetch, 'blocked');
      assert.equal(r.noCors, 'blocked', 'even an opaque no-cors load is refused (403 + Cross-Origin-Resource-Policy)');
      assert.equal(r.sse, 'blocked');
      assert.equal(r.script, 'blocked');
      assert.equal(r.frame, 'blocked');
      await page.close();
      evil.closeAllConnections();
    });

    await t.test('snapshot: one HTML file from file://, no network at all, pinned script only', async () => {
      const out = path.join(s.base, 'snapshot.html');
      const idx = new Index({ roots: [{ id: 'r0', dir: s.root, label: 'fixture' }], watch: false, redact: true });
      idx.rescan();
      const info = await exportSnapshot(idx, { file: out, session: SID, coreFile: path.join(HERE, '..', 'app', 'core', 'normalize.mjs'), version: 'test' });
      assert.ok(info.bytes > 20000 && info.agents === 2);
      const html = fs.readFileSync(out, 'utf8');
      assert.equal((html.match(/<\/script/gi) || []).length, 2, 'exactly two script elements end: the data block and the pinned module');
      assert.equal((html.match(/<!--/g) || []).length, 0);
      assert.ok(!/<script[^>]*>[^<]*<img src=x/.test(html.replace(/\\u003c/g, '')), 'no raw "<" from transcript text inside the data block');
      const page = await browser.newPage();
      const requests = [];
      const problems = [];
      const blockedByCsp = [];
      page.on('requestfinished', (rq) => { if (!rq.url().startsWith('file://')) requests.push(rq.url()); });
      page.on('requestfailed', (rq) => { const f = rq.failure(); if (f && /csp/i.test(f.errorText)) blockedByCsp.push(rq.url()); else if (!rq.url().startsWith('file://')) requests.push(rq.url() + ' ' + (f && f.errorText)); });
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('dialog', (d) => { problems.push('dialog'); d.dismiss(); });
      await page.goto(pathToFileURL(out).href);
      await page.waitForSelector('#tree button');
      await page.click('#tree button[data-id="' + AID + '"]');
      await page.waitForFunction(() => document.querySelectorAll('#events .ev').length >= 3);
      const r = await page.evaluate(async () => {
        const out = { injected: document.querySelectorAll('#events img, #events script, #events svg').length, pwned: window.__pwned === undefined };
        try { await fetch('https://example.invalid/x'); out.fetch = 'ALLOWED'; } catch (e) { out.fetch = 'blocked'; }
        const sc = document.createElement('script'); sc.textContent = 'window.__inline = 1'; document.body.append(sc); out.inlineScriptRan = window.__inline === 1;
        const img = new Image(); out.img = await new Promise((res) => { img.onload = () => res('LOADED'); img.onerror = () => res('blocked'); img.src = 'https://example.invalid/pixel.png'; });
        out.status = document.getElementById('status').textContent;
        return out;
      });
      assert.deepEqual({ injected: r.injected, pwned: r.pwned, fetch: r.fetch, inlineScriptRan: r.inlineScriptRan, img: r.img }, { injected: 0, pwned: true, fetch: 'blocked', inlineScriptRan: false, img: 'blocked' });
      assert.match(r.status, /events/);
      assert.deepEqual(requests, [], 'the snapshot made no network request');
      assert.ok(blockedByCsp.length >= 1, 'the attempted loads were stopped by the snapshot CSP: ' + blockedByCsp.join(', '));
      assert.deepEqual(problems, []);
      await page.close();
    });
  } finally {
    await browser.close();
    await s.close();
  }
});
