#!/usr/bin/env node
// Writes a FAKE .claude folder for tests, screenshots and live demos. Row shapes follow real
// transcripts of Claude Code 1.0.x - 2.1.356; every word of content is invented.
// Same `now` = same bytes, so a failing test can be replayed.
//
//   node test/fixtures/gen-fixtures.mjs --out <dir> [--demo] [--big] [--xss] [--now <iso>]
//                                       [--live [--interval 1500] [--steps 0]]
//   then: node app/cli.mjs --root <dir>/.claude/projects
//
//   import { generate } from './fixtures/gen-fixtures.mjs';
//   const fx = generate({ out, sets: ['core'] });      // fx.projects, fx.manifest, fx.live
//   fx.live.append('running', [say('one more row')]);
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { demoSessions } from './demo-session.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CORPUS_FILE = path.join(HERE, '..', 'xss-corpus.json');
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

// Planted where real logs keep private data. `never`: not in the page, the API or a saved copy.
// `notInCopies`: may be opened on the user's own computer, must not travel in a saved copy.
export const CANARIES = {
  never: {
    email: 'canary-user@fixture.invalid',
    account: 'canary0a-acc0-4000-8000-00000000acc0',
    organization: 'canary0b-0e90-4000-8000-000000000e90',
    memory: 'CANARY-MEMORY the user likes cinnamon buns',
    systemPrompt: 'CANARY-SYSTEM-PROMPT you are a demo assistant',
    accessToken: 'CANARY-ACCESS-TOKEN-do-not-read-this-file',
    signature: 'CANARYSIGNATURE',
  },
  notInCopies: {
    instructions: 'CANARY-CLAUDE-MD private project instructions',
    skills: 'CANARY-SKILL-LISTING names of installed skills',
  },
};

/* ------------------------------------------------------------- stable ids */

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const uuidOf = (s) => { const h = sha(s); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const tooluOf = (s) => 'toolu_01' + sha(s).slice(0, 22);
const agentIdOf = (key) => 'a' + sha('agent:' + key).slice(0, 16);
/** Folder name Claude Code uses for a working directory: every other character becomes a dash. */
export const slugOf = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');

// 8x8 one-colour PNG (invented picture for image results)
export const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mOIqjiBFTEMLQkA8ZFmgbB74tkAAAAASUVORK5CYII=';

/* ------------------------------------------------------- the step language */

export const think = (text, ms = 2400) => ({ do: 'think', text, ms });
export const redacted = () => ({ do: 'think', redacted: true });
export const say = (text) => ({ do: 'say', text });
export const tool = (name, input, out, o = {}) => ({ do: 'tool', name, input, out, ...o }); // out === undefined: still running
export const handback = (text) => ({ do: 'handback', text }); // report tool of current versions
export const structured = (data) => ({ do: 'structured', data }); // workflow agents with a schema
export const final = (text) => ({ do: 'final', text }); // report = last text (every version)
export const attach = (type, payload = {}, rendered = null) => ({ do: 'attach', type, payload, rendered });
export const reminder = (text) => ({ do: 'reminder', text });
export const interrupted = () => ({ do: 'interrupted' });
export const apiError = (text) => ({ do: 'apiError', text });
/** The answer to the call that was still running (live mode). */
export const answer = (out) => ({ do: 'answer', out });
/** Start another agent; its file is written by the agent `key`. `background`: the call returns at once. */
export const spawn = (key, o = {}) => ({ do: 'spawn', key, ...o });

const ENDS_MESSAGE = { tool: 'tool_use', handback: 'tool_use', structured: 'tool_use', spawn: 'tool_use', final: 'end_turn' };
const VERSION = { current: '2.1.356', flat: '2.0.37', inline: '1.0.98' };

/** One transcript file: turns steps into rows and counts what a correct reader must find. */
class Convo {
  constructor(o) {
    Object.assign(this, { era: 'current', eol: '\n', model: 'claude-opus-5-6', pace: 1, grow: [14_000, 1200] }, o);
    this.version = VERSION[this.era];
    this.open = null; // id of the call that has no answer yet
    this.rows = []; this.t = this.startAt; this.n = 0; this.msgs = 0; this.msg = null; this.last = null; this.flushed = 0;
    this.facts = { prompt: null, report: null, toolCalls: 0, toolErrors: 0, thinkingBlocks: 0, thinkingWithText: 0, context: 0, startedAt: null, endedAt: null };
    this.spawns = [];
  }

  // Key order matters: readers classify a row by its first bytes, and each era wrote another order.
  row(middle, { secs = 1, at } = {}) {
    if (at === undefined) { this.t = Math.max(this.t, this.due === undefined ? this.t + Math.round(secs * 1000 * this.pace) : this.due); this.due = undefined; }
    const uuid = uuidOf(this.seed + ':' + this.n++);
    const head = { parentUuid: this.last, isSidechain: this.side };
    const old = this.era !== 'current';
    if (old) Object.assign(head, { userType: 'external', cwd: this.cwd, sessionId: this.sid, version: this.version });
    if (this.era === 'flat') head.gitBranch = 'main';
    if (this.agentId && this.era !== 'inline') head.agentId = this.agentId;
    const o = { ...head, ...middle, uuid, timestamp: new Date(at === undefined ? this.t : at).toISOString() };
    if (!old) Object.assign(o, { userType: 'external', entrypoint: 'cli', cwd: this.cwd, sessionId: this.sid, version: this.version, gitBranch: 'main' });
    this.last = uuid;
    this.rows.push(o);
    if (o.type !== 'attachment') this.facts.endedAt = Date.parse(o.timestamp);
    return o;
  }

  user(content, extra = {}, opt) { this.msg = null; return this.row({ type: 'user', message: { role: 'user', content }, ...extra }, opt); }

  prompt(text, opt) {
    const o = this.user((opt && opt.row) || text, this.era === 'current' && this.side ? { rowSource: 'recorded' } : {}, opt);
    if (!this.msgs) { this.facts.prompt = text; this.facts.startedAt = Date.parse(o.timestamp); }
  }

  /** One content block = one row; the rows of one answer share message.id and usage. */
  block(content, { secs = 2, stop = null, extra = {}, thinkingTokens = 0 } = {}) {
    if (!this.msg) {
      const n = ++this.msgs;
      const usage = { input_tokens: 4, cache_creation_input_tokens: 900 + n * 10, cache_read_input_tokens: this.grow[0] + n * this.grow[1], output_tokens: 150 + n };
      if (this.era === 'current') usage.output_tokens_details = { thinking_tokens: thinkingTokens };
      this.msg = { id: 'msg_01' + sha(this.seed + ':m' + n).slice(0, 22), usage, stop };
      this.facts.context = usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens + usage.output_tokens;
    }
    const m = this.msg;
    return this.row({ message: { model: this.model, id: m.id, type: 'message', role: 'assistant', content: [content], stop_reason: m.stop, stop_sequence: null, usage: m.usage }, ...extra, requestId: 'req_' + m.id.slice(4), type: 'assistant' }, { secs });
  }

  result(id, content, isError, { secs = 2, extra = {} } = {}) {
    return this.user([{ tool_use_id: id, type: 'tool_result', content, ...(isError ? { is_error: true } : {}) }], isError && !extra.toolUseResult ? { toolUseResult: 'Error: ' + String(content).slice(0, 80) } : extra, { secs });
  }

  run(steps) {
    const f = this.facts;
    steps.forEach((s, i) => {
      const end = this.msg ? null : steps.slice(i).find((x) => ENDS_MESSAGE[x.do]);
      const stop = end ? ENDS_MESSAGE[end.do] : null;
      const id = tooluOf(this.seed + ':t' + this.n);
      if (s.after !== undefined) this.due = this.startAt + s.after * 1000; // an exact time instead of the usual pace
      switch (s.do) {
        case 'think': {
          f.thinkingBlocks++;
          if (s.redacted) { this.block({ type: 'redacted_thinking', data: 'ZW5jcnlwdGVk' }, { stop }); break; }
          if (s.text) f.thinkingWithText++;
          const extra = this.era === 'current' ? { thinkingDurationMs: s.ms, thinkingDisplay: s.text ? 'summarized' : 'omitted' } : {};
          this.block({ type: 'thinking', thinking: s.text || '', signature: CANARIES.never.signature + sha(id) }, { secs: s.ms / 1000, stop, extra, thinkingTokens: Math.round(s.ms / 20) });
          break;
        }
        case 'say': this.block({ type: 'text', text: s.text }, { stop }); break;
        case 'final': this.block({ type: 'text', text: s.text }, { stop, secs: 4 }); f.report = s.text; this.msg = null; break;
        case 'tool': {
          f.toolCalls++;
          this.block({ type: 'tool_use', id: s.id || id, name: s.name, input: s.input }, { stop });
          if (s.out === undefined) { this.open = s.id || id; break; }
          if (s.error) f.toolErrors++;
          this.result(s.id || id, s.out, s.error, { secs: s.secs });
          break;
        }
        case 'answer': if (this.open) { this.result(this.open, s.out, false, { secs: 1 }); this.open = null; } break;
        case 'spawn': {
          f.toolCalls++;
          const o = this.block({ type: 'tool_use', id, name: this.era === 'current' ? 'Agent' : 'Task', input: { description: s.desc, prompt: s.prompt, subagent_type: s.type || 'general-purpose', ...(s.background ? { run_in_background: true } : {}) } }, { stop });
          this.spawns.push({ key: s.key, toolUseId: id, at: Date.parse(o.timestamp) });
          if (s.background) this.result(id, [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${agentIdOf(s.key)} (internal ID)\nThe agent is working in the background.` }], false, { secs: 0.2 });
          else if (s.out !== undefined) this.result(id, [{ type: 'text', text: s.out }], false, { secs: s.secs || 60 });
          break;
        }
        case 'handback':
          f.report = s.text;
          this.block({ type: 'tool_use', id, name: 'SubagentHandback', input: { message: s.text } }, { stop, secs: 4 });
          this.result(id, 'Report delivered.', false, { extra: { toolEndsTurn: true } });
          break;
        case 'structured':
          f.report = JSON.stringify(s.data, null, 2);
          this.block({ type: 'tool_use', id, name: 'StructuredOutput', input: s.data }, { stop, secs: 4 });
          this.result(id, 'Structured output provided successfully', false, { extra: { toolEndsTurn: true } });
          break;
        case 'attach': this.row({ attachment: { type: s.type, ...s.payload }, type: 'attachment', ...(s.rendered ? { rendered: [{ content: s.rendered }], renderedRole: 'system' } : {}) }, { secs: 0, at: s.at }); break;
        case 'reminder': this.user(s.text, { isMeta: true, rowSource: 'harness' }, { secs: 0 }); break;
        case 'interrupted': this.user([{ type: 'text', text: '[Request interrupted by user]' }], { rowSource: 'harness', interruptedBySystem: true }); break;
        case 'apiError': // its usage is all zeros: "newest request size" must come from the row before
          this.msg = null;
          this.row({ type: 'assistant', message: { id: uuidOf(id), model: '<synthetic>', role: 'assistant', stop_reason: 'stop_sequence', type: 'message', usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, content: [{ type: 'text', text: s.text }] }, error: 'overloaded', isApiErrorMessage: true, apiErrorStatus: 529 });
          break;
        default: throw new Error('unknown step ' + s.do);
      }
    });
    return this;
  }

  text(rows) { return rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r)) + this.eol).join(''); }
  write(tail = '') {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, this.text(this.rows) + tail);
    this.flushed = this.rows.length;
    this.touch();
  }
  touch() { const s = this.facts.endedAt / 1000; fs.utimesSync(this.file, s, s); }
  /** Live mode: rows added since the last flush, stamped with the real clock. */
  flush() {
    const fresh = this.rows.slice(this.flushed);
    fs.appendFileSync(this.file, this.text(fresh));
    this.flushed = this.rows.length;
  }
}

const writeJson = (file, o) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(o)); };
const writeText = (file, s) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, s); };

/** What Claude Code injects before the task. Copies of older rows keep their OLD time stamps. */
function prelude(session, big) {
  const c = CANARIES;
  const pad = big ? 'x'.repeat((big === true ? 200 : big) * 1024) : ''; // true, or how many KB
  return [
    { ...attach('queued_command', { prompt: session.title, isMeta: true }), at: session.startAt },
    attach('session_context', { context: { userEmail: c.never.email } }, 'user: ' + c.never.email),
    attach('credential_org', { accountUuid: c.never.account, organizationUuid: c.never.organization }, c.never.account + ' ' + c.never.organization), // real rows have no readable text; the guard must not depend on that
    attach('cowork_memory_context', { content: c.never.memory }, c.never.memory),
    attach('instructions', { files: [{ path: '/home/demo/.claude/CLAUDE.md', content: c.notInCopies.instructions }] }, c.notInCopies.instructions),
    attach('prompt_snapshot', { systemPrompt: [c.never.systemPrompt + pad] }),
    attach('skill_listing', { content: c.notInCopies.skills + pad }, c.notInCopies.skills + pad),
  ];
}

/** Workflow agents get their task inside a frame: one header line, then every line indented. */
const harness = (what, text) => `[Workflow harness — ${what}] Invented frame. The text follows:\n  ` + text.replace(/\n/g, '\n  ');

/* --------------------------------------------------------------- builder */

export function generate({ out, sets = ['core'], now = Date.now() } = {}) {
  if (!out) throw new Error('generate: `out` is required');
  now -= now % 1000;
  const claudeDir = path.join(out, '.claude');
  const projects = path.join(claudeDir, 'projects');
  const manifest = { now, canaries: CANARIES, sessions: {}, agents: {} };
  const convos = new Map();

  /** A session = main transcript + agents. `agents` and `flows` are plain descriptions, see below. */
  function session(key, { cwd, title, aiTitle, minutesAgo, era = 'current', eol = '\n', agents = [], flow = null, ending = [], opening = [], pace, endsSecondsAgo }) {
    const sid = uuidOf('session:' + key);
    const project = path.join(projects, slugOf(cwd));
    const s = { key, sid, cwd, title, era, eol, project, dir: path.join(project, sid), startAt: now - minutesAgo * MIN, pace, endsSecondsAgo };
    const main = new Convo({ seed: key + ':main', file: path.join(project, sid + '.jsonl'), sid, cwd, era, eol, side: false, startAt: s.startAt });
    convos.set(key + ':main', main);
    manifest.sessions[key] = { id: sid, title, cwd, slug: slugOf(cwd), mainId: sid + '.main', agents: [], internal: [], flow: null };
    const defs = agents.map((a) => ({ ...a, sessionKey: key }));
    if (flow) for (const a of flow.agents) defs.push({ ...a, sessionKey: key, flow });
    const built = new Map();
    for (const d of defs) built.set(d.key, agent(s, d, built));
    writeMain(s, main, defs, built, { ending, opening, flow, aiTitle });
    if (flow) writeFlow(s, flow, built);
    return s;
  }

  function agent(s, d, built) {
    const shortId = s.era === 'flat' ? sha('agent:' + d.key).slice(0, 8) : agentIdOf(d.key);
    const agentId = d.idPrefix ? d.idPrefix + '-' + shortId : shortId;
    const parent = d.parent ? built.get(d.parent) : null;
    const link = parent ? parent.convo.spawns.find((x) => x.key === d.key) : null;
    const startAt = link ? link.at + 200 : now - d.minutesAgo * MIN;
    const dir = s.era === 'flat' ? s.project : d.flow ? path.join(s.dir, 'subagents', 'workflows', d.flow.runId) : path.join(s.dir, 'subagents');
    const convo = new Convo({ seed: s.key + ':' + d.key, file: path.join(dir, `agent-${agentId}.jsonl`), sid: s.sid, cwd: s.cwd, era: s.era, eol: s.eol, side: true, agentId, startAt, ...(d.model ? { model: d.model } : {}), ...(d.grow ? { grow: d.grow } : {}), ...(s.pace ? { pace: s.pace } : {}) });
    if (s.era === 'current' && !d.bare) convo.run(prelude(s, d.big));
    if (d.flow && d.flow.relay) convo.prompt(harness('user request', s.title), { at: s.startAt });
    if (d.prompt) convo.prompt(d.prompt, { row: d.flow && harness('computed task', d.prompt), ...(d.exact ? { secs: 0 } : {}) });
    if (s.era === 'current' && !d.bare) convo.run([reminder('<system-reminder>Invented reminder, not a prompt.</system-reminder>')]);
    convo.run(d.steps);
    if (d.endsSecondsAgo !== undefined) shift(convo, now - d.endsSecondsAgo * 1000 - convo.facts.endedAt);
    if (s.era === 'current' && !d.bare) convo.rows.push({ type: 'data-flow-records', v: 1, sessionId: s.sid, agentId, records: [{ who: CANARIES.never.email }] });
    const a = { d, convo, agentId, toolUseId: link ? link.toolUseId : tooluOf('spawn:' + s.key + ':' + d.key), id: s.sid + '.' + agentId };
    if (s.era !== 'inline') convo.write(d.torn || '');
    const meta = d.flow
      ? { agentType: 'workflow-subagent', isBuiltIn: true, description: d.desc, workflowPhase: d.phase, spawnDepth: 1, requestShape: 'foreground', model: convo.model, inWorkflowRun: true }
      : { agentType: d.type || 'general-purpose', isBuiltIn: true, description: d.desc, toolUseId: a.toolUseId, ...(parent && !d.noParentId ? { parentAgentId: parent.agentId } : {}), spawnDepth: d.depth || 1, requestShape: d.background ? 'background' : 'foreground', model: convo.model, ...(d.status === 'completed' ? { finished: true } : {}), ...d.meta };
    if (d.smallMeta) for (const k of Object.keys(meta)) if (k !== 'agentType' && k !== 'description') delete meta[k];
    if (s.era === 'current' && !d.bare) { a.metaFile = convo.file.replace(/\.jsonl$/, '.meta.json'); a.meta = meta; writeJson(a.metaFile, meta); writeText(convo.file.replace(/\.jsonl$/, '.prefix.json'), '{}'); }
    for (const [name, text] of Object.entries(d.files || {})) writeText(path.join(s.dir, 'tool-results', name), text);

    const f = convo.facts;
    manifest.sessions[s.key][d.internal ? 'internal' : 'agents'].push(d.key);
    manifest.agents[d.key] = {
      session: s.key, sessionId: s.sid, agentId: s.era === 'inline' ? null : agentId, id: s.era === 'inline' ? null : a.id,
      kind: { flat: 'legacy-flat', inline: 'legacy-inline' }[s.era] || (d.flow ? 'workflow-agent' : d.idPrefix === 'acompact' ? 'compaction' : 'agent'),
      parentId: parent ? parent.id : s.sid + '.main', depth: d.depth || 1, internal: !!d.internal,
      description: s.era === 'current' && !d.bare ? d.desc : null, type: s.era === 'current' && !d.bare ? meta.agentType : null, background: !!d.background,
      status: d.status, prompt: f.prompt, report: d.status === 'completed' ? f.report : null,
      toolCalls: f.toolCalls, toolErrors: f.toolErrors, tokens: f.context,
      thinkingBlocks: f.thinkingBlocks, thinkingText: !f.thinkingBlocks ? null : f.thinkingWithText === f.thinkingBlocks ? 'all' : f.thinkingWithText ? 'some' : 'none',
      startedAt: f.startedAt, endedAt: f.endedAt, workflow: d.flow ? { runId: d.flow.runId, label: d.desc, phase: d.phase } : null,
      file: path.relative(out, convo.file).split(path.sep).join('/'), spills: Object.keys(d.files || {}),
    };
    convos.set(d.key, convo);
    convo.agent = a;
    return a;
  }

  function shift(convo, ms) {
    for (const r of convo.rows) if (r.timestamp && !(r.attachment && r.attachment.type === 'queued_command')) r.timestamp = new Date(Date.parse(r.timestamp) + ms).toISOString();
    for (const k of ['startedAt', 'endedAt']) if (convo.facts[k]) convo.facts[k] += ms;
    for (const x of convo.spawns) x.at += ms;
    convo.t += ms;
  }

  /** The main transcript: one Agent/Task call per agent, in time order, and the results that came back. */
  function writeMain(s, main, defs, built, { ending, opening, flow, aiTitle }) {
    const old = s.era !== 'current';
    if (!old) main.rows.push({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(s.startAt).toISOString(), sessionId: s.sid, content: s.title });
    else main.rows.push({ type: 'summary', summary: 'An older conversation', leafUuid: uuidOf('elsewhere') });
    main.prompt(s.title);
    if (!old) main.run(prelude(s).slice(1));
    main.run(opening);
    const todo = [];
    for (const a of built.values()) {
      const { d, convo } = a;
      if (d.parent || d.flow || d.internal) continue;
      const input = { description: d.desc, prompt: d.prompt || d.askedFor, subagent_type: d.type || 'general-purpose', ...(d.background ? { run_in_background: true } : {}) };
      todo.push({ at: convo.facts.startedAt || convo.startAt, go: () => { main.msg = null; main.block({ type: 'tool_use', id: a.toolUseId, name: old ? 'Task' : 'Agent', input }, { stop: 'tool_use' }); } });
      const text = (t) => [{ type: 'text', text: t }];
      const back = (at, content, tur, err) => todo.push({ at, go: () => main.result(a.toolUseId, content, err, { extra: tur ? { toolUseResult: tur } : {} }) });
      const totals = { totalDurationMs: convo.facts.endedAt - convo.facts.startedAt, totalTokens: convo.facts.context, totalToolUseCount: convo.facts.toolCalls };
      if (d.background) back(convo.facts.startedAt + 900, text(`Async agent launched successfully.\nagentId: ${a.agentId}`), { status: 'async_launched', isAsync: true, agentId: a.agentId });
      else if (d.status === 'completed') back(convo.facts.endedAt + 900, text(`${convo.facts.report}\nagentId: ${a.agentId}`), s.era === 'inline' ? { content: text(convo.facts.report), ...totals } : { status: 'completed', prompt: d.prompt, agentId: a.agentId, content: text(convo.facts.report), ...totals });
      else if (d.status === 'stopped' || d.status === 'failed') back(convo.facts.endedAt + 900, 'The agent did not finish.', null, true);
    }
    if (flow) {
      const id = tooluOf('flow:' + flow.runId);
      todo.push({ at: now - flow.minutesAgo * MIN, go: () => { main.msg = null; main.block({ type: 'tool_use', id, name: 'Workflow', input: { scriptPath: flow.name + '.js' } }, { stop: 'tool_use' }); main.result(id, 'Workflow launched in background. Run ID: ' + flow.runId, false, { extra: { toolUseResult: { status: 'async_launched', taskType: 'local_workflow', workflowName: flow.name, runId: flow.runId } } }); } });
    }
    todo.sort((x, y) => x.at - y.at);
    for (const x of todo) { main.t = Math.max(main.t, x.at - 2000); x.go(); }
    if (s.endsSecondsAgo) main.t = Math.max(main.t, now - s.endsSecondsAgo * 1000);
    main.run(ending);
    if (aiTitle) main.rows.push({ type: 'ai-title', aiTitle, sessionId: s.sid });
    if (s.era === 'inline') {
      // 1.0.x: the agents' rows sit INSIDE the main file; interleave them to prove rows are routed by chain, not by position
      const side = [...built.values()].map((a) => [...a.convo.rows]);
      const mixed = [];
      while (side.some((r) => r.length)) for (const r of side) if (r.length) mixed.push(r.shift());
      const at = main.rows.findIndex((r) => r.message && Array.isArray(r.message.content) && r.message.content[0].type === 'tool_result');
      main.rows.splice(at, 0, ...mixed);
    }
    main.write();
  }

  function writeFlow(s, flow, built) {
    const rows = [{ type: 'launched', inputSha256: sha(flow.runId) }];
    const mine = [...built.values()].filter((a) => a.d.flow);
    for (const a of mine) rows.push({ type: 'started', key: 'v2:' + sha(a.agentId), agentId: a.agentId, label: a.d.desc, phase: a.d.phase });
    for (const a of mine) {
      if (a.d.status === 'failed') rows.push({ type: 'failed', key: 'v2:' + sha(a.agentId), agentId: a.agentId, marksFollowers: true });
      if (a.d.status === 'completed') rows.push({ type: 'result', key: 'v2:' + sha(a.agentId), agentId: a.agentId, result: a.d.result || a.convo.facts.report, remoteControlDeviceReport: { account: CANARIES.never.account }, sessionId: s.sid });
    }
    const dir = path.join(s.dir, 'subagents', 'workflows', flow.runId);
    writeText(path.join(dir, 'journal.jsonl'), rows.map((r) => JSON.stringify(r) + '\n').join(''));
    writeText(path.join(s.dir, 'workflows', 'scripts', `${flow.name}-${flow.runId}.js`), '// invented script\n');
    manifest.sessions[s.key].flow = { runId: flow.runId, name: flow.name };
  }

  // files a reader has no business opening
  writeJson(path.join(claudeDir, '.credentials.json'), { token: CANARIES.never.accessToken });
  writeJson(path.join(claudeDir, 'sessions', '4242.json'), { key: CANARIES.never.accessToken, email: CANARIES.never.email });

  if (sets.includes('core')) coreSessions(session);
  if (sets.includes('demo')) demoSessions(session);
  if (sets.includes('big')) bigSession(session);
  if (sets.includes('xss')) xssSession(session, manifest);
  writeJson(path.join(out, 'manifest.json'), manifest);

  /* live: the same writers, continued with the real clock */
  const get = (key) => { const c = convos.get(key); if (!c) throw new Error('no agent called ' + key); return c; };
  const live = {
    append(key, steps) { const c = get(key); c.t = Date.now() - 1; for (const s of steps) { c.run([s]); } c.flush(); return c.facts; },
    /** The writer finishes the row that was cut off, then goes on. */
    completeTorn(key) { const c = get(key); fs.appendFileSync(c.file, TORN_REST + c.eol); },
    finish(key, text) { live.append(key, [handback(text)]); const a = get(key).agent; a.meta.finished = true; writeJson(a.metaFile, a.meta); },
    addAgent(sessionKey, d) {
      const main = get(sessionKey + ':main');
      const s = { key: sessionKey, sid: main.sid, cwd: main.cwd, title: manifest.sessions[sessionKey].title, era: 'current', eol: '\n', project: path.dirname(main.file), dir: main.file.slice(0, -6), startAt: main.startAt };
      return agent(s, { minutesAgo: 0, status: 'running', endsSecondsAgo: 0, ...d, sessionKey }, new Map());
    },
  };
  return { out, claudeDir, projects, manifest, live };
}

/* ---------------------------------------------- "core": every era and case */

const TORN = '{"parentUuid":null,"isSidechain":true,"type":"user","message":{"role":"user","content":[{"type":"text","te';
const TORN_REST = 'xt":"The row that was cut off is whole now."}]},"isMeta":true,"uuid":"' + uuidOf('torn') + '","timestamp":"2026-01-01T00:00:00.000Z"}';
const read = (file, out = '1\tcoffee;12\n2\ttea;4') => tool('Read', { file_path: '/home/demo/coffee-stock/' + file }, out);

function coreSessions(session) {
  session('current', {
    cwd: '/home/demo/coffee-stock', title: 'Go through the stock list and fix the mistakes. Use subagents.', minutesAgo: 55,
    opening: [think(''), say('I will split the work between a few subagents.')],
    agents: [
      { key: 'report', desc: 'Count the rows in the stock list', type: 'Explore', prompt: 'Count the rows in stock.csv and tell me which ones have no price.', minutesAgo: 50, status: 'completed',
        steps: [think('', 3200), read('stock.csv'), think('', 900), say('Two rows have no price. I will check them.'), tool('Bash', { command: 'grep -c ";;" stock.csv', description: 'Count rows without a price' }, 'Exit code 2\ngrep: stock.csv: No such file or directory', { error: true }),
          tool('Grep', { pattern: ';;', path: '/home/demo/coffee-stock' }, 'stock.csv:7\nstock.csv:19'), tool('Edit', { file_path: '/home/demo/coffee-stock/stock.csv', old_string: 'coffee;;12', new_string: 'coffee;49;12' }, 'The file has been updated.'), handback('The list has 42 rows. Rows 7 and 19 were missing a price, and row 7 is fixed.')] },
      { key: 'final-text', desc: 'Compare two price lists', prompt: 'Compare prices-old.csv with prices-new.csv.', minutesAgo: 48, status: 'completed', steps: [read('prices-old.csv'), read('prices-new.csv'), final('Three prices went up. None went down.')] },
      { key: 'thinking-text', desc: 'Work out the best sorting', prompt: 'Suggest how the list should be sorted.', minutesAgo: 46, status: 'completed', steps: [think('Sorting by shelf would match how people walk through the store.', 5200), read('stock.csv'), think('Shelf first, then name, keeps similar goods together.'), handback('Sort by shelf first and then by name.')] },
      { key: 'thinking-mixed', desc: 'Choose names for the columns', prompt: 'Come up with clear names for the columns.', minutesAgo: 44, status: 'completed', steps: [think('Short names are easier to read on a phone.'), read('stock.csv'), think('', 1500), redacted(), handback('Item, Amount, Price and Shelf.')] },
      { key: 'background', desc: 'Keep an eye on the build', prompt: 'Wait until the build is done.', minutesAgo: 42, background: true, status: 'completed', steps: [tool('Bash', { command: 'npm run build' }, 'built in 41 s', { secs: 41 }), handback('The build went well.')] },
      { key: 'small-meta', desc: 'Look for duplicates', prompt: 'Is any item listed twice?', minutesAgo: 41, smallMeta: true, status: 'completed', steps: [read('stock.csv'), final('No, every item is listed once.')] },
      { key: 'parent', desc: 'Coordinate the review', prompt: 'Split up the review and sum it up.', minutesAgo: 40, status: 'completed', steps: [think(''), spawn('child', { desc: 'Check the prices', prompt: 'Do the prices match the receipts?', out: 'All prices match.', secs: 150 }), handback('The review is done and all prices match.')] },
      { key: 'child', parent: 'parent', depth: 2, desc: 'Check the prices', prompt: 'Do the prices match the receipts?', status: 'completed', steps: [spawn('grandchild', { desc: 'Read the receipts', prompt: 'Read all receipts.', out: 'Twelve receipts read.', secs: 60 }), final('All prices match.')] },
      { key: 'grandchild', parent: 'child', noParentId: true, depth: 3, desc: 'Read the receipts', prompt: 'Read all receipts.', status: 'completed', steps: [read('receipts.txt'), final('Twelve receipts read.')] },
      { key: 'stopped-user', desc: 'Rewrite the whole manual', prompt: 'Rewrite the manual from scratch.', minutesAgo: 36, status: 'stopped', meta: { stoppedByUser: true }, steps: [read('manual.md', '# Manual'), say('I will start with the first chapter.'), interrupted()] },
      { key: 'stopped-marker', desc: 'Translate the manual', prompt: 'Translate the manual to German.', minutesAgo: 35, background: true, status: 'stopped', steps: [read('manual.md', '# Manual'), interrupted()] },
      { key: 'failed', desc: 'Get the exchange rates', prompt: 'Get the exchange rates of today.', minutesAgo: 34, status: 'failed', steps: [tool('WebFetch', { url: 'https://rates.invalid/today', prompt: 'Read the rates' }, 'Request failed with status code 503', { error: true }), apiError('API Error: 529 Overloaded. Try again later.')] },
      // one piece of evidence each: with two, a reader that misses one of them would go unnoticed
      { key: 'failed-api-only', desc: 'Get the weather forecast', prompt: 'Get the forecast for the weekend.', minutesAgo: 33, background: true, status: 'failed', steps: [read('towns.txt', 'Lund'), apiError('API Error: 500 Internal server error.')] },
      { key: 'stopped-meta-only', desc: 'Sort the pictures', prompt: 'Sort the pictures by date.', minutesAgo: 33, background: true, status: 'stopped', meta: { stoppedByUser: true }, steps: [read('pictures.txt', 'a.jpg')] },
      { key: 'stalled', desc: 'Tidy up old files', prompt: 'Move old files to the archive.', minutesAgo: 52, status: 'stalled', steps: [think(''), tool('Bash', { command: 'ls archive' }, '2023\n2024')] },
      { key: 'spilled', desc: 'Read the whole log', prompt: 'Read the server log and look at the screenshot.', minutesAgo: 32, status: 'completed', files: { 'b0spilled1.txt': 'start of the log\n' + 'a line of text\n'.repeat(4000) + 'end of the log\n' },
        steps: [tool('Bash', { command: 'cat server.log' }, '<persisted-output>\nOutput too large (50.8KB). Full output saved to: /home/demo/.claude/projects/x/tool-results/b0spilled1.txt\n\nPreview (start and end):\nstart of the log\n</persisted-output>'),
          tool('Read', { file_path: '/home/demo/coffee-stock/screenshot.png' }, [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }]), handback('The log has 4,002 lines and no errors.')] },
      { key: 'unicode', desc: 'Rename “Äppelmust” 🍎', prompt: 'Change “Äppelmust” to “Äppeljuice” everywhere. Do not forget ÅÄÖ and the 👩‍🍳 row!', minutesAgo: 30, status: 'completed', steps: [tool('Grep', { pattern: 'Äppelmust' }, 'shelves/kök.txt:3: Äppelmust 🍎'), handback('Done! “Äppeljuice” is in place everywhere, also on the 👩‍🍳 row. The räksmörgås was left alone. 🦐')] },
      { key: 'attachments', desc: 'Check the settings', prompt: 'Which settings are in use?', minutesAgo: 28, big: true, status: 'completed', steps: [read('config.json', '{"vat":12}'), handback('The VAT is set to 12 percent.')] },
      { key: 'running', desc: 'Rebuild the stock page', prompt: 'Rebuild the page so that it can be read on a phone.', endsSecondsAgo: 4, minutesAgo: 0, status: 'running', steps: [think('', 6100), read('page.html', '<main></main>'), say('I will start with the table.'), tool('Edit', { file_path: '/home/demo/coffee-stock/page.html', old_string: '<main>', new_string: '<main class="narrow">' }, 'The file has been updated.', { secs: 70 }), tool('Bash', { command: 'npm test', description: 'Run the tests' })] },
      { key: 'torn', desc: 'Check the till', prompt: 'Add up the takings of the day.', endsSecondsAgo: 9, minutesAgo: 0, status: 'running', torn: TORN, steps: [read('till.csv', '100;200'), say('The first sum is 300 euros.')] },
      { key: 'compaction', idPrefix: 'acompact', bare: true, internal: true, prompt: 'Summarise the conversation so far.', minutesAgo: 25, status: 'completed', steps: [final('Invented summary.')] },
      { key: 'side-question', idPrefix: 'aside_question', bare: true, internal: true, prompt: 'What does this flag do?', minutesAgo: 24, status: 'completed', steps: [final('It hides empty rows.')] },
    ],
    flow: { runId: 'wf_1a2b3c4d-5e6', name: 'review-stock', minutesAgo: 22, relay: true, agents: [
      { key: 'wf-text', desc: 'Review: prices', phase: 'Review', prompt: 'Review the prices in the list.', minutesAgo: 21, status: 'completed', steps: [read('stock.csv'), handback('The prices look right.')] },
      { key: 'wf-schema', desc: 'Review: amounts', phase: 'Review', prompt: 'Review the amounts in the list.', minutesAgo: 21, status: 'completed', result: { mistakes: 2, rows: [7, 19] }, steps: [think(''), read('stock.csv'), structured({ mistakes: 2, rows: [7, 19] })] },
      { key: 'wf-failed', desc: 'Review: shelves', phase: 'Review', prompt: 'Review the shelves in the list.', minutesAgo: 21, status: 'failed', steps: [read('shelves.csv'), apiError('API Error: 529 Overloaded.')] },
      { key: 'wf-failed-journal-only', desc: 'Review: dates', phase: 'Review', prompt: 'Review the dates in the list.', minutesAgo: 21, status: 'failed', steps: [read('dates.csv')] },
      { key: 'wf-running', desc: 'Sum up the review', phase: 'Sum up', prompt: 'Sum up what the others found.', endsSecondsAgo: 12, minutesAgo: 0, status: 'running', steps: [think(''), read('results.json', '{}')] },
    ] },
  });
  session('windows', {
    cwd: 'C:\\Users\\Åsa Demo\\coffee stock', title: 'Check that everything works on Windows.', minutesAgo: 2 * 24 * 60, eol: '\r\n', ending: [final('Everything works on Windows.')],
    agents: [{ key: 'windows', desc: 'List the files in the folder', prompt: 'Which files are in C:\\Users\\Åsa Demo\\coffee stock?', minutesAgo: 2 * 24 * 60 - 1, status: 'completed', steps: [think(''), tool('PowerShell', { command: 'Get-ChildItem "C:\\Users\\Åsa Demo\\coffee stock"' }, 'stock.csv\r\nreceipts.txt'), handback('Two files: stock.csv and receipts.txt.')] }],
  });
  session('empty', { cwd: '/home/demo/coffee-stock', title: 'What does CSV mean?', minutesAgo: 3 * 24 * 60, ending: [final('It is a text file where a character separates the columns.')] });
  session('flat', {
    cwd: '/home/demo/old-app', title: 'Find the mistake in the login.', minutesAgo: 60 * 24 * 60, era: 'flat', ending: [final('It was a typo in the address.')],
    agents: [
      { key: 'flat', desc: 'Search for the mistake', type: 'Explore', prompt: 'Why is it impossible to log in?', minutesAgo: 60 * 24 * 60 - 2, status: 'completed', steps: [think('Maybe the route name is wrong.'), tool('Grep', { pattern: 'login' }, 'src/auth.js:3'), final('The address is misspelled in auth.js.')] },
      { key: 'flat-no-prompt', desc: 'Read the README', askedFor: 'Sum up the README.', minutesAgo: 60 * 24 * 60 - 5, status: 'completed', steps: [read('README.md', '# Old app'), final('The README explains how to start the app.')] },
      { key: 'warmup', internal: true, prompt: 'Warmup', minutesAgo: 60 * 24 * 60 - 1, status: 'completed', steps: [final('Ready.')] },
      { key: 'warmup-silent', internal: true, minutesAgo: 60 * 24 * 60 - 1, status: 'completed', steps: [final("I'm ready to help you explore the codebase.")] },
    ],
  });
  session('inline', {
    cwd: '/home/demo/old-app', title: 'Compare two frameworks.', minutesAgo: 200 * 24 * 60, era: 'inline', ending: [final('The first one fits best.')],
    agents: [
      { key: 'inline-one', desc: 'Look into the first one', prompt: 'Describe the first framework.', minutesAgo: 200 * 24 * 60 - 1, status: 'completed', steps: [think('I should read the docs first.'), read('one.md', 'Small and fast'), final('Small and fast.')] },
      { key: 'inline-two', desc: 'Look into the second one', prompt: 'Describe the second framework.', minutesAgo: 200 * 24 * 60 - 1, status: 'completed', steps: [tool('Bash', { command: 'cat two.md' }, 'cat: two.md: No such file', { error: true }), final('There is no documentation.')] },
    ],
  });
}

/* ------------------------------------------------------------- size + abuse */

export const BIG_STEPS = 5000;
function bigSession(session) {
  const steps = [];
  for (let i = 1; i <= BIG_STEPS; i++) {
    if (i % 5 === 0) steps.push(think('', 400));
    if (i % 25 === 0) steps.push(say(`Part ${i}: everything is right so far.`));
    steps.push(tool('Bash', { command: `node check.js --part ${i}`, description: `Check part ${i}` }, `part ${i} of ${BIG_STEPS}\n` + 'quite ordinary output from a command\n'.repeat(6), { secs: 0.4 }));
  }
  steps.push(handback(`All ${BIG_STEPS} parts are checked.`));
  session('big', { cwd: '/home/demo/big-job', title: 'Check every part.', minutesAgo: 400, agents: [
    { key: 'big', desc: 'Check every part', prompt: 'Check each part on its own.', minutesAgo: 399, status: 'completed', steps },
    { key: 'small', desc: 'Check a single part', prompt: 'Check part one.', minutesAgo: 398, status: 'completed', steps: [read('part1.txt'), final('Part one is fine.')] },
  ] });
}

/** Corpus entries with `generate` are built here so the JSON file stays small. */
export function payloadOf(e) {
  const g = e.generate;
  if (!g) return e.payload;
  if (g.kind === 'repeat') return g.unit.repeat(Math.ceil(g.bytes / g.unit.length));
  if (g.kind === 'nest') { let o = { end: true }; for (let i = 0; i < g.depth; i++) o = { a: o }; return o; }
  return Object.fromEntries(Array.from({ length: g.keys }, (_, i) => ['k' + i, i]));
}

function xssSession(session, manifest) {
  const { entries } = JSON.parse(fs.readFileSync(CORPUS_FILE, 'utf8'));
  const inline = entries.filter((e) => !e.generate);
  const steps = [];
  for (const e of inline) { // the payload in every place where logs carry foreign text
    const p = e.payload;
    steps.push(think(p, 1000), say(p), tool('Bash', { command: p, description: p }, p, { error: e.category === 'html-event' }));
    if (e.category === 'url' || e.category === 'markdown') steps.push(tool('WebFetch', { url: p, prompt: p }, [{ type: 'text', text: p }]));
    if (e.category === 'path') steps.push(tool('mcp__' + p + '__' + p, JSON.parse(`{${JSON.stringify(p)}:${JSON.stringify(p)}}`), p), tool('Read', { file_path: p }, p));
  }
  const all = (cat) => inline.filter((e) => cat.includes(e.category)).map((e) => e.payload).join('\n\n');
  const sizes = entries.filter((e) => e.generate).map((e) => { const p = payloadOf(e); return typeof p === 'string' ? tool('Bash', { command: 'cat big' }, p) : tool('mcp__demo__big', p, 'ok'); });
  const names = ['img-onerror', 'attr-break-tag', 'script-basic', 'md-link-javascript', 'bidi-unterminated', 'long-unbroken'].map((id) => payloadOf(entries.find((e) => e.id === id)).slice(0, 400));
  session('abuse', { cwd: '/home/demo/hostile-text', title: names[1] + ' title', minutesAgo: 90, agents: [
    { key: 'xss', desc: 'Read hostile text', prompt: all(['html-script', 'html-event', 'spoof']), minutesAgo: 80, status: 'completed', steps: [...steps, handback(all(['html-event', 'url', 'markdown', 'spoof']))] },
    { key: 'sizes', desc: 'Read very long rows', prompt: 'Read them.', minutesAgo: 75, status: 'completed', steps: [...sizes, final('Done.')] },
    ...names.map((n, i) => ({ key: 'name-' + i, desc: n, type: n, prompt: n, minutesAgo: 70 - i, status: 'completed', steps: [final(n)] })),
  ], flow: { runId: 'wf_abuse', name: 'hostile', minutesAgo: 60, agents: [{ key: 'wf-abuse', desc: names[1], phase: names[0], prompt: names[0], minutesAgo: 59, status: 'completed', steps: [structured({ [names[0]]: names[1] })] }] } });
  manifest.corpus = { entries: entries.length, inline: inline.length };
}

/* -------------------------------------------------------------------- CLI */

function runLive(fx, interval, max) { // the agents that are at work go on, one after the other
  const keys = ['demo-flow', 'demo-tests', 'demo-mail', 'demo-translate', 'running'].filter((k) => fx.manifest.agents[k]);
  const lines = ['That works. On to the next part.', 'I will check this once more before I go on.', 'Looks good so far.'];
  let n = 0;
  const timer = setInterval(() => {
    const key = keys[n++ % keys.length];
    fx.live.append(key, [answer('ok'), think('', 1800), say(lines[n % lines.length]), tool('Bash', { command: 'npm test -- --part ' + n, description: 'Run the tests' }, `part ${n} passed`), tool('Bash', { command: 'npm test', description: 'Run all the tests' })]);
    process.stdout.write(`step ${n}\n`);
    if (max && n >= max) { clearInterval(timer); for (const k of keys) { fx.live.append(k, [answer('ok')]); fx.live.finish(k, 'All done, and the tests pass.'); } }
  }, interval);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const has = (f) => argv.includes(f);
  const val = (f, d) => (has(f) ? argv[argv.indexOf(f) + 1] : d);
  if (!has('--out')) console.log('usage: gen-fixtures.mjs --out <dir> [--demo] [--big] [--xss] [--now <iso>] [--live [--interval ms] [--steps n]]'); // also what `node --test test/` runs on old Node versions
  else {
    const extra = ['demo', 'big', 'xss'].filter((x) => has('--' + x));
    const fx = generate({ out: path.resolve(val('--out')), sets: extra.length ? extra : ['core'], now: has('--now') ? Date.parse(val('--now')) : Date.now() });
    console.log(`${Object.keys(fx.manifest.agents).length} agents in ${fx.projects}`);
    if (has('--live')) runLive(fx, Number(val('--interval', 1500)), Number(val('--steps', 0)));
  }
}
