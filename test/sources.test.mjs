// The page reads from several places and must show the same thing: the Node server, a dropped folder, a
// picked folder, the PowerShell mini server's raw bytes and a saved copy. Everything here runs in Node
// with stand-ins for the browser's file objects; browser.test.mjs repeats the essentials in Chromium.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Index, TUNING as SERVER_TUNING } from '../app/server/index.mjs';
import { createApp } from '../app/server/http.mjs';
import { exportSnapshot } from '../app/server/snapshot.mjs';
import { createIndexer, TUNING } from '../app/core/indexer.mjs';
import { createServerSource, SourceError } from '../app/web/sources/server.mjs';
import { createFolderSource, createMiniBackend, folderSourceFromDrop, folderSourceFromInput, pathInProjects } from '../app/web/sources/folder.mjs';
import { createSnapshotSource } from '../app/web/sources/snapshot.mjs';
import { generate, say, tool } from './fixtures/gen-fixtures.mjs';

const undo = [];
test.after(async () => { for (const f of undo.reverse()) await f(); });
const tempDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-console-test-')); undo.push(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })); return d; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 8000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await wait(20); } }
const plain = (v) => JSON.parse(JSON.stringify(v));

/* ------------------------------------------------------------- stand-ins */

/** A dropped folder as the browser hands it over: old File objects stop working when the file changes. */
class Entry {
  constructor(p) { this.p = p; this.name = path.basename(p); const s = fs.statSync(p); this.isDirectory = s.isDirectory(); this.isFile = s.isFile(); }
  file(ok, fail) {
    try {
      const st = fs.statSync(this.p);
      const p = this.p;
      ok({ name: this.name, size: st.size, lastModified: Math.floor(st.mtimeMs), slice: (a, b) => ({ async arrayBuffer() {
        const s = fs.statSync(p);
        if (s.size !== st.size || s.mtimeMs !== st.mtimeMs) throw Object.assign(new Error('changed'), { name: 'NotReadableError' });
        const d = fs.readFileSync(p).subarray(a, b);
        return d.buffer.slice(d.byteOffset, d.byteOffset + d.length);
      } }) });
    } catch (e) { fail(Object.assign(new Error('gone'), { name: 'NotFoundError', cause: e })); }
  }
  createReader() { let left = fs.readdirSync(this.p).map((n) => path.join(this.p, n)); return { readEntries: (ok) => { const part = left.slice(0, 100); left = left.slice(100); setTimeout(() => ok(part.filter((x) => fs.existsSync(x)).map((x) => new Entry(x))), 0); } }; }
  child(name, dir, ok, fail) { const p = path.join(this.p, name); if (fs.existsSync(p) && fs.statSync(p).isDirectory() === dir) ok(new Entry(p)); else fail(new Error('none')); }
  getDirectory(name, _o, ok, fail) { this.child(name, true, ok, fail); }
  getFile(name, _o, ok, fail) { this.child(name, false, ok, fail); }
}
const dropOf = (...paths) => ({ items: paths.map((p) => ({ kind: 'file', webkitGetAsEntry: () => new Entry(p) })) });

function filesOf(dir, base = path.basename(dir)) { // what <input webkitdirectory> gives
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesOf(p, base + '/' + e.name));
    else out.push(Object.assign(new Blob([fs.readFileSync(p)]), { name: e.name, lastModified: Math.floor(fs.statSync(p).mtimeMs), webkitRelativePath: base + '/' + e.name }));
  }
  return out;
}

/** The raw API of subagent-console-mini.ps1. */
async function miniServer(projects) {
  const seen = [];
  const list = (rel, depth = 0) => { let out = []; for (const e of fs.readdirSync(path.join(projects, rel), { withFileTypes: true })) { const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory() && depth < 8) out = out.concat(list(r, depth + 1)); else if (/\.(jsonl|json|txt|js)$/.test(e.name)) { const s = fs.statSync(path.join(projects, r)); out.push({ path: r, size: s.size, mtimeMs: Math.floor(s.mtimeMs) }); } } return out; };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const q = Object.fromEntries(u.searchParams);
    seen.push(u.pathname);
    const json = (o, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/api/health') return json({ app: 'subagent-console', mode: 'mini', roots: [{ id: 0, label: 'Claude Code' }] });
    if (u.pathname === '/api/raw/roots') return json({ roots: [{ id: 0, kind: 'code', label: 'Claude Code', path: projects }] });
    if (u.pathname === '/api/raw/tree') {
      if (!q.session) return json({ truncated: false, files: list(q.project || '') });
      const main = path.join(projects, q.project, q.session + '.jsonl');
      const files = fs.existsSync(path.join(projects, q.project, q.session)) ? list(q.project + '/' + q.session) : [];
      if (fs.existsSync(main)) { const s = fs.statSync(main); files.push({ path: q.project + '/' + q.session + '.jsonl', size: s.size, mtimeMs: Math.floor(s.mtimeMs) }); }
      return json({ truncated: false, files });
    }
    if (u.pathname === '/api/raw/read') {
      const p = path.join(projects, q.path);
      if (!fs.existsSync(p)) return json({ error: 'not found' }, 404);
      const b = fs.readFileSync(p).subarray(Number(q.offset), Number(q.offset) + Math.min(Number(q.length), 8 << 20));
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(b);
    }
    return json({ error: 'unknown endpoint' }, 404);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  undo.push(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });
  return { base: 'http://127.0.0.1:' + server.address().port, seen, stop: () => { server.closeAllConnections(); server.close(); } };
}

async function nodeServer(projects, port = 0) {
  const index = new Index({ roots: [{ id: 'r0', dir: projects, label: 'x' }], watch: false, tuning: { tickMs: 50 } });
  const app = createApp({ index, version: 'test' });
  await new Promise((r) => app.server.listen(port, '127.0.0.1', r));
  app.setPort(app.server.address().port);
  index.start();
  let up = true;
  const stop = async () => { if (!up) return; up = false; index.stop(); app.closeStreams(); app.server.closeAllConnections(); await new Promise((r) => app.server.close(r)); };
  undo.push(stop);
  return { index, base: 'http://127.0.0.1:' + app.server.address().port, port: app.server.address().port, stop };
}

/* ------------------------------------------------------------ same answers */

const fx = generate({ out: tempDir(), sets: ['core'] });
const M = fx.manifest;
const srv = await nodeServer(fx.projects);
const server = createServerSource({ base: srv.base });
const mini = await miniServer(fx.projects);
const ways = {
  'dropped folder': await folderSourceFromDrop(dropOf(fx.claudeDir)),
  'picked folder': await folderSourceFromInput(filesOf(fx.claudeDir)),
  'mini server': createFolderSource({ backend: createMiniBackend({ base: mini.base }) }),
};
undo.push(() => { server.close(); for (const s of Object.values(ways)) s.close(); });

const sessionIds = Object.values(M.sessions).map((s) => s.id);
/** Everything an agent did, read forward in small pages. */
async function readAll(source, id, limit = 7) {
  const out = [];
  for (let from; ;) { const r = await source.events(id, { from, limit }); assert.equal(r.reset, false); out.push(...r.events); if (r.eof) return out; from = r.next; }
}
// File times come in whole or part milliseconds, and "how long ago" passes; everything else must be equal.
const still = ({ rev, quietMs, lastActivityAt, ...rest }) => rest;

test('the lists agree: sessions, agents, status, names, parents, counters', async () => {
  for (const id of sessionIds) for (const key of srv.index.sessions.get(id).agents) await srv.index.ensureScanned(srv.index.agents.get(key));
  for (const [name, source] of Object.entries(ways)) {
    const tree = await source.tree();
    assert.deepEqual(tree.projects.flatMap((p) => p.sessions.map((s) => s.id)).sort(), [...sessionIds].sort(), name);
    for (const sid of sessionIds) {
      const want = plain(await server.session(sid));
      await source.session(sid);
      for (const a of [want.session.main, ...want.session.agents]) if (a) await source.events(a.id, { limit: 1 }); // exact counters
      const got = plain(await source.session(sid));
      const byId = (s) => Object.fromEntries([s.main, ...s.agents].filter(Boolean).map((a) => [a.id, still(a)]));
      assert.deepEqual(byId(got.session), byId(want.session), `${name}, ${sid}`);
      for (const a of want.session.agents) assert.ok(Math.abs(got.session.agents.find((x) => x.id === a.id).lastActivityAt - a.lastActivityAt) <= 1, `${name}, ${a.id}: last activity`);
      assert.deepEqual(got.session.counts, want.session.counts, name);
      assert.equal(got.session.title, want.session.title, name);
      assert.deepEqual(got.session.workflows.map(({ startedAt, ...w }) => w), want.session.workflows.map(({ startedAt, ...w }) => w), name);
      assert.equal(got.project.label, want.project.label, name);
    }
  }
});

test('the same events for the same log, forwards and backwards', async () => {
  let compared = 0;
  for (const sid of sessionIds) {
    const { session } = await server.session(sid);
    for (const a of [session.main, ...session.agents].filter(Boolean)) {
      const want = await readAll(server, a.id, 2000);
      for (const [name, source] of Object.entries(ways)) {
        await source.session(sid);
        assert.deepEqual(plain(await readAll(source, a.id)), want, `${name}: ${a.id}`);
        compared += want.length;
      }
    }
  }
  assert.ok(compared > 1000, 'compared ' + compared);
  const id = M.agents.report.id;
  for (const o of [{ tail: 3 }, { tail: 5, limit: 2 }, { limit: 4 }]) {
    const { agent, ...want } = await server.events(id, o);
    for (const source of Object.values(ways)) { const { agent: _, ...got } = plain(await source.events(id, o)); assert.deepEqual(got, want); }
    if (want.prev) for (const source of Object.values(ways)) assert.deepEqual(plain((await source.events(id, { before: want.prev, limit: 3 })).events), (await server.events(id, { before: want.prev, limit: 3 })).events);
  }
});

test('one row in full, a spilled result, search', async () => {
  const id = M.agents.report.id;
  const rows = (await readAll(server, id, 2000)).filter((e) => e.kind !== 'system').map((e) => e.at);
  const spilled = Object.values(M.agents).find((a) => a.spills.length);
  const file = spilled.spills[0];
  const text = await server.toolResult(spilled.sessionId, file);
  assert.ok(text.text.length > 20 && text.truncated === false);
  const word = M.agents.report.report.split(/\s+/).find((x) => /^[a-zåäö]{6,}$/i.test(x));
  for (const [name, source] of Object.entries(ways)) {
    for (const at of rows.slice(0, 12)) assert.deepEqual(plain(await source.row(id, at)), await server.row(id, at), name);
    assert.equal((await source.toolResult(spilled.sessionId, file)).text, text.text, name);
    for (const q of [word, word.toUpperCase(), 'å', '"']) {
      const pick = (r) => r.hits.map((h) => h.agentId + ' ' + h.eventId + ' ' + h.before + '|' + h.match + '|' + h.after).sort();
      const o = { sessionId: M.agents.report.sessionId, limit: 200 };
      if (q.length > 1) assert.deepEqual(pick(await source.search(q, o)), pick(await server.search(q, o)), `${name}: ${q}`);
    }
  }
});

test('a saved copy gives the same conversation', async () => {
  const { html } = await exportSnapshot(srv.index, { session: M.sessions.current.id, redact: false });
  const snap = createSnapshotSource(JSON.parse(/id="sc-data">([\s\S]*?)<\/script>/.exec(html)[1]));
  assert.deepEqual([snap.kind, snap.live, snap.savedAt > 0, snap.caps], ['snapshot', false, true, { search: true, rawRow: false }]);
  const own = (e) => e.kind !== 'system';
  for (const key of M.sessions.current.agents) {
    const id = M.agents[key].id;
    assert.deepEqual((await readAll(snap, id)).filter(own), (await readAll(server, id, 2000)).filter(own), key);
  }
  const id = M.agents.report.id;
  const newest = await snap.events(id, { tail: 2 });
  assert.equal(newest.eof, true);
  assert.equal(newest.rows, 2);
  const older = await snap.events(id, { before: newest.prev, limit: 500 });
  assert.equal(older.prev, null);
  assert.equal(older.rows + 2, newest.totalRows);
  assert.ok((await snap.search(M.agents.report.report.slice(0, 12), {})).hits.some((h) => h.agentId === id));
  await assert.rejects(snap.events('nobody.x'), (e) => e instanceof SourceError && e.code === 'not-found');
});

test('errors carry a code the page can explain', async () => {
  const code = (c) => (e) => e instanceof SourceError && e.code === c;
  for (const source of [server, ...Object.values(ways)]) {
    await assert.rejects(source.events('no.agent'), code('not-found'));
    await assert.rejects(source.session('nothing'), code('not-found'));
    await assert.rejects(source.toolResult(M.sessions.current.id, 'no-such-file.txt'), code('not-found'));
    await assert.rejects(source.toolResult(M.sessions.current.id, '../x.txt'), code('not-found'));
    await assert.rejects(source.row(M.agents.report.id, 1), code('not-found'));
  }
  await assert.rejects(createServerSource({ base: 'http://127.0.0.1:9' }).tree(), code('offline'));
  await assert.rejects(createFolderSource({ backend: createMiniBackend({ base: 'http://127.0.0.1:9' }) }).tree(), code('offline'));
  const empty = tempDir();
  await assert.rejects(folderSourceFromDrop(dropOf(empty)), code('no-logs'));
  await assert.rejects(folderSourceFromInput([]), code('no-logs'));
  assert.throws(() => createSnapshotSource({}), code('unreadable'));
});

/* ------------------------------------------------------ what was dropped? */

test('drop: the home folder, .claude, projects, one project, one session or one file', async () => {
  const s = M.sessions.current;
  const project = path.join(fx.projects, s.slug);
  const all = sessionIds.length;
  for (const [p, sessions] of [[fx.out, all], [fx.claudeDir, all], [fx.projects, all], [project, null], [path.join(project, s.id), 1], [path.join(project, s.id + '.jsonl'), 1]]) {
    const source = await folderSourceFromDrop(dropOf(p));
    const list = (await source.tree()).projects.flatMap((x) => x.sessions);
    assert.ok(list.some((x) => x.id === s.id), p);
    if (sessions !== null) assert.equal(list.length, sessions, p);
    source.close();
  }
});
test('picked folder: paths are understood from any level', () => {
  for (const [given, want] of [
    ['.claude/projects/p/s.jsonl', 'p/s.jsonl'], ['anna/.claude/projects/p/s/subagents/agent-a.jsonl', 'p/s/subagents/agent-a.jsonl'], ['projects/p/s.jsonl', 'p/s.jsonl'],
    ['p/s.jsonl', 'p/s.jsonl'], ['p/s/subagents/workflows/wf_1/journal.jsonl', 'p/s/subagents/workflows/wf_1/journal.jsonl'], ['s/subagents/agent-a.jsonl', 'log/s/subagents/agent-a.jsonl'],
    ['s/tool-results/x.txt', 'log/s/tool-results/x.txt'], ['.claude/settings.json', null], ['.claude/history.jsonl', '.claude/history.jsonl'],
  ]) assert.equal(pathInProjects(given), want, given);
});

/* ------------------------------------------------------------------- live */

/** Follow one agent from where its log ends now; returns what arrives. */
async function follow(source, id) {
  const got = { appended: [], agents: [], states: [], resets: 0, trees: 0 };
  const start = await source.events(id, { tail: 5 });
  got.stop = source.subscribe({ agentId: id, from: start.next }, (m) => {
    if (m.type === 'append') { got.appended.push(...m.events); got.next = m.next; }
    if (m.type === 'agent') got.agents.push(m.agent);
    if (m.type === 'reset') { got.resets++; got.appended.length = 0; }
    if (m.type === 'tree') got.trees++;
    if (m.type === 'connection') got.states.push(m.state);
  });
  return got;
}
const texts = (list) => list.filter((e) => e.kind === 'text').map((e) => e.text);

test('live: rows, a half-written row, a new agent and a rewritten file arrive in every live source', async () => {
  const f2 = generate({ out: tempDir(), sets: ['core'] });
  const a = f2.manifest.agents.running;
  const s2 = await nodeServer(f2.projects);
  const m2 = await miniServer(f2.projects);
  const sources = {
    'server (polling, as without EventSource)': createServerSource({ base: s2.base, pollMs: 60, EventSource: null }),
    'dropped folder': await folderSourceFromDrop(dropOf(f2.claudeDir), { pollMs: 60, fullMs: 300 }),
    'mini server': createFolderSource({ backend: createMiniBackend({ base: m2.base }), pollMs: 60, fullMs: 300 }),
  };
  undo.push(() => { for (const s of Object.values(sources)) s.close(); });
  const runs = {};
  for (const [name, source] of Object.entries(sources)) runs[name] = await follow(source, a.id);
  const all = Object.entries(runs);

  f2.live.append('running', [say('one'), tool('Read', { file_path: '/work/x.txt' }, 'contents'), say('two')]);
  await until(() => all.every(([, r]) => texts(r.appended).length === 2), 'the new rows');
  const file = path.join(f2.out, a.file);
  const whole = JSON.stringify({ parentUuid: null, isSidechain: true, agentId: a.agentId, message: { model: 'm', id: 'msg_half', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'three åäö 🦐' }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } }, type: 'assistant', uuid: '00000000-0000-4000-8000-00000000ffff', timestamp: new Date().toISOString() }) + '\n';
  const bytes = Buffer.from(whole);
  fs.appendFileSync(file, bytes.subarray(0, bytes.length - 60));
  await wait(400);
  for (const [name, r] of all) assert.deepEqual(texts(r.appended), ['one', 'two'], name + ': half a row is not shown');
  fs.appendFileSync(file, bytes.subarray(bytes.length - 60));
  await until(() => all.every(([, r]) => texts(r.appended).length === 3), 'the completed row');
  for (const [name, r] of all) {
    assert.deepEqual(texts(r.appended), ['one', 'two', 'three åäö 🦐'], name);
    assert.equal(new Set(r.appended.map((e) => e.id)).size, r.appended.length, name + ': nothing twice');
    assert.equal(r.states[0], 'live', name);
  }

  const sub = path.dirname(file);
  fs.writeFileSync(path.join(sub, 'agent-anew1.jsonl'), JSON.stringify({ parentUuid: null, isSidechain: true, agentId: 'anew1', type: 'user', message: { role: 'user', content: 'A new task' }, uuid: '00000000-0000-4000-8000-00000000aaaa', timestamp: new Date().toISOString() }) + '\n');
  fs.writeFileSync(path.join(sub, 'agent-anew1.meta.json'), JSON.stringify({ description: 'New agent', agentType: 'Explore' }));
  for (const [name, source] of Object.entries(sources)) {
    await until(async () => (await source.session(a.sessionId)).session.agents.some((x) => x.agentId === 'anew1' && x.description === 'New agent'), name + ': the new agent');
    assert.ok(runs[name].trees > 0 || runs[name].agents.some((x) => x.agentId === 'anew1'), name + ': the page was told');
  }

  // the file is replaced by a shorter one: start over
  fs.writeFileSync(file, whole);
  await until(() => all.every(([, r]) => r.resets > 0 && texts(r.appended).length === 1), 'the reset');

  fs.rmSync(path.join(sub, 'agent-anew1.jsonl'));
  for (const [name, source] of Object.entries(sources)) await until(async () => !(await source.session(a.sessionId)).session.agents.some((x) => x.agentId === 'anew1'), name + ': the removal');
  for (const [, r] of all) r.stop();
});

test('the first look at a big log names the same start as the server', async () => {
  const dir = tempDir();
  const sid = 'cccccccc-0000-4000-8000-000000000002';
  const sub = path.join(dir, 'projects', '-work-start', sid, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const t0 = Date.now() - 3 * 86_400_000;
  const at = (n) => new Date(t0 + n * 60_000).toISOString();
  const user = (n, content) => JSON.stringify({ parentUuid: null, isSidechain: true, agentId: 'alate', type: 'user', message: { role: 'user', content }, uuid: 'p' + n, timestamp: at(n) }) + '\n';
  const text = (n, s) => JSON.stringify({ parentUuid: null, isSidechain: true, agentId: 'alate', message: { model: 'm', id: 'm' + n, type: 'message', role: 'assistant', content: [{ type: 'text', text: s }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }, type: 'assistant', uuid: 'a' + n, timestamp: at(n) }) + '\n';
  // the start, a middle that a first look does not read, and at the end one more prompt
  fs.writeFileSync(path.join(sub, 'agent-alate.jsonl'), user(0, 'The first task') + text(1, 'x'.repeat(300_000)) + user(30, 'Continue') + text(31, 'done'));
  const index = new Index({ roots: [{ id: 'r0', dir: path.join(dir, 'projects'), label: 'x' }], watch: false }).rescan();
  index.quickLook(index.agents.get(sid + '.alate'));
  const s = await folderSourceFromDrop(dropOf(path.join(dir, 'projects')));
  const [got] = (await s.tree()).projects[0].sessions[0].agents;
  assert.equal(got.startedAt, Date.parse(at(0)));
  assert.equal(got.startedAt, index.summary(index.agents.get(got.id)).startedAt);
  s.close();
});

test('live: silence, and a workflow run that appears and ends, reach a page without a Node server', async () => {
  const dir = tempDir();
  const sid = 'cccccccc-0000-4000-8000-000000000003';
  const project = path.join(dir, 'projects', '-work-run');
  const stamp = () => new Date().toISOString();
  const row = (o) => JSON.stringify({ parentUuid: null, isSidechain: false, sessionId: sid, timestamp: stamp(), ...o }) + '\n';
  const said = (id, block) => ({ type: 'assistant', uuid: 'u' + id, message: { model: 'm', id: 'm' + id, type: 'message', role: 'assistant', content: [block], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } } });
  const sub = path.join(project, sid, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const main = path.join(project, sid + '.jsonl');
  fs.writeFileSync(main, row({ type: 'user', uuid: 'u0', message: { role: 'user', content: 'Run the workflow' } }) + row(said(1, { type: 'tool_use', id: 'toolu_flow', name: 'Workflow', input: { scriptPath: 'check.js' } })));
  fs.appendFileSync(main, row({ type: 'user', uuid: 'u2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_flow', content: 'Workflow launched' }] }, toolUseResult: { status: 'async_launched', taskType: 'local_workflow', workflowName: 'check', runId: 'wf_1' } }));
  fs.writeFileSync(path.join(sub, 'agent-aquiet.jsonl'), row({ isSidechain: true, agentId: 'aquiet', type: 'user', uuid: 'q0', message: { role: 'user', content: 'Go quiet' } }));

  const s = await folderSourceFromDrop(dropOf(dir), { pollMs: 40, fullMs: 200, tuning: { modelIdleMs: 1500 } });
  undo.push(() => s.close());
  const status = async () => (await s.session(sid)).session.agents.find((a) => a.agentId === 'aquiet').status;
  assert.equal(await status(), 'running');
  const seen = [];
  let trees = 0;
  const stop = s.subscribe({}, (m) => { if (m.type === 'agent') seen.push([m.agent.agentId, m.agent.status]); if (m.type === 'tree') trees++; });
  await until(() => seen.some(([id, st]) => id === 'aquiet' && st === 'stalled'), 'the page to hear that the agent went silent');

  const run = path.join(sub, 'workflows', 'wf_1');
  fs.mkdirSync(run, { recursive: true }); // the folder comes after the call has returned
  fs.writeFileSync(path.join(run, 'agent-aflow.jsonl'), row({ isSidechain: true, agentId: 'aflow', type: 'user', uuid: 'f0', message: { role: 'user', content: 'One step' } }));
  const flow = async () => (await s.session(sid)).session.workflows[0];
  await until(flow, 'the run');
  assert.equal((await flow()).toolUseId, 'toolu_flow');
  await wait(300); // what the new files caused has been told
  trees = 0;
  fs.mkdirSync(path.join(project, sid, 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(project, sid, 'workflows', 'wf_1.json'), JSON.stringify({ status: 'completed', workflowName: 'check', startTime: Date.now() - 1000, durationMs: 900, phases: [], workflowProgress: [] }));
  await until(() => trees > 0, 'the page to hear that the run ended');
  assert.equal((await flow()).status, 'completed');
  stop();
});

test('live: the server goes away and comes back; nothing is lost or repeated', async () => {
  const f3 = generate({ out: tempDir(), sets: ['core'] });
  const a = f3.manifest.agents.running;
  let s = await nodeServer(f3.projects);
  const source = createServerSource({ base: s.base, pollMs: 50, EventSource: null });
  const r = await follow(source, a.id);
  await until(() => r.states.includes('live'), 'live');
  await s.stop();
  await until(() => r.states.includes('reconnecting'), 'the lost connection');
  f3.live.append('running', [say('while it was away')]);
  s = await nodeServer(f3.projects, s.port);
  await until(() => texts(r.appended).length === 1, 'the missed row');
  assert.deepEqual(texts(r.appended), ['while it was away']);
  assert.equal(r.states[r.states.length - 1], 'live');
  r.stop();
  source.close();
});

test('a picked folder is a copy: it says so, and explains a file that has changed since', async () => {
  const files = filesOf(fx.claudeDir);
  const id = M.agents.report.id;
  const stale = files.find((f) => f.name === 'agent-' + M.agents.report.agentId + '.jsonl');
  const s = await folderSourceFromInput(files);
  assert.deepEqual([s.live, s.savedAt > 0], [false, true]);
  await s.session(M.agents.report.sessionId);
  stale.slice = () => ({ arrayBuffer: async () => { throw Object.assign(new Error('x'), { name: 'NotReadableError' }); } });
  await assert.rejects(s.row(id, 0), (e) => e.code === 'unreadable');
  s.close();
});

/* ---------------------------------------------------------------- limits */

test('a row larger than one read, and thousands of rows', async () => {
  const dir = tempDir();
  const sid = 'cccccccc-0000-4000-8000-000000000001';
  const sub = path.join(dir, 'projects', '-work-big', sid, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const row = (n, text) => JSON.stringify({ parentUuid: null, isSidechain: true, agentId: 'abig', message: { model: 'm', id: 'msg_' + n, type: 'message', role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } }, type: 'assistant', uuid: 'u' + n, timestamp: new Date(1.7e12 + n * 1000).toISOString() }) + '\n';
  fs.writeFileSync(path.join(sub, 'agent-abig.jsonl'), Array.from({ length: 5000 }, (_, i) => row(i, 'row ' + i)).join('') + row(5000, 'S' + 'x'.repeat(9 << 20)) + row(5001, 'last'));
  const s = await folderSourceFromDrop(dropOf(path.join(dir, 'projects')));
  const last = await s.events(sid + '.abig', { tail: 2 });
  assert.deepEqual([last.totalRows, last.events[0].truncated, last.events[1].text], [5002, true, 'last']);
  assert.equal((await s.row(sid + '.abig', last.events[0].at))[0].text.length, (9 << 20) + 1);
  const first = await s.events(sid + '.abig', { limit: 99999 });
  assert.equal(first.rows, 2000, 'at most 2,000 rows per page');
  s.close();
});

test('the browser index keeps to the same rules as the server index', () => {
  for (const k of Object.keys(TUNING)) if (k in SERVER_TUNING) assert.equal(TUNING[k], SERVER_TUNING[k], k);
  assert.equal(typeof createIndexer({ label: 'x', live: false, roots: [], list: async () => [], read: async () => new Uint8Array() }).tree, 'function');
});
