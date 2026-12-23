// What a tool step is called in plain words, which icon it gets and what its right-hand column says.
import { h } from './dom.mjs';
import { t, tn, tx, num, has } from './i18n.mjs';
import { clean, durFine, shortPath, size } from './format.mjs';
import { countDiff, editsOf, lineDiff } from './diff.mjs';
import { isShort, looksLikeCommand, readCommand } from '../../core/command.mjs';

const KIND = {
  Read: 'Read', NotebookRead: 'Read', ReadMcpResourceTool: 'Read',
  Grep: 'Search', Glob: 'Search', LS: 'Search', ToolSearch: 'Search', SearchSkills: 'Search', FindSkills: 'Search',
  Bash: 'Run', PowerShell: 'Run', BashOutput: 'Run', TaskOutput: 'Run', KillShell: 'Run', TaskStop: 'Run', Monitor: 'Run',
  Write: 'Write', Edit: 'Write', MultiEdit: 'Write', NotebookEdit: 'Write',
  WebFetch: 'Web', WebSearch: 'Web', Agent: 'Agent', Task: 'Agent', Workflow: 'Agent',
};
const KIND_ICON = { Read: 'file', Search: 'search', Run: 'terminal', Write: 'pencil', Web: 'globe', Agent: 'branch', Other: 'bolt' };
const TOOL_ICON = { Skill: 'spark', TodoWrite: 'list', TaskCreate: 'list', TaskUpdate: 'list', TaskList: 'list', TaskGet: 'list', SendMessage: 'say', AskUserQuestion: 'say' };
const RE_PICTURE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

export function kindOf(tool) { return Object.prototype.hasOwnProperty.call(KIND, tool) ? KIND[tool] : 'Other'; }
export function isTodo(tool) { return tool === 'TodoWrite' || tool === 'TaskCreate' || tool === 'TaskUpdate' || tool === 'TaskList' || tool === 'TaskGet'; }
export function stepIcon(step) {
  if (step.tool === 'Read' && RE_PICTURE.test(str(step.input.file_path))) return 'picture';
  if (step.tool.startsWith('mcp__')) return 'plug';
  return TOOL_ICON[step.tool] || KIND_ICON[kindOf(step.tool)];
}

function str(v) { return typeof v === 'string' ? v : v === null || v === undefined ? '' : typeof v === 'object' ? '' : String(v); }
function line(v, max) {
  const x = clean(str(v)).replace(/\s+/g, ' ').trim();
  return x.length > (max || 160) ? x.slice(0, (max || 160) - 1) + '…' : x;
}
function host(url) { try { return new URL(url).host.replace(/^www\./, ''); } catch { return line(url, 60); } }
/** Nearly every command starts by going to a folder or naming one: that part says nothing about what it does. */
function shortCommand(v) { const x = line(v, 800); const y = x.replace(/^(?:(?:cd\s+|\w+=)(?:"[^"]*"|'[^']*'|[^\s;&|"'()]+)\s*(?:&&|;)\s*)+/, ''); return line(y || x, 120); }
const code = (text, title) => h('code', title ? { title } : null, text);
const words = (name) => line(String(name).replace(/[_-]+/g, ' '), 60);

/** A command in plain words where they can be found, else the command itself. */
function commandSentence(command, now) {
  const ns = now ? 'cmdNow.' : 'cmd.';
  // a few words of the command itself tell one step from the next
  const tail = (text) => (now ? null : h('code', { class: 'tool__cmd', title: line(command, 400) }, line(text, 120)));
  if (isShort(command)) return tx(now ? 'toolNow.Bash' : 'tool.Bash', { command: code(shortCommand(command), line(command, 400)) });
  const k = readCommand(command);
  if (!k) return [t(now ? 'toolNow.BashLabel' : 'tool.BashLabel'), tail(shortCommand(command))].filter(Boolean);
  if (k.kind === 'read') {
    const [file, file2] = k.files.map((x) => code(line(x, 60)));
    const n = k.files.length;
    return n > 2 ? tx(ns + 'readMore' + (n === 3 ? '_one' : '_other'), { file, file2, n: num(n - 2) }) : n === 2 ? tx(ns + 'read2', { file, file2 }) : n ? tx(ns + 'read', { file }) : [t(ns + 'readPlain')];
  }
  const bare = has(ns + k.kind + 'Plain');
  if (k.file) return tx(ns + k.kind, { file: code(line(k.file, 60)) });
  if (k.host) return tx(ns + k.kind, { host: line(k.host, 60) });
  return [t(ns + k.kind + (bare ? 'Plain' : '')), tail(k.text)].filter(Boolean); // nothing to name
}

/** The sentence of a step, as text and nodes. `now`: present tense, for a step in progress. */
export function sentence(step, cwd, now) {
  const { tool } = step;
  const i = step.input || {};
  const ns = now ? 'toolNow.' : 'tool.';
  const path = str(i.file_path || i.notebook_path || i.path);
  const file = path ? code(shortPath(path, cwd), clean(path)) : '';
  switch (tool) {
    case 'Read':
      if (now) return tx('toolNow.Read', { file });
      if (RE_PICTURE.test(path)) return tx('tool.ReadImage', { file });
      if (i.offset || i.limit) { const from = Number(i.offset) || 1; if (i.limit) return tx('tool.ReadRange', { file, from: num(from), to: num(from + Number(i.limit) - 1) }); }
      return tx('tool.Read', { file });
    case 'Write': return tx(ns + 'Write', { file });
    case 'Edit': case 'MultiEdit': return tx(ns + 'Edit', { file });
    case 'NotebookEdit': return tx(now ? 'toolNow.Edit' : 'tool.NotebookEdit', { file });
    case 'Bash': case 'PowerShell': {
      const label = line(i.description); // the agent's own words for it
      if (label) return [h('span', { title: line(i.command, 400) }, label)];
      if (i.run_in_background && !now) return tx('tool.BashBackground', { command: code(shortCommand(i.command), line(i.command, 400)) });
      return commandSentence(str(i.command), now);
    }
    case 'Grep': return path && !now ? tx('tool.GrepIn', { pattern: line(i.pattern, 80), path: code(shortPath(path, cwd), clean(path)) }) : tx(ns + 'Grep', { pattern: line(i.pattern, 80) });
    case 'Glob': return tx(ns + 'Glob', { pattern: code(line(i.pattern, 80)) });
    case 'WebFetch': return tx(ns + 'WebFetch', { host: h('span', { title: clean(str(i.url)) }, host(str(i.url))) });
    case 'WebSearch': return now ? [t('toolNow.WebSearch')] : tx('tool.WebSearch', { query: line(i.query, 100) });
    case 'Agent': case 'Task': return tx(ns + 'Agent', { name: h('strong', null, line(i.description || i.subagent_type || step.summary, 100)) });
    case 'Workflow': {
      const name = str(i.name) || (step.result && step.result.workflow && step.result.workflow.name) || (i.scriptPath ? shortPath(str(i.scriptPath)).split('/').pop().replace(/\.m?js$/, '') : '');
      if (now) return [t('toolNow.Workflow')];
      return name ? tx('tool.Workflow', { name: h('strong', null, words(name)) }) : [t('tool.WorkflowPlain')];
    }
    case 'Skill': return tx(ns + 'Skill', { name: h('strong', null, line(i.skill || step.summary, 60)) });
    case 'ToolSearch': return [t(ns + 'ToolSearch')];
    case 'SearchSkills': return now ? [t('toolNow.ToolSearch')] : tx('tool.SearchSkills', { query: line(i.query || step.summary, 80) });
    case 'SendMessage': return tx(ns + 'SendMessage', { name: h('strong', null, line(i.to || i.recipient || '', 60)) });
    case 'BashOutput': case 'TaskOutput': case 'Monitor': return [t('tool.TaskOutput')];
    case 'KillShell': case 'TaskStop': return [t('tool.TaskStop')];
    case 'SubagentHandback': case 'StructuredOutput': return [t(ns + 'SubagentHandback')];
    default: break;
  }
  if (isTodo(tool)) return [t(ns + 'TodoWrite')];
  if (!now && has('tool.' + tool)) return [t('tool.' + tool)];
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (m) return tx(ns + 'mcp', { tool: h('strong', null, words(m[2])), server: words(m[1].replace(/^(claude_ai|plugin)_/, '')) });
  return tx(ns + 'other', { name: h('strong', null, words(tool)) });
}

/** "What is it doing right now", from AgentSummary.activity (which only carries tool + summary). */
export function activitySentence(activity, cwd) {
  if (!activity) return [t('toolNow.thinking')];
  if (activity.kind !== 'tool_call') return [t(activity.kind === 'thinking' ? 'toolNow.thinking' : 'toolNow.thinkingNext')];
  const sum = activity.summary || '';
  const tool = activity.tool || '';
  const input = {};
  if (tool === 'Bash' || tool === 'PowerShell') {
    if (!sum) return [t('toolNow.BashLabel')];
    // the summary is what the agent called the command, or else the command itself
    return looksLikeCommand(sum) ? commandSentence(sum, true).map((x) => (typeof x === 'string' ? x : x.textContent)) : [line(sum, 160)];
  }
  if (/^(Read|Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) input.file_path = sum;
  else if (tool === 'Grep' || tool === 'Glob') input.pattern = sum;
  else if (tool === 'WebFetch') input.url = sum;
  else if (tool === 'Agent' || tool === 'Task') input.description = sum;
  else if (tool === 'Skill') input.skill = sum;
  if (/^(Read|Write|Edit|MultiEdit|NotebookEdit|Agent|Task|Skill|WebFetch|Grep)$/.test(tool) && !sum) return [t('toolNow.other', { name: tool })];
  // plain text only: the row is cut with an ellipsis and must not hold boxes
  return sentence({ tool, input, summary: sum }, cwd, true).map((x) => (typeof x === 'string' ? x : x.textContent));
}

function countLines(text) {
  const x = text.replace(/\n+$/, '');
  return x === '' ? 0 : x.split('\n').length;
}

/** The short answer in the right-hand column of a step. */
export function resultLabel(step, agent) {
  const r = step.result;
  if (!r) return t(step.open ? 'block.toolRunning' : 'block.toolNoAnswer'); // the agent ended before an answer came
  if (r.ok === false) return t('block.toolFailed');
  const took = r.durationMs !== undefined && r.durationMs !== null ? r.durationMs : null;
  const text = r.text || '';
  switch (step.tool) {
    case 'Read': {
      if (r.images) return t('block.image');
      if (r.truncated) return r.chars ? size(r.chars) : '';
      const body = text.replace(/<system-reminder>[\s\S]*$/, '');
      return tn('block.lines', countLines(body));
    }
    case 'Grep': case 'Glob': case 'LS': {
      if (/^No (files|matches) found/i.test(text) || text.trim() === '') return t('block.noMatches');
      const f = /^Found (\d+) files?/i.exec(text);
      if (f) return tn('block.files', Number(f[1]));
      const tot = /Found (\d+) total occurrences? across (\d+) files?/i.exec(text);
      if (tot) return t('block.matchesInFiles', { matches: tn('block.matches', Number(tot[1])), files: tn('block.files', Number(tot[2])) });
      if (r.truncated) return '';
      const n = countLines(text.replace(/\n\n\[Showing[\s\S]*$/, ''));
      return step.tool === 'Grep' && step.input.output_mode === 'content' ? tn('block.matches', n) : tn('block.files', n);
    }
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': {
      const c = diffStat(step);
      return t('block.linesChanged', { added: num(c.added), removed: num(c.removed) });
    }
    case 'Write': return tn('block.lines', countLines(str(step.input.content)));
    case 'Agent': case 'Task':
      if (agent) return agent.word;
      return r.agent && r.agent.durationMs ? t('block.doneIn', { duration: durFine(r.agent.durationMs) }) : '';
    default:
      return took !== null && took >= 50 ? durFine(took) : '';
  }
}

const stats = new WeakMap();
/** The diff of an Edit step, computed once per step. */
export function diffOf(step) {
  let v = stats.get(step.call);
  if (!v) {
    const parts = editsOf(step.input).map(([a, b]) => lineDiff(clean(a), clean(b)));
    const rows = [];
    parts.forEach((p, i) => { if (i) rows.push(['gap', '']); rows.push(...p); });
    v = { rows, ...countDiff(rows) };
    stats.set(step.call, v);
  }
  return v;
}
function diffStat(step) { return diffOf(step); }

/** The input as readable "name: value" lines; nothing is hidden, only laid out. */
export function inputText(input) {
  const out = [];
  for (const [k, v] of Object.entries(input || {})) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string') out.push(v.includes('\n') ? k + ':\n' + v : k + ': ' + v);
    else if (typeof v === 'object') out.push(k + ': ' + JSON.stringify(v, null, 2));
    else out.push(k + ': ' + v);
  }
  return clean(out.join('\n'));
}
