// Data source that needs no Node server: the browser reads the transcripts itself (core/indexer.mjs).
// Three ways in:
//   folderSourceFromDrop(dataTransfer)   a dropped .claude folder; keeps itself up to date
//   folderSourceFromInput(fileList)      <input type="file" webkitdirectory>; a copy from that moment
//   createMiniBackend({ base })          the PowerShell mini server, which only lists files and sends bytes
//
// What Chrome and Edge allow for a folder like C:\Users\<name>\.claude (tested with Chromium 159):
//                         page on http(s)://      page opened from disk (file://)
//   drop                  works, stays live       refused (EncodingError), see canReadDrops()
//   folder input          works, a copy           works, a copy
//   showDirectoryPicker   refused                 refused
import { createIndexer, pool } from '../../core/indexer.mjs';
import { SourceError, parseCursor, callHandler } from './common.mjs';

export { SourceError };

const CODES = new Set(['offline', 'not-found', 'unreadable', 'no-logs', 'too-big']);
function asSourceError(e) {
  if (e instanceof SourceError) return e;
  const name = String((e && e.name) || '');
  const text = String((e && e.message) || e);
  const code = e && CODES.has(e.code) ? e.code
    : name === 'NotFoundError' || e?.code === 'ENOENT' ? 'not-found'
      : name === 'RangeError' || /allocation|string length|out of memory/i.test(text) ? 'too-big' : 'unreadable';
  return new SourceError(code, text, e);
}
const guarded = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw asSourceError(e); } };

/* ------------------------------------------------------------ the source */

export function createFolderSource({ backend, redact = false, pollMs = 1000, fullMs = 10_000, tuning } = {}) {
  const index = createIndexer(backend, { redact, tuning });
  const live = backend.live !== false;
  const subs = new Set(); // { agentId, gen, off, busy, again, handler }
  const changed = new Set(); // agents whose summary has to be sent
  let treeChanged = false;
  let flushTimer = null;
  let pollTimer = null;
  let running = false;
  let failures = 0;
  let lastFull = 0;
  let fullEvery = fullMs;
  let closed = false;

  const tell = (m) => { for (const s of [...subs]) callHandler(s.handler, m); };
  function flush() {
    flushTimer = null;
    if (treeChanged) { treeChanged = false; tell({ type: 'tree' }); }
    const ids = [...changed];
    changed.clear();
    for (const id of ids) { const agent = index.summary(id); if (agent) tell({ type: 'agent', agent }); }
  }
  index.on((m) => {
    if (m.type === 'removed') { changed.delete(m.id); tell(m); return; }
    if (m.type === 'agent') { changed.add(m.id); for (const s of subs) if (s.agentId === m.id) pump(s); }
    if (m.type === 'tree') treeChanged = true;
    if (!flushTimer && subs.size) flushTimer = setTimeout(flush, 150);
  });

  // Everything after the subscriber's own cursor, in order and once.
  async function pump(sub) {
    if (sub.busy) { sub.again = true; return; }
    sub.busy = true;
    try {
      do {
        sub.again = false;
        for (;;) {
          const r = await index.events(sub.agentId, { from: sub.gen + '-' + sub.off, limit: 2000 });
          if (!subs.has(sub)) return;
          if (r.reset || r.gen !== sub.gen) callHandler(sub.handler, { type: 'reset', id: sub.agentId });
          sub.gen = r.gen;
          sub.off = parseCursor(r.next).off;
          if (r.events.length) callHandler(sub.handler, { type: 'append', id: sub.agentId, events: r.events, next: r.next });
          if (r.eof) break;
        }
      } while (sub.again);
    } catch { /* gone or locked: 'removed' or the next change follows */ } finally { sub.busy = false; }
  }

  async function poll() {
    pollTimer = null;
    if (running || closed || !subs.size) return;
    running = true;
    const t0 = Date.now();
    let wait = pollMs;
    try {
      await index.ready();
      if (!lastFull) lastFull = Date.now();
      const full = Date.now() - lastFull >= fullEvery;
      const scope = full ? null : index.hotSessions([...subs].map((s) => s.agentId).filter(Boolean));
      if (full || scope.length) await index.refresh(scope);
      index.noticeSilence();
      const took = Date.now() - t0;
      if (full) { lastFull = Date.now(); fullEvery = Math.max(fullMs, took * 20); }
      else wait = Math.max(pollMs, Math.min(10_000, took * 4)); // a slow disk is not asked more often than it can answer
      if (failures) { failures = 0; tell({ type: 'connection', state: 'live' }); }
    } catch {
      failures++;
      wait = Math.min(15_000, 1000 * 2 ** (failures - 1));
      tell({ type: 'connection', state: failures > 3 ? 'offline' : 'reconnecting', retryInMs: wait });
    }
    running = false;
    if (!closed && subs.size) pollTimer = setTimeout(poll, wait);
  }

  return {
    kind: 'folder', live, savedAt: live ? null : Date.now(), label: backend.label || null,
    caps: { search: true, rawRow: true },
    ready: guarded(async () => { await index.ready(); return index.size; }),
    tree: guarded(() => index.tree()),
    session: guarded((sessionId) => index.session(sessionId)),
    events: guarded((agentId, o) => index.events(agentId, o)),
    row: guarded((agentId, at) => index.row(agentId, Number(at))),
    toolResult: guarded((sessionId, name) => index.toolResult(sessionId, name)),
    search: guarded((q, o) => index.search(q, o)),
    subscribe({ agentId = null, from = null } = {}, handler) {
      const c = parseCursor(from) || { gen: 0, off: 0 };
      const sub = { agentId, gen: c.gen, off: c.off, busy: false, again: false, handler };
      if (closed) return () => {};
      subs.add(sub);
      if (live) Promise.resolve().then(() => { if (subs.has(sub) && !failures) callHandler(handler, { type: 'connection', state: 'live' }); });
      if (agentId) pump(sub);
      if (live && !pollTimer && !running) pollTimer = setTimeout(poll, Math.min(pollMs, 250));
      return () => { subs.delete(sub); if (!subs.size) { clearTimeout(pollTimer); pollTimer = null; clearTimeout(flushTimer); flushTimer = null; } };
    },
    close() { closed = true; subs.clear(); clearTimeout(pollTimer); clearTimeout(flushTimer); index.close(); },
  };
}

/* ------------------------------------------------- 1. a dropped folder */

// The entries of a drop stay usable after the event, and hand out a new File each time they are asked.
const fileOf = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));
const childDir = (dir, name) => new Promise((resolve) => dir.getDirectory(name, {}, resolve, () => resolve(null)));
const childFile = (dir, name) => new Promise((resolve) => dir.getFile(name, {}, resolve, () => resolve(null)));
function readAll(dir) {
  return new Promise((resolve, reject) => {
    const reader = dir.createReader();
    const all = [];
    (function next() { reader.readEntries((batch) => { if (!batch.length) resolve(all); else { all.push(...batch); next(); } }, reject); })();
  });
}
const isLog = (name) => name.endsWith('.jsonl');
const isAgentFile = (name) => name.startsWith('agent-') && (isLog(name) || name.endsWith('.meta.json'));

/** What did the person drop? -> { projects: dir } | { slug, dir } | { slug, sid, dir } | { slug, file } | null */
async function recognise(entry) {
  if (!entry.isDirectory) return isLog(entry.name) ? { slug: 'log', file: entry } : null;
  const claude = await childDir(entry, '.claude'); // the whole home folder
  const projects = await childDir(claude || entry, 'projects');
  if (projects) return { projects };
  const kids = await readAll(entry);
  if (kids.some((k) => k.isFile && isLog(k.name))) return { slug: entry.name, dir: entry };
  if (kids.some((k) => k.isDirectory && k.name === 'subagents')) return { slug: 'log', sid: entry.name, dir: entry };
  if (entry.name === 'projects') return { projects: entry };
  for (const k of kids.filter((x) => x.isDirectory).slice(0, 200)) { // a copy of `projects` under another name
    const inner = await readAll(k).catch(() => []);
    if (inner.some((x) => x.isFile && isLog(x.name))) return { projects: entry };
    for (const x of inner.filter((y) => y.isDirectory).slice(0, 5)) if (await childDir(x, 'subagents')) return { projects: entry };
  }
  return null;
}

function createDropBackend(entries) {
  const files = new Map(); // "<root>:<path>" -> { entry, file }
  const dirs = new Map(); // "<root>:<slug>" -> directory entry
  let bases = null; // [{ id, label, what }]

  async function open() {
    if (bases) return bases;
    const found = [];
    for (const entry of entries) { const what = await recognise(entry); if (what) found.push({ id: 'r' + found.length, label: entry.name, what }); }
    return (bases = found);
  }
  async function add(out, root, path, entry) {
    try {
      const file = await fileOf(entry);
      files.set(root + ':' + path, { entry, file });
      out.push({ root, path, size: file.size, mtimeMs: file.lastModified });
    } catch { /* removed or locked since the folder was listed */ }
  }
  const safeRead = (dir) => readAll(dir).catch(() => []);
  async function walkSession(out, root, base, dir) {
    const kids = await safeRead(dir);
    const sub = kids.find((k) => k.isDirectory && k.name === 'subagents');
    if (!sub) return;
    const inner = await safeRead(sub);
    const jobs = inner.filter((k) => k.isFile && isAgentFile(k.name)).map((k) => [base + '/subagents/' + k.name, k]);
    const runs = inner.find((k) => k.isDirectory && k.name === 'workflows');
    if (runs) {
      for (const run of await safeRead(runs)) if (run.isDirectory) for (const k of await safeRead(run)) if (k.isFile && (isAgentFile(k.name) || k.name === 'journal.jsonl')) jobs.push([`${base}/subagents/workflows/${run.name}/${k.name}`, k]);
      const wf = kids.find((k) => k.isDirectory && k.name === 'workflows'); // how a run was planned and how it ended
      for (const k of wf ? await safeRead(wf) : []) {
        if (k.isFile && k.name.endsWith('.json')) jobs.push([`${base}/workflows/${k.name}`, k]);
        if (k.isDirectory && k.name === 'scripts') for (const x of await safeRead(k)) if (x.isFile && x.name.endsWith('.js')) jobs.push([`${base}/workflows/scripts/${x.name}`, x]);
      }
    }
    await pool(jobs, 16, ([path, k]) => add(out, root, path, k));
  }
  async function walkProject(out, root, slug, dir) {
    dirs.set(root + ':' + slug, dir);
    const kids = await safeRead(dir);
    await pool(kids.filter((k) => k.isFile && (isLog(k.name) || isAgentFile(k.name))), 16, (k) => add(out, root, slug + '/' + k.name, k));
    await pool(kids.filter((k) => k.isDirectory), 8, (k) => walkSession(out, root, slug + '/' + k.name, k));
  }

  return {
    label: entries.map((e) => e.name).join(', '), live: true,
    roots: async () => (await open()).map(({ id, label }) => ({ id, label })),
    async list(sessions) {
      const out = [];
      const all = await open();
      if (!sessions) {
        for (const { id, what } of all) {
          if (what.file) await add(out, id, what.slug + '/' + what.file.name, what.file);
          else if (what.sid) await walkSession(out, id, what.slug + '/' + what.sid, what.dir);
          else if (what.slug) await walkProject(out, id, what.slug, what.dir);
          else await pool((await readAll(what.projects)).filter((k) => k.isDirectory), 4, (k) => walkProject(out, id, k.name, k));
        }
        return out;
      }
      await pool(sessions, 4, async ({ root, project, session }) => {
        const base = project + '/' + session;
        const dir = dirs.get(root + ':' + project);
        if (dir) {
          const main = await childFile(dir, session + '.jsonl');
          if (main) await add(out, root, base + '.jsonl', main);
          const sdir = await childDir(dir, session);
          if (sdir) await walkSession(out, root, base, sdir);
          return;
        }
        const { what } = all.find((b) => b.id === root);
        if (what.file) await add(out, root, project + '/' + what.file.name, what.file);
        else if (what.sid) await walkSession(out, root, base, what.dir);
      });
      return out;
    },
    async read(root, path, from, to) {
      const key = root + ':' + path;
      let f = files.get(key);
      if (!f) { // a spilled tool result: opened when somebody asks for it
        const parts = path.split('/');
        let dir = dirs.get(root + ':' + parts[0]) || null;
        for (const p of parts.slice(1, -1)) dir = dir && await childDir(dir, p);
        const entry = dir && await childFile(dir, parts[parts.length - 1]);
        if (!entry) throw new SourceError('not-found', 'no such file: ' + path);
        files.set(key, f = { entry, file: await fileOf(entry) });
      }
      const slice = async () => new Uint8Array(await f.file.slice(from, to).arrayBuffer());
      // A File is a picture of the file when it was made: once the file has grown, reading it fails.
      try { return await slice(); } catch { f.file = await fileOf(f.entry); return slice(); }
    },
  };
}

/**
 * Can this page read a folder that is dropped on it? Not in Chrome or Edge when the page was opened from
 * disk (or sits in a frame without an origin): the start screen then has to offer the folder input first.
 */
export function canReadDrops() {
  const chromium = typeof DataTransferItem !== 'undefined' && 'getAsFileSystemHandle' in DataTransferItem.prototype;
  return !(chromium && globalThis.origin === 'null');
}

/** Call this directly in the `drop` handler: the browser empties dataTransfer when the handler returns. */
export function folderSourceFromDrop(dataTransfer, options) {
  if (!canReadDrops()) return Promise.reject(new SourceError('unreadable', 'this browser does not let a page opened from disk read a dropped folder; use the folder input'));
  const entries = [...((dataTransfer && dataTransfer.items) || [])].map((i) => (i.kind === 'file' && i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
  return ready(createDropBackend(entries), options);
}

async function ready(backend, options) {
  const source = createFolderSource({ ...options, backend });
  if (!(await source.ready())) { source.close(); throw new SourceError('no-logs', 'no Claude Code transcripts in what was dropped or picked'); }
  return source;
}

/* -------------------------------------------------- 2. a picked folder */

/** "x/.claude/projects/<slug>/<rest>" -> "<slug>/<rest>", also when a deeper folder was picked. */
export function pathInProjects(relative) {
  const parts = relative.split('/').filter(Boolean);
  const p = parts.indexOf('projects');
  if (p !== -1 && parts.length > p + 2) return parts.slice(p + 1).join('/');
  const sub = parts.findIndex((x, i) => i > 0 && (x === 'subagents' || x === 'tool-results' || x === 'workflows'));
  if (sub !== -1) return [sub > 1 ? parts[sub - 2] : 'log', ...parts.slice(sub - 1)].join('/');
  if (!parts.length || !isLog(parts[parts.length - 1])) return null;
  return (parts.length > 1 ? parts[parts.length - 2] : 'log') + '/' + parts[parts.length - 1];
}

// A picked File can no longer be read once the file on disk has changed. The logs that somebody wants to
// see most are the ones being written right now, so those are read into memory at once.
const RECENT_MS = 15 * 60_000;
const RECENT_BYTES = 256 << 20;

function createInputBackend(list) {
  const files = new Map();
  const held = new Map(); // path -> bytes
  for (const f of list) {
    const path = pathInProjects(f.webkitRelativePath || f.name);
    if (path && !files.has(path)) files.set(path, f);
  }
  const holding = (async () => {
    let room = RECENT_BYTES;
    const recent = [...files].filter(([, f]) => Date.now() - f.lastModified < RECENT_MS).sort((x, y) => y[1].lastModified - x[1].lastModified);
    for (const [path, f] of recent) {
      if (f.size > room) continue;
      try { held.set(path, new Uint8Array(await f.arrayBuffer())); room -= f.size; } catch { /* it changed already: reading it later says so */ }
    }
  })();
  const first = list.length ? (list[0].webkitRelativePath || list[0].name).split('/')[0] : '';
  return {
    label: first, live: false, roots: [{ id: 'r0', label: first }],
    async list() { return [...files].filter(([p]) => !p.includes('/tool-results/')).map(([path, f]) => ({ root: 'r0', path, size: f.size, mtimeMs: f.lastModified })); },
    async read(_root, path, from, to) {
      const f = files.get(path);
      if (!f) throw new SourceError('not-found', 'no such file: ' + path);
      await holding;
      if (held.has(path)) return held.get(path).slice(from, to);
      try { return new Uint8Array(await f.slice(from, to).arrayBuffer()); } catch (e) { throw new SourceError('unreadable', 'the file has changed since the folder was picked', e); }
    },
  };
}

/** From <input type="file" webkitdirectory>: a copy from this moment; pick again to refresh. */
export function folderSourceFromInput(fileList, options) {
  return ready(createInputBackend([...fileList]), options);
}

/* ----------------------------------------------- 3. the mini server */

/** The raw API of subagent-console-mini.ps1: /api/raw/{roots,tree,read}. */
export function createMiniBackend({ base = '', fetch: fetchFn } = {}) {
  const api = String(base).replace(/\/+$/, '') + '/api/raw/';
  const MAX_SLICE = 8 << 20; // what one answer may hold
  async function get(what, params) {
    let r;
    try { r = await (fetchFn || globalThis.fetch)(api + what + '?' + new URLSearchParams(params), { cache: 'no-store' }); } catch (e) { throw new SourceError('offline', 'The server does not answer', e); }
    if (!r.ok) throw new SourceError(r.status === 404 ? 'not-found' : 'unreadable', `HTTP ${r.status} for ${what}`);
    return r;
  }
  const num = (root) => root.slice(1);
  const wanted = (p) => isLog(p) || p.endsWith('.meta.json') || /\/workflows\/(?:[^/]+\.json|scripts\/[^/]+\.js)$/.test(p);
  const entries = (root, j) => (j.files || []).filter((f) => wanted(f.path)).map((f) => ({ root, path: f.path, size: f.size, mtimeMs: f.mtimeMs }));
  let roots = [];
  return {
    label: 'Claude Code', live: true,
    async roots() { roots = (await (await get('roots', {})).json()).roots.map((r) => ({ id: 'r' + r.id, label: r.label })); return roots; },
    async list(sessions) {
      const out = [];
      if (sessions) {
        await pool(sessions, 3, async ({ root, project, session }) => {
          try { out.push(...entries(root, await (await get('tree', { root: num(root), project, session })).json())); } catch (e) { if (e.code !== 'not-found') throw e; }
        });
        return out;
      }
      await pool(roots, 3, async ({ id }) => {
        const j = await (await get('tree', { root: num(id) })).json();
        if (!j.truncated) { out.push(...entries(id, j)); return; }
        const { projects } = await (await get('projects', { root: num(id) })).json(); // more files than one answer holds
        for (const p of projects) out.push(...entries(id, await (await get('tree', { root: num(id), project: p.name })).json()));
      });
      return out;
    },
    async read(root, path, from, to) {
      const parts = [];
      let n = 0;
      while (from + n < to) {
        const want = Math.min(MAX_SLICE, to - from - n);
        const u8 = new Uint8Array(await (await get('read', { root: num(root), path, offset: from + n, length: want })).arrayBuffer());
        parts.push(u8);
        n += u8.length;
        if (u8.length < want) break;
      }
      if (parts.length === 1) return parts[0];
      const all = new Uint8Array(n);
      let at = 0;
      for (const p of parts) { all.set(p, at); at += p.length; }
      return all;
    },
  };
}
