// Proves the byte-offset tailer: partial last line, split UTF-8, big rows, truncation, in-place
// rewrite, replacement (new inode), deletion, CRLF, new agent discovery, and a live writer process.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { Index } from '../app/server/index.mjs';
import { readRows } from '../app/server/scan.mjs';
import { createIndexer } from '../app/core/indexer.mjs';

const SID = '11111111-2222-4333-8444-555555555555';
const temp = []; // removed when this file is done
test.after(() => { for (const d of temp) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const row = (o) => JSON.stringify(o);
const promptRow = (text) => row({ parentUuid: null, isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: text }, uuid: uuid(), timestamp: new Date(1750000000000 + n * 1000).toISOString() });
const textRow = (text) => row({ parentUuid: null, isSidechain: true, agentId: 'a1', message: { model: 'm', id: 'msg_' + n, type: 'message', role: 'assistant', content: [{ type: 'text', text }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 2 } }, type: 'assistant', uuid: uuid(), timestamp: new Date(1750000000000 + n * 1000).toISOString() });

function setup(opts = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-console-test-tail-'));
  temp.push(base);
  const root = path.join(base, 'projects');
  const sub = path.join(root, '-proj', SID, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(root, '-proj', SID + '.jsonl'), row({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: 'main prompt' }, uuid: uuid(), timestamp: new Date(1750000000000).toISOString() }) + '\n');
  const file = path.join(sub, 'agent-a1.jsonl');
  fs.writeFileSync(file, '');
  fs.writeFileSync(path.join(sub, 'agent-a1.meta.json'), JSON.stringify({ description: 'invented agent', agentType: 'general-purpose' }));
  const index = new Index({ roots: [{ id: 'r0', dir: root, label: 'test' }], watch: false, ...opts });
  index.rescan();
  const a = index.agents.get(SID + '.a1');
  a.subs = 1; // somebody is watching: appended rows are normalised and emitted
  const got = [];
  const resets = [];
  const removed = [];
  index.on('append', (m) => { if (m.id === a.key) for (const e of m.events) got.push(e); });
  index.on('reset', (m) => resets.push(m));
  index.on('removed', (m) => removed.push(m));
  return { base, root, sub, file, index, a, got, resets, removed, texts: () => got.filter((e) => e.kind === 'text' || e.kind === 'prompt').map((e) => e.text) };
}

test('complete line, then a partial line that is finished later', () => {
  const t = setup();
  fs.appendFileSync(t.file, promptRow('first') + '\n');
  t.index.tick();
  assert.deepEqual(t.texts(), ['first']);
  const line = textRow('second');
  fs.appendFileSync(t.file, line.slice(0, 40)); // writer is mid-line
  const cursorBefore = t.a.cursor;
  t.index.tick();
  assert.deepEqual(t.texts(), ['first'], 'a partial line must not be emitted');
  assert.equal(t.a.cursor, cursorBefore, 'cursor must not move past an incomplete line');
  fs.appendFileSync(t.file, line.slice(40) + '\n');
  t.index.tick();
  assert.deepEqual(t.texts(), ['first', 'second'], 'the finished line is emitted exactly once');
  assert.equal(t.a.cursor, fs.statSync(t.file).size);
});

test('multi-byte UTF-8 character split across two writes', () => {
  const t = setup();
  const bytes = Buffer.from(textRow('räksmörgås 🦐 åäö') + '\n');
  const cut = bytes.indexOf(Buffer.from('🦐')) + 2; // in the middle of a 4-byte sequence
  fs.appendFileSync(t.file, bytes.subarray(0, cut));
  t.index.tick();
  fs.appendFileSync(t.file, bytes.subarray(cut));
  t.index.tick();
  assert.deepEqual(t.texts(), ['räksmörgås 🦐 åäö']);
});

test('three rows in one write, CRLF endings, and a 3 MB row (larger than the read buffer)', () => {
  const t = setup();
  fs.appendFileSync(t.file, [textRow('a'), textRow('b'), textRow('c')].join('\n') + '\n');
  t.index.tick();
  fs.appendFileSync(t.file, textRow('crlf') + '\r\n');
  t.index.tick();
  const big = 'x'.repeat(3 * 1024 * 1024);
  fs.appendFileSync(t.file, textRow(big) + '\n' + textRow('after big') + '\n');
  t.index.tick();
  const texts = t.texts();
  assert.deepEqual(texts.slice(0, 4), ['a', 'b', 'c', 'crlf']);
  assert.equal(texts[4].length, 32768, 'big text is clipped to LIMITS.text in the event');
  assert.equal(t.got.find((e) => e.chars === big.length).truncated, true);
  assert.equal(texts[5], 'after big');
});

test('truncation: file becomes shorter -> reset, then rows from the start', () => {
  const t = setup();
  fs.appendFileSync(t.file, textRow('one') + '\n' + textRow('two') + '\n');
  t.index.tick();
  fs.writeFileSync(t.file, textRow('fresh') + '\n');
  t.index.tick();
  assert.equal(t.resets.length, 1);
  assert.equal(t.a.gen, 1);
  assert.deepEqual(t.texts().slice(-1), ['fresh']);
});

test('in-place rewrite that is LONGER than the cursor (same inode) -> reset by fingerprint', () => {
  const t = setup();
  fs.appendFileSync(t.file, textRow('old 1') + '\n');
  t.index.tick();
  const fd = fs.openSync(t.file, 'r+');
  const fresh = Buffer.from(textRow('new 1 with a different length entirely') + '\n' + textRow('new 2') + '\n');
  fs.writeSync(fd, fresh, 0, fresh.length, 0);
  fs.closeSync(fd);
  t.index.tick();
  assert.equal(t.resets.length, 1, 'rewrite detected although size grew and inode stayed');
  assert.deepEqual(t.texts().slice(-2), ['new 1 with a different length entirely', 'new 2']);
});

test('replacement by rename (new inode) -> reset', () => {
  const t = setup();
  fs.appendFileSync(t.file, textRow('v1') + '\n');
  t.index.tick();
  const tmp = t.file + '.tmp';
  fs.writeFileSync(tmp, textRow('v2 a') + '\n' + textRow('v2 b') + '\n' + textRow('v2 c') + '\n');
  fs.renameSync(tmp, t.file);
  t.index.tick();
  assert.equal(t.resets.length, 1);
  assert.deepEqual(t.texts().slice(-3), ['v2 a', 'v2 b', 'v2 c']);
});

test('a request that notices a change before the poller does loses nothing of it', async () => {
  const t = setup();
  const told = [];
  t.index.on('agent', (m) => { if (m.agent.id === t.a.key) told.push(m.agent); });
  fs.writeFileSync(t.file, promptRow('one') + '\n' + textRow('two') + '\n');
  await t.index.ensureScanned(t.a);
  t.index.tick();
  assert.deepEqual(t.texts(), ['one', 'two']);
  assert.ok(told.length > 0, 'open pages hear about the growth');
  const heard = told.length;
  await t.index.ensureScanned(t.a);
  assert.equal(told.length, heard, 'nothing new, nothing said');
  fs.writeFileSync(t.file, promptRow('new') + '\n'); // shorter
  await t.index.ensureScanned(t.a);
  t.index.tick();
  assert.equal(t.resets.length, 1);
  assert.deepEqual([t.texts(), t.a.stats.prompts, t.a.stats.texts], [['one', 'two', 'new'], 1, 0]);
  fs.writeFileSync(path.join(t.sub, 'agent-a1.meta.json'), JSON.stringify({ description: 'renamed agent' }));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(t.sub, 'agent-a1.meta.json'), later, later);
  await t.index.ensureScanned(t.a);
  assert.equal(told.at(-1).description, 'renamed agent');
});

test('a file that is locked for a moment (antivirus, sync) is read as soon as it can be', async (tc) => {
  const t = setup();
  const { openSync, readSync } = fs;
  tc.after(() => { fs.openSync = openSync; fs.readSync = readSync; });
  const busy = () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); };
  let told = 0;
  t.index.on('agent', (m) => { if (m.agent.id === t.a.key) told++; });
  fs.appendFileSync(t.file, promptRow('one') + '\n');
  t.index.tick();
  fs.appendFileSync(t.file, textRow('last words') + '\n');
  fs.openSync = (p, ...x) => (p === t.file ? busy() : openSync(p, ...x));
  const before = told;
  t.index.tick();
  t.index.tick();
  assert.deepEqual([t.texts(), told], [['one'], before], 'cannot be read, so there is nothing to tell');
  fs.openSync = openSync;
  t.index.tick();
  assert.deepEqual(t.texts(), ['one', 'last words']);
  // the lock comes in the middle of a read: start over, nothing is counted twice
  fs.appendFileSync(t.file, textRow('more') + '\n');
  fs.readSync = busy;
  t.index.tick();
  fs.readSync = readSync;
  t.index.tick();
  assert.deepEqual([t.resets.length, t.texts().slice(2), t.a.stats.texts, t.a.stats.prompts], [1, ['one', 'last words', 'more'], 2, 1]);
});

test('deletion -> removed, and the session disappears when its last file goes', () => {
  const t = setup();
  fs.appendFileSync(t.file, textRow('x') + '\n');
  t.index.tick();
  fs.unlinkSync(t.file);
  t.index.tick();
  assert.deepEqual(t.removed.map((r) => r.id), [SID + '.a1']);
  assert.equal(t.index.agents.has(SID + '.a1'), false);
});

test('without folder watching: a file that rested for hours is noticed when it grows again', () => {
  const t = setup({ tuning: { rescanEvery: 2 } });
  const old = new Date(Date.now() - 2 * 3600_000);
  fs.appendFileSync(t.file, textRow('x') + '\n');
  fs.utimesSync(t.file, old, old);
  t.index.check(t.a);
  t.a.subs = 0; // nobody has it open
  fs.appendFileSync(t.file, textRow('y') + '\n');
  for (let i = 0; i < 2; i++) t.index.tick();
  assert.ok(Date.now() - t.a.mtimeMs < 60_000);
});

test('a new agent file is discovered by the directory pass of the poller', () => {
  const t = setup();
  fs.appendFileSync(t.file, textRow('x') + '\n');
  fs.writeFileSync(path.join(t.sub, 'agent-b2.jsonl'), promptRow('hello b2') + '\n');
  fs.mkdirSync(path.join(t.sub, 'workflows', 'wf_abc'), { recursive: true });
  fs.writeFileSync(path.join(t.sub, 'workflows', 'wf_abc', 'agent-c3.jsonl'), promptRow('hello c3') + '\n');
  fs.writeFileSync(path.join(t.sub, 'workflows', 'wf_abc', 'journal.jsonl'), row({ type: 'started', key: 'k', agentId: 'c3', label: 'research:invented', phase: 'Research' }) + '\n' + row({ type: 'result', key: 'k', agentId: 'c3', result: 'done' }) + '\n');
  for (let i = 0; i < t.index.t.dirsEvery; i++) t.index.tick();
  assert.ok(t.index.agents.has(SID + '.b2'));
  const c3 = t.index.agents.get(SID + '.c3');
  assert.ok(c3);
  const sum = t.index.summary(c3);
  assert.equal(sum.workflow.label, 'research:invented');
  assert.equal(sum.status, 'completed', 'journal result row marks the workflow agent as completed');
});

test('symlinks are not followed', () => {
  const t = setup();
  fs.symlinkSync(t.file, path.join(t.sub, 'agent-link.jsonl'));
  t.index.rescan();
  assert.equal(t.index.agents.has(SID + '.link'), false);
});

test('live writer process: 400 rows appended in random fragments while we poll', async () => {
  const t = setup();
  const N = 400;
  const writer = spawn(process.execPath, ['-e', `
    const fs = require('fs');
    const file = process.argv[1]; const N = ${N};
    let i = 0;
    const fd = fs.openSync(file, 'a');
    (function next() {
      if (i >= N) { fs.closeSync(fd); return; }
      const line = JSON.stringify({ parentUuid: null, isSidechain: true, agentId: 'a1', message: { model: 'm', id: 'msg_w' + i, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'row ' + i + ' ' + 'åäö🦐'.repeat(i % 40) }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } }, type: 'assistant', uuid: '00000000-0000-4000-9000-' + String(i).padStart(12, '0'), timestamp: new Date().toISOString() }) + '\\n';
      const b = Buffer.from(line);
      const cut = Math.floor(Math.random() * b.length);           // split every row at a random BYTE
      fs.writeSync(fd, b, 0, cut);
      setTimeout(() => { fs.writeSync(fd, b, cut, b.length - cut); i++; setTimeout(next, Math.random() * 6); }, Math.random() * 6);
    })();
  `, t.file], { stdio: 'inherit' });
  const exited = new Promise((r) => writer.on('exit', r));
  const poll = setInterval(() => t.index.tick(), 15);
  await exited;
  await new Promise((r) => setTimeout(r, 60));
  clearInterval(poll);
  t.index.tick();
  const texts = t.texts();
  assert.equal(texts.length, N, 'every row exactly once');
  for (let i = 0; i < N; i++) assert.equal(texts[i], 'row ' + i + ' ' + 'åäö🦐'.repeat(i % 40));
  assert.equal(new Set(t.got.map((e) => e.id)).size, N, 'no duplicate event ids');
  assert.equal(t.a.stats.texts, N, 'index counters agree');
});

/* ------------------------------------------------------ status over time */

const at = (msAgo) => ({ uuid: uuid(), timestamp: new Date(Date.now() - msAgo).toISOString() });
const side = { parentUuid: null, isSidechain: true, agentId: 'a1' };
const R = {
  prompt: (text, ago = 0, extra = {}) => row({ ...side, type: 'user', message: { role: 'user', content: text }, ...extra, ...at(ago) }),
  assistant: (block, stop, ago = 0, extra = {}) => row({ ...side, message: { model: 'claude-test', id: 'msg_s' + ++n, type: 'message', role: 'assistant', content: [block], stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } }, ...extra, type: 'assistant', ...at(ago) }),
  think: (ago) => R.assistant({ type: 'thinking', thinking: '', signature: 'c2ln' }, 'tool_use', ago, { thinkingDurationMs: 900 }),
  call: (id, name, input, ago) => R.assistant({ type: 'tool_use', id, name, input }, 'tool_use', ago),
  result: (id, text, ago = 0, extra = {}, error = false) => row({ ...side, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(error ? { is_error: true } : {}) }] }, ...extra, ...at(ago) }),
  final: (text, ago) => R.assistant({ type: 'text', text }, 'end_turn', ago),
  interrupt: (ago = 0) => row({ ...side, type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, rowSource: 'harness', ...at(ago) }),
  apiError: (text, ago = 0) => row({ ...side, type: 'assistant', message: { id: 'not-a-msg-id', model: '<synthetic>', role: 'assistant', type: 'message', stop_reason: 'stop_sequence', usage: { input_tokens: 0, output_tokens: 0 }, content: [{ type: 'text', text }] }, error: 'rate_limit', isApiErrorMessage: true, apiErrorStatus: 429, ...at(ago) }),
};

test('status follows the END of the transcript: finished, continued, refused, failed, stopped', () => {
  const t = setup();
  const meta = (o) => fs.writeFileSync(path.join(t.sub, 'agent-a1.meta.json'), JSON.stringify({ description: 'invented agent', ...o }));
  const step = (...rows) => { fs.appendFileSync(t.file, rows.join('\n') + '\n'); t.index.tick(); return t.index.summary(t.a); };
  assert.equal(step(R.prompt('Count the boats')).status, 'running');
  let s = step(R.think(), R.call('toolu_1', 'Bash', { command: 'ls', description: 'List boats' }), R.call('toolu_2', 'Read', { file_path: '/x/boats.txt' }));
  assert.deepEqual([s.status, s.phase, s.activity.tool, s.activity.summary], ['running', 'tool', 'Read', 'boats.txt']);
  s = step(R.result('toolu_2', 'three'));
  assert.deepEqual([s.phase, s.activity.tool, s.activity.summary], ['tool', 'Bash', 'List boats'], 'one of two parallel calls is back: it still waits for the other');
  s = step(R.result('toolu_1', 'three'));
  assert.deepEqual([s.phase, s.activity.kind], ['model', 'tool_result']);
  s = step(R.call('toolu_r1', 'StructuredOutput', { boats: 'three' }));
  assert.equal(s.status, 'completed');
  s = step(R.result('toolu_r1', 'Does not match the schema', 0, {}, true));
  assert.equal(s.status, 'running', 'a refused report is not the end');
  s = step(R.call('toolu_r2', 'SubagentHandback', { message: 'Three boats.' }), R.result('toolu_r2', 'ok', 0, { toolEndsTurn: true }));
  meta({ finished: true });
  t.index.tick();
  s = t.index.summary(t.a);
  assert.deepEqual([s.status, s.toolCalls, s.toolErrors, typeof s.endedAt], ['completed', 2, 1, 'number'], 'report tools are not counted as tool calls');
  // the parent continues the finished agent in the same file; meta.finished stays true
  s = step(R.prompt('The coordinator sent a message while you were working:\nCount again.\n\nAddress this before completing your current task.', 0, { isMeta: true, origin: { kind: 'coordinator' } }));
  assert.equal(s.status, 'running');
  assert.equal(t.got.at(-1).text, 'Count again.');
  assert.deepEqual([t.got.at(-1).kind, t.got.at(-1).from, t.got.at(-1).followUp], ['prompt', 'parent', true]);
  assert.equal(step(R.final('Still three.')).status, 'completed');
  // an API error ends it; more rows mean that it went on
  s = step(R.prompt('And now?'), R.apiError('Invented limit reached'));
  assert.deepEqual([s.status, s.error, s.model, s.tokens.context], ['failed', 'Invented limit reached', 'claude-test', 15]);
  assert.equal(step(R.think()).status, 'running');
  s = step(R.interrupt());
  assert.deepEqual([s.status, s.error], ['stopped', null]);
  assert.equal(step(R.prompt('Go on')).status, 'running');
});

test('silence: running becomes stalled without any change on disk, and clients are told', () => {
  const t = setup({ tuning: { modelIdleMs: 60_000, toolIdleMs: 120_000 } });
  const told = [];
  t.index.on('agent', (m) => { if (m.agent.id === t.a.key) told.push(m.agent.status); });
  fs.appendFileSync(t.file, R.prompt('Wait here', 1000) + '\n');
  t.index.tick();
  assert.deepEqual(told, ['running']);
  t.index.tick(Date.now() + 30_000);
  assert.deepEqual(told, ['running'], 'a short silence is normal');
  t.index.tick(Date.now() + 90_000);
  assert.deepEqual(told, ['running', 'stalled']);
});

test('old rows in a new file (copied folder) are not mistaken for work in progress', () => {
  const t = setup();
  fs.appendFileSync(t.file, R.prompt('Old task', 5 * 86400_000) + '\n' + R.call('toolu_1', 'Bash', { command: 'sleep' }, 5 * 86400_000) + '\n');
  t.index.tick();
  const s = t.index.summary(t.a);
  assert.equal(s.status, 'stalled');
  assert.ok(Date.now() - s.lastActivityAt > 4 * 86400_000);
});

test('the tool was cut off by a shutdown: stalled at once', () => {
  const t = setup();
  fs.appendFileSync(t.file, [R.prompt('Sleep'), R.call('toolu_1', 'Bash', { command: 'sleep 99' }), R.result('toolu_1', 'Exit code 137', 0, { interruptedBySystem: true }, true)].join('\n') + '\n');
  t.index.tick();
  assert.equal(t.index.summary(t.a).status, 'stalled');
});

test('the tool was cut off by a shutdown, as 2.1.356 writes it: only the text says so', () => {
  const note = 'Exit code 137\nhalf of the output\n\nThis command was cut off: it was killed while Claude Code was shutting down, so any exit code comes from the kill.';
  const status = (text, extra, error) => {
    const t = setup();
    fs.appendFileSync(t.file, [R.prompt('Sleep'), R.call('toolu_1', 'Bash', { command: 'sleep 99' }), R.result('toolu_1', text, 0, extra, error)].join('\n') + '\n');
    t.index.quickLook(t.a);
    const first = t.index.summary(t.a).status;
    t.index.tick();
    return [first, t.index.summary(t.a).status];
  };
  assert.deepEqual(status(note, { toolUseResult: 'Error: ' + note }, true), ['stalled', 'stalled']);
  assert.deepEqual(status('In the log: ' + note, { toolUseResult: { stdout: note } }, false), ['running', 'running'], 'somebody only read about it');
});

test('an agent that was only just launched in the background is working, not done', async () => {
  const t = setup();
  const kid = (name, meta) => { fs.writeFileSync(path.join(t.sub, `agent-${name}.jsonl`), [R.prompt('Count the gulls', 2000), R.think(500)].join('\n') + '\n'); fs.writeFileSync(path.join(t.sub, `agent-${name}.meta.json`), JSON.stringify({ description: name, ...meta })); };
  // inside an agent's own file there is no toolUseResult: only the text of the answer
  fs.appendFileSync(t.file, [R.prompt('Split it', 9000), R.call('toolu_k', 'Agent', { description: 'kid', prompt: 'Count the gulls', run_in_background: true }, 2200),
    R.result('toolu_k', [{ type: 'text', text: 'Async agent launched successfully. (Invented note.)\nagentId: kid1 (internal ID)\nThe agent is working in the background.' }], 2100)].join('\n') + '\n');
  kid('kid1', { toolUseId: 'toolu_k', parentAgentId: 'a1' });
  // a teammate: the call says "spawned" and gives another kind of id
  const main = (o) => row({ ...JSON.parse(o), isSidechain: false });
  fs.appendFileSync(path.join(t.root, '-proj', SID + '.jsonl'), [main(R.call('toolu_m', 'Agent', { description: 'mate', prompt: 'Count the gulls', name: 'Alice' }, 2200)),
    main(R.result('toolu_m', [{ type: 'text', text: 'Spawned.' }], 2100, { toolUseResult: { status: 'teammate_spawned', agent_id: 'Alice@core' } }))].join('\n') + '\n');
  kid('aAlice-1', { toolUseId: 'toolu_m' });
  t.index.rescan();
  for (const a of [...t.index.agents.values()]) await t.index.ensureScanned(a);
  assert.deepEqual(['kid1', 'aAlice-1'].map((id) => t.index.summary(t.index.agents.get(SID + '.' + id)).status), ['running', 'running']);
});

test('session registry: a living process explains a long silence, a dead one ends it', () => {
  const t = setup();
  const dir = path.join(t.base, 'sessions');
  fs.mkdirSync(dir);
  const hourAgo = 3600_000;
  fs.appendFileSync(t.file, R.prompt('Long job', hourAgo) + '\n' + R.call('toolu_1', 'Bash', { command: 'make' }, hourAgo) + '\n');
  fs.utimesSync(t.file, new Date(Date.now() - hourAgo), new Date(Date.now() - hourAgo));
  t.index.check(t.a);
  t.index.readRegistry();
  assert.equal(t.index.summary(t.a).status, 'stalled', 'nothing known about the process');
  const entry = (pid, extra = {}) => fs.writeFileSync(path.join(dir, pid + '.json'), JSON.stringify({ pid, sessionId: SID, startedAt: Date.now() - 2 * hourAgo, ...extra }));
  entry(process.pid);
  t.index.readRegistry();
  assert.equal(t.index.summary(t.a).status, 'running');
  entry(process.pid, { startedAt: Date.now() });
  t.index.readRegistry();
  assert.equal(t.index.summary(t.a).status, 'stalled', 'a process that started later is not the one the agent ran in');
  entry(process.pid, { pidDomain: 'otheros:abc' });
  t.index.readRegistry();
  assert.equal(t.index.summary(t.a).status, 'stalled', 'process numbers of another system mean nothing here');
  fs.rmSync(path.join(dir, process.pid + '.json'));
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  entry(gone);
  fs.writeFileSync(path.join(dir, '1.deadbeef.key'), 'never read');
  const recent = new Date(Date.now() - 120_000);
  fs.appendFileSync(t.file, R.result('toolu_1', 'done', 120_000) + '\n');
  fs.utimesSync(t.file, recent, recent);
  t.index.check(t.a);
  assert.equal(t.index.summary(t.a).status, 'running', 'two minutes of silence alone mean nothing');
  t.index.readRegistry();
  assert.equal(t.index.summary(t.a).status, 'stalled', 'but the process is gone');
});

test('session registry: after a restart the agents of the old process are not shown as running', () => {
  const t = setup();
  const dir = path.join(t.base, 'sessions');
  fs.mkdirSync(dir);
  const min = 60_000;
  const now = Date.now();
  fs.appendFileSync(t.file, R.prompt('Job', 5 * min) + '\n' + R.call('toolu_1', 'Bash', { command: 'make' }, 3 * min) + '\n');
  fs.utimesSync(t.file, new Date(now - 3 * min), new Date(now - 3 * min));
  t.index.check(t.a);
  const entry = (pid, startedAt, extra = {}) => fs.writeFileSync(path.join(dir, pid + '.json'), JSON.stringify({ pid, sessionId: SID, startedAt, ...extra }));
  const status = () => { t.index.readRegistry(); return t.index.summary(t.a).status; };
  entry(process.pid, now - 2 * min);
  assert.equal(status(), 'stalled', 'its process is gone, another one goes on with the session');
  entry(process.ppid, now - 60 * min);
  assert.equal(status(), 'running', 'the same session is open twice: the older process may run it');
  fs.rmSync(path.join(dir, process.ppid + '.json'));
  entry(4242, now - 60 * min, { pidDomain: 'otheros:abc' });
  assert.equal(status(), 'running', 'another computer has the session too: nobody can tell');
  fs.rmSync(path.join(dir, '4242.json'));
  fs.appendFileSync(t.file, R.result('toolu_1', 'done', 0) + '\n');
  t.index.check(t.a);
  assert.equal(status(), 'running', 'continued by the new process');
});

test('workflow run: phases from the script, then results, errors and the end from the run file', async () => {
  const t = setup();
  const sdir = path.dirname(t.sub);
  const run = path.join(t.sub, 'workflows', 'wf_demo');
  fs.mkdirSync(run, { recursive: true });
  fs.mkdirSync(path.join(sdir, 'workflows', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(sdir, 'workflows', 'scripts', 'harbour-wf_demo.js'), "export const meta = {\n  name: 'harbour',\n  phases: [\n    { title: 'Räkna', detail: \"count the boats\" },\n    { title: 'Check' },\n  ],\n}\nagent('x', { title: 'not a phase' })\n");
  const journal = (o) => fs.appendFileSync(path.join(run, 'journal.jsonl'), row(o) + '\n');
  journal({ type: 'launched', inputSha256: 'x' });
  for (const [id, label] of [['w1', 'räkna:båtar'], ['w2', 'count:gulls'], ['w3', 'count:quays']]) {
    journal({ type: 'started', key: id, agentId: id, label, phase: 'Räkna' });
    fs.writeFileSync(path.join(run, 'agent-' + id + '.jsonl'), R.prompt('[Workflow harness \u2014 user request] The harness relays:\n  Hur många båtar?', 60_000, { rowSource: 'recorded' }) + '\n'
      + R.prompt('[Workflow harness \u2014 computed task] The task text follows:\n  Count.\n    Twice.', 1000, { brief: 'other' }) + '\n' + R.call('toolu_' + id, 'Bash', { command: 'ls' }) + '\n');
  }
  t.index.rescan();
  for (const id of ['w1', 'w2', 'w3']) await t.index.ensureScanned(t.index.agents.get(SID + '.' + id));
  let s = t.index.session(SID);
  let [wf] = s.workflows;
  assert.deepEqual([wf.name, wf.status, wf.running, wf.phases], ['harbour', 'running', 3, [{ title: 'Räkna', detail: 'count the boats' }, { title: 'Check', detail: null }]]);
  const w1 = s.agents.find((a) => a.agentId === 'w1');
  assert.deepEqual([w1.kind, w1.description, w1.workflow], ['workflow-agent', 'räkna:båtar', { runId: 'wf_demo', label: 'räkna:båtar', phase: 'Räkna' }], 'labels keep å, ä, ö');
  journal({ type: 'result', key: 'w1', agentId: 'w1', result: 'three' });
  const progress = [{ type: 'workflow_phase', index: 1, title: 'Räkna' }, { type: 'workflow_agent', agentId: 'w1', state: 'done' }, { type: 'workflow_agent', agentId: 'w2', state: 'error', error: 'Invented failure' }, { type: 'workflow_agent', agentId: 'w3', state: 'running' }];
  fs.writeFileSync(path.join(sdir, 'workflows', 'wf_demo.json'), row({ runId: 'wf_demo', workflowName: 'harbour-count', summary: 'Counts things', status: 'completed', startTime: Date.now() - 5000, durationMs: 6000, timestamp: new Date(Date.now() + 1000).toISOString(), phases: [{ title: 'Räkna' }, { title: 'Check' }], workflowProgress: progress }));
  t.index.rescan();
  s = t.index.session(SID);
  [wf] = s.workflows;
  assert.deepEqual([wf.name, wf.summary, wf.status, wf.finished, wf.failed, wf.running, wf.agents.length], ['harbour-count', 'Counts things', 'completed', 1, 1, 0, 3]);
  const byId = Object.fromEntries(s.agents.map((a) => [a.agentId, a]));
  assert.deepEqual([byId.w1.status, byId.w2.status, byId.w2.error, byId.w3.status], ['completed', 'failed', 'Invented failure', 'stopped'], 'the run is over and w3 was cut off');
});

test('a workflow run that failed and was resumed under the same id is working again', async () => {
  const t = setup();
  const run = path.join(t.sub, 'workflows', 'wf_again');
  const file = path.join(run, 'agent-w1.jsonl');
  const hour = 3600_000;
  fs.mkdirSync(run, { recursive: true });
  fs.mkdirSync(path.join(path.dirname(t.sub), 'workflows'), { recursive: true });
  const started = row({ type: 'started', key: 'v2:same', agentId: 'w1', label: 'count', phase: 'Count' }) + '\n';
  fs.writeFileSync(path.join(run, 'journal.jsonl'), started);
  fs.writeFileSync(file, [R.prompt('Count', hour), R.apiError('Invented limit reached', hour - 5000)].join('\n') + '\n');
  fs.writeFileSync(path.join(path.dirname(t.sub), 'workflows', 'wf_again.json'), row({ runId: 'wf_again', status: 'completed', startTime: Date.now() - hour, timestamp: new Date(Date.now() - hour + 5100).toISOString(), workflowProgress: [{ type: 'workflow_agent', agentId: 'w1', state: 'error', error: 'Invented limit reached' }] }));
  const look = async () => { t.index.rescan(); await t.index.ensureScanned(t.index.agents.get(SID + '.w1')); const s = t.index.session(SID); return [s.agents.find((x) => x.agentId === 'w1').status, s.workflows[0].status, typeof s.workflows[0].endedAt]; };
  assert.deepEqual(await look(), ['failed', 'completed', 'number']);
  fs.appendFileSync(path.join(run, 'journal.jsonl'), started);
  fs.appendFileSync(file, R.think(1000) + '\n' + R.call('toolu_1', 'Bash', { command: 'ls' }, 500) + '\n');
  assert.deepEqual(await look(), ['running', 'running', 'object'], 'the run file is from last time');
});

test('a workflow agent that was cut off and started again: the first attempt is stopped, not working', () => {
  const t = setup();
  const run = path.join(t.sub, 'workflows', 'wf_retry');
  fs.mkdirSync(run, { recursive: true });
  for (const id of ['first', 'second']) fs.writeFileSync(path.join(run, 'agent-' + id + '.jsonl'), promptRow('hello ' + id) + '\n');
  const started = (agentId) => row({ type: 'started', key: 'v2:same', agentId, label: 'build:invented', phase: 'Build' }) + '\n';
  fs.writeFileSync(path.join(run, 'journal.jsonl'), started('first'));
  t.index.rescan();
  const status = (id) => t.index.summary([...t.index.agents.values()].find((a) => a.agentId === id)).status;
  const before = status('first');
  fs.appendFileSync(path.join(run, 'journal.jsonl'), started('second'));
  t.index.rescan();
  assert.notEqual(before, 'stopped');
  assert.equal(status('first'), 'stopped');
  assert.notEqual(status('second'), 'stopped');
});

test('a conversation where nothing was asked yet is at rest and has a name', async () => {
  const t = setup();
  const main = path.join(path.dirname(t.sub), '..', 'bbbbbbbb-1111-4222-8333-444444444444.jsonl');
  fs.writeFileSync(main, row({ type: 'permission-mode', permissionMode: 'default', sessionId: 'x' }) + '\n' + row({ type: 'system', subtype: 'local_command', content: '', uuid: uuid(), timestamp: new Date().toISOString() }) + '\n');
  t.index.rescan();
  const a = [...t.index.agents.values()].find((x) => x.kind === 'main' && x.sessionId.startsWith('bbbbbbbb'));
  await t.index.ensureScanned(a);
  const s = t.index.summary(a);
  assert.deepEqual([s.status, s.description], ['idle', 'New conversation']);
});

test('the plain "finished" notice after a hand-back does not wake a conversation that already answered', async () => {
  const t = setup();
  const main = path.join(path.dirname(t.sub), '..', 'cccccccc-1111-4222-8333-444444444444.jsonl');
  const at = (s) => new Date(Date.now() - 60000 + s * 1000).toISOString();
  const said = (s, content, extra) => row({ type: 'user', uuid: uuid(), timestamp: at(s), message: { role: 'user', content }, ...extra });
  const answer = (s, text) => row({ type: 'assistant', uuid: uuid(), timestamp: at(s), message: { id: 'm' + s, role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
  const notice = (s, id) => said(s, '<task-notification>\n<task-id>' + id + '</task-id>\n<status>completed</status>\n<summary>Agent finished</summary>\n</task-notification>', { origin: { kind: 'task-notification' } });
  const handBack = said(3, 'Another Claude session sent a message:\n<agent-message from="a1">The report</agent-message>', { isMeta: true, origin: { kind: 'peer', from: 'a1', handback: true, handbackReportText: 'The report' } });
  const status = async (text) => {
    fs.writeFileSync(main, text);
    t.index.rescan();
    const a = [...t.index.agents.values()].find((x) => x.kind === 'main' && x.sessionId.startsWith('cccccccc'));
    await t.index.ensureScanned(a);
    return t.index.summary(a).status;
  };
  const start = said(1, 'Check the code') + '\n' + answer(2, 'I started an agent.') + '\n';
  assert.equal(await status(start + handBack + '\n' + answer(4, 'All done.') + '\n' + notice(5, 'a1') + '\n'), 'idle');
  // without a hand-back the notice is what Claude answers, so the conversation is at work
  assert.equal(await status(start + notice(5, 'b2') + '\n'), 'running');
});

/** A main conversation with exactly these rows: what the list says about it. */
function conversation(t) {
  const main = path.join(path.dirname(t.sub), '..', 'dddddddd-1111-4222-8333-444444444444.jsonl');
  const at = (s) => new Date(Date.now() - 60000 + s * 1000).toISOString();
  return {
    said: (s, content, extra) => row({ type: 'user', uuid: uuid(), timestamp: at(s), message: { role: 'user', content }, ...extra }),
    answer: (s, text) => row({ type: 'assistant', uuid: uuid(), timestamp: at(s), message: { id: 'm' + s, role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text }] } }),
    queued: (s, prompt, origin) => row({ type: 'attachment', uuid: uuid(), timestamp: at(s), attachment: { type: 'queued_command', prompt, commandMode: 'task-notification', isMeta: true, origin } }),
    async summary(...rows) {
      fs.writeFileSync(main, rows.join('\n') + '\n');
      t.index.rescan();
      const a = [...t.index.agents.values()].find((x) => x.kind === 'main' && x.sessionId.startsWith('dddddddd'));
      await t.index.ensureScanned(a);
      return t.index.summary(a);
    },
  };
}
const notice = (id, status = 'completed') => `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>Agent ${status}</summary>\n</task-notification>`;
const HAND_BACK = { kind: 'peer', from: 'a1', handback: true, handbackReportText: 'The report' };
const handBackText = 'Another Claude session sent a message:\n<agent-message from="a1">The report</agent-message>';

test('a conversation that begins with a command such as /review is at work as soon as Claude has been asked', async () => {
  const c = conversation(setup());
  const command = (s, name) => c.said(s, `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>12</command-args>`);
  let s = await c.summary(command(1, 'review'), c.said(1, [{ type: 'text', text: 'Review the change with number 12.' }], { isMeta: true }));
  assert.deepEqual([s.status, s.description], ['running', '/review 12']);
  s = await c.summary(command(1, 'theme'), c.said(1, '<local-command-stdout>Theme set</local-command-stdout>'), c.said(2, 'A note from Claude Code', { isMeta: true }));
  assert.equal(s.status, 'idle', 'this command is answered by Claude Code, not by Claude');
  s = await c.summary(command(1, 'clear-cache'));
  assert.equal(s.description, '/clear-cache 12');
});

test('a hand-back answers for one finished notice only, also when it came while Claude was busy', async () => {
  const c = conversation(setup());
  const start = [c.said(1, 'Check the code'), c.answer(2, 'I started an agent.')];
  const told = (s, id, status) => c.said(s, notice(id, status), { origin: { kind: 'task-notification' } });
  const handBack = c.said(3, handBackText, { isMeta: true, origin: HAND_BACK });
  assert.equal((await c.summary(...start, handBack, c.answer(4, 'All done.'), told(5, 'a1'), told(8, 'a1', 'failed'))).status, 'running', 'the agent was continued and failed: Claude answers that');
  assert.equal((await c.summary(...start, c.queued(3, handBackText, HAND_BACK), c.answer(4, 'All done.'), told(5, 'a1'))).status, 'idle', 'the hand-back was read while Claude was busy');
});

test('a row nested 25,000 levels deep does not stop the console', async () => {
  const t = setup();
  const deep = '['.repeat(25000) + ']'.repeat(25000);
  const run = path.join(t.sub, 'workflows', 'wf_deep');
  fs.mkdirSync(run, { recursive: true });
  const call = (name) => row({ type: 'assistant', agentId: 'deep', uuid: uuid(), timestamp: new Date().toISOString(), message: { id: 'm_' + name, role: 'assistant', content: [{ type: 'tool_use', id: 't_' + name, name, input: { x: '@' } }] } }).replace('"@"', deep) + '\n';
  fs.writeFileSync(path.join(run, 'agent-deep.jsonl'), promptRow('hello') + '\n' + call('Bash') + call('StructuredOutput'));
  fs.writeFileSync(path.join(run, 'journal.jsonl'), '{"type":"started","key":"k","agentId":"deep"}\n{"type":"result","agentId":"deep","result":' + deep + '}\n');
  t.index.rescan();
  const a = [...t.index.agents.values()].find((x) => x.agentId === 'deep');
  await t.index.ensureScanned(a);
  for (const full of [false, true]) {
    const events = readRows(a.path, a.table, 0, a.table.length / 2, { full });
    assert.deepEqual(events.map((e) => e.kind), ['prompt', 'tool_call', 'report']);
    assert.ok(JSON.stringify(events).length > 0);
  }
});

test('while running: a new agent is read at once and a new conversation tells clients to read the tree', async () => {
  const t = setup({ tuning: { tickMs: 20, dirsEvery: 1, rescanEvery: 2 } });
  const resync = new Promise((r) => t.index.once('resync', r));
  const awake = setInterval(() => {}, 1000); // the index alone does not keep a process alive
  t.index.start();
  try {
    await resync;
    fs.writeFileSync(path.join(t.sub, 'agent-n1.jsonl'), [R.prompt('Quick job'), R.call('toolu_q', 'Bash', { command: 'ls' }), R.result('toolu_q', 'x'), R.final('Done.')].join('\n') + '\n');
    const seen = await new Promise((resolve) => t.index.on('agent', (m) => { if (m.agent.agentId === 'n1' && m.agent.exact) resolve(m.agent); }));
    assert.deepEqual([seen.status, seen.toolCalls], ['completed', 1], 'it was finished before we saw it');
    const again = new Promise((r) => t.index.once('resync', r));
    fs.writeFileSync(path.join(t.root, '-proj', '22222222-2222-4222-8222-222222222222.jsonl'), row({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: 'another conversation' }, ...at(0) }) + '\n');
    await again;
    assert.equal(t.index.session('22222222-2222-4222-8222-222222222222').title, 'another conversation');
  } finally { clearInterval(awake); t.index.stop(); }
});

test('tier 1: a screenshot larger than the window at the end does not hide what came before it', () => {
  const t = setup();
  const picture = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(300_000) } }];
  fs.appendFileSync(t.file, [R.prompt('Look'), ...Array.from({ length: 60 }, (_, i) => R.call('toolu_p' + i, 'Read', { file_path: '/x/' + 'y'.repeat(2000) }) + '\n' + R.result('toolu_p' + i, 'ok')), R.call('toolu_z', 'Read', { file_path: '/x/shot.png' }), R.result('toolu_z', picture)].join('\n') + '\n');
  t.index.quickLook(t.a);
  const s = t.index.summary(t.a);
  assert.deepEqual([t.a.tier, s.exact, s.toolCalls, s.activity.kind, s.status], [1, false, null, 'tool_result', 'running']);
});

test('tier 1: the size of the conversation is found even when the last window holds no answer of the model', () => {
  const t = setup();
  const call = (id, tokens) => { const o = JSON.parse(R.call(id, 'Read', { file_path: '/x/a' })); o.message.id = 'msg_' + id; o.message.usage = { input_tokens: tokens, output_tokens: 0 }; return JSON.stringify(o); };
  fs.appendFileSync(t.file, [R.prompt('Look'), call('toolu_first', 10), R.result('toolu_first', 'x'.repeat(200_000)), call('toolu_a', 700), call('toolu_b', 900), R.result('toolu_a', 'x'.repeat(100_000)), R.result('toolu_b', 'ok')].join('\n') + '\n');
  t.index.quickLook(t.a);
  const s = t.index.summary(t.a);
  assert.deepEqual([s.exact, s.tokens.context, s.status], [false, 900, 'running']);
});

test('tier 1: the server and the page without a server say the same, also about a row across the edge of the window', async () => {
  const t = setup();
  const say = (kb, tokens, stop, block = { type: 'text', text: 'x'.repeat(kb * 1024) }) => { const o = JSON.parse(R.assistant(block, stop, 1000)); o.message.usage = { input_tokens: tokens, output_tokens: 0 }; return row(o); };
  const call = (id, tokens) => say(0, tokens, 'tool_use', { type: 'tool_use', id, name: 'Read', input: {} });
  const logs = {
    edge: [R.prompt('Write', 9000), call('toolu_1', 100), R.result('toolu_1', 'x'.repeat(40 * 1024), 5000), say(40, 777, 'end_turn')],
    picture: [R.prompt('Look', 9000), call('toolu_1', 100), R.result('toolu_1', 'x'.repeat(200 * 1024), 5000), call('toolu_2', 900), R.result('toolu_2', 'x'.repeat(100 * 1024), 900), R.result('toolu_3', 'ok', 800)],
  };
  for (const [name, rows] of Object.entries(logs)) fs.writeFileSync(path.join(t.sub, `agent-${name}.jsonl`), rows.join('\n') + '\n');
  t.index.rescan();
  const paths = fs.readdirSync(t.sub).map((f) => '-proj/' + SID + '/subagents/' + f);
  const page = createIndexer({
    label: 'x', live: true, roots: [{ id: 'r0', label: 'x' }],
    list: async () => paths.map((p) => { const s = fs.statSync(path.join(t.root, p)); return { root: 'r0', path: p, size: s.size, mtimeMs: s.mtimeMs }; }),
    read: async (_, p, from, to) => new Uint8Array(fs.readFileSync(path.join(t.root, p)).subarray(from, to)),
  });
  await page.tree();
  const short = (s) => [s.exact, s.status, s.tokens.context, typeof s.endedAt];
  for (const [name, want] of Object.entries({ edge: [false, 'completed', 777, 'number'], picture: [false, 'running', 900, 'object'] })) {
    const a = t.index.agents.get(SID + '.' + name);
    t.index.quickLook(a);
    assert.deepEqual(short(t.index.summary(a)), want, name + ', server');
    assert.deepEqual(short(page.summary(a.key)), want, name + ', page');
  }
  page.close();
});

test('a half-written last row does not make the counters unknown', async () => {
  const t = setup();
  fs.appendFileSync(t.file, R.prompt('x') + '\n' + R.call('toolu_1', 'Bash', { command: 'ls' }) + '\n' + '{"parentUuid":nu');
  await t.index.ensureScanned(t.a);
  const s = t.index.summary(t.a);
  assert.deepEqual([s.exact, s.toolCalls], [true, 1]);
});
