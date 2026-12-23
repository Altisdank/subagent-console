// Types of normalize.mjs, for the mod and for editors. Kept by hand; test/legacy.test.mjs checks that
// every export is named here.

export declare const CORE_VERSION: number
export declare const LIMITS: Readonly<{
  text: number
  result: number
  input: number
  systemPreview: number
  headWindow: number
  tailWindow: number
  bigLine: number
}>
export declare const STATE_TUNING: { modelIdleMs: number; toolIdleMs: number; aliveIdleMs: number; deadMs: number }

/* ---------------------------------------------------------------- events */

export type EventKind = 'prompt' | 'thinking' | 'text' | 'tool_call' | 'tool_result' | 'report' | 'system' | 'error' | 'meta'
export declare const KINDS: EventKind[]

export type Usage = { in: number; out: number; cacheRead: number; cacheWrite: number; thinking: number; total: number }

/** `src` (a data: address) is only there in an unclipped row, and only for png, jpeg, gif and webp. */
export type ImageInfo = { type: string | null; bytes: number; ok: boolean; src?: string }

type Base = {
  /** The row's uuid; "#1", "#2" for later blocks of the same row; "L<offset>" for rows without one. */
  id: string
  /** Epoch ms. */
  ts: number | null
  /** Where the row starts: the cursor for "one row, unclipped". */
  at?: number
  /** Carried by a queued_command attachment: said while the agent worked, `ts` is when it was typed. */
  queued?: boolean
  images?: ImageInfo[]
}
/** On everything the model wrote. `usage` repeats on every row of one API message: count it once per msgId. */
type FromModel = { msgId?: string | null; model?: string; usage?: Usage; stop?: string }
/** `chars` = whole length and `truncated` when the text was cut to LIMITS. */
type Text = { text: string; chars?: number; truncated?: boolean }

export type PromptEvent = Base & Text & {
  kind: 'prompt'
  from: 'parent' | 'user'
  /** The parent gave a running or finished agent more to do. */
  followUp?: boolean
  /** Workflow agents: the harness's own words in front of the task (taken out of `text`). */
  intro?: string
}
/** summary, highlights, text: the words are in `text`. update: a progress note, not a thought. hidden, redacted: no words. */
export type ThinkingState = 'summary' | 'highlights' | 'text' | 'update' | 'hidden' | 'redacted'
export type ThinkingEvent = Base & Text & FromModel & {
  kind: 'thinking'
  state: ThinkingState
  /** true for `hidden` and `redacted`. */
  hidden: boolean
  durationMs?: number
  display?: string
  /** Of the whole API message (same msgId = same number). */
  tokens?: number
  tokensEstimated?: boolean
}
export type TextEvent = Base & Text & FromModel & { kind: 'text' }
export type ToolCallEvent = Base & FromModel & {
  kind: 'tool_call'
  callId: string
  tool: string
  /** One line for people. */
  summary: string
  input: Record<string, unknown>
  spawns?: 'agent' | 'workflow'
}
export type ToolResultEvent = Base & Text & {
  kind: 'tool_result'
  callId: string
  ok: boolean
  tool?: string
  durationMs?: number
  /** The whole output is in <session>/tool-results/<name>. */
  spill?: { size: string; name: string }
  agent?: { agentId?: string; status?: string | null; durationMs?: number; tokens?: number; toolCalls?: number }
  workflow?: { runId: string; name: string | null; status: string | null }
  /** The agent is finished with this row. */
  endsTurn?: boolean
  /** Claude Code shut down while the tool ran. */
  cut?: boolean
  /** The call was refused, e.g. "user-rejected". */
  denied?: string
}
export type ReportEvent = Base & Text & FromModel & {
  kind: 'report'
  via: 'SubagentHandback' | 'StructuredOutput' | 'journal'
  callId?: string
  agentId?: string | null
  structured?: unknown
}
/**
 * subtype: 'attachment' (injected context: name + size, `lazy` = body not read, `sensitive` = never shown),
 * 'reminder', 'forwarded', 'relayed_request', 'compact_summary', 'compact_boundary', 'skill', 'command',
 * 'command_output', 'synthetic', 'task_notification', 'agent_report', 'agent_message', or Claude Code's own.
 */
export type SystemEvent = Base & Partial<Text> & FromModel & {
  kind: 'system'
  subtype: string
  name?: string
  bytes?: number
  lazy?: boolean
  sensitive?: boolean
  callId?: string
  /** agent_report, agent_message: who sent it. */
  agentId?: string | null
  notification?: { taskId: string | null; toolUseId: string | null; status: string | null }
}
export type ErrorEvent = Base & Text & FromModel & {
  kind: 'error'
  source: 'api' | 'interrupt' | 'harness' | 'parse'
  subtype?: string | null
  code?: string
  status?: number
}
export type MetaEvent = Base & FromModel & {
  kind: 'meta'
  subtype: string
  blockType?: string
  agentId?: string | null
  label?: string | null
  phase?: string | null
}
export type AgentEvent =
  | PromptEvent | ThinkingEvent | TextEvent | ToolCallEvent | ToolResultEvent | ReportEvent | SystemEvent | ErrorEvent | MetaEvent

export type Calls = Map<string, { tool: string; ts: number | null }>
export type LineContext = {
  /** Offset of the line; becomes `at`. */
  at?: number
  len?: number
  /** No clipping, pictures included. */
  full?: boolean
  redact?: ((text: string) => string) | null
  /** The row was found inside another transcript and belongs to a subagent. */
  inline?: boolean
  /** Remembers tool calls so that results know their tool and duration. Pass the same Map for one agent. */
  calls?: Calls
}
export declare function normalizeLine(row: unknown, ctx?: LineContext): AgentEvent[]
export declare function normalizeJsonl(
  text: string,
  opts?: { skipAttachments?: boolean; redact?: boolean; full?: boolean },
): { events: AgentEvent[]; stats: Stats; bad: number }
export declare function finalReport(events: AgentEvent[], opts?: { completed?: boolean }): ReportEvent | TextEvent | null
export declare function summarizeCall(tool: string, input: unknown): string
export declare function thinkingState(block: { type: string; thinking?: unknown }, display?: string | null): ThinkingState
export declare function flattenContent(content: unknown, full?: boolean): { text: string; images: ImageInfo[]; other: number }
export declare function parseNotification(text: string): {
  taskId: string | null
  toolUseId: string | null
  status: string | null
  summary: string | null
  result: string | null
}
export declare const REPORT_TOOLS: Record<string, string | null>
export declare const SPAWN_TOOLS: Record<string, 'agent' | 'workflow'>
export declare const SENSITIVE_ATTACHMENTS: Record<string, 1>
export declare const IMAGE_TYPES: Record<string, 1>

/* ------------------------------------------------------------- raw lines */

export declare const LK: Readonly<{ OTHER: 0; ASSISTANT: 1; USER: 2; ATTACHMENT: 3; SYSTEM: 4; BOOKKEEPING: 5 }>
export type LineClass = {
  lk: number
  /** false: could not tell from the first bytes, parse the line. */
  sure: boolean
  type: string | null
  block: string | null
  tool: string | null
  callId: string | null
  msgId: string | null
  attType: string | null
  content: 'string' | 'blocks' | null
}
/** `head` = the first LIMITS.headWindow characters of a line. */
export declare function classifyHead(head: string): LineClass
/** JSON.parse that answers null for damaged lines and for anything that is not an object. */
export declare function parseLine(line: string): Record<string, unknown> | null
export declare function tsFromWindow(window: string): number | null
export declare function usageFromWindow(window: string): (Omit<Usage, 'total'> & { stop: string | null }) | null
export declare function lazyAttachment(k: LineClass, at: number, bytes: number): SystemEvent
export declare function isProgressRow(row: unknown): boolean
export declare function isTitleRow(k: LineClass): boolean
export type TitleInfo = { title: string; by: 'user' | 'ai' }
export declare function titleFromLine(row: unknown): TitleInfo | null

/* ----------------------------------------------------------------- stats */

export type Activity = { kind: string; tool?: string | null; summary?: string | null; ts: number | null }
export type SpawnCall = { id: string; tool: string; description: string | null; type: string | null; prompt: string | null }
export type SpawnResult = { id: string; agentId: string | null; runId: string | null; status: string | null; ok: boolean; denied: boolean; ts: number | null }
export type Stats = {
  lines: number
  bytes: number
  skippedBytes: number
  bad?: number
  prompts: number
  thinking: number
  /** Thinking blocks whose words are stored. */
  thinkingWords: number
  thinkingMs: number
  texts: number
  toolCalls: number
  toolResults: number
  toolErrors: number
  reports: number
  errors: number
  attachments: number
  startTs: number | null
  firstTs: number | null
  lastTs: number | null
  sawAssistant: boolean
  outTokens: number
  thinkingTokens: number
  contextTokens: number
  msgIds: string[]
  msgOut: number[]
  msgThink: number[]
  model: string | null
  firstPrompt: string | null
  command: string | null
  userTitle: string | null
  aiTitle: string | null
  spawned: string[]
  spawnCalls: SpawnCall[]
  spawnResults: SpawnResult[]
  openCalls: { id: string; last: Activity }[]
  last: Activity | null
  done: boolean
  interrupted: boolean
  failed: boolean
  error: string | null
  reopened: boolean
  cut: boolean
  tools: Record<string, number>
}
export declare function createStats(): Stats
export declare function addEventsToStats(stats: Stats, events: AgentEvent[]): void
export declare function addTitleToStats(stats: Stats, title: TitleInfo | null): void
export declare function addWindowsToStats(
  stats: Stats,
  head: string,
  tail: string,
  len: number,
  line?: { has(pattern: string): boolean; lastWindow(pattern: string, size: number): string | null } | null,
): LineClass
export declare function promptKey(text: string): string

/* --------------------------------------------------------------- the tree */

export type AgentKind = 'main' | 'agent' | 'workflow-agent' | 'compaction' | 'legacy-flat' | 'legacy-inline'
export type AgentStatus = 'running' | 'completed' | 'stopped' | 'failed' | 'stalled' | 'idle'
export type AgentPhase = 'model' | 'tool' | 'children' | null
export type ThinkingText = 'all' | 'some' | 'none' | null

export type AgentSummary = {
  /** "<sessionId>.<agentId>"; the main conversation is "<sessionId>.main". */
  id: string
  sessionId: string
  agentId: string
  kind: AgentKind
  parentId: string | null
  /** Warm-up, compaction and side-question helpers: hidden unless asked for. */
  internal: boolean
  description: string
  type: string | null
  model: string | null
  status: AgentStatus
  phase: AgentPhase
  quietMs: number
  /** Why it failed, when the log says so. */
  error: string | null
  activity: { kind: string; tool: string | null; summary: string | null; since: number | null } | null
  startedAt: number | null
  endedAt: number | null
  lastActivityAt: number
  /** context = size of the newest request, the number Claude Code itself calls total tokens. */
  tokens: { context: number; output: number | null; thinking: number | null }
  /** null until the whole file has been read (`exact`). */
  toolCalls: number | null
  toolErrors: number | null
  thinkingBlocks: number | null
  thinkingMs: number | null
  thinkingText: ThinkingText
  bytes: number
  exact: boolean
  background: boolean
  depth: number
  toolUseId: string | null
  workflow: { runId: string; label: string | null; phase: string | null } | null
  rev: number
}

export type AgentMeta = Record<string, unknown> & {
  agentType?: string
  description?: string
  name?: string
  model?: string
  toolUseId?: string
  parentAgentId?: string
  spawnDepth?: number
  requestShape?: string
  finished?: boolean
  stoppedByUser?: boolean
  workflowPhase?: string
}
/** What a host keeps per agent. tier 0 = file facts, 1 = head + tail sample in `quick`, 2 = whole file in `stats`. */
export type AgentRecord = {
  key: string
  sessionId: string
  agentId: string
  kind: AgentKind
  tier: number
  stats: Stats
  quick?: Stats | null
  meta?: AgentMeta | null
  size: number
  mtimeMs: number
  birthtimeMs?: number
  cursor?: number
  /** File size when everything up to its end had been read. */
  seen?: number
  runId?: string | null
  changedRev?: number
}
export type RunDigest = {
  status: 'completed' | 'failed' | 'stopped' | 'ended'
  name: string | null
  summary: string | null
  phases: Phase[]
  startedAt: number | null
  endedAt: number | null
  durationMs: number | null
  agents: Record<string, { state: string | null; error: string | null; label: string | null; phase: string | null; startedAt: number | null }>
}
export type Phase = { title: string; detail: string | null }
export type WorkflowRecord = {
  runId: string
  name?: string | null
  labels: Map<string, { label: string | null; phase: string | null }>
  states: Map<string, 'started' | 'result' | 'failed' | 'superseded'>
  /** Journal key -> the newest agent started for it. */
  keys?: Map<string, string>
  run: RunDigest | null
  planned?: Phase[] | null
  toolUseId?: string | null
}
export type StateContext = {
  wf?: WorkflowRecord | null
  /** The result of the call that started the agent. */
  result?: SpawnResult
  /** Is the Claude Code process of this session running? null = unknown. */
  alive?: boolean | null
  tuning?: typeof STATE_TUNING
}
export type SummaryContext = StateContext & {
  parentId?: string | null
  depth?: number
  callId?: string | null
  spawn?: SpawnCall
  label?: { label: string | null; phase: string | null }
  redact?: boolean
}
export type WorkflowSummary = {
  runId: string
  name: string | null
  summary: string | null
  toolUseId: string | null
  /** 'unknown': no end was written and nothing has happened for a while. */
  status: 'running' | 'completed' | 'failed' | 'stopped' | 'ended' | 'unknown'
  phases: Phase[]
  startedAt: number | null
  endedAt: number | null
  agents: string[]
  finished: number
  failed: number
  running: number
}
export declare function agentState(a: AgentRecord, ctx: StateContext | null, now: number): { status: AgentStatus; phase: AgentPhase; quietMs: number }
export declare function agentSummary(a: AgentRecord, ctx: SummaryContext | null, now: number): AgentSummary
export declare function statsOf(a: AgentRecord): Stats
export declare function lastActivity(a: AgentRecord): number
export declare function isExact(a: AgentRecord): boolean
export declare function isInternalAgent(a: AgentRecord, callId?: string | null): boolean
export declare function digestRun(file: unknown): RunDigest | null
/** Notes a `started` row; returns the id of the earlier attempt it replaces, if any. */
export declare function journalStarted(wf: Pick<WorkflowRecord, 'labels' | 'states' | 'keys'>, agentId: string, row: unknown): string | null
export declare function phasesFromScript(source: string): Phase[]
export declare function workflowSummary(wf: WorkflowRecord, agents: AgentSummary[], opts: { redact?: boolean } | null, now: number): WorkflowSummary
/** The parent as the files name it, or null when that would make a loop. */
export declare function safeParent(key: string, parentOf: (key: string) => string | null): string | null

/* ------------------------------------------------------------- redaction */

export declare const REDACTIONS: [string, RegExp][]
export declare const KEY_PATTERNS: [RegExp, string][]
export declare function redactText(text: string): string
