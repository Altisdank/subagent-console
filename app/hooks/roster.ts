// Which subagents the session has and how each one stands. The log files say,
// by the rules in `core/normalize.mjs` that the web page follows too;
// `$.agent.list()` only adds the live word for the agents it still names (it
// never names a workflow's agents, and drops a finished one within seconds).
import type { AgentInfo, EngineInterface } from 'claude-code'

import {
  addEventsToStats,
  agentState,
  createStats,
  digestRun,
  journalStarted,
  isInternalAgent,
  parseLine,
} from '../core/normalize.mjs'
import type { AgentRecord, Stats, WorkflowRecord } from '../core/normalize.mjs'
import type { ConsoleAgent, ConsoleCall, ConsoleStatus } from '../types'
import { listSession, readJson, readNewLines, readRuns, readWindow, tailOf } from './files'
import type { AgentFile, RunFolder, Tail } from './files'
import { callOf, eventsOf } from './steps'
import { oneLine } from './text'

/** The first look at a long session opens many files: a few at a time. */
const LOOKS_AT_ONCE = 16

const TAIL_WINDOWS = [64 * 1024, 1024 * 1024, 4 * 1024 * 1024]
const HEAD_WINDOWS = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024]

type Stamp = { size: number; mtimeMs: number }

type Known = {
  file: AgentFile
  meta: Record<string, unknown>
  metaMtime: number
  /** The size and time `stats` was read at. */
  read?: Stamp
  /** What the end of the log says; the start time and first words are added. */
  stats: Stats
  /** The step it is on: a tool call with no answer yet. */
  call?: ConsoleCall
  startedAt: number | undefined
  firstPrompt?: string
  /** The start was read off the first answer, so it no longer moves. */
  isStartKnown: boolean
}

type Run = {
  tail: Tail
  read?: Stamp
  /** What the journal says, and `<runId>.json`, written when the run ends. */
  record: WorkflowRecord
  recordAt?: number
}

/** The module's memory of one session. */
export type Roster = {
  transcriptPath: string
  known: Map<string, Known>
  runs: Map<string, Run>
}

export const newRoster = (transcriptPath: string): Roster => ({
  transcriptPath,
  known: new Map(),
  runs: new Map(),
})

const isSame = (read: Stamp | undefined, file: Stamp): boolean =>
  read !== undefined && read.size === file.size && read.mtimeMs === file.mtimeMs

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

// ---------------------------------------------------------------------------
// Reading.
// ---------------------------------------------------------------------------

/** The end of the log: where it stands, its newest request, the step it is on. */
async function readEnd($: EngineInterface, known: Known): Promise<void> {
  const { file } = known

  // A step can be larger than the window (a long answer from a tool): look
  // further back until a step shows.
  for (const window of TAIL_WINDOWS) {
    const length = Math.min(window, file.size)
    const lines = await readWindow($, file, file.size - length, length)
    const events = lines.flatMap(line => eventsOf(line).events)
    const stats = createStats()

    addEventsToStats(stats, events)
    known.stats = stats
    delete known.call
    if (stats.last !== null || length === file.size) {
      const open = stats.last?.kind === 'tool_call' ? stats.openCalls.at(-1)?.id : undefined
      const call = events.findLast(event => event.kind === 'tool_call' && event.callId === open)

      if (call?.kind === 'tool_call') {
        known.call = callOf(call.tool, call.input)
      }

      return
    }
  }
}

/**
 * When it started: its first rows may carry older times (messages copied from
 * the conversation that started it), so the time that counts is the last
 * prompt's before the first answer.
 */
async function readStart($: EngineInterface, known: Known): Promise<void> {
  for (const window of HEAD_WINDOWS) {
    const length = Math.min(window, known.file.size)

    for (const line of await readWindow($, known.file, 0, length)) {
      for (const event of eventsOf(line).events) {
        const at = event.ts ?? undefined

        if (event.queued === true || event.kind === 'system' || event.kind === 'meta') {
          continue
        }
        if (event.kind === 'prompt') {
          known.firstPrompt ??= oneLine(event.text, 80)
          known.startedAt = at ?? known.startedAt
        } else {
          known.startedAt ??= at
          known.isStartKnown = true

          return
        }
      }
    }
    if (length === known.file.size) {
      return
    }
  }
}

/** Reads what changed of one agent's files: its meta, and its log's two ends. */
async function lookAt($: EngineInterface, roster: Roster, file: AgentFile): Promise<void> {
  let known = roster.known.get(file.id)

  if (known === undefined) {
    known = {
      file,
      meta: {},
      metaMtime: 0,
      stats: createStats(),
      startedAt: undefined,
      isStartKnown: false,
    }
    roster.known.set(file.id, known)
  }
  known.file = file
  if (file.meta !== undefined && file.meta.mtimeMs !== known.metaMtime) {
    const meta = await readJson($, file.meta.path)

    if (meta !== undefined) {
      known.meta = meta
      known.metaMtime = file.meta.mtimeMs
    }
  }
  if (!isSame(known.read, file)) {
    try {
      await readEnd($, known)
      if (!known.isStartKnown) {
        await readStart($, known)
      }
      known.stats.startTs = known.startedAt ?? null
      known.stats.firstPrompt = known.firstPrompt ?? null
      known.read = { size: file.size, mtimeMs: file.mtimeMs }
    } catch {
      // Gone or locked between the listing and the read: the next look.
    }
  }
}

/** A run's journal: which agents it started, under what label, and who is done. */
async function readJournal($: EngineInterface, run: Run): Promise<void> {
  const { lines, isNew } = await readNewLines($, run.tail)
  const { labels, states } = run.record

  if (isNew) {
    labels.clear()
    states.clear()
    run.record.keys?.clear()
  }
  for (const line of lines) {
    const row = parseLine(line) ?? {}
    const { type } = row
    const agentId = textOf(row.agentId)

    if (agentId !== undefined && (type === 'started' || type === 'result' || type === 'failed')) {
      if (type === 'started') {
        journalStarted(run.record, agentId, row)
      } else {
        states.set(agentId, type)
      }
    }
  }
}

async function lookAtRuns(
  $: EngineInterface,
  roster: Roster,
  folders: readonly RunFolder[],
): Promise<void> {
  if (folders.length === 0) {
    return
  }
  const { names, records } = await readRuns($, roster.transcriptPath)

  for (const { runId, journal } of folders) {
    const ended = records.get(runId)
    let run = roster.runs.get(runId)

    if (run === undefined) {
      run = {
        tail: tailOf(''),
        record: { runId, labels: new Map(), states: new Map(), run: null },
      }
      roster.runs.set(runId, run)
    }
    run.record.name = names.get(runId) ?? null
    if (journal !== undefined && !isSame(run.read, journal)) {
      run.tail.path = journal.path
      try {
        await readJournal($, run)
        run.read = { size: journal.size, mtimeMs: journal.mtimeMs }
      } catch {
        // The next look reads it.
      }
    }
    if (ended !== undefined && ended.mtimeMs !== run.recordAt) {
      const row = await readJson($, ended.path)

      if (row !== undefined) {
        run.record.run = digestRun(row)
        run.recordAt = ended.mtimeMs
      }
    }
  }
}

// ---------------------------------------------------------------------------
// What the list shows of an agent.
// ---------------------------------------------------------------------------

/** The shape the core's rules take an agent in. */
const recordOf = (known: Known): AgentRecord => ({
  key: known.file.id,
  sessionId: '',
  kind: known.file.runId === undefined ? 'agent' : 'workflow-agent',
  agentId: known.file.id,
  meta: known.meta,
  tier: 1,
  stats: known.stats,
  quick: known.stats,
  mtimeMs: known.file.mtimeMs,
  size: known.file.size,
})

const LISTED: Record<AgentInfo['status'], ConsoleStatus> = {
  pending: 'pending',
  running: 'running',
  waiting: 'waiting',
  idle: 'idle',
  completed: 'completed',
  failed: 'failed',
  killed: 'stopped',
}

type Seen = { listed: AgentInfo | undefined; isListRead: boolean; now: number }

const statusOf = (known: Known, run: Run | undefined, seen: Seen): ConsoleStatus => {
  if (seen.listed !== undefined) {
    return LISTED[seen.listed.status]
  }

  return agentState(
    recordOf(known),
    {
      wf: run?.record ?? null,
      // This is the process that would run it, and it does not name it: an
      // ordinary subagent with no end in its log is gone. Of a workflow's
      // agents the list says nothing.
      alive: seen.isListRead && known.file.runId === undefined ? false : null,
    },
    seen.now,
  ).status
}

export const isActive = (agent: ConsoleAgent): boolean =>
  agent.status === 'running' ||
  agent.status === 'pending' ||
  agent.status === 'waiting' ||
  agent.status === 'idle'

/** The list's order: who works now, who went quiet, what went wrong, the rest. */
const RANK: Record<ConsoleStatus, number> = {
  running: 0,
  pending: 0,
  waiting: 0,
  idle: 0,
  stalled: 1,
  failed: 2,
  stopped: 3,
  completed: 4,
}

const inOrder = (a: ConsoleAgent, b: ConsoleAgent): number =>
  RANK[a.status] - RANK[b.status] ||
  // Newest first; those at work keep their order while they work.
  (RANK[a.status] === 0
    ? (b.startedAt ?? b.lastAt) - (a.startedAt ?? a.lastAt)
    : b.lastAt - a.lastAt) ||
  a.id.localeCompare(b.id)

const agentOf = (known: Known, roster: Roster, seen: Seen): ConsoleAgent => {
  const { file, meta, stats, call } = known
  const { listed } = seen
  const run = file.runId === undefined ? undefined : roster.runs.get(file.runId)
  const journal = run?.record.labels.get(file.id)
  const status = statusOf(known, run, seen)
  const name =
    textOf(meta.description) ??
    journal?.label ??
    listed?.description ??
    textOf(meta.name) ??
    known.firstPrompt ??
    file.id
  const flow =
    file.runId === undefined
      ? undefined
      : (run?.record.run?.name ?? run?.record.name ?? file.runId)
  const phase = textOf(meta.workflowPhase) ?? journal?.phase ?? undefined
  const error = status === 'failed' ? stats.error : null
  const model = stats.model ?? listed?.model ?? textOf(meta.model)
  const startedAt = listed?.startTime ?? known.startedAt
  const parentId = textOf(meta.parentAgentId) ?? listed?.parentId
  const toolUseId = textOf(meta.toolUseId)
  const label =
    listed !== undefined && listed.label !== listed.description ? oneLine(listed.label, 160) : ''
  // The newest row's own time: a copied folder has new file times.
  const lastAt = Math.round(stats.lastTs ?? file.mtimeMs)
  const isOver = status === 'completed' || status === 'failed' || status === 'stopped'

  return {
    id: file.id,
    name: oneLine(name, 120),
    type: oneLine(textOf(meta.agentType) ?? listed?.type ?? '', 60),
    status,
    lastAt,
    tokens: stats.contextTokens > 0 ? stats.contextTokens : (listed?.tokenCount ?? 0),
    isListed: listed !== undefined,
    hasLog: true,
    ...(model === undefined ? {} : { model: oneLine(model, 60) }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(isOver ? { endedAt: lastAt } : {}),
    ...(!isOver && call !== undefined ? { doing: call } : {}),
    ...(label === '' ? {} : { label }),
    ...(error === null ? {} : { error: oneLine(error, 300) }),
    ...(parentId === undefined ? {} : { parentId }),
    ...(toolUseId === undefined ? {} : { toolUseId }),
    ...(file.runId === undefined ? {} : { runId: file.runId }),
    ...(flow === undefined ? {} : { flow: oneLine(flow, 80) }),
    ...(phase === undefined ? {} : { phase: oneLine(phase, 60) }),
  }
}

/** An agent the engine names whose log is not on this machine (or not yet). */
const listedOnly = (listed: AgentInfo): ConsoleAgent => ({
  id: listed.id,
  name: oneLine(listed.description, 120),
  type: oneLine(listed.type, 60),
  status: LISTED[listed.status],
  startedAt: listed.startTime,
  lastAt: listed.startTime,
  tokens: listed.tokenCount,
  isListed: true,
  hasLog: false,
  ...(listed.model === undefined ? {} : { model: oneLine(listed.model, 60) }),
  ...(listed.parentId === undefined ? {} : { parentId: listed.parentId }),
})

/**
 * Looks at the session again and answers its subagents in the list's order.
 * Only files that changed since the last look are opened, and of those only
 * the ends: a look costs the same for a small log and a large one.
 */
export async function lookAgain($: EngineInterface, roster: Roster): Promise<ConsoleAgent[]> {
  const files =
    roster.transcriptPath === ''
      ? { agents: [], runs: [] }
      : await listSession($, roster.transcriptPath)

  await lookAtRuns($, roster, files.runs)
  for (let at = 0; at < files.agents.length; at += LOOKS_AT_ONCE) {
    await Promise.all(
      files.agents.slice(at, at + LOOKS_AT_ONCE).map(file => lookAt($, roster, file)),
    )
  }
  const present = new Set(files.agents.map(file => file.id))

  for (const id of roster.known.keys()) {
    if (!present.has(id)) {
      roster.known.delete(id)
    }
  }
  let isListRead = true
  const listed = await $.agent.list().catch((): AgentInfo[] => {
    isListRead = false

    return []
  })
  const now = await $.clock.now()
  const byId = new Map(listed.map(one => [one.id, one]))
  const agents: ConsoleAgent[] = []

  for (const known of roster.known.values()) {
    // Claude Code's own helpers (warm-ups, compaction, side questions) are not
    // work the person asked for.
    if (!isInternalAgent(recordOf(known))) {
      agents.push(agentOf(known, roster, { listed: byId.get(known.file.id), isListRead, now }))
    }
  }
  for (const one of listed) {
    if (!roster.known.has(one.id)) {
      agents.push(listedOnly(one))
    }
  }

  return agents.sort(inOrder)
}

export const pathOf = (roster: Roster, agentId: string): string | undefined =>
  roster.known.get(agentId)?.file.path
