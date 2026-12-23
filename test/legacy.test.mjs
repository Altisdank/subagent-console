// Older on-disk layouts: (1) <project>/agent-<id>.jsonl beside the session files (Claude Code 2.0.x),
// (2) sidechain rows INSIDE the main transcript (1.0.x), plus the current layout next to them.
// Fixture rows use the key order those versions wrote (verified against third-party sample data).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import * as core from '../app/core/normalize.mjs';
import { Index } from '../app/server/index.mjs';
import { readRows } from '../app/server/scan.mjs';
import { createApp, listenWithFallback } from '../app/server/http.mjs';

const J = JSON.stringify;
const temp = []; // removed when this file is done
test.after(() => { for (const d of temp) fs.rmSync(d, { recursive: true, force: true }); });
function tempDir(name) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-console-test-' + name + '-')); temp.push(d); return d; }
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const ts = () => new Date(1700000000000 + n * 1000).toISOString();
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const common = (sid, side) => ({ isSidechain: side, userType: 'external', cwd: '/work/invented/old', sessionId: sid, version: side === null ? '2.0.28' : '1.0.35' });
// 1.0.x rows: parentUuid,isSidechain,userType,cwd,sessionId,version,[type,]message,[requestId,type,]uuid,timestamp
const oldUser = (sid, side, parent, content, extra = {}) => { const u = uuid(); return [u, J({ parentUuid: parent, ...common(sid, side), type: 'user', message: { role: 'user', content }, uuid: u, timestamp: ts(), ...extra })]; };
const oldAsst = (sid, side, parent, blocks, stop) => { const u = uuid(); return [u, J({ parentUuid: parent, ...common(sid, side), message: { id: 'msg_' + n, type: 'message', role: 'assistant', model: 'claude-old', content: blocks, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 4, output_tokens: 11, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 } }, requestId: 'req_' + n, type: 'assistant', uuid: u, timestamp: ts() })]; };

function fixture() {
  const base = tempDir('legacy');
  const proj = path.join(base, 'projects', '-work-invented-old');
  fs.mkdirSync(proj, { recursive: true });
  // --- session 1: main transcript with TWO interleaved inline sidechains (1.0.x)
  const rows = [];
  let [m1, r] = oldUser(S1, false, null, 'Invented: compare two harbours'); rows.push(r);
  let [m2, r2] = oldAsst(S1, false, m1, [{ type: 'tool_use', id: 'toolu_taskA', name: 'Task', input: { description: 'Harbour A', prompt: 'Describe harbour A', subagent_type: 'general-purpose' } }], 'tool_use'); rows.push(r2);
  let [a1, ra1] = oldUser(S1, true, null, 'Describe harbour A'); rows.push(ra1);
  let [b1, rb1] = oldUser(S1, true, null, 'Describe harbour B'); rows.push(rb1);                      // second sidechain starts
  let [a2, ra2] = oldAsst(S1, true, a1, [{ type: 'text', text: 'Looking at A.' }, { type: 'tool_use', id: 'toolu_a1', name: 'Read', input: { file_path: '/work/invented/a.txt' } }], 'tool_use'); rows.push(ra2); // two blocks in ONE row
  let [b2, rb2] = oldAsst(S1, true, b1, [{ type: 'tool_use', id: 'toolu_b1', name: 'Grep', input: { pattern: 'quay' } }], 'tool_use'); rows.push(rb2);
  let [a3, ra3] = oldUser(S1, true, a2, [{ tool_use_id: 'toolu_a1', type: 'tool_result', content: 'A has nine cranes' }], { toolUseResult: { type: 'text' } }); rows.push(ra3);
  let [b3, rb3] = oldUser(S1, true, b2, [{ tool_use_id: 'toolu_b1', type: 'tool_result', content: 'no quay found', is_error: true }]); rows.push(rb3);
  let [a4, ra4] = oldAsst(S1, true, a3, [{ type: 'text', text: 'Report A: nine cranes.' }], 'end_turn'); rows.push(ra4);
  let [m3, r3] = oldUser(S1, false, m2, [{ tool_use_id: 'toolu_taskA', type: 'tool_result', content: [{ type: 'text', text: 'Report A: nine cranes.' }] }], { toolUseResult: { content: [{ type: 'text', text: 'Report A: nine cranes.' }], totalDurationMs: 4000, totalTokens: 65, totalToolUseCount: 1 } }); rows.push(r3);
  let [m4, r4] = oldAsst(S1, false, m3, [{ type: 'text', text: 'Harbour A has nine cranes.' }], 'end_turn'); rows.push(r4);
  rows.push(J({ type: 'summary', summary: 'Invented summary', leafUuid: m4 }));
  fs.writeFileSync(path.join(proj, S1 + '.jsonl'), rows.join('\n') + '\n');
  // --- session 2: flat agent file beside the session file (2.0.x): ...,gitBranch,agentId,type,message,uuid,timestamp
  const [p1, mr] = oldUser(S2, false, null, 'Invented: count gulls'); fs.writeFileSync(path.join(proj, S2 + '.jsonl'), mr + '\n');
  const fu = uuid();
  const flat = [
    J({ parentUuid: null, isSidechain: true, userType: 'external', cwd: '/work/invented/old', sessionId: S2, version: '2.0.28', gitBranch: 'main', agentId: 'c63fe96c', type: 'user', message: { role: 'user', content: 'Count the gulls on pier 4' }, uuid: fu, timestamp: ts() }),
    J({ parentUuid: fu, isSidechain: true, userType: 'external', cwd: '/work/invented/old', sessionId: S2, version: '2.0.28', gitBranch: 'main', agentId: 'c63fe96c', message: { model: 'claude-old', id: 'msg_flat', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Seventeen gulls.' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 9, output_tokens: 5 } }, requestId: 'req_flat', type: 'assistant', uuid: uuid(), timestamp: ts() }),
  ];
  fs.writeFileSync(path.join(proj, 'agent-c63fe96c.jsonl'), flat.join('\n') + '\n');
  return { base, root: path.join(base, 'projects'), main1: path.join(proj, S1 + '.jsonl'), tips: { a4, b3 } };
}

test('legacy layouts are discovered and read as agents', async () => {
  const fx = fixture();
  const index = new Index({ roots: [{ id: 'r0', dir: fx.root, label: 'legacy' }], watch: false });
  const app = createApp({ index, version: 'test' });
  const port = await listenWithFallback(app.server, { port: 47540 });
  app.setPort(port);
  index.rescan();
  const get = (p) => new Promise((resolve, reject) => { http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve(JSON.parse(b))); }).on('error', reject); });
  try {
    // flat file: session id comes from inside the file
    const flat = index.agents.get(S2 + '.c63fe96c');
    assert.ok(flat, 'flat agent file attached to the session named in its rows');
    assert.equal(flat.kind, 'legacy-flat');
    const fe = await get('/api/agents/' + S2 + '.c63fe96c/events');
    assert.deepEqual(fe.events.map((e) => e.kind), ['prompt', 'text']);
    assert.equal(fe.agent.status, 'completed', 'final text with end_turn = finished (no report tool in old versions)');
    assert.equal(fe.agent.description, 'Count the gulls on pier 4', 'no meta.json: the prompt is the description');

    // inline: scanning the main transcript creates two virtual agents
    const main = await get('/api/sessions/' + S1 + '/events');
    assert.deepEqual(main.events.map((e) => e.kind), ['prompt', 'tool_call', 'tool_result', 'text'], 'sidechain rows are not part of the main thread');
    assert.equal(main.events[1].spawns, 'agent');
    const sess = (await get('/api/sessions/' + S1)).session;
    assert.equal(sess.agents.length, 2);
    const [A, B] = sess.agents;
    assert.equal(A.kind, 'legacy-inline');
    assert.deepEqual([A.description, A.type, A.toolUseId, A.parentId], ['Harbour A', 'general-purpose', 'toolu_taskA', S1 + '.main'], 'the call with the same prompt gives an old agent its name');
    assert.deepEqual([A.status, A.toolCalls, A.toolErrors], ['completed', 1, 0]);
    assert.deepEqual([B.description, B.toolCalls, B.toolErrors], ['Describe harbour B', 1, 1]);
    const ae = await get('/api/agents/' + A.id + '/events');
    assert.deepEqual(ae.events.map((e) => e.kind), ['prompt', 'text', 'tool_call', 'tool_result', 'text'], 'interleaved rows are separated per agent; a row with two blocks gives two events');
    assert.equal(ae.events[1].id + '#1', ae.events[2].id, 'second block of a row gets a #1 suffix');
    assert.equal(ae.events[3].tool, 'Read');
    const be = await get('/api/agents/' + B.id + '/events');
    assert.deepEqual(be.events.map((e) => e.kind), ['prompt', 'tool_call', 'tool_result']);
    assert.equal(be.events[2].ok, false);

    // search says which agent a row inside the main file belongs to, and says it once
    const found = await get('/api/search?q=nine%20cranes&session=' + S1);
    assert.deepEqual(found.hits.map((h) => h.agentId.split('.')[1] === 'main' ? 'main' : h.agentId === A.id ? 'A' : '?').sort(), ['A', 'A', 'main', 'main']);

    // live: a new row for sidechain B appended to the MAIN file reaches B's subscribers
    const vb = index.agents.get(B.id);
    vb.subs = 1;
    const got = [];
    index.on('append', (m) => { if (m.id === B.id) got.push(...m.events); });
    const [, more] = oldAsst(S1, true, fx.tips.b3, [{ type: 'text', text: 'Report B: no quay.' }], 'end_turn');
    fs.appendFileSync(fx.main1, more + '\n');
    index.tick();
    assert.deepEqual(got.map((e) => e.text), ['Report B: no quay.']);
    assert.equal(index.summary(vb).status, 'completed');
  } finally { index.stop(); app.server.close(); app.server.closeAllConnections(); }
});

test('third-party sample data from Claude Code 1.0.24 - 2.1.114 indexes without errors (if present)', async (t) => {
  const dir = '/tmp/claude-0/s/161803121069/scratchpad/vendor/prior-art-ux/claude-code-log/test/test_data/real_projects';
  if (!fs.existsSync(dir)) { t.skip('sample data not available'); return; }
  const index = new Index({ roots: [{ id: 'r0', dir, label: 'samples' }], watch: false });
  index.rescan();
  let rows = 0;
  const kinds = {};
  for (const a of [...index.agents.values()]) { await index.ensureScanned(a); rows += a.table.length / 2; }
  for (const a of index.agents.values()) kinds[a.kind] = (kinds[a.kind] || 0) + 1;
  t.diagnostic(JSON.stringify({ projects: index.projects.size, sessions: index.sessions.size, agents: index.agents.size, kinds, rows }));
  assert.ok(index.agents.size > 50);
  assert.ok(kinds['legacy-flat'] >= 4 && kinds.agent >= 6);
  const tree = index.tree();
  assert.ok(tree.projects.length >= 5);
  for (const a of index.agents.values()) assert.equal(a.stats.bad || 0, 0, a.key);
});

/* ------------------------------------------------------- all other eras */

// Write a tree { 'relative/path': rows[] | object | string } and index it completely.
async function indexed(files, { scan = true } = {}) {
  const root = path.join(tempDir('eras'), 'projects');
  for (const [name, body] of Object.entries(files)) {
    const p = path.join(root, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, Array.isArray(body) ? body.map((r) => (typeof r === 'string' ? r : J(r))).join('\n') + '\n' : typeof body === 'string' ? body : J(body));
  }
  const index = new Index({ roots: [{ id: 'r0', dir: root, label: 'eras' }], watch: false });
  index.rescan();
  for (const a of [...index.agents.values()]) { index.quickLook(a); if (scan) await index.ensureScanned(a); }
  const agent = (id) => { const a = [...index.agents.values()].find((x) => x.agentId === id); return a && index.summary(a); };
  const events = (id) => { const a = [...index.agents.values()].find((x) => x.agentId === id); return readRows(a.path, a.table, 0, a.table.length / 2, { calls: a.calls, inline: Boolean(a.virtualOf) }); };
  return { root, index, agent, events };
}
const main = { parentUuid: null, isSidechain: false, sessionId: S1, cwd: '/work/invented' };
const side = (agentId) => ({ parentUuid: null, isSidechain: true, sessionId: S1, agentId });
const say = (who, content, extra = {}) => ({ ...who, type: 'user', message: { role: 'user', content }, ...extra, uuid: uuid(), timestamp: ts() });
const answer = (who, block, stop = 'tool_use', extra = {}) => ({ ...who, type: 'assistant', message: { id: 'msg_e' + ++n, type: 'message', role: 'assistant', model: 'claude-old', content: [block], stop_reason: stop, usage: { input_tokens: 4, output_tokens: 6 } }, ...extra, uuid: uuid(), timestamp: ts() });
const spawnCall = (who, id, input, name = 'Task') => answer(who, { type: 'tool_use', id, name, input });
const back = (who, id, text, extra = {}, error = false) => say(who, [{ type: 'tool_result', tool_use_id: id, content: text, ...(error ? { is_error: true } : {}) }], extra);
const text = (t) => ({ type: 'text', text: t });

test('2.0.x: warm-up files are internal, real agents are linked through the main conversation', async () => {
  const P = '-work-invented/';
  const x = await indexed({
    [P + S1 + '.jsonl']: [
      say(main, 'Look around'),
      spawnCall(main, 'toolu_x', { description: 'Explore the quay', prompt: 'Explore', subagent_type: 'Explore' }),
      back(main, 'toolu_x', 'All fine', { toolUseResult: { status: 'completed', agentId: 'aaaa1111', prompt: 'Explore', totalTokens: 10, totalDurationMs: 5, totalToolUseCount: 0 } }),
    ],
    [P + 'agent-aaaa1111.jsonl']: [say(side('aaaa1111'), 'Explore'), answer(side('aaaa1111'), text('All fine'), null)],
    [P + 'agent-bbbb2222.jsonl']: [say(side('bbbb2222'), 'Warmup'), answer(side('bbbb2222'), text('Ready.'), null)],
    [P + 'agent-cccc3333.jsonl']: [answer(side('cccc3333'), text("I'm ready to help you explore."), null)],
  });
  const a = x.agent('aaaa1111');
  assert.deepEqual([a.kind, a.internal, a.description, a.type, a.toolUseId], ['legacy-flat', false, 'Explore the quay', 'Explore', 'toolu_x']);
  assert.equal(a.status, 'completed', 'no end marker in its own file, but the call that started it has returned');
  assert.deepEqual([x.agent('bbbb2222').internal, x.agent('cccc3333').internal], [true, true]);
  const s = x.index.session(S1);
  assert.deepEqual([s.counts.agents, s.counts.internal, s.counts.completed], [1, 2, 1], 'internal agents are counted apart');
  assert.equal(core.finalReport(x.events('aaaa1111')), null);
  assert.equal(core.finalReport(x.events('aaaa1111'), { completed: true }).text, 'All fine');
});

test('two inline agents with the same prompt are given to the two calls in order', async () => {
  const x = await indexed({ ['p/' + S1 + '.jsonl']: [
    say(main, 'Ask twice'),
    spawnCall(main, 'toolu_1', { description: 'First', prompt: 'Same words', subagent_type: 'general-purpose' }),
    spawnCall(main, 'toolu_2', { description: 'Second', prompt: 'Same words', subagent_type: 'general-purpose' }),
    say({ ...main, isSidechain: true }, 'Same words'), say({ ...main, isSidechain: true }, 'Same words'),
    back(main, 'toolu_2', 'no', {}, true),
  ] });
  const s = x.index.session(S1);
  assert.deepEqual(s.agents.map((a) => [a.description, a.toolUseId, a.status]), [['First', 'toolu_1', 'stalled'], ['Second', 'toolu_2', 'failed']]);
});

test('2.1.x: subagent rows wrapped in progress rows of the main conversation', async () => {
  const wrap = (o) => ({ ...main, type: 'progress', toolUseID: 'agent_msg', parentToolUseID: 'toolu_p', data: { type: 'agent_progress', agentId: 'a7e57ab', prompt: 'Help', message: o }, uuid: uuid(), timestamp: ts() });
  const inner = (type, message) => ({ type, message, uuid: uuid(), timestamp: ts() });
  const x = await indexed({ ['p/' + S1 + '.jsonl']: [
    say(main, 'Use a helper'), spawnCall(main, 'toolu_p', { description: 'Helper', prompt: 'Help', subagent_type: 'general-purpose' }),
    wrap(inner('user', { role: 'user', content: [text('Help')] })),
    { ...main, type: 'progress', data: { type: 'hook_progress', hookName: 'x' }, uuid: uuid(), timestamp: ts() },
    wrap(inner('assistant', { id: 'msg_w', type: 'message', role: 'assistant', model: 'claude-old', content: [text('Helped.')], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } })),
  ] });
  const a = x.agent('a7e57ab');
  assert.deepEqual([a.kind, a.description, a.status, a.toolUseId], ['legacy-inline', 'Helper', 'completed', 'toolu_p']);
  assert.deepEqual(x.events('a7e57ab').map((e) => [e.kind, e.text]), [['prompt', 'Help'], ['text', 'Helped.']]);
  assert.deepEqual(x.events('main').map((e) => e.kind), ['prompt', 'tool_call'], 'the wrapped rows are not shown in the main conversation');
});

test('nested agents: parentAgentId, else the call that started them; loops and links are harmless', async () => {
  const sub = 'p/' + S1 + '/subagents/';
  const agentFile = (id, ...rows) => [say(side(id), 'Task of ' + id), ...rows];
  const x = await indexed({
    ['p/' + S1 + '.jsonl']: [say(main, 'Start'), spawnCall(main, 'toolu_outer', { description: 'outer', prompt: 'x' }, 'Agent')],
    [sub + 'agent-outer.jsonl']: agentFile('outer', spawnCall(side('outer'), 'toolu_mid', { description: 'mid', prompt: 'y' }, 'Agent'), spawnCall(side('outer'), 'toolu_tail', { description: 'found by text', prompt: 'z' }, 'Agent'),
      back(side('outer'), 'toolu_tail', 'It is done.\nagentId: tail (use SendMessage to continue this agent)\n<usage>x</usage>')),
    [sub + 'agent-outer.meta.json']: { description: 'outer', toolUseId: 'toolu_outer', spawnDepth: 1 },
    [sub + 'agent-mid.jsonl']: agentFile('mid'),
    [sub + 'agent-mid.meta.json']: { description: 'mid', toolUseId: 'toolu_mid' },
    [sub + 'agent-leaf.jsonl']: agentFile('leaf'),
    [sub + 'agent-leaf.meta.json']: { description: 'leaf', parentAgentId: 'mid', spawnDepth: 3 },
    [sub + 'agent-tail.jsonl']: agentFile('tail'),
    [sub + 'agent-loop1.jsonl']: agentFile('loop1'),
    [sub + 'agent-loop1.meta.json']: { parentAgentId: 'loop2' },
    [sub + 'agent-loop2.jsonl']: agentFile('loop2'),
    [sub + 'agent-loop2.meta.json']: { parentAgentId: 'loop1' },
    [sub + 'agent-self.jsonl']: agentFile('self'),
    [sub + 'agent-self.meta.json']: { parentAgentId: 'self' },
    [sub + 'agent-acompact-1.jsonl']: agentFile('acompact-1'),
  });
  const parent = (id) => x.agent(id).parentId.split('.')[1];
  assert.deepEqual(['outer', 'mid', 'leaf', 'tail', 'loop1', 'loop2', 'self'].map(parent), ['main', 'outer', 'mid', 'outer', 'main', 'main', 'main']);
  assert.deepEqual([x.agent('mid').depth, x.agent('leaf').depth, x.agent('tail').description], [2, 3, 'found by text']);
  assert.deepEqual([x.agent('acompact-1').kind, x.agent('acompact-1').internal], ['compaction', true]);
  // a subagents folder that is a link leads outside the logs: not followed
  const other = path.join(x.root, 'p', S2);
  fs.mkdirSync(other);
  fs.symlinkSync(path.join(x.root, 'p', S1, 'subagents'), path.join(other, 'subagents'));
  x.index.rescan();
  assert.equal(x.index.sessions.has(S2), false);
});

test('conversation title: given by the person, else by Claude Code, else the first thing said', async () => {
  const cmd = say(main, '<command-message>review is running</command-message>\n<command-name>/review</command-name>\n<command-args>the quay</command-args>');
  const x = await indexed({
    ['p/' + S1 + '.jsonl']: ['\ufeff' + J(say(main, 'First words')), { type: 'ai-title', aiTitle: 'Båtar i hamnen' }, { type: 'custom-title', customTitle: 'Mina båtar' }, { type: 'ai-title', aiTitle: 'Later' }],
    ['p/' + S2 + '.jsonl']: [cmd, say(main, 'Expanded text of the command', { isMeta: true })],
    'q/33333333-3333-4333-8333-333333333333.jsonl': [say({ ...main, cwd: 'C:\\Users\\Åsa Öberg\\kod' }, '[Continuing from a previous session]\n\nThe summary below was written by Claude.'), say(main, 'Go on')],
  });
  assert.deepEqual([S1, S2, '33333333-3333-4333-8333-333333333333'].map((id) => x.index.session(id).title), ['Mina båtar', '/review the quay', 'Go on']);
  assert.ok(x.index.tree().projects.some((p) => p.label === 'C:\\Users\\Åsa Öberg\\kod'), 'the folder is read from a row, å ä ö included');
});

/* ------------------------------------------------------------- the core */

test('thinking: six states, words only when stored, the signature never leaves', () => {
  const line = (block, extra) => core.normalizeLine(answer(side('a'), block, 'tool_use', extra))[0];
  const sig = 'SIGNATURE'.repeat(1000);
  const cases = [
    ['summary', { thinkingDisplay: 'summarized' }, 'I looked.'], ['highlights', { thinkingDisplay: 'highlights' }, 'Looking'], ['update', { thinkingDisplay: 'updates' }, 'Jag letar.'],
    ['text', {}, 'Hmm.'], ['hidden', { thinkingDisplay: 'omitted' }, ''], ['hidden', { thinkingDisplay: 'updates' }, '  '],
  ];
  for (const [state, extra, words] of cases) {
    for (const full of [false, true]) {
      const [e] = core.normalizeLine(answer(side('a'), { type: 'thinking', thinking: words, signature: sig }, 'tool_use', { ...extra, thinkingDurationMs: 3900 }), { full });
      assert.deepEqual([e.kind, e.state, e.hidden, e.text, e.durationMs], ['thinking', state, state === 'hidden', words.trim(), 3900]);
      assert.ok(!J(e).includes('SIGNATURE'));
    }
  }
  const red = line({ type: 'redacted_thinking', data: 'OPAQUE' });
  assert.deepEqual([red.state, red.hidden, red.text, J(red).includes('OPAQUE')], ['redacted', true, '', false]);
  const guess = line({ type: 'thinking', thinking: '', signature: sig });
  assert.deepEqual([guess.tokensEstimated, guess.tokens > 2000], [true, true], 'no token count in the row: estimated from the length of the signature');
  const stats = (rows) => core.normalizeJsonl(rows.map(J).join('\n')).stats;
  const T = (words, d) => answer(side('a'), { type: 'thinking', thinking: words, signature: 's' }, 'tool_use', { thinkingDisplay: d });
  const word = (rows) => core.agentSummary({ key: 's.a', sessionId: 's', agentId: 'a', kind: 'agent', tier: 2, stats: stats(rows), size: 1, cursor: 1, mtimeMs: 0 }, null, 0).thinkingText;
  assert.deepEqual([word([T('', 'omitted')]), word([T('a', 'summarized')]), word([T('a', 'summarized'), T('', 'summarized')]), word([T('note', 'updates')]), word([say(side('a'), 'x')])], ['none', 'all', 'some', 'none', null], 'a progress note is not a thought');
});

test('who said it: prompts, follow-ups, reports from agents, notifications, reminders, commands', () => {
  const one = (o, ctx) => { const e = core.normalizeLine(o, ctx); assert.equal(e.length, 1, J(o)); return e[0]; };
  const queued = (prompt, origin, extra = {}) => ({ ...main, attachment: { type: 'queued_command', prompt, origin, ...extra }, type: 'attachment', uuid: uuid(), timestamp: ts() });
  const note = '<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>toolu_9</tool-use-id>\n<status>killed</status>\n<summary>Agent "x" was stopped by user</summary>\n</task-notification>';
  const peer = { kind: 'peer', from: 'a1', name: 'general-purpose', handback: true, handbackReportText: 'Found 3 boats.' };
  const pick = (e) => [e.kind, e.subtype || e.from, e.text, Boolean(e.queued)];
  assert.deepEqual(pick(one(say(main, 'Hello'))), ['prompt', 'user', 'Hello', false]);
  assert.deepEqual(pick(one(say(side('a'), 'Hello'))), ['prompt', 'parent', 'Hello', false]);
  assert.deepEqual(pick(one(say(main, note))), ['system', 'task_notification', 'Agent "x" was stopped by user', false]);
  assert.deepEqual(one(say(main, note)).notification, { taskId: 'a1', toolUseId: 'toolu_9', status: 'killed' });
  assert.deepEqual(pick(one(say(main, 'Another Claude session sent a message: ...', { isMeta: true, origin: peer }))), ['system', 'agent_report', 'Found 3 boats.', false]);
  assert.deepEqual(pick(one(queued('raw', peer))), ['system', 'agent_report', 'Found 3 boats.', true]);
  assert.deepEqual(pick(one(queued('Also count gulls', { kind: 'human' }, { commandMode: 'prompt' }))), ['prompt', 'user', 'Also count gulls', true]);
  assert.deepEqual(pick(one(queued([text('Old steering')], undefined, { commandMode: 'prompt' }))), ['prompt', 'user', 'Old steering', true]);
  assert.deepEqual(pick(one(queued('An earlier message', { kind: 'unclassified' }, { isMeta: true, forwardedIntent: {} }))), ['system', 'forwarded', 'An earlier message', true]);
  assert.deepEqual(pick(one(say(main, '<system-reminder>x</system-reminder>', { isMeta: true }))).slice(0, 2), ['system', 'reminder']);
  assert.deepEqual(pick(one(say(main, '<command-name>/model</command-name>\n<command-args>opus</command-args>'))), ['system', 'command', '/model opus', false]);
  assert.deepEqual(pick(one(say(main, '<local-command-stdout>Set</local-command-stdout>'))), ['system', 'command_output', 'Set', false]);
  assert.deepEqual(pick(one(say(main, 'Summary', { isCompactSummary: true }))), ['system', 'compact_summary', 'Summary', false]);
  assert.deepEqual(pick(one(say(main, [text('Base directory: /x')], { isMeta: true, sourceToolUseID: 'toolu_s' }))), ['system', 'skill', 'Base directory: /x', false]);
  const task = one(say(side('a'), '[Workflow harness \u2014 computed task] Header line.\n  Do this:\n    - indented\n\n  End'));
  assert.deepEqual([task.kind, task.text, task.intro], ['prompt', 'Do this:\n  - indented\n\nEnd', '[Workflow harness \u2014 computed task] Header line.']);
  assert.equal(one(answer(main, text('No response requested.'), 'stop_sequence', {}))?.kind, 'text');
});

test('pictures: size and type in the list, the data only in the unclipped row and only for four types', () => {
  const img = (media_type, data = 'iVBORw0KGgo=') => ({ type: 'image', source: { type: 'base64', media_type, data } });
  const o = back(side('a'), 'toolu_i', [text('two pictures'), img('image/png'), img('image/svg+xml'), img('image/webp', 'x"onerror="y'), { type: 'image', source: { type: 'url', url: 'http://example.com/x.png' } }]);
  const [e] = core.normalizeLine(o);
  assert.deepEqual(e.images.map((i) => [i.type, i.ok, 'src' in i]), [['image/png', true, false], ['image/svg+xml', false, false], ['image/webp', true, false], [null, false, false]]);
  assert.ok(!J(e).includes('iVBOR'));
  const [full] = core.normalizeLine(o, { full: true });
  assert.deepEqual(full.images.map((i) => i.src), ['data:image/png;base64,iVBORw0KGgo=', undefined, undefined, undefined], 'text that is not base64 does not become an address');
});

test('redaction: per string, by name, and through colour codes', () => {
  const R = core.redactText;
  assert.equal(R('password: hunter2hunter2'), 'password: [redacted]');
  assert.equal(R('{"api_key": "abcdef123456", "n": 1}'), '{"api_key": "[redacted]", "n": 1}');
  assert.equal(R('x-api-key: abcdef123456'), 'x-api-key: [redacted]');
  assert.equal(R('lösenord=hemligt123'), 'lösenord=[redacted]');
  assert.equal(R('\u001b[32mghp_' + 'a'.repeat(36) + '\u001b[0m end'), '[redacted:github-token] end');
  assert.equal(R('input_tokens: 1234567'), 'input_tokens: 1234567', 'a count is not a secret');
  const call = answer(side('a'), { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo "API_TOKEN=abcdefgh" "x"', nested: [{ password: 'plainwords' }], description: 'say TOKEN=abcdefgh' } });
  const [e] = core.normalizeLine(call, { redact: R });
  assert.deepEqual(e.input, { command: 'echo "API_TOKEN=[redacted]" "x"', nested: [{ password: '[redacted]' }], description: 'say TOKEN=[redacted]' });
  assert.equal(e.summary, 'say TOKEN=[redacted]');
  const [r] = core.normalizeLine(answer(side('a'), { type: 'tool_use', id: 'toolu_2', name: 'StructuredOutput', input: { secret: 'abcdefgh' } }), { redact: R });
  assert.ok(!J(r).includes('abcdefgh'));
  const t0 = performance.now();
  R('A1b2C3'.repeat(200_000));
  R('a-'.repeat(300_000));
  assert.ok(performance.now() - t0 < 2000, 'no pattern goes quadratic on long text');
});

test('usage: placeholders of old versions are replaced, repeated numbers are counted once', () => {
  const row = (out, block) => J({ ...side('a'), type: 'assistant', message: { id: 'msg_same', role: 'assistant', content: [block], stop_reason: null, usage: { input_tokens: 10, output_tokens: out } }, uuid: uuid(), timestamp: ts() });
  const { stats } = core.normalizeJsonl([row(1, text('a')), row(1, { type: 'tool_use', id: 't', name: 'Bash', input: {} }), J(back(side('a'), 't', 'x')), row(250, text('b')), row(250, text('c'))].join('\n'));
  assert.deepEqual([stats.outTokens, stats.contextTokens], [250, 260]);
});

test('phases are read from a workflow script without running it', () => {
  assert.deepEqual(core.phasesFromScript("export const meta = { name: 'x', phases: [ { title: 'It\\'s one', detail: `d` }, { detail: 'no title' }, { title: \"Two\" } ], other: [{ title: 'no' }] }").map((p) => p.title), ["It's one", 'Two']);
  assert.deepEqual(core.phasesFromScript('agent("x")'), []);
});

test('normalize.d.mts names every export, and only those', () => {
  const d = fs.readFileSync(fileURLToPath(new URL('../app/core/normalize.d.mts', import.meta.url)), 'utf8');
  assert.deepEqual([...d.matchAll(/^export declare (?:const|function) (\w+)/gm)].map((m) => m[1]).sort(), Object.keys(core).sort());
});
