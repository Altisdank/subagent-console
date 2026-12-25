// Tests for app/launch.mjs. Run with: node --test test/launch.test.mjs
//
// Most of them copy the launcher into a temp plugin folder beside a tiny stand-in for cli.mjs, so
// they check the launcher's own promises (and that it needs nothing outside its folder): one report
// per run, exit code 0 always, a console that outlives the launcher, a snapshot wherever a console
// cannot be. The last ones run the real cli.mjs on invented logs, then check what ships.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { userKey } from '../app/server/roots.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(REPO, 'app');
const SID = '11111111-2222-4333-8444-555555555555';
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-console-test-')));
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const readJson = (...parts) => JSON.parse(read(...parts));

// The smallest cli.mjs that keeps to the command line the launcher uses.
const STUB_CLI = `
import fs from 'node:fs';
import http from 'node:http';
import { userKey } from './server/roots.mjs';
const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : undefined; };
const args = JSON.stringify(process.argv.slice(2));
const file = arg('export');
if (file) {
  if (process.env.STUB_EXPORT_FAIL) { console.error('stub export told to fail'); process.exit(5); }
  fs.writeFileSync(file, args);
} else {
  if (process.env.STUB_SERVER_FAIL) { console.error('stub server told to fail'); process.exit(7); }
  http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ app: 'subagent-console', version: '9.9.9', user: userKey(), pid: process.pid, args: process.argv.slice(2), cwd: process.cwd() }));
  }).listen(Number(arg('port')), '127.0.0.1');
}
`;

const boxes = [];
let counter = 0;
const used = new Set();
async function freePort() {
  for (;;) {
    const port = 47000 + Math.floor(Math.random() * 1000);
    if (used.has(port)) continue;
    used.add(port);
    const free = await new Promise((resolve) => {
      const probe = net.createServer().once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
}

/** A person's computer in a folder: home, settings, working folder, state, and an installed plugin. */
async function sandbox({ app } = {}) {
  const dir = path.join(scratch, `case-${++counter}`);
  for (const name of ['state', 'cwd', 'home/Downloads', 'claude']) fs.mkdirSync(path.join(dir, name), { recursive: true });
  if (!app) {
    app = path.join(dir, 'plugin copy');
    fs.mkdirSync(app);
    fs.copyFileSync(path.join(APP, 'launch.mjs'), path.join(app, 'launch.mjs'));
    fs.mkdirSync(path.join(app, 'server'));
    for (const file of ['open-browser.mjs', 'roots.mjs']) fs.copyFileSync(path.join(APP, 'server', file), path.join(app, 'server', file));
    fs.mkdirSync(path.join(app, '.claude-plugin'));
    fs.writeFileSync(path.join(app, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '9.9.9' }));
    fs.writeFileSync(path.join(app, 'cli.mjs'), STUB_CLI);
  }
  const user = userKey({ home: path.join(dir, 'home'), env: { CLAUDE_CONFIG_DIR: path.join(dir, 'claude') } });
  const box = { dir, app, user, port: await freePort(), stateFile: path.join(dir, 'state', 'server.json') };
  boxes.push(box);
  return box;
}

function run(box, args, extraEnv = {}) {
  const env = { ...process.env };
  // The tests decide these themselves, whatever kind of session runs them.
  for (const key of ['SUBAGENT_CONSOLE_MODE', 'CLAUDE_CODE_REMOTE', 'SSH_CONNECTION', 'SSH_TTY']) delete env[key];
  const home = path.join(box.dir, 'home');
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    CLAUDE_CONFIG_DIR: path.join(box.dir, 'claude'),
    CLAUDE_CODE_SESSION_ID: SID,
    SUBAGENT_CONSOLE_STATE_DIR: path.join(box.dir, 'state'),
    SUBAGENT_CONSOLE_NO_OPEN: '1',
    ...extraEnv,
  });
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete env[key];
  const port = args.includes('--port') ? [] : ['--port', String(box.port)];
  const result = spawnSync(process.execPath, [path.join(box.app, 'launch.mjs'), ...args, ...port], {
    cwd: path.join(box.dir, 'cwd'), env, encoding: 'utf8', timeout: 60000,
  });
  const fields = {};
  for (const line of result.stdout.split('\n')) {
    const at = line.indexOf(': ');
    if (at > 0) fields[line.slice(0, at)] = line.slice(at + 2);
  }
  assert.equal(result.status, 0, `exit code 0 always; stderr: ${result.stderr}`);
  return { stdout: result.stdout, fields };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const ask = async (port, where = '/api/health') => (await fetch(`http://127.0.0.1:${port}${where}`)).json();

after(() => {
  for (const box of boxes) run(box, ['stop']);
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
});

/* ------------------------------------------------- the console on this computer */

test('open starts a console that outlives the launcher, reuses it, and stop ends it', async () => {
  const box = await sandbox();
  assert.equal(run(box, ['status']).fields.result, 'not-running');

  const first = run(box, ['open']);
  assert.ok(first.stdout.startsWith('SUBAGENT-CONSOLE-RESULT\n'));
  assert.equal(first.fields.result, 'started');
  assert.equal(first.fields.url, `http://127.0.0.1:${box.port}/#list-11111111`);
  const pid = Number(first.fields.pid);
  assert.ok(alive(pid), 'still running after the launcher has exited');
  const health = await ask(box.port);
  assert.deepEqual(health.args, ['--no-open', '--port', String(box.port)]);
  assert.notEqual(health.cwd, box.app, 'does not hold the plugin folder open');

  const second = run(box, ['open']);
  assert.equal(second.fields.result, 'already-running');
  assert.equal(Number(second.fields.pid), pid);

  assert.equal(run(box, ['status']).fields.result, 'running');
  assert.equal(run(box, ['stop']).fields.result, 'stopped');
  assert.equal(run(box, ['status']).fields.result, 'not-running');
  assert.equal(run(box, ['stop']).fields.result, 'not-running');
  assert.equal(fs.existsSync(box.stateFile), false);
});

test('a console from another version or settings folder is replaced, on the same port', async () => {
  const box = await sandbox();
  const manifest = path.join(box.app, '.claude-plugin', 'plugin.json');
  const setVersion = (version) => fs.writeFileSync(manifest, JSON.stringify({ version }));
  setVersion('1.0.0');
  let before = run(box, ['open']).fields.pid;
  const replaced = (args, env) => {
    const now = run(box, ['open', ...args], env).fields;
    assert.equal(now.result, 'started');
    assert.notEqual(now.pid, before);
    assert.equal(now.url, `http://127.0.0.1:${box.port}/#list-11111111`, 'the old one has let go of the port');
    before = now.pid;
  };
  setVersion('1.0.1');
  replaced([]);
  replaced([], { CLAUDE_CONFIG_DIR: path.join(box.dir, 'other') });
});

test('a stale state file does not count as a running console', async () => {
  const box = await sandbox();
  fs.writeFileSync(box.stateFile, JSON.stringify({ app: 'subagent-console', pid: 2 ** 22 + 1, port: box.port }));
  assert.equal(run(box, ['status']).fields.result, 'not-running');
  // A living process with that id that is not the console must never be stopped.
  fs.writeFileSync(box.stateFile, JSON.stringify({ app: 'subagent-console', pid: process.pid, port: box.port }));
  assert.equal(run(box, ['stop']).fields.result, 'not-running');
});

test('stop never ends another program that has got the old process number, whatever holds the port now', async () => {
  const box = await sandbox();
  const victim = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  // the PowerShell mini server gives no process number
  const mini = await foreignServer(box.port, { app: 'subagent-console', mode: 'mini', version: '1.0.0', user: box.user });
  try {
    fs.writeFileSync(box.stateFile, JSON.stringify({ app: 'subagent-console', pid: victim.pid, port: box.port }));
    assert.equal(run(box, ['stop']).fields.result, 'running-elsewhere');
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual([victim.exitCode, victim.signalCode, mini.child.exitCode], [null, null, null]);
  } finally { victim.kill(); await mini.end(); }
});

// Answers from a child process: the launcher runs synchronously, so this process cannot.
async function foreignServer(port, body) {
  const code = `require('http').createServer((q, s) => s.end(${JSON.stringify(JSON.stringify(body))})).listen(${port}, '127.0.0.1', () => console.log('up'))`;
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  return { child, end: () => new Promise((resolve) => { child.once('exit', resolve); child.kill(); }) };
}

test('a console started another way is reused and never stopped', async () => {
  const box = await sandbox();
  const other = await foreignServer(box.port, { app: 'subagent-console', version: '9.9.9', user: box.user });
  try {
    const { fields } = run(box, ['open']);
    assert.equal(fields.result, 'already-running');
    assert.equal(fields.url, `http://127.0.0.1:${box.port}/#list-11111111`);
    assert.equal(run(box, ['stop']).fields.result, 'running-elsewhere');
    assert.equal(other.child.exitCode, null);
  } finally { await other.end(); }
});

test('a port held by another program, or by a console of another version or person or with a code, is left alone', async () => {
  const same = { app: 'subagent-console', version: '9.9.9' };
  for (const body of [{ hello: 'other program' }, { ...same, auth: 'required' }, { ...same, user: 'somebody' }, { ...same, version: '9.9.8', user: 'mine' }]) {
    const box = await sandbox();
    if (body.user === 'mine') body.user = box.user;
    const other = await foreignServer(box.port, body);
    try {
      if (body.user === 'somebody') for (const verb of ['status', 'stop']) assert.equal(run(box, [verb]).fields.result, 'not-running', 'the address of another person\'s console is not handed out');
      const { fields } = run(box, ['open']);
      assert.equal(fields.result, 'started');
      const port = Number(new URL(fields.url).port);
      assert.notEqual(port, box.port);
      assert.equal((await ask(port)).app, 'subagent-console');
      assert.equal(run(box, ['stop']).fields.result, 'stopped');
    } finally { await other.end(); }
  }
});

test('when the console cannot start, open falls back to a snapshot and says why', async () => {
  const box = await sandbox();
  const { fields } = run(box, ['open'], { STUB_SERVER_FAIL: '1' });
  assert.equal(fields.result, 'snapshot');
  assert.match(fields.note, /could not start.*exit code 7.*stub server told to fail/);
  assert.equal(path.dirname(fields.file), path.join(box.dir, 'state'), 'nobody asked for it, so it does not land in Downloads');
});

test('when nothing can be made the report is an error with a way on', async () => {
  const box = await sandbox();
  const { fields } = run(box, ['open'], { STUB_SERVER_FAIL: '1', STUB_EXPORT_FAIL: '1' });
  assert.equal(fields.result, 'error');
  assert.match(fields.error, /exit code 5.*stub export told to fail/);
  assert.match(fields.next, /standalone\.html/);
});

/* ------------------------------------------------------------------- snapshots */

test('in a cloud session open writes a snapshot into a folder git ignores', async () => {
  const box = await sandbox();
  const { fields } = run(box, ['open'], { CLAUDE_CODE_REMOTE: 'true' });
  assert.equal(fields.result, 'snapshot');
  assert.equal(fields.mode, 'cloud');
  assert.equal(fields.browser, undefined);
  const folder = path.join(box.dir, 'cwd', '.subagent-console');
  assert.equal(path.dirname(fields.file), folder);
  assert.equal(read(folder, '.gitignore'), '*\n');
  assert.match(fields.next, /SendUserFile/);
  assert.deepEqual(readJson(fields.file), ['--export', fields.file, '--session', SID]);
});

test('a snapshot asked for on the person\'s own computer goes to their Downloads folder', async () => {
  const box = await sandbox();
  const { fields } = run(box, ['snapshot']);
  assert.equal(fields.result, 'snapshot');
  assert.equal(path.dirname(fields.file), path.join(box.dir, 'home', 'Downloads'));
  assert.match(path.basename(fields.file), /^subagent-console-11111111-\d{8}T\d{6}\.html$/);
});

test('--out, --session and --root are passed on', async () => {
  const box = await sandbox();
  const out = path.join(box.dir, 'chosen', 'snap.html');
  const { fields } = run(box, ['snapshot', '--out', out, '--session', 'abc-1', '--root', 'logs']);
  assert.equal(fields.file, out);
  assert.deepEqual(readJson(out), ['--export', out, '--session', 'abc-1', '--root', path.join(box.dir, 'cwd', 'logs')]);
});

test('a session id that is not a plain id is dropped, never passed on', async () => {
  const box = await sandbox();
  const out = path.join(box.dir, 'snap.html');
  run(box, ['snapshot', '--out', out, '--session', '../../etc/passwd'], { CLAUDE_CODE_SESSION_ID: undefined });
  assert.deepEqual(readJson(out), ['--export', out]);
});

/* --------------------------------------------------------------------- options */

test('an unknown verb or option is an error report, and help is plain text', async () => {
  const box = await sandbox();
  assert.match(run(box, ['frobnicate']).fields.error, /unknown verb/);
  assert.match(run(box, ['constructor']).fields.error, /unknown verb/);
  assert.match(run(box, ['open', '--frobnicate']).fields.error, /--frobnicate/);
  assert.match(run(box, ['--help']).stdout, /default 4477/);
});

test('--json prints the report as one JSON object', async () => {
  const box = await sandbox();
  assert.deepEqual(JSON.parse(run(box, ['status', '--json']).stdout), { result: 'not-running' });
});

/* ---------------------------------------------- the real console, invented logs */

function inventLogs(box) {
  const project = path.join(box.dir, 'claude', 'projects', '-demo-shop');
  const agents = path.join(project, SID, 'subagents');
  fs.mkdirSync(agents, { recursive: true });
  const line = (type, content, extra, i) => JSON.stringify({
    type, sessionId: SID, uuid: `00000000-0000-4000-8000-00000000000${i}`, timestamp: new Date(1750000000000 + i * 1000).toISOString(),
    message: { role: type, content }, ...extra,
  }) + '\n';
  const agent = { isSidechain: true, agentId: 'demo1' };
  fs.writeFileSync(path.join(project, `${SID}.jsonl`), line('user', 'Check the shop', {}, 1));
  fs.writeFileSync(path.join(agents, 'agent-demo1.jsonl'),
    line('user', 'Count the lamps', agent, 2) + line('assistant', [{ type: 'text', text: 'There are seven lamps.' }], agent, 3));
  fs.writeFileSync(path.join(agents, 'agent-demo1.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Lamp counter' }));
}

test('the real console: open serves this session, stop ends it', async () => {
  const box = await sandbox({ app: APP });
  inventLogs(box);
  const { fields } = run(box, ['open']);
  assert.equal(fields.result, 'started', JSON.stringify(fields));
  assert.equal(fields.version, readJson(APP, '.claude-plugin', 'plugin.json').version);
  const tree = JSON.stringify(await ask(Number(new URL(fields.url).port), '/api/tree'));
  assert.ok(tree.includes(SID) && tree.includes('Lamp counter'));
  assert.equal(run(box, ['stop']).fields.result, 'stopped');
  assert.ok(!alive(Number(fields.pid)) || (await ask(box.port).then(() => false, () => true)));
});

test('the real console: a cloud snapshot holds the session\'s subagent', async () => {
  const box = await sandbox({ app: APP });
  inventLogs(box);
  const { fields } = run(box, ['open'], { CLAUDE_CODE_REMOTE: 'true' });
  assert.equal(fields.result, 'snapshot', JSON.stringify(fields));
  const html = read(fields.file);
  assert.ok(html.includes('There are seven lamps.') && html.includes('Lamp counter'));
});

/* ----------------------------------------------------------------- what ships */

test('one version, one name, and manifests that point at files that exist', () => {
  const plugin = readJson(APP, '.claude-plugin', 'plugin.json');
  const pkg = readJson(REPO, 'package.json');
  const market = readJson(REPO, '.claude-plugin', 'marketplace.json');
  assert.equal(pkg.version, plugin.version);
  assert.equal(market.plugins[0].version, undefined, 'plugin.json alone holds the version');
  for (const manifest of [plugin, pkg, market.plugins[0]]) assert.equal(manifest.name, 'subagent-console');
  for (const text of [plugin.description, pkg.description, market.plugins[0].description]) assert.match(text, /^Subagent Console for Claude/);
  assert.ok(fs.existsSync(path.join(REPO, market.plugins[0].source, '.claude-plugin', 'plugin.json')));
  assert.ok(fs.existsSync(path.join(REPO, pkg.bin['subagent-console'])));
  assert.deepEqual(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }), []);
});

test('icon.png is a square PNG of 512 px', () => {
  const png = fs.readFileSync(path.join(APP, '.claude-plugin', 'icon.png'));
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 512]);
});

test('the skill and the commands run the launcher that exists, with verbs it knows', () => {
  const files = ['skills/subagent-console/SKILL.md', ...fs.readdirSync(path.join(APP, 'commands')).map((name) => `commands/${name}`)];
  for (const file of files) {
    const text = read(APP, file);
    assert.match(text, /^---\n/, `${file}: front matter first, no byte-order mark`);
    const paths = [...text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]+)/g)].map((m) => m[1]);
    assert.ok(paths.includes('launch.mjs'), file);
    for (const name of paths) assert.ok(fs.existsSync(path.join(APP, name)), `${file}: ${name}`);
    for (const [, verb] of text.matchAll(/launch\.mjs" ([a-z]+)/g)) assert.ok(['open', 'snapshot', 'status', 'stop'].includes(verb), `${file}: ${verb}`);
    assert.ok(!/!`/.test(text), `${file}: no inline shell`);
  }
});

test('the skill may open the pane without a second question, by the name the mod gives the tool', () => {
  const tool = 'mcp__subagent-console__open_pane';
  const [, allowed] = read(APP, 'skills/subagent-console/SKILL.md').match(/^allowed-tools: (.*)$/m);
  assert.ok(allowed.split(', ').includes(tool));
  assert.ok(read(APP, 'hooks/register.tsx').includes(tool));
});
