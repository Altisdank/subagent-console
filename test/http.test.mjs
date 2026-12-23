// Integration test of the HTTP layer over real sockets: security guard, API paging, SSE, search.
// All transcript content here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { Index } from '../app/server/index.mjs';
import { createApp, listenWithFallback, CSP } from '../app/server/http.mjs';

const SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const ts = () => new Date(1750000000000 + n * 1000).toISOString();
const J = JSON.stringify;
const prompt = (t) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: t }, uuid: uuid(), timestamp: ts() });
const think = () => J({ parentUuid: null, isSidechain: true, agentId: 'a1', message: { model: 'claude-test', id: 'msg_' + n, type: 'message', role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'c2ln' }], stop_reason: 'tool_use', usage: { input_tokens: 3, output_tokens: 20, cache_read_input_tokens: 100, output_tokens_details: { thinking_tokens: 7 } } }, thinkingDurationMs: 1234, thinkingDisplay: 'omitted', type: 'assistant', uuid: uuid(), timestamp: ts() });
const call = (id, name, input) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', message: { model: 'claude-test', id: 'msg_' + n, type: 'message', role: 'assistant', content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 3, output_tokens: 20, cache_read_input_tokens: 100 } }, type: 'assistant', uuid: uuid(), timestamp: ts() });
const result = (id, text, err) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(err ? { is_error: true } : {}) }] }, uuid: uuid(), timestamp: ts() });
const attach = (type, body) => J({ parentUuid: null, isSidechain: true, agentId: 'a1', attachment: { type, content: body }, type: 'attachment', uuid: uuid(), timestamp: ts(), rendered: [{ content: body }], renderedRole: 'system' });

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-http-'));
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
  fs.writeFileSync(path.join(base, 'secret.txt'), 'OUTSIDE-THE-ROOT');
  return { base, root, file, rows };
}

async function boot(opts = {}) {
  const fx = fixture();
  const index = new Index({ roots: [{ id: 'r0', dir: fx.root, label: 'fixture' }], watch: false, tuning: { tickMs: 40 } });
  const app = createApp({ index, version: 'test', staticFiles: { '/': { file: new URL('../app/web/index.html', import.meta.url).pathname, type: 'text/html; charset=utf-8' } }, ...opts });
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
      '/api/sessions/' + SID + '/tool-results/link.txt', '/api/sessions/' + SID + '/tool-results/..', '/api/sessions/' + SID + '/tool-results/toolu_spill.txt%00.jsonl',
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
    assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/);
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
