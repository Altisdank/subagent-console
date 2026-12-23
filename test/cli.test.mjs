// CLI behaviour: argument errors, port fallback, "already running", graceful shutdown with an open
// stream, --export, and the per-OS pure functions (browser command, default roots).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browserCommand, canOpenBrowser } from '../app/server/open-browser.mjs';
import { candidateRoots, resolveRoots, looksLikeProjectsDir } from '../app/server/roots.mjs';
import { inlineModules } from '../app/server/snapshot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, '..', 'app', 'cli.mjs');
const SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function fixtureRoot() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-cli-'));
  const sub = path.join(base, 'projects', '-work-invented', SID, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const row = (o) => JSON.stringify(o);
  fs.writeFileSync(path.join(base, 'projects', '-work-invented', SID + '.jsonl'), row({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: 'invented main prompt' }, uuid: '00000000-0000-4000-8000-000000000001', timestamp: '2026-06-01T10:00:00.000Z', cwd: '/work/invented' }) + '\n');
  fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), row({ parentUuid: null, isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: 'invented task with password=hunter2hunter2' }, uuid: '00000000-0000-4000-8000-000000000002', timestamp: '2026-06-01T10:00:01.000Z' }) + '\n');
  fs.writeFileSync(path.join(sub, 'agent-a1.meta.json'), row({ description: 'Invented agent', agentType: 'general-purpose', finished: true }));
  return base;
}
const env = { ...process.env, SUBAGENT_CONSOLE_NO_OPEN: '1', HOME: '/nonexistent-home', CLAUDE_CONFIG_DIR: '' };
function start(args) {
  const child = spawn(process.execPath, [BIN, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const ready = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start: ' + out)), 8000);
    const iv = setInterval(() => { const m = /http:\/\/127\.0\.0\.1:(\d+)\/(\S*)/.exec(out); if (m) { clearInterval(iv); clearTimeout(t); resolve({ port: Number(m[1]), url: m[0] }); } }, 20);
    child.on('exit', () => { clearInterval(iv); clearTimeout(t); reject(new Error('exited early: ' + out)); });
  });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return { child, ready, exited, out: () => out };
}
const getJson = (port, p) => new Promise((resolve, reject) => { http.get({ host: '127.0.0.1', port, path: p, agent: false }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b || 'null') })); }).on('error', reject); });

test('argument errors exit with code 2 and print usage; --help and --version exit 0', () => {
  for (const args of [['--port', 'abc'], ['--port', '70000'], ['--lang', 'de'], ['--nope'], ['--root', '/definitely/not/here'], ['--session', '../../x'], ['stray']]) {
    const r = spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /Usage: subagent-console/);
  }
  assert.equal(spawnSync(process.execPath, [BIN, '--help'], { env, encoding: 'utf8' }).status, 0);
  assert.match(spawnSync(process.execPath, [BIN, '--version'], { env, encoding: 'utf8' }).stdout, /^\d+\.\d+\.\d+\n$/);
  const none = spawnSync(process.execPath, [BIN, '--no-open'], { env, encoding: 'utf8' });
  assert.equal(none.status, 1, 'no transcripts anywhere -> exit 1 with a message, not a stack trace');
  assert.match(none.stderr, /--root/);
});

test('port taken by something else -> next free port; SIGINT ends cleanly even with an open stream', async () => {
  const base = fixtureRoot();
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(47480, '127.0.0.1', r));
  const s = start(['--port', '47480', '--no-open', '--root', base, '--lang', 'en']);
  try {
    const { port } = await s.ready;
    assert.ok(port > 47480 && port <= 47500, 'fell back to ' + port);
    assert.match(s.out(), /port 47480 was taken, using/);
    const h = await getJson(port, '/api/health');
    assert.equal(h.json.app, 'subagent-console');
    assert.equal(h.json.counts.agents, 2);
    // hold an SSE stream open, then ask the server to stop
    const stream = http.get({ host: '127.0.0.1', port, path: '/api/stream', agent: false });
    await new Promise((r) => stream.on('response', r));
    const t0 = Date.now();
    s.child.kill('SIGINT');
    const ex = await s.exited;
    assert.equal(ex.code, 0);
    assert.ok(Date.now() - t0 < 1400, 'shutdown took ' + (Date.now() - t0) + ' ms');
    stream.destroy();
  } finally { blocker.close(); s.child.kill('SIGKILL'); }
});

test('second start on the same port finds the first one and exits 0 without starting a server', async () => {
  const base = fixtureRoot();
  const first = start(['--port', '47490', '--no-open', '--root', base]);
  try {
    const { port } = await first.ready;
    const second = spawnSync(process.execPath, [BIN, '--port', String(port), '--no-open', '--root', base, '--lang', 'en'], { env, encoding: 'utf8' });
    assert.equal(second.status, 0);
    assert.match(second.stdout, /already running/);
  } finally { first.child.kill('SIGTERM'); await first.exited; }
});

test('--export writes one self-contained file and redacts by default', () => {
  const base = fixtureRoot();
  const out = path.join(base, 'snap.html');
  const r = spawnSync(process.execPath, [BIN, '--root', base, '--export', out, '--lang', 'en'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const html = fs.readFileSync(out, 'utf8');
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; script-src 'sha256-/);
  assert.ok(html.includes('password=[redacted]') && !html.includes('hunter2hunter2'), 'secrets are masked in snapshots');
  assert.ok(!/src=|href=/.test(html.split('<body>')[0]), 'no external resource in the head');
  const keep = spawnSync(process.execPath, [BIN, '--root', base, '--export', out, '--no-redact'], { env, encoding: 'utf8' });
  assert.equal(keep.status, 0);
  assert.ok(fs.readFileSync(out, 'utf8').includes('hunter2hunter2'));
});

test('browser command per OS (pure function)', () => {
  const url = 'http://127.0.0.1:4317/?t=abcDEF_123-x';
  const w = browserCommand(url, { platform: 'win32', env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } });
  assert.deepEqual([w.cmd, ...w.args], ['C:\\Windows\\system32\\cmd.exe', '/d', '/s', '/c', 'start', '""', url]);
  assert.equal(w.opts.windowsVerbatimArguments, true);
  assert.deepEqual(browserCommand(url, { platform: 'darwin' }).args, [url]);
  assert.equal(browserCommand(url, { platform: 'darwin' }).cmd, 'open');
  assert.equal(browserCommand(url, { platform: 'linux' }).cmd, 'xdg-open');
  assert.equal(browserCommand(url, { platform: 'linux', isWsl: true }).cmd, 'cmd.exe');
  for (const bad of ['http://127.0.0.1:4317/?a=1&b=2', 'http://127.0.0.1:4317/ & calc', 'file:///etc/passwd', 'http://127.0.0.1:4317/?t=%41', 'javascript:alert(1)', 'http://127.0.0.1:4317/"x']) assert.throws(() => browserCommand(bad, { platform: 'win32' }), /refusing/, bad);
  assert.equal(canOpenBrowser({ platform: 'linux', env: {}, isWsl: false }), false, 'no display, no attempt');
  assert.equal(canOpenBrowser({ platform: 'linux', env: { DISPLAY: ':0' }, isWsl: false }), true);
  assert.equal(canOpenBrowser({ platform: 'win32', env: {} }), true);
  assert.equal(canOpenBrowser({ platform: 'win32', env: { CI: '1' } }), false);
});

test('default roots per OS (pure function) and root resolution', () => {
  const win = candidateRoots({ platform: 'win32', home: 'C:\\Users\\tester', env: { APPDATA: 'C:\\Users\\tester\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local' } });
  assert.deepEqual(win.map((c) => c.dir), ['C:\\Users\\tester\\.claude\\projects', 'C:\\Users\\tester\\AppData\\Roaming\\Claude', 'C:\\Users\\tester\\AppData\\Local\\Claude', 'C:\\Users\\tester\\AppData\\Local\\Packages']);
  const mac = candidateRoots({ platform: 'darwin', home: '/Users/tester', env: { CLAUDE_CONFIG_DIR: '/Users/tester/alt' } });
  assert.deepEqual(mac.map((c) => c.dir), ['/Users/tester/alt/projects', '/Users/tester/.claude/projects', '/Users/tester/.config/claude/projects', '/Users/tester/Library/Application Support/Claude']);
  const base = fixtureRoot();
  assert.equal(looksLikeProjectsDir(path.join(base, 'projects')), true);
  assert.equal(looksLikeProjectsDir(base), false);
  // --root may point at the config dir OR at the projects dir; a symlink to the same place is not a second root
  fs.symlinkSync(path.join(base, 'projects'), path.join(base, 'alias'));
  const roots = resolveRoots({ extra: [base, path.join(base, 'projects'), path.join(base, 'alias')], home: '/nonexistent-home', env: {}, probe: false });
  assert.equal(roots.length, 1);
  assert.equal(roots[0].dir, fs.realpathSync(path.join(base, 'projects')));
});

test('inlineModules: strips module syntax, refuses what it cannot handle', () => {
  const out = inlineModules([{ name: 'a.js', code: "export const A = 1;\nexport function f() { return A; }\n" }, { name: 'b.js', code: "import { A, f } from './a.mjs';\nexport { A };\nconsole.log(f());\n" }]);
  assert.ok(!/\b(import|export)\b/.test(out));
  assert.throws(() => inlineModules([{ name: 'x.js', code: "export default 1;\n" }]), /unsupported/);
  assert.throws(() => inlineModules([{ name: 'x.js', code: "const s = '</scr' + 'ipt>'; const t = '</script>';\n" }]), /not allowed/);
});
