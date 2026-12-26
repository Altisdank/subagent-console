// From log lines to the steps the pane draws. Pure: no `$`, no drawing.
//
// `app/core/normalize.mjs` turns a line into events (the same model the web
// page uses); this file folds events into steps, a tool call and its answer
// into one, and says each call as a plain sentence.
import { LIMITS, LK, classifyHead, normalizeLine, parseLine } from '../core/normalize.mjs'
import type {
  AgentEvent,
  Calls,
  SystemEvent,
  TextEvent,
  ThinkingEvent,
  ToolResultEvent,
} from '../core/normalize.mjs'
import type { ConsoleCall, ConsoleNote, ConsoleRole, ConsoleRow, ConsoleSent } from '../types'
import { isShort, readCommand } from '../core/command.mjs'
import { fill, words } from './strings'
import { clean, firstLines, head, oneLine, splitText } from './text'

// Memory bounds of one opened agent. What is cut is counted, never silent.
const TEXT_CHARS = 200_000
const TOOL_CHARS = 16_000

// What one row draws.
const PART_CHARS = 6_000
const PROMPT_PREVIEW = { lines: 8, chars: 600 }
const RESULT_PREVIEW = { lines: 3, chars: 280 }
const ERROR_PREVIEW = { lines: 6, chars: 600 }

// What one page holds. A tree draws its first 100,000 characters and drops the
// Buttons after the cut: a page stays far under that.
const PAGE_CHARS = 24_000
const PAGE_ROWS = 40

/** A text as kept, and how many of its characters were not. */
type Kept = { text: string; cut: number }

export type Step = { at?: number } & (
  | ({ kind: 'prompt'; id: string; role: ConsoleRole } & Kept)
  | ({ kind: 'note'; id: string; sort: ConsoleNote; name: string } & Kept)
  | ({ kind: 'thinking'; id: string; durationMs: number } & Kept)
  | ({ kind: 'text'; id: string } & Kept)
  | ({ kind: 'report'; id: string } & Kept)
  | { kind: 'error'; id: string; text: string; isStop: boolean }
  | {
      kind: 'tool'
      id: string
      callId: string
      call: ConsoleCall
      sent: ConsoleSent
      got?: string
      /** Characters of the answer left out of `got`. */
      gotCut: number
      isError: boolean
      isSpilled: boolean
      images: number
      durationMs?: number
      /** The subagent the call started, where its answer names it. */
      childId?: string
    }
)

/** One opened agent's whole workflow, as read so far. */
export type Story = {
  steps: Step[]
  /** Where each tool call without an answer stands in `steps`. */
  waiting: Map<string, number>
  /** Where the report of each report call stands in `steps`. */
  reports: Map<string, number>
  calls: Calls
  /** Rows the system added, left out of the steps. */
  hidden: number
  thoughtsWithText: number
  thoughtsWithout: number
}

export const newStory = (): Story => ({
  steps: [],
  waiting: new Map(),
  reports: new Map(),
  calls: new Map(),
  hidden: 0,
  thoughtsWithText: 0,
  thoughtsWithout: 0,
})

// ---------------------------------------------------------------------------
// Lines to events.
// ---------------------------------------------------------------------------

/** What the system adds that says something to the agent, and so to a reader. */
const NOTES: Record<string, ConsoleNote | undefined> = {
  agent_report: 'report',
  agent_message: 'message',
  task_notification: 'notice',
}

const isNews = (event: SystemEvent): boolean =>
  (NOTES[event.subtype] !== undefined || event.subtype === 'relayed_request') &&
  (event.text ?? '').trim() !== ''

/**
 * The events of one line, and how many of them the system added without a word
 * for a reader. Injected context is most of a log's bytes: its lines are told
 * by their first bytes and never parsed.
 */
export const eventsOf = (
  line: string,
  calls?: Calls,
): { events: AgentEvent[]; hidden: number } => {
  const kind = classifyHead(line.slice(0, LIMITS.headWindow))

  if (kind.sure && kind.lk === LK.BOOKKEEPING) {
    return { events: [], hidden: 0 }
  }
  // The one attachment that may hold words of a person's: a message sent while
  // the agent worked.
  if (kind.sure && kind.lk === LK.ATTACHMENT && kind.attType !== 'queued_command') {
    return { events: [], hidden: 1 }
  }
  // Of a torn or foreign line it answers nothing: no reason to stop.
  const events = normalizeLine(parseLine(line), {
    full: true,
    ...(calls === undefined ? {} : { calls }),
  })

  return {
    events,
    hidden: events.filter(event => event.kind === 'system' && !isNews(event)).length,
  }
}

// ---------------------------------------------------------------------------
// A tool call as a sentence.
// ---------------------------------------------------------------------------

const NAME_CHARS = 60

const textIn = (input: Record<string, unknown>, ...names: string[]): string => {
  for (const name of names) {
    const value = input[name]

    if (typeof value === 'string' && value.trim() !== '') {
      return value
    }
    if (Array.isArray(value) && value.length > 0) {
      return value.filter(one => typeof one === 'string').join(', ')
    }
  }

  return ''
}

const fileName = (path: string): string =>
  oneLine(path.split(/[\\/]/).filter(part => part !== '').pop() ?? path, NAME_CHARS)

const hostName = (url: string): string => {
  const host = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?([^/:?#]+)/i.exec(url)?.[1]

  return oneLine(host ?? url, NAME_CHARS)
}

const spaced = (name: string): string => oneLine(name.replace(/[_-]+/g, ' '), NAME_CHARS)

/** Keeps the few short values the sentence needs, not the whole input. */
export const callOf = (tool: string, input: Record<string, unknown>): ConsoleCall => {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)

  if (mcp?.[1] !== undefined && mcp[2] !== undefined) {
    return {
      say: 'mcp',
      args: {
        server: spaced(mcp[1].replace(/^(?:claude_ai|plugin)_/, '')),
        tool: spaced(mcp[2]),
      },
    }
  }
  switch (tool) {
    case 'Read': {
      const { offset, limit } = input
      const path = textIn(input, 'file_path')
      const file = fileName(path)

      return /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(path)
        ? { say: 'ReadImage', args: { file } }
        : typeof offset === 'number' && typeof limit === 'number' && limit > 0
          ? {
              say: 'ReadRange',
              args: { file, from: String(offset), to: String(offset + limit - 1) },
            }
          : { say: 'Read', args: { file } }
    }
    case 'Write':
      return { say: 'Write', args: { file: fileName(textIn(input, 'file_path')) } }
    case 'Edit':
    case 'MultiEdit':
      return { say: 'Edit', args: { file: fileName(textIn(input, 'file_path')) } }
    case 'NotebookEdit':
      return { say: 'NotebookEdit', args: { file: fileName(textIn(input, 'notebook_path')) } }
    case 'Bash':
    case 'PowerShell': {
      const command = oneLine(textIn(input, 'command'), NAME_CHARS)
      const about = oneLine(textIn(input, 'description'), 100)

      return about !== ''
        ? { say: 'BashLabel', args: {}, about }
        : input.run_in_background === true
          ? { say: 'BashBackground', args: { command } }
          : inPlainWords(textIn(input, 'command'), command)
    }
    case 'Grep': {
      const pattern = oneLine(textIn(input, 'pattern'), NAME_CHARS)
      const path = textIn(input, 'path')

      return path === ''
        ? { say: 'Grep', args: { pattern } }
        : { say: 'GrepIn', args: { pattern, path: fileName(path) } }
    }
    case 'Glob':
      return { say: 'Glob', args: { pattern: oneLine(textIn(input, 'pattern'), NAME_CHARS) } }
    case 'WebFetch':
      return { say: 'WebFetch', args: { host: hostName(textIn(input, 'url')) } }
    case 'WebSearch':
      return { say: 'WebSearch', args: { query: oneLine(textIn(input, 'query'), NAME_CHARS) } }
    case 'Agent':
    case 'Task':
      return {
        say: 'Agent',
        args: { name: oneLine(textIn(input, 'description', 'subagent_type'), NAME_CHARS) },
      }
    case 'Workflow': {
      const name =
        textIn(input, 'name') || fileName(textIn(input, 'scriptPath')).replace(/\.m?js$/, '')

      return name === ''
        ? { say: 'WorkflowPlain', args: {} }
        : { say: 'Workflow', args: { name: spaced(name) } }
    }
    case 'Skill':
      return { say: 'Skill', args: { name: oneLine(textIn(input, 'skill'), NAME_CHARS) } }
    case 'ToolSearch':
      return { say: 'ToolSearch', args: {} }
    case 'SearchSkills':
      return {
        say: 'SearchSkills',
        args: { query: oneLine(textIn(input, 'query', 'keywords'), NAME_CHARS) },
      }
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
    case 'TaskList':
    case 'TaskGet':
      return { say: 'TodoWrite', args: {} }
    case 'BashOutput':
    case 'TaskOutput':
    case 'Monitor':
      return { say: 'TaskOutput', args: {} }
    case 'KillShell':
    case 'TaskStop':
      return { say: 'TaskStop', args: {} }
    case 'AskUserQuestion':
    case 'ExitPlanMode':
      return { say: tool, args: {} }
    case 'SendMessage':
      return { say: 'SendMessage', args: { name: oneLine(textIn(input, 'to'), NAME_CHARS) } }
    case 'SubagentHandback':
    case 'StructuredOutput':
      return { say: 'SubagentHandback', args: {} }
    default:
      return { say: 'other', args: { name: spaced(tool) } }
  }
}

/** A shell command as a person would put it: "Ran the tests", as on the web page. */
const inPlainWords = (whole: string, short: string): Pick<ConsoleCall, 'say' | 'args' | 'about'> => {
  if (isShort(whole)) {
    return { say: 'Bash', args: { command: short } }
  }
  const did = readCommand(head(whole, 4000))

  if (did === null) {
    return { say: 'BashLabel', args: {}, about: oneLine(whole, 60) }
  }
  const { kind, files = [], file, host } = did
  const [first = '', second = ''] = files

  if (kind === 'read' && files.length > 0) {
    return files.length === 1
      ? { say: 'cmd.read', args: { file: first } }
      : files.length === 2
        ? { say: 'cmd.read2', args: { file: first, file2: second } }
        : {
            say: files.length === 3 ? 'cmd.readMore_one' : 'cmd.readMore_other',
            args: { file: first, file2: second, n: String(files.length - 2) },
          }
  }
  if (file !== undefined && file !== '') {
    return { say: `cmd.${kind}`, args: { file } }
  }
  if (host !== undefined && host !== '') {
    return { say: `cmd.${kind}`, args: { host } }
  }

  // Nothing to name: a few words of the command itself tell one step from the next.
  return {
    say: `cmd.${kind}Plain` in PLAIN ? `cmd.${kind}Plain` : `cmd.${kind}`,
    args: {},
    about: oneLine(did.text, 60),
  }
}

const PLAIN: Record<string, true> = Object.fromEntries(
  Object.keys(words.cmd)
    .filter(key => key.endsWith('Plain'))
    .map(key => [`cmd.${key}`, true as const]),
)

/** The step as a sentence: "Read SPEC.md", or "Reading SPEC.md…" while it runs. */
export const sentence = (call: ConsoleCall, isRunning: boolean): string => {
  if (call.say.startsWith('cmd.')) {
    const table: Record<string, string | undefined> = isRunning ? words.cmdNow : words.cmd
    const did = fill(table[call.say.slice(4)] ?? words.tool.BashLabel, call.args)
    const which = call.about ?? ''

    return which === '' ? did : `${did.replace(/…$/, '')}: ${which}${isRunning ? '…' : ''}`
  }
  const past: Record<string, string | undefined> = words.tool
  const now: Record<string, string | undefined> = words.toolNow
  // Some calls have one wording while they run: a range of a file is "Reading".
  const running = now[call.say] ?? now[RUNNING_AS[call.say] ?? '']
  const text = (isRunning ? running : undefined) ?? past[call.say] ?? words.tool.other
  const said = fill(text, call.args)
  const about = call.about ?? ''

  return about === '' ? said : `${said.replace(/…$/, '')}: ${about}${isRunning ? '…' : ''}`
}

const RUNNING_AS: Record<string, string | undefined> = {
  ReadRange: 'Read',
  ReadImage: 'Read',
  WorkflowPlain: 'Workflow',
  SearchSkills: 'ToolSearch',
  NotebookEdit: 'Edit',
  BashBackground: 'Bash',
  GrepIn: 'Grep',
}

// ---------------------------------------------------------------------------
// What was sent to a tool.
// ---------------------------------------------------------------------------

/** Cuts first, then cleans: a text may be a whole file. */
const kept = (text: string | undefined, max = TEXT_CHARS): Kept => ({
  text: clean(head(text ?? '', max)).trim(),
  cut: Math.max(0, (text ?? '').length - max),
})

const prefixed = (mark: string, text: string): string[] =>
  text === '' ? [] : text.split('\n').map(line => `${mark}${line}`)

/** An Edit as the diff it makes: what went away, what came instead. */
const editDiff = (input: Record<string, unknown>, path: string): ConsoleSent => {
  const before = kept(textIn(input, 'old_string'), TOOL_CHARS / 2)
  const after = kept(textIn(input, 'new_string'), TOOL_CHARS / 2)
  const gone = prefixed('-', before.text)
  const come = prefixed('+', after.text)

  return {
    text: [`@@ -1,${gone.length} +1,${come.length} @@`, ...gone, ...come, ''].join('\n'),
    path,
    isDiff: true,
    cut: before.cut + after.cut,
  }
}

const plain = (value: unknown): string =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? '')

const sentOf = (tool: string, input: Record<string, unknown>): ConsoleSent => {
  const path = oneLine(textIn(input, 'file_path'), 1000)

  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return {
        ...kept(textIn(input, 'command'), TOOL_CHARS),
        language: tool === 'Bash' ? 'bash' : 'powershell',
      }
    case 'Edit':
      return editDiff(input, path)
    case 'Write':
      return { ...kept(textIn(input, 'content'), TOOL_CHARS), path }
    default:
      // One `name: value` line each: easier to read than JSON.
      return kept(
        Object.entries(input)
          .map(([name, value]) => `${name}: ${plain(value)}`)
          .join('\n'),
        TOOL_CHARS,
      )
  }
}

// ---------------------------------------------------------------------------
// A report that is an object.
// ---------------------------------------------------------------------------

const listItem = (value: unknown): string => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return plain(value).replace(/\n/g, '\n  ')
  }

  return Object.entries(value)
    .filter(([, one]) => one !== null && one !== '')
    .map(([name, one]) => `${name}: ${plain(one).replace(/\n/g, '\n  ')}`)
    .join(' · ')
}

/** `keyFacts` and `open_questions` as a heading: "Key facts", "Open questions". */
const heading = (name: string): string => {
  const title = clean(name)
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()

  return `**${title.charAt(0).toUpperCase()}${title.slice(1)}**`
}

/** A workflow agent hands back an object: its fields as headings and lists. */
const structuredText = (value: unknown): string => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return plain(value)
  }

  return Object.entries(value)
    .map(([name, one]) =>
      Array.isArray(one)
        ? `${heading(name)}\n\n${one.length === 0 ? '–' : one.map(item => `- ${listItem(item)}`).join('\n')}`
        : `${heading(name)}\n\n${typeof one === 'object' ? listItem(one) : plain(one)}`,
    )
    .join('\n\n')
}

// ---------------------------------------------------------------------------
// Events to steps.
// ---------------------------------------------------------------------------

/**
 * A step's own id, by its place: steps are only ever added. Not the log's
 * `uuid`, which a copied or hand-made log may repeat or leave out, and two
 * Buttons of one `key` are one Button.
 */
const nextId = ({ steps }: Story): string => `s${steps.length}`

const addAnswer = (story: Story, event: ToolResultEvent): void => {
  const text = clean(head(event.text, TOOL_CHARS))
  const reportAt = story.reports.get(event.callId)

  if (reportAt !== undefined) {
    const report = story.steps[reportAt]

    // Refused (its fields did not fit): the agent hands in another one.
    if (!event.ok && report !== undefined) {
      story.steps[reportAt] = {
        kind: 'tool',
        id: report.id,
        callId: event.callId,
        call: callOf('SubagentHandback', {}),
        sent: { text: '', cut: 0 },
        got: text,
        gotCut: 0,
        isError: true,
        isSpilled: false,
        images: 0,
      }
    }

    return
  }
  const at = story.waiting.get(event.callId)
  const step = at === undefined ? undefined : story.steps[at]

  if (step?.kind !== 'tool') {
    // The call stands in the part of a very large log that was left out.
    return
  }
  story.waiting.delete(event.callId)
  step.got = text
  step.gotCut = Math.max(0, event.text.length - TOOL_CHARS)
  step.isError = !event.ok
  step.isSpilled = event.spill !== undefined
  step.images = event.images?.length ?? 0
  if (event.agent?.agentId !== undefined) {
    step.childId = event.agent.agentId
  }
  if (event.durationMs !== undefined) {
    step.durationMs = event.durationMs
  }
}

const addThought = (story: Story, event: ThinkingEvent): void => {
  const { steps } = story
  const said = kept(event.text)
  const last = steps[steps.length - 1]
  const durationMs = event.durationMs ?? 0

  if (event.state === 'update') {
    // A short word to the person on how it goes: said, not thought.
    steps.push({ kind: 'text', id: nextId(story), ...said })

    return
  }
  if (said.text === '') {
    story.thoughtsWithout += 1
  } else {
    story.thoughtsWithText += 1
  }
  // Thoughts in a row with no words to show are one row.
  if (said.text === '' && last?.kind === 'thinking' && last.text === '') {
    last.durationMs += durationMs
  } else {
    steps.push({ kind: 'thinking', id: nextId(story), ...said, durationMs })
  }
}

const addText = (story: Story, event: TextEvent): void => {
  const said = kept(event.text)

  if (said.text !== '') {
    story.steps.push({ kind: 'text', id: nextId(story), ...said })
  }
}

const addNews = (story: Story, event: SystemEvent): void => {
  const sort = NOTES[event.subtype]
  const own = { id: nextId(story), ...kept(event.text) }

  if (isNews(event)) {
    story.steps.push(
      sort === undefined
        ? { kind: 'prompt', ...own, role: 'user' }
        : { kind: 'note', ...own, sort, name: oneLine(event.name ?? '', 80) },
    )
  }
}

const addEvent = (story: Story, event: AgentEvent): void => {
  const { steps } = story
  const id = nextId(story)

  switch (event.kind) {
    case 'prompt': {
      // What comes after the agent has begun is said to it on the way.
      const isLater =
        event.followUp === true ||
        steps.some(step => step.kind !== 'prompt' && step.kind !== 'note')

      steps.push({ kind: 'prompt', id, ...kept(event.text), role: isLater ? 'later' : 'task' })
      break
    }
    case 'system':
      addNews(story, event)
      break
    case 'thinking':
      addThought(story, event)
      break
    case 'text':
      addText(story, event)
      break
    case 'tool_call':
      story.waiting.set(event.callId, steps.length)
      steps.push({
        kind: 'tool',
        id,
        callId: event.callId,
        call: callOf(event.tool, event.input),
        sent: sentOf(event.tool, event.input),
        gotCut: 0,
        isError: false,
        isSpilled: false,
        images: 0,
      })
      break
    case 'tool_result':
      addAnswer(story, event)
      break
    case 'report':
      if (event.callId !== undefined) {
        story.reports.set(event.callId, steps.length)
      }
      steps.push({
        kind: 'report',
        id,
        ...kept(event.structured === undefined ? event.text : structuredText(event.structured)),
      })
      break
    case 'error':
      steps.push({
        kind: 'error',
        id,
        text: kept(event.text).text,
        isStop: event.source === 'interrupt',
      })
      break
    case 'meta':
      break
  }
}

export const addLines = (story: Story, lines: readonly string[]): void => {
  for (const line of lines) {
    const { events, hidden } = eventsOf(line, story.calls)

    story.hidden += hidden
    for (const event of events) {
      const place = story.steps.length

      addEvent(story, event)
      const added = story.steps[place]

      if (added !== undefined && event.ts !== null) {
        added.at = event.ts
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Steps to the rows of one page.
// ---------------------------------------------------------------------------

/** The agent a call started, when it is in the list: by its id, or by the call's. */
export type ChildOf = (callId: string, agentId: string | undefined) => string | undefined

const partsOf = (
  kind: 'prompt' | 'text' | 'report' | 'thinking',
  id: string,
  { text, cut }: Kept,
  more: { durationMs?: number; role?: ConsoleRole; isOpen?: boolean },
): ConsoleRow[] =>
  splitText(text, PART_CHARS).map((part, index, parts): ConsoleRow => {
    const own = {
      id: index === 0 ? id : `${id}/${index}`,
      text: part,
      ...(index === 0 ? {} : { isPart: true as const }),
      ...(cut > 0 && index === parts.length - 1 ? { cut } : {}),
    }

    return kind === 'thinking'
      ? { kind, ...own, durationMs: more.durationMs ?? 0 }
      : kind === 'prompt'
        ? { kind, ...own, role: more.role ?? 'task', isOpen: more.isOpen === true, isFolded: false }
        : { kind, ...own }
  })

const rowsOfStep = (
  step: Step,
  isOpen: boolean,
  isOver: boolean,
  childOf: ChildOf,
): ConsoleRow[] => {
  switch (step.kind) {
    case 'prompt': {
      const preview = firstLines(step.text, PROMPT_PREVIEW.lines, PROMPT_PREVIEW.chars)
      const isLong = preview.text !== step.text

      return isLong && !isOpen
        ? [
            {
              kind: 'prompt',
              id: step.id,
              text: preview.text,
              role: step.role,
              isOpen: false,
              isFolded: true,
            },
          ]
        : partsOf('prompt', step.id, step, { role: step.role, isOpen: isLong })
    }
    case 'thinking':
      return partsOf('thinking', step.id, step, { durationMs: step.durationMs })
    case 'text':
    case 'report':
      return partsOf(step.kind, step.id, step, {})
    case 'note':
      return [
        {
          kind: 'note',
          id: step.id,
          text: head(step.text, PART_CHARS),
          sort: step.sort,
          name: step.name,
        },
      ]
    case 'error':
      return [{ kind: 'error', id: step.id, text: head(step.text, PART_CHARS), isStop: step.isStop }]
    case 'tool': {
      const limits = step.isError ? ERROR_PREVIEW : RESULT_PREVIEW
      const preview = firstLines(step.got ?? '', limits.lines, limits.chars)
      const child = childOf(step.callId, step.childId)

      return [
        {
          kind: 'tool',
          id: step.id,
          call: step.call,
          isOpen,
          isError: step.isError,
          // A call with no answer in a log that has ended is not running.
          isRunning: step.got === undefined && !isOver,
          ...(step.durationMs === undefined ? {} : { durationMs: step.durationMs }),
          ...(isOpen ? { sent: step.sent } : {}),
          ...(step.got === undefined ? {} : { got: isOpen ? step.got : preview.text }),
          moreLines: isOpen ? 0 : preview.more,
          moreChars: isOpen ? step.gotCut : 0,
          isSpilled: step.isSpilled,
          images: step.images,
          ...(child === undefined ? {} : { childId: child }),
        },
      ]
    }
  }
}

const cost = (row: ConsoleRow): number =>
  80 +
  (row.kind === 'tool'
    ? (row.sent?.text.length ?? 0) + (row.got?.length ?? 0) + (row.call.about?.length ?? 0)
    : row.text.length)

export type Pages = {
  pages: ConsoleRow[][]
  /** The page the final report starts on; absent while there is none. */
  reportPage?: number
  /** Steps as the person counts them: thoughts are not steps. */
  steps: number
}

/**
 * The whole workflow as pages of rows. `opened` names the steps the person has
 * unfolded; `isOver` that the agent has ended, `isDone` that it ended well.
 */
export const pagesOf = (
  story: Story,
  opened: ReadonlySet<string>,
  state: { isOver: boolean; isDone: boolean },
  childOf: ChildOf,
): Pages => {
  const hasReport = story.steps.some(step => step.kind === 'report')
  const last = story.steps[story.steps.length - 1]
  const pages: ConsoleRow[][] = [[]]
  let used = 0
  let reportPage: number | undefined
  let steps = 0

  for (const step of story.steps) {
    // Before the report tool, an agent's last text was its report.
    const isLastWord = state.isDone && !hasReport && step === last && step.kind === 'text'
    const shown: Step = isLastWord ? { ...step, kind: 'report' } : step

    steps += shown.kind === 'thinking' || shown.kind === 'prompt' || shown.kind === 'note' ? 0 : 1
    for (const row of rowsOfStep(shown, opened.has(shown.id), state.isOver, childOf)) {
      const size = cost(row)
      let page = pages[pages.length - 1] as ConsoleRow[]

      if (page.length > 0 && (used + size > PAGE_CHARS || page.length >= PAGE_ROWS)) {
        page = []
        pages.push(page)
        used = 0
      }
      if (row.kind === 'report' && row.isPart === undefined) {
        reportPage = pages.length - 1
      }
      page.push(step.at === undefined ? row : { ...row, at: step.at })
      used += size
    }
  }

  return { pages, steps, ...(reportPage === undefined ? {} : { reportPage }) }
}
