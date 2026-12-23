// Proves the byte-offset tailer: partial last line, split UTF-8, big rows, truncation, in-place
// rewrite, replacement (new inode), deletion, CRLF, new agent discovery, and a live writer process.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Index } from '../app/server/index.mjs';

const SID = '11111111-2222-4333-8444-555555555555';
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const row = (o) => JSON.stringify(o);
const promptRow = (text) => row({ parentUuid: null, isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: text }, uuid: uuid(), timestamp: new Date(1750000000000 + n * 1000).toISOString() });
const textRow = (text) => row({ parentUuid: null, isSidechain: true, agentId: 'a1', message: { model: 'm', id: 'msg_' + n, type: 'message', role: 'assistant', content: [{ type: 'text', text }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 2 } }, type: 'assistant', uuid: uuid(), timestamp: new Date(1750000000000 + n * 1000).toISOString() });

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-tail-'));
  const root = path.join(base, 'projects');
  const sub = path.join(root, '-proj', SID, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(root, '-proj', SID + '.jsonl'), row({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: 'main prompt' }, uuid: uuid(), timestamp: new Date(1750000000000).toISOString() }) + '\n');
  const file = path.join(sub, 'agent-a1.jsonl');
  fs.writeFileSync(file, '');
  fs.writeFileSync(path.join(sub, 'agent-a1.meta.json'), JSON.stringify({ description: 'invented agent', agentType: 'general-purpose' }));
  const index = new Index({ roots: [{ id: 'r0', dir: root, label: 'test' }] });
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

test('deletion -> removed, and the session disappears when its last file goes', () => {
  const t = setup();
  fs.appendFileSync(t.file, textRow('x') + '\n');
  t.index.tick();
  fs.unlinkSync(t.file);
  t.index.tick();
  assert.deepEqual(t.removed.map((r) => r.id), [SID + '.a1']);
  assert.equal(t.index.agents.has(SID + '.a1'), false);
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
