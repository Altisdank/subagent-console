#!/usr/bin/env node
// CLI entry. Zero dependencies; Node >= 18.3.
import { parseArgs } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRoots, userKey } from './server/roots.mjs';
import { Index } from './server/index.mjs';
import { createApp, listenWithFallback, staticTable, APP, DEFAULT_PORT } from './server/http.mjs';
import { openBrowser, openWindow, canOpenBrowser } from './server/open-browser.mjs';
import { TEXT as T } from './server/text.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(fs.readFileSync(path.join(HERE, '.claude-plugin', 'plugin.json'), 'utf8'));
const say = (s) => process.stdout.write(s + '\n');
const complain = (s) => process.stderr.write(s + '\n');

function fail(msg) { complain(msg + '\n\n' + T.help(version, DEFAULT_PORT)); process.exit(2); }

let args;
try {
  args = parseArgs({
    allowPositionals: false,
    // No `default:` here on purpose: parseArgs only learned defaults in Node 18.11 (on 18.3.0 they are
    // silently ignored). Defaults are applied by hand below.
    options: {
      port: { type: 'string' }, 'no-open': { type: 'boolean' }, tab: { type: 'boolean' }, lan: { type: 'boolean' },
      root: { type: 'string', multiple: true }, export: { type: 'string' }, session: { type: 'string' },
      redact: { type: 'boolean' }, 'no-redact': { type: 'boolean' }, token: { type: 'boolean' },
      'allow-host': { type: 'string', multiple: true }, 'no-watch': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  }).values;
} catch (e) { fail(T.badOption(e.message)); }
args = { port: String(DEFAULT_PORT), root: [], 'allow-host': [], ...args };
if (args.help) { say(T.help(version, DEFAULT_PORT).trimEnd()); process.exit(0); }
if (args.version) { say(version); process.exit(0); }
const port = /^\d{1,5}$/.test(args.port) ? Number(args.port) : -1;
if (port < 0 || port > 65535) fail(T.badPort);
if (args.session !== undefined && !/^[A-Za-z0-9_-]{1,80}$/.test(args.session)) fail(T.badSession);
for (const h of args['allow-host']) if (!/^[A-Za-z0-9]([A-Za-z0-9.-]{0,250}[A-Za-z0-9])?(:\d{1,5})?$/.test(h)) fail(T.badHost(h));
for (const r of args.root) if (!fs.statSync(r, { throwIfNoEntry: false })?.isDirectory()) fail(T.noFolder(r));

const roots = resolveRoots({ extra: args.root.map((r) => path.resolve(r)) });
// Nothing to save is an error; otherwise the console opens empty and waits for the first logs.
if (!fs.existsSync(roots[0].dir)) { complain(T.none); if (args.export !== undefined) process.exit(1); }

if (args.export !== undefined) {
  const { exportSnapshot } = await import('./server/snapshot.mjs'); // only needed here: the server starts without it
  const index = new Index({ roots, redact: !args['no-redact'], watch: false });
  index.rescan();
  index.readRegistry();
  try {
    if (![...index.sessions.keys()].some((id) => !args.session || id === args.session)) { complain(T.noSession); process.exit(1); }
    const out = await exportSnapshot(index, { file: path.resolve(args.export), session: args.session || null, version });
    say(T.wrote(out.file, Math.round(out.bytes / 1024), out.agents, out.events));
    if (out.limits) say(T.shortened);
  } catch (e) { complain(T.exportFailed(e.message)); process.exit(1); }
  process.exit(0);
}

// Already running on the wanted port? Then just show it (the launcher was double-clicked twice).
// It may be an older one, another person's on the same computer or somebody else's program, and it may
// read other folders or show what this one was asked to hide: start our own then.
function fits(h) {
  return h.version === version && h.user === userKey() && h.mode === 'full' && h.auth === 'none' && (h.redact || !args.redact)
    && Array.isArray(h.roots) && roots.every((r) => h.roots.some((x) => x.label === r.label));
}
function probe(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/api/health', timeout: 600, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; if (body.length > 65536) req.destroy(); });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('close', () => resolve(null));
    req.on('timeout', () => req.destroy());
  });
}
const mayOpen = !args['no-open'] && canOpenBrowser();
const guarded = args.lan || args.token || args['allow-host'].length > 0;
// Consoles that do not fit stand side by side, so ours may be on one of the next ports.
for (let p = port; !guarded && p > 0 && p < 65536; p++) {
  const h = await probe(p);
  if (h?.app !== APP) break;
  if (!fits(h)) continue;
  const url = `http://127.0.0.1:${p}/`;
  say(`${T.already}\n  ${url}`);
  if (mayOpen && (args.tab || !(await openWindow(url)))) await openBrowser(url);
  process.exit(0);
}

const index = new Index({ roots, redact: Boolean(args.redact), watch: !args['no-watch'] });
const app = createApp({
  index, version, lan: Boolean(args.lan), extraHosts: args['allow-host'],
  token: args.token ? crypto.randomBytes(18).toString('base64url') : undefined,
  staticFiles: staticTable({ web: path.join(HERE, 'web'), core: path.join(HERE, 'core') }),
  log: process.env.SUBAGENT_CONSOLE_DEBUG ? (what, e) => complain(`${what}: ${e && e.stack ? e.stack : e}`) : undefined,
});
const actual = await listenWithFallback(app.server, { port, host: args.lan ? '0.0.0.0' : '127.0.0.1' });
app.setPort(actual);
index.start();

const q = app.token ? '?t=' + app.token : '';
const local = `http://127.0.0.1:${actual}/${q}`;
const lines = ['', `  Subagent Console for Claude ${version}`];
if (actual !== port && port !== 0) lines.push(`  ${T.taken(port, actual)}`);
for (const r of roots) lines.push(`  ${T.reading}: ${r.label}`);
lines.push('', `  ${T.open}: ${local}`);
if (args.lan) for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (!i.internal && i.family === 'IPv4') lines.push(`  ${T.phone}: http://${i.address}:${actual}/${q}`);
for (const h of args['allow-host']) lines.push(`  ${h}/${q}`);
const win = mayOpen && !args.tab ? await openWindow(local) : null;
lines.push('', `  ${win && !guarded ? T.stopWithWindow : T.stop}`, '');
say(lines.join('\n'));
if (win) followWindow(win);
else if (mayOpen) openBrowser(local);

// Like any program: close the window and the console is gone. A window that was handed to a browser
// already running ends its process at once, so the open pages have the last word.
function followWindow(child) {
  const born = Date.now();
  let closed = false;
  let seen = false; // has the page been here at all?
  let quiet = 0;
  app.server.on('request', () => { quiet = 0; }); // somebody starts it again just now: wait for that window too
  child.on('exit', (code) => {
    if (code && Date.now() - born < 5000 && !app.streamCount) openBrowser(local); // it did not work: a tab then
    else closed = !guarded; // with an access code others may be using it
  });
  setInterval(() => {
    if (app.streamCount) { seen = true; quiet = 0; } else if (closed && ++quiet >= (seen ? 10 : 120)) shutdown(0);
  }, 500).unref();
}

let closing = false;
function shutdown(code) {
  if (closing) return;
  closing = true;
  index.stop();
  app.closeStreams(); // SSE responses never end by themselves
  app.server.close(() => process.exit(code));
  if (app.server.closeAllConnections) app.server.closeAllConnections(); // Node >= 18.2: drop keep-alive sockets
  setTimeout(() => process.exit(code), 1500).unref(); // never hang on exit
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, () => shutdown(0));
process.on('uncaughtException', (e) => { complain(`${T.crashed} ${e && e.stack ? e.stack : e}`); shutdown(1); });
