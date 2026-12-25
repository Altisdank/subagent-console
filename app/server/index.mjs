// The index: Project -> Session -> Agent tree with cheap metadata, kept current by a
// hybrid of ONE light stat-poller (source of truth) and fs.watch (accelerator only).
//
// Tiers of knowledge about an agent:
//   0  readdir + stat + meta.json           (instant; every agent, always)
//   1  head + tail window of the file       (O(1) per file; start/last activity/status/context size)
//   2  incremental byte scan from a cursor  (exact counters; only for files that are hot or opened)
// The same cursor is the tail position for live updates: "indexing" and "tailing" are one mechanism.
//
// Read-only. Besides transcripts, <config>/sessions/<pid>.json is read (is Claude Code still running?);
// the .key files beside them are never opened.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  LIMITS, STATE_TUNING, SPAWN_TOOLS, createStats, addEventsToStats, normalizeLine, redactText, parseLine, isProgressRow, promptKey, statsOf,
  agentState, agentSummary, isExact, workflowSummary, isInternalAgent, safeParent, digestRun, phasesFromScript, journalStarted,
} from '../core/normalize.mjs';
import { scanRange, foldLine, rowToEvents } from './scan.mjs';

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const AGENT_FILE_RE = /^agent-([A-Za-z0-9_-]{1,80})\.jsonl$/;
const WINDOW = 65536;
const SIDECHAIN_TRUE = Buffer.from('"isSidechain":true');
const AGENT_PROGRESS = Buffer.from('"type":"agent_progress"');
export const TUNING = {
  hotMs: 5 * 60_000, // a file modified this recently is polled on every tick
  warmMs: 60 * 60_000, // ... this recently: every warmEvery ticks
  tickMs: 500,
  warmEvery: 10, // 5 s
  dirsEvery: 4, // 2 s: readdir of hot sessions (new agents appear fast)
  rescanEvery: 60, // 30 s: full tree walk (new sessions, deletions, cold changes)
  sliceBytes: 8 << 20, // scan at most this much per turn of the event loop
  registryEvery: 10, // 5 s: which Claude Code processes are alive
  ...STATE_TUNING,
};

function safeReaddir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}
function readJson(p) {
  try { const o = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}
const isRealDir = (p) => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } }; // a link is not

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } // signal 0 only asks
}
// A copied or shared folder, a container: the numbers in it may belong to another system.
// pidDomain is "<platform>:<machine>" and on Linux "linux:<machine-id>:pid:[<namespace>]".
let machine;
function samePidDomain(domain) {
  if (typeof domain !== 'string') return true;
  if (!domain.startsWith(process.platform + ':')) return false;
  if (process.platform !== 'linux') return true;
  if (!machine) {
    const read = (f) => { try { return f(); } catch { return ''; } };
    machine = [read(() => fs.readFileSync('/etc/machine-id', 'utf8').trim()), read(() => fs.readlinkSync('/proc/self/ns/pid'))];
  }
  return machine.every((part) => !part || domain.includes(part));
}

// The working folder as the row says it (the folder name in `projects` cannot be turned back into a path).
function cwdOf(buf, s, e) {
  for (const w of [buf.latin1Slice(s, Math.min(e, s + LIMITS.headWindow)), buf.latin1Slice(Math.max(s, e - LIMITS.tailWindow), e)]) {
    const m = /"cwd":"((?:[^"\\]|\\.){1,400})"/.exec(w);
    if (m) { try { return JSON.parse('"' + Buffer.from(m[1], 'latin1').toString('utf8') + '"'); } catch { /* cut in half */ } }
  }
  return null;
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
    this.live = new Map(); // sessionId -> { alive, startedAt, elsewhere } from <config>/sessions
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
            const subEnts = isRealDir(sub) ? safeReaddir(sub) : [];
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
            wf = { runId: run.name, dir: rdir, journalCursor: 0, labels: new Map(), states: new Map(), name: null, script: null, planned: null, run: null, runMtime: 0, runStale: false, toolUseId: null };
            session.workflows.set(run.name, wf);
            // the launch script is stored as <session>/workflows/scripts/<name>-<runId>.js : that gives the run a name
            const scripts = path.join(session.dir, 'workflows', 'scripts');
            for (const sc of safeReaddir(scripts)) {
              if (sc.isFile() && sc.name.endsWith('-' + run.name + '.js')) { wf.name = sc.name.slice(0, -(run.name.length + 4)); wf.script = path.join(scripts, sc.name); break; }
            }
            for (const l of session.links.values()) if (l.runId === run.name) wf.toolUseId = l.id;
            this._resync();
          }
          // <session>/workflows/<runId>.json appears when the run ends; it is read when somebody needs it
          const st = fs.lstatSync(path.join(session.dir, 'workflows', run.name + '.json'), { throwIfNoEntry: false });
          if (st && st.isFile() && st.mtimeMs !== wf.runMtime && st.size < 64 << 20) {
            wf.runMtime = st.mtimeMs;
            wf.runStale = true;
            for (const key of session.agents) { const a = this.agents.get(key); if (a && a.runId === run.name) this._touch(a); }
            this._resync();
          }
          for (const g of safeReaddir(rdir)) {
            if (!g.isFile()) continue;
            const m = AGENT_FILE_RE.exec(g.name);
            if (!m) continue;
            const p = path.join(rdir, g.name);
            if (seen) seen.add(p);
            if (!this.byPath.has(p)) this._addAgent(session, m[1], p, 'workflow-agent', run.name);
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
      // spawns: call id -> who made the call and what it said; links: call id -> what came back
      s = { id: sid, projectId: project.id, dir, agents: new Set(), workflows: new Map(), spawns: new Map(), links: new Map(), callOf: new Map() };
      this.sessions.set(sid, s);
      project.sessions.add(sid);
    }
    return s;
  }

  _addAgent(session, agentId, p, kind, runId = null) {
    const key = session.id + '.' + agentId;
    const twin = this.agents.get(key);
    if (twin) { // same id twice: a file beats rows inside another file, else the first one wins
      if (!twin.virtualOf) return twin;
      const main = this.agents.get(twin.virtualOf);
      if (main && main.inline) main.inline.delete(key);
      this._dropVirtual(twin);
    }
    const a = {
      key, sessionId: session.id, agentId, kind, path: p,
      metaPath: kind === 'main' ? null : p.slice(0, -6) + '.meta.json', meta: null, metaMtime: 0,
      size: 0, mtimeMs: 0, birthtimeMs: 0, ino: 0, gen: 0, cursor: 0,
      stats: createStats(), quick: null, table: [], tier: 0, subs: 0, runId, calls: null, cwd: null, changedRev: 0, linked: 0, returned: 0, guess: null, retry: false,
    };
    this.agents.set(key, a);
    this.byPath.set(p, a);
    session.agents.add(key);
    this._stat(a);
    if (this.running) { this.quickLook(a); this._enqueue(a); } // found while running: it is new, read it at once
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
      if (size < wf.journalCursor) wf.journalCursor = 0;
      if (size === wf.journalCursor) return;
      wf.journalCursor = scanRange(fd, wf.journalCursor, size, (buf, s, e) => {
        // journal rows start with {"type":"started"|"result"|"launched"; result rows can be large
        const head = buf.latin1Slice(s, Math.min(e, s + 400));
        const type = /^\{"type":"([a-z_]+)"/.exec(head);
        const aid = /"agentId":"([A-Za-z0-9_-]{1,80})"/.exec(head);
        if (!type || !aid) return;
        if (type[1] === 'started') {
          const old = journalStarted(wf, aid[1], parseLine(buf.utf8Slice(s, e)));
          const was = old && this.agents.get(session.id + '.' + old);
          if (was) this._touch(was);
        } else if (type[1] === 'result') wf.states.set(aid[1], 'result');
        else if (type[1] === 'error' || type[1] === 'failed') wf.states.set(aid[1], 'failed');
        const a = this.agents.get(session.id + '.' + aid[1]);
        if (a) this._touch(a);
      }, this.scanState);
    } catch (e) { if (!e || !e.code) throw e; /* locked: the cursor has not moved, so it is read again */ } finally { fs.closeSync(fd); }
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
    const retry = a.retry; // the last read failed: there is still something to read, although nothing has changed since
    a.retry = false;
    if (st.size === a.size && st.mtimeMs === a.mtimeMs && st.ino === a.ino) { const c = a.metaChanged; a.metaChanged = false; return retry ? 'grown' : c ? 'meta' : 'same'; }
    a.metaChanged = false;
    const replaced = (a.ino !== 0 && st.ino !== 0 && st.ino !== a.ino) || st.size < a.cursor;
    a.size = st.size; a.mtimeMs = st.mtimeMs; a.ino = st.ino;
    if (!a.birthtimeMs) a.birthtimeMs = st.birthtimeMs || st.ctimeMs;
    return replaced ? 'replaced' : 'grown';
  }

  /**
   * Tier 1: look at the first and last 64 KiB only. If the end holds no conversation row, or none that
   * says how large the conversation is (one row can be a 700 KB screenshot), look further back.
   */
  quickLook(a) {
    let fd;
    try { fd = fs.openSync(a.path, 'r'); } catch { return; }
    try {
      const size = fs.fstatSync(fd).size;
      const q = createStats();
      const small = this.scanState.win || (this.scanState.win = Buffer.allocUnsafe(WINDOW));
      const fold = (buf, n, partialFirst) => {
        let s = 0;
        if (partialFirst) { const nl = buf.indexOf(10); if (nl === -1 || nl >= n) return 0; s = nl + 1; }
        for (;;) {
          const nl = buf.indexOf(10, s);
          if (nl === -1 || nl >= n) break;
          if (nl > s) {
            if (a.cwd === null) a.cwd = cwdOf(buf, s, nl);
            if (a.kind !== 'main' || buf.subarray(s, Math.min(nl, s + 160)).indexOf(SIDECHAIN_TRUE) === -1) foldLine(q, 'windows', buf, s, nl, 0, null, null);
          }
          s = nl + 1;
        }
        return s;
      };
      let n = fs.readSync(fd, small, 0, Math.min(WINDOW, size), 0);
      const rest = size - fold(small, n, false); // from the row that the first window cut off
      if (size > WINDOW) {
        q.openCalls = []; // the middle is unseen: calls made before it have long been answered
        q.sawAssistant = true; // ... and a prompt found at the end is not the one that started it
        q.contextTokens = 0; // the size at the start is not the size now
        const rows = () => q.toolResults + q.toolCalls + q.thinking + q.texts + q.reports + q.prompts + q.errors;
        const seen = rows();
        for (let w = WINDOW; ; w *= 8) {
          const len = Math.min(w, rest);
          const buf = w === WINDOW ? small : Buffer.allocUnsafe(len);
          n = fs.readSync(fd, buf, 0, len, size - len);
          fold(buf, n, len < rest);
          if (len >= rest || w >= 4 << 20 || (rows() > seen && q.contextTokens > 0)) break;
        }
      }
      a.quick = q;
      if (a.tier < 1) a.tier = 1;
    } catch (e) { if (!e || !e.code) throw e; /* locked: it is read when it changes or is opened */ } finally { fs.closeSync(fd); }
  }

  /**
   * Tier 2 / tail: scan [cursor, size) in slices. Returns true when caught up, or when the file cannot be
   * read right now (Windows: antivirus or sync holds it); `retry` then makes the poller come back.
   */
  advance(a) {
    let fd;
    try { fd = fs.openSync(a.path, 'r'); } catch { a.retry = true; return true; }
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
          // Some 2.1.x versions: the subagent's rows wrapped in "progress" rows of the main transcript.
          if (buf.subarray(s, Math.min(e, s + LIMITS.headWindow)).indexOf(AGENT_PROGRESS) !== -1) { const o = parseLine(buf.utf8Slice(s, e)); if (isProgressRow(o)) { this._inlineRow(a, buf, s, e, off, o); return; } }
        }
        foldLine(a.stats, 'selective', buf, s, e, off, a.table, calls);
        if (wantEvents) rowToEvents(buf, s, e, off, evOpts, events);
      }, this.scanState);
      this._link(a);
      if (a.inline) for (const v of a.inline.values()) { v.cursor = a.cursor; v.mtimeMs = a.mtimeMs; if (v.newEvents) { this.emit('append', { id: v.key, gen: v.gen, next: v.gen + '-' + v.cursor, events: v.newEvents }); v.newEvents = null; } if (v.touched) { v.touched = false; this._touch(v); } }
      this.counters.bytesScanned += a.cursor - before;
      if (a.cursor === before && to < size && to - before >= this.t.sliceBytes) {
        // a single row larger than a slice: let scanRange grow its buffer next time
        this.t.sliceBytes *= 2;
      }
      done = to >= size;
      if (done) a.seen = size;
      a.tier = 2;
      if (a.cursor >= 16) { a.sig = a.sig || Buffer.allocUnsafe(16); fs.readSync(fd, a.sig, 0, 16, a.cursor - 16); }
      if (events && events.length) {
        this.counters.appends += events.length;
        this.emit('append', { id: a.key, gen: a.gen, next: a.gen + '-' + a.cursor, events });
      }
    } catch (e) {
      if (!e || !e.code) throw e;
      this._reset(a); // some rows may have been counted before the read failed
      a.retry = true;
      return true;
    } finally { fs.closeSync(fd); }
    return done;
  }

  /** A sidechain row found inside a main transcript (Claude Code 1.x), or a wrapped one (`progress`). */
  _inlineRow(main, buf, s, e, off, progress) {
    const o = progress || parseLine(buf.utf8Slice(s, e));
    if (!o) return;
    const chain = main.chain || (main.chain = new Map()); // uuid -> uuid of the first row of its sidechain
    const parent = o.parentUuid;
    const root = parent !== null && parent !== undefined && chain.has(parent) ? chain.get(parent) : o.uuid;
    if (o.uuid && !progress) chain.set(o.uuid, root);
    const named = progress ? progress.data.agentId : o.agentId;
    if (progress && !ID_RE.test(named)) return;
    const agentId = typeof named === 'string' && ID_RE.test(named) ? named : 'inline-' + String(root).replace(/[^A-Za-z0-9]/g, '').slice(0, 40); // the whole uuid: prefixes can collide
    const key = main.sessionId + '.' + agentId;
    const inline = main.inline || (main.inline = new Map());
    let v = inline.get(key);
    if (!v) {
      if (this.agents.has(key)) return; // a real file with the same id wins
      v = {
        key, sessionId: main.sessionId, agentId, kind: 'legacy-inline', path: main.path, virtualOf: main.key, metaPath: null, meta: null,
        size: 0, mtimeMs: main.mtimeMs, birthtimeMs: 0, ino: 0, gen: main.gen, cursor: main.cursor, stats: createStats(), quick: null, table: [],
        tier: 2, subs: 0, runId: null, calls: new Map(), cwd: null, changedRev: 0, linked: 0, returned: 0, guess: null, retry: false,
      };
      inline.set(key, v);
      this.agents.set(key, v);
      const sess = this.sessions.get(main.sessionId);
      if (sess) { sess.agents.add(key); if (progress && typeof progress.parentToolUseID === 'string') sess.callOf.set(agentId, progress.parentToolUseID); }
    }
    const len = e - s;
    const evs = normalizeLine(o, { at: off, len, calls: v.calls, inline: true, redact: this.redact ? redactText : null });
    addEventsToStats(v.stats, evs);
    v.stats.lines++; v.stats.bytes += len;
    v.table.push(off, len);
    v.size += len;
    v.touched = true;
    if (v.subs > 0) { if (!v.newEvents) v.newEvents = []; for (const x of evs) v.newEvents.push(x); }
  }

  _reset(a) {
    a.gen++; a.cursor = 0; a.stats = createStats(); a.table = []; a.calls = null; a.quick = null; a.sig = null; a.seen = 0; a.linked = 0; a.returned = 0;
    if (a.inline) { for (const v of [...a.inline.values()]) this._dropVirtual(v); a.inline = null; a.chain = null; }
    const s = this.sessions.get(a.sessionId);
    if (s) for (const [id, c] of s.spawns) if (c.owner === a.key) { s.spawns.delete(id); s.links.delete(id); }
    this.counters.resets++;
    this.emit('reset', { id: a.key, gen: a.gen });
  }

  /**
   * Take over what a scan found out about calls that start agents: who made the call (the parent of a
   * nested agent), what it was described as, and - once it has returned - how it went.
   */
  _link(a) {
    const s = this.sessions.get(a.sessionId);
    const st = a.stats;
    if (!s || (a.linked === st.spawnCalls.length && a.returned === st.spawnResults.length)) return;
    const changed = new Set();
    for (; a.linked < st.spawnCalls.length; a.linked++) { const c = st.spawnCalls[a.linked]; s.spawns.set(c.id, { ...c, owner: a.key }); changed.add(c.id); }
    for (; a.returned < st.spawnResults.length; a.returned++) {
      const r = st.spawnResults[a.returned];
      s.links.set(r.id, r);
      if (r.agentId) s.callOf.set(r.agentId, r.id);
      if (r.runId) { const wf = s.workflows.get(r.runId); if (wf) wf.toolUseId = r.id; }
      changed.add(r.id);
    }
    this._guessCalls(s);
    for (const key of s.agents) { const x = this.agents.get(key); if (x && x !== a && changed.has(this._callId(s, x))) this._touch(x); }
  }

  /**
   * Agents of old versions name nobody. Their first prompt is the text the call sent, so match on
   * that; several calls with the same text are given out in order.
   */
  _guessCalls(s) {
    const open = [];
    for (const key of s.agents) {
      const x = this.agents.get(key);
      if (!x || x.kind === 'main' || x.runId || (x.meta && x.meta.toolUseId) || s.callOf.has(x.agentId)) continue;
      x.guess = null;
      const st = statsOf(x);
      if (st.firstPrompt) open.push([st.startTs || 0, promptKey(st.firstPrompt), x]);
    }
    if (!open.length) return;
    const taken = new Set(s.callOf.values());
    for (const [, key, x] of open.sort((p, q) => p[0] - q[0])) {
      for (const c of s.spawns.values()) if (c.prompt === key && SPAWN_TOOLS[c.tool] === 'agent' && !taken.has(c.id)) { x.guess = c.id; taken.add(c.id); break; }
    }
  }

  _callId(s, a) {
    return (a.meta && typeof a.meta.toolUseId === 'string' && a.meta.toolUseId) || s.callOf.get(a.agentId) || a.guess || null;
  }

  /** Key of the agent that started this one, as the files say it; null when nobody does. */
  _namedParent(s, key) {
    const a = this.agents.get(key);
    if (!a || a.kind === 'main') return null;
    const p = a.meta && typeof a.meta.parentAgentId === 'string' ? s.id + '.' + a.meta.parentAgentId : null;
    if (p && this.agents.has(p)) return p;
    const c = s.spawns.get(this._callId(s, a));
    return c && c.owner !== key && this.agents.has(c.owner) ? c.owner : null;
  }

  /** Everything agentState() / agentSummary() need to know about an agent beyond its own file. */
  _context(a, withParents) {
    const s = this.sessions.get(a.sessionId);
    const ctx = { tuning: this.t, redact: this.redact, alive: this._alive(a) };
    if (!s || a.kind === 'main') return ctx;
    ctx.callId = this._callId(s, a);
    ctx.result = s.links.get(ctx.callId);
    ctx.spawn = s.spawns.get(ctx.callId);
    if (a.runId) { ctx.wf = this._workflow(s, a.runId); ctx.label = ctx.wf && ctx.wf.labels.get(a.agentId); }
    if (withParents) {
      const up = (key) => this._namedParent(s, key);
      const main = this.agents.has(s.id + '.main') ? s.id + '.main' : null;
      ctx.parentId = safeParent(a.key, up) || main;
      ctx.depth = 1;
      for (let p = ctx.parentId; p !== null && p !== main && ctx.depth < 200; p = safeParent(p, up)) ctx.depth++;
    }
    return ctx;
  }

  _workflow(s, runId) {
    const wf = s.workflows.get(runId) || null;
    if (wf && wf.runStale) { wf.runStale = false; wf.run = digestRun(readJson(path.join(s.dir, 'workflows', runId + '.json'))) || wf.run; }
    return wf;
  }

  _planned(wf) {
    if (wf.planned === null) {
      wf.planned = [];
      if (wf.script) { try { const fd = fs.openSync(wf.script, 'r'); try { const b = Buffer.alloc(65536); wf.planned = phasesFromScript(b.toString('utf8', 0, fs.readSync(fd, b, 0, b.length, 0))); } finally { fs.closeSync(fd); } } catch { /* the script is a bonus */ } }
    }
    return wf;
  }

  /* ------------------------------------------------ is Claude Code running? */

  /**
   * Claude Code keeps one <config>/sessions/<pid>.json per running process and removes it on a clean
   * exit; after a crash the file stays but the process is gone. All agents of a session run inside
   * that one process. No file means "unknown" (older versions write none).
   */
  readRegistry() {
    const live = new Map(); // sessionId -> { alive, startedAt: of the oldest living process }
    const elsewhere = new Set(); // sessions that another computer or container has a file for
    for (const root of this.roots) {
      if (path.basename(root.dir) !== 'projects') continue;
      const dir = path.join(path.dirname(root.dir), 'sessions');
      for (const f of safeReaddir(dir)) {
        const m = /^(\d{1,10})\.json$/.exec(f.name);
        if (!m || !f.isFile()) continue;
        const o = readJson(path.join(dir, f.name));
        if (!o || typeof o.sessionId !== 'string') continue;
        if (!samePidDomain(o.pidDomain)) { elsewhere.add(o.sessionId); continue; }
        const alive = pidAlive(Number(m[1]));
        const startedAt = typeof o.startedAt === 'number' ? o.startedAt : 0;
        const known = live.get(o.sessionId);
        if (!known || (alive && (!known.alive || startedAt < known.startedAt))) live.set(o.sessionId, { alive, startedAt });
      }
    }
    for (const [id, l] of live) l.elsewhere = elsewhere.has(id);
    for (const id of new Set([...live.keys(), ...this.live.keys()])) {
      const before = this.live.get(id);
      const after = live.get(id);
      if (before && after ? before.alive === after.alive && before.startedAt === after.startedAt && before.elsewhere === after.elsewhere : before === after) continue;
      const s = this.sessions.get(id);
      if (s) for (const key of s.agents) { const a = this.agents.get(key); if (a) a.stateDirty = true; }
    }
    this.live = live;
  }

  _alive(a) {
    const l = this.live.get(a.sessionId);
    if (!l) return null;
    // Every living process started after the agent went quiet: the session was resumed, and the process
    // the agent ran in is gone.
    if (l.alive && Math.max(a.mtimeMs, statsOf(a).lastTs || 0) >= l.startedAt) return true;
    return l.elsewhere ? null : false;
  }

  /** Something that is not one agent's summary changed (runs, titles): clients read the tree again. */
  _resync() {
    if (!this.running || this.resyncTimer) return;
    this.resyncTimer = setTimeout(() => { this.resyncTimer = null; this.rev++; this.emit('resync', { rev: this.rev }); }, 400);
    if (this.resyncTimer.unref) this.resyncTimer.unref();
  }

  _touch(a, now) {
    this.rev++;
    a.changedRev = this.rev;
    const agent = this.summary(a, now);
    this.emit('agent', { rev: this.rev, agent });
    if (a.kind === 'main' && agent.description !== a.title) { a.title = agent.description; this._resync(); } // new or renamed conversation
  }

  /** One stat-based check of one file. */
  check(a, now) {
    const r = this._stat(a);
    if (r === 'same') return false;
    if (r === 'gone') { this._removeAgent(a); return true; }
    if (r === 'error') return false;
    if (r === 'replaced') this._reset(a);
    if (r === 'grown' || r === 'replaced') { if (!this.advance(a)) this._enqueue(a); }
    if (a.retry) return false;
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
      if (!this.advance(a)) { a.queued = true; this.pending.unshift(a); } else this._touch(a);
    }
    setImmediate(() => this._drain());
  }

  /** Somebody opened this session: read all of it, in the background. Changes arrive as `agent` events. */
  warmUp(sid) {
    const s = this.sessions.get(sid);
    if (!s) return;
    const todo = [...s.agents].map((k) => this.agents.get(k)).filter((a) => a && !a.virtualOf && !a.queued && !isExact(a));
    todo.sort((x, y) => (y.kind === 'main') - (x.kind === 'main') || y.mtimeMs - x.mtimeMs);
    for (const a of todo) a.queued = true;
    this.pending.unshift(...todo);
    if (todo.length && !this.draining) { this.draining = true; setImmediate(() => this._drain()); }
  }

  /** Make sure exact (tier 2) data exists for an agent; resolves when its scan has caught up. */
  async ensureScanned(a) {
    if (a.virtualOf) { const m = this.agents.get(a.virtualOf); if (m) await this.ensureScanned(m); return a; }
    // What this look at the file finds is not found again by the poller, so it has to be acted on here.
    const r = this._stat(a);
    if (r === 'gone' || r === 'error') return a; // these two are found again
    if (r === 'replaced') this._reset(a);
    const start = a.cursor;
    while (a.cursor < a.size) {
      const before = a.cursor;
      const done = this.advance(a);
      if (done || a.cursor === before) break;
      await new Promise((res) => setImmediate(res));
    }
    if (!a.retry && (r !== 'same' || a.cursor !== start)) this._touch(a);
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
    if (!this.sessions.size) { // nothing there yet: look every time, and watch the folder once Claude Code has made it
      this.rescan();
      if (this.sessions.size && !this.watchers.length) this._watch();
    }
    if (this.tickN % t.registryEvery === 0) this.readRegistry();
    const warmTurn = this.tickN % t.warmEvery === 0;
    const hotSessions = new Set();
    for (const a of this.agents.values()) {
      if (a.virtualOf) continue; // rows of a legacy inline agent arrive through its main transcript
      const h = this.heat(a, now);
      if (h === 2 || (h === 1 && warmTurn) || this.tickN % t.rescanEvery === 0 || this.dirty.has(a.path)) { // a file that rested for hours can grow again
        this.check(a, now);
        if (h === 2) hotSessions.add(a.sessionId);
      }
      // Silence changes a status too, and nothing on disk says so: running -> stalled / idle.
      if (a.shown === 'running' || a.stateDirty) { const now2 = this.state(a, now).status; a.stateDirty = false; if (now2 !== a.shown) this._touch(a, now); }
    }
    this.dirty.clear();
    if (this.tickN % t.dirsEvery === 0) {
      this._syncDirWatches(now);
      for (const sid of hotSessions) {
        const s = this.sessions.get(sid);
        if (!s) continue;
        const sub = path.join(s.dir, 'subagents');
        if (isRealDir(sub)) this._scanSubagentsDir(s, sub, safeReaddir(sub), null);
      }
    }
  }

  start() {
    this.rescan();
    this.readRegistry();
    this.running = true;
    // tier 1 for everything, newest first, in small batches so startup never blocks for long
    const todo = [...this.agents.values()].sort((x, y) => y.mtimeMs - x.mtimeMs);
    const step = () => {
      const t0 = performance.now();
      while (todo.length && performance.now() - t0 < 8) { const a = todo.shift(); if (a.tier < 1 && !a.virtualOf) { this.quickLook(a); this._touch(a); } }
      if (todo.length) { setImmediate(step); return; }
      // tier 2 for what is going on now; the rest is read when its session is opened
      const now = Date.now();
      for (const a of [...this.agents.values()]) if (!a.virtualOf && a.tier < 2 && this.heat(a, now) === 2) this._enqueue(a);
      // ... except where an agent seems to have died: its parent may know that it returned after all
      for (const a of [...this.agents.values()]) {
        const main = a.kind !== 'main' && a.shown === 'stalled' ? this.agents.get(a.sessionId + '.main') : null;
        if (main && main.tier < 2 && main.size <= 32 << 20) this._enqueue(main);
      }
      this.emit('ready');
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
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    if (this.soonTimer) clearTimeout(this.soonTimer);
    if (this.dirTimer) clearTimeout(this.dirTimer);
    for (const w of this.watchers) { try { w.close(); } catch { /* ignore */ } }
    this.watchers = [];
  }

  /* -------------------------------------------------------------- output */

  status(a, now = Date.now()) {
    return this.state(a, now).status;
  }

  state(a, now = Date.now()) {
    return agentState(a, this._context(a, false), now);
  }

  summary(a, now = Date.now()) {
    const o = agentSummary(a, this._context(a, true), now);
    a.shown = o.status;
    return o;
  }

  isInternal(a) {
    const s = this.sessions.get(a.sessionId);
    return isInternalAgent(a, s ? this._callId(s, a) : null);
  }

  /** One session with all its agents; null if unknown. */
  session(sid, now = Date.now()) {
    const s = this.sessions.get(sid);
    if (!s) return null;
    const agents = [];
    let main = null;
    const counts = { agents: 0, running: 0, completed: 0, stopped: 0, failed: 0, stalled: 0, internal: 0 }; // internal ones are counted there only
    let last = 0;
    let first = Infinity;
    for (const key of s.agents) {
      const a = this.agents.get(key);
      if (!a) continue;
      const sum = this.summary(a, now);
      if (sum.lastActivityAt > last) last = sum.lastActivityAt;
      if (sum.startedAt && sum.startedAt < first) first = sum.startedAt;
      if (a.kind === 'main') { main = sum; continue; }
      agents.push(sum);
      if (sum.internal) counts.internal++; else { counts.agents++; counts[sum.status]++; }
    }
    agents.sort((x, y) => (x.startedAt || 0) - (y.startedAt || 0));
    const workflows = [...s.workflows.values()].map((w) => {
      this._workflow(s, w.runId);
      if (!w.run) this._planned(w);
      return workflowSummary(w, agents.filter((x) => x.workflow && x.workflow.runId === w.runId), { redact: this.redact }, now);
    });
    return {
      id: s.id, title: (main && main.description) || s.id, startedAt: first === Infinity ? null : first, lastActivityAt: last,
      status: counts.running > 0 || (main && main.status === 'running') ? 'running' : 'idle',
      counts, main, agents, workflows,
    };
  }

  /** The folder the project's sessions ran in, or its folder name when no row says. */
  projectLabel(p) {
    for (const sid of p.sessions) {
      const s = this.sessions.get(sid);
      if (s) for (const key of s.agents) { const a = this.agents.get(key); if (a && a.cwd) return a.cwd; }
    }
    return p.slug;
  }

  tree(now = Date.now()) {
    const projects = [];
    for (const p of this.projects.values()) {
      const sessions = [];
      for (const sid of p.sessions) { const s = this.session(sid, now); if (s) sessions.push(s); }
      sessions.sort((x, y) => y.lastActivityAt - x.lastActivityAt);
      projects.push({ id: p.id, rootId: p.rootId, slug: p.slug, label: this.projectLabel(p), lastActivityAt: sessions.length ? sessions[0].lastActivityAt : 0, sessions });
    }
    projects.sort((x, y) => y.lastActivityAt - x.lastActivityAt);
    return { rev: this.rev, generatedAt: now, roots: this.roots.map((r) => ({ id: r.id, label: r.label })), projects };
  }
}
