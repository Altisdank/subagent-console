// Subagent Console - shared core (PROTOTYPE).
// Isomorphic ES module: no imports, no Node APIs, no DOM APIs. Runs unchanged in
//   - Node >= 18            (import './core/normalize.mjs')
//   - a browser over http   (<script type="module"> import ... from '/core/normalize.js')
//   - a single-file snapshot (source inlined into one <script type="module">, "export " stripped)
//
// Three layers:
//   1. classifyHead()  - decide what a JSONL line is from its first bytes, WITHOUT JSON.parse
//   2. normalizeLine() - turn one parsed line into 0..n normalised events (the model the UI renders)
//   3. createStats()/addLineToStats() - cheap per-agent counters for the index (tree view)

export const CORE_VERSION = 1;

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

function strAfter(h, pat, from) {
  const i = h.indexOf(pat, from || 0);
  if (i === -1) return null;
  const s = i + pat.length;
  const e = h.indexOf('"', s);
  return e === -1 ? null : h.slice(s, e);
}

/**
 * Classify a line from its head window (first LIMITS.headWindow bytes decoded as latin1/ASCII).
 * Returns { lk, sure, ... }. `sure:false` means "could not tell - JSON.parse it".
 */
export function classifyHead(h) {
  const out = { lk: LK.OTHER, sure: false, type: null, block: null, tool: null, msgId: null, attType: null, content: null };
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
      for (const [pat, kind] of [[P_ATT_OBJ, LK.ATTACHMENT], [P_ATT_TYPE, LK.ATTACHMENT], [P_USER, LK.USER], [P_ASSISTANT, LK.ASSISTANT], [P_SYSTEM, LK.SYSTEM]]) {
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
  } else if (out.lk === LK.ASSISTANT) {
    out.msgId = strAfter(h, '"id":"msg_', 0);
    if (out.msgId !== null) out.msgId = 'msg_' + out.msgId;
    out.block = strAfter(h, P_BLOCK, 0);
    if (out.block === 'tool_use') out.tool = strAfter(h, '"name":"', h.indexOf(P_BLOCK));
  } else if (out.lk === LK.USER) {
    // The FIRST "content": after "message":{ is the message content: a string (prompt) or blocks.
    const mi = h.indexOf(P_MSG);
    const ci = mi === -1 ? -1 : h.indexOf('"content":', mi);
    if (ci !== -1) {
      const ch = h.charCodeAt(ci + 10);
      if (ch === 34 /* " */) out.content = 'string';
      else if (ch === 91 /* [ */) {
        out.content = 'blocks';
        out.block = strAfter(h, '"content":[{"type":"', ci) || (h.indexOf('"tool_use_id":"', ci) !== -1 ? 'tool_result' : null);
        if (out.block !== 'tool_result' && h.indexOf('"type":"tool_result"', ci) !== -1) out.block = 'tool_result';
        if (out.block === null) out.sure = false; // e.g. {"text":...,"type":"text"}: key order differs - parse it
        else if (out.block !== 'tool_result' && out.block !== 'text' && out.block !== 'image') out.sure = false; // unknown first block
      }
    } else out.sure = false;
  }
  // Principle: a cheap test may only answer "certainly X". Anything unusual is handed to JSON.parse.
  if (out.lk === LK.ASSISTANT && (out.block === null || out.msgId === null)) out.sure = false;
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
// Tools that start other agents.
export const SPAWN_TOOLS = { Agent: 'agent', Task: 'agent', Workflow: 'workflow' };
// Attachment payloads that must never leave the machine, not even as a preview.
export const SENSITIVE_ATTACHMENTS = { credential_org: 1, prompt_snapshot: 1, cowork_memory_context: 1 };

function clipStr(s, max) {
  return s.length > max ? s.slice(0, max) : s;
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

/** Flatten tool_result.content (string | blocks) to text and count what was not text. */
export function flattenContent(c) {
  if (typeof c === 'string') return { text: c, images: 0, other: 0 };
  let text = '';
  let images = 0;
  let other = 0;
  if (Array.isArray(c)) {
    for (const b of c) {
      if (b && b.type === 'text' && typeof b.text === 'string') text += (text ? '\n' : '') + b.text;
      else if (b && b.type === 'image') images++;
      else if (b && b.type === 'tool_reference' && b.tool_name) text += (text ? '\n' : '') + '[tool] ' + b.tool_name;
      else other++;
    }
  }
  return { text, images, other };
}

/** One human line that says what a tool call does. Shared so every surface labels calls alike. */
export function summarizeCall(tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  const one = (s) => {
    const t = String(s).replace(/\s+/g, ' ').trim();
    return t.length > 120 ? t.slice(0, 117) + '...' : t;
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

function clipInput(v, max, depth) {
  if (typeof v === 'string') return v.length > max ? v.slice(0, max) + `… [+${v.length - max} chars]` : v;
  if (v === null || typeof v !== 'object') return v;
  if (depth > 6) return '[…]';
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => clipInput(x, max, depth + 1));
  const o = {};
  for (const k of Object.keys(v)) o[k] = clipInput(v[k], max, depth + 1);
  return o;
}

const RE_INTERRUPT = /^\[Request interrupted by user/;
// Anchored: a spilled result always STARTS with this marker, so the regex never walks a long text.
const RE_PERSISTED = /^<persisted-output>\s*Output too large \(([^)]+)\)\. Full output saved to: (\S+)/;

function ev(base, n, kind, extra) {
  const e = { id: n === 0 ? base.id : base.id + '#' + n, ts: base.ts, kind };
  if (base.at !== undefined) e.at = base.at;
  return Object.assign(e, extra);
}

/**
 * Normalise ONE parsed transcript line into events.
 *   o    - the parsed JSON object
 *   ctx  - { at?: byte offset of the line (the cursor), len?: byte length, full?: bool (no clipping),
 *            redact?: (text) => text, calls?: Map(callId -> {tool, ts}) kept by the caller }
 */
export function normalizeLine(o, ctx) {
  const c = ctx || {};
  const out = [];
  if (!o || typeof o !== 'object') return out;
  const tsNum = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
  const base = { id: o.uuid || (c.at !== undefined ? 'L' + c.at : 'L?'), ts: Number.isNaN(tsNum) ? null : tsNum, at: c.at };
  const R = c.redact || null;
  const T = (s, max) => {
    let t = typeof s === 'string' ? s : s == null ? '' : String(s);
    if (R) t = R(t);
    return c.full ? t : clipStr(t, max);
  };
  const more = (s, max) => (!c.full && typeof s === 'string' && s.length > max ? { chars: s.length, truncated: true } : null);
  let n = 0;

  switch (o.type) {
    case 'assistant': {
      const m = o.message || {};
      const blocks = Array.isArray(m.content) ? m.content : typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : [];
      const shared = { msgId: m.id || null };
      if (m.model) shared.model = m.model;
      const usage = compactUsage(m.usage);
      for (const b of blocks) {
        if (!b || typeof b !== 'object') continue;
        let e;
        if (b.type === 'thinking' || b.type === 'redacted_thinking') {
          const text = typeof b.thinking === 'string' ? b.thinking : '';
          e = ev(base, n, 'thinking', { text: T(text, LIMITS.text), hidden: text.length === 0 });
          if (typeof o.thinkingDurationMs === 'number') e.durationMs = o.thinkingDurationMs;
          if (o.thinkingDisplay) e.display = o.thinkingDisplay;
          if (usage && usage.thinking) e.tokens = usage.thinking;
          const x = more(text, LIMITS.text); if (x) Object.assign(e, x);
        } else if (b.type === 'text') {
          const text = typeof b.text === 'string' ? b.text : '';
          if (o.isApiErrorMessage) e = ev(base, n, 'error', { source: 'api', text: T(text, LIMITS.text) });
          else e = ev(base, n, 'text', { text: T(text, LIMITS.text) });
          const x = more(text, LIMITS.text); if (x) Object.assign(e, x);
        } else if (b.type === 'tool_use' || b.type === 'server_tool_use' || b.type === 'mcp_tool_use') {
          const name = String(b.name || '?');
          const input = b.input && typeof b.input === 'object' ? b.input : {};
          if (c.calls) c.calls.set(b.id, { tool: name, ts: base.ts });
          if (Object.prototype.hasOwnProperty.call(REPORT_TOOLS, name)) {
            const field = REPORT_TOOLS[name];
            const text = field && typeof input[field] === 'string' ? input[field] : JSON.stringify(input, null, 2);
            e = ev(base, n, 'report', { via: name, callId: b.id, text: T(text, LIMITS.text) });
            if (!field) e.structured = c.full ? input : clipInput(input, LIMITS.input, 0);
            const x = more(text, LIMITS.text); if (x) Object.assign(e, x);
          } else {
            let inp = c.full ? input : clipInput(input, LIMITS.input, 0);
            if (R) inp = JSON.parse(R(JSON.stringify(inp)));
            e = ev(base, n, 'tool_call', { callId: b.id, tool: name, summary: T(summarizeCall(name, input), 200), input: inp });
            const sp = SPAWN_TOOLS[name];
            if (sp) e.spawns = sp; // the matching tool_result carries agentId / runId
          }
        } else {
          e = ev(base, n, 'meta', { subtype: 'block', blockType: String(b.type) });
        }
        Object.assign(e, shared);
        out.push(e);
        n++;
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
      const m = o.message || {};
      const content = m.content;
      if (typeof content === 'string') {
        if (o.isMeta) out.push(ev(base, n++, 'system', { subtype: 'reminder', text: T(content, LIMITS.systemPreview), chars: content.length }));
        else if (o.isCompactSummary) out.push(ev(base, n++, 'system', { subtype: 'compact_summary', text: T(content, LIMITS.text), chars: content.length }));
        else if (RE_INTERRUPT.test(content)) out.push(ev(base, n++, 'error', { source: 'interrupt', text: T(content, 400) }));
        else {
          const e = ev(base, n++, 'prompt', { text: T(content, LIMITS.text), from: o.isSidechain ? 'parent' : 'user' });
          const x = more(content, LIMITS.text); if (x) Object.assign(e, x);
          out.push(e);
        }
      } else if (Array.isArray(content)) {
        const tur = o.toolUseResult && typeof o.toolUseResult === 'object' && !Array.isArray(o.toolUseResult) ? o.toolUseResult : null;
        // One row = at most one prompt. Text blocks are joined; text that rides along with tool
        // results is injected context (a reminder), not something the user or parent wrote.
        let texts = null;
        let images = 0;
        let hasResult = false;
        for (const b of content) {
          if (!b || typeof b !== 'object') continue;
          if (b.type === 'tool_result') {
            hasResult = true;
            const flat = flattenContent(b.content);
            const e = ev(base, n++, 'tool_result', { callId: b.tool_use_id, ok: b.is_error !== true, text: T(flat.text, LIMITS.result) });
            const x = more(flat.text, LIMITS.result); if (x) Object.assign(e, x);
            if (flat.images) e.images = flat.images;
            const call = c.calls && c.calls.get(b.tool_use_id);
            if (call) { e.tool = call.tool; if (call.ts !== null && base.ts !== null) e.durationMs = Math.max(0, base.ts - call.ts); }
            const p = RE_PERSISTED.exec(flat.text);
            if (p) e.spill = { size: p[1], name: p[2].split(/[\\/]/).pop() };
            if (tur) {
              if (typeof tur.agentId === 'string') e.agent = { agentId: tur.agentId, status: tur.status || null };
              if (typeof tur.runId === 'string' && tur.taskType === 'local_workflow') e.workflow = { runId: tur.runId, name: tur.workflowName || null, status: tur.status || null };
              if (typeof tur.totalDurationMs === 'number') e.agent = Object.assign(e.agent || {}, { durationMs: tur.totalDurationMs, tokens: tur.totalTokens, toolCalls: tur.totalToolUseCount });
            }
            out.push(e);
          } else if (b.type === 'text') {
            (texts || (texts = [])).push(typeof b.text === 'string' ? b.text : '');
          } else if (b.type === 'image') {
            images++;
          } else {
            out.push(ev(base, n++, 'meta', { subtype: 'block', blockType: String(b.type) }));
          }
        }
        if (texts || images) {
          const text = texts ? texts.join('\n\n') : '';
          let e;
          if (RE_INTERRUPT.test(text)) e = ev(base, n++, 'error', { source: 'interrupt', text: T(text, 400) });
          else if (o.isMeta || o.rowSource === 'harness' || hasResult) e = ev(base, n++, 'system', { subtype: 'reminder', text: T(text, LIMITS.systemPreview), chars: text.length });
          else {
            e = ev(base, n++, 'prompt', { text: T(text, LIMITS.text), from: o.isSidechain ? 'parent' : 'user' });
            const x = more(text, LIMITS.text); if (x) Object.assign(e, x);
          }
          if (images) e.images = images;
          out.push(e);
        }
      }
      break;
    }

    case 'attachment': {
      const a = o.attachment || {};
      const name = String(a.type || 'attachment');
      const e = ev(base, n++, 'system', { subtype: 'attachment', name });
      if (c.len !== undefined) e.bytes = c.len;
      if (SENSITIVE_ATTACHMENTS[name]) e.sensitive = true;
      else {
        const r = Array.isArray(o.rendered) && o.rendered[0] && typeof o.rendered[0].content === 'string' ? o.rendered[0].content : typeof a.prompt === 'string' ? a.prompt : '';
        if (r) { e.text = T(r, LIMITS.systemPreview); e.chars = r.length; }
      }
      out.push(e);
      break;
    }

    case 'system': {
      const text = typeof o.content === 'string' ? o.content : '';
      const isErr = o.level === 'error' || o.subtype === 'api_error';
      out.push(ev(base, n++, isErr ? 'error' : 'system', isErr ? { source: 'harness', subtype: o.subtype || null, text: T(text, LIMITS.text) } : { subtype: o.subtype || 'system', text: T(text, LIMITS.systemPreview), chars: text.length }));
      break;
    }

    // workflow journal.jsonl rows
    case 'started':
      out.push(ev(base, n++, 'meta', { subtype: 'agent_started', agentId: o.agentId || null, label: o.label || null, phase: o.phase || null }));
      break;
    case 'result':
      out.push(ev(base, n++, 'report', { via: 'journal', agentId: o.agentId || null, text: T(typeof o.result === 'string' ? o.result : JSON.stringify(o.result, null, 2), LIMITS.text) }));
      break;

    default:
      // queue-operation, call-started, data-flow-records, summary, progress, ... : not conversation.
      break;
  }
  return out;
}

/**
 * The agent's final answer, whatever the Claude Code version: the last `report` event (a
 * SubagentHandback / StructuredOutput call), else the last assistant text that ended the turn
 * (older versions had no report tool). Returns the event or null.
 */
export function finalReport(events) {
  let text = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === 'report') return e;
    if (text === null && e.kind === 'text' && e.stop === 'end_turn') text = e;
  }
  return text;
}

/* -------------------------------------------------------------- 3. stats */

export function createStats() {
  return {
    lines: 0, bytes: 0, skippedBytes: 0,
    prompts: 0, thinking: 0, thinkingMs: 0, texts: 0, toolCalls: 0, toolResults: 0, toolErrors: 0, reports: 0, errors: 0,
    attachments: 0,
    startTs: null, // last prompt row before the first assistant row (see report: first rows carry OLD timestamps)
    firstTs: null, lastTs: null, // over conversation rows only (prompt, assistant blocks, tool results)
    sawAssistant: false,
    outTokens: 0, thinkingTokens: 0, contextTokens: 0,
    lastMsgIds: [], // small ring for de-duplicating usage
    model: null,
    firstPrompt: null, // short preview of the first real prompt (session title)
    spawned: [], // tool_use ids of Agent/Task/Workflow calls made by this agent (parent links)
    last: null, // { kind, tool?, summary?, ts } - "what is it doing right now"
    done: false, // a report tool was called / final text with end_turn
    interrupted: false, // the newest conversation row is "[Request interrupted by user]"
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

function seeUsage(st, msgId, u) {
  if (!u) return;
  st.contextTokens = (u.in || 0) + (u.out || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
  if (msgId && st.lastMsgIds.indexOf(msgId) !== -1) return;
  if (msgId) { st.lastMsgIds.push(msgId); if (st.lastMsgIds.length > 16) st.lastMsgIds.shift(); }
  st.outTokens += u.out || 0;
  st.thinkingTokens += u.thinking || 0;
}

/** Fold already-normalised events into stats (used by the exact path and by the browser). */
export function addEventsToStats(st, events) {
  for (const e of events) {
    if (e.kind === 'prompt') seeTs(st, e.ts, 'p');
    else if (e.kind === 'tool_result') seeTs(st, e.ts, 'r');
    else if (e.kind === 'thinking' || e.kind === 'text' || e.kind === 'tool_call' || e.kind === 'report') { seeTs(st, e.ts, 'a'); st.interrupted = false; }
    switch (e.kind) {
      case 'prompt': st.prompts++; st.last = { kind: 'prompt', ts: e.ts }; if (st.firstPrompt === null && e.text) st.firstPrompt = e.text.slice(0, 160); break;
      case 'thinking': st.thinking++; st.thinkingMs += e.durationMs || 0; st.last = { kind: 'thinking', ts: e.ts }; break;
      case 'text': st.texts++; st.last = { kind: 'text', ts: e.ts }; if (e.stop === 'end_turn') st.done = true; break;
      case 'tool_call': st.toolCalls++; st.tools[e.tool] = (st.tools[e.tool] || 0) + 1; st.last = { kind: 'tool_call', tool: e.tool, summary: e.summary, ts: e.ts }; st.done = false; if (e.spawns && st.spawned.length < 5000) st.spawned.push(e.callId); break;
      case 'tool_result': st.toolResults++; if (!e.ok) st.toolErrors++; if (!st.done) st.last = { kind: 'tool_result', tool: e.tool || null, ts: e.ts }; break;
      case 'report': st.reports++; st.done = true; st.last = { kind: 'report', ts: e.ts }; break;
      case 'error': st.errors++; if (e.source === 'interrupt') { st.interrupted = true; seeTs(st, e.ts, 'r'); } break;
      case 'system': if (e.subtype === 'attachment') st.attachments++; break;
      default: break;
    }
    if (e.model) st.model = e.model;
    if (e.usage) seeUsage(st, e.msgId, e.usage);
  }
}

/**
 * Fold one RAW line into stats using only windows of it (no JSON.parse).
 *   head - first LIMITS.headWindow chars, tail - last LIMITS.tailWindow chars, len - byte length
 *   line - optional accessor for the rare cases a window is not enough:
 *          { has(pattern) -> bool, lastWindow(pattern, size) -> string|null }  (searches the whole row)
 * Returns the classification so the caller can decide to parse instead when `sure` is false.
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
  if (k.lk === LK.ASSISTANT) {
    seeTs(st, ts, 'a');
    st.interrupted = false;
    if (k.block === 'thinking' || k.block === 'redacted_thinking') { st.thinking++; st.last = { kind: 'thinking', ts }; }
    else if (k.block === 'text') { st.texts++; st.last = { kind: 'text', ts }; }
    else if (k.block === 'tool_use') {
      if (k.tool && Object.prototype.hasOwnProperty.call(REPORT_TOOLS, k.tool)) { st.reports++; st.done = true; st.last = { kind: 'report', ts }; }
      else { st.toolCalls++; if (k.tool) st.tools[k.tool] = (st.tools[k.tool] || 0) + 1; st.last = { kind: 'tool_call', tool: k.tool, ts }; st.done = false; }
    }
    let u = usageFromWindow(tail);
    if (!u && line) { const w = line.lastWindow('"usage":{', 1400); if (w) u = usageFromWindow(w); }
    if (u) { seeUsage(st, k.msgId, u); if (u.stop === 'end_turn' && k.block === 'text') st.done = true; }
    const dm = /"thinkingDurationMs":(\d+)/.exec(tail);
    if (dm) st.thinkingMs += Number(dm[1]);
  } else if (k.lk === LK.USER) {
    if (k.content === 'string') {
      const meta = tail.indexOf('"isMeta":true') !== -1 || (line ? line.has('"isMeta":true') : false);
      if (!meta) { st.prompts++; st.last = { kind: 'prompt', ts }; seeTs(st, ts, 'p'); }
    } else if (k.block === 'tool_result') {
      seeTs(st, ts, 'r');
      st.toolResults++;
      if (line && line.has('"is_error":true')) st.toolErrors++;
      if (!st.done) st.last = { kind: 'tool_result', ts };
    } else if (k.block === 'text' || k.block === 'image') { // an image first = a prompt with a pasted picture
      if (head.indexOf('"text":"[Request interrupted by user') !== -1) { st.errors++; st.interrupted = true; seeTs(st, ts, 'r'); }
      else if (tail.indexOf('"isMeta":true') === -1 && tail.indexOf('"rowSource":"harness"') === -1 && !(line && (line.has('"isMeta":true') || line.has('"rowSource":"harness"') || line.has('"type":"tool_result"')))) { st.prompts++; st.last = { kind: 'prompt', ts }; seeTs(st, ts, 'p'); }
    }
  }
  return k;
}

/* ------------------------------------------------------------- redaction */

// Order matters: specific providers first, generic assignments last.
export const REDACTIONS = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ['openai-key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/g],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g],
  ['aws-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['google-key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ['bearer', /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/g],
  ['url-credentials', /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@"']{1,64}:[^\s/@"']{1,128}@/gi],
  ['assignment', /\b([A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY)[A-Za-z0-9_]*)(\s*[=:]\s*)(["']?)[^\s"',;]{6,}\3/gi],
];

/** Mask secrets in text. Pure; safe to call on every string before it leaves the machine. */
export function redactText(s) {
  if (typeof s !== 'string' || s.length < 12) return s;
  let t = s;
  for (const [name, re] of REDACTIONS) {
    re.lastIndex = 0;
    if (name === 'bearer') t = t.replace(re, '$1 [redacted:bearer]');
    else if (name === 'url-credentials') t = t.replace(re, '$1[redacted:credentials]@');
    else if (name === 'assignment') t = t.replace(re, '$1$2[redacted]');
    else t = t.replace(re, '[redacted:' + name + ']');
  }
  return t;
}

/* ------------------------------------------------- whole-text convenience */

/** Parse a complete JSONL text (browser standalone mode / tests). Returns { events, stats, bad }. */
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
      const k = o.skipAttachments ? classifyHead(line.slice(0, LIMITS.headWindow)) : null;
      if (k && k.sure && (k.lk === LK.ATTACHMENT || k.lk === LK.BOOKKEEPING)) {
        if (k.lk === LK.ATTACHMENT) { stats.attachments++; events.push({ id: 'L' + pos, ts: null, kind: 'system', subtype: 'attachment', name: k.attType || 'attachment', bytes: line.length, at: pos, lazy: true }); }
        stats.skippedBytes += line.length;
      } else {
        let obj = null;
        try { obj = JSON.parse(line); } catch { bad++; }
        if (obj) {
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
