// One-file pages: the bundler, the saved copy (snapshot export) and the committed standalone page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Index } from '../app/server/index.mjs';
import { readRows } from '../app/server/scan.mjs';
import { exportSnapshot, fitEvents } from '../app/server/snapshot.mjs';
import { inlineModules, bundleModules, buildPage, safeJson, sha256, WEB_DIR } from '../app/server/bundle.mjs';
import { createSnapshotSource } from '../app/web/sources/snapshot.mjs';
import { isCurrent, renderStandalone } from '../app/scripts/build-standalone.mjs';
import { generate, say, tool, handback, spawn, CANARIES } from './fixtures/gen-fixtures.mjs';

const temp = [];
const tempDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-console-test-')); temp.push(d); return d; };
test.after(() => { for (const d of temp) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });

/* ---------------------------------------------------------------- bundler */

const run = (sources) => { const seen = []; vm.runInNewContext(inlineModules(sources.map(([name, code]) => ({ name, code }))), { log: (...a) => seen.push(...a) }); return seen; };

test('bundler: names never collide, renames, re-exports, namespaces', () => {
  assert.deepEqual(run([
    ['a.mjs', "const secret = 1;\nexport const A = secret, B = [2, 3];\nexport function f() { return 'a' + secret; }\nexport class K { v = 7 }\n"],
    ['b.mjs', "const secret = 9;\nexport { A as fromA, f } from './a.mjs';\nexport * from './a.mjs';\nconst local = secret;\nexport { local as nine };\n"],
    ['main.mjs', "import { fromA, f as g, B, K, nine } from './b.mjs';\nimport * as all from './a.mjs';\nimport './b.mjs';\nconst secret = 'mine';\nlog(fromA, g(), B.join(), new K().v, nine, secret, Object.keys(all).join());\n"],
  ]), [1, 'a1', '2,3', 7, 9, 'mine', 'A,B,f,K']);
});
test('bundler: import cycles work for functions and are refused for values', () => {
  assert.deepEqual(run([
    ['a.mjs', "import { b } from './b.mjs';\nexport function a(n) { return n ? b(n - 1) : 'a'; }\n"],
    ['b.mjs', "import { a } from './a.mjs';\nexport const b = (n) => (n ? a(n - 1) : 'b');\n"],
    ['main.mjs', "import { a } from './a.mjs';\nlog(a(3), a(4));\n"],
  ]), ['b', 'a']);
  assert.throws(() => run([['a.mjs', "import { V } from './b.mjs';\nexport const W = 1;\nlog(V);\n"], ['b.mjs', "import { W } from './a.mjs';\nexport const V = 2;\nlog(W);\n"], ['main.mjs', "import './a.mjs';\n"]]), /is a value in an import cycle/);
});
test('bundler: the words import and export in strings, comments, templates and regular expressions are left alone', () => {
  const code = "// import x from 'y'\n/* export default 1 */\nconst s = `import ${ 'export ' + `${1}` } export`;\nconst r = /[/'\"`]import/g;\nconst d = 8 / 2 / 1; const o = { import: 1, export: 2 };\nlog(s, r.source, d, o.import + o.export);\n";
  assert.deepEqual(run([['main.mjs', code]]), ['import export 1 export', "[/'\"`]import", 4, 3]);
});
test('bundler: refuses what it cannot do right instead of guessing', () => {
  const one = (code) => () => inlineModules([{ name: 'x.mjs', code }]);
  assert.throws(one('export default 1;\n'), /unsupported/);
  assert.throws(one("const m = import('./y.mjs');\n"), /dynamic import/);
  assert.throws(one('log(import.meta.url);\n'), /import\.meta/);
  assert.throws(one('export let n = 0;\nexport function up() { n++; }\n'), /reassigned/);
  assert.throws(one("const t = '</script>';\n"), /not allowed/);
  assert.throws(one("const t = '<!--';\n"), /not allowed/);
  assert.throws(one('const = 1;\n'), /x\.mjs/);
  assert.throws(() => inlineModules([{ name: 'a.mjs', code: 'export const a = 1;\n' }, { name: 'b.mjs', code: "import { nope } from './a.mjs';\n" }]), /no export named "nope"/);
});
test('bundler: JSON in a script element cannot end it, and carries no raw U+FFFD', () => {
  const hostile = { a: '</script><script>x</script>', b: '<!--<script>', c: '\u2028\u2029', d: 'broken \ufffd byte', 'k<': '😀' };
  const text = safeJson(hostile);
  assert.ok(!/[<\u2028\u2029\ufffd]/.test(text));
  assert.deepEqual(JSON.parse(text), hostile);
});
test('bundler: the real web app becomes one page that names no other file', () => {
  const { html, files } = buildPage({ title: 'T & <t>', description: 'D "d"' });
  assert.ok(files.includes('core/normalize.mjs') && files[0] === 'web/app.mjs');
  assert.match(html, /<title>T &#38; &#60;t&#62;<\/title>\n<meta name="claude:search" content="D &#34;d&#34;">/);
  assert.equal((html.match(/<script\b(?![^>]*application\/json)/g) || []).length, 1);
  const markup = html.replace(/<script\b[\s\S]*?<\/script>/g, '').replace(/<style>[\s\S]*?<\/style>/g, '');
  assert.ok(!/\ssrc=/.test(markup) && !/<link(?![^>]*href="data:)/.test(markup), 'nothing is loaded from elsewhere');
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  assert.ok(html.includes(`script-src ${sha256(script)}`), 'the policy pins exactly this script');
  assert.throws(() => bundleModules(path.join(WEB_DIR, 'copy.json') + 'x'), /ENOENT/);
});

/* ------------------------------------------------------------- saved copy */

const open = (projects, redact = true) => new Index({ roots: [{ id: 'r0', dir: projects, label: 'fixtures' }], watch: false, redact }).rescan();
const dataOf = (html) => JSON.parse(/<script type="application\/json" id="sc-data">([\s\S]*?)<\/script>/.exec(html)[1]);
const fx = generate({ out: tempDir(), sets: ['core'] });
const M = fx.manifest;
const SID = M.sessions.current.id;

test('saved copy: a complete session, every agent with the events the server gives', async () => {
  const index = open(fx.projects);
  const { html, bytes, agents, limits, redacted } = await exportSnapshot(index, { session: SID, version: '1.2.3' });
  assert.equal(limits, null);
  assert.equal(redacted, true);
  assert.equal(Buffer.byteLength(html), bytes);
  const data = dataOf(html);
  assert.equal(data.version, '1.2.3');
  const listed = data.tree.projects[0].sessions[0];
  assert.deepEqual(new Set(listed.agents.map((a) => a.id)), new Set(M.sessions.current.agents.map((k) => M.agents[k].id)));
  assert.equal(agents, listed.agents.length + 1);
  const snap = createSnapshotSource(data);
  const a = index.agents.get(M.agents.report.id);
  const kept = readRows(a.path, a.table, 0, a.table.length / 2, { redact: true, calls: a.calls }).filter((e) => e.kind !== 'system');
  const got = (await snap.events(a.key, { limit: 2000 })).events.filter((e) => e.kind !== 'system');
  assert.deepEqual(got.map((e) => [e.id, e.kind, e.at, e.ts]), kept.map((e) => [e.id, e.kind, e.at, e.ts]));
  assert.ok(got.some((e) => e.kind === 'report' && e.text.startsWith(M.agents.report.report.slice(0, 40))));
  assert.equal(listed.counts.agents, listed.agents.length);
  // the folder the session ran in, not the mangled name Claude Code gives its log folder
  assert.equal(data.tree.projects[0].label, '~/coffee-stock');
  const plain = dataOf((await exportSnapshot(open(fx.projects, false), { session: SID, agents: [M.agents.report.agentId] })).html);
  assert.equal(plain.tree.projects[0].label, '/home/demo/coffee-stock', 'also when only some agents are saved');
});

test('saved copy: no private values, no injected context, no U+FFFD, no raw markup', async () => {
  fx.live.append('running', [say('bad bytes \ufffd and <system-reminder>PLANTED-REMINDER</system-reminder> after')]);
  for (const redact of [true, false]) {
    const { html } = await exportSnapshot(open(fx.projects, redact), { session: SID });
    for (const [name, value] of Object.entries({ ...CANARIES.never, ...CANARIES.notInCopies })) assert.ok(!html.includes(value), `${name} (redact ${redact})`);
    assert.ok(!html.includes('PLANTED-REMINDER') && html.includes('after'), 'an injected block inside ordinary text is cut out');
    assert.ok(!html.includes('\ufffd'));
    assert.equal((html.match(/<!--/g) || []).length, 0);
    assert.ok(!/<(?!\/script>)/.test(/id="sc-data">([\s\S]*?<\/script>)/.exec(html)[1]), 'no "<" from the logs inside the data block');
    assert.match(html, /<title>[^<]+<\/title>\n<meta name="claude:search" content="[^"]{20,600}">/);
  }
});

test('saved copy: masks keys, e-mail and the name in home folders; --no-redact keeps them', async () => {
  const planted = ['sk-ant-api03-' + 'Q'.repeat(40), 'anna.berg@mail.example', 'C:\\Users\\Anna Berg\\hemligt\\a.txt', '/home/annaberg/x', 'organizationUuid: 1b2c3d4e-0000-4000-8000-000000000001'];
  fx.live.append('running', [tool('Bash', { command: 'type ' + planted.join(' ; ') }, planted.join('\n'))]);
  const masked = (await exportSnapshot(open(fx.projects, true), { session: SID })).html;
  for (const p of ['QQQQQQQQ', 'anna.berg@', 'Anna Berg', 'annaberg', '1b2c3d4e-0000']) assert.ok(!masked.includes(p), p);
  assert.ok(masked.includes('~\\\\\\\\hemligt') || masked.includes('~\\\\hemligt'), 'the rest of the path is still readable');
  const raw = (await exportSnapshot(open(fx.projects, false), { session: SID, redact: false })).html;
  assert.ok(raw.includes('anna.berg@mail.example') && raw.includes('Anna Berg'));
});

test('saved copy: masks the many shapes of keys, names and account ids, and leaves ordinary code alone', async () => {
  const dir = tempDir();
  const sid = 'dddddddd-0000-4000-8000-000000000003';
  const project = path.join(dir, 'C--Users-Anna-Berg-shop');
  fs.mkdirSync(project);
  const K = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5'; // no real key: put together here, so that no scanner takes it for one
  const org = '5a6b7c8d-1111-4222-8333-444455556666';
  const secrets = [
    ...['sk_live', 'whsec', 'npm', 'hf', 'gsk', 'ntn', 'lin_api', 'shpat'].map((x) => x + '_' + K), 'glpat-' + K, 'GOCSPX-' + K, 'xapp-1-' + K, 'ya29.' + K, 'SG.' + K + '.' + K, '1234567890:AA' + K,
    '-----BEGIN PGP PRIVATE KEY BLOCK-----\n' + K + '\n-----END PGP PRIVATE KEY BLOCK-----', 'https://hooks.slack.com/services/T0/B0/' + K,
    'authorization: bearer ' + K, 'Authorization: token ' + K, 'Set-Cookie: sid=' + K + '; Path=/', 'AccountKey=' + K + '==;Endpoint', 'https://files.example/a?sv=1&sig=' + K,
    `{\\"api_key\\":\\"${K}\\"}`, `DB_PASSWORD="two words ${K}"`, `password: 'a;b,${K}'`, 'mysql --password ' + K, 'curl -u someone:' + K, 'the password is ' + K, 'pwd=' + K,
  ];
  const personal = ['/c/Users/Anna Berg/a', '/mnt/c/Users/Anna/a', 'c:\\users\\anna\\a', 'file:///c%3A/Users/Anna/a', '\\\\wsl$\\Ubuntu\\home\\anna\\a', '"C:\\\\\\\\Users\\\\\\\\Anna\\\\\\\\a"', '/var/home/anna/a',
    '~/.claude/projects/C--Users-Anna-Berg-shop/x.jsonl', 'USERNAME=Anna', 'anna%40mail.example', `CLAUDE_CODE_ORGANIZATION_UUID=${org}`, `ls synced/${org}_${org}`, `plain ${org} plain`];
  const code = ["fetch(u, { credentials: 'same-origin' })", 'date -u +%H:%M:%S', 'tool --password <password>', 'npm_config_user_agent npm_package_json', 'docker run -u 1000:1000 x', 'pass={p.group(1)}', 'left-pad@1.x.y', 'https://site.example/home/welcome', 'tokens: 1234567', 'ls /home /etc'];
  let n = 0;
  const row = (o) => JSON.stringify({ parentUuid: null, isSidechain: false, sessionId: sid, cwd: 'C:\\Users\\Anna Berg\\shop', uuid: 'u' + ++n, timestamp: new Date(1.75e12 + n * 1000).toISOString(), ...o }) + '\n';
  const user = (content) => row({ type: 'user', message: { role: 'user', content } });
  fs.writeFileSync(path.join(project, sid + '.jsonl'), row({ type: 'attachment', attachment: { type: 'credential_org', organizationUuid: org, accountUuid: org } }) + [...secrets, ...personal, ...code].map(user).join(''));
  const { html } = await exportSnapshot(open(dir), { session: sid });
  const data = dataOf(html);
  const texts = data.events[sid + '.main'].map((e) => e.text);
  assert.equal(texts.length, secrets.length + personal.length + code.length);
  assert.deepEqual(texts.slice(0, secrets.length).filter((t) => t.includes(K.slice(0, 12))), []);
  assert.deepEqual(texts.slice(secrets.length, -code.length).filter((t) => /anna|berg|5a6b7c8d/i.test(t)), []);
  assert.deepEqual(texts.slice(-code.length), code);
  assert.ok(!/anna|berg|5a6b7c8d/i.test(JSON.stringify(data)), 'nor in a title, a label or a folder name');
});

test('saved copy: text that is all dots or percent signs does not hold up the export', async () => {
  const dir = tempDir();
  const sid = 'dddddddd-0000-4000-8000-000000000004';
  fs.mkdirSync(path.join(dir, '-work-slow'));
  const row = (content, i) => JSON.stringify({ parentUuid: null, isSidechain: false, sessionId: sid, type: 'user', message: { role: 'user', content }, uuid: 'u' + i, timestamp: new Date(1.75e12 + i * 1000).toISOString() }) + '\n';
  fs.writeFileSync(path.join(dir, '-work-slow', sid + '.jsonl'), Array.from({ length: 24 }, (_, i) => row(['a.', '%2F', 'x@a.', '-home-'][i % 4].repeat(12_000), i)).join(''));
  const t0 = performance.now();
  await exportSnapshot(open(dir), { session: sid });
  assert.ok(performance.now() - t0 < 4000, `took ${Math.round(performance.now() - t0)} ms`);
});

test('saved copy: an agent that only mentions an injected tag keeps its words; cut text says so', async () => {
  const mention = 'The `<system-reminder>` tag is stripped. The rest of the finding stands.';
  fx.live.append('running', [say(mention), tool('Bash', { command: 'head -c 300 log' }, 'first line\n<system-reminder>PLANTED-CUT-REMINDER and no end')]);
  const data = dataOf((await exportSnapshot(open(fx.projects), { session: SID })).html);
  const events = data.events[M.agents.running.id];
  assert.ok(events.some((e) => e.text === mention));
  assert.ok(events.some((e) => e.text === 'first line\n[The rest is left out: context added by Claude Code]'));
  assert.ok(!JSON.stringify(data).includes('PLANTED-CUT-REMINDER'));
});

test('saved copy: only the chosen agents', async () => {
  const { html, agents } = await exportSnapshot(open(fx.projects), { session: SID, agents: [M.agents.report.agentId] });
  const data = dataOf(html);
  assert.equal(agents, 1);
  assert.deepEqual(Object.keys(data.events), [M.agents.report.id]);
  const s = data.tree.projects[0].sessions[0];
  assert.equal(s.main, null);
  assert.deepEqual(s.counts, { ...s.counts, agents: 1, completed: 1 });
  await assert.rejects(exportSnapshot(open(fx.projects), { session: SID, agents: ['nobody'] }), /none of these agents/);
  await assert.rejects(exportSnapshot(open(fx.projects), { session: 'nothing' }), /no session/);
});

test('saved copy: an agent saved alone has the same name and status as in the whole session, in every log layout', async () => {
  const kinds = new Set();
  for (const sid of open(fx.projects).sessions.keys()) {
    const { agents } = dataOf((await exportSnapshot(open(fx.projects), { session: sid })).html).tree.projects[0].sessions[0];
    const oneOfEach = agents.filter((a, i) => agents.findIndex((b) => b.kind === a.kind) === i);
    for (const a of oneOfEach) {
      const [alone] = dataOf((await exportSnapshot(open(fx.projects), { session: sid, agents: [a.id] })).html).tree.projects[0].sessions[0].agents;
      assert.deepEqual([alone.id, alone.description, alone.status], [a.id, a.description, a.status], a.kind);
      kinds.add(a.kind);
    }
  }
  assert.ok(kinds.has('legacy-inline') && kinds.has('legacy-flat') && kinds.has('agent'), [...kinds].join());
});

test('saved copy: agents of 2.1.x that sit inside progress rows of the main conversation keep their steps', async () => {
  const dir = tempDir();
  const sid = 'dddddddd-0000-4000-8000-000000000002';
  fs.mkdirSync(path.join(dir, '-work-old'));
  let n = 0;
  const row = (o) => JSON.stringify({ parentUuid: null, isSidechain: false, sessionId: sid, cwd: '/work/old', uuid: 'u' + ++n, timestamp: new Date(1.75e12 + n * 1000).toISOString(), ...o });
  const wrap = (o) => row({ type: 'progress', parentToolUseID: 'toolu_p', data: { type: 'agent_progress', agentId: 'a7e57ab', prompt: 'Help', message: { uuid: 'w' + n, timestamp: new Date(1.75e12 + n * 1000).toISOString(), ...o } } });
  fs.writeFileSync(path.join(dir, '-work-old', sid + '.jsonl'), [
    row({ type: 'user', message: { role: 'user', content: 'Use a helper' } }),
    wrap({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Help' }] } }),
    wrap({ type: 'assistant', message: { id: 'msg_w', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'Helped.' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } } }),
  ].join('\n') + '\n');
  const data = dataOf((await exportSnapshot(open(dir), { session: sid })).html);
  assert.deepEqual(data.events[sid + '.a7e57ab'].map((e) => [e.kind, e.text]), [['prompt', 'Help'], ['text', 'Helped.']]);
});

test('saved copy: fitting a size limit shortens results, then inputs, then drops the oldest steps', () => {
  const id = (n) => 's.' + n;
  const steps = (n, big, input) => [{ id: 'p', at: 0, kind: 'prompt', text: 'the task' }, ...Array.from({ length: n }, (_, i) => [
    { id: 'c' + i, at: 1000 + i * 10, kind: 'tool_call', callId: 't' + i, tool: 'Write', summary: '', input: { content: 'i'.repeat(input) } },
    { id: 'r' + i, at: 1005 + i * 10, kind: 'tool_result', callId: 't' + i, ok: true, text: 'r'.repeat(big) }]).flat(), { id: 'z', at: 9e6, kind: 'report', text: 'done ' + 'x'.repeat(300) }];
  const size = (events) => Object.values(events).flat().reduce((n, e) => n + JSON.stringify(e).length + 1, 0);

  const plenty = fitEvents({ [id(1)]: steps(10, 100, 100) }, 1e6);
  assert.equal(plenty.limits, null);

  const some = fitEvents({ [id(1)]: steps(10, 10_000, 100) }, 60_000);
  assert.ok(some.limits.resultChars < 10_000 && some.limits.inputChars === null && some.limits.droppedSteps === 0);
  const cutResult = some.events[id(1)].find((e) => e.kind === 'tool_result');
  assert.deepEqual([cutResult.text.length, cutResult.truncated, cutResult.chars], [some.limits.resultChars, true, 10_000]);

  const more = fitEvents({ [id(1)]: steps(10, 10_000, 8000) }, 20_000);
  assert.ok(more.limits.resultChars === 200 && more.limits.inputChars < 4000 && more.limits.droppedSteps === 0);

  const all = { [id(1)]: steps(2000, 300, 300), [id(2)]: steps(20, 300, 300) };
  const least = fitEvents(all, 200_000);
  assert.ok(size(least.events) <= 200_000 && size(least.events) > 150_000, String(size(least.events)));
  assert.deepEqual(Object.keys(least.limits.agents), [id(1)], 'the small agent stays whole');
  const kept = least.events[id(1)];
  assert.deepEqual([kept[0].id, kept[kept.length - 1].id], ['p', 'z'], 'the task and the report stay');
  assert.equal(kept[1].kind, 'tool_call', 'no result without its call');
  assert.equal(kept.length + least.limits.agents[id(1)].dropped, all[id(1)].length);
  assert.equal(least.limits.agents[id(1)].kept, kept.length);

  const text = { [id(1)]: [{ id: 'p', at: 0, kind: 'prompt', text: 'å'.repeat(50_000) }], [id(2)]: [{ id: 'q', at: 0, kind: 'prompt', text: 'ä'.repeat(50_000) }] };
  const tiny = fitEvents(text, 900, { [id(1)]: 5, [id(2)]: 9 });
  assert.ok(size(tiny.events) <= 900 && tiny.limits.textChars === 1000 && tiny.limits.leftOut.length === 2);
});

test('saved copy: maxBytes holds for the whole file and the copy says what is missing', async () => {
  const out = tempDir();
  const big = generate({ out, sets: ['core'] });
  const line = 'Invented line with å, ä, ö and "quotes" < & >\n';
  for (let i = 0; i < 40; i++) big.live.append('running', [tool('Bash', { command: 'echo ' + i, description: 'Run number ' + i }, line.repeat(300))]);
  const file = path.join(out, 'copy.html');
  const free = await exportSnapshot(open(big.projects), { session: SID });
  const maxBytes = Math.round(free.bytes * 0.7);
  const r = await exportSnapshot(open(big.projects), { session: SID, file, maxBytes });
  assert.ok(fs.statSync(file).size === r.bytes && r.bytes <= maxBytes, `${r.bytes} of ${maxBytes}`);
  assert.ok(r.limits.resultChars > 0 && r.limits.maxBytes === maxBytes);
  assert.deepEqual(dataOf(fs.readFileSync(file, 'utf8')).limits, JSON.parse(JSON.stringify(r.limits)));
  await assert.rejects(exportSnapshot(open(big.projects), { session: SID, maxBytes: 1000 }), /maxBytes is too small/);
});

/* ------------------------------------------------------------- standalone */

test('standalone.html is up to date (run: node app/scripts/build-standalone.mjs)', () => {
  assert.ok(isCurrent(), 'app/web/standalone.html does not match the sources: run  node app/scripts/build-standalone.mjs');
  assert.ok(!renderStandalone().html.includes('id="sc-data"'));
});
void handback; void spawn;
