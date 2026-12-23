#!/usr/bin/env node
// CLI entry. Zero dependencies; Node >= 18.3.
import { parseArgs } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRoots } from './server/roots.mjs';
import { Index } from './server/index.mjs';
import { createApp, listenWithFallback, staticTable, APP, API_VERSION, DEFAULT_PORT } from './server/http.mjs';
import { openBrowser, canOpenBrowser } from './server/open-browser.mjs';
import { detectLang, TEXT } from './server/text.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(fs.readFileSync(path.join(HERE, '.claude-plugin', 'plugin.json'), 'utf8'));
const say = (s) => process.stdout.write(s + '\n');
const complain = (s) => process.stderr.write(s + '\n');

// The language has to be known before the options are checked: a mistake is explained in it too.
const wished = process.argv.join('\n').match(/\n--lang[=\n](sv|en)(?:\n|$)/);
let T = TEXT[wished ? wished[1] : detectLang()];
function fail(msg) { complain(msg + '\n\n' + T.help(version, DEFAULT_PORT)); process.exit(2); }

let args;
try {
  args = parseArgs({
    allowPositionals: false,
    // No `default:` here on purpose: parseArgs only learned defaults in Node 18.11 (on 18.3.0 they are
    // silently ignored). Defaults are applied by hand below.
    options: {
      port: { type: 'string' }, 'no-open': { type: 'boolean' }, lan: { type: 'boolean' },
      root: { type: 'string', multiple: true }, export: { type: 'string' }, session: { type: 'string' },
      lang: { type: 'string' }, redact: { type: 'boolean' }, 'no-redact': { type: 'boolean' }, token: { type: 'boolean' },
      'allow-host': { type: 'string', multiple: true }, 'no-watch': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  }).values;
} catch (e) { fail(T.badOption(e.message)); }
const pageLang = args.lang || 'sv'; // the text in this window follows the computer, the page only what was asked for
args = { port: String(DEFAULT_PORT), lang: detectLang(), root: [], 'allow-host': [], ...args };
if (args.lang !== 'sv' && args.lang !== 'en') fail(T.badLang);
T = TEXT[args.lang];
if (args.help) { say(T.help(version, DEFAULT_PORT).trimEnd()); process.exit(0); }
if (args.version) { say(version); process.exit(0); }
const port = /^\d{1,5}$/.test(args.port) ? Number(args.port) : -1;
if (port < 0 || port > 65535) fail(T.badPort);
if (args.session !== undefined && !/^[A-Za-z0-9_-]{1,80}$/.test(args.session)) fail(T.badSession);
for (const h of args['allow-host']) if (!/^[A-Za-z0-9]([A-Za-z0-9.-]{0,250}[A-Za-z0-9])?(:\d{1,5})?$/.test(h)) fail(T.badHost(h));
for (const r of args.root) if (!fs.existsSync(r)) fail(T.noFolder(r));

const roots = resolveRoots({ extra: args.root.map((r) => path.resolve(r)) });
if (!roots.length) { complain(T.none); process.exit(1); }

if (args.export !== undefined) {
  const { exportSnapshot } = await import('./server/snapshot.mjs'); // only needed here: the server starts without it
  const index = new Index({ roots, redact: !args['no-redact'], watch: false });
  index.rescan();
  index.readRegistry();
  try {
    if (![...index.sessions.keys()].some((id) => !args.session || id === args.session)) { complain(T.noSession); process.exit(1); }
    const out = await exportSnapshot(index, { file: path.resolve(args.export), session: args.session || null, lang: pageLang, coreFile: path.join(HERE, 'core', 'normalize.mjs'), version });
    say(T.wrote(out.file, Math.round(out.bytes / 1024), out.agents, out.events));
    if (out.limits) say(T.shortened);
  } catch (e) { complain(T.exportFailed(e.message)); process.exit(1); }
  process.exit(0);
}

// Already running on the wanted port? Then just show it (the launcher was double-clicked twice).
// Another version may speak another API, somebody else's program may sit there, and the running one may
// read other folders or show what this one was asked to hide: start our own then.
function fits(h) {
  return h.app === APP && h.apiVersion === API_VERSION && h.mode === 'full' && h.auth === 'none' && (h.redact || !args.redact)
    && Array.isArray(h.roots) && roots.every((r) => h.roots.some((x) => x.label === r.label));
}
function probe(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/api/health', timeout: 600, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; if (body.length > 65536) req.destroy(); });
      res.on('end', () => { try { resolve(fits(JSON.parse(body))); } catch { resolve(false); } });
    });
    req.on('error', () => resolve(false));
    req.on('close', () => resolve(false));
    req.on('timeout', () => req.destroy());
  });
}
const mayOpen = !args['no-open'] && canOpenBrowser();
const guarded = args.lan || args.token || args['allow-host'].length > 0;
if (!guarded && port !== 0 && (await probe(port))) {
  const url = `http://127.0.0.1:${port}/`;
  say(`${T.already}\n  ${url}`);
  if (mayOpen) await openBrowser(url);
  process.exit(0);
}

const index = new Index({ roots, redact: Boolean(args.redact), watch: !args['no-watch'] });
const app = createApp({
  index, version, lang: pageLang, lan: Boolean(args.lan), extraHosts: args['allow-host'],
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
lines.push('', `  ${T.stop}`, '');
say(lines.join('\n'));
if (mayOpen) openBrowser(local);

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
