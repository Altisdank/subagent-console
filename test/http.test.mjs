// Integration test of the HTTP layer over real sockets: security guard, API paging, SSE, search.
// All transcript content here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { Index } from '../app/server/index.mjs';
import crypto from 'node:crypto';
import { createApp, listenWithFallback, staticTable, CSP } from '../app/server/http.mjs';

const SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const LINKED = 'aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff'; // its folder is a link to somewhere else
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const ts = () => new Date(1750000000000 + n * 1000).toISOString();
const J = JSON.stringify;
const temp = []; // removed when this file is done
test.after(() => { for (const d of temp) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
function tempDir() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-console-test-http-')); temp.push(d); return d; }
const prompt = (t) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: t }, uuid: uuid(), timestamp: ts() });
const think = () => J({ parentUuid: null, isSidechain: true, agentId: 'a1', message: { model: 'claude-test', id: 'msg_' + n, type: 'message', role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'c2ln' }], stop_reason: 'tool_use', usage: { input_tokens: 3, output_tokens: 20, cache_read_input_tokens: 100, output_tokens_details: { thinking_tokens: 7 } } }, thinkingDurationMs: 1234, thinkingDisplay: 'omitted', type: 'assistant', uuid: uuid(), timestamp: ts() });
const call = (id, name, input) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', message: { model: 'claude-test', id: 'msg_' + n, type: 'message', role: 'assistant', content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 3, output_tokens: 20, cache_read_input_tokens: 100 } }, type: 'assistant', uuid: uuid(), timestamp: ts() });
const result = (id, text, err) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(err ? { is_error: true } : {}) }] }, uuid: uuid(), timestamp: ts() });
const attach = (type, body) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', attachment: { type, content: body }, type: 'attachment', uuid: uuid(), timestamp: ts(), rendered: [{ content: body }], renderedRole: 'system' });

function fixture() {
  const base = tempDir();
  const root = path.join(base, 'projects');
  const sdir = path.join(root, '-work-invented', SID);
  fs.mkdirSync(path.join(sdir, 'subagents'), { recursive: true });
  fs.mkdirSync(path.join(sdir, 'tool-results'), { recursive: true });
  fs.writeFileSync(path.join(root, '-work-invented', SID + '.jsonl'), J({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: 'Invented main prompt about lanterns' }, uuid: uuid(), timestamp: ts() }) + '\n');
  const rows = [attach('skill_listing', 'ONLY-IN-ATTACHMENT ' + 'x'.repeat(5000)), prompt('Count the crates on the quay. Sök efter Räksmörgås.')];
  for (let i = 0; i < 30; i++) {
    rows.push(think());
    rows.push(call('toolu_' + i, 'Bash', { command: 'ls crate-' + i, description: 'List crate ' + i }));
    rows.push(result('toolu_' + i, i === 7 ? 'export API_TOKEN=abcd1234efgh5678ijkl and sk-ant-api03-' + 'Z'.repeat(40) : i === 9 ? 'he said "tide table" twice' : 'crate ' + i + ' holds rope', i === 5));
  }
  rows.push(call('toolu_big', 'Write', { file_path: '/work/invented/big.txt', content: 'B'.repeat(20000) }));
  rows.push(result('toolu_big', 'ok'));
  rows.push(call('toolu_done', 'SubagentHandback', { message: 'Final invented report: 30 crates.' }));
  rows.push(result('toolu_done', 'received'));
  const file = path.join(sdir, 'subagents', 'agent-a1.jsonl');
  fs.writeFileSync(file, rows.join('\n') + '\n');
  fs.writeFileSync(path.join(sdir, 'subagents', 'agent-a1.meta.json'), J({ agentType: 'general-purpose', description: 'Count crates', toolUseId: 'toolu_parent', spawnDepth: 1, requestShape: 'foreground', model: 'claude-test' }));
  fs.writeFileSync(path.join(sdir, 'tool-results', 'toolu_spill.txt'), 'spilled invented output');
  fs.symlinkSync(path.join(root, '-work-invented', SID + '.jsonl'), path.join(sdir, 'tool-results', 'link.txt'));
  fs.writeFileSync(path.join(root, '-work-invented', LINKED + '.jsonl'), J({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: 'Another invented session' }, uuid: uuid(), timestamp: '2020-01-01T00:00:00.000Z' }) + '\n');
  fs.mkdirSync(path.join(base, 'elsewhere', 'tool-results'), { recursive: true });
  fs.writeFileSync(path.join(base, 'elsewhere', 'tool-results', 'x.txt'), 'OUTSIDE-THE-ROOT');
  fs.symlinkSync(path.join(base, 'elsewhere'), path.join(root, '-work-invented', LINKED));
  fs.writeFileSync(path.join(base, 'secret.txt'), 'OUTSIDE-THE-ROOT');
  return { base, root, file, rows };
}

async function boot(opts = {}) {
  const fx = fixture();
  const index = new Index({ roots: [{ id: 'r0', dir: fx.root, label: 'fixture' }], watch: false, tuning: { tickMs: 40 } });
  if (opts.before) opts.before(fx);
  const app = createApp({ index, version: 'test', staticFiles: { '/': { file: fileURLToPath(new URL('../app/web/index.html', import.meta.url)), type: 'text/html; charset=utf-8' } }, ...opts });
  const port = await listenWithFallback(app.server, { port: 47440, host: opts.lan ? '0.0.0.0' : '127.0.0.1' });
  app.setPort(port);
  index.start();
  const close = () => new Promise((r) => { index.stop(); app.closeStreams(); app.server.close(r); app.server.closeAllConnections(); });
  return { ...fx, index, app, port, close };
}

function get(port, p, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: { Host: '127.0.0.1:' + port, ...headers } }, (res) => { // agent:false = no keep-alive reuse across server restarts
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => { const body = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(body); } catch { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, body, json }); });
    });
    req.on('error', reject);
    req.end();
  });
}

function sse(port, p, headers = {}) {
  const events = [];
  let buf = '';
  const req = http.get({ host: '127.0.0.1', port, path: p, agent: false, headers: { Host: '127.0.0.1:' + port, Accept: 'text/event-stream', ...headers } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(block);
        const data = /^data: (.*)$/m.exec(block);
        if (ev) events.push({ event: ev[1], data: data ? JSON.parse(data[1]) : null });
      }
    });
  });
  const waitFor = async (pred, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const hit = events.find(pred); if (hit) return hit; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timeout waiting for SSE event; got ' + events.map((e) => e.event).join(',')); };
  return { events, waitFor, close: () => req.destroy() };
}

const AID = SID + '.a1';

test('guard: Host allow-list (DNS rebinding), cross-origin, methods, no CORS', async () => {
  const s = await boot();
  try {
    assert.equal((await get(s.port, '/api/health')).status, 200);
    assert.equal((await get(s.port, '/api/health', { Host: 'localhost:' + s.port })).status, 200);
    assert.equal((await get(s.port, '/api/health', { Host: '[::1]:' + s.port })).status, 200);
    // no Host at all (HTTP/1.0) and an empty Host: raw sockets, because Node's client always adds one
    for (const raw of ['GET /api/tree HTTP/1.0\r\n\r\n', 'GET /api/tree HTTP/1.1\r\nHost:\r\nConnection: close\r\n\r\n']) {
      const reply = await new Promise((resolve) => { const c = net.connect(s.port, '127.0.0.1', () => c.write(raw)); let b = ''; c.on('data', (d) => { b += d; }); c.on('close', () => resolve(b)); });
      assert.match(reply, /^HTTP\/1\.1 40[03]/, JSON.stringify(raw));
      assert.ok(!reply.includes('projects'));
    }
    for (const host of ['evil.example', 'evil.example:' + s.port, '127.0.0.1', '127.0.0.1:1', '127.0.0.1.evil.example:' + s.port, 'localhost.evil.example:' + s.port]) {
      const r = await get(s.port, '/api/tree', { Host: host });
      assert.equal(r.status, 403, 'Host ' + JSON.stringify(host));
      assert.ok(!r.body.includes('projects'));
    }
    assert.equal((await get(s.port, '/api/tree', { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await get(s.port, '/api/tree', { Origin: 'null' })).status, 403);
    assert.equal((await get(s.port, '/api/tree', { Origin: 'http://127.0.0.1:' + s.port })).status, 200);
    assert.equal((await get(s.port, '/api/tree', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await get(s.port, '/api/tree', { 'Sec-Fetch-Site': 'same-site' })).status, 403, 'another port on localhost is same-site but not same-origin');
    assert.equal((await get(s.port, '/api/tree', { 'Sec-Fetch-Site': 'same-origin' })).status, 200);
    assert.equal((await get(s.port, '/', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' })).status, 200, 'a plain link to the page is fine');
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) assert.equal((await get(s.port, '/api/tree', {}, m)).status, 405, m);
    for (const p of ['/', '/api/health', '/api/tree', '/nope']) {
      const r = await get(s.port, p);
      assert.equal(r.headers['content-security-policy'], CSP);
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(r.headers['x-frame-options'], 'DENY');
      assert.equal(r.headers['x-dns-prefetch-control'], 'off');
      assert.equal(r.headers['access-control-allow-origin'], undefined, 'never any CORS header');
    }
  } finally { await s.close(); }
});

test('ids, not paths: traversal attempts get nothing', async () => {
  const s = await boot();
  try {
    const tries = [
      '/../../../../etc/passwd', '/..%2f..%2f..%2fetc%2fpasswd', '/%2e%2e/%2e%2e/etc/passwd', '//etc/passwd', '/core/../../package.json', '/web/app.js', '/server/http.js',
      '/api/agents/..%2f..%2fsecret.txt/events', '/api/agents/' + SID + '.a1%2f..%2f..%2f..%2fsecret/events', '/api/agents/' + SID + '.' + '.'.repeat(3) + '/events',
      '/api/sessions/..%2f..%2f/events', '/api/sessions/' + SID + '/tool-results/..%2f..%2f..%2f..%2fsecret.txt', '/api/sessions/' + SID + '/tool-results/%2e%2e%2fsubagents%2fagent-a1.jsonl',
      '/api/sessions/' + SID + '/tool-results/link.txt', '/api/sessions/' + LINKED + '/tool-results/x.txt', '/api/sessions/' + SID + '/tool-results/..', '/api/sessions/' + SID + '/tool-results/toolu_spill.txt%00.jsonl',
      '/api/agents/' + AID + '/rows/1', '/api/agents/' + AID + '/rows/99999999999',
    ];
    for (const p of tries) {
      const r = await get(s.port, p);
      assert.ok(r.status === 404 || r.status === 400, p + ' -> ' + r.status);
      assert.ok(!r.body.includes('OUTSIDE-THE-ROOT') && !r.body.includes('root:') && !r.body.includes('Invented main prompt'), p);
    }
    const ok = await get(s.port, '/api/sessions/' + SID + '/tool-results/toolu_spill.txt');
    assert.equal(ok.json.text, 'spilled invented output');
  } finally { await s.close(); }
});

test('token mode: 401 without, cookie hand-off, bearer, minimal health', async () => {
  const s = await boot({ token: 'test-token-0123456789' });
  try {
    assert.equal((await get(s.port, '/api/tree')).status, 401);
    assert.equal((await get(s.port, '/')).status, 401);
    const h = await get(s.port, '/api/health');
    assert.deepEqual(Object.keys(h.json).sort(), ['apiVersion', 'app', 'auth', 'version'], 'health without the code reveals nothing else');
    assert.equal((await get(s.port, '/?t=wrong')).status, 401);
    const r = await get(s.port, '/?t=test-token-0123456789');
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, '/');
    const cookie = String(r.headers['set-cookie']);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/, 'Strict would be left out of the redirect when the link is pressed in a mail or chat page');
    const c = cookie.split(';')[0];
    assert.equal((await get(s.port, '/api/tree', { Cookie: c })).status, 200);
    assert.equal((await get(s.port, '/api/tree', { Authorization: 'Bearer test-token-0123456789' })).status, 200);
    assert.equal((await get(s.port, '/api/tree', { Authorization: 'Bearer test-token-012345678X' })).status, 401);
    assert.equal((await get(s.port, '/api/tree?t=test-token-0123456789')).status, 401, 'the code is accepted in the URL only on the entry page');
  } finally { await s.close(); }
});

test('lan mode: generates a code and allows the LAN address as Host', async () => {
  const s = await boot({ lan: true });
  try {
    assert.ok(s.app.token && s.app.token.length >= 24);
    assert.equal((await get(s.port, '/api/tree')).status, 401);
    const lanIp = Object.values(os.networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4');
    if (lanIp) assert.equal((await get(s.port, '/api/tree', { Host: lanIp.address + ':' + s.port, Authorization: 'Bearer ' + s.app.token })).status, 200);
    assert.equal((await get(s.port, '/api/tree', { Host: 'evil.example:' + s.port, Authorization: 'Bearer ' + s.app.token })).status, 403);
  } finally { await s.close(); }
});

test('tree, session, events: forward pages == backward pages == everything; unclipped row; stale cursor', async () => {
  const s = await boot();
  try {
    const tree = (await get(s.port, '/api/tree?agents=all')).json;
    const sess = tree.projects[0].sessions[0];
    assert.equal(sess.id, SID);
    assert.equal(sess.agents.length, 1);
    assert.equal(tree.projects[0].label, '-work-invented');
    const all = (await get(s.port, '/api/agents/' + AID + '/events?limit=2000')).json;
    assert.equal(all.eof, true);
    const a = all.agent;
    assert.deepEqual([a.status, a.toolCalls, a.toolErrors, a.thinkingBlocks, a.exact, a.description], ['completed', 31, 1, 30, true, 'Count crates']);
    assert.equal(all.events.filter((e) => e.kind === 'report')[0].text, 'Final invented report: 30 crates.');
    assert.equal(all.events[0].kind, 'system'); assert.equal(all.events[0].lazy, true, 'attachment rows are listed but not parsed');
    assert.equal(all.events.find((e) => e.kind === 'tool_result').tool, 'Bash', 'results know their tool');
    // forward paging
    let cursor = '';
    const fwd = [];
    for (let guard = 0; guard < 50; guard++) {
      const r = (await get(s.port, '/api/agents/' + AID + '/events?limit=7&from=' + cursor)).json;
      fwd.push(...r.events);
      cursor = r.next;
      if (r.eof) break;
    }
    assert.deepEqual(fwd.map((e) => e.id), all.events.map((e) => e.id));
    // backward paging
    let back = [];
    let r = (await get(s.port, '/api/agents/' + AID + '/events?tail=9')).json;
    back = r.events;
    while (r.prev) { r = (await get(s.port, '/api/agents/' + AID + '/events?limit=9&before=' + r.prev)).json; back = r.events.concat(back); }
    assert.deepEqual(back.map((e) => e.id), all.events.map((e) => e.id));
    // clipped in the list, whole on demand
    const big = all.events.find((e) => e.kind === 'tool_call' && e.tool === 'Write');
    assert.ok(big.input.content.length < 9000);
    const full = (await get(s.port, '/api/agents/' + AID + '/rows/' + big.at)).json;
    assert.equal(full.events[0].input.content.length, 20000);
    // session events = main thread
    const main = (await get(s.port, '/api/sessions/' + SID + '/events')).json;
    assert.equal(main.events[0].kind, 'prompt');
    // cursor from an older generation of the file -> reset
    const stale = (await get(s.port, '/api/agents/' + AID + '/events?from=7-100')).json;
    assert.equal(stale.reset, true);
    assert.equal(stale.from, '0-0');
    assert.equal((await get(s.port, '/api/agents/' + AID + '/events?from=abc')).status, 400);
    assert.equal((await get(s.port, '/api/agents/nope.nope/events')).status, 404);
  } finally { await s.close(); }
});

test('SSE: live append, reconnect with cursor (no loss, no duplicates), index deltas, reset', async () => {
  const s = await boot();
  try {
    const first = (await get(s.port, '/api/agents/' + AID + '/events?tail=1')).json;
    const st = sse(s.port, '/api/stream?agent=' + AID + '&from=' + first.next);
    await st.waitFor((e) => e.event === 'hello');
    fs.appendFileSync(s.file, call('toolu_live1', 'Read', { file_path: '/work/invented/tide.txt' }) + '\n');
    const a1 = await st.waitFor((e) => e.event === 'append' && e.data.events.some((x) => x.callId === 'toolu_live1'));
    assert.equal(a1.data.id, AID);
    await st.waitFor((e) => e.event === 'agent' && e.data.agent.id === AID && e.data.agent.toolCalls === 32);
    const cursor = a1.data.next;
    st.close();
    // while disconnected, two more rows arrive
    fs.appendFileSync(s.file, result('toolu_live1', 'high tide 14:02') + '\n' + call('toolu_live2', 'Grep', { pattern: 'rope' }) + '\n');
    await new Promise((r) => setTimeout(r, 120));
    const st2 = sse(s.port, '/api/stream?agent=' + AID + '&from=' + cursor);
    const backlog = await st2.waitFor((e) => e.event === 'append' && e.data.backlog === true);
    assert.deepEqual(backlog.data.events.map((x) => x.kind), ['tool_result', 'tool_call']);
    await st2.waitFor((e) => e.event === 'agent' && e.data.agent.id === AID && e.data.agent.toolCalls === 33); // its status comes along
    fs.appendFileSync(s.file, result('toolu_live2', '3 matches') + '\n');
    const live = await st2.waitFor((e) => e.event === 'append' && !e.data.backlog);
    assert.deepEqual(live.data.events.map((x) => x.text), ['3 matches']);
    const seen = st2.events.filter((e) => e.event === 'append').flatMap((e) => e.data.events.map((x) => x.id));
    assert.equal(new Set(seen).size, seen.length, 'no duplicates across backlog + live');
    // truncate -> reset event
    fs.writeFileSync(s.file, prompt('brand new start') + '\n');
    await st2.waitFor((e) => e.event === 'reset' && e.data.id === AID && e.data.gen === 1);
    st2.close();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.app.streamCount, 0, 'closed streams are released');
    assert.equal(s.index.agents.get(AID).subs, 0, 'subscription count returns to zero');
  } finally { await s.close(); }
});

test('search: case-insensitive, non-ASCII, quotes; injected context is not searched; redaction', async () => {
  const s = await boot();
  try {
    const q = async (text, extra = '') => (await get(s.port, '/api/search?q=' + encodeURIComponent(text) + extra)).json;
    assert.equal((await q('HOLDS ROPE')).hits.length, 28);
    assert.equal((await q('räksmörgås')).hits[0].kind, 'prompt', 'lower-case query finds "Räksmörgås"');
    assert.equal((await q('"tide table"')).hits.length, 1, 'a query with quotes matches JSON-escaped text');
    assert.equal((await q('ONLY-IN-ATTACHMENT')).hits.length, 0);
    assert.equal((await q('crate-3', '&session=' + SID)).hits.every((h) => h.kind === 'tool_call'), true);
    assert.equal((await q('holds rope', '&limit=5')).truncated, true);
    assert.equal((await get(s.port, '/api/search?q=x')).status, 400);
    const plain = (await get(s.port, '/api/agents/' + AID + '/events?limit=2000')).json.events.find((e) => /API_TOKEN/.test(e.text || ''));
    assert.match(plain.text, /abcd1234efgh5678ijkl/);
    const red = (await get(s.port, '/api/agents/' + AID + '/events?limit=2000&redact=1')).json.events.find((e) => /API_TOKEN/.test(e.text || ''));
    assert.equal(red.text, 'export API_TOKEN=[redacted] and [redacted:anthropic-key]');
  } finally { await s.close(); }
});

test('search: one row that cannot be read does not spoil it, and it stops in time inside one large file', async () => {
  const deep = '['.repeat(30_000) + 'needle'.replace(/.*/, '"needle"') + ']'.repeat(30_000); // parses, but is too deep to write out again
  const s = await boot({ before: (fx) => fs.appendFileSync(fx.file, call('toolu_deep', 'Odd', { a: '@' }).replace('"@"', deep) + '\n' + result('toolu_deep', 'a needle after it') + '\n') });
  try {
    const r = await get(s.port, '/api/search?q=needle');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.hits.map((h) => h.kind), ['tool_result']);
    // 20 MB without a hit, on a disk so slow that every look at the clock costs two seconds
    fs.appendFileSync(s.file, (result('toolu_fill', 'x'.repeat(100_000)) + '\n').repeat(200));
    let now = performance.now();
    Object.defineProperty(performance, 'now', { configurable: true, value: () => (now += 2000) }); // read-only in Node.js 18
    const slow = (await get(s.port, '/api/search?q=nowhere-to-be-found')).json;
    assert.equal(slow.truncated, true);
    assert.ok(slow.scannedBytes < 18e6, 'read ' + slow.scannedBytes);
  } finally { delete performance.now; await s.close(); }
});

test('health says who answers: app, mode, version, folders and counts', async () => {
  const s = await boot();
  try {
    const h = (await get(s.port, '/api/health')).json;
    assert.deepEqual([h.app, h.mode, h.version, h.apiVersion, h.readOnly, h.pid], ['subagent-console', 'full', 'test', 1, true, process.pid]);
    assert.match(h.user, /^[0-9a-f]{12}$/, 'tells two people on one computer apart, without a name or a path');
    assert.deepEqual(h.roots, [{ id: 'r0', label: 'fixture', why: null }]);
    assert.deepEqual([h.counts.projects, h.counts.sessions, h.counts.agents], [1, 2, 3]);
  } finally { await s.close(); }
});

test('static files: exactly the page, from a list made at start', async () => {
  const dir = tempDir();
  const web = path.join(dir, 'web');
  const core = path.join(dir, 'core');
  const put = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  const inline = 'console.log("inline")';
  put(path.join(web, 'index.html'), '<!doctype html><title>x</title>');
  put(path.join(web, 'standalone.html'), `<!doctype html><style>p{color:red}</style><script type="module">${inline}</script>`);
  for (const f of ['app.mjs', 'style.css', 'tokens.css', 'copy.json', 'notes.txt', 'ui/tree.mjs', 'ui/tree.test.txt', 'ui/.hidden.mjs', 'sources/pick.mjs', 'ui/deep/x.mjs']) put(path.join(web, f), '/* ' + f + ' */');
  put(path.join(core, 'normalize.mjs'), 'export {}');
  put(path.join(core, 'normalize.d.mts'), 'types');
  put(path.join(dir, 'secret.mjs'), 'OUTSIDE');
  fs.symlinkSync(path.join(dir, 'secret.mjs'), path.join(web, 'ui', 'link.mjs'));
  const table = staticTable({ web, core });
  assert.deepEqual(Object.keys(table).sort(), ['/', '/app.mjs', '/copy.json', '/core/normalize.mjs', '/index.html', '/sources/pick.mjs', '/standalone.html', '/style.css', '/tokens.css', '/ui/tree.mjs']);
  const s = await boot({ staticFiles: table });
  try {
    const types = { '/': /text\/html/, '/app.mjs': /text\/javascript/, '/style.css': /text\/css/, '/copy.json': /application\/json/, '/ui/tree.mjs': /text\/javascript/, '/core/normalize.mjs': /text\/javascript/ };
    for (const [p, type] of Object.entries(types)) { const r = await get(s.port, p); assert.equal(r.status, 200, p); assert.match(r.headers['content-type'], type); assert.equal(r.headers['content-security-policy'], CSP); }
    put(path.join(web, 'ui', 'late.mjs'), 'added after the start');
    for (const p of ['/notes.txt', '/ui/link.mjs', '/ui/.hidden.mjs', '/ui/deep/x.mjs', '/ui/late.mjs', '/core/normalize.d.mts', '/ui', '/ui/', '/__proto__', '/constructor']) assert.equal((await get(s.port, p)).status, 404, p);
    const alone = await get(s.port, '/standalone.html');
    const hash = crypto.createHash('sha256').update(inline).digest('base64');
    assert.ok(alone.headers['content-security-policy'].includes(`script-src 'self' 'sha256-${hash}';`), 'its own inline script is allowed, no other');
    const icon = await get(s.port, '/favicon.ico');
    assert.deepEqual([icon.status, icon.body], [204, '']);
    const head = await get(s.port, '/api/stream', {}, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(s.app.streamCount, 0, 'HEAD does not open a stream');
  } finally { await s.close(); }
});

test('the real page is served whole: everything it imports is in the list', async () => {
  const app = new URL('../app/', import.meta.url);
  const table = staticTable({ web: fileURLToPath(new URL('web', app)), core: fileURLToPath(new URL('core', app)) });
  const missing = [];
  const seen = new Set();
  (function walk(url) {
    if (seen.has(url)) return;
    seen.add(url);
    if (!table[url]) { missing.push(url); return; }
    if (!url.endsWith('.mjs')) return;
    for (const m of fs.readFileSync(table[url].file, 'utf8').matchAll(/^\s*(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)) walk(new URL(m[1] || m[2], 'http://x' + url).pathname);
  })('/app.mjs');
  assert.deepEqual(missing, []);
});

test('pictures: a page holds only their size, the row holds the picture', async () => {
  const data = Buffer.from('not really a picture '.repeat(4000)).toString('base64');
  const s = await boot({ before: (fx) => fs.appendFileSync(fx.file, call('toolu_pic', 'Read', { file_path: '/work/invented/shot.png' }) + '\n' + result('toolu_pic', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }]) + '\n') });
  try {
    const page = await get(s.port, '/api/agents/' + AID + '/events?tail=2');
    assert.ok(page.body.length < 5000);
    const e = page.json.events.at(-1);
    assert.deepEqual(e.images, [{ type: 'image/png', bytes: 84000, ok: true }]);
    const row = (await get(s.port, '/api/agents/' + AID + '/rows/' + e.at)).json.events[0];
    assert.equal(row.images[0].src, 'data:image/png;base64,' + data);
    assert.equal(row.tool, 'Read');
    assert.equal(row.id, e.id);
  } finally { await s.close(); }
});

test('open streams are capped; a freed place can be used again', async () => {
  const s = await boot({ maxStreams: 2 });
  try {
    const a = sse(s.port, '/api/stream');
    const b = sse(s.port, '/api/stream');
    await a.waitFor((e) => e.event === 'hello'); await b.waitFor((e) => e.event === 'hello');
    const r = await get(s.port, '/api/stream');
    assert.deepEqual([r.status, r.headers['retry-after']], [503, '10']);
    a.close();
    for (let i = 0; i < 100 && s.app.streamCount > 1; i++) await new Promise((res) => setTimeout(res, 10));
    const c = sse(s.port, '/api/stream');
    await c.waitFor((e) => e.event === 'hello');
    b.close(); c.close();
  } finally { await s.close(); }
});

test('subscribing to a large file nobody has read: everything arrives once, in order, in portions', async () => {
  const N = 2600;
  const s = await boot({ before: (fx) => fs.writeFileSync(fx.file, prompt('start') + '\n' + Array.from({ length: N }, (_, i) => result('toolu_n' + i, 'row ' + i)).join('\n') + '\n') });
  try {
    const st = sse(s.port, '/api/stream?agent=' + AID);
    await st.waitFor((e) => e.event === 'append' && e.data.events.some((x) => x.text === 'row ' + (N - 1)), 8000);
    fs.appendFileSync(s.file, result('toolu_last', 'live row') + '\n');
    await st.waitFor((e) => e.event === 'append' && !e.data.backlog);
    const appends = st.events.filter((e) => e.event === 'append');
    assert.ok(appends.length >= 4);
    assert.deepEqual(appends.flatMap((e) => e.data.events.map((x) => x.text)), ['start', ...Array.from({ length: N }, (_, i) => 'row ' + i), 'live row']);
    st.close();
  } finally { await s.close(); }
});

test('--allow-host: the extra name works, also behind https, and an access code is required', async () => {
  const s = await boot({ extraHosts: ['console.example', 'https://Tunnel.example:8443/'] });
  try {
    assert.ok(s.app.token, 'other devices may reach it: never without a code');
    const auth = { Authorization: 'Bearer ' + s.app.token };
    for (const h of [{ Host: 'console.example' }, { Host: 'console.example:' + s.port }, { Host: 'tunnel.example:8443' }, { Host: 'console.example', Origin: 'https://console.example' }]) assert.equal((await get(s.port, '/api/tree', { ...auth, ...h })).status, 200, J(h));
    for (const h of [{ Host: 'other.example' }, { Host: 'tunnel.example' }, { Host: 'console.example', Origin: 'https://other.example' }, { Origin: 'https://127.0.0.1:' + s.port }]) assert.equal((await get(s.port, '/api/tree', { ...auth, ...h })).status, 403, J(h));
    assert.equal((await get(s.port, '/api/tree', { Host: 'console.example' })).status, 401);
  } finally { await s.close(); }
});

test('opening a session: its main conversation is read first, the agents follow by themselves', async () => {
  const s = await boot();
  try {
    const first = (await get(s.port, '/api/sessions/' + SID)).json;
    assert.equal(first.project.label, '-work-invented');
    assert.equal(first.session.main.exact, true);
    let a;
    for (let i = 0; i < 100; i++) { a = (await get(s.port, '/api/sessions/' + SID)).json.session.agents[0]; if (a.exact) break; await new Promise((r) => setTimeout(r, 10)); }
    assert.deepEqual([a.exact, a.toolCalls, a.thinkingBlocks, a.thinkingMs, a.thinkingText, a.internal, a.error], [true, 31, 30, 30 * 1234, 'none', false, null]);
    assert.equal((await get(s.port, '/api/sessions/nope')).status, 404);
  } finally { await s.close(); }
});
