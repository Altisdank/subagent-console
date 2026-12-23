// Snapshot export: ONE self-contained HTML file with one session's agents and everything they did.
// Opens from disk, in a chat preview, on a phone, or as a claude.ai artifact. The policy in the page
// allows exactly the one script written here and no network connection at all.
//
// What goes in is an allow-list. Injected context (system prompts, memory, reminders, skill lists,
// account details) is never copied, with or without redaction.
import fs from 'node:fs';
import os from 'node:os';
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
// end takes the rest of the text with it: the text was cut there. Only in words the model wrote itself,
// and that were not cut, is a lone tag just a mention of its name.
const BLOCKS = 'system-reminder|user_memory_snapshot|claude_code_memory_index|preferences|user_preferences|memory_application|claudeMd';
const RE_BLOCK = new RegExp(`<(${BLOCKS})\\b[^>]*>[\\s\\S]*?</\\1>`, 'g');
const RE_OPEN = new RegExp(`<(?:${BLOCKS})\\b[\\s\\S]*$`);
const HAS_BLOCK = new RegExp(`<(?:${BLOCKS})\\b`);
const LEFT_OUT = '[The rest is left out: context added by Claude Code]';
const OWN_WORDS = new Set(['text', 'thinking', 'report', 'tool_call']);
function stripInjected(s, ownWords) {
  if (!HAS_BLOCK.test(s)) return s;
  const t = s.replace(RE_BLOCK, '');
  return (ownWords && !/… \[\+\d+ chars\]$/.test(s) ? t : t.replace(RE_OPEN, LEFT_OUT)).replace(/\n{3,}/g, '\n\n').trim();
}

// On top of redactText(): more kinds of keys. Every pattern is anchored to a fixed word or prefix and
// bounded, because a log can hold megabytes of anything.
const SECRET = '(?:secret|token(?!s)|passw(?:or)?d|passphrase|pwd|(?:api|private|access|account|auth|secret)[_-]?key)';
const KEYS = [
  [/-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g, '[redacted:private-key]'],
  [/\b(?:[sr]k_(?:live|test)|whsec|npm|hf|gsk|r8|sbp|ntn|shp(?:at|ss|ca|pa)|lin_api|dop_v1)_[A-Za-z0-9]{20,}/g, '[redacted:key]'],
  [/\b(?:glpat|dckr_pat|figd|GOCSPX|xapp|pypi-AgE)[_-]?[A-Za-z0-9_-]{16,}/g, '[redacted:key]'],
  [/\b(?:ya29|hvs)\.[A-Za-z0-9_-]{20,}|\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|\bAGE-SECRET-KEY-1[A-Z0-9]{40,}|\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/g, '[redacted:key]'],
  [/\b(hooks\.slack\.com\/services|discord(?:app)?\.com\/api\/webhooks)\/[A-Za-z0-9/_-]{16,}/g, '$1/[redacted]'],
  // Authorization: <any scheme> <value>    Cookie: a=b; c=d
  [/\b(authorization["'\\]{0,4}\s{0,4}[:=]\s{0,4}["'\\]{0,4}(?:[a-z]{3,12}\s{1,4})?)(?=[a-z._~+/=-]{0,200}\d)[a-z0-9._~+/=-]{8,}/gi, '$1[redacted]'],
  [/\b((?:set-)?cookie["'\\]{0,4}\s{0,4}:\s{0,4}["'\\]{0,4})[^\s=;:"'\\]{1,80}=[^\r\n"'\\]+/gi, '$1[redacted]'],
  // NAME="a value with spaces, or; signs"  and JSON inside JSON: \"name\": \"value\"
  [new RegExp(`(${SECRET}(?:\\\\{0,8}["'])?\\s{0,8}[:=]\\s{0,8})(\\\\{0,8})(["'])(?:(?!\\2\\3)[^\\r\\n]){4,400}?\\2\\3`, 'gi'), '$1$2$3[redacted]$2$3'],
  // names that are too common to hide any value: only one with a digit in it that is not a path
  [/(?<![A-Za-z])((?:pass|pwd|passphrase|(?:auth|account)[_-]?key)["']?\s{0,3}[:=]\s{0,3}["']?)(?![/~.$<({[\\]|[A-Za-z]:[\\/])(?=[^\s"',;&]{0,200}\d)[^\s"',;&]{8,}/gi, '$1[redacted]'],
  [/([?&](?:sig|signature|x-(?:amz|goog)-signature)=)[^\s"'&]{16,}/gi, '$1[redacted]'], // signed addresses
  // --password value    curl -u name:value    "the password is value"
  [/(\s--?(?:password|passwd|pass|token|secret|api-?key|auth-token|access-token|client-secret)[ =]["']?)[^\s"'<${[-][^\s"']{5,}/gi, '$1[redacted]'],
  [/(\s(?:-u|--user)[ =]["']?[\w.@-]{1,64}:)(?!\d{1,8}\b)[^\s"']{4,}/g, '$1[redacted]'],
  [/\b((?:password|passwd|passphrase)\s{1,4}(?:is\s{1,4})?["'`]?)(?=[^\s"'`]{0,100}\d)(?=[^\s"'`]{0,100}[a-z])[^\s"'`,;]{6,}/gi, '$1[redacted]'],
];

// What identifies the person rather than opens a door.
const UUID = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const NAME = '(?:[^\\\\/\\s"\'<>|:*?%]+(?: [^\\\\/\\s"\'<>|:*?%]+){0,3}(?=[\\\\/%])|[^\\\\/\\s"\'<>|:*?%)]+)'; // Windows lets a folder name hold spaces
const PERSONAL = [
  [/\b(?!git@)[A-Za-z0-9._%+-]{1,64}(?:@|%40)(?!\d+(?:\.\d+)?x\.)[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}\b/g, '[redacted:email]'],
  [/(?<![A-Za-z])((?:organi[sz]ation|account|org|user)[_-]?(?:uu)?id)(["'\\]*\s*[:=]\s*["'\\]*)[A-Za-z0-9_-]{8,}/gi, '$1$2[redacted]'],
  [new RegExp(`(?<![A-Za-z])((?:organi[sz]ation|account|org|user)["'\\\\]*\\s*[:=]\\s*["'\\\\]*)${UUID}`, 'gi'), '$1[redacted]'],
  [new RegExp(`${UUID}_${UUID}`, 'gi'), '[redacted]'], // <organisation>_<account>: folders in ~/.claude/plugins/synced
  [new RegExp(`\\b[a-z](?::|%3A)(\\\\{1,8}|/|%5C|%2F)Users\\1${NAME}`, 'gi'), '~'],
  [new RegExp(`(^|[^\\w.~-])(?:/mnt|/cygdrive)?/[a-z]/Users/${NAME}`, 'gi'), '$1~'], // the same folder in Git Bash and WSL
  [/(\\{1,8}wsl(?:\$|\.localhost)\\{1,8}[^\\\s"']{1,60}\\{1,8}home)\\{1,8}[^\\\s"'<>|:*?]+/gi, '~'],
  [/(^|[^\w.~-])(?:\/var)?\/(?:home|Users)\/[^/\s"'\\:<>|)]+/g, '$1~'],
  [/%2F(?:home|Users)%2F[^%\s"'&]+/g, '~'],
  [/(^|[/\\\s"'])(?:-mnt)?(?:[A-Za-z]-|-[a-z])?-(?:Users|home)-[^-/\\\s"']+/g, '$1~'], // the folder names Claude Code makes of those paths
  [/\b((?:USERNAME|LOGNAME|USER|HOMEPATH)=)(?![$"'\s])[^\s"';&]+/g, '$1[redacted]'],
];

/**
 * What only this computer and this log can tell: the account's own ids, and how Claude Code writes the
 * home folder in the name of a log folder ("C--Users-Anna-Berg": where the name ends cannot be seen there).
 */
function ownNames(files, folders) {
  const names = new Set();
  const buf = Buffer.allocUnsafe(1 << 20);
  for (const file of files) { // the row that says whose account it is stands near the start
    let fd;
    try { fd = fs.openSync(file, 'r'); } catch { continue; }
    try { for (const m of buf.latin1Slice(0, fs.readSync(fd, buf, 0, buf.length, 0)).matchAll(/"(?:organization|account)Uuid":"([A-Za-z0-9_-]{8,64})"/g)) names.add(m[1]); } catch { /* locked */ } finally { fs.closeSync(fd); }
  }
  const slugs = new Set();
  for (const f of folders) {
    const home = f && /^(?:[A-Za-z]:[\\/]|\/(?:mnt\/[a-z]\/)?)(?:home|Users)[\\/][^\\/]+/i.exec(f);
    if (home) slugs.add(home[0].replace(/[^A-Za-z0-9]/g, '-'));
  }
  const longest = (set) => [...set].sort((a, b) => b.length - a.length);
  return [...longest(slugs).map((x) => [x, '~']), ...longest(names).map((x) => [x, '[redacted]'])];
}

function redactAll(s, own = []) {
  let t = redactText(s);
  if (t.length < 6) return t;
  for (const [text, to] of own) if (t.includes(text)) t = t.replaceAll(text, to);
  for (const [re, to] of KEYS) t = t.replace(re, to);
  for (const [re, to] of PERSONAL) t = t.replace(re, to);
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

const TITLE = 'Subagent Console for Claude – saved copy';
const ABOUT = 'A saved copy of one Claude Code session. Shows every subagent and everything it did: its task, its thinking, what it wrote, every tool call with its result, and its final report. The page is a snapshot and does not update.';

/**
 * exportSnapshot(index, options) -> { file, html?, bytes, agents, events, limits, redacted }
 *   file      where to write it; leave it out to get the page back as `html`
 *   session   session id; default: the most recently active one
 *   agents    only these (agent ids, with or without "<session>."; "main" = the main conversation)
 *   maxBytes  the largest file to make (default 8 MB)
 *   redact    mask keys, e-mail addresses and home folders; default: as the index was opened
 *   csp       false when the page goes to claude.ai, which sets its own policy
 */
export async function exportSnapshot(index, { file, session, agents, version = '0', maxBytes = DEFAULT_MAX_BYTES, redact = index.redact, csp = true, webDir = WEB_DIR } = {}) {
  let chosen = null;
  for (const p of index.tree().projects) for (const s of p.sessions) if (session ? s.id === session : !chosen || s.lastActivityAt > chosen.lastActivityAt) chosen = s;
  if (!chosen) throw new Error('no session to export');
  const sid = chosen.id;
  const only = agents && agents.length ? new Set(agents.map((a) => (String(a).includes('.') ? String(a) : sid + '.' + a))) : null;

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
  const mine = [...index.sessions.get(sid).agents].map((k) => index.agents.get(k)).filter(Boolean);
  const own = redact ? ownNames(new Set(mine.map((a) => a.path)), [os.homedir(), ...mine.map((a) => a.cwd)]) : [];
  const clean = (s, ownWords) => { const t = stripInjected(s, ownWords); return redact ? redactAll(t, own) : t; };
  const listed = [sess.main, ...(sess.agents || [])].filter((a) => a && (only ? only.has(a.id) : !a.internal));
  if (only && !listed.length) throw new Error('none of these agents are in the session');
  for (const { id } of listed) {
    const a = index.agents.get(id);
    raw[id] = readRows(a.path, a.table, 0, a.table.length / 2, { redact, calls: a.calls, inline: Boolean(a.virtualOf) })
      .filter((e) => KINDS.has(e.kind) || (e.kind === 'system' && SYSTEM_KINDS.has(e.subtype)))
      .map((e) => mapStrings(e, (s) => clean(s, OWN_WORDS.has(e.kind) && !e.truncated)));
  }

  const ids = new Set(listed.map((a) => a.id));
  const tidy = (a) => ({ ...mapStrings(a, (s) => clean(s)), parentId: a.parentId && ids.has(a.parentId) ? a.parentId : a.kind === 'main' ? null : sid + '.main' });
  const subs = listed.filter((a) => a.kind !== 'main').map(tidy);
  const counts = Object.fromEntries(Object.keys(sess.counts).map((k) => [k, k === 'agents' ? subs.length : subs.filter((a) => a.status === k).length]));
  const label = clean(project.label);
  const saved = {
    ...mapStrings(sess, (s) => clean(s)), counts, main: sess.main && ids.has(sess.main.id) ? tidy(sess.main) : null, agents: subs, agentsIncluded: true,
    workflows: (sess.workflows || []).map((w) => ({ ...mapStrings(w, (s) => clean(s)), agents: (w.agents || []).filter((x) => ids.has(x)) })),
  };
  const data = {
    format: SNAPSHOT_FORMAT, exportedAt: Date.now(), version, redacted: Boolean(redact), limits: null,
    tree: { rev: 0, generatedAt: Date.now(), roots: [], projects: [{ id: 'p0', rootId: 'r0', slug: label, label, lastActivityAt: project.lastActivityAt, sessions: [saved] }] },
    events: {},
  };

  const copy = JSON.parse(fs.readFileSync(path.join(webDir, 'copy.json'), 'utf8'));
  const page = () => buildPage({ webDir, blocks: { 'sc-copy': copy, 'sc-data': data }, title: TITLE, description: ABOUT, csp });
  const room = maxBytes - page().bytes - 4096 - ids.size * 120;
  if (room <= 0) throw new Error(`maxBytes is too small: the page itself needs ${Math.ceil((maxBytes - room) / 1024)} kB`);
  const fit = fitEvents(raw, room, Object.fromEntries(listed.map((a) => [a.id, a.lastActivityAt])));
  data.events = fit.events;
  data.limits = fit.limits && { maxBytes, ...fit.limits };

  const { html, bytes } = page();
  if (file) fs.writeFileSync(file, html, { mode: 0o600 }); // as private as the logs themselves
  return {
    file: file || null, ...(file ? null : { html }), bytes, session: sid, agents: listed.length, redacted: data.redacted, limits: data.limits,
    events: Object.values(data.events).reduce((n, l) => n + l.length, 0),
  };
}
