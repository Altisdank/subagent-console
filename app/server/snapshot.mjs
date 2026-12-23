// Snapshot export: ONE self-contained HTML file with one session's agents and everything they did.
// Opens from disk, in a chat preview, on a phone, or as a claude.ai artifact. The policy in the page
// allows exactly the one script written here and no network connection at all.
//
// What goes in is an allow-list. Injected context (system prompts, memory, reminders, skill lists,
// account details) is never copied, with or without redaction.
import fs from 'node:fs';
import path from 'node:path';
import { redactText } from '../core/normalize.mjs';
import { readRows } from './scan.mjs';
import { buildPage, safeJson, WEB_DIR } from './bundle.mjs';

export { inlineModules } from './bundle.mjs';

export const SNAPSHOT_FORMAT = 1;
export const DEFAULT_MAX_BYTES = 8 * 1024 * 1024; // an artifact may hold 16 MiB; phones prefer less

const KINDS = new Set(['prompt', 'thinking', 'text', 'tool_call', 'tool_result', 'report', 'error', 'meta']);
// The `system` events that are part of the conversation. The rest is injected context.
const SYSTEM_KINDS = new Set(['compact_summary', 'compact_boundary', 'task_notification', 'agent_report', 'agent_message', 'relayed_request', 'command', 'command_output', 'synthetic']);

/* -------------------------------------------------------- what is removed */

// Injected blocks can also stand inside an ordinary prompt or tool result. An opening tag without its
// end (the text was cut there) takes the rest of the text with it.
const BLOCKS = 'system-reminder|user_memory_snapshot|claude_code_memory_index|preferences|user_preferences|memory_application|claudeMd';
const RE_BLOCK = new RegExp(`<(${BLOCKS})\\b[^>]*>(?:[\\s\\S]*?</\\1>|[\\s\\S]*$)`, 'g');
const HAS_BLOCK = new RegExp(`<(?:${BLOCKS})\\b`);
const stripInjected = (s) => (HAS_BLOCK.test(s) ? s.replace(RE_BLOCK, '').replace(/\n{3,}/g, '\n\n').trim() : s);

// On top of redactText(): what identifies the person rather than opens a door.
const PERSONAL = [
  [/\b(?!git@)[A-Za-z0-9._%+-]+@(?!\d+(?:\.\d+)?x\.)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, '[redacted:email]'],
  [/\b((?:organi[sz]ation|account|org|user)[_-]?(?:uu)?id)(["'\\]*\s*[:=]\s*["'\\]*)[A-Za-z0-9_-]{8,}/gi, '$1$2[redacted]'],
  [/\b[A-Za-z]:(\\{1,2}|\/)Users\1(?:[^\\/"'<>|:*?\r\n]{1,40}(?=\1)|[^\\/\s"'<>|:*?]+)/g, '~'],
  [/(^|[^\w.~-])\/(?:home|Users)\/[^/\s"'\\:<>|)]+/g, '$1~'],
  [/(^|[/\\\s"'])(?:[A-Za-z]--Users|-Users|-home)-[^-/\\\s"']+/g, '$1~'], // the folder names Claude Code makes of those paths
];
function redactAll(s) {
  let t = redactText(s);
  if (t.length >= 6) for (const [re, to] of PERSONAL) t = t.replace(re, to);
  return t;
}

function mapStrings(v, fn) {
  if (typeof v === 'string') return fn(v);
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn));
  const o = {};
  for (const k of Object.keys(v)) o[k] = mapStrings(v[k], fn);
  return o;
}

/* ------------------------------------------------------ making it smaller */

const RESULT_CHARS = [8000, 4000, 2000, 1000, 500, 200];
const INPUT_CHARS = [4000, 2000, 1000, 500, 200];
const TEXT_CHARS = [16000, 8000, 4000, 2000, 1000];

function cut(s, max) { // never between the two halves of a surrogate pair
  const c = s.charCodeAt(max - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
}
function clipText(e, max) {
  return typeof e.text === 'string' && e.text.length > max ? { ...e, text: cut(e.text, max), chars: e.chars || e.text.length, truncated: true } : e;
}
const clipValue = (v, max) => mapStrings(v, (s) => (s.length > max + 24 ? `${cut(s, max)}… [+${s.length - max} chars]` : s));

/** One event at the given limits (null = as it is). */
function shrink(e, { result, input, text }) {
  if (e.kind === 'tool_result') return result === null ? e : clipText(e, result);
  if (e.kind === 'tool_call') return input === null ? e : { ...e, input: clipValue(e.input, input) };
  if (text === null) return e;
  const t = clipText(e, text);
  return t.structured ? { ...t, structured: clipValue(t.structured, input || text) } : t;
}

const jsonBytes = (v) => Buffer.byteLength(safeJson(v)) + 1;

/** The newest rows of `list` that fit in `room` bytes, plus everything before the agent's first own step. */
function keepNewest(list, sizes, room) {
  let head = 0;
  while (head < list.length && (list[head].kind === 'prompt' || list[head].kind === 'meta' || list[head].kind === 'system')) head++;
  let used = 0;
  for (let i = 0; i < head; i++) used += sizes[i];
  let from = list.length;
  while (from > head) {
    let row = from - 1; // whole rows only
    while (row > head && list[row - 1].at === list[from - 1].at) row--;
    let size = 0;
    for (let i = row; i < from; i++) size += sizes[i];
    if (used + size > room && from < list.length) break;
    used += size;
    from = row;
  }
  // A result whose call was left out says nothing: start at the next step instead.
  while (from > head && from < list.length - 1 && list[from].kind === 'tool_result') from++;
  return { kept: [...list.slice(0, head), ...list.slice(from)], dropped: from - head };
}

/**
 * Fit the events of all agents into `room` bytes: first shorter tool results, then shorter inputs, then
 * the oldest steps of the largest agents go, and only if the tasks and reports alone are too much are
 * they shortened, and at last whole agents (the least recently active) left out.
 * Returns { events, limits }; limits is null when nothing was changed.
 */
export function fitEvents(events, room, lastActivity = {}) {
  const ids = Object.keys(events);
  const at = { result: null, input: null, text: null };
  let now = events;
  const sum = () => ids.reduce((n, id) => n + now[id].reduce((m, e) => m + jsonBytes(e), 0), 0);
  const apply = () => { now = Object.fromEntries(ids.map((id) => [id, events[id].map((e) => shrink(e, at))])); return sum() <= room; };
  const report = (extra) => ({ resultChars: at.result, inputChars: at.input, textChars: at.text, droppedSteps: 0, agents: {}, leftOut: [], ...extra });

  if (sum() <= room) return { events, limits: null };
  for (const n of RESULT_CHARS) { at.result = n; if (apply()) return { events: now, limits: report() }; }
  for (const n of INPUT_CHARS) { at.input = n; if (apply()) return { events: now, limits: report() }; }

  const dropOldest = (list) => {
    const sizes = new Map(list.map((id) => [id, now[id].map(jsonBytes)]));
    const total = new Map(list.map((id) => [id, sizes.get(id).reduce((a, b) => a + b, 0)]));
    // One ceiling for all: small agents stay whole, the largest give up the most.
    let lo = 0;
    let hi = room;
    while (hi - lo > 256) { const mid = (lo + hi) / 2; if (list.reduce((n, id) => n + Math.min(total.get(id), mid), 0) <= room) lo = mid; else hi = mid; }
    const out = {};
    const agents = {};
    let bytes = 0;
    let dropped = 0;
    for (const id of list) {
      const k = total.get(id) <= lo ? { kept: now[id], dropped: 0 } : keepNewest(now[id], sizes.get(id), lo);
      out[id] = k.kept;
      bytes += k.kept.reduce((n, e) => n + jsonBytes(e), 0);
      if (k.dropped) { agents[id] = { dropped: k.dropped, kept: k.kept.length }; dropped += k.dropped; }
    }
    return { out, agents, dropped, fits: bytes <= room };
  };
  for (const n of [null, ...TEXT_CHARS]) {
    if (n !== null) { at.text = n; apply(); }
    const d = dropOldest(ids);
    if (d.fits) return { events: d.out, limits: report({ droppedSteps: d.dropped, agents: d.agents }) };
  }
  const order = [...ids].sort((x, y) => (lastActivity[y] || 0) - (lastActivity[x] || 0));
  for (let n = ids.length - 1; n >= 0; n--) {
    const d = dropOldest(order.slice(0, n));
    if (!d.fits && n > 0) continue;
    const leftOut = order.slice(n);
    return { events: { ...d.out, ...Object.fromEntries(leftOut.map((id) => [id, []])) }, limits: report({ droppedSteps: d.dropped, agents: d.agents, leftOut }) };
  }
  return { events: {}, limits: report({ leftOut: ids }) };
}

/* ------------------------------------------------------------ the export */

const TEXTS = {
  sv: { title: 'Subagent Console for Claude – sparad kopia', about: 'En sparad kopia av en Claude Code-session. Visar varje subagent och allt den gjorde: uppdraget, tankarna, vad den skrev, varje verktyg med resultat och slutrapporten. Sidan är en ögonblicksbild och uppdateras inte.' },
  en: { title: 'Subagent Console for Claude – saved copy', about: 'A saved copy of one Claude Code session. Shows every subagent and everything it did: its task, its thinking, what it wrote, every tool call with its result, and its final report. The page is a snapshot and does not update.' },
};

/**
 * exportSnapshot(index, options) -> { file, html?, bytes, agents, events, limits, redacted }
 *   file      where to write it; leave it out to get the page back as `html`
 *   session   session id; default: the most recently active one
 *   agents    only these (agent ids, with or without "<session>."; "main" = the main conversation)
 *   maxBytes  the largest file to make (default 8 MB)
 *   redact    mask keys, e-mail addresses and home folders; default: as the index was opened
 *   csp       false when the page goes to claude.ai, which sets its own policy
 */
export async function exportSnapshot(index, { file, session, agents, lang = 'sv', version = '0', maxBytes = DEFAULT_MAX_BYTES, redact = index.redact, csp = true, webDir = WEB_DIR } = {}) {
  let chosen = null;
  for (const p of index.tree().projects) for (const s of p.sessions) if (session ? s.id === session : !chosen || s.lastActivityAt > chosen.lastActivityAt) chosen = s;
  if (!chosen) throw new Error('no session to export');
  const sid = chosen.id;
  const only = agents && agents.length ? new Set(agents.map((a) => (String(a).includes('.') ? String(a) : sid + '.' + a))) : null;

  const clean = (s) => { const t = stripInjected(s); return redact ? redactAll(t) : t; };
  const raw = {};
  // The main conversation first, wanted or not: it names the others, says how they ended, and holds the oldest kind.
  const main = sid + '.main';
  for (const key of new Set([main, ...index.sessions.get(sid).agents])) {
    const a = index.agents.get(key);
    if (!a || (only && key !== main && !only.has(key))) continue;
    if (a.cwd === null && !a.virtualOf) index.quickLook(a); // the only step that learns the working folder, which names the project
    await index.ensureScanned(a);
  }
  // Read the tree after the scan: it then has exact counters, and agents found inside the main file.
  let sess = null;
  let project = null;
  for (const p of index.tree().projects) for (const s of p.sessions) if (s.id === sid) { sess = s; project = p; }
  const listed = [sess.main, ...(sess.agents || [])].filter((a) => a && (only ? only.has(a.id) : !a.internal));
  if (only && !listed.length) throw new Error('none of these agents are in the session');
  for (const { id } of listed) {
    const a = index.agents.get(id);
    raw[id] = readRows(a.path, a.table, 0, a.table.length / 2, { redact, calls: a.calls, inline: Boolean(a.virtualOf) })
      .filter((e) => KINDS.has(e.kind) || (e.kind === 'system' && SYSTEM_KINDS.has(e.subtype)))
      .map((e) => mapStrings(e, clean));
  }

  const ids = new Set(listed.map((a) => a.id));
  const tidy = (a) => ({ ...mapStrings(a, clean), parentId: a.parentId && ids.has(a.parentId) ? a.parentId : a.kind === 'main' ? null : sid + '.main' });
  const subs = listed.filter((a) => a.kind !== 'main').map(tidy);
  const counts = Object.fromEntries(Object.keys(sess.counts).map((k) => [k, k === 'agents' ? subs.length : subs.filter((a) => a.status === k).length]));
  const label = clean(project.label);
  const saved = {
    ...mapStrings(sess, clean), counts, main: sess.main && ids.has(sess.main.id) ? tidy(sess.main) : null, agents: subs, agentsIncluded: true,
    workflows: (sess.workflows || []).map((w) => ({ ...mapStrings(w, clean), agents: (w.agents || []).filter((x) => ids.has(x)) })),
  };
  const data = {
    format: SNAPSHOT_FORMAT, exportedAt: Date.now(), version, redacted: Boolean(redact), limits: null,
    tree: { rev: 0, generatedAt: Date.now(), roots: [], projects: [{ id: 'p0', rootId: 'r0', slug: label, label, lastActivityAt: project.lastActivityAt, sessions: [saved] }] },
    events: {},
  };

  const T = TEXTS[lang === 'en' ? 'en' : 'sv'];
  const copy = JSON.parse(fs.readFileSync(path.join(webDir, 'copy.json'), 'utf8'));
  const page = () => buildPage({ webDir, blocks: { 'sc-copy': copy, 'sc-data': data }, title: T.title, description: T.about, lang: lang === 'en' ? 'en' : 'sv', csp });
  const room = maxBytes - page().bytes - 4096 - ids.size * 120;
  if (room <= 0) throw new Error(`maxBytes is too small: the page itself needs ${Math.ceil((maxBytes - room) / 1024)} kB`);
  const fit = fitEvents(raw, room, Object.fromEntries(listed.map((a) => [a.id, a.lastActivityAt])));
  data.events = fit.events;
  data.limits = fit.limits && { maxBytes, ...fit.limits };

  const { html, bytes } = page();
  if (file) fs.writeFileSync(file, html);
  return {
    file: file || null, ...(file ? null : { html }), bytes, session: sid, agents: listed.length, redacted: data.redacted, limits: data.limits,
    events: Object.values(data.events).reduce((n, l) => n + l.length, 0),
  };
}
