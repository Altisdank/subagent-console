// Subagent Console - shared core.
// Isomorphic ES module: no imports, no Node APIs, no DOM APIs. Runs unchanged in Node >= 18.3, in a
// browser (served or inlined in one file) and inside the Claude Code mod, whose interpreter has no
// JIT: work on long strings must stay in native calls (indexOf, slice, regex, JSON.parse).
//
// Layers:
//   1. classifyHead()   - decide what a JSONL line is from its first bytes, WITHOUT JSON.parse
//   2. normalizeLine()  - turn one parsed line into 0..n normalised events (the model the UI renders)
//   3. addEventsToStats() / addWindowsToStats() - cheap per-agent counters and "where in its work is it" (createStats & co)
//   4. agentState() / agentSummary() / workflowSummary() - what the tree shows, for every host alike
//   5. redaction and whole-text helpers

export const CORE_VERSION = 2;

/* ------------------------------------------------------------------ limits */

export const LIMITS = {
  text: 32768, // prompt / assistant text / thinking / report kept inline up to this many chars
  result: 16384, // tool_result text kept inline
  input: 8192, // any single string inside a tool input kept inline
  systemPreview: 400, // injected context: only a preview travels in the event list
  headWindow: 768, // bytes of a line looked at by classifyHead()
  tailWindow: 2048, // bytes at the end of a line looked at by the window extractors
  bigLine: 65536, // lines longer than this are never JSON.parsed by the index scan
};

/* ------------------------------------------------- 1. cheap classification */

export const LK = { OTHER: 0, ASSISTANT: 1, USER: 2, ATTACHMENT: 3, SYSTEM: 4, BOOKKEEPING: 5 };

// Every pattern below contains UNESCAPED double quotes. Inside a JSON string value a quote is
// always written as \" , so these patterns can only match JSON *structure*, never text that an
// agent or a user wrote. That is what makes substring tests on raw lines safe.
const P_TYPE0 = '{"type":"';
const P_ATT_OBJ = '"attachment":{';
const P_ATT_TYPE = '"type":"attachment"';
const P_MSG = '"message":{';
const P_USER = '"type":"user"';
const P_ASSISTANT = '"type":"assistant"';
const P_SYSTEM = '"type":"system"';
const P_ROLE_A = '"role":"assistant"';
const P_ROLE_U = '"role":"user"';
const P_BLOCK = '"content":[{"type":"';
const P_PROGRESS = '"type":"progress"';
const P_NO_THOUGHTS = '"content":[{"type":"thinking","thinking":""';
const P_RESULT_ID = '"tool_use_id":"';
const RE_CALL = /"content":\[\{"type":"tool_use","id":"([^"\\]{1,200})","name":"([^"\\]{1,200})"/;

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function strAfter(h, pat, from) {
  const i = h.indexOf(pat, from || 0);
  if (i === -1) return null;
  const s = i + pat.length;
  const e = h.indexOf('"', s);
  return e === -1 ? null : h.slice(s, e);
}

/**
 * Classify a line from its head window (first LIMITS.headWindow bytes decoded as latin1/ASCII).
 * Returns { lk, sure, ... }. `sure:false` means "could not tell - JSON.parse it". Only the rows that
 * make up nearly all of a transcript are ever `sure`: attachments, bookkeeping, ordinary tool calls,
 * tool results and empty thinking. Everything a person or an agent WROTE is parsed.
 */
export function classifyHead(h) {
  const out = { lk: LK.OTHER, sure: false, type: null, block: null, tool: null, callId: null, msgId: null, attType: null, content: null };
  if (h.charCodeAt(0) !== 123 /* { */) return out;

  if (h.startsWith(P_TYPE0)) {
    // Bookkeeping rows ("queue-operation", "data-flow-records", "summary", ...) and writers that
    // put "type" first.
    const t = strAfter(h, P_TYPE0, 0);
    out.type = t;
    if (t === 'user') out.lk = LK.USER;
    else if (t === 'assistant') out.lk = LK.ASSISTANT;
    else if (t === 'attachment') out.lk = LK.ATTACHMENT;
    else if (t === 'system') out.lk = LK.SYSTEM;
    else out.lk = LK.BOOKKEEPING;
    out.sure = t !== null;
  } else {
    // Conversation rows start with {"parentUuid":...,"isSidechain":... ; the key that follows
    // decides. Take the EARLIEST structural marker. It normally sits in the first ~200 chars, so
    // look at a short prefix first and at the whole window only if that finds nothing.
    const full = h;
    if (h.length > 288) h = h.slice(0, 288);
    let best = h.length;
    let lk = LK.OTHER;
    let i = h.indexOf(P_ATT_OBJ);
    if (i !== -1 && i < best) { best = i; lk = LK.ATTACHMENT; }
    i = h.indexOf(P_ATT_TYPE);
    if (i !== -1 && i < best) { best = i; lk = LK.ATTACHMENT; }
    i = h.indexOf(P_USER);
    if (i !== -1 && i < best) { best = i; lk = LK.USER; }
    i = h.indexOf(P_ASSISTANT);
    if (i !== -1 && i < best) { best = i; lk = LK.ASSISTANT; }
    i = h.indexOf(P_SYSTEM);
    if (i !== -1 && i < best) { best = i; lk = LK.SYSTEM; }
    i = h.indexOf(P_PROGRESS);
    if (i !== -1 && i < best) { best = i; lk = LK.BOOKKEEPING; }
    i = h.indexOf(P_MSG);
    if (i !== -1 && i < best) {
      // "message" comes before "type" (assistant rows of the current format): look at the role.
      const a = h.indexOf(P_ROLE_A, i);
      const u = h.indexOf(P_ROLE_U, i);
      if (a !== -1 && (u === -1 || a < u)) { best = i; lk = LK.ASSISTANT; }
      else if (u !== -1) { best = i; lk = LK.USER; }
    }
    if (lk === LK.OTHER && full.length > h.length) {
      // rare: long cwd / unusual key order pushed the marker out of the prefix
      h = full;
      best = h.length;
      for (const [pat, kind] of [[P_ATT_OBJ, LK.ATTACHMENT], [P_ATT_TYPE, LK.ATTACHMENT], [P_USER, LK.USER], [P_ASSISTANT, LK.ASSISTANT], [P_SYSTEM, LK.SYSTEM], [P_PROGRESS, LK.BOOKKEEPING]]) {
        const j = h.indexOf(pat);
        if (j !== -1 && j < best) { best = j; lk = kind; }
      }
      const mj = h.indexOf(P_MSG);
      if (mj !== -1 && mj < best) {
        const a2 = h.indexOf(P_ROLE_A, mj);
        const u2 = h.indexOf(P_ROLE_U, mj);
        if (a2 !== -1 && (u2 === -1 || a2 < u2)) lk = LK.ASSISTANT;
        else if (u2 !== -1) lk = LK.USER;
      }
    }
    h = full;
    out.lk = lk;
    out.sure = lk !== LK.OTHER;
  }

  if (out.lk === LK.ATTACHMENT) {
    const i = h.indexOf(P_ATT_OBJ);
    if (i !== -1) out.attType = strAfter(h, '"type":"', i + P_ATT_OBJ.length - 1);
    if (out.attType === 'queued_command') out.sure = false; // something said while the agent was busy: read it all
  } else if (out.lk === LK.ASSISTANT) {
    out.msgId = strAfter(h, '"id":"msg_', 0);
    if (out.msgId !== null) out.msgId = 'msg_' + out.msgId;
    out.block = strAfter(h, P_BLOCK, 0);
    if (out.block === 'tool_use') {
      const m = RE_CALL.exec(h);
      if (m) { out.callId = m[1]; out.tool = m[2]; }
    }
  } else if (out.lk === LK.USER) {
    // The FIRST "content": after "message":{ is the message content: a string (prompt) or blocks.
    const mi = h.indexOf(P_MSG);
    const ci = mi === -1 ? -1 : h.indexOf('"content":', mi);
    if (ci !== -1) {
      const ch = h.charCodeAt(ci + 10);
      if (ch === 34 /* " */) out.content = 'string';
      else if (ch === 91 /* [ */) {
        out.content = 'blocks';
        out.block = strAfter(h, P_BLOCK, ci) || (h.indexOf(P_RESULT_ID, ci) !== -1 ? 'tool_result' : null);
        if (out.block !== 'tool_result' && h.indexOf('"type":"tool_result"', ci) !== -1) out.block = 'tool_result';
        if (out.block === 'tool_result') out.callId = strAfter(h, P_RESULT_ID, ci);
      }
    }
    // Prompts, notifications, reminders, interrupts: few, small and full of special cases.
    if (out.block !== 'tool_result' || out.callId === null) out.sure = false;
  }
  // Principle: a cheap test may only answer "certainly X". Anything unusual is handed to JSON.parse.
  if (out.lk === LK.SYSTEM) out.sure = false;
  else if (out.lk === LK.ASSISTANT) {
    if (out.msgId === null) out.sure = false;
    else if (out.block === 'thinking') out.sure = h.indexOf(P_NO_THOUGHTS) !== -1;
    else if (out.block === 'tool_use') out.sure = out.tool !== null && out.callId !== null && !has(SPAWN_TOOLS, out.tool);
    else out.sure = false;
  }
  return out;
}

const RE_TS_ANCHOR = /"uuid":"([0-9a-fA-F-]{8,40})","timestamp":"([^"]{10,40})"/;
const RE_TS_ANY = /"timestamp":"(\d{4}-\d\d-\d\dT[^"]{8,30})"/;

/** Find the row timestamp in a head or tail window. Returns epoch ms or null. */
export function tsFromWindow(w) {
  const m = RE_TS_ANCHOR.exec(w) || RE_TS_ANY.exec(w);
  if (!m) return null;
  const t = Date.parse(m[m.length - 1]);
  return Number.isNaN(t) ? null : t;
}

const RE_USAGE = /"usage":\{/g;
const RE_NUM = (k) => new RegExp('"' + k + '":(\\d+)');
const RE_IN = RE_NUM('input_tokens');
const RE_OUT = RE_NUM('output_tokens');
const RE_CR = RE_NUM('cache_read_input_tokens');
const RE_CW = RE_NUM('cache_creation_input_tokens');
const RE_TH = RE_NUM('thinking_tokens');
const RE_STOP = /"stop_reason":"([a-z_]+)"/;

/** Pull usage + stop_reason out of the tail window of an assistant row (no JSON.parse). */
export function usageFromWindow(w) {
  RE_USAGE.lastIndex = 0;
  let at = -1;
  let m;
  while ((m = RE_USAGE.exec(w)) !== null) at = m.index; // last "usage":{ in the window
  if (at === -1) return null;
  const u = w.slice(at, at + 1200);
  const num = (re) => { const x = re.exec(u); return x ? Number(x[1]) : 0; };
  const stop = RE_STOP.exec(w);
  return {
    in: num(RE_IN), out: num(RE_OUT), cacheRead: num(RE_CR), cacheWrite: num(RE_CW), thinking: num(RE_TH),
    stop: stop ? stop[1] : null,
  };
}

/* ------------------------------------------------------------- 2. events */

export const KINDS = ['prompt', 'thinking', 'text', 'tool_call', 'tool_result', 'report', 'system', 'error', 'meta'];

// Tools whose call IS the agent's final answer.
export const REPORT_TOOLS = { SubagentHandback: 'message', StructuredOutput: null };
// Tools that start other agents. "Task" is the name "Agent" had before Claude Code 2.1.63.
export const SPAWN_TOOLS = { Agent: 'agent', Task: 'agent', Workflow: 'workflow' };
// Attachment payloads that must never leave the machine, not even as a preview.
export const SENSITIVE_ATTACHMENTS = { credential_org: 1, prompt_snapshot: 1, cowork_memory_context: 1, session_context: 1, instructions: 1 };
// The only picture types that are ever handed to a page.
export const IMAGE_TYPES = { 'image/png': 1, 'image/jpeg': 1, 'image/gif': 1, 'image/webp': 1 };

function clipStr(s, max) {
  if (s.length <= max) return s;
  const c = s.charCodeAt(max - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max); // do not cut an emoji in half
}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** JSON.parse for one transcript line: null for damaged rows and for rows that are not an object. */
export function parseLine(s) {
  try {
    const o = JSON.parse(s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);
    return isObj(o) ? o : null;
  } catch { return null; }
}

function compactUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const d = u.output_tokens_details || {};
  const o = {
    in: u.input_tokens || 0,
    out: u.output_tokens || 0,
    cacheRead: u.cache_read_input_tokens || 0,
    cacheWrite: u.cache_creation_input_tokens || 0,
    thinking: d.thinking_tokens || 0,
  };
  o.total = o.in + o.out + o.cacheRead + o.cacheWrite;
  return o;
}

const RE_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** What an event says about a picture. The picture itself (`src`) only travels in an unclipped row. */
function imageInfo(b, full) {
  const s = isObj(b.source) ? b.source : {};
  const type = typeof s.media_type === 'string' ? s.media_type : null;
  const data = typeof s.data === 'string' ? s.data : '';
  const o = { type, bytes: Math.floor((data.length * 3) / 4), ok: s.type === 'base64' && data !== '' && type !== null && has(IMAGE_TYPES, type) };
  if (full && o.ok) {
    if (RE_BASE64.test(data)) o.src = 'data:' + type + ';base64,' + data;
    else o.ok = false;
  }
  return o;
}

/** Flatten message / tool_result content (string | blocks) to text, pictures and a count of the rest. */
export function flattenContent(c, full) {
  if (typeof c === 'string') return { text: c, images: [], other: 0 };
  const parts = [];
  const images = [];
  let other = 0;
  if (Array.isArray(c)) {
    for (const b of c) {
      if (typeof b === 'string') parts.push(b);
      else if (b && b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
      else if (b && b.type === 'image') images.push(imageInfo(b, full));
      else if (b && b.type === 'tool_reference' && b.tool_name) parts.push('[tool] ' + b.tool_name);
      else other++;
    }
  }
  return { text: parts.join('\n'), images, other };
}

/** One human line that says what a tool call does. Shared so every surface labels calls alike. */
export function summarizeCall(tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  const one = (s) => {
    const t = String(s).slice(0, 600).replace(/\s+/g, ' ').trim();
    return t.length > 120 ? clipStr(t, 117) + '...' : t;
  };
  const base = (p) => String(p).split(/[\\/]/).pop();
  switch (tool) {
    case 'Bash': case 'PowerShell': return one(i.description || i.command || '');
    case 'Read': case 'Write': case 'Edit': case 'NotebookEdit': return one(base(i.file_path || i.notebook_path || ''));
    case 'Grep': case 'Glob': return one(i.pattern || '');
    case 'WebFetch': return one(i.url || '');
    case 'WebSearch': case 'ToolSearch': return one(i.query || '');
    case 'Agent': case 'Task': return one(i.description || i.subagent_type || '');
    case 'Skill': return one(i.skill || '');
    case 'TaskCreate': return one(i.subject || '');
    default: {
      for (const k of Object.keys(i)) if (typeof i[k] === 'string' && i[k]) return one(i[k]);
      return '';
    }
  }
}

// Copy a tool input: long strings are cut (max > 0) and every string goes through `R` (redaction).
function mapInput(v, max, R, depth, key) {
  if (typeof v === 'string') {
    if (R) v = key && v.length >= 6 && RE_SECRET_NAME.test(key) ? '[redacted]' : R(v);
    return max && v.length > max ? clipStr(v, max) + `… [+${v.length - max} chars]` : v;
  }
  if (v === null || typeof v !== 'object') return v;
  if (depth > (max ? 6 : 60)) return '[…]';
  if (Array.isArray(v)) return (max ? v.slice(0, 200) : v).map((x) => mapInput(x, max, R, depth + 1, null));
  const o = {};
  for (const k of Object.keys(v)) if (k !== '__proto__') o[k] = mapInput(v[k], max, R, depth + 1, k);
  return o;
}

const RE_INTERRUPT = /^\[Request interrupted by user/;
// Anchored: a spilled result always STARTS with this marker, so the regex never walks a long text.
const RE_PERSISTED = /^<persisted-output>\s*Output too large \(([^)]+)\)\. Full output saved to: ([^\n]+)/;
// Workflow agents: one header line, then the text with every line indented by two spaces.
const RE_HARNESS = /^\[Workflow harness [^\]]{1,8}(user request|computed task)\][^\n]*(?:\n|$)/;
const RE_FOLLOW_UP = /^The coordinator sent a message while you were working:\n([\s\S]*?)(?:\n\nAddress this before completing your current task\.\s*)?$/;
// A cloud session that goes on from an older one starts with a summary, not with something the person said.
const RE_CONTINUED = /^\[Continuing from a previous session\]\s*\n/;
// How a command ends that Claude Code itself killed on its way out. No field says so, only this text (2.1.356).
const KILLED = 'Error: Exit code 137';
const SHUT_DOWN = 'This command was cut off: it was killed while Claude Code was shutting down';
const RE_COMMAND = /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|bash-input|bash-stdout|bash-stderr)>/;
const RE_AGENT_TAIL = /(?:^|\n)agentId: ([A-Za-z0-9_-]{1,80})/;
const RE_LAUNCHED_TEXT = /(?:^|\n)\s*Async agent launched/;
// The call came back at once and the agent goes on by itself: async_launched, remote_launched, teammate_spawned.
const RE_LAUNCHED = /_(?:launched|spawned)$/;

// Rough size of hidden thinking from the length of its signature, for rows that carry no token count
// (least squares over 1,701 real blocks, median error 7 %).
const tokensFromSignature = (n) => Math.max(0, Math.round(0.2932 * n - 269));

/**
 * What a thinking block holds:
 *   summary     a prose summary written for display ("showThinkingSummaries")
 *   highlights  headlines of the thinking
 *   update      NOT thinking: a short progress note to the person
 *   text        the thinking itself (older versions)
 *   hidden      the words were not stored, only time and tokens
 *   redacted    encrypted by the API for safety reasons
 */
export function thinkingState(block, display) {
  if (block.type === 'redacted_thinking') return 'redacted';
  if (typeof block.thinking !== 'string' || block.thinking.trim() === '') return 'hidden';
  return display === 'summarized' ? 'summary' : display === 'highlights' ? 'highlights' : display === 'updates' ? 'update' : 'text';
}

/** Fields of a <task-notification> block (a background agent, workflow or shell ended). */
export function parseNotification(text) {
  const tag = (name) => {
    const a = text.indexOf('<' + name + '>');
    if (a === -1) return null;
    const from = a + name.length + 2;
    const b = text.indexOf('</' + name + '>', from);
    return b === -1 ? null : text.slice(from, b);
  };
  return { taskId: tag('task-id'), toolUseId: tag('tool-use-id'), status: tag('status'), summary: tag('summary'), result: tag('result') };
}

function ev(base, n, kind, extra) {
  const e = { id: n === 0 ? base.id : base.id + '#' + n, ts: base.ts, kind };
  if (base.at !== undefined) e.at = base.at;
  return Object.assign(e, extra);
}

/**
 * Normalise ONE parsed transcript line into events.
 *   o    - the parsed JSON object
 *   ctx  - { at?: byte offset of the line (the cursor), len?: byte length, full?: bool (no clipping,
 *            pictures included), redact?: (text) => text, inline?: bool (the row was routed to a
 *            subagent that lives inside another transcript), calls?: Map(callId -> {tool, ts}) }
 * Signatures, raw picture data (outside `full`) and account data never enter an event.
 */
/** JSON a person can read. Nesting thousands deep makes JSON.stringify throw; one such row must not stop the rest. */
function pretty(v) { try { return JSON.stringify(v, null, 2) || ''; } catch { return '(nested too deeply to show)'; } }

export function normalizeLine(o, ctx) {
  const c = ctx || {};
  const out = [];
  if (!isObj(o)) return out;
  const tsNum = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
  const base = { id: typeof o.uuid === 'string' ? o.uuid : c.at !== undefined ? 'L' + c.at : 'L?', ts: Number.isNaN(tsNum) ? null : tsNum, at: c.at };
  const R = c.redact || null;
  const T = (s, max) => {
    let t = typeof s === 'string' ? s : s == null ? '' : String(s);
    if (R) t = R(t);
    return c.full ? t : clipStr(t, max);
  };
  const IN = (v) => mapInput(v, c.full ? 0 : LIMITS.input, R, 0, null); // also stops at a depth that JSON can carry
  // text + "there is more" in one step
  const body = (s, max) => (!c.full && s.length > max ? { text: T(s, max), chars: s.length, truncated: true } : { text: T(s, max) });
  let n = 0;
  const add = (kind, extra) => { const e = ev(base, n++, kind, extra); out.push(e); return e; };

  // Text that arrived in a user row or a queued message; `x` says who sent it.
  const incoming = (text, x) => {
    const origin = isObj(x.origin) ? x.origin : {};
    if (text.startsWith('<task-notification>')) {
      const p = parseNotification(text);
      return add('system', { subtype: 'task_notification', notification: { taskId: p.taskId, toolUseId: p.toolUseId, status: p.status }, ...body([p.summary, p.result].filter(Boolean).join('\n\n'), LIMITS.result) });
    }
    if (origin.kind === 'peer') {
      const report = origin.handback === true;
      const e = add('system', { subtype: report ? 'agent_report' : 'agent_message', agentId: typeof origin.from === 'string' ? origin.from : null, ...body(report && typeof origin.handbackReportText === 'string' ? origin.handbackReportText : text, LIMITS.text) });
      if (typeof origin.name === 'string') e.name = origin.name;
      return e;
    }
    if (origin.kind === 'coordinator') {
      const m = RE_FOLLOW_UP.exec(text);
      return add('prompt', { from: 'parent', followUp: true, ...body(m ? m[1] : text, LIMITS.text) });
    }
    return null;
  };

  switch (o.type) {
    case 'assistant': {
      const m = isObj(o.message) ? o.message : {};
      const blocks = Array.isArray(m.content) ? m.content : typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : [];
      const synthetic = m.model === '<synthetic>'; // written by Claude Code itself, not by a model
      const shared = { msgId: m.id || null };
      if (m.model && !synthetic) shared.model = m.model;
      const usage = synthetic || o.isApiErrorMessage ? null : compactUsage(m.usage);
      for (const b of blocks) {
        if (!b || typeof b !== 'object') continue;
        let e;
        if (b.type === 'thinking' || b.type === 'redacted_thinking') {
          const display = typeof o.thinkingDisplay === 'string' ? o.thinkingDisplay : null;
          const state = thinkingState(b, display);
          e = add('thinking', { state, hidden: state === 'hidden' || state === 'redacted', ...body(state === 'hidden' || state === 'redacted' ? '' : b.thinking, LIMITS.text) });
          if (typeof o.thinkingDurationMs === 'number') e.durationMs = o.thinkingDurationMs;
          if (display) e.display = display;
          // Tokens belong to the whole API message: every block with the same msgId repeats the number.
          if (usage && usage.thinking) e.tokens = usage.thinking;
          else if (state === 'hidden' && typeof b.signature === 'string') {
            const guess = tokensFromSignature(b.signature.length);
            if (guess > 0) { e.tokens = guess; e.tokensEstimated = true; }
          }
        } else if (b.type === 'text') {
          const text = typeof b.text === 'string' ? b.text : '';
          if (o.isApiErrorMessage) {
            e = add('error', { source: 'api', ...body(text, LIMITS.text) });
            if (typeof o.error === 'string') e.code = o.error;
            if (typeof o.apiErrorStatus === 'number') e.status = o.apiErrorStatus;
          } else if (synthetic) e = add('system', { subtype: 'synthetic', ...body(text, LIMITS.text) });
          else e = add('text', body(text, LIMITS.text));
        } else if (b.type === 'tool_use' || b.type === 'server_tool_use' || b.type === 'mcp_tool_use') {
          const name = String(b.name || '?');
          const input = isObj(b.input) ? b.input : {};
          if (c.calls) c.calls.set(b.id, { tool: name, ts: base.ts });
          if (has(REPORT_TOOLS, name)) {
            const field = REPORT_TOOLS[name];
            const plain = field && typeof input[field] === 'string';
            e = add('report', { via: name, callId: b.id, ...body(plain ? input[field] : pretty(input), LIMITS.text) });
            if (!plain) e.structured = IN(input);
          } else {
            e = add('tool_call', { callId: b.id, tool: name, summary: T(summarizeCall(name, input), 200), input: IN(input) });
            if (has(SPAWN_TOOLS, name)) e.spawns = SPAWN_TOOLS[name]; // the matching tool_result carries agentId / runId
          }
        } else {
          e = add('meta', { subtype: 'block', blockType: String(b.type) });
        }
        Object.assign(e, shared);
      }
      // usage + stop_reason ride on the LAST event of the row; consumers de-duplicate by msgId.
      if (out.length) {
        const last = out[out.length - 1];
        if (usage) last.usage = usage;
        if (m.stop_reason) last.stop = m.stop_reason;
      }
      break;
    }

    case 'user': {
      const m = isObj(o.message) ? o.message : {};
      const content = m.content;
      const from = o.isSidechain ? 'parent' : 'user';
      if (typeof content === 'string') {
        if (incoming(content, o)) break;
        if (o.isMeta) { add('system', { subtype: 'reminder', text: T(content, LIMITS.systemPreview), chars: content.length }); break; }
        if (o.isCompactSummary || RE_CONTINUED.test(content)) { add('system', { subtype: 'compact_summary', ...body(content, LIMITS.text), chars: content.length }); break; }
        if (RE_INTERRUPT.test(content)) { add('error', { source: 'interrupt', text: T(content, 400) }); break; }
        const cm = RE_COMMAND.exec(content);
        if (cm) {
          const p = (tag) => { const a = content.indexOf('<' + tag + '>'); const b = content.indexOf('</' + tag + '>'); return a === -1 || b < a ? '' : content.slice(a + tag.length + 2, b).trim(); };
          const name = p('command-name');
          if (name) add('system', { subtype: 'command', ...body((name + ' ' + p('command-args')).trim(), LIMITS.result) });
          else add('system', { subtype: 'command_output', ...body(p(cm[1]) || content, LIMITS.result) });
          break;
        }
        const hm = RE_HARNESS.exec(content);
        if (hm) {
          const task = content.slice(hm[0].length).replace(/^ {2}/gm, '');
          if (hm[1] === 'user request') add('system', { subtype: 'relayed_request', ...body(task, LIMITS.result) });
          else add('prompt', { from, intro: T(hm[0].trim(), 1000), ...body(task, LIMITS.text) });
          break;
        }
        add('prompt', { from, ...body(content, LIMITS.text) });
      } else if (Array.isArray(content)) {
        const tur = isObj(o.toolUseResult) ? o.toolUseResult : null;
        // One row = at most one prompt. Text blocks are joined; text that rides along with tool
        // results is injected context (a reminder), not something the user or parent wrote.
        let texts = null;
        let images = null;
        let hasResult = false;
        for (const b of content) {
          if (typeof b === 'string') { (texts || (texts = [])).push(b); continue; }
          if (!b || typeof b !== 'object') continue;
          if (b.type === 'tool_result') {
            hasResult = true;
            const flat = flattenContent(b.content, c.full);
            const e = add('tool_result', { callId: b.tool_use_id, ok: b.is_error !== true, ...body(flat.text, LIMITS.result) });
            if (flat.images.length) e.images = flat.images;
            if (o.toolEndsTurn === true) e.endsTurn = true; // the agent is finished
            if (o.interruptedBySystem === true || (!e.ok && typeof o.toolUseResult === 'string' && o.toolUseResult.startsWith(KILLED) && o.toolUseResult.includes('\n' + SHUT_DOWN))) e.cut = true; // Claude Code shut down while the tool ran
            if (typeof o.toolDenialKind === 'string') e.denied = o.toolDenialKind;
            const call = c.calls && c.calls.get(b.tool_use_id);
            if (call) { e.tool = call.tool; if (call.ts !== null && base.ts !== null) e.durationMs = Math.max(0, base.ts - call.ts); }
            const p = RE_PERSISTED.exec(flat.text);
            if (p) e.spill = { size: p[1], name: p[2].trim().split(/[\\/]/).pop() };
            if (tur) {
              if (typeof tur.agentId === 'string') e.agent = { agentId: tur.agentId, status: tur.status || null };
              else if (call && SPAWN_TOOLS[call.tool] === 'agent' && typeof tur.status === 'string') e.agent = { status: tur.status }; // a teammate has no agentId here
              if (typeof tur.runId === 'string' && tur.taskType === 'local_workflow') e.workflow = { runId: tur.runId, name: tur.workflowName || null, status: tur.status || null };
              if (typeof tur.totalDurationMs === 'number') e.agent = Object.assign(e.agent || {}, { durationMs: tur.totalDurationMs, tokens: tur.totalTokens, toolCalls: tur.totalToolUseCount });
            }
            if (call && SPAWN_TOOLS[call.tool] === 'agent' && !(e.agent && e.agent.agentId)) {
              const t = RE_AGENT_TAIL.exec(flat.text.slice(-3000)); // inside agent files only the text names the new agent
              if (t) e.agent = Object.assign({ agentId: t[1], status: RE_LAUNCHED_TEXT.test(flat.text.slice(0, 2000)) ? 'async_launched' : null }, e.agent);
            }
          } else if (b.type === 'text') {
            (texts || (texts = [])).push(typeof b.text === 'string' ? b.text : '');
          } else if (b.type === 'image') {
            (images || (images = [])).push(imageInfo(b, c.full));
          } else {
            add('meta', { subtype: 'block', blockType: String(b.type) });
          }
        }
        if (texts || images) {
          const text = texts ? texts.join('\n\n') : '';
          let e = hasResult ? null : incoming(text, o);
          if (e) { /* a message from another agent, or a notification */ }
          else if (RE_INTERRUPT.test(text)) e = add('error', { source: 'interrupt', text: T(text, 400) });
          else if (o.isMeta && typeof o.sourceToolUseID === 'string') e = add('system', { subtype: 'skill', callId: o.sourceToolUseID, ...body(text, LIMITS.result) });
          else if (o.isMeta || o.rowSource === 'harness' || hasResult) e = add('system', { subtype: 'reminder', text: T(text, LIMITS.systemPreview), chars: text.length });
          else e = add('prompt', { from, ...body(text, LIMITS.text) });
          if (images) e.images = images;
        }
      }
      break;
    }

    case 'attachment': {
      const a = isObj(o.attachment) ? o.attachment : {};
      const name = String(a.type || 'attachment');
      if (name === 'queued_command') {
        // The one attachment that carries conversation: something said while the agent was working.
        const flat = flattenContent(a.prompt, c.full);
        const kind = isObj(a.origin) ? a.origin.kind : null;
        let e = incoming(flat.text, a);
        if (!e && !a.forwardedIntent && a.isMeta !== true && (kind === 'human' || (!kind && a.commandMode === 'prompt'))) e = add('prompt', { from: o.isSidechain ? 'parent' : 'user', ...body(flat.text, LIMITS.text) });
        if (!e) e = add('system', { subtype: 'forwarded', name, ...body(flat.text, LIMITS.systemPreview) }); // copied from the main conversation
        if (flat.images.length) e.images = flat.images;
        e.queued = true;
        break;
      }
      const e = add('system', { subtype: 'attachment', name });
      if (c.len !== undefined) e.bytes = c.len;
      if (has(SENSITIVE_ATTACHMENTS, name)) e.sensitive = true;
      else {
        const r = Array.isArray(o.rendered) && o.rendered[0] && typeof o.rendered[0].content === 'string' ? o.rendered[0].content : '';
        if (r) { e.text = T(r, LIMITS.systemPreview); e.chars = r.length; }
      }
      break;
    }

    case 'system': {
      const text = typeof o.content === 'string' ? o.content : '';
      if (o.level === 'error' || o.subtype === 'api_error') add('error', { source: 'harness', subtype: o.subtype || null, text: T(text, LIMITS.text) });
      else add('system', { subtype: o.subtype || 'system', text: T(text, LIMITS.systemPreview), chars: text.length });
      break;
    }

    case 'progress': // some 2.1.x versions wrapped a subagent's rows inside the main conversation
      if (c.inline && isProgressRow(o)) return normalizeLine(unwrapProgress(o), c);
      break;

    // workflow journal.jsonl rows
    case 'started':
      add('meta', { subtype: 'agent_started', agentId: o.agentId || null, label: o.label || null, phase: o.phase || null });
      break;
    case 'failed':
      add('meta', { subtype: 'agent_failed', agentId: o.agentId || null });
      break;
    case 'result':
      add('report', { via: 'journal', agentId: o.agentId || null, ...body(typeof o.result === 'string' ? o.result : pretty(o.result), LIMITS.text) });
      break;

    default:
      // queue-operation, call-started, data-flow-records, summary, progress, ... : not conversation.
      break;
  }
  return out;
}

export function isProgressRow(o) {
  return isObj(o) && o.type === 'progress' && isObj(o.data) && o.data.type === 'agent_progress' && typeof o.data.agentId === 'string' && isObj(o.data.message);
}
function unwrapProgress(o) {
  const m = o.data.message;
  return { timestamp: o.timestamp, ...m, uuid: typeof m.uuid === 'string' ? m.uuid : o.uuid, isSidechain: true };
}

/** Title rows of a main transcript: { title, by: 'user' | 'ai' } or null. The last one wins. */
export function titleFromLine(o) {
  if (!isObj(o)) return null;
  if (o.type === 'custom-title' && typeof o.customTitle === 'string') return { title: o.customTitle.slice(0, 200), by: 'user' };
  if (o.type === 'ai-title' && typeof o.aiTitle === 'string') return { title: o.aiTitle.slice(0, 200), by: 'ai' };
  return null;
}

/**
 * The agent's final answer, whatever the Claude Code version: the last `report` event (a
 * SubagentHandback / StructuredOutput call), else the last assistant text that ended the turn
 * (older versions had no report tool). With { completed: true } - the summary says the agent is
 * finished - the last text counts even without an end marker (2.0.x logs often lack one).
 */
export function finalReport(events, opts) {
  let ended = null;
  let any = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === 'report') return e;
    if (e.kind !== 'text') continue;
    if (any === null) any = e;
    if (ended === null && e.stop === 'end_turn') ended = e;
  }
  return ended || (opts && opts.completed ? any : null);
}

/* -------------------------------------------------------------- 3. stats */

export function createStats() {
  return {
    lines: 0, bytes: 0, skippedBytes: 0,
    prompts: 0, thinking: 0, thinkingWords: 0, thinkingMs: 0, texts: 0, toolCalls: 0, toolResults: 0, toolErrors: 0, reports: 0, errors: 0,
    attachments: 0,
    startTs: null, // last prompt row before the first assistant row (the first rows carry OLD timestamps)
    firstTs: null, lastTs: null, // over conversation rows only (prompt, assistant blocks, tool results)
    sawAssistant: false,
    outTokens: 0, thinkingTokens: 0, contextTokens: 0,
    msgIds: [], msgOut: [], msgThink: [], // small ring for de-duplicating usage
    model: null,
    firstPrompt: null, // short preview of the first real prompt (session title)
    command: null, // "/name args" when the conversation began with a slash command
    userTitle: null, aiTitle: null,
    spawned: [], // tool_use ids of Agent/Task/Workflow calls made by this agent (parent links)
    spawnCalls: [], // { id, tool, description, type, prompt } for the same calls
    spawnResults: [], // { id, agentId, runId, status, ok, denied, ts } once such a call has returned
    handedBack: [], commanded: false, openCalls: [], // tool calls without a result yet
    last: null, // { kind, tool?, summary?, ts } - "what is it doing right now"
    // Where the conversation stands, decided from its newest rows (a finished agent can be continued):
    done: false, // a report tool was called / final text with end_turn
    interrupted: false, // the newest conversation row is "[Request interrupted by user]"
    failed: false, // the newest conversation row is an API error
    error: null, // its text
    reopened: false, // it had ended once and was given more to do
    cut: false, // the running tool was cut off because Claude Code shut down
    tools: {}, // name -> count
  };
}

// role: 'p' prompt row, 'a' assistant row, 'r' tool result row
function seeTs(st, ts, role) {
  if (ts === null || ts === undefined) return;
  if (role === 'a' && !st.sawAssistant) { st.sawAssistant = true; if (st.startTs === null) st.startTs = ts; }
  if (role === 'p' && !st.sawAssistant) st.startTs = ts;
  if (st.firstTs === null || ts < st.firstTs) st.firstTs = ts;
  if (st.lastTs === null || ts > st.lastTs) st.lastTs = ts;
}

// Every row of one API message repeats its usage; older versions write a placeholder first and the
// real numbers last. So: count a message once, and let a later, larger number replace the first.
function seeUsage(st, msgId, u) {
  if (!u) return;
  st.contextTokens = (u.in || 0) + (u.out || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
  const out = u.out || 0;
  const think = u.thinking || 0;
  const i = msgId ? st.msgIds.lastIndexOf(msgId) : -1;
  if (i !== -1) {
    if (out > st.msgOut[i]) { st.outTokens += out - st.msgOut[i]; st.msgOut[i] = out; }
    if (think > st.msgThink[i]) { st.thinkingTokens += think - st.msgThink[i]; st.msgThink[i] = think; }
    return;
  }
  if (msgId) {
    st.msgIds.push(msgId); st.msgOut.push(out); st.msgThink.push(think);
    if (st.msgIds.length > 48) { st.msgIds.shift(); st.msgOut.shift(); st.msgThink.shift(); }
  }
  st.outTokens += out;
  st.thinkingTokens += think;
}

// The on...() helpers are the ONLY place that moves an agent from one situation to the next. Both the
// exact path (events) and the window path (raw bytes) call them, so the two cannot drift apart.
function onAsked(st, ts, kind) { // something was said to the agent: a new turn begins
  if (st.done || st.interrupted || st.failed) st.reopened = true;
  st.done = false; st.interrupted = false; st.failed = false; st.error = null; st.cut = false; st.commanded = false;
  st.openCalls = [];
  st.last = { kind, ts };
}
function onAnswer(st, ts) { // any row the model wrote
  seeTs(st, ts, 'a');
  st.interrupted = false; st.failed = false; st.error = null; st.cut = false; st.commanded = false;
}
function onThinking(st, ts, ms, words) {
  onAnswer(st, ts);
  st.thinking++; st.thinkingMs += ms || 0; if (words) st.thinkingWords++;
  st.done = false; st.openCalls = [];
  st.last = { kind: 'thinking', ts };
}
function onText(st, ts, ends) {
  onAnswer(st, ts);
  st.texts++;
  st.done = ends; st.openCalls = [];
  st.last = { kind: 'text', ts };
}
function onCall(st, ts, id, tool, summary) {
  onAnswer(st, ts);
  st.toolCalls++;
  if (tool) st.tools[tool] = (has(st.tools, tool) ? st.tools[tool] : 0) + 1;
  st.done = false;
  st.last = { kind: 'tool_call', tool, summary: summary || null, ts };
  st.openCalls.push({ id, last: st.last });
  if (st.openCalls.length > 64) st.openCalls.shift();
}
function onReport(st, ts) {
  onAnswer(st, ts);
  st.reports++;
  st.done = true;
  st.last = { kind: 'report', ts };
}
function onResult(st, ts, id, tool, ok, ends, cut) {
  seeTs(st, ts, 'r');
  st.toolResults++;
  if (!ok) st.toolErrors++;
  if (cut) st.cut = true;
  const i = st.openCalls.findIndex((c) => c.id === id);
  if (i !== -1) { if (!tool) tool = st.openCalls[i].last.tool; st.openCalls.splice(i, 1); }
  if (ends) { st.done = true; return; }
  if (!ok && st.last && st.last.kind === 'report') st.done = false; // the report was refused: it has to try again
  if (st.done) return;
  // With parallel calls the agent still waits for the others.
  st.last = st.openCalls.length ? st.openCalls[st.openCalls.length - 1].last : { kind: 'tool_result', tool: tool || null, ts };
}

const flat160 = (s) => clipStr(s.slice(0, 600).replace(/\s+/g, ' ').trim(), 160);
/** Two texts that start alike: how an old agent without meta.json is matched to the call that made it. */
export const promptKey = flat160;

/**
 * After a hand-back the same task also sends one plain "finished" notice, and Claude has nothing more to answer.
 * Remembers the hand-backs; true for the notice that belongs to one of them.
 */
function alreadyAnswered(st, e) {
  if (e.subtype === 'agent_report' && e.agentId && !st.handedBack.includes(e.agentId)) st.handedBack.push(e.agentId);
  const i = e.subtype === 'task_notification' ? st.handedBack.indexOf(e.notification.taskId) : -1;
  if (i >= 0) st.handedBack.splice(i, 1);
  return i >= 0;
}

/** Fold already-normalised events into stats (used by the exact path and by the browser). */
export function addEventsToStats(st, events) {
  for (const e of events) {
    if (e.queued) { st.attachments++; alreadyAnswered(st, e); continue; } // carried by an attachment row; its timestamp is old
    switch (e.kind) {
      case 'prompt':
        seeTs(st, e.ts, 'p'); st.prompts++; onAsked(st, e.ts, 'prompt');
        if (st.firstPrompt === null && e.text) st.firstPrompt = flat160(e.text);
        break;
      case 'thinking': onThinking(st, e.ts, e.durationMs, !e.hidden && e.state !== 'update'); break;
      case 'text': onText(st, e.ts, e.stop === 'end_turn'); break;
      case 'tool_call':
        onCall(st, e.ts, e.callId, e.tool, e.summary);
        if (e.spawns && st.spawned.length < 5000) {
          const i = e.input || {};
          st.spawned.push(e.callId);
          st.spawnCalls.push({ id: e.callId, tool: e.tool, description: typeof i.description === 'string' ? i.description.slice(0, 200) : null, type: typeof i.subagent_type === 'string' ? i.subagent_type : null, prompt: typeof i.prompt === 'string' ? promptKey(i.prompt) : null });
        }
        break;
      case 'tool_result':
        onResult(st, e.ts, e.callId, e.tool || null, e.ok, e.endsTurn === true, e.cut === true);
        if ((e.agent || e.workflow || (e.tool && has(SPAWN_TOOLS, e.tool))) && st.spawnResults.length < 5000) {
          st.spawnResults.push({ id: e.callId, agentId: (e.agent && e.agent.agentId) || null, runId: (e.workflow && e.workflow.runId) || null, status: (e.agent && e.agent.status) || (e.workflow && e.workflow.status) || null, ok: e.ok, denied: Boolean(e.denied) || (!e.ok && /doesn't want to proceed|interrupted by user/.test((e.text || '').slice(0, 400))), ts: e.ts });
        }
        break;
      case 'report': if (e.via !== 'journal') onReport(st, e.ts); break;
      case 'error':
        st.errors++;
        if (e.source === 'interrupt') { seeTs(st, e.ts, 'r'); st.interrupted = true; st.done = false; }
        else if (e.source === 'api') { seeTs(st, e.ts, 'r'); st.failed = true; st.done = false; st.error = clipStr(e.text || '', 300); st.last = { kind: 'error', ts: e.ts }; }
        break;
      case 'system':
        if (e.subtype === 'attachment') st.attachments++;
        else if (e.subtype === 'task_notification') {
          if (!alreadyAnswered(st, e)) onAsked(st, e.ts, 'message');
        } else if (e.subtype === 'agent_report' || e.subtype === 'agent_message') {
          alreadyAnswered(st, e);
          onAsked(st, e.ts, 'message');
        }
        else if (e.subtype === 'synthetic') st.done = true; // "No response requested."
        else if (e.subtype === 'command' && e.text && !/^\/clear(\s|$)/.test(e.text)) {
          st.commanded = true;
          if (st.command === null) st.command = flat160(e.text);
        } else if (e.subtype === 'command_output') st.commanded = false; // Claude Code answered it itself
        else if (e.subtype === 'reminder' && st.commanded) onAsked(st, e.ts, 'prompt'); // what the command asks Claude to do
        break;
      default: break;
    }
    if (e.model) st.model = e.model;
    if (e.usage) seeUsage(st, e.msgId, e.usage);
  }
}

/** Remember a title row (see titleFromLine). */
export function addTitleToStats(st, t) {
  if (t) { if (t.by === 'user') st.userTitle = t.title; else st.aiTitle = t.title; }
}
export const isTitleRow = (k) => k.type === 'ai-title' || k.type === 'custom-title';

/**
 * Fold one RAW line into stats using only windows of it (no JSON.parse).
 *   head - first LIMITS.headWindow chars, tail - last LIMITS.tailWindow chars, len - byte length
 *   line - optional accessor for the cases a window is not enough:
 *          { has(pattern) -> bool, lastWindow(pattern, size) -> string|null }  (searches the whole row)
 * Returns the classification; when `sure` is false the caller must parse the row instead.
 */
export function addWindowsToStats(st, head, tail, len, line) {
  const k = classifyHead(head);
  st.lines++;
  st.bytes += len;
  if (!k.sure) return k;
  if (k.lk === LK.ATTACHMENT) { st.attachments++; st.skippedBytes += len; return k; }
  if (k.lk === LK.BOOKKEEPING || k.lk === LK.SYSTEM) { st.skippedBytes += len; return k; }
  let ts = tsFromWindow(tail);
  if (ts === null) ts = tsFromWindow(head);
  if (ts === null && line) { const w = line.lastWindow('","timestamp":"', 64); if (w) ts = tsFromWindow('"uuid":"00000000' + w); }
  const flag = (p) => tail.indexOf(p) !== -1 || (line ? line.has(p) : head.indexOf(p) !== -1);
  if (k.lk === LK.ASSISTANT) {
    if (k.block === 'thinking') {
      const dm = /"thinkingDurationMs":(\d+)/.exec(tail);
      onThinking(st, ts, dm ? Number(dm[1]) : 0, false);
    } else if (has(REPORT_TOOLS, k.tool)) onReport(st, ts);
    else onCall(st, ts, k.callId, k.tool, null);
    const mo = /"model":"([^"\\]{1,80})"/.exec(head);
    if (mo) st.model = mo[1];
    let u = usageFromWindow(tail);
    if (!u && line) { const w = line.lastWindow('"usage":{', 1400); if (w) u = usageFromWindow(w); }
    if (u) seeUsage(st, k.msgId, u);
  } else {
    const ok = !flag('"is_error":true');
    const cut = flag('"interruptedBySystem":true') || (!ok && flag('"toolUseResult":"' + KILLED) && flag('\\n' + SHUT_DOWN));
    onResult(st, ts, k.callId, null, ok, flag('"toolEndsTurn":true'), cut);
  }
  return k;
}

/* ----------------------------------------------- 4. what the tree shows */

export const STATE_TUNING = {
  // Files only show COMPLETED content blocks. While the model writes a long answer, or a tool runs,
  // nothing is appended - so silence is normal for a while and must not be read as "dead".
  modelIdleMs: 10 * 60_000, // last row was a prompt / tool result: the model is thinking or writing
  toolIdleMs: 30 * 60_000, // last row was a tool call: the tool (or a child agent) is still working
  aliveIdleMs: 2 * 3600_000, // the Claude Code process behind the session is known to be running
  deadMs: 60_000, // ... is known to be gone
};

/** Best available counters of an agent record: the exact scan, else the head + tail sample. */
export const statsOf = (a) => (a.tier >= 2 || !a.quick ? a.stats : a.quick);

/**
 * When the agent last did something. Normally the file time (it also covers rows without a time of
 * their own); but a copied, synced or unpacked folder gets new file times, so when the newest row is
 * more than an hour older than the file, the row is right.
 */
export function lastActivity(a) {
  const row = statsOf(a).lastTs || 0;
  const file = a.mtimeMs || 0;
  return row && file - row > 3600_000 ? row : Math.max(row, file);
}

/** Agent files that are not somebody's subagent: warm-up, compaction and side-question helpers. */
export function isInternalAgent(a, callId) {
  if (a.kind === 'main') return false;
  if (a.kind === 'compaction' || /^(?:acompact|aprompt_suggestion|aside_question)/.test(a.agentId)) return true;
  const st = statsOf(a);
  if (st.firstPrompt === 'Warmup') return true;
  // 2.0.4x: a warm-up without its prompt - one or two rows that nobody asked for
  return a.kind === 'legacy-flat' && !callId && a.size > 0 && a.size < 65536 && st.lines > 0 && st.lines <= 2 && st.prompts === 0;
}

/** Every complete row has been counted. A half-written last row (`seen` = file size at that scan) does not matter. */
export const isExact = (a) => a.tier >= 2 && Math.max(a.cursor || 0, a.seen || 0) >= a.size;

/**
 * Status from files alone (there is no process to ask). Facts at the END of the transcript decide; a
 * marker somewhere earlier does not, because a finished agent can be continued in the same file.
 *   completed  a report tool was called / final text with end_turn / meta.finished / journal result /
 *              the call that started it has returned
 *   stopped    the newest row is "[Request interrupted by user]" / meta.stoppedByUser
 *   failed     the newest row is an API error / the workflow journal or run file says so
 *   running    recent rows, or a plausible silence (STATE_TUNING)
 *   stalled    no end marker and silent for longer than that: crashed, killed or abandoned
 *   idle       main conversation only: its turn is over, it waits for the person
 *
 *   a    agent record: { kind, agentId, meta, tier, stats, quick, mtimeMs, size }
 *   ctx  { wf?: { states: Map(agentId -> 'started'|'result'|'failed'), run: digestRun()|null },
 *          result?: entry of stats.spawnResults for the call that started it,
 *          alive?: true|false|null - is the Claude Code process of this session running (null: unknown),
 *          tuning? }
 */
export function agentState(a, ctx, now) {
  const c = ctx || {};
  const t = c.tuning || STATE_TUNING;
  const m = a.meta || {};
  const st = statsOf(a);
  const active = lastActivity(a);
  const lastRow = st.lastTs || active;
  const quietMs = Math.max(0, Math.round(now - active));
  const over = (status) => ({ status, phase: null, quietMs });
  const phase = st.last && st.last.kind === 'tool_call' ? (has(SPAWN_TOOLS, st.last.tool || '') ? 'children' : 'tool') : 'model';
  const alive = !st.cut && quietMs < (c.alive === false ? t.deadMs : c.alive === true ? t.aliveIdleMs : phase === 'model' ? t.modelIdleMs : t.toolIdleMs);

  if (st.failed) return over('failed');
  if (st.interrupted) return over('stopped');
  // nothing asked yet: a conversation just opened, or only commands such as /clear
  if (a.kind === 'main' && !st.last && !st.firstPrompt) return over('idle');
  if (a.kind === 'main') return st.done || !alive ? over('idle') : { status: 'running', phase, quietMs };
  if (st.done) return over('completed');
  if (!st.reopened) {
    const said = c.wf && c.wf.states.get(a.agentId);
    let run = c.wf && c.wf.run;
    if (run && run.endedAt && run.endedAt < lastRow - 5000) run = null; // the run was resumed: what its file says is from last time
    const seen = run && has(run.agents, a.agentId) ? run.agents[a.agentId].state : null;
    if (m.stoppedByUser) return over('stopped');
    if (m.finished || said === 'result') return over('completed');
    if (said === 'failed' || seen === 'error') return over('failed');
    if (seen === 'done') return over('completed');
    if (said === 'superseded') return over('stopped');
    if (run) return over('stopped'); // the run is over, this agent never ended: it was cut off
    const r = c.result;
    if (r && !RE_LAUNCHED.test(r.status || '') && !(r.ts && r.ts < lastRow - 5000)) return over(r.ok ? 'completed' : r.denied ? 'stopped' : 'failed');
  }
  return alive ? { status: 'running', phase, quietMs } : over('stalled');
}

/**
 * The AgentSummary every surface renders. `ctx` as in agentState(), plus
 *   { parentId, depth, callId, spawn?: entry of stats.spawnCalls for the call that started it,
 *     label?: { label, phase } from the journal, redact?: bool }
 */
export function agentSummary(a, ctx, now) {
  const c = ctx || {};
  const m = a.meta || {};
  const st = statsOf(a);
  const main = a.kind === 'main';
  const exact = isExact(a);
  const s = agentState(a, c, now);
  const run = c.wf && c.wf.run && has(c.wf.run.agents, a.agentId) ? c.wf.run.agents[a.agentId] : null;
  const label = (c.label && c.label.label) || (run && run.label) || null;
  const over = s.status === 'completed' || s.status === 'stopped' || s.status === 'failed';
  const active = Math.round(lastActivity(a));
  const R = c.redact ? redactText : (x) => x;
  const error = s.status === 'failed' ? st.error || (run && run.error) || null : null;
  return {
    id: a.key, sessionId: a.sessionId, agentId: a.agentId, kind: a.kind,
    parentId: main ? null : c.parentId === undefined ? a.sessionId + '.main' : c.parentId,
    internal: isInternalAgent(a, c.callId),
    description: R(main ? st.userTitle || st.aiTitle || st.firstPrompt || st.command || 'New conversation'
      : m.description || label || (c.spawn && c.spawn.description) || (typeof m.name === 'string' && m.name) || st.firstPrompt || a.agentId),
    type: m.agentType || (main ? 'main' : (c.spawn && c.spawn.type) || null),
    model: st.model || m.model || null,
    status: s.status, phase: s.phase, quietMs: s.quietMs,
    error: error && R(error),
    activity: st.last ? { kind: st.last.kind, tool: st.last.tool || null, summary: st.last.summary ? R(st.last.summary) : null, since: st.last.ts } : null,
    startedAt: st.startTs || (run && run.startedAt) || Math.round(a.birthtimeMs) || null,
    endedAt: over ? st.lastTs || active : null,
    lastActivityAt: active,
    tokens: { context: st.contextTokens, output: exact ? st.outTokens : null, thinking: exact ? st.thinkingTokens : null },
    toolCalls: exact ? st.toolCalls : null,
    toolErrors: exact ? st.toolErrors : null,
    thinkingBlocks: exact ? st.thinking : null,
    thinkingMs: exact ? st.thinkingMs : null,
    thinkingText: !exact || !st.thinking ? null : st.thinkingWords === 0 ? 'none' : st.thinkingWords < st.thinking ? 'some' : 'all',
    bytes: a.size,
    exact,
    background: m.requestShape === 'background',
    depth: main ? 0 : m.spawnDepth || c.depth || 1,
    toolUseId: m.toolUseId || c.callId || null,
    workflow: a.runId ? { runId: a.runId, label: label && R(label), phase: (c.label && c.label.phase) || m.workflowPhase || (run && run.phase) || null } : null,
    rev: a.changedRev || 0,
  };
}

const str = (v, max) => (typeof v === 'string' && v ? clipStr(v, max) : null);
const nums = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The parts of <session>/workflows/<runId>.json that are shown. Written once, when the run ends. */
export function digestRun(o) {
  if (!isObj(o)) return null;
  const agents = Object.create(null); // keyed by text from a file
  for (const w of Array.isArray(o.workflowProgress) ? o.workflowProgress : []) {
    if (!isObj(w) || w.type !== 'workflow_agent' || typeof w.agentId !== 'string') continue;
    agents[w.agentId] = { state: str(w.state, 20), error: str(w.error, 300), label: str(w.label, 200), phase: str(w.phaseTitle, 100), startedAt: nums(w.startedAt) };
  }
  const startedAt = nums(o.startTime);
  const durationMs = nums(o.durationMs);
  const end = Date.parse(typeof o.timestamp === 'string' ? o.timestamp : '');
  const raw = String(o.status || '');
  return {
    status: /^(?:completed|done|success)/.test(raw) ? 'completed' : /fail|error/.test(raw) ? 'failed' : /kill|stop|cancel|abort/.test(raw) ? 'stopped' : 'ended',
    name: str(o.workflowName, 100), summary: str(o.summary, 400),
    phases: phaseList(o.phases),
    startedAt, durationMs,
    endedAt: !Number.isNaN(end) ? end : startedAt !== null && durationMs !== null ? startedAt + durationMs : null,
    agents,
  };
}
function phaseList(v) {
  return (Array.isArray(v) ? v : []).filter((p) => isObj(p) && typeof p.title === 'string').slice(0, 50).map((p) => ({ title: clipStr(p.title, 100), detail: str(p.detail, 300) }));
}

/**
 * One `started` row of a run's journal. A retried agent starts again under the same key and a new id;
 * the earlier attempt was cut off, and nothing in its own log says so.
 */
export function journalStarted(wf, agentId, row) {
  const o = isObj(row) ? row : {};
  wf.labels.set(agentId, { label: str(o.label, 200), phase: str(o.phase, 100) });
  wf.states.set(agentId, 'started');
  if (typeof o.key !== 'string') return null;
  if (!wf.keys) wf.keys = new Map();
  const before = wf.keys.get(o.key);
  wf.keys.set(o.key, agentId);
  if (!before || before === agentId || wf.states.get(before) !== 'started') return null;
  wf.states.set(before, 'superseded');
  return before;
}

/** Planned phases from the head of a workflow script (`export const meta = { phases: [{ title }] }`). */
export function phasesFromScript(src) {
  const at = src.search(/\bphases\s*:\s*\[/);
  if (at === -1) return [];
  const list = src.slice(at, at + 6000);
  const end = list.search(/\]\s*,?\s*(?:\}|[A-Za-z_$][\w$]*\s*:)/);
  const out = [];
  const re = /\{([^{}]*)\}/g;
  const field = (t, name) => { const m = new RegExp('\\b' + name + '\\s*:\\s*(?:\'((?:[^\'\\\\\\n]|\\\\.)*)\'|"((?:[^"\\\\\\n]|\\\\.)*)"|`([^`$\\\\]*)`)').exec(t); return m ? (m[1] || m[2] || m[3] || '').replace(/\\(['"\\])/g, '$1') : null; };
  let m;
  while (out.length < 50 && (m = re.exec(end === -1 ? list : list.slice(0, end + 1))) !== null) {
    const title = field(m[1], 'title');
    if (title) out.push({ title, detail: field(m[1], 'detail') });
  }
  return phaseList(out);
}

/**
 * One workflow run for the session view. `wf` = { runId, name, labels: Map(agentId -> {label, phase}),
 * states, run, planned?: phases from the script, toolUseId? }, `agents` = its AgentSummaries.
 */
export function workflowSummary(wf, agents, opts, now) {
  const run = wf.run;
  // A run can be resumed under the same id; its file is then from last time until it ends again.
  const resumed = Boolean(run && run.endedAt) && agents.some((x) => x.status === 'running' && x.lastActivityAt > run.endedAt + 5000);
  const R = opts && opts.redact ? (x) => (x ? redactText(x) : x) : (x) => x;
  const count = (s) => agents.filter((x) => x.status === s).length;
  const running = count('running');
  let phases = run && run.phases.length ? run.phases : wf.planned || [];
  // phases the journal names but nobody announced
  const known = new Set(phases.map((p) => p.title));
  for (const l of wf.labels.values()) if (l.phase && !known.has(l.phase)) { known.add(l.phase); phases = phases.concat({ title: l.phase, detail: null }); }
  const starts = agents.map((x) => x.startedAt).filter(Boolean);
  const last = agents.reduce((m, x) => Math.max(m, x.lastActivityAt || 0), 0);
  // Without a run file nobody has said that it ended. Between two phases no agent works for a moment.
  const status = run && !resumed ? run.status : running || agents.every((x) => x.status === 'completed' || x.status === 'failed') ? 'running' : 'unknown';
  return {
    runId: wf.runId, name: (run && run.name) || wf.name || null, summary: R((run && run.summary) || null), toolUseId: wf.toolUseId || null,
    status: status === 'running' && !running && agents.length && now - last > STATE_TUNING.modelIdleMs ? 'unknown' : status,
    phases: phases.map((p) => ({ title: R(p.title), detail: R(p.detail) })),
    startedAt: (run && run.startedAt) || (starts.length ? Math.min(...starts) : null),
    endedAt: run && !resumed ? run.endedAt : null,
    agents: agents.map((x) => x.id),
    finished: count('completed'), failed: count('failed'), running,
  };
}

/** A parent id that can be trusted: never the agent itself, never a loop. `parentOf(key)` -> key|null. */
export function safeParent(key, parentOf) {
  const first = parentOf(key);
  let p = first;
  for (let i = 0; p !== null && i < 200; i++) {
    if (p === key) return null;
    p = parentOf(p);
  }
  return p === null ? first : null; // 200 levels deep = a loop that does not pass through `key`
}

/* ----------------------------------------------------------- 5. redaction */

// "tokens" (plural) is nearly always a count, not a secret.
const RE_SECRET_NAME = /SECRET|TOKEN(?!S)|PASSWORD|PASSWD|LÖSENORD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|CREDENTIAL/i;

// Order matters: specific providers first, generic assignments last.
export const REDACTIONS = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ['openai-key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/g],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g],
  ['aws-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['google-key', /\bAIza[0-9A-Za-z_-]{35}/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ['bearer', /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/g],
  ['url-credentials', /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/:@"']{1,64}:[^\s/@"']{1,128}@/gi],
  // NAME=value, name: value, "name": "value"
  ['assignment', /\b([A-Za-z0-9_]{0,200}(?:SECRET|TOKEN(?!S)|PASSWORD|PASSWD|LÖSENORD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY)[A-Za-z0-9_]{0,200}["']?)(\s{0,8}[=:]\s{0,8})(["']?)[^\s"',;]{6,}\3/gi],
];
// More kinds of keys. Every pattern is anchored to a fixed word or prefix and
// bounded, because a log can hold megabytes of anything.
const SECRET_NAME = '(?:secret|token(?!s)|passw(?:or)?d|passphrase|pwd|(?:api|private|access|account|auth|secret)[_-]?key)';
export const KEY_PATTERNS = [
  [/-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g, '[redacted:private-key]'],
  [/\b(?:[sr]k_(?:live|test)|whsec|npm|hf|gsk|r8|sbp|ntn|shp(?:at|ss|ca|pa)|lin_api|dop_v1)_[A-Za-z0-9]{20,}/g, '[redacted:key]'],
  [/\b(?:glpat|dckr_pat|figd|GOCSPX|xapp|pypi-AgE)[_-]?[A-Za-z0-9_-]{16,}/g, '[redacted:key]'],
  [/\b(?:ya29|hvs)\.[A-Za-z0-9_-]{20,}|\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|\bAGE-SECRET-KEY-1[A-Z0-9]{40,}|\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/g, '[redacted:key]'],
  [/\b(hooks\.slack\.com\/services|discord(?:app)?\.com\/api\/webhooks)\/[A-Za-z0-9/_-]{16,}/g, '$1/[redacted]'],
  // Authorization: <any scheme> <value>    Cookie: a=b; c=d
  [/\b(authorization["'\\]{0,4}\s{0,4}[:=]\s{0,4}["'\\]{0,4}(?:[a-z]{3,12}\s{1,4})?)(?=[a-z._~+/=-]{0,200}\d)[a-z0-9._~+/=-]{8,}/gi, '$1[redacted]'],
  [/\b((?:set-)?cookie["'\\]{0,4}\s{0,4}:\s{0,4}["'\\]{0,4})[^\s=;:"'\\]{1,80}=[^\r\n"'\\]+/gi, '$1[redacted]'],
  // NAME="a value with spaces, or; signs"  and JSON inside JSON: \"name\": \"value\"
  [new RegExp(`(${SECRET_NAME}(?:\\\\{0,8}["'])?\\s{0,8}[:=]\\s{0,8})(\\\\{0,8})(["'])(?:(?!\\2\\3)[^\\r\\n]){4,400}?\\2\\3`, 'gi'), '$1$2$3[redacted]$2$3'],
  // names that are too common to hide any value: only one with a digit in it that is not a path
  [/(?<![A-Za-z])((?:pass|pwd|passphrase|(?:auth|account)[_-]?key)["']?\s{0,3}[:=]\s{0,3}["']?)(?![/~.$<({[\\]|[A-Za-z]:[\\/])(?=[^\s"',;&]{0,200}\d)[^\s"',;&]{8,}/gi, '$1[redacted]'],
  [/([?&](?:sig|signature|x-(?:amz|goog)-signature)=)[^\s"'&]{16,}/gi, '$1[redacted]'], // signed addresses
  // --password value    curl -u name:value    "the password is value"
  [/(\s--?(?:password|passwd|pass|token|secret|api-?key|auth-token|access-token|client-secret)[ =]["']?)[^\s"'<${[-][^\s"']{5,}/gi, '$1[redacted]'],
  [/(\s(?:-u|--user)[ =]["']?[\w.@-]{1,64}:)(?!\d{1,8}\b)[^\s"']{4,}/g, '$1[redacted]'],
  [/\b((?:password|passwd|passphrase)\s{1,4}(?:is\s{1,4})?["'`]?)(?=[^\s"'`]{0,100}\d)(?=[^\s"'`]{0,100}[a-z])[^\s"'`,;]{6,}/gi, '$1[redacted]'],
];
const RE_ANSI = /[\u001b\u009b][[()#;?]*(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]/g;

/** Mask secrets in text. Pure; safe to call on every string before it leaves the machine. */
export function redactText(s) {
  if (typeof s !== 'string' || s.length < 12) return s;
  let t = s.indexOf('\u001b') === -1 ? s : s.replace(RE_ANSI, ''); // colour codes would hide the start of a key
  for (const [name, re] of REDACTIONS) {
    re.lastIndex = 0;
    if (name === 'bearer') t = t.replace(re, '$1 [redacted:bearer]');
    else if (name === 'url-credentials') t = t.replace(re, '$1[redacted:credentials]@');
    else if (name === 'assignment') t = t.replace(re, '$1$2$3[redacted]$3');
    else t = t.replace(re, '[redacted:' + name + ']');
  }
  for (const [re, to] of KEY_PATTERNS) t = t.replace(re, to);
  return t;
}

/* ------------------------------------------------- whole-text convenience */

/** Parse a complete JSONL text (the mod, browser, tests). Returns { events, stats, bad }. */
export function normalizeJsonl(text, opts) {
  const o = opts || {};
  const events = [];
  const stats = createStats();
  const calls = new Map();
  let bad = 0;
  let pos = 0; // NOTE: char offsets here, byte offsets on the server; both are only cursors.
  const len = text.length;
  while (pos < len) {
    let nl = text.indexOf('\n', pos);
    if (nl === -1) nl = len;
    let line = text.slice(pos, nl);
    if (line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
    if (line.length > 0) {
      stats.lines++;
      stats.bytes += line.length;
      const k = classifyHead(line.slice(0, LIMITS.headWindow));
      if (k.sure && k.lk === LK.BOOKKEEPING) {
        if (isTitleRow(k)) addTitleToStats(stats, titleFromLine(parseLine(line)));
        stats.skippedBytes += line.length;
      } else if (o.skipAttachments && k.sure && k.lk === LK.ATTACHMENT && k.attType !== 'queued_command') {
        stats.attachments++;
        events.push(lazyAttachment(k, pos, line.length));
        stats.skippedBytes += line.length;
      } else {
        const obj = parseLine(line);
        if (!obj) bad++;
        else {
          const evs = normalizeLine(obj, { at: pos, len: line.length, calls, redact: o.redact ? redactText : null, full: o.full });
          addEventsToStats(stats, evs);
          for (const e of evs) events.push(e);
        }
      }
    }
    pos = nl + 1;
  }
  return { events, stats, bad };
}

/** Injected context is listed by name and size; its body is read only when somebody opens it. */
export function lazyAttachment(k, at, bytes) {
  const e = { id: 'L' + at, ts: null, kind: 'system', subtype: 'attachment', name: k.attType || 'attachment', bytes, at, lazy: true };
  if (has(SENSITIVE_ATTACHMENTS, e.name)) e.sensitive = true;
  return e;
}
