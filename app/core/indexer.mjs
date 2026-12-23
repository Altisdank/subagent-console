// The index, browser side: the same Project -> Session -> Agent tree, statuses, cursors and pages as
// server/index.mjs, built over a small asynchronous backend instead of node:fs. Used when no Node server
// runs: a folder dropped on the page, a picked folder, or the PowerShell mini server's raw bytes.
//
// backend = {
//   label: string, live: boolean,             live: files can be read again and may have grown
//   roots: [{ id, label }] | async () => [...]
//   async list(sessions): [{ root, path, size, mtimeMs }]
//       path is relative to the `projects` folder, "/" between parts. sessions = null: everything;
//       else only the files of [{ root, project, session }] - used often, so it must be cheap.
//   async read(root, path, from, to): Uint8Array      bytes [from, to), shorter at the end of the file
// }
// No DOM and no Node API in here; it runs in both (the tests use a node:fs backend).
// What a row means and what a status is comes from normalize.mjs; the bookkeeping here follows
// server/index.mjs rule for rule, and test/sources.test.mjs compares the two on the same logs.
import {
  LIMITS, LK, STATE_TUNING, SPAWN_TOOLS, classifyHead, createStats, addWindowsToStats, addEventsToStats, normalizeLine, redactText, parseLine,
  isProgressRow, isTitleRow, titleFromLine, addTitleToStats, lazyAttachment, promptKey, statsOf, agentState, agentSummary, workflowSummary, safeParent, digestRun, phasesFromScript, journalStarted,
} from './normalize.mjs';

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const AGENT_RE = /^agent-([A-Za-z0-9_-]{1,80})\.(jsonl|meta\.json)$/;
const SPILL_RE = /^[A-Za-z0-9_-]{1,120}\.txt$/;
const WINDOW = 65536;
const CHUNK = 4 << 20;
const SIDECHAIN_TRUE = '"isSidechain":true';
const AGENT_PROGRESS = '"type":"agent_progress"';
const PAGE = { rows: 400, max: 2000 }; // the same as the server's API

export const TUNING = {
  ...STATE_TUNING,
  hotMs: 5 * 60_000, // a file modified this recently is looked at often (as in server/index.mjs)
  mainBytes: 32 << 20, // a main conversation up to this size is read before its session is shown: it says who started whom
  scanAheadBytes: 128 << 20, // an opened session smaller than this gets exact counters by itself
  searchMs: 4000,
};

const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
const latin1 = new TextDecoder('latin1'); // one byte = one character, which is all the pattern tests need
const L1 = (u8, s, e) => latin1.decode(u8.subarray(s, e));
const U8 = (u8, s, e) => utf8.decode(u8.subarray(s, e));

const clock = () => (typeof performance === 'object' ? performance.now() : Date.now());
const pause = () => new Promise((r) => setTimeout(r, 0));
function coded(code, message) { const e = new Error(message); e.code = code; return e; }

/** Run fn over items, at most `width` at a time. */
export async function pool(items, width, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

/** Index of the first row whose offset is >= off, in a flat [offset, length, ...] table. */
function rowIndexAt(table, off) {
  let lo = 0;
  let hi = table.length / 2;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (table[mid * 2] < off) lo = mid + 1; else hi = mid; }
  return lo;
}

function eachLine(u8, onLine) { // complete lines only; returns the offset after the last one
  let s = 0;
  for (;;) {
    const nl = u8.indexOf(10, s);
    if (nl === -1) return s;
    const e = nl > s && u8[nl - 1] === 13 ? nl - 1 : nl;
    if (e > s) onLine(s, e);
    s = nl + 1;
  }
}

function lineAccess(u8, s, e) { // whole-row searches for rows that are never JSON.parsed
  let text = null;
  const t = () => (text === null ? (text = L1(u8, s, e)) : text);
  return {
    has: (pat) => t().includes(pat),
    lastWindow: (pat, size) => { const i = t().lastIndexOf(pat); return i === -1 ? null : t().slice(i, i + size); },
  };
}

// foldLine and rowToEvents: the same rules as server/scan.mjs, for a Uint8Array. `windows`: never parse
// a row that can be understood from its ends.
function foldLine(stats, u8, s, e, off, table, calls, windows) {
  const len = e - s;
  const head = L1(u8, s, Math.min(e, s + LIMITS.headWindow));
  const k = classifyHead(head);
  if (k.sure && k.lk === LK.BOOKKEEPING) {
    stats.lines++; stats.bytes += len; stats.skippedBytes += len;
    if (isTitleRow(k)) addTitleToStats(stats, titleFromLine(parseLine(U8(u8, s, e))));
    return;
  }
  if (table) table.push(off, len);
  const known = calls && k.callId ? calls.get(k.callId) : null; // the result of a call that started an agent names the agent
  if (k.sure && (windows || k.lk === LK.ATTACHMENT || len > LIMITS.bigLine) && !(known && SPAWN_TOOLS[known.tool])) {
    addWindowsToStats(stats, head, L1(u8, Math.max(s, e - LIMITS.tailWindow), e), len, lineAccess(u8, s, e));
    if (calls && k.tool) calls.set(k.callId, { tool: k.tool, ts: stats.last.ts });
    return;
  }
  stats.lines++; stats.bytes += len;
  const o = parseLine(U8(u8, s, e));
  if (o) addEventsToStats(stats, normalizeLine(o, { at: off, len, calls })); else stats.bad = (stats.bad || 0) + 1;
}

function rowToEvents(u8, s, e, off, opts, out) {
  const len = e - s;
  const k = classifyHead(L1(u8, s, Math.min(e, s + LIMITS.headWindow)));
  if (k.sure && k.lk === LK.BOOKKEEPING && !opts.inline) return;
  if (k.sure && k.lk === LK.ATTACHMENT && k.attType !== 'queued_command') { out.push(lazyAttachment(k, off, len)); return; }
  const o = parseLine(U8(u8, s, e));
  if (!o) { out.push({ id: 'L' + off, ts: null, kind: 'error', source: 'parse', text: 'Unreadable row (' + len + ' bytes)', at: off }); return; }
  for (const ev of normalizeLine(o, { at: off, len, calls: opts.calls, inline: opts.inline, redact: opts.redact ? redactText : null })) out.push(ev);
}

/** The working folder as the row says it. */
function cwdOf(u8, s, e) {
  for (const w of [U8(u8, s, Math.min(e, s + LIMITS.headWindow)), U8(u8, Math.max(s, e - LIMITS.tailWindow), e)]) {
    const m = /"cwd":"((?:[^"\\]|\\.){1,400})"/.exec(w);
    if (m) { try { return JSON.parse('"' + m[1] + '"'); } catch { /* cut in half */ } }
  }
  return null;
}
function jsonObject(u8) {
  try { const o = JSON.parse(utf8.decode(u8).replace(/^\uFEFF/, '')); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}
const stampOf = (f) => (f ? f.size + ':' + f.mtimeMs : '');

/** Text of an event that search looks at. */
const inputText = (v) => { try { return JSON.stringify(v) || ''; } catch { return ''; } }; // nested too deeply
export const searchText = (ev) => (ev.kind === 'tool_call' ? inputText(ev.input) : typeof ev.text === 'string' ? ev.text : '');

/** One search hit, or null when the event does not contain `needle` (lower case). */
export function searchHit(agentId, ev, needle) {
  const hay = searchText(ev);
  const i = hay.toLowerCase().indexOf(needle);
  if (i === -1) return null;
  return {
    agentId, sessionId: agentId.split('.')[0], eventId: ev.id, at: ev.at, kind: ev.kind, ts: ev.ts, tool: ev.tool || null,
    before: hay.slice(Math.max(0, i - 60), i), match: hay.slice(i, i + needle.length), after: hay.slice(i + needle.length, i + needle.length + 120),
  };
}

export function createIndexer(backend, { redact = false, tuning = {}, now = () => Date.now() } = {}) {
  const T = { ...TUNING, ...tuning };
  const projects = new Map();
  const sessions = new Map();
  const agents = new Map();
  const listeners = new Set();
  let roots = [];
  let rev = 0;
  let listed = null; // promise of the first full listing
  let ahead = Promise.resolve(); // background scans, one file at a time
  let started = false; // the first listing is done: a file that appears now is new
  let closed = false;

  const emit = (m) => { for (const f of [...listeners]) f(m); };
  function touch(a) {
    rev++;
    a.changedRev = rev;
    emit({ type: 'agent', id: a.key });
    if (a.kind !== 'main') return;
    const title = summary(a).description;
    if (title !== a.title && started) emit({ type: 'tree' }); // a new or renamed conversation
    a.title = title;
  }

  /* ---------------------------------------------------------- the tree */

  function ensureSession(root, slug, sid) {
    let s = sessions.get(sid);
    if (!s) {
      const pid = root + ':' + slug;
      let p = projects.get(pid);
      if (!p) projects.set(pid, p = { id: pid, rootId: root, slug, sessions: new Set() });
      s = { id: sid, projectId: pid, root, slug, agents: new Set(), workflows: new Map(), looked: false,
        spawns: new Map(), links: new Map(), callOf: new Map() }; // call id -> who made it and what it said | what came back; agent id -> call id
      sessions.set(sid, s);
      p.sessions.add(sid);
    }
    return s;
  }
  function ensureRun(s, runId) {
    let w = s.workflows.get(runId);
    if (!w) {
      s.workflows.set(runId, w = { runId, name: null, toolUseId: null, labels: new Map(), states: new Map(), run: null, planned: null, journal: null, cursor: 0, stamp: '', runFile: null, runStamp: '', script: null });
      for (const l of s.links.values()) if (l.runId === runId) w.toolUseId = l.id; // the call may have returned before the folder was there
    }
    return w;
  }
  function addAgent(s, agentId, file, kind) {
    const key = s.id + '.' + agentId;
    const twin = agents.get(key);
    if (twin) { // same id twice: a file beats rows inside another file, else the first one wins
      if (!twin.virtualOf || kind === 'legacy-inline') return twin;
      const host = agents.get(twin.virtualOf);
      if (host && host.inline) host.inline.delete(key);
      dropAgent(twin);
      if (!sessions.has(s.id)) { sessions.set(s.id, s); projects.get(s.projectId)?.sessions.add(s.id); }
    }
    const a = {
      key, sessionId: s.id, agentId, kind, file, metaFile: null, meta: null, metaStamp: '', size: 0, mtimeMs: 0, gen: 0, cursor: 0, seen: 0, sig: null, chunk: CHUNK,
      stats: createStats(), quick: null, quickStamp: '', table: [], tier: 0, runId: null, calls: new Map(), cwd: null, changedRev: 0,
      linked: 0, returned: 0, guess: null, inline: null, chain: null, virtualOf: null, shown: null, busy: Promise.resolve(),
    };
    agents.set(key, a);
    s.agents.add(key);
    return a;
  }
  function dropAgent(a) {
    for (const k of a.inline ? [...a.inline] : []) dropAgent(agents.get(k));
    agents.delete(a.key);
    const s = sessions.get(a.sessionId);
    if (s) {
      s.agents.delete(a.key);
      if (!s.agents.size) {
        sessions.delete(s.id);
        const p = projects.get(s.projectId);
        if (p) { p.sessions.delete(s.id); if (!p.sessions.size) projects.delete(p.id); }
      }
    }
    rev++;
    emit({ type: 'removed', id: a.key, sessionId: a.sessionId });
  }

  const byFile = new Map(); // file key -> agent record

  /** Read the folder again and take in what changed. scope: null = everything, else [{ root, project, session }]. */
  async function refresh(scope = null) {
    if (!roots.length) roots = typeof backend.roots === 'function' ? await backend.roots() : backend.roots;
    const entries = await backend.list(scope);
    if (closed) return;
    const seen = new Set();
    const metas = []; // these four belong to agents that may be listed later than they are
    const journals = [];
    const ends = [];
    const scripts = [];
    const changed = [];
    let fresh = false;
    for (const f of entries) {
      const key = f.root + ':' + f.path;
      const parts = f.path.split('/');
      const slug = parts[0];
      if (slug === 'saved-runs') continue;
      const name = parts[parts.length - 1];
      const m = AGENT_RE.exec(name);
      let a = null;
      if (parts.length === 2 && name.endsWith('.jsonl')) {
        a = byFile.get(key);
        if (!a) {
          const sid = name.slice(0, -6);
          if (m) a = addAgent(ensureSession(f.root, slug, await sessionIdOf(f) || 'orphan-' + slug.slice(-40)), m[1], f, 'legacy-flat');
          else if (ID_RE.test(sid)) a = addAgent(ensureSession(f.root, slug, sid), 'main', f, 'main');
        }
      } else if (m && m[2] === 'jsonl' && parts[2] === 'subagents' && ID_RE.test(parts[1]) && (parts.length === 4 || (parts.length === 6 && parts[3] === 'workflows' && ID_RE.test(parts[4])))) {
        a = byFile.get(key);
        if (!a) {
          const s = ensureSession(f.root, slug, parts[1]);
          const run = parts.length === 6 ? parts[4] : null;
          a = addAgent(s, m[1], f, run ? 'workflow-agent' : m[1].startsWith('acompact-') ? 'compaction' : 'agent');
          if (run && a.file === f) { a.runId = run; ensureRun(s, run); }
        }
      } else if (m && m[2] === 'meta.json') { metas.push([f, f.root + ':' + f.path.slice(0, -10) + '.jsonl']); continue; }
      else if (parts.length === 4 && parts[2] === 'workflows' && name.endsWith('.json') && f.size < 64 << 20) { ends.push([parts[1], name.slice(0, -5), f]); continue; }
      else if (parts.length === 6 && parts[2] === 'subagents' && parts[3] === 'workflows' && name === 'journal.jsonl') { journals.push([parts[1], parts[4], f]); continue; }
      else if (parts.length === 5 && parts[2] === 'workflows' && parts[3] === 'scripts' && name.endsWith('.js')) {
        scripts.push([parts[1], name, f]);
        continue;
      }
      if (!a) continue;
      if (a.file !== f && !byFile.has(key)) continue; // the same agent under a second root
      seen.add(key);
      if (!byFile.has(key)) { byFile.set(key, a); fresh = true; }
      if (f.size !== a.size || f.mtimeMs !== a.mtimeMs) { a.size = f.size; a.mtimeMs = f.mtimeMs; a.file = f; changed.push(a); }
    }
    // Deletions, only inside what was listed.
    const inScope = scope && new Set(scope.map((x) => x.root + ':' + x.project + '/' + x.session));
    for (const [key, a] of [...byFile]) {
      if (seen.has(key) || (inScope && !inScope.has(a.file.root + ':' + a.file.path.split('/')[0] + '/' + a.sessionId)) || (inScope && a.kind === 'legacy-flat')) continue;
      byFile.delete(key);
      dropAgent(a);
      fresh = true;
    }
    const moved = new Set(changed);
    for (const [f, owner] of metas) { const a = byFile.get(owner); if (a) a.metaFile = f; }
    const runOf = (sid, runId) => sessions.get(sid)?.workflows.get(runId);
    for (const [sid, runId, f] of journals) { const w = runOf(sid, runId); if (w) w.journal = f; }
    for (const [sid, runId, f] of ends) { const w = runOf(sid, runId); if (w) w.runFile = f; }
    for (const [sid, file, f] of scripts) for (const w of sessions.get(sid)?.workflows.values() || []) { // <name>-<runId>.js
      if (file.endsWith('-' + w.runId + '.js')) { w.name = file.slice(0, -(w.runId.length + 4)); w.script = f; }
    }
    // What somebody has looked at stays current; the rest is read when it is looked at.
    for (const sid of new Set([...journals, ...ends].map((x) => x[0]))) {
      const s = sessions.get(sid);
      if (!s || !s.looked) continue;
      if ([...s.workflows.values()].some((w) => stampOf(w.runFile) !== w.runStamp)) fresh = true; // a run ended: no single agent's summary says so
      for (const a of await readRuns(s)) moved.add(a);
    }
    await pool(metas, 8, async ([, owner]) => { const a = byFile.get(owner); if (a && a.tier > 0 && await readMeta(a)) moved.add(a); });
    // Files that are being written right now are read to the end.
    const t = now();
    await pool(changed, 6, async (a) => {
      const hot = t - a.mtimeMs < T.hotMs;
      try { if (a.tier >= 2 || (hot && (a.tier === 1 || started))) await advance(a); else if (a.tier === 1 || hot) await quickLook(a); } catch { /* gone or locked: the next listing tells */ }
    });
    for (const a of moved) if (agents.get(a.key) === a) touch(a);
    if (fresh) emit({ type: 'tree' });
    started = true;
  }

  const first = () => listed || (listed = refresh(null).catch((e) => { listed = null; throw e; }));

  async function sessionIdOf(f) { // legacy flat files carry the session id inside the rows
    try { const m = /"sessionId":"([A-Za-z0-9_-]{1,80})"/.exec(latin1.decode(await backend.read(f.root, f.path, 0, Math.min(f.size, 4096)))); return m && m[1]; } catch { return null; }
  }

  /** Read <agent>.meta.json if it is new. Returns true when something changed. */
  async function readMeta(a) {
    const f = a.metaFile;
    const stamp = stampOf(f);
    if (stamp === a.metaStamp) return false;
    a.metaStamp = stamp;
    let meta = null;
    try { meta = jsonObject(await backend.read(f.root, f.path, 0, f.size)); } catch { /* locked */ }
    if (!meta) { a.metaStamp = ''; return false; } // half written: next time
    a.meta = meta;
    return true;
  }

  /** Read what is new about a session's workflow runs. Returns the agents it concerns. */
  async function readRuns(s) {
    const touched = new Set();
    await pool([...s.workflows.values()], 4, async (w) => {
      if (stampOf(w.runFile) !== w.runStamp) { // written once, when the run ends
        const f = w.runFile;
        w.runStamp = stampOf(f);
        try { w.run = digestRun(jsonObject(await backend.read(f.root, f.path, 0, f.size))) || w.run; } catch { w.runStamp = ''; }
        for (const k of s.agents) { const a = agents.get(k); if (a && a.runId === w.runId) touched.add(a); }
      }
      if (w.planned === null && w.script && !w.run) {
        const f = w.script;
        w.planned = [];
        try { w.planned = phasesFromScript(utf8.decode(await backend.read(f.root, f.path, 0, WINDOW))); } catch { /* the script is a bonus */ }
      }
      const f = w.journal;
      const stamp = stampOf(f);
      if (stamp === w.stamp) return;
      w.stamp = stamp;
      if (f.size < w.cursor) w.cursor = 0;
      let u8;
      try { u8 = await backend.read(f.root, f.path, w.cursor, f.size); } catch { w.stamp = ''; return; }
      w.cursor += eachLine(u8, (b, e) => {
        const head = L1(u8, b, Math.min(e, b + 400)); // result rows can be large
        const type = /^\{"type":"([a-z_]+)"/.exec(head);
        const aid = /"agentId":"([A-Za-z0-9_-]{1,80})"/.exec(head);
        if (!type || !aid) return;
        if (type[1] === 'started') {
          const old = journalStarted(w, aid[1], parseLine(U8(u8, b, e)));
          const was = old && agents.get(s.id + '.' + old);
          if (was) touched.add(was);
        } else if (type[1] === 'result') w.states.set(aid[1], 'result');
        else if (type[1] === 'error' || type[1] === 'failed') w.states.set(aid[1], 'failed');
        const a = agents.get(s.id + '.' + aid[1]);
        if (a) touched.add(a);
      });
    });
    return touched;
  }

  /* ---------------------------------------------------------- one file */

  const readFile = (a, from, to) => backend.read(a.file.root, a.file.path, from, to);
  /** Work on one file never overlaps: two readers would move the same cursor. */
  function alone(a, fn) { const p = a.busy.then(fn, fn); a.busy = p.catch(() => {}); return p; }

  /** Tier 1: the first and last 64 KiB; further back when the end holds no conversation row. */
  function quickLook(a) {
    return alone(a, async () => {
      await readMeta(a);
      const stamp = stampOf(a);
      if (a.quickStamp === stamp || a.tier >= 2) return;
      const size = a.size;
      const q = createStats();
      const fold = (u8, partialFirst) => {
        const from = partialFirst ? u8.indexOf(10) + 1 : 0;
        if (partialFirst && from === 0) return 0;
        const v = u8.subarray(from);
        return eachLine(v, (s, e) => {
          if (a.cwd === null) a.cwd = cwdOf(v, s, e);
          if (a.kind !== 'main' || !L1(v, s, Math.min(e, s + 160)).includes(SIDECHAIN_TRUE)) foldLine(q, v, s, e, 0, null, null, true);
        });
      };
      const rest = size - fold(await readFile(a, 0, Math.min(WINDOW, size)), false); // from the row that the first window cut off
      if (size > WINDOW) {
        q.openCalls = []; // the middle is unseen: calls made before it have long been answered
        q.sawAssistant = true; // ... and a prompt found at the end is not the one that started it
        q.contextTokens = 0; // the size at the start is not the size now
        const rows = () => q.toolResults + q.toolCalls + q.thinking + q.texts + q.reports + q.prompts + q.errors;
        const seen = rows();
        for (let w = WINDOW; ; w *= 8) {
          const len = Math.min(w, rest);
          fold(await readFile(a, size - len, size), len < rest);
          if (len >= rest || w >= 4 << 20 || (rows() > seen && q.contextTokens > 0)) break;
        }
      }
      a.quick = q;
      a.quickStamp = stamp;
      if (a.tier < 1) a.tier = 1;
    });
  }

  function reset(a) {
    a.gen++; a.cursor = 0; a.seen = 0; a.stats = createStats(); a.table = []; a.calls = new Map(); a.sig = null; a.linked = 0; a.returned = 0;
    if (a.inline) { for (const k of [...a.inline]) { const v = agents.get(k); if (v) dropAgent(v); } a.inline = null; a.chain = null; }
    const s = sessions.get(a.sessionId);
    if (s) for (const [id, c] of s.spawns) if (c.owner === a.key) { s.spawns.delete(id); s.links.delete(id); }
    emit({ type: 'reset', id: a.key });
  }

  /** Tier 2: every row from the cursor to the end of the file, in slices that let the page breathe. */
  function advance(a) {
    return alone(a, async () => {
      await readMeta(a);
      if (a.size < a.cursor) reset(a);
      else if (a.sig && a.checked !== stampOf(a)) {
        // Not shorter, but was it rewritten in place? The 16 bytes before the cursor tell.
        const b = await readFile(a, a.cursor - 16, a.cursor);
        if (b.length !== 16 || b.some((x, i) => x !== a.sig[i])) reset(a);
      }
      a.checked = stampOf(a);
      let t0 = clock();
      while (a.cursor < a.size && !closed) {
        const to = Math.min(a.size, a.cursor + a.chunk);
        const u8 = await readFile(a, a.cursor, to);
        if (!u8.length) break;
        const base = a.cursor;
        const isMain = a.kind === 'main';
        const used = eachLine(u8, (s, e) => {
          if (isMain) {
            const head = L1(u8, s, Math.min(e, s + LIMITS.headWindow));
            if (head.slice(0, 160).includes(SIDECHAIN_TRUE)) { inlineRow(a, parseLine(U8(u8, s, e)), e - s, base + s, false); return; }
            // some 2.1.x versions: the subagent's rows wrapped in "progress" rows of the main transcript
            if (head.includes(AGENT_PROGRESS)) { const o = parseLine(U8(u8, s, e)); if (isProgressRow(o)) { inlineRow(a, o, e - s, base + s, true); return; } }
          }
          foldLine(a.stats, u8, s, e, base + s, a.table, a.calls);
        });
        if (used >= 16) a.sig = u8.slice(used - 16, used);
        a.cursor += used;
        if (!used) { if (to >= a.size) break; a.chunk *= 4; continue; } // a row longer than the slice | a row still being written
        if (clock() - t0 > 12) { await pause(); t0 = clock(); }
      }
      a.seen = a.size; // read to the end, though the last row may still be half written
      a.tier = 2;
      link(a);
      if (a.inline) for (const k of a.inline) { const v = agents.get(k); v.cursor = a.cursor; v.seen = v.size; v.mtimeMs = a.mtimeMs; if (v.touched) { v.touched = false; touch(v); } }
    });
  }

  /** Claude Code 1.x wrote subagent rows inside the main transcript: they become agents of their own. */
  function inlineRow(main, o, len, off, progress) {
    if (!o) return;
    const chain = main.chain || (main.chain = new Map()); // uuid -> uuid of the first row of its sidechain
    const parent = o.parentUuid;
    const root = parent !== null && parent !== undefined && chain.has(parent) ? chain.get(parent) : o.uuid;
    if (o.uuid && !progress) chain.set(o.uuid, root);
    const named = progress ? o.data.agentId : o.agentId;
    if (progress && !ID_RE.test(named)) return;
    const agentId = typeof named === 'string' && ID_RE.test(named) ? named : 'inline-' + String(root).replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
    const key = main.sessionId + '.' + agentId;
    let v = agents.get(key);
    if (v && v.virtualOf !== main.key) return; // a real file with the same id wins
    if (!v) {
      const s = sessions.get(main.sessionId);
      v = addAgent(s, agentId, main.file, 'legacy-inline');
      Object.assign(v, { virtualOf: main.key, tier: 2, gen: main.gen, mtimeMs: main.mtimeMs });
      (main.inline || (main.inline = new Set())).add(key);
      if (progress && typeof o.parentToolUseID === 'string') s.callOf.set(agentId, o.parentToolUseID);
    }
    addEventsToStats(v.stats, normalizeLine(o, { at: off, len, calls: v.calls, inline: true, redact: redact ? redactText : null }));
    v.stats.lines++; v.stats.bytes += len;
    v.size += len;
    v.table.push(off, len);
    v.touched = true;
  }

  /* --------------------------------------------- who started whom */

  /** Take over what a scan found out about calls that start agents: who made them, and how they went. */
  function link(a) {
    const s = sessions.get(a.sessionId);
    const st = a.stats;
    if (!s || (a.linked === st.spawnCalls.length && a.returned === st.spawnResults.length)) return;
    const changed = new Set();
    for (; a.linked < st.spawnCalls.length; a.linked++) { const c = st.spawnCalls[a.linked]; s.spawns.set(c.id, { ...c, owner: a.key }); changed.add(c.id); }
    for (; a.returned < st.spawnResults.length; a.returned++) {
      const r = st.spawnResults[a.returned];
      s.links.set(r.id, r);
      if (r.agentId) s.callOf.set(r.agentId, r.id);
      if (r.runId) { const w = s.workflows.get(r.runId); if (w) w.toolUseId = r.id; }
      changed.add(r.id);
    }
    guessCalls(s);
    for (const key of s.agents) { const x = agents.get(key); if (x && x !== a && changed.has(callIdOf(s, x))) touch(x); }
  }

  /** Agents of old versions name nobody: match their first prompt with the text a call sent, in order. */
  function guessCalls(s) {
    const open = [];
    for (const key of s.agents) {
      const x = agents.get(key);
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

  function callIdOf(s, a) {
    return (a.meta && typeof a.meta.toolUseId === 'string' && a.meta.toolUseId) || s.callOf.get(a.agentId) || a.guess || null;
  }

  function namedParent(s, key) { // the agent that started this one, as the files say it
    const a = agents.get(key);
    if (!a || a.kind === 'main') return null;
    const p = a.meta && typeof a.meta.parentAgentId === 'string' ? s.id + '.' + a.meta.parentAgentId : null;
    if (p && agents.has(p)) return p;
    const c = s.spawns.get(callIdOf(s, a));
    return c && c.owner !== key && agents.has(c.owner) ? c.owner : null;
  }

  function contextOf(a) { // what agentSummary() needs beyond the agent's own file
    const s = sessions.get(a.sessionId);
    const ctx = { tuning: T, redact, alive: null }; // which processes run cannot be seen from a browser
    if (!s || a.kind === 'main') return ctx;
    ctx.callId = callIdOf(s, a);
    ctx.result = s.links.get(ctx.callId);
    ctx.spawn = s.spawns.get(ctx.callId);
    if (a.runId) { ctx.wf = s.workflows.get(a.runId); ctx.label = ctx.wf && ctx.wf.labels.get(a.agentId); }
    const up = (key) => namedParent(s, key);
    const main = agents.has(s.id + '.main') ? s.id + '.main' : null;
    ctx.parentId = safeParent(a.key, up) || main;
    ctx.depth = 1;
    for (let p = ctx.parentId; p !== null && p !== main && ctx.depth < 200; p = safeParent(p, up)) ctx.depth++;
    return ctx;
  }

  async function ensureScanned(a) {
    if (a.virtualOf) { const m = agents.get(a.virtualOf); if (m) await ensureScanned(m); return; }
    if (a.tier < 2 || a.seen !== a.size) await advance(a);
  }

  /* ---------------------------------------------------------- answers */

  function summary(a, t = now()) {
    const o = agentSummary(a, contextOf(a), t);
    a.shown = o.status;
    return o;
  }
  /** Silence changes a status too, and nothing in the folder says so: running -> stalled / idle. */
  function noticeSilence() {
    const t = now();
    for (const a of agents.values()) if (a.shown === 'running' && agentState(a, contextOf(a), t).status !== 'running') touch(a);
  }

  function sessionJson(s, t, withAgents = true) {
    const list = [];
    let main = null;
    const counts = { agents: 0, running: 0, completed: 0, stopped: 0, failed: 0, stalled: 0, internal: 0 };
    let last = 0;
    let firstAt = Infinity;
    for (const key of s.agents) {
      const sum = summary(agents.get(key), t);
      if (sum.lastActivityAt > last) last = sum.lastActivityAt;
      if (sum.startedAt && sum.startedAt < firstAt) firstAt = sum.startedAt;
      if (sum.kind === 'main') { main = sum; continue; }
      list.push(sum);
      if (sum.internal) counts.internal++; else { counts.agents++; counts[sum.status]++; }
    }
    list.sort((x, y) => (x.startedAt || 0) - (y.startedAt || 0));
    return {
      id: s.id, title: (main && main.description) || s.id, startedAt: firstAt === Infinity ? null : firstAt, lastActivityAt: last,
      status: counts.running > 0 || (main && main.status === 'running') ? 'running' : 'idle',
      counts, main, agents: withAgents ? list : null,
      workflows: [...s.workflows.values()].map((w) => workflowSummary(w, list.filter((x) => x.workflow && x.workflow.runId === w.runId), { redact }, t)),
      agentsIncluded: withAgents,
    };
  }
  function projectLabel(p) {
    for (const sid of p.sessions) for (const k of sessions.get(sid).agents) { const a = agents.get(k); if (a.cwd) return a.cwd; }
    return p.slug;
  }

  const newestFirst = () => {
    const at = new Map();
    for (const s of sessions.values()) { let m = 0; for (const k of s.agents) m = Math.max(m, agents.get(k).mtimeMs); at.set(s, m); }
    return [...sessions.values()].sort((x, y) => at.get(y) - at.get(x)).map((s) => ({ s, at: at.get(s) }));
  };
  const agentsOf = (s) => [...s.agents].map((k) => agents.get(k)).filter((a) => a && !a.virtualOf);

  /** Tier 1 for these agents (what is known already is not read again). */
  async function lookAt(list, quiet) {
    const todo = list.filter((a) => a.tier < 1 && !closed);
    // By session, not by what is left to do: refresh() has already looked at the files that are being written.
    for (const sid of new Set(list.map((a) => a.sessionId))) { const s = sessions.get(sid); if (s && !s.looked) { s.looked = true; await readRuns(s); } }
    await pool(todo, 8, async (a) => { if (closed) return; try { await quickLook(a); if (!quiet) touch(a); } catch { /* unreadable: stays at tier 0 */ } });
  }

  let rest = null;
  /** Everything else, newest first, a session at a time, while the page is already usable. */
  function lookAtRest() {
    if (rest) return;
    rest = (async () => {
      let told = clock();
      for (const { s } of newestFirst()) {
        if (closed) return;
        await lookAt(agentsOf(s), true);
        if (clock() - told > 2000) { told = clock(); emit({ type: 'tree' }); }
        await pause();
      }
      emit({ type: 'tree' });
    })().catch(() => {});
  }

  /** What the tree shows with its agents listed: active in the last 24 h, and always the 3 newest. */
  function recent() {
    const cutoff = now() - 24 * 3600_000;
    return newestFirst().filter((x, i) => i < 3 || x.at >= cutoff).map((x) => x.s);
  }

  const agentsLeft = () => { for (const a of agents.values()) if (a.tier < 1) return true; return false; };

  async function tree() {
    await first();
    const shown = new Set(recent());
    await lookAt([...shown].flatMap(agentsOf));
    // Older sessions need their first rows for a title. The first view waits for some of them, not for all.
    await lookAt(newestFirst().slice(0, 40).map((x) => agents.get(x.s.id + '.main')).filter(Boolean), true);
    if (agentsLeft()) lookAtRest();
    const t = now();
    const out = [];
    for (const p of projects.values()) {
      const list = [...p.sessions].map((sid) => sessions.get(sid)).map((s) => sessionJson(s, t, shown.has(s))).sort((x, y) => y.lastActivityAt - x.lastActivityAt);
      out.push({ id: p.id, rootId: p.rootId, slug: p.slug, label: projectLabel(p), lastActivityAt: list.length ? list[0].lastActivityAt : 0, sessions: list });
    }
    out.sort((x, y) => y.lastActivityAt - x.lastActivityAt);
    return { rev, generatedAt: t, roots: roots.map((r) => ({ id: r.id, label: r.label })), projects: out };
  }

  /** Exact counters for everything in an opened session, one file at a time, while the page is in use. */
  function scanAhead(s) {
    const todo = agentsOf(s).filter((a) => a.tier < 2);
    if (todo.reduce((n, a) => n + a.size, 0) > T.scanAheadBytes) return;
    for (const a of todo) ahead = ahead.then(async () => { if (closed || a.tier >= 2 || agents.get(a.key) !== a) return; try { await advance(a); touch(a); } catch { /* unreadable */ } });
  }

  async function session(sid) {
    await first();
    const s = sessions.get(sid);
    if (!s) throw coded('not-found', 'unknown session');
    await lookAt(agentsOf(s));
    // The main conversation says who started whom, and holds the subagents of old versions.
    const main = agents.get(sid + '.main');
    if (main && main.size - main.cursor <= T.mainBytes) await ensureScanned(main).catch(() => {});
    scanAhead(s);
    const p = projects.get(s.projectId);
    const j = sessionJson(s, now());
    delete j.agentsIncluded;
    return { project: { id: p.id, label: projectLabel(p) }, session: j };
  }

  /* ----------------------------------------------------------- reading */

  function find(id) {
    const a = agents.get(id);
    if (!a) throw coded('not-found', 'unknown agent');
    return a;
  }

  async function readRows(a, table, i0, i1) {
    const events = [];
    let buf = null;
    let start = 0;
    let end = 0;
    for (let i = i0; i < i1; i++) {
      const off = table[i * 2];
      const len = table[i * 2 + 1];
      if (!buf || off < start || off + len > end) {
        // as many of the wanted rows as fit in one read
        let j = i;
        while (j + 1 < i1 && table[(j + 1) * 2] + table[(j + 1) * 2 + 1] - off <= CHUNK) j++;
        start = off;
        buf = await readFile(a, off, table[j * 2] + table[j * 2 + 1]);
        end = off + buf.length;
        if (buf.length < len) break; // the file shrank: the next listing resets this agent
      }
      rowToEvents(buf, off - start, off - start + len, off, { calls: a.calls, inline: Boolean(a.virtualOf), redact }, events);
    }
    return events;
  }

  function at(a, raw) {
    if (raw === null || raw === undefined || raw === '') return { off: 0, reset: false };
    const m = /^(\d{1,6})-(\d{1,15})$/.exec(raw);
    if (!m) throw coded('unreadable', 'bad cursor');
    const off = Number(m[2]);
    return Number(m[1]) !== a.gen || off > a.cursor ? { off: 0, reset: true } : { off, reset: false };
  }

  async function events(id, { from, before, tail, limit } = {}) {
    await first();
    const a = find(id);
    await ensureScanned(a);
    const per = Math.max(1, Math.min(PAGE.max, Number(limit) || PAGE.rows));
    const table = a.table; // a reset replaces it; new rows are only ever added at the end
    const rows = table.length / 2;
    let i0;
    let i1;
    let c = { reset: false };
    if (tail !== undefined || before !== undefined) {
      i1 = rows;
      if (before !== undefined) { c = at(a, before); if (!c.reset) i1 = rowIndexAt(table, c.off); }
      i0 = Math.max(0, i1 - Math.max(1, Math.min(PAGE.max, Number(tail) || per)));
    } else {
      c = at(a, from);
      i0 = rowIndexAt(table, c.off);
      i1 = Math.min(rows, i0 + per);
    }
    const gen = a.gen;
    const off = (i) => (i < rows ? table[i * 2] : a.cursor);
    const [f, n, p] = [off(i0), off(i1), i0 > 0 ? off(i0) : null];
    const list = await readRows(a, table, i0, i1);
    return { id: a.key, gen, from: gen + '-' + f, next: gen + '-' + n, prev: p === null ? null : gen + '-' + p, eof: i1 >= rows, reset: c.reset, rows: i1 - i0, totalRows: rows, events: list, agent: summary(a) };
  }

  /** The unclipped events of one row. `offset` must be a row start this index has recorded. */
  async function row(id, offset) {
    await first();
    const a = find(id);
    await ensureScanned(a);
    const i = rowIndexAt(a.table, offset);
    if (i >= a.table.length / 2 || a.table[i * 2] !== offset) throw coded('not-found', 'no such row');
    const len = a.table[i * 2 + 1];
    const o = parseLine(utf8.decode(await readFile(a, offset, offset + len)));
    if (!o) throw coded('unreadable', 'the row changed on disk');
    const evs = normalizeLine(o, { at: offset, len, full: true, calls: a.calls, inline: Boolean(a.virtualOf), redact: redact ? redactText : null });
    if (evs.some((e) => e.sensitive)) throw coded('unreadable', 'sensitive');
    return evs;
  }

  async function toolResult(sid, name) {
    await first();
    const s = sessions.get(sid);
    if (!s || !SPILL_RE.test(name)) throw coded('not-found', 'no such file');
    const max = 2 * 1024 * 1024;
    const u8 = await backend.read(s.root, `${s.slug}/${sid}/tool-results/${name}`, 0, max + 1);
    const text = utf8.decode(u8.subarray(0, max));
    return { text: redact ? redactText(text) : text, truncated: u8.length > max };
  }

  async function search(raw, { sessionId, limit } = {}) {
    await first();
    const q = String(raw ?? '');
    if (q.length < 2 || q.length > 200) throw coded('unreadable', 'q must be 2-200 characters');
    const needle = q.toLowerCase();
    const max = Math.max(1, Math.min(200, Number(limit) || 50));
    const t0 = clock();
    let list = [...agents.values()].filter((a) => !a.virtualOf);
    if (sessionId) {
      if (!sessions.has(sessionId)) throw coded('not-found', 'unknown session');
      list = list.filter((a) => a.sessionId === sessionId);
    }
    list.sort((x, y) => y.mtimeMs - x.mtimeMs);
    const esc = JSON.stringify(needle).slice(1, -1); // the needle as it looks inside JSON text
    const ascii = /^[\x20-\x7e]*$/.test(esc);
    const hits = [];
    let scanned = 0;
    let truncated = false;
    const rowHits = (a, u8, s, e, off) => {
      const k = classifyHead(L1(u8, s, Math.min(e, s + LIMITS.headWindow)));
      if (k.sure && ((k.lk === LK.ATTACHMENT && k.attType !== 'queued_command') || (k.lk === LK.BOOKKEEPING && !a.inline))) return; // injected context is not searched
      const o = parseLine(U8(u8, s, e));
      if (!o) return;
      let id = a.key;
      if (a.inline && (o.isSidechain === true || o.type === 'progress')) for (const key of a.inline) { const v = agents.get(key); if (v && v.table[rowIndexAt(v.table, off) * 2] === off) id = key; }
      for (const ev of normalizeLine(o, { at: off, len: e - s, full: true, inline: id !== a.key, redact: redact ? redactText : null })) {
        const hit = searchHit(id, ev, needle);
        if (!hit) continue;
        hits.push(hit);
        if (hits.length >= max) { truncated = true; return; }
      }
    };
    for (const a of list) {
      let pos = 0;
      let chunk = CHUNK;
      while (pos < a.size && !truncated) {
        const to = Math.min(a.size, pos + chunk);
        let u8;
        try { u8 = await readFile(a, pos, to); } catch { break; }
        const used = u8.lastIndexOf(10) + 1;
        if (!used) { if (to >= a.size || !u8.length) break; chunk *= 4; continue; }
        scanned += used;
        // Look at the whole slice first: most slices hold no match and need no splitting into rows.
        const text = (ascii ? latin1 : utf8).decode(u8.subarray(0, used)).toLowerCase();
        if (text.includes(esc)) {
          if (ascii) { // here one character is one byte, so a match leads straight to its row
            for (let i = text.indexOf(esc); i !== -1 && !truncated;) {
              const s = text.lastIndexOf('\n', i) + 1;
              const e = text.indexOf('\n', i);
              rowHits(a, u8, s, u8[e - 1] === 13 ? e - 1 : e, pos + s);
              i = text.indexOf(esc, e);
            }
          } else eachLine(u8, (s, e) => { if (!truncated && U8(u8, s, e).toLowerCase().includes(esc)) rowHits(a, u8, s, e, pos + s); });
        }
        pos += used;
        if (clock() - t0 > T.searchMs) truncated = true;
        else await pause();
      }
      if (truncated) break;
    }
    return { q, scope: sessionId ? 'session' : 'all', tookMs: Math.round(clock() - t0), scannedBytes: scanned, truncated, hits };
  }

  /* ---------------------------------------------------------------- live */

  /** Sessions worth asking about often: files that changed lately, and whatever is open. */
  function hotSessions(watched = []) {
    const t = now();
    const want = new Set();
    for (const id of watched) { const a = agents.get(id); if (a) want.add(a.sessionId); }
    for (const a of agents.values()) if (t - a.mtimeMs < T.hotMs) want.add(a.sessionId);
    return [...want].map((sid) => sessions.get(sid)).filter(Boolean).map((s) => ({ root: s.root, project: s.slug, session: s.id }));
  }

  return {
    ready: first, refresh, noticeSilence, hotSessions, tree, session, events, row, toolResult, search,
    summary: (id) => (agents.has(id) ? summary(agents.get(id)) : null),
    has: (id) => agents.has(id),
    get size() { return agents.size; },
    get rev() { return rev; },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    close() { closed = true; listeners.clear(); },
  };
}
