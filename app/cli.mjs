#!/usr/bin/env node
// CLI entry (PROTOTYPE). Zero dependencies; Node >= 18.
import { parseArgs } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRoots } from './server/roots.mjs';
import { Index } from './server/index.mjs';
import { createApp, listenWithFallback, APP } from './server/http.mjs';
import { openBrowser, canOpenBrowser } from './server/open-browser.mjs';
import { exportSnapshot } from './server/snapshot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(fs.readFileSync(path.join(HERE, '.claude-plugin', 'plugin.json'), 'utf8'));

const HELP = `subagent-console ${PKG.version}
See every Claude Code subagent and read what it did. Read-only.

Usage: subagent-console [options]

  --port <n>        port to listen on (default 4317; the next free one is used if taken)
  --no-open         do not open the browser
  --lan             also listen on the local network (phone on the same Wi-Fi); adds an access code
  --root <dir>      extra folder to read transcripts from (repeatable)
  --export <file>   write ONE self-contained HTML snapshot and exit (no server)
  --session <id>    with --export: only this session (default: the most recent one)
  --lang sv|en      language of the page (default sv)
  --redact          mask things that look like secrets (always on for --export; --no-redact to keep)
  --token           require the access code on this computer too
  -h, --help        this text
  -v, --version     version
`;

function fail(msg) { process.stderr.write(msg + '\n\n' + HELP); process.exit(2); }

let args;
try {
  args = parseArgs({
    allowPositionals: false,
    // No `default:` here on purpose: parseArgs only learned defaults in Node 18.11 (measured: on
    // 18.3.0 they are silently ignored). Defaults are applied by hand below.
    options: {
      port: { type: 'string' }, 'no-open': { type: 'boolean' }, lan: { type: 'boolean' },
      root: { type: 'string', multiple: true }, export: { type: 'string' }, session: { type: 'string' },
      lang: { type: 'string' }, redact: { type: 'boolean' }, 'no-redact': { type: 'boolean' }, token: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  }).values;
} catch (e) { fail(e.message); }
args = { port: '4317', lang: 'sv', root: [], ...args };
if (args.help) { process.stdout.write(HELP); process.exit(0); }
if (args.version) { process.stdout.write(PKG.version + '\n'); process.exit(0); }
const port = Number(args.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) fail('--port must be a number between 0 and 65535');
if (args.lang !== 'sv' && args.lang !== 'en') fail('--lang must be sv or en');
if (args.session && !/^[A-Za-z0-9_-]{1,80}$/.test(args.session)) fail('--session must be a session id');
for (const r of args.root) if (!fs.existsSync(r)) fail('--root: no such folder: ' + r);

const roots = resolveRoots({ extra: args.root.map((r) => path.resolve(r)) });
const T = args.lang === 'sv'
  ? { none: 'Hittade inga Claude Code-loggar. Ange en mapp med --root <mapp>.', reading: 'Läser från', open: 'Öppna', lan: 'På mobilen (samma wifi)', stop: 'Tryck Ctrl+C för att stänga.', already: 'Subagent Console körs redan – öppnar den.', wrote: 'Sparade', taken: 'var upptagen, använder' }
  : { none: 'No Claude Code transcripts found. Pass a folder with --root <dir>.', reading: 'Reading from', open: 'Open', lan: 'On your phone (same Wi-Fi)', stop: 'Press Ctrl+C to stop.', already: 'Subagent Console is already running - opening it.', wrote: 'Wrote', taken: 'was taken, using' };
if (!roots.length) { process.stderr.write(T.none + '\n'); process.exit(1); }

if (args.export) {
  const index = new Index({ roots, redact: !args['no-redact'], watch: false });
  index.rescan();
  const out = await exportSnapshot(index, { file: path.resolve(args.export), session: args.session || null, lang: args.lang, coreFile: path.join(HERE, 'core', 'normalize.mjs'), version: PKG.version });
  process.stdout.write(`${T.wrote} ${out.file} (${(out.bytes / 1024).toFixed(0)} kB, ${out.agents} agents, ${out.events} events)\n`);
  process.exit(0);
}

// Already running on the preferred port? Then just show it (double-clicking the launcher twice).
function probe(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/api/health', timeout: 400 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (body.length < 4096) body += d; });
      res.on('end', () => { try { resolve(JSON.parse(body).app === APP); } catch { resolve(false); } });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}
if (!args.lan && !args.token && port !== 0 && (await probe(port))) {
  const url = `http://127.0.0.1:${port}/`;
  process.stdout.write(`${T.already}\n  ${url}\n`);
  if (!args['no-open'] && canOpenBrowser()) await openBrowser(url);
  process.exit(0);
}

const index = new Index({ roots, redact: Boolean(args.redact) });
const web = path.join(HERE, 'web');
const app = createApp({
  index, lan: args.lan, lang: args.lang, version: PKG.version,
  token: args.token && !args.lan ? (await import('node:crypto')).randomBytes(18).toString('base64url') : undefined,
  staticFiles: {
    '/': { file: path.join(web, 'index.html'), type: 'text/html; charset=utf-8' },
    '/app.mjs': { file: path.join(web, 'app.mjs'), type: 'text/javascript; charset=utf-8' },
    '/style.css': { file: path.join(web, 'style.css'), type: 'text/css; charset=utf-8' },
    '/core/normalize.mjs': { file: path.join(HERE, 'core', 'normalize.mjs'), type: 'text/javascript; charset=utf-8' },
  },
});
const actual = await listenWithFallback(app.server, { port, host: args.lan ? '0.0.0.0' : '127.0.0.1' });
app.setPort(actual);
index.start();

const q = app.token ? '?t=' + app.token : '';
const local = `http://127.0.0.1:${actual}/${q}`;
process.stdout.write(`\n  Subagent Console ${PKG.version}\n`);
if (actual !== port && port !== 0) process.stdout.write(`  (port ${port} ${T.taken} ${actual})\n`);
for (const r of roots) process.stdout.write(`  ${T.reading}: ${r.label}\n`);
process.stdout.write(`\n  ${T.open}: ${local}\n`);
if (args.lan) for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (!i.internal && i.family === 'IPv4') process.stdout.write(`  ${T.lan}: http://${i.address}:${actual}/${q}\n`);
process.stdout.write(`\n  ${T.stop}\n\n`);
if (!args['no-open'] && canOpenBrowser()) openBrowser(local);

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
process.on('uncaughtException', (e) => { process.stderr.write('Unexpected error: ' + (e && e.stack ? e.stack : e) + '\n'); shutdown(1); });
