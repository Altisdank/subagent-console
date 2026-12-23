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
import { browserCommand, canOpenBrowser, findAppBrowser, savedPlace, windowArgs, windowDir } from '../app/server/open-browser.mjs';
import { candidateRoots, resolveRoots, looksLikeProjectsDir } from '../app/server/roots.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, '..', 'app', 'cli.mjs');
const SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

const temp = []; // removed when this file is done
test.after(() => { for (const d of temp) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
function fixtureRoot() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-console-test-cli-'));
  temp.push(base);
  const sub = path.join(base, 'projects', '-work-invented', SID, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  const row = (o) => JSON.stringify(o);
  fs.writeFileSync(path.join(base, 'projects', '-work-invented', SID + '.jsonl'), row({ parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: 'invented main prompt' }, uuid: '00000000-0000-4000-8000-000000000001', timestamp: '2026-06-01T10:00:00.000Z', cwd: '/work/invented' }) + '\n');
  fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), row({ parentUuid: null, isSidechain: true, agentId: 'a1', type: 'user', message: { role: 'user', content: 'invented task with password=hunter2hunter2' }, uuid: '00000000-0000-4000-8000-000000000002', timestamp: '2026-06-01T10:00:01.000Z' }) + '\n');
  fs.writeFileSync(path.join(sub, 'agent-a1.meta.json'), row({ description: 'Invented agent', agentType: 'general-purpose', finished: true }));
  return base;
}
const env = { ...process.env, SUBAGENT_CONSOLE_NO_OPEN: '1', HOME: '/nonexistent-home', USERPROFILE: '/nonexistent-home', APPDATA: '', LOCALAPPDATA: '', CLAUDE_CONFIG_DIR: '', LC_ALL: 'C' };
// spawnSync that cannot hang the run if a server starts where none should
const run = (args, extra = {}) => spawnSync(process.execPath, [BIN, ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 20_000 });
function start(args, extra = {}) {
  const child = spawn(process.execPath, [BIN, ...args], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  for (const args of [['--port', 'abc'], ['--port', '70000'], ['--lang', 'en'], ['--nope'], ['--root', '/definitely/not/here'], ['--root', BIN], ['--session', '../../x'], ['--allow-host', 'a/b'], ['--allow-host', 'x y'], ['--port', '-1'], ['stray']]) {
    const r = run(args);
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
  const s = start(['--port', '47480', '--no-open', '--root', base]);
  try {
    const { port } = await s.ready;
    assert.ok(port > 47480 && port <= 47500, 'fell back to ' + port);
    assert.match(s.out(), /Port 47480 was taken, using 474/);
    const h = await getJson(port, '/api/health');
    assert.equal(h.json.app, 'subagent-console');
    assert.equal(h.json.counts.agents, 2);
    // hold an SSE stream open, then ask the server to stop
    const stream = http.get({ host: '127.0.0.1', port, path: '/api/stream', agent: false });
    const cut = () => { /* Windows ends the process on the spot, and the connection with it */ };
    stream.on('error', cut);
    await new Promise((r) => stream.on('response', (res) => { res.on('error', cut); r(); }));
    const t0 = Date.now();
    s.child.kill('SIGINT');
    const ex = await s.exited;
    if (process.platform === 'win32') assert.equal(ex.signal, 'SIGINT'); // no signals there: kill() ends a process on the spot
    else assert.equal(ex.code, 0);
    assert.ok(Date.now() - t0 < 1400, 'shutdown took ' + (Date.now() - t0) + ' ms');
    stream.destroy();
  } finally { blocker.close(); s.child.kill('SIGKILL'); }
});

test('second start on the same port finds the first one and exits 0 without starting a server', async () => {
  const base = fixtureRoot();
  const first = start(['--port', '47490', '--no-open', '--root', base]);
  try {
    const { port } = await first.ready;
    const second = spawnSync(process.execPath, [BIN, '--port', String(port), '--no-open', '--root', base], { env, encoding: 'utf8' });
    assert.equal(second.status, 0);
    assert.match(second.stdout, /already running/);
    assert.equal(run(['--port', String(port), '--no-open', '--root', base]).stdout.includes('already running'), true);
    // the running one shows secrets, or does not read this folder: it is not what was asked for
    const other = fixtureRoot();
    for (const args of [['--root', base, '--redact'], ['--root', other]]) {
      const own = start(['--port', String(port), '--no-open', ...args]);
      try { assert.notEqual((await own.ready).port, port, args.join(' ')); } finally { own.child.kill('SIGTERM'); await own.exited; }
    }
  } finally { first.child.kill('SIGTERM'); await first.exited; }
});

test('something else, or another API version, answers on the port: start our own beside it', async () => {
  const base = fixtureRoot();
  for (const health of [{ app: 'other', apiVersion: 1, mode: 'full' }, { app: 'subagent-console', apiVersion: 99, mode: 'full', auth: 'none', redact: true, roots: [{ label: path.join(fs.realpathSync(base), 'projects') }] }, { app: 'subagent-console', apiVersion: 1, mode: 'mini' }, null]) {
    const fake = http.createServer((req, res) => { if (health) res.end(JSON.stringify(health)); }); // null: never answers
    await new Promise((r) => fake.listen(47494, '127.0.0.1', r));
    const s = start(['--port', '47494', '--no-open', '--root', base]);
    try { assert.notEqual((await s.ready).port, 47494); } finally { s.child.kill('SIGTERM'); await s.exited; fake.closeAllConnections(); await new Promise((r) => fake.close(r)); }
  }
});

test('--no-watch, --allow-host and the text in the window', async () => {
  const base = fixtureRoot();
  const s = start(['--port', '47498', '--no-open', '--root', base, '--no-watch'], { LC_ALL: 'sv_SE.UTF-8' });
  try {
    const { port } = await s.ready;
    const h = (await getJson(port, '/api/health')).json;
    assert.deepEqual([h.watch.mode, h.watch.watchers, h.lang, h.mode, h.auth], ['poll', 0, undefined, 'full', 'none']);
    assert.match(s.out(), /Subagent Console for Claude \d/);
    assert.match(s.out(), /Open: http/, 'English, whatever language the computer has');
    assert.match(await getPage(port), /<html[^>]* lang="en"/);
  } finally { s.child.kill('SIGTERM'); await s.exited; }
  const t = start(['--port', '47499', '--no-open', '--root', base, '--allow-host', 'console.example']);
  try {
    const { port, url } = await t.ready;
    assert.match(url, /\?t=[A-Za-z0-9_-]{20,}$/, 'reachable from outside: only with a code');
    assert.deepEqual(Object.keys((await getJson(port, '/api/health')).json).sort(), ['apiVersion', 'app', 'auth', 'version']);
  } finally { t.child.kill('SIGTERM'); await t.exited; }
});

const getPage = (port) => new Promise((resolve, reject) => { http.get({ host: '127.0.0.1', port, path: '/', agent: false }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve(res.statusCode === 200 ? t : 'status ' + res.statusCode)); }).on('error', reject); });

test('--export writes one self-contained file and redacts by default', () => {
  const base = fixtureRoot();
  const out = path.join(base, 'snap.html');
  const r = spawnSync(process.execPath, [BIN, '--root', base, '--export', out], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const html = fs.readFileSync(out, 'utf8');
  if (process.platform !== 'win32') assert.equal(fs.statSync(out).mode & 0o777, 0o600, 'as private as the logs it was made from');
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; script-src 'sha256-/);
  assert.ok(html.includes('password=[redacted]') && !html.includes('hunter2hunter2'), 'secrets are masked in snapshots');
  assert.ok(!/(?:src|href)="(?!data:)/.test(html.split('<body>')[0]), 'no external resource in the head');
  const keep = spawnSync(process.execPath, [BIN, '--root', base, '--export', out, '--no-redact'], { env, encoding: 'utf8' });
  assert.equal(keep.status, 0);
  assert.ok(fs.readFileSync(out, 'utf8').includes('hunter2hunter2'));
});

test('a window of its own: which browser, which folder, which arguments (pure functions)', () => {
  const win = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local' };
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const find = (platform, e, ...there) => findAppBrowser({ platform, env: e, exists: (f) => there.includes(f) });
  assert.equal(find('win32', win, edge, chrome), edge, 'Edge first: it is on every Windows');
  assert.equal(find('win32', win, chrome), chrome);
  assert.equal(find('win32', win), null);
  assert.equal(find('darwin', { HOME: '/Users/t' }, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  assert.equal(find('linux', { PATH: '/usr/bin:/opt/x' }, '/opt/x/google-chrome'), '/opt/x/google-chrome');
  assert.equal(find('win32', { ...win, SUBAGENT_CONSOLE_BROWSER: 'D:\\b.exe' }, edge), null, 'a named browser is used or none');
  assert.equal(windowDir({ platform: 'win32', env: win, home: 'C:\\Users\\t' }), 'C:\\Users\\t\\AppData\\Local\\subagent-console-window');
  const first = windowArgs('http://127.0.0.1:4477/', '/d', '460,1040,-460,0');
  assert.deepEqual(first.slice(0, 2), ['--app=http://127.0.0.1:4477/', '--user-data-dir=/d']);
  assert.deepEqual(first.slice(-2), ['--window-size=460,1040', '--window-position=-460,0']);
  for (const place of ['', '460', '1,2;x', '460,1040 --evil']) assert.ok(!windowArgs('u', '/d', place).some((a) => a.startsWith('--window-')), place);
});

test('the window opens where it was closed, unless that screen is gone (pure function)', () => {
  const at = (left, top, right, bottom, maximized = false) => JSON.stringify({ browser: { app_window_placement: { 127: { 0: { 0: { '1_/': { left, top, right, bottom, maximized } } } } } } });
  assert.equal(savedPlace(at(300, 50, 920, 750)), '620,700,300,50');
  assert.equal(savedPlace(at(300, 50, 920, 750), '0,0,1920,1080'), '620,700,300,50');
  assert.equal(savedPlace(at(-1200, 0, -700, 900), '-1920,0,3840,1080'), '500,900,-1200,0', 'a screen to the left');
  assert.equal(savedPlace(at(-1200, 0, -700, 900), '0,0,1920,1080'), '', 'that screen is gone');
  assert.equal(savedPlace(at(0, 0, 1920, 1080, true), '0,0,1920,1080'), 'max');
  for (const bad of ['', '{', '{}', at(0, 0, 10, 10), at('a', 0, 900, 900)]) assert.equal(savedPlace(bad), '');
});

test('closing the window stops the console', { skip: process.platform === 'win32' && 'needs a script that runs as a program; test/windows covers it' }, async () => {
  const base = fixtureRoot();
  const fake = path.join(base, 'browser.mjs'); // opens the page's event stream as a page would, then "is closed"
  fs.writeFileSync(fake, `#!${process.execPath}\nimport http from 'node:http';\nconst url = process.argv.find((a) => a.startsWith('--app=')).slice(6);\nhttp.get(new URL('/api/stream', url), { agent: false }, () => setTimeout(() => process.exit(0), 1200));\n`);
  fs.chmodSync(fake, 0o755);
  const s = start(['--port', '47520', '--root', base], { SUBAGENT_CONSOLE_NO_OPEN: '', CI: '', CLAUDE_CODE_REMOTE: '', DISPLAY: ':0', SUBAGENT_CONSOLE_BROWSER: fake, XDG_STATE_HOME: path.join(base, 'state'), HOME: base });
  try {
    await s.ready;
    const ex = await Promise.race([s.exited, new Promise((r) => setTimeout(r, 15_000, null))]);
    assert.ok(ex, 'it stopped by itself');
    assert.equal(ex.code, 0);
    assert.match(s.out(), /stops by itself when you close/);
  } finally { s.child.kill('SIGKILL'); }
});

test('browser command per OS (pure function)', () => {
  const url = 'http://127.0.0.1:4477/?t=abcDEF_123-x';
  const w = browserCommand(url, { platform: 'win32', env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } });
  assert.deepEqual([w.cmd, ...w.args], ['C:\\Windows\\system32\\cmd.exe', '/d', '/s', '/c', 'start', '""', url]);
  assert.equal(w.opts.windowsVerbatimArguments, true);
  assert.deepEqual(browserCommand(url, { platform: 'darwin' }).args, [url]);
  assert.equal(browserCommand(url, { platform: 'darwin' }).cmd, 'open');
  assert.equal(browserCommand(url, { platform: 'linux' }).cmd, 'xdg-open');
  assert.equal(browserCommand(url, { platform: 'linux', isWsl: true }).cmd, 'cmd.exe');
  for (const bad of ['http://127.0.0.1:4477/?a=1&b=2', 'http://127.0.0.1:4477/ & calc', 'file:///etc/passwd', 'http://127.0.0.1:4477/?t=%41', 'javascript:alert(1)', 'http://127.0.0.1:4477/"x']) assert.throws(() => browserCommand(bad, { platform: 'win32' }), /refusing/, bad);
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
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  fs.renameSync(path.join(base, 'projects'), path.join(base, 'moved'));
  fs.mkdirSync(path.join(home, '.claude'));
  fs.renameSync(path.join(base, 'moved'), path.join(home, '.claude', 'projects'));
  assert.equal(resolveRoots({ extra: [home], home: '/nonexistent-home', env: {}, probe: false })[0].dir, fs.realpathSync(path.join(home, '.claude', 'projects')), 'the folder that holds .claude');
});

