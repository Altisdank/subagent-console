// The index (PROTOTYPE): Project -> Session -> Agent tree with cheap metadata, kept current by a
// hybrid of ONE light stat-poller (source of truth) and fs.watch (accelerator only).
//
// Tiers of knowledge about an agent:
//   0  readdir + stat + meta.json           (instant; every agent, always)
//   1  head + tail window of the file       (O(1) per file; start/last activity/status/context size)
//   2  incremental byte scan from a cursor  (exact counters; only for files that are hot or opened)
// The same cursor is the tail position for live updates: "indexing" and "tailing" are one mechanism.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { LIMITS, LK, classifyHead, createStats, addWindowsToStats, addEventsToStats, normalizeLine, redactText } from '../core/normalize.mjs';
import { scanRange, foldLine, rowToEvents } from './scan.mjs';

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const AGENT_FILE_RE = /^agent-([A-Za-z0-9_-]{1,80})\.jsonl$/;
const WINDOW = 65536;
const SIDECHAIN_TRUE = Buffer.from('"isSidechain":true');
export const TUNING = {
  hotMs: 5 * 60_000, // a file modified this recently is polled on every tick
  warmMs: 60 * 60_000, // ... this recently: every warmEvery ticks
  tickMs: 500,
  warmEvery: 10, // 5 s
  dirsEvery: 4, // 2 s: readdir of hot sessions (new agents appear fast)
  rescanEvery: 60, // 30 s: full tree walk (new sessions, deletions, cold changes)
  sliceBytes: 8 << 20, // scan at most this much per turn of the event loop
  // Files only show COMPLETED content blocks. While the model writes a long answer, or a tool runs,
  // nothing is appended - so silence is normal for a while and must not be read as "dead".
  modelIdleMs: 10 * 60_000, // last row was a prompt / tool result: the model is thinking or writing
  toolIdleMs: 30 * 60_000, // last row was a tool call: the tool (or a child agent) is still working
};

function safeReaddir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}
function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

export class Index extends EventEmitter {
  constructor({ roots, redact = false, tuning = {}, watch = true }) {
    super();
    this.watchDisabled = !watch;
    this.roots = roots; // [{ id, dir, label }]
    this.redact = redact;
    this.t = { ...TUNING, ...tuning };
    this.rev = 0;
    this.projects = new Map(); // projectId -> { id, rootId, slug, dir, label, sessions:Set }
    this.sessions = new Map(); // sessionId -> { id, projectId, dir, agents:Set, workflows:Map }
    this.agents = new Map(); // key -> agent record
    this.byPath = new Map(); // absolute path -> agent record
    this.pending = []; // agents with bytes still to scan (sliced work)
    this.dirty = new Set(); // paths reported by fs.watch
    this.watchers = [];
    this.watchMode = 'poll';
    this.watchErrors = 0;
    this.tickN = 0;
    this.timer = null;
    this.scanState = {}; // shared 1 MiB read buffer
    this.counters = { stats: 0, ticks: 0, appends: 0, bytesScanned: 0, resets: 0, removed: 0, watchEvents: 0 };
  }

  /* ------------------------------------------------------------ discovery */

  rescan() {
    const seen = new Set();
    for (const root of this.roots) {
      for (const pe of safeReaddir(root.dir)) {
        if (!pe.isDirectory() || pe.isSymbolicLink() || pe.name === 'saved-runs') continue;
        const pdir = path.join(root.dir, pe.name);
        const projectId = root.id + ':' + pe.name;
        const ents = safeReaddir(pdir);
        let project = this.projects.get(projectId);
        const ensureProject = () => project || (project = this._addProject(projectId, root, pe.name, pdir));
        for (const e of ents) {
          if (e.isSymbolicLink()) continue; // never follow links: tasks/*.output point back into this tree
          if (e.isFile() && e.name.endsWith('.jsonl')) {
            const flat = AGENT_FILE_RE.exec(e.name);
            if (flat) { // legacy layout: <project>/agent-<id>.jsonl, the session id is inside the rows
              const p = path.join(pdir, e.name);
              seen.add(p);
              if (!this.byPath.has(p)) this._addLegacyFlat(ensureProject(), p, flat[1]);
            } else {
              const sid = e.name.slice(0, -6);
              if (!ID_RE.test(sid)) continue;
              const p = path.join(pdir, e.name);
              seen.add(p);
              if (!this.byPath.has(p)) this._addAgent(this._ensureSession(ensureProject(), sid, path.join(pdir, sid)), 'main', p, 'main');
            }
          } else if (e.isDirectory() && ID_RE.test(e.name)) {
            const sdir = path.join(pdir, e.name);
            const sub = path.join(sdir, 'subagents');
            const subEnts = safeReaddir(sub);
            if (!subEnts.length) continue;
            const session = this._ensureSession(ensureProject(), e.name, sdir);
            this._scanSubagentsDir(session, sub, subEnts, seen);
          }
        }
      }
    }
    // deletions
    for (const [p, a] of this.byPath) if (!seen.has(p)) this._removeAgent(a);
    return this;
  }

  _scanSubagentsDir(session, sub, subEnts, seen) {
    for (const f of subEnts) {
      if (f.isSymbolicLink()) continue;
      if (f.isFile()) {
        const m = AGENT_FILE_RE.exec(f.name);
        if (!m) continue;
        const p = path.join(sub, f.name);
        if (seen) seen.add(p);
        if (!this.byPath.has(p)) this._addAgent(session, m[1], p, m[1].startsWith('acompact-') ? 'compaction' : 'agent');
      } else if (f.isDirectory() && f.name === 'workflows') {
        for (const run of safeReaddir(path.join(sub, 'workflows'))) {
          if (!run.isDirectory() || run.isSymbolicLink() || !ID_RE.test(run.name)) continue;
          const rdir = path.join(sub, 'workflows', run.name);
          let wf = session.workflows.get(run.name);
          if (!wf) {
            wf = { runId: run.name, dir: rdir, journalCursor: 0, labels: new Map(), results: new Set(), name: null };
            session.workflows.set(run.name, wf);
            // the launch script is stored as <session>/workflows/scripts/<name>-<runId>.js : that gives the run a name
            for (const sc of safeReaddir(path.join(session.dir, 'workflows', 'scripts'))) {
              if (sc.isFile() && sc.name.endsWith('-' + run.name + '.js')) { wf.name = sc.name.slice(0, -(run.name.length + 4)); break; }
            }
          }
          for (const g of safeReaddir(rdir)) {
            if (!g.isFile()) continue;
            const m = AGENT_FILE_RE.exec(g.name);
            if (!m) continue;
            const p = path.join(rdir, g.name);
            if (seen) seen.add(p);
            if (!this.byPath.has(p)) { const a = this._addAgent(session, m[1], p, 'workflow-agent'); a.runId = run.name; }
          }
          this._readJournal(session, wf);
        }
      }
    }
  }

  _addProject(id, root, slug, dir) {
    const p = { id, rootId: root.id, slug, dir, label: null, sessions: new Set() };
    this.projects.set(id, p);
    return p;
  }

  _ensureSession(project, sid, dir) {
    let s = this.sessions.get(sid);
    if (!s) {
      s = { id: sid, projectId: project.id, dir, agents: new Set(), workflows: new Map() };
      this.sessions.set(sid, s);
      project.sessions.add(sid);
    }
    return s;
  }

  _addAgent(session, agentId, p, kind) {
    const key = session.id + '.' + agentId;
    if (this.agents.has(key)) return this.agents.get(key); // same session id under two roots: first wins
    const a = {
      key, sessionId: session.id, agentId, kind, path: p,
      metaPath: kind === 'main' ? null : p.slice(0, -6) + '.meta.json', meta: null, metaMtime: 0,
      size: 0, mtimeMs: 0, birthtimeMs: 0, ino: 0, gen: 0, cursor: 0,
      stats: createStats(), quick: null, table: [], tier: 0, subs: 0, runId: null, calls: null, cwd: null, changedRev: 0,
    };
    this.agents.set(key, a);
    this.byPath.set(p, a);
    session.agents.add(key);
    this._stat(a);
    this._touch(a);
    return a;
  }

  _addLegacyFlat(project, p, agentId) {
    // read the session id from the first row (head window only)
    let sid = null;
    try {
      const fd = fs.openSync(p, 'r');
      const b = Buffer.allocUnsafe(4096);
      const n = fs.readSync(fd, b, 0, 4096, 0);
      fs.closeSync(fd);
      const m = /"sessionId":"([A-Za-z0-9_-]{1,80})"/.exec(b.latin1Slice(0, n));
      if (m) sid = m[1];
    } catch { /* unreadable: skip */ }
    if (!sid) sid = 'orphan-' + project.slug.slice(-40);
    const a = this._addAgent(this._ensureSession(project, sid, path.join(project.dir, sid)), agentId, p, 'legacy-flat');
    return a;
  }

  _dropVirtual(v) {
    this.agents.delete(v.key);
    const s = this.sessions.get(v.sessionId);
    if (s) s.agents.delete(v.key);
    this.rev++;
    this.emit('removed', { rev: this.rev, id: v.key, sessionId: v.sessionId });
  }

  _removeAgent(a) {
    if (a.inline) for (const v of [...a.inline.values()]) this._dropVirtual(v);
    this.agents.delete(a.key);
    this.byPath.delete(a.path);
    const s = this.sessions.get(a.sessionId);
    if (s) {
      s.agents.delete(a.key);
      if (s.agents.size === 0) {
        this.sessions.delete(s.id);
        const p = this.projects.get(s.projectId);
        if (p) { p.sessions.delete(s.id); if (p.sessions.size === 0) this.projects.delete(p.id); }
      }
    }
    this.counters.removed++;
    this.rev++;
    this.emit('removed', { rev: this.rev, id: a.key, sessionId: a.sessionId });
  }

  _readJournal(session, wf) {
    const jp = path.join(wf.dir, 'journal.jsonl');
    let fd;
    try { fd = fs.openSync(jp, 'r'); } catch { return; }
    try {
      const size = fs.fstatSync(fd).size;
      if (size <= wf.journalCursor) return;
      wf.journalCursor = scanRange(fd, wf.journalCursor, size, (buf, s, e) => {
        // journal rows start with {"type":"started"|"result"|"launched"; result rows can be large
        const head = buf.latin1Slice(s, Math.min(e, s + 400));
        const type = /^\{"type":"([a-z_]+)"/.exec(head);
        const aid = /"agentId":"([A-Za-z0-9_-]{1,80})"/.exec(head);
        if (!type || !aid) return;
        if (type[1] === 'started') {
          const label = /"label":"((?:[^"\\]|\\.){0,200})"/.exec(head);
          const phase = /"phase":"((?:[^"\\]|\\.){0,200})"/.exec(head);
          wf.labels.set(aid[1], { label: label ? JSON.parse('"' + label[1] + '"') : null, phase: phase ? JSON.parse('"' + phase[1] + '"') : null });
        } else if (type[1] === 'result') wf.results.add(aid[1]);
        else if (type[1] === 'error' || type[1] === 'failed') { (wf.failed || (wf.failed = new Set())).add(aid[1]); }
        const a = this.agents.get(session.id + '.' + aid[1]);
        if (a) this._touch(a);
      }, this.scanState);
    } finally { fs.closeSync(fd); }
  }

  /* ---------------------------------------------------------- per file */

  _stat(a) {
    this.counters.stats++;
    let st;
    try { st = fs.statSync(a.path); } catch (e) { return e.code === 'ENOENT' ? 'gone' : 'error'; }
    if (a.metaPath) {
      try {
        const ms = fs.statSync(a.metaPath);
        if (ms.mtimeMs !== a.metaMtime) { a.metaMtime = ms.mtimeMs; a.meta = readJson(a.metaPath) || a.meta; a.metaChanged = true; }
      } catch { /* no meta file: older versions */ }
    }
    if (st.size === a.size && st.mtimeMs === a.mtimeMs && st.ino === a.ino) { const c = a.metaChanged; a.metaChanged = false; return c ? 'meta' : 'same'; }
    a.metaChanged = false;
    const replaced = (a.ino !== 0 && st.ino !== 0 && st.ino !== a.ino) || st.size < a.cursor;
    a.size = st.size; a.mtimeMs = st.mtimeMs; a.ino = st.ino;
    if (!a.birthtimeMs) a.birthtimeMs = st.birthtimeMs || st.ctimeMs;
    return replaced ? 'replaced' : 'grown';
  }

  /** Tier 1: look at the first and last 64 KiB only. */
  quickLook(a) {
    let fd;
    try { fd = fs.openSync(a.path, 'r'); } catch { return; }
    try {
      const size = fs.fstatSync(fd).size;
      const buf = this.scanState.win || (this.scanState.win = Buffer.allocUnsafe(WINDOW));
      const q = createStats();
      const fold = (n, partialFirst) => {
        let s = 0;
        if (partialFirst) { const nl = buf.indexOf(10); if (nl === -1 || nl >= n) return; s = nl + 1; }
        for (;;) {
          const nl = buf.indexOf(10, s);
          if (nl === -1 || nl >= n) break;
          if (nl > s) {
            const head = buf.latin1Slice(s, Math.min(nl, s + LIMITS.headWindow));
            if (a.cwd === null) { const m = /"cwd":"((?:[^"\\]|\\.){1,400})"/.exec(head); if (m) { try { a.cwd = JSON.parse('"' + m[1] + '"'); } catch { /* ignore */ } } }
            const k = addWindowsToStats(q, head, buf.latin1Slice(Math.max(s, nl - LIMITS.tailWindow), nl), nl - s, null);
            if (!k.sure) { try { addEventsToStats(q, normalizeLine(JSON.parse(buf.utf8Slice(s, nl)), {})); } catch { /* partial */ } }
            else if (q.firstPrompt === null && k.lk === LK.USER && k.content === 'string' && nl - s < 32768) {
              // the session title / agent task: parse just this one small row
              try { const o = JSON.parse(buf.utf8Slice(s, nl)); if (!o.isMeta && typeof o.message.content === 'string') q.firstPrompt = (this.redact ? redactText(o.message.content) : o.message.content).slice(0, 160); } catch { /* ignore */ }
            }
          }
          s = nl + 1;
        }
      };
      let n = fs.readSync(fd, buf, 0, Math.min(WINDOW, size), 0);
      fold(n, false);
      if (size > WINDOW) { n = fs.readSync(fd, buf, 0, WINDOW, size - WINDOW); fold(n, true); }
      a.quick = q;
      if (a.tier < 1) a.tier = 1;
    } finally { fs.closeSync(fd); }
  }

  /** Tier 2 / tail: scan [cursor, size) in slices. Returns true when caught up. */
  advance(a) {
    let fd;
    try { fd = fs.openSync(a.path, 'r'); } catch { return true; }
    let done = true;
    try {
      const size = fs.fstatSync(fd).size;
      if (size < a.cursor) this._reset(a);
      else if (a.sig && a.cursor >= 16) {
        // Same inode, not shorter - but was it rewritten in place? Compare the 16 bytes before the cursor.
        const b = Buffer.allocUnsafe(16);
        fs.readSync(fd, b, 0, 16, a.cursor - 16);
        if (!b.equals(a.sig)) this._reset(a);
      }
      const to = Math.min(size, a.cursor + this.t.sliceBytes);
      const wantEvents = a.subs > 0;
      const events = wantEvents ? [] : null;
      const before = a.cursor;
      const calls = a.calls || (a.calls = new Map());
      const evOpts = { calls, redact: this.redact };
      const isMain = a.kind === 'main';
      a.cursor = scanRange(fd, a.cursor, to, (buf, s, e, off) => {
        if (isMain) {
          // Legacy layout: subagent rows live INSIDE the main transcript, marked "isSidechain":true
          // (2nd key of the row). They are routed to virtual agents and never counted as main rows.
          // Bounded to the first 160 bytes of THIS row: an unbounded Buffer.indexOf would search on to
          // the end of the 1 MiB chunk for every row that has no match (measured: 10x slower scan).
          if (buf.subarray(s, Math.min(e, s + 160)).indexOf(SIDECHAIN_TRUE) !== -1) { this._inlineRow(a, buf, s, e, off); return; }
        }
        foldLine(a.stats, 'selective', buf, s, e, off, a.table, calls);
        if (wantEvents) rowToEvents(buf, s, e, off, evOpts, events);
      }, this.scanState);
      if (a.inline) for (const v of a.inline.values()) { v.cursor = a.cursor; v.mtimeMs = a.mtimeMs; if (v.newEvents) { this.emit('append', { id: v.key, gen: v.gen, next: v.gen + '-' + v.cursor, events: v.newEvents }); v.newEvents = null; } if (v.touched) { v.touched = false; this._touch(v); } }
      this.counters.bytesScanned += a.cursor - before;
      if (a.cursor === before && to < size && to - before >= this.t.sliceBytes) {
        // a single row larger than a slice: let scanRange grow its buffer next time
        this.t.sliceBytes *= 2;
      }
      done = to >= size;
      a.tier = 2;
      if (a.cursor >= 16) { a.sig = a.sig || Buffer.allocUnsafe(16); fs.readSync(fd, a.sig, 0, 16, a.cursor - 16); }
      if (events && events.length) {
        this.counters.appends += events.length;
        this.emit('append', { id: a.key, gen: a.gen, next: a.gen + '-' + a.cursor, events });
      }
    } finally { fs.closeSync(fd); }
    return done;
  }

  /** A sidechain row found inside a main transcript (Claude Code 1.x). */
  _inlineRow(main, buf, s, e, off) {
    let o;
    try { o = JSON.parse(buf.utf8Slice(s, e)); } catch { return; }
    const chain = main.chain || (main.chain = new Map()); // uuid -> uuid of the first row of its sidechain
    const parent = o.parentUuid;
    const root = parent !== null && parent !== undefined && chain.has(parent) ? chain.get(parent) : o.uuid;
    if (o.uuid) chain.set(o.uuid, root);
    const agentId = typeof o.agentId === 'string' && ID_RE.test(o.agentId) ? o.agentId : 'inline-' + String(root).replace(/[^A-Za-z0-9]/g, '').slice(0, 40); // the whole uuid: prefixes can collide
    const key = main.sessionId + '.' + agentId;
    const inline = main.inline || (main.inline = new Map());
    let v = inline.get(key);
    if (!v) {
      if (this.agents.has(key)) return; // a real file with the same id wins
      v = {
        key, sessionId: main.sessionId, agentId, kind: 'legacy-inline', path: main.path, virtualOf: main.key, metaPath: null, meta: null,
        size: 0, mtimeMs: main.mtimeMs, birthtimeMs: 0, ino: 0, gen: main.gen, cursor: main.cursor, stats: createStats(), quick: null, table: [],
        tier: 2, subs: 0, runId: null, calls: new Map(), cwd: null, changedRev: 0,
      };
      inline.set(key, v);
      this.agents.set(key, v);
      const sess = this.sessions.get(main.sessionId);
      if (sess) sess.agents.add(key);
    }
    const len = e - s;
    const evs = normalizeLine(o, { at: off, len, calls: v.calls, redact: this.redact ? redactText : null });
    addEventsToStats(v.stats, evs);
    v.stats.lines++; v.stats.bytes += len;
    v.table.push(off, len);
    v.size += len;
    v.touched = true;
    if (v.subs > 0) { if (!v.newEvents) v.newEvents = []; for (const x of evs) v.newEvents.push(x); }
  }

  _reset(a) {
    a.gen++; a.cursor = 0; a.stats = createStats(); a.table = []; a.calls = null; a.quick = null; a.sig = null;
    if (a.inline) { for (const v of [...a.inline.values()]) this._dropVirtual(v); a.inline = null; a.chain = null; }
    this.counters.resets++;
    this.emit('reset', { id: a.key, gen: a.gen });
  }

  _touch(a) {
    this.rev++;
    a.changedRev = this.rev;
    this.emit('agent', { rev: this.rev, agent: this.summary(a) });
  }

  /** One stat-based check of one file. */
  check(a, now) {
    const r = this._stat(a);
    if (r === 'same') return false;
    if (r === 'gone') { this._removeAgent(a); return true; }
    if (r === 'error') return false;
    if (r === 'replaced') this._reset(a);
    if (r === 'grown' || r === 'replaced') { if (!this.advance(a)) this._enqueue(a); }
    this._touch(a);
    return true;
  }

  _enqueue(a) {
    if (a.queued) return;
    a.queued = true;
    this.pending.push(a);
    if (!this.draining) { this.draining = true; setImmediate(() => this._drain()); }
  }

  _drain() {
    const a = this.pending.shift();
    if (!a) { this.draining = false; return; }
    a.queued = false;
    if (this.agents.get(a.key) === a) {
      if (!this.advance(a)) { a.queued = true; this.pending.push(a); } else this._touch(a);
    }
    setImmediate(() => this._drain());
  }

  /** Make sure exact (tier 2) data exists for an agent; resolves when its scan has caught up. */
  async ensureScanned(a) {
    if (a.virtualOf) { const m = this.agents.get(a.virtualOf); if (m) await this.ensureScanned(m); return a; }
    this._stat(a);
    while (a.cursor < a.size) {
      const before = a.cursor;
      const done = this.advance(a);
      if (done || a.cursor === before) break;
      await new Promise((r) => setImmediate(r));
    }
    return a;
  }

  /* ------------------------------------------------------------- polling */

  heat(a, now) {
    if (a.subs > 0) return 2;
    if (a.inline) for (const v of a.inline.values()) if (v.subs > 0) return 2; // somebody watches one of its inline agents
    const age = now - a.mtimeMs;
    return age < this.t.hotMs ? 2 : age < this.t.warmMs ? 1 : 0;
  }

  tick(now = Date.now()) {
    this.tickN++;
    this.counters.ticks++;
    const t = this.t;
    if (this.tickN % t.rescanEvery === 0) this.rescan();
    const warmTurn = this.tickN % t.warmEvery === 0;
    const hotSessions = new Set();
    for (const a of this.agents.values()) {
      if (a.virtualOf) continue; // rows of a legacy inline agent arrive through its main transcript
      const h = this.heat(a, now);
      if (h === 2 || (h === 1 && warmTurn) || this.dirty.has(a.path)) {
        this.check(a, now);
        if (h === 2) hotSessions.add(a.sessionId);
      }
    }
    this.dirty.clear();
    if (this.tickN % t.dirsEvery === 0) {
      this._syncDirWatches(now);
      for (const sid of hotSessions) {
        const s = this.sessions.get(sid);
        if (!s) continue;
        const sub = path.join(s.dir, 'subagents');
        this._scanSubagentsDir(s, sub, safeReaddir(sub), null);
      }
    }
  }

  start() {
    this.rescan();
    // tier 1 for everything, newest first, in small batches so startup never blocks for long
    const todo = [...this.agents.values()].sort((x, y) => y.mtimeMs - x.mtimeMs);
    const step = () => {
      const t0 = performance.now();
      while (todo.length && performance.now() - t0 < 8) { const a = todo.shift(); if (a.tier < 1 && !a.virtualOf) { this.quickLook(a); this._touch(a); } }
      if (todo.length) setImmediate(step); else this.emit('ready');
    };
    setImmediate(step);
    this.timer = setInterval(() => this.tick(), this.t.tickMs);
    if (this.timer.unref) this.timer.unref();
    this._watch();
    return this;
  }

  _watch() {
    // Accelerator only. Any failure leaves us on pure polling, which is always correct.
    // win32 / darwin: one native recursive handle per root.
    // linux and others: Node emulates "recursive" with one inotify watch PER FILE (measured: 2,129
    // watches for 89 directories), so there we watch only the few directories that are hot.
    if (this.watchDisabled) return;
    if (process.platform === 'win32' || process.platform === 'darwin') {
      for (const root of this.roots) this._watchDir(root.dir, true);
    } else {
      this.dirWatch = new Map();
      this._syncDirWatches(Date.now());
    }
  }

  _watchDir(dir, recursive) {
    try {
      const w = fs.watch(dir, { recursive, persistent: false }, (type, filename) => {
        this.counters.watchEvents++;
        if (!filename) { this._soonDirs(); return; }
        const p = path.join(dir, String(filename));
        if (p.endsWith('.jsonl') || p.endsWith('.meta.json')) {
          const a = this.byPath.get(p.endsWith('.meta.json') ? p.slice(0, -10) + '.jsonl' : p);
          if (a) { this.dirty.add(a.path); this._soon(); } else this._soonDirs();
        } else if (!p.endsWith('.txt') && !p.endsWith('.prefix.json')) this._soonDirs();
      });
      w.on('error', () => { this.watchErrors++; try { w.close(); } catch { /* ignore */ } if (this.dirWatch) this.dirWatch.delete(dir); });
      this.watchers.push(w);
      this.watchMode = 'watch+poll';
      return w;
    } catch { this.watchErrors++; return null; }
  }

  /** linux: keep non-recursive watches on roots, recently active project dirs and hot sessions' agent dirs. */
  _syncDirWatches(now) {
    if (!this.dirWatch) return;
    const want = new Set();
    for (const r of this.roots) want.add(r.dir);
    for (const a of this.agents.values()) {
      if (a.virtualOf || this.heat(a, now) === 0) continue;
      want.add(path.dirname(a.path)); // .../subagents or .../workflows/<run> or the project dir (main transcript)
      const s = this.sessions.get(a.sessionId);
      if (s) { want.add(path.join(s.dir, 'subagents')); want.add(path.join(s.dir, 'subagents', 'workflows')); }
      if (want.size >= 96) break;
    }
    for (const [dir, w] of this.dirWatch) if (!want.has(dir)) { try { w.close(); } catch { /* ignore */ } this.dirWatch.delete(dir); this.watchers.splice(this.watchers.indexOf(w), 1); }
    for (const dir of want) if (!this.dirWatch.has(dir) && fs.existsSync(dir)) { const w = this._watchDir(dir, false); if (w) this.dirWatch.set(dir, w); }
  }

  _soon() {
    if (this.soonTimer) return;
    this.soonTimer = setTimeout(() => {
      this.soonTimer = null;
      const now = Date.now();
      for (const p of this.dirty) { const a = this.byPath.get(p); if (a) this.check(a, now); }
      this.dirty.clear();
    }, 25);
  }

  _soonDirs() {
    if (this.dirTimer) return;
    this.dirTimer = setTimeout(() => { this.dirTimer = null; this.rescan(); }, 250);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.soonTimer) clearTimeout(this.soonTimer);
    if (this.dirTimer) clearTimeout(this.dirTimer);
    for (const w of this.watchers) { try { w.close(); } catch { /* ignore */ } }
    this.watchers = [];
  }

  /* -------------------------------------------------------------- output */

  /**
   * Status from files alone (there is no process to ask):
   *   completed  a report tool was called / final text with end_turn / meta.finished / journal result
   *   stopped    meta.stoppedByUser or the newest row is "[Request interrupted by user]"
   *   failed     workflow journal says so
   *   running    recent rows, or a plausible silence (see TUNING.modelIdleMs / toolIdleMs)
   *   stalled    no end marker and silent for longer than that: crashed, killed or abandoned
   *   idle       main thread only: its turn is over, it waits for the user
   */
  status(a, now = Date.now()) {
    return this.state(a, now).status;
  }

  state(a, now = Date.now()) {
    const m = a.meta || {};
    const st = a.tier >= 2 ? a.stats : a.quick || a.stats;
    const quiet = Math.max(0, now - Math.max(a.mtimeMs, st.lastTs || 0));
    const phase = st.last ? (st.last.kind === 'tool_call' ? (st.last.tool === 'Agent' || st.last.tool === 'Task' || st.last.tool === 'Workflow' ? 'children' : 'tool') : 'model') : 'model';
    const alive = quiet < (phase === 'model' ? this.t.modelIdleMs : this.t.toolIdleMs);
    if (m.stoppedByUser || st.interrupted) return { status: 'stopped', phase: null, quietMs: quiet };
    if (a.kind === 'main') return st.done || !alive ? { status: 'idle', phase: null, quietMs: quiet } : { status: 'running', phase, quietMs: quiet };
    const s = this.sessions.get(a.sessionId);
    const wf = a.runId && s ? s.workflows.get(a.runId) : null;
    if (wf && wf.failed && wf.failed.has(a.agentId)) return { status: 'failed', phase: null, quietMs: quiet };
    if (m.finished || st.done || (wf && wf.results.has(a.agentId))) return { status: 'completed', phase: null, quietMs: quiet };
    return alive ? { status: 'running', phase, quietMs: quiet } : { status: 'stalled', phase: null, quietMs: quiet };
  }

  summary(a, now = Date.now()) {
    const m = a.meta || {};
    const exact = a.tier >= 2 && a.cursor >= a.size;
    const st = a.tier >= 2 ? a.stats : a.quick || a.stats;
    const s = this.sessions.get(a.sessionId);
    const wf = a.runId && s ? s.workflows.get(a.runId) : null;
    const wl = wf ? wf.labels.get(a.agentId) : null;
    const state = this.state(a, now);
    const status = state.status;
    const o = {
      id: a.key, sessionId: a.sessionId, agentId: a.agentId, kind: a.kind,
      parentId: a.kind === 'main' ? null : a.sessionId + '.main',
      description: m.description || (wl && wl.label) || st.firstPrompt || a.agentId,
      type: m.agentType || (a.kind === 'main' ? 'main' : null),
      model: m.model || st.model || null,
      status, phase: state.phase, quietMs: Math.round(state.quietMs),
      activity: st.last ? { kind: st.last.kind, tool: st.last.tool || null, summary: st.last.summary || null, since: st.last.ts } : null,
      startedAt: st.startTs || Math.round(a.birthtimeMs) || null,
      endedAt: status === 'completed' || status === 'stopped' || status === 'failed' ? st.lastTs || Math.round(a.mtimeMs) : null,
      lastActivityAt: Math.round(Math.max(a.mtimeMs, st.lastTs || 0)),
      tokens: { context: st.contextTokens, output: exact ? st.outTokens : null, thinking: exact ? st.thinkingTokens : null },
      toolCalls: exact ? st.toolCalls : null,
      toolErrors: exact ? st.toolErrors : null,
      thinkingBlocks: exact ? st.thinking : null,
      bytes: a.size,
      exact,
      background: m.requestShape === 'background',
      depth: m.spawnDepth || (a.kind === 'main' ? 0 : 1),
      toolUseId: m.toolUseId || null,
      workflow: a.runId ? { runId: a.runId, label: wl ? wl.label : null, phase: (wl && wl.phase) || m.workflowPhase || null } : null,
      rev: a.changedRev,
    };
    if (this.redact && o.description) o.description = redactText(o.description);
    return o;
  }

  tree(now = Date.now()) {
    const projects = [];
    for (const p of this.projects.values()) {
      const sessions = [];
      let label = null;
      for (const sid of p.sessions) {
        const s = this.sessions.get(sid);
        if (!s) continue;
        const agents = [];
        let main = null;
        const counts = { agents: 0, running: 0, completed: 0, stopped: 0, failed: 0, stalled: 0 };
        let last = 0;
        let first = Infinity;
        for (const key of s.agents) {
          const a = this.agents.get(key);
          if (!a) continue;
          if (!label && a.cwd) label = a.cwd;
          const sum = this.summary(a, now);
          if (sum.lastActivityAt > last) last = sum.lastActivityAt;
          if (sum.startedAt && sum.startedAt < first) first = sum.startedAt;
          if (a.kind === 'main') main = sum;
          else { agents.push(sum); counts.agents++; counts[sum.status]++; }
        }
        agents.sort((x, y) => (x.startedAt || 0) - (y.startedAt || 0));
        const workflows = [...s.workflows.values()].map((w) => ({ runId: w.runId, name: w.name, agents: agents.filter((x) => x.workflow && x.workflow.runId === w.runId).map((x) => x.id), finished: w.results.size }));
        sessions.push({
          id: s.id, title: (main && main.description) || s.id, startedAt: first === Infinity ? null : first, lastActivityAt: last,
          status: counts.running > 0 || (main && main.status === 'running') ? 'running' : 'idle',
          counts, main, agents, workflows,
        });
      }
      sessions.sort((x, y) => y.lastActivityAt - x.lastActivityAt);
      projects.push({ id: p.id, rootId: p.rootId, slug: p.slug, label: label || p.slug, lastActivityAt: sessions.length ? sessions[0].lastActivityAt : 0, sessions });
    }
    projects.sort((x, y) => y.lastActivityAt - x.lastActivityAt);
    return { rev: this.rev, generatedAt: now, roots: this.roots.map((r) => ({ id: r.id, label: r.label })), projects };
  }
}
