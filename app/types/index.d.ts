// The state contract of Subagent Console: every value its pane keeps in
// `$.state`, declared under the plugin's own name. `claude plugin validate`
// holds each `$.state` key the hooks module names to this file.
//
// A contract exports types and nothing else (no `export {}`, no values).

/**
 * Where an agent stands. `stalled`: nothing written for longer than any step
 * takes and no sign of an end, which is not the same as done.
 */
export type ConsoleStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'idle'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'stalled'

/** A tool call as its sentence needs it: which wording, and what fills it. */
export type ConsoleCall = {
  say: string
  args: Record<string, string>
  /** The agent's own words for what the command is for. */
  about?: string
}

/** One subagent as the list shows it. */
export type ConsoleAgent = {
  id: string
  name: string
  type: string
  status: ConsoleStatus
  model?: string
  /** Milliseconds since the epoch; absent where the log does not say. */
  startedAt?: number
  endedAt?: number
  /** When its log last grew. */
  lastAt: number
  /** The size of its newest request, as Claude Code counts `totalTokens`. */
  tokens: number
  /** The step it is on; absent once it has ended, or when it thinks. */
  doing?: ConsoleCall
  /** Claude Code's own progress line, while it keeps one for the agent. */
  label?: string
  /** Why it failed, where the log says. */
  error?: string
  /** The agent that started this one; absent for the main conversation. */
  parentId?: string
  /** The tool call that started it: how the parent's step finds it. */
  toolUseId?: string
  /** The workflow run it belongs to, and the run's name. */
  runId?: string
  flow?: string
  phase?: string
  /** Claude Code still holds it, so the main view can show it. */
  isListed: boolean
  hasLog: boolean
}

/** What was sent to a tool, as an unfolded step shows it. */
export type ConsoleSent = {
  text: string
  language?: string
  path?: string
  isDiff?: boolean
  /** Characters left out. */
  cut: number
}

/**
 * Whose words a prompt is: the agent's task, something said to it later, or the
 * person's own request, relayed to a workflow's agent.
 */
export type ConsoleRole = 'task' | 'later' | 'user'

/** News that reached the agent: another agent's report or word, or a notice. */
export type ConsoleNote = 'report' | 'message' | 'notice'

/**
 * One row of an agent's workflow, as a page draws it. A long text is several
 * rows (`isPart`: not the first); `cut` counts the characters left out.
 */
export type ConsoleRow = {
  /** When it was written, where the log says. */
  at?: number
} & (
  | {
      kind: 'prompt'
      id: string
      text: string
      role: ConsoleRole
      isOpen: boolean
      isFolded: boolean
      isPart?: true
      cut?: number
    }
  | { kind: 'note'; id: string; text: string; sort: ConsoleNote; name: string }
  | { kind: 'thinking'; id: string; text: string; durationMs: number; isPart?: true; cut?: number }
  | { kind: 'text'; id: string; text: string; isPart?: true; cut?: number }
  | { kind: 'report'; id: string; text: string; isPart?: true; cut?: number }
  | { kind: 'error'; id: string; text: string; isStop: boolean }
  | {
      kind: 'tool'
      id: string
      call: ConsoleCall
      isOpen: boolean
      isError: boolean
      isRunning: boolean
      durationMs?: number
      sent?: ConsoleSent
      got?: string
      moreLines: number
      moreChars: number
      isSpilled: boolean
      images: number
      /** The subagent this step started, when its log is here. */
      childId?: string
    }
)

/** Whether the log holds the words of the agent's thinking. */
export type ConsoleThinking = 'all' | 'some' | 'none' | 'untold'

/** The page one surface shows of one agent: all the detail screen draws. */
export type ConsolePage =
  | { state: 'empty' }
  /** The card under the pods: the task, and the last steps, newest first. */
  | { state: 'card'; agentId: string; task: string; rows: ConsoleRow[]; tools: number }
  | { state: 'unreadable'; agentId: string }
  | {
      state: 'ready'
      agentId: string
      page: number
      pages: number
      rows: ConsoleRow[]
      steps: number
      /** Rows the system added, which the pane leaves out. */
      hidden: number
      thinking: ConsoleThinking
      reportPage?: number
      /** The log is so large that its oldest part is left out. */
      isCut: boolean
    }

/** Which screen a surface shows: the list, or one agent's workflow. */
export type ConsoleView =
  | {
      screen: 'list'
      isWhole: boolean
      isPods: boolean
      /** Whose work is written out under the pods; absent, the first one's. */
      pickedId?: string
    }
  | {
      screen: 'detail'
      agentId: string
      /** `last` follows an agent that is still working. */
      page: number | 'last'
      /** The ids of the steps the person has unfolded. */
      opened: string[]
      /** How to get the thinking saved is written out. */
      isExplained: boolean
      /** The list it was opened from showed every subagent: Back returns there. */
      isWhole: boolean
      /** The list showed pods. */
      isPods: boolean
    }

declare module 'claude-code' {
  interface PluginState {
    'subagent-console': {
      /** Every subagent of the session, in the order the list shows them. */
      agents: Shaped<ConsoleAgent[]>
      /** One value per surface (`id` = `e.surface`): the page it shows. */
      page: StateFamily<Shaped<ConsolePage>>
      /** One value per surface: where that surface is. */
      view: StateFamily<Shaped<ConsoleView>>
    }
  }
}
