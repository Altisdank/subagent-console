// Events -> items (one per thing that happened) -> blocks (what the timeline draws). Pure functions.
import { kindOf } from './steps.mjs';
import { clean } from './format.mjs';

const REPORT_TOOLS = /^(SubagentHandback|StructuredOutput)$/;
const LONG_THOUGHT = 30000;
const RUN_GAP = 60000;
const RUN_MAX = 40;
const RUN_MAX_SHORT = 200;
export const FOLD_AT = 6;
export const FOLD_SHOWN = 5;

/**
 * opts: { main, active, complete, whole } - complete: the task at the top of the log is among the
 * events; whole: every row between it and the newest one is too.
 */
export function buildItems(events, opts) {
  const items = [];
  const calls = new Map();
  let assistant = false;
  let system = null;
  const push = (it) => { system = null; items.push(it); return it; };
  for (const e of events) {
    if (e.kind === 'thinking' || e.kind === 'text' || e.kind === 'tool_call' || e.kind === 'report') assistant = true;
    switch (e.kind) {
      case 'system': case 'meta':
        // a few system rows are part of the story: mail between agents, and what the user asked for
        if (e.subtype === 'relayed_request') { push({ k: 'prompt', key: e.id, ts: e.ts, role: 'before', text: e.text || '', ev: e }); break; }
        if (e.subtype === 'command' && opts.main) { push({ k: 'prompt', key: e.id, ts: e.ts, role: 'user', text: e.text || '', ev: e }); break; }
        if (e.subtype === 'agent_report' || e.subtype === 'agent_message' || e.subtype === 'task_notification' || e.subtype === 'compact_summary') { if ((e.text || '').trim()) push({ k: 'mail', key: e.id, ts: e.ts, sort: e.subtype, text: e.text, ev: e }); break; }
        if (!system) { system = { k: 'system', key: 's:' + e.id, ts: null, events: [] }; items.push(system); }
        system.events.push(e);
        break;
      case 'prompt':
        push({ k: 'prompt', key: e.id, ts: e.ts, role: opts.main ? 'user' : assistant || !opts.complete || e.followUp ? 'later' : 'task', text: e.text || '', ev: e });
        break;
      case 'thinking':
        push({ k: 'think', key: e.id, ts: e.ts, ms: typeof e.durationMs === 'number' ? e.durationMs : null, state: e.state || (e.hidden ? 'hidden' : 'text'), text: e.text || '', tokens: e.tokens || 0, ev: e });
        break;
      case 'text':
        if ((e.text || '').trim()) push({ k: 'text', key: e.id, ts: e.ts, text: e.text, ev: e });
        break;
      case 'tool_call': {
        const it = push({ k: 'step', key: e.id, ts: e.ts, tool: e.tool, input: e.input || {}, summary: e.summary || '', callId: e.callId, call: e, result: null, open: true });
        calls.set(e.callId, it);
        break;
      }
      case 'tool_result': {
        const it = calls.get(e.callId);
        if (it) { it.result = e; it.open = false; } else if (opts.whole && !REPORT_TOOLS.test(e.tool || '') && !calls.has('r:' + e.callId)) {
          push({ k: 'step', key: e.id, ts: e.ts, tool: e.tool || '?', input: {}, summary: '', callId: e.callId, call: e, result: e, open: false });
        }
        break;
      }
      case 'report':
        calls.set('r:' + e.callId, true);
        push({ k: 'report', key: e.id, ts: e.ts, text: e.text || '', ev: e });
        break;
      case 'error': {
        const prev = items[items.length - 1];
        // rows that could not be read say nothing about the agent: count them, do not raise an alarm
        if (e.source === 'parse') { if (prev && prev.k === 'unread') { prev.n++; } else push({ k: 'unread', key: e.id, ts: e.ts, n: 1, ev: e }); break; }
        push({ k: 'error', key: e.id, ts: e.ts, source: e.source, text: e.text || '', ev: e });
        break;
      }
      default: break;
    }
  }
  // before the first answer: the last prompt is the task, earlier ones are what the user asked for
  const tasks = items.filter((it) => it.k === 'prompt' && it.role === 'task');
  tasks.slice(0, -1).forEach((it) => { it.role = 'before'; });
  // the agent has ended: a call without an answer is no longer running
  if (!opts.active) for (const it of items) if (it.k === 'step') it.open = false;
  let ts = null;
  for (let i = items.length - 1; i >= 0; i--) { if (items[i].ts) ts = items[i].ts; else items[i].ts = ts; }
  return items;
}

/** The final answer, for every version of Claude Code: a report call, else the text that ended the turn. */
export function reportOf(items, finished) {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].k === 'report') return items[i];
  if (!finished) return null;
  for (let i = items.length - 1; i >= 0; i--) if (items[i].k === 'text') return items[i].ev.stop === 'end_turn' || !items.slice(i + 1).some((x) => x.k === 'step') ? items[i] : null;
  return null;
}

/* --------------------------------------------------------------- finding */

const hays = new WeakMap();
function hay(it) {
  const stamp = it.result ? 1 : 0;
  const src = it.call || it.ev;
  if (!src) return '';
  const c = hays.get(src);
  if (c && c.stamp === stamp) return c.text;
  let text = it.text || '';
  if (it.k === 'step') {
    const parts = [it.tool];
    const walk = (v, d) => { if (typeof v === 'string') parts.push(v); else if (v && typeof v === 'object' && d < 5) for (const x of Object.values(v)) walk(x, d + 1); };
    walk(it.input, 0);
    if (it.result) parts.push(it.result.text || '');
    text = parts.join('\n');
  }
  text = clean(text).toLowerCase();
  hays.set(src, { stamp, text });
  return text;
}
export function matches(it, needle, extra) {
  if (it.k === 'system') return false;
  if (extra && it.ev && extra.has(it.ev.id)) return true;
  if (extra && it.call && (extra.has(it.call.id) || (it.result && extra.has(it.result.id)))) return true;
  return hay(it).includes(needle);
}

export function failed(it) { return it.k === 'error' || (it.k === 'step' && Boolean(it.result) && it.result.ok === false); }
export function passes(it, only) {
  switch (only) {
    case 'errors': return failed(it);
    case 'commands': return it.k === 'step' && kindOf(it.tool) === 'Run';
    case 'files': return it.k === 'step' && /^(Read|Write|Search)$/.test(kindOf(it.tool)) && it.tool !== 'ToolSearch';
    case 'web': return it.k === 'step' && kindOf(it.tool) === 'Web';
    case 'text': return it.k === 'text' || it.k === 'prompt' || it.k === 'report';
    case 'thoughts': return it.k === 'think';
    default: return true;
  }
}
export const FILTERS = ['errors', 'commands', 'files', 'web', 'text', 'thoughts'];

/* -------------------------------------------------------------- drawing */

/**
 * Items -> blocks. Real logs are mostly "thought, used a tool, thought, used a tool", so a short
 * thought without words becomes a small note on the step it led to, and steps close in time form a run.
 */
export function layout(items, view) {
  const { depth, only, needle, extra } = view;
  const narrowed = only !== 'all' || Boolean(needle);
  const out = [];
  let hidden = 0;
  let pend = 0;
  const take = () => { const p = pend; pend = 0; return p; };
  for (const it of items) {
    if (it.k === 'system') {
      if (depth === 'all' && !narrowed) out.push({ k: 'system', key: it.key, ts: it.ts, events: it.events });
      else hidden += it.events.length;
      continue;
    }
    if (narrowed) {
      if (!passes(it, only) || (needle && !matches(it, needle, extra))) continue;
    } else if (it.k === 'think' && !it.text) {
      if (depth === 'short') continue;
      if (depth === 'medium' && (it.ms === null || it.ms < LONG_THOUGHT)) { pend += it.ms || 0; continue; }
    } else if ((it.k === 'think' || it.k === 'mail') && depth === 'short') continue;
    const last = out[out.length - 1];
    if (it.k === 'step') {
      const pre = take();
      const joins = last && last.k === 'run' && last.steps.length < (depth === 'short' ? RUN_MAX_SHORT : RUN_MAX) && (narrowed || depth === 'short' || !it.ts || !last.end || it.ts - last.end < RUN_GAP);
      if (joins) { last.steps.push(it); last.thought += pre; } else out.push({ k: 'run', key: 'run:' + it.key, ts: it.ts, end: null, pre, thought: 0, steps: [it] });
      const run = out[out.length - 1];
      run.end = (it.result && it.result.ts) || it.ts || run.end;
      continue;
    }
    out.push({ ...it, pre: take() });
  }
  return { blocks: out, hidden, rest: pend };
}

/** Which steps of a folded run stay visible: a few of them, and every one that failed. */
export function visibleSteps(run, tail) {
  const n = run.steps.length;
  if (n <= FOLD_AT) return run.steps;
  return run.steps.filter((x, i) => (tail ? i >= n - FOLD_SHOWN : i < FOLD_SHOWN) || failed(x));
}
