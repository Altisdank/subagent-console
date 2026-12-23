// Older on-disk layouts: (1) <project>/agent-<id>.jsonl beside the session files (Claude Code 2.0.x),
// (2) sidechain rows INSIDE the main transcript (1.0.x), plus the current layout next to them.
// Fixture rows use the key order those versions wrote (verified against third-party sample data).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Index } from '../app/server/index.mjs';
import { createApp, listenWithFallback } from '../app/server/http.mjs';

const J = JSON.stringify;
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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-legacy-'));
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
    assert.deepEqual([A.description, A.status, A.toolCalls, A.toolErrors], ['Describe harbour A', 'completed', 1, 0]);
    assert.deepEqual([B.description, B.toolCalls, B.toolErrors], ['Describe harbour B', 1, 1]);
    const ae = await get('/api/agents/' + A.id + '/events');
    assert.deepEqual(ae.events.map((e) => e.kind), ['prompt', 'text', 'tool_call', 'tool_result', 'text'], 'interleaved rows are separated per agent; a row with two blocks gives two events');
    assert.equal(ae.events[1].id + '#1', ae.events[2].id, 'second block of a row gets a #1 suffix');
    assert.equal(ae.events[3].tool, 'Read');
    const be = await get('/api/agents/' + B.id + '/events');
    assert.deepEqual(be.events.map((e) => e.kind), ['prompt', 'tool_call', 'tool_result']);
    assert.equal(be.events[2].ok, false);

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
