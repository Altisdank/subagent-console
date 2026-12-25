// HTTP layer: read-only JSON API + server-sent events + a fixed set of static files.
// node:http only. No write endpoints exist, so there is nothing for CSRF to do; the remaining risks
// (DNS rebinding, cross-origin reads, LAN strangers, path traversal, XSS) are handled below.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { LIMITS, LK, classifyHead, normalizeLine, redactText, parseLine, SENSITIVE_ATTACHMENTS } from '../core/normalize.mjs';
import { userKey } from './roots.mjs';
import { readRows, rowIndexAt, scanRange } from './scan.mjs';

export const API_VERSION = 1;
export const APP = 'subagent-console';
export const DEFAULT_PORT = 4477;
export const MAX_STREAMS = 32; // open live connections; a client that gets none polls instead
const MAX_BUFFERED = 16 << 20; // bytes waiting for a client that does not read (a sleeping phone)

const AGENT_ID_RE = /^[A-Za-z0-9_-]{1,80}\.[A-Za-z0-9_-]{1,80}$/;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const CURSOR_RE = /^(\d{1,6})-(\d{1,15})$/;
const SPILL_RE = /^[A-Za-z0-9_-]{1,120}\.txt$/;

// One policy for every response. No inline script, no remote anything, no framing, and (in
// Chromium-based browsers) Trusted Types turns any innerHTML = "<string>" into a TypeError.
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join('; ');

const BASE_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'X-DNS-Prefetch-Control': 'off', // no name lookups for the links in a log until one is pressed
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cache-Control': 'no-store',
};

const TYPES = { html: 'text/html; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8' };

/**
 * The complete list of files that are ever served, made once at start from fixed folders and names.
 * Request text is only looked up in this table. Links are skipped. Folder -> URL:
 *   web/index.html -> /    web/{app.mjs,...} -> /...    web/ui/*.mjs, web/sources/*.mjs, core/*.mjs
 */
export function staticTable({ web, core }) {
  const table = Object.create(null);
  const add = (url, file, own) => { table[url] = { file, type: TYPES[file.split('.').pop()], ...(own ? { ownPolicy: true } : {}) }; };
  const files = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name); } catch { return []; } };
  const top = files(web);
  for (const name of ['index.html', 'app.mjs', 'style.css', 'tokens.css', 'copy.json', 'standalone.html']) {
    if (top.includes(name)) add('/' + name, path.join(web, name), name === 'standalone.html');
  }
  if (table['/index.html']) table['/'] = table['/index.html'];
  for (const [url, dir] of [['/ui/', path.join(web, 'ui')], ['/sources/', path.join(web, 'sources')], ['/core/', core]]) {
    for (const name of files(dir)) if (/^[A-Za-z0-9][A-Za-z0-9_-]*\.mjs$/.test(name)) add(url + name, path.join(dir, name));
  }
  return table;
}

/** standalone.html carries its script and style inside itself: allow exactly those, by hash. */
function inlinePolicy(html) {
  const hashes = (tag) => {
    const out = [];
    for (const m of html.matchAll(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'gi'))) if (m[1]) out.push("'sha256-" + crypto.createHash('sha256').update(m[1].replace(/\r\n?/g, '\n'), 'utf8').digest('base64') + "'");
    return out.length ? ' ' + out.join(' ') : '';
  };
  return CSP.replace("script-src 'self'", "script-src 'self'" + hashes('script')).replace("style-src 'self'", "style-src 'self'" + hashes('style'));
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (!i.internal && i.family === 'IPv4') out.push(i.address);
  return out;
}

function timingSafeEq(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * createApp({ index, staticFiles, lan, token, version, extraHosts, maxStreams })
 *   staticFiles: see staticTable() - the ONLY files ever served
 *   token: string | null. Required for every request when set. Always set with `lan` and `extraHosts`,
 *          because both let other devices reach this server.
 */
export function createApp(opts) {
  const { index, staticFiles = {}, lan = false, version = '0.0.0', extraHosts = [], maxStreams = MAX_STREAMS } = opts;
  const token = opts.token || (lan || extraHosts.length ? crypto.randomBytes(18).toString('base64url') : null);
  const started = Date.now();
  let port = 0;
  let allowedHosts = new Set();
  let hostsAt = 0;
  const extra = extraHosts.map((h) => String(h).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean);
  let searching = 0;
  const streams = new Set();
  const removedLog = []; // [{rev, id}] for catch-up after a reconnect

  index.setMaxListeners(0); // every open stream listens
  index.on('removed', (m) => { removedLog.push({ rev: m.rev, id: m.id }); if (removedLog.length > 500) removedLog.shift(); });

  function setPort(p) {
    port = p;
    const hosts = ['127.0.0.1', 'localhost', '[::1]'];
    if (lan) for (const a of lanAddresses()) hosts.push(a);
    allowedHosts = new Set(hosts.map((h) => h + ':' + p));
    for (const h of extra) { allowedHosts.add(h); if (!/:\d+$/.test(h)) allowedHosts.add(h + ':' + p); } // behind a tunnel the name comes without our port
    hostsAt = Date.now();
  }
  function hostAllowed(host) {
    if (allowedHosts.has(host)) return true;
    if (lan && Date.now() - hostsAt > 5000) { setPort(port); return allowedHosts.has(host); } // the computer may have joined another network
    return false;
  }

  function send(res, status, headers, body) {
    res.writeHead(status, { ...BASE_HEADERS, ...headers });
    res.end(body);
  }
  function sendText(res, status, text) {
    send(res, status, { 'Content-Type': 'text/plain; charset=utf-8' }, text + '\n');
  }
  function sendJson(req, res, status, obj) {
    const body = Buffer.from(JSON.stringify(obj));
    const h = { 'Content-Type': 'application/json; charset=utf-8', Vary: 'Accept-Encoding' };
    if (body.length > 2048 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      zlib.gzip(body, { level: 4 }, (err, gz) => {
        if (err) { send(res, status, h, body); return; }
        send(res, status, { ...h, 'Content-Encoding': 'gzip' }, gz);
      });
      return;
    }
    send(res, status, h, body);
  }

  /* ----------------------------------------------------------- the guard */

  function guard(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }, 'Method not allowed\n'); return false; }
    // 1. DNS rebinding: the Host header must be one of OUR names. A rebinding page sends its own.
    const host = String(req.headers.host || '').toLowerCase();
    if (!hostAllowed(host)) { sendText(res, 403, 'Forbidden: unexpected Host header'); return false; }
    // 2. Cross-origin: browsers label the request; anything that is not us (or a typed URL) is refused.
    const site = req.headers['sec-fetch-site'];
    const isNav = req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
    if (site && site !== 'same-origin' && site !== 'none' && !(isNav && url.pathname === '/')) { sendText(res, 403, 'Forbidden: cross-site request'); return false; }
    const origin = req.headers.origin;
    if (origin && origin !== 'null' && origin.toLowerCase() !== 'http://' + host && !(origin.toLowerCase() === 'https://' + host && (extra.includes(host)))) { sendText(res, 403, 'Forbidden: cross-origin request'); return false; }
    if (origin === 'null') { sendText(res, 403, 'Forbidden: opaque origin'); return false; }
    // 3. Token (always in LAN mode).
    if (token) {
      const q = url.searchParams.get('t');
      if (q !== null && (url.pathname === '/' || url.pathname === '/index.html')) {
        if (!timingSafeEq(q, token)) { sendText(res, 401, 'Wrong or missing access code. Use the link shown in the terminal window.'); return false; }
        // Move the secret out of the address bar: cookie + redirect. Lax and not Strict: after a press on the
        // link in a mail or chat page, the browser would leave a Strict cookie out of the redirect itself.
        send(res, 302, { Location: '/', 'Set-Cookie': `sc_${port}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` }, '');
        return false;
      }
      const cookie = new RegExp('(?:^|;\\s*)sc_' + port + '=([A-Za-z0-9_-]+)').exec(String(req.headers.cookie || ''));
      const bearer = /^Bearer ([A-Za-z0-9_-]+)$/.exec(String(req.headers.authorization || ''));
      const given = (cookie && cookie[1]) || (bearer && bearer[1]) || '';
      if (!timingSafeEq(given, token)) {
        if (url.pathname === '/api/health') { sendJson(req, res, 200, { app: APP, version, apiVersion: API_VERSION, auth: 'required' }); return false; }
        sendText(res, 401, 'Access code required. Open the link shown in the terminal window.');
        return false;
      }
    }
    return true;
  }

  /* -------------------------------------------------------------- routes */

  function agentById(id) {
    if (!AGENT_ID_RE.test(id)) return null;
    return index.agents.get(id) || null; // a Map lookup: request text never becomes part of a path
  }

  function parseCursor(a, raw) {
    if (raw === null || raw === '' || raw === undefined) return { off: 0, reset: false };
    const m = CURSOR_RE.exec(raw);
    if (!m) return null;
    if (Number(m[1]) !== a.gen) return { off: 0, reset: true };
    const off = Number(m[2]);
    return off > Math.max(a.size, a.cursor) ? { off: 0, reset: true } : { off, reset: false };
  }

  async function agentEvents(req, res, a, q) {
    await index.ensureScanned(a);
    const limit = Math.max(1, Math.min(2000, Number(q.get('limit')) || 400)); // rows per page
    const redact = index.redact || q.get('redact') === '1';
    const rows = a.table.length / 2;
    let i0;
    let i1;
    let reset = false;
    if (q.has('tail') || q.has('before')) {
      // backwards: the newest rows first, then "before=<prev>" for older ones
      i1 = rows;
      if (q.has('before')) {
        const c = parseCursor(a, q.get('before'));
        if (!c) { sendText(res, 400, 'Bad cursor'); return; }
        reset = c.reset;
        if (!c.reset) i1 = rowIndexAt(a.table, c.off);
      }
      const n = Math.max(1, Math.min(2000, Number(q.get('tail')) || limit));
      i0 = Math.max(0, i1 - n);
    } else {
      const c = parseCursor(a, q.get('from'));
      if (!c) { sendText(res, 400, 'Bad cursor'); return; }
      reset = c.reset;
      i0 = rowIndexAt(a.table, c.off); // any offset is fine: we continue with the first row at or after it
      i1 = Math.min(rows, i0 + limit);
    }
    const off = (i) => (i < rows ? a.table[i * 2] : a.cursor);
    let events = readRows(a.path, a.table, i0, i1, { redact, calls: a.calls, inline: Boolean(a.virtualOf) });
    const kinds = q.get('kinds');
    if (kinds) { const set = new Set(kinds.split(',')); events = events.filter((e) => set.has(e.kind)); }
    sendJson(req, res, 200, {
      id: a.key, gen: a.gen, from: a.gen + '-' + off(i0), next: a.gen + '-' + off(i1), prev: i0 > 0 ? a.gen + '-' + off(i0) : null,
      eof: i1 >= rows, reset, rows: i1 - i0, totalRows: rows, events, agent: index.summary(a),
    });
  }

  function agentRow(req, res, a, at, q) {
    // one row, unclipped. `at` must be a row start we recorded ourselves.
    const i = rowIndexAt(a.table, at);
    if (i >= a.table.length / 2 || a.table[i * 2] !== at) { sendText(res, 404, 'No such row'); return; }
    const len = a.table[i * 2 + 1];
    const buf = Buffer.allocUnsafe(len);
    const fd = fs.openSync(a.path, 'r');
    try { fs.readSync(fd, buf, 0, len, at); } finally { fs.closeSync(fd); }
    const o = parseLine(buf.toString('utf8'));
    if (!o) { sendText(res, 409, 'Row changed on disk'); return; }
    if (o.type === 'attachment' && o.attachment && Object.prototype.hasOwnProperty.call(SENSITIVE_ATTACHMENTS, o.attachment.type) && !opts.showSensitive) { sendJson(req, res, 403, { error: 'sensitive', name: o.attachment.type }); return; }
    const redact = index.redact || q.get('redact') === '1';
    sendJson(req, res, 200, { id: a.key, at, events: normalizeLine(o, { at, len, full: true, calls: a.calls, inline: Boolean(a.virtualOf), redact: redact ? redactText : null }) });
  }

  function spill(req, res, sid, name) {
    const s = index.sessions.get(sid);
    if (!s || !SPILL_RE.test(name)) { sendText(res, 404, 'Not found'); return; }
    const dir = path.join(s.dir, 'tool-results');
    try { for (const d of [s.dir, dir]) if (!fs.lstatSync(d).isDirectory()) throw new Error('link'); } catch { sendText(res, 404, 'Not found'); return; }
    const p = path.join(dir, name); // name is [A-Za-z0-9_-]+.txt: it cannot contain a separator or ".."
    let st;
    try { st = fs.lstatSync(p); } catch { sendText(res, 404, 'Not found'); return; }
    if (!st.isFile()) { sendText(res, 404, 'Not found'); return; } // lstat: a symlink is not a file
    const max = 2 * 1024 * 1024;
    const fd = fs.openSync(p, 'r');
    const buf = Buffer.allocUnsafe(Math.min(st.size, max));
    try { fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
    let text = buf.toString('utf8');
    if (index.redact) text = redactText(text);
    sendJson(req, res, 200, { name, bytes: st.size, truncated: st.size > max, text });
  }

  // A row of a main transcript may belong to an agent that lives inside it (old versions).
  function rowOwner(a, off) {
    if (a.inline) for (const v of a.inline.values()) { const i = rowIndexAt(v.table, off); if (v.table[i * 2] === off) return v; }
    return a;
  }

  async function search(req, res, q) {
    const needleRaw = String(q.get('q') || '');
    if (needleRaw.length < 2 || needleRaw.length > 200) { sendJson(req, res, 400, { error: 'q must be 2-200 characters' }); return; }
    const needle = needleRaw.toLowerCase();
    const limit = Math.max(1, Math.min(200, Number(q.get('limit')) || 50));
    const budgetMs = 3000;
    let slice = 8 << 20;
    const t0 = performance.now();
    const sid = q.get('session');
    let agents;
    if (sid) {
      const s = SESSION_ID_RE.test(sid) ? index.sessions.get(sid) : null;
      if (!s) { sendJson(req, res, 404, { error: 'unknown session' }); return; }
      agents = [...s.agents].map((k) => index.agents.get(k)).filter(Boolean);
    } else agents = [...index.agents.values()];
    agents = agents.filter((a) => !a.virtualOf).sort((x, y) => y.mtimeMs - x.mtimeMs);
    // Raw pre-filter: the needle as it appears inside JSON text (quotes/backslashes/newlines escaped).
    const esc = JSON.stringify(needle).slice(1, -1);
    const ascii = /^[\x20-\x7e]*$/.test(esc);
    const re = ascii ? new RegExp(esc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
    const hits = [];
    let scanned = 0;
    let truncated = false;
    let gone = false;
    res.on('close', () => { gone = true; });
    outer: for (const a of agents) {
      await new Promise((r) => setImmediate(r)); // other requests and live updates go in between
      if (gone) return; // the person typed on: nobody waits for this answer
      let fd;
      try { fd = fs.openSync(a.path, 'r'); } catch { continue; }
      try {
        const size = fs.fstatSync(fd).size;
        const look = (buf, s, e, off) => {
          if (truncated) return;
          scanned += e - s;
          const k = classifyHead(buf.latin1Slice(s, Math.min(e, s + LIMITS.headWindow)));
          if (k.sure && ((k.lk === LK.ATTACHMENT && k.attType !== 'queued_command') || (k.lk === LK.BOOKKEEPING && !a.inline))) return; // injected context is not searched
          const raw = ascii ? buf.latin1Slice(s, e) : buf.utf8Slice(s, e).toLowerCase();
          if (ascii ? !re.test(raw) : raw.indexOf(esc) === -1) return;
          const o = parseLine(buf.utf8Slice(s, e));
          if (!o) return;
          const owner = o.isSidechain === true || o.type === 'progress' ? rowOwner(a, off) : a;
          for (const ev of normalizeLine(o, { at: off, len: e - s, inline: owner !== a, redact: index.redact ? redactText : null, full: true })) {
            const hay = ev.kind === 'tool_call' ? JSON.stringify(ev.input) : typeof ev.text === 'string' ? ev.text : '';
            const i = hay.toLowerCase().indexOf(needle);
            if (i === -1) continue;
            hits.push({ agentId: owner.key, sessionId: a.sessionId, eventId: ev.id, at: off, kind: ev.kind, ts: ev.ts, tool: ev.tool || null,
              before: hay.slice(Math.max(0, i - 60), i), match: hay.slice(i, i + needle.length), after: hay.slice(i + needle.length, i + needle.length + 120) });
            if (hits.length >= limit) { truncated = true; return; }
          }
        };
        for (let pos = 0; pos < size && !truncated;) {
          const to = Math.min(size, pos + slice);
          const next = scanRange(fd, pos, to, (...row) => { try { look(...row); } catch { /* one row that cannot be read does not spoil the search */ } }, index.scanState);
          if (performance.now() - t0 > budgetMs) truncated = true;
          if (to === size) break;
          if (next === pos) slice *= 2; // a single row larger than a slice
          pos = next;
          await new Promise((r) => setImmediate(r));
          if (gone) return;
        }
      } finally { fs.closeSync(fd); }
      if (truncated) break outer;
    }
    sendJson(req, res, 200, { q: needleRaw, scope: sid ? 'session' : 'all', tookMs: +(performance.now() - t0).toFixed(1), scannedBytes: scanned, truncated, hits });
  }

  /* ----------------------------------------------------------------- SSE */

  function stream(req, res, q) {
    res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    if (req.method === 'HEAD') { res.end(); return; }
    const subs = new Map(); // agent key -> agent, once the client has everything up to a.cursor
    const st = { res, subs, pendingAgents: new Map(), timer: null, alive: true };
    const write = (event, data, id) => { if (!st.alive) return; if (res.writableLength > MAX_BUFFERED) { st.close(); return; } res.write((id !== undefined ? 'id: ' + id + '\n' : '') + 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); };
    let timers = [];
    const close = () => {
      if (!st.alive) return;
      st.alive = false;
      for (const t of timers) clearInterval(t);
      timers = [];
      if (st.timer) clearTimeout(st.timer);
      index.off('agent', onAgent); index.off('append', onAppend); index.off('reset', onReset); index.off('removed', onRemoved); index.off('resync', onResync);
      for (const a of subs.values()) a.subs = Math.max(0, a.subs - 1);
      streams.delete(st);
    };
    st.close = () => { close(); try { res.end(); } catch { /* ignore */ } };
    streams.add(st);
    req.on('close', close);
    res.on('error', close);
    res.write('retry: 2000\n\n');
    write('hello', { rev: index.rev, serverTime: Date.now(), apiVersion: API_VERSION }, index.rev);

    // state-based catch-up: everything that changed since the client's last revision
    const since = Number(q.get('rev') || req.headers['last-event-id'] || -1);
    if (since >= 0 && since < index.rev) {
      if (removedLog.length && removedLog[0].rev > since + 1 && index.counters.removed > removedLog.length) write('resync', { rev: index.rev });
      else {
        for (const r of removedLog) if (r.rev > since) write('removed', { rev: r.rev, id: r.id, sessionId: r.id.split('.')[0] });
        for (const a of index.agents.values()) if (a.changedRev > since) write('agent', { rev: a.changedRev, agent: index.summary(a) });
      }
    }

    // listen first: following an agent may itself bring news about it
    index.on('agent', onAgent); index.on('append', onAppend); index.on('reset', onReset); index.on('removed', onRemoved); index.on('resync', onResync);
    // subscriptions: ?agent=<id>&from=<cursor> (repeatable, same order)
    const ids = q.getAll('agent');
    const froms = q.getAll('from');
    ids.slice(0, 8).forEach((id, i) => {
      const a = agentById(id);
      if (a && !ids.slice(0, i).includes(id)) follow(a, froms[i] || null).catch(() => { /* the file went away: `removed` follows */ });
    });
    // Send what the client has not seen yet, in portions; then live rows continue from a.cursor.
    async function follow(a, from) {
      await index.ensureScanned(a);
      const c = parseCursor(a, from) || { off: 0, reset: true };
      let gen = a.gen;
      let off = c.off;
      if (c.reset) write('reset', { id: a.key, gen });
      while (st.alive) {
        if (a.gen !== gen) { gen = a.gen; off = 0; write('reset', { id: a.key, gen }); }
        const rows = a.table.length / 2;
        const i0 = rowIndexAt(a.table, off);
        const i1 = Math.min(rows, i0 + 1000);
        const next = i1 < rows ? a.table[i1 * 2] : a.cursor;
        if (i0 < i1) write('append', { id: a.key, gen, next: gen + '-' + next, events: readRows(a.path, a.table, i0, i1, { redact: index.redact, calls: a.calls, inline: Boolean(a.virtualOf) }), backlog: true });
        // rows the page had not seen may have changed the agent's status before this stream was listening
        if (i0 < i1) onAgent({ rev: a.changedRev, agent: index.summary(a) });
        off = next;
        while (st.alive && res.writableLength > 1 << 20) await new Promise((r) => setTimeout(r, 20)); // let a slow reader catch up
        if (i1 >= rows && a.gen === gen && a.table.length / 2 === rows && a.cursor === next) { if (st.alive) { a.subs++; subs.set(a.key, a); } return; } // same turn as the check: nothing can fall in between
        await new Promise((r) => setImmediate(r));
      }
    }

    // at most one summary per agent per flush
    function onAgent(m) {
      st.pendingAgents.set(m.agent.id, m);
      if (!st.timer) st.timer = setTimeout(() => { st.timer = null; for (const x of st.pendingAgents.values()) write('agent', x, x.rev); st.pendingAgents.clear(); }, 250);
    }
    function onAppend(m) { if (subs.has(m.id)) write('append', m); }
    function onReset(m) { if (subs.has(m.id)) write('reset', m); }
    function onRemoved(m) { st.pendingAgents.delete(m.id); subs.delete(m.id); write('removed', m, m.rev); }
    function onResync(m) { write('resync', m, m.rev); }
    timers.push(setInterval(() => { if (st.alive) res.write(': ping\n\n'); }, 15000));
  }

  /* -------------------------------------------------------------- router */

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { sendText(res, 400, 'Bad request'); return; }
    if (!guard(req, res, url)) return;
    const p = url.pathname;
    const q = url.searchParams;

    const file = staticFiles[p];
    if (file) {
      fs.readFile(file.file, (err, data) => {
        if (err) { sendText(res, 500, 'Missing file'); return; }
        const h = { 'Content-Type': file.type };
        if (file.ownPolicy) h['Content-Security-Policy'] = inlinePolicy(data.toString('utf8'));
        send(res, 200, h, req.method === 'HEAD' ? '' : data);
      });
      return;
    }
    if (p === '/favicon.ico') { send(res, 204, {}, ''); return; } // browsers ask for it by themselves
    if (!p.startsWith('/api/')) { sendText(res, 404, 'Not found'); return; }

    if (p === '/api/health') {
      const mu = process.memoryUsage();
      let running = 0;
      const now = Date.now();
      for (const a of index.agents.values()) if (a.kind !== 'main' && !index.isInternal(a) && index.status(a, now) === 'running') running++;
      sendJson(req, res, 200, {
        app: APP, version, apiVersion: API_VERSION, mode: 'full', user: userKey(), pid: process.pid, uptimeSec: Math.round((Date.now() - started) / 1000), readOnly: true,
        lan, auth: token ? 'ok' : 'none', redact: index.redact,
        roots: index.roots.map((r) => ({ id: r.id, label: r.label, why: r.why || null })),
        counts: { projects: index.projects.size, sessions: index.sessions.size, agents: index.agents.size, running },
        watch: { mode: index.watchMode, watchers: index.watchers.length, errors: index.watchErrors, events: index.counters.watchEvents },
        poll: { tickMs: index.t.tickMs, ticks: index.counters.ticks, stats: index.counters.stats, bytesScanned: index.counters.bytesScanned, pending: index.pending.length },
        streams: streams.size, maxStreams, memory: { rssMb: Math.round(mu.rss / 1048576), heapMb: Math.round(mu.heapUsed / 1048576) }, rev: index.rev,
      });
      return;
    }
    if (p === '/api/tree') {
      const tree = index.tree();
      const mode = q.get('agents') || 'recent';
      if (mode !== 'all') {
        // keep the payload small: agents only for sessions active in the last 24 h (and always the 3 newest)
        const cutoff = Date.now() - 24 * 3600_000;
        let kept = 0;
        const all = [];
        for (const pr of tree.projects) for (const s of pr.sessions) all.push(s);
        all.sort((x, y) => y.lastActivityAt - x.lastActivityAt);
        for (const s of all) { if (mode === 'recent' && (kept < 3 || s.lastActivityAt >= cutoff)) { kept++; s.agentsIncluded = true; } else { s.agents = null; s.agentsIncluded = false; } }
      }
      sendJson(req, res, 200, tree);
      return;
    }
    if (p === '/api/search') {
      if (searching >= 4) { send(res, 503, { 'Retry-After': '1', 'Content-Type': 'text/plain; charset=utf-8' }, 'Busy\n'); return; }
      searching++;
      try { await search(req, res, q); } finally { searching--; }
      return;
    }
    if (p === '/api/stream') {
      if (streams.size >= maxStreams) { send(res, 503, { 'Retry-After': '10', 'Content-Type': 'text/plain; charset=utf-8' }, 'Too many open pages\n'); return; }
      stream(req, res, q);
      return;
    }

    let m = /^\/api\/agents\/([^/]+)(?:\/(events|rows)(?:\/(\d{1,15}))?)?$/.exec(p);
    if (m) {
      const a = agentById(m[1]);
      if (!a) { sendJson(req, res, 404, { error: 'unknown agent' }); return; }
      if (!m[2]) { await index.ensureScanned(a); sendJson(req, res, 200, { agent: index.summary(a) }); return; }
      if (m[2] === 'events' && !m[3]) { await agentEvents(req, res, a, q); return; }
      if (m[2] === 'rows' && m[3]) { await index.ensureScanned(a); agentRow(req, res, a, Number(m[3]), q); return; }
      sendText(res, 404, 'Not found');
      return;
    }
    m = /^\/api\/sessions\/([^/]+)(?:\/(events|tool-results)(?:\/([^/]+))?)?$/.exec(p);
    if (m) {
      const sid = m[1];
      const s = SESSION_ID_RE.test(sid) ? index.sessions.get(sid) : null;
      if (!s) { sendJson(req, res, 404, { error: 'unknown session' }); return; }
      if (!m[2]) {
        // The main transcript says who started whom, so it is read first; the agents follow in the background.
        const main = index.agents.get(sid + '.main');
        if (main && main.size - main.cursor <= 32 << 20) await index.ensureScanned(main);
        index.warmUp(sid);
        const pr = index.projects.get(s.projectId);
        const session = index.session(sid);
        if (!session || !pr) { sendJson(req, res, 404, { error: 'unknown session' }); return; }
        sendJson(req, res, 200, { project: { id: pr.id, label: index.projectLabel(pr) }, session });
        return;
      }
      if (m[2] === 'events' && !m[3]) {
        const a = index.agents.get(sid + '.main');
        if (!a) { sendJson(req, res, 404, { error: 'session has no main transcript' }); return; }
        await agentEvents(req, res, a, q);
        return;
      }
      if (m[2] === 'tool-results' && m[3]) { spill(req, res, sid, m[3]); return; }
    }
    sendText(res, 404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      const busy = e && (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES' || e.code === 'EMFILE'); // Windows: antivirus or sync holds the file
      try { sendText(res, e && e.code === 'ENOENT' ? 404 : busy ? 503 : 500, e && e.code === 'ENOENT' ? 'Not found' : busy ? 'File is busy, try again' : 'Internal error'); } catch { /* headers sent */ }
      if (opts.log) opts.log('error', e);
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.maxHeadersCount = 64;

  return {
    server, token, setPort,
    closeStreams() { for (const s of [...streams]) s.close(); },
    get streamCount() { return streams.size; },
  };
}

/** Listen with fallback: preferred port, then the next `tries` ports, then any free port. */
export function listenWithFallback(server, { port = DEFAULT_PORT, host = '127.0.0.1', tries = 20 } = {}) {
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const tryPort = (p) => {
      const onError = (e) => {
        server.off('listening', onListening);
        if (e.code === 'EADDRINUSE' || e.code === 'EACCES') {
          attempt++;
          tryPort(attempt <= tries ? port + attempt : 0);
        } else reject(e);
      };
      const onListening = () => { server.off('error', onError); resolve(server.address().port); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen({ port: p, host, exclusive: true });
    };
    tryPort(port);
  });
}
