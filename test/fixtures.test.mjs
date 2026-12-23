// The index in app/server reads every layout and case in test/fixtures and must agree with the
// manifest the generator wrote (the generator counts while it writes; it never asks the reader).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Index } from '../app/server/index.mjs';
import { readRows } from '../app/server/scan.mjs';
import { finalReport } from '../app/core/normalize.mjs';
import { generate, payloadOf, say, tool, CANARIES, CORPUS_FILE } from './fixtures/gen-fixtures.mjs';

const temp = [];
const tempDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-console-test-')); temp.push(d); return d; };
test.after(() => { for (const d of temp) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });

const fx = generate({ out: tempDir(), sets: ['core'] });
const M = fx.manifest;

async function open(projects) {
  const index = new Index({ roots: [{ id: 'r0', dir: projects, label: 'fixtures' }], watch: false });
  index.rescan();
  for (const a of [...index.agents.values()]) { if (!a.virtualOf) index.quickLook(a); await index.ensureScanned(a); }
  return index;
}
const eventsOf = (index, a) => readRows(a.path, a.table, 0, a.table.length / 2, { calls: a.calls });
const promptOf = (events) => { let p = null; for (const e of events) { if (e.kind === 'prompt') p = e.text; else if (e.usage) break; } return p; };

const index = await open(fx.projects);
/** key -> { want (manifest), got (AgentSummary), events }. Inline agents have no id on disk: found by prompt. */
const seen = {};
for (const [key, want] of Object.entries(M.agents)) {
  let a = want.id ? index.agents.get(want.id) : null;
  if (!want.id) for (const x of index.agents.values()) if (x.sessionId === want.sessionId && x.kind !== 'main' && promptOf(eventsOf(index, x)) === want.prompt) a = x;
  seen[key] = { want, a, got: a ? index.summary(a, M.now) : null, events: a ? eventsOf(index, a) : [] };
}
/** Compare one fact for every agent and list only the differences, all at once. */
function same(field, pick = (s) => s.got[field], only = () => true) {
  const wrong = {}; let n = 0;
  for (const [key, s] of Object.entries(seen)) {
    if (!only(s.want)) continue;
    n++;
    const got = s.got ? pick(s) : 'NOT FOUND';
    if (!isDeepStrictEqual(got, s.want[field])) wrong[key] = { [field]: got, expected: s.want[field] };
  }
  assert.ok(n > 0, 'nothing compared');
  assert.deepEqual(wrong, {});
}

test('every agent of every layout is found, and nothing else', () => {
  const missing = Object.keys(seen).filter((k) => !seen[k].got);
  assert.deepEqual(missing, []);
  const mains = Object.values(M.sessions).map((s) => s.mainId);
  assert.equal(index.agents.size, Object.keys(M.agents).length + mains.length);
  for (const id of mains) assert.ok(index.agents.has(id), 'main conversation ' + id);
  same('kind');
});
test('status: completed, running, stopped, failed and stalled', () => same('status'));
test('parentId is the real parent (parentAgentId, else the call that started the agent)', () => same('parentId'));
test('internal agents (warm-up, compaction, side questions) are marked', () => same('internal', (s) => s.got.internal));
test('tool calls and tool errors are counted', () => { same('toolCalls'); same('toolErrors'); });
test('tokens = size of the newest request', () => same('tokens', (s) => s.got.tokens.context));
test('thinkingText says whether the log holds the words', () => { same('thinkingBlocks'); same('thinkingText'); });
test('start and end come from the task and the last row, not from copied old rows', () => {
  same('startedAt', undefined, (w) => w.prompt !== null);
  same('endedAt', undefined, (w) => ['completed', 'stopped', 'failed'].includes(w.status));
});
test('name, type, depth and background flag come from the metadata', () => {
  same('description', undefined, (w) => w.description !== null);
  same('type', undefined, (w) => w.type !== null);
  same('background', undefined, (w) => w.description !== null && w.kind === 'agent');
  same('depth');
  for (const [key, s] of Object.entries(seen)) if (!s.want.internal) assert.ok(s.got.description && s.got.description !== s.want.agentId, key + ' has a readable name, not an id');
});
test('the task given to each agent', () => same('prompt', (s) => promptOf(s.events)));
test('the final report of each finished agent', () => {
  same('report', (s) => { const r = finalReport(s.events); return r ? r.text : null; }, (w) => w.status === 'completed');
});

test('workflow run: name, labels, phases and results from the journal', () => {
  const session = index.tree(M.now).projects.flatMap((p) => p.sessions).find((s) => s.id === M.sessions.current.id);
  const flow = session.workflows.find((w) => w.runId === M.sessions.current.flow.runId);
  assert.equal(flow.name, M.sessions.current.flow.name);
  assert.equal(flow.agents.length, 5);
  assert.equal(flow.finished, 2);
  same('workflow', undefined, (w) => w.workflow !== null);
});

test('hidden, redacted and stored thinking stay apart', () => {
  const t = seen['thinking-mixed'].events.filter((e) => e.kind === 'thinking');
  assert.deepEqual(t.map((e) => e.hidden), [false, true, true]);
  assert.equal(t[0].text, 'Short names are easier to read on a phone.');
  assert.equal(t[1].durationMs, 1500);
});

test('Windows: CRLF rows, backslashes, folder name with å and a space', () => {
  const s = seen.windows;
  assert.equal(M.sessions.windows.slug, 'C--Users--sa-Demo-coffee-stock');
  assert.ok(fs.readFileSync(path.join(fx.out, s.want.file), 'utf8').includes('}\r\n'));
  assert.ok(!s.events.some((e) => e.kind === 'error'), 'no unreadable rows');
  assert.equal(s.events.find((e) => e.kind === 'tool_result').text, 'stock.csv\r\nreceipts.txt');
  const project = index.tree(M.now).projects.find((p) => p.slug === M.sessions.windows.slug);
  assert.equal(project.label, M.sessions.windows.cwd);
});

test('a large result that was saved to its own file, and a picture', () => {
  const r = seen.spilled.events.filter((e) => e.kind === 'tool_result');
  assert.equal(r[0].spill.name, 'b0spilled1.txt');
  assert.equal([].concat(r[1].images).length, 1);
});

test('200 KB attachments are listed by name and size, never read into the page', () => {
  const sys = seen.attachments.events.filter((e) => e.subtype === 'attachment');
  assert.ok(sys.filter((e) => e.bytes > 200 * 1024).length >= 2);
  const page = JSON.stringify(Object.values(seen).map((s) => [s.got, s.events]));
  for (const [name, canary] of Object.entries({ ...CANARIES.never, ...CANARIES.notInCopies })) assert.ok(!page.includes(canary), 'found private value: ' + name);
});

test('live: appended rows, a finished half-written row, a new agent and a final report', async () => {
  const live = generate({ out: tempDir(), sets: ['core'] });
  const ix = await open(live.projects);
  const id = (k) => live.manifest.agents[k].id;
  const read = async (k) => { const a = ix.agents.get(id(k)); await ix.ensureScanned(a); return { a, events: eventsOf(ix, a) }; };

  const before = (await read('running')).events.length;
  live.live.append('running', [say('A new row in the log.'), tool('Bash', { command: 'ls' }, 'ok')]);
  const after = (await read('running')).events;
  assert.equal(after.length, before + 3);
  assert.equal(after[before].text, 'A new row in the log.');

  const torn = (await read('torn')).events;
  assert.ok(!torn.some((e) => e.kind === 'error'), 'the half row is left for later, not reported as damaged');
  live.live.completeTorn('torn');
  assert.equal((await read('torn')).events.length, torn.length + 1);

  live.live.finish('running', 'Done at last.');
  const done = await read('running');
  assert.equal(ix.summary(done.a).status, 'completed');
  assert.equal(finalReport(done.events).text, 'Done at last.');

  const added = live.live.addAgent('current', { key: 'newcomer', desc: 'Came in late', prompt: 'Help out at the end.', steps: [say('Here I am.')] });
  ix.rescan();
  assert.equal(ix.summary(ix.agents.get(added.id)).description, 'Came in late');
});

/* ------------------------------------------------ the fixtures themselves */

function hashTree(dir) {
  const h = crypto.createHash('sha256');
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else h.update(path.relative(dir, p).split(path.sep).join('/')).update(fs.readFileSync(p)); } };
  walk(dir);
  return h.digest('hex');
}
test('same `now`, same bytes', () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  const sets = ['core', 'demo', 'xss'];
  assert.equal(hashTree(generate({ out: tempDir(), sets, now }).out), hashTree(generate({ out: tempDir(), sets, now }).out));
});

test('the example conversation for the README reads cleanly', async () => {
  const demo = generate({ out: tempDir(), sets: ['demo'] });
  const ix = await open(demo.projects);
  const shown = ix.session(demo.manifest.sessions.demo.id, demo.manifest.now);
  assert.equal(shown.title, 'Let guests cancel a booking');
  assert.deepEqual(shown.counts, { agents: 12, running: 6, completed: 4, stopped: 1, failed: 1, stalled: 0, internal: 0 });
  assert.equal(shown.agents.filter((x) => x.quietMs > 60_000 && x.status === 'running').length, 2, 'two of them have been quiet for a while');
  assert.equal(shown.agents.filter((x) => x.depth === 2).length, 2, 'one agent has two helpers');
  assert.ok(shown.agents.some((x) => x.thinkingText === 'some'), 'some thinking has words');
  for (const [key, want] of Object.entries(demo.manifest.agents)) {
    const got = ix.summary(ix.agents.get(want.id), demo.manifest.now);
    assert.equal(got.status, want.status, key);
    assert.equal(got.description, want.description, key);
    assert.equal(got.parentId, want.parentId, key);
    assert.ok(got.startedAt < demo.manifest.now && got.lastActivityAt <= demo.manifest.now, key + ' lies in the past');
    const parent = demo.manifest.agents[Object.keys(demo.manifest.agents).find((k) => demo.manifest.agents[k].id === want.parentId)];
    if (parent) assert.ok(got.startedAt > parent.startedAt && got.endedAt < parent.endedAt, key + ' ran while its parent ran');
  }
});

test('the XSS corpus: unique ids, every script payload calls the sink, every payload is planted', async () => {
  const { entries } = JSON.parse(fs.readFileSync(CORPUS_FILE, 'utf8'));
  assert.equal(new Set(entries.map((e) => e.id)).size, entries.length);
  assert.ok(entries.length >= 90);
  for (const e of entries.filter((x) => ['html-script', 'html-event'].includes(x.category))) assert.ok(e.payload.includes('__xss'), e.id);
  const bad = generate({ out: tempDir(), sets: ['xss'] });
  const ix = await open(bad.projects);
  const texts = new Set(eventsOf(ix, ix.agents.get(bad.manifest.agents.xss.id)).filter((e) => e.kind === 'text').map((e) => e.text));
  for (const e of entries.filter((x) => !x.generate)) assert.ok(texts.has(payloadOf(e)), 'not planted: ' + e.id);
  assert.equal(({}).polluted, undefined);
  assert.deepEqual(Object.keys(Object.prototype), []);
});
