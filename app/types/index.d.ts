// The state contract of the console-pane mod: every value it keeps in
// `$.state`, declared under the mod's own name. `claude plugin validate`
// holds each `$.state` key the hooks module names to this file.
//
// A contract exports types and nothing else (no `export {}`, no values).

/** How far an agent's run has come: the words `$.agent.list()` uses. */
export type ConsoleStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'idle'
  | 'completed'
  | 'failed'
  | 'killed'

/** One subagent as the list screen shows it. */
export type ConsoleAgent = {
  id: string
  description: string
  type: string
  status: ConsoleStatus
  model?: string
  /** Milliseconds since the epoch. */
  startTime: number
  tokenCount: number
  toolUseCount: number
}

/** One step of an agent's workflow, as the detail screen shows it. */
export type ConsoleRow =
  | { kind: 'prompt'; text: string }
  | { kind: 'thinking'; text: string; durationMs?: number; tokens?: number }
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      id: string
      name: string
      input: string
      result?: string
      isError?: boolean
    }
  | { kind: 'report'; text: string }

/** Which screen a surface shows: the list, or one agent's workflow. */
export type ConsoleView =
  | { screen: 'list' }
  | { screen: 'detail'; agentId: string; page: number }

/** The languages the pane speaks. */
export type ConsoleLanguage = 'sv' | 'en'

declare module 'claude-code' {
  interface PluginState {
    'console-pane': {
      /** Every agent of the session, newest last. */
      agents: Shaped<ConsoleAgent[]>
      /** One value per agent (`id` = the agent's id): its workflow's rows. */
      rows: StateFamily<Shaped<ConsoleRow[]>>
      /** One value per surface (`id` = `e.surface`): where that surface is. */
      view: StateFamily<Shaped<ConsoleView>>
      /** The language of the pane's own words. */
      language: ConsoleLanguage
    }
  }
}
