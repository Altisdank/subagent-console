// The engine beneath the pane, for its tests: a session folder in memory and an
// answer for each `$` call the pane makes. All content is invented.
import { mock } from 'claude-code/testing'
import type { AgentInfo, On, PaneOpenArgs, UiPane } from 'claude-code'

export const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
export const NOW = 1_800_000_000_000

const FOLDER = '/home/kim/.claude/projects/-home-kim-shop'
const SESSION = '11111111-2222-4333-8444-555555555555'

export const TRANSCRIPT = `${FOLDER}/${SESSION}.jsonl`
export const SUBAGENTS = `${FOLDER}/${SESSION}/subagents`

/** Done: a long workflow, handed in a report. */
export const DONE = 'a1f0c0ffee0000001'
/** At work: its newest step is a command with no answer yet. */
export const LIVE = 'a2f0c0ffee0000002'
/** Stopped by the person. */
export const STOPPED = 'a3f0c0ffee0000003'
/** A workflow's agent, started by a run and named by no list. */
export const FLOW = 'a4f0c0ffee0000004'
/** Claude Code's own warm-up: never shown. */
export const WARMUP = 'a5f0c0ffee0000005'

type Row = Record<string, unknown>

const stamp = (secondsAgo: number): string => new Date(NOW - secondsAgo * 1000).toISOString()
let serial = 0

const base = (secondsAgo: number): Row => {
  serial += 1

  return {
    parentUuid: null,
    isSidechain: true,
    uuid: `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`,
    timestamp: stamp(secondsAgo),
    sessionId: SESSION,
  }
}

export const prompt = (secondsAgo: number, text: string): Row => ({
  ...base(secondsAgo),
  type: 'user',
  message: { role: 'user', content: text },
})

const said = (secondsAgo: number, block: Row, stop: string, more: Row = {}): Row => ({
  ...base(secondsAgo),
  message: {
    model: 'claude-fable-5-2',
    id: `msg_${secondsAgo}`,
    type: 'message',
    role: 'assistant',
    content: [block],
    stop_reason: stop,
    usage: {
      input_tokens: 2,
      output_tokens: 300,
      cache_read_input_tokens: 12_000,
      cache_creation_input_tokens: 106,
    },
  },
  ...more,
  type: 'assistant',
})

export const thinking = (secondsAgo: number, ms: number, text = ''): Row =>
  said(secondsAgo, { type: 'thinking', thinking: text, signature: 'c2ln' }, 'tool_use', {
    thinkingDurationMs: ms,
    thinkingDisplay: text === '' ? 'omitted' : 'summarized',
  })

export const text = (secondsAgo: number, words: string, stop = 'tool_use'): Row =>
  said(secondsAgo, { type: 'text', text: words }, stop)

export const call = (secondsAgo: number, id: string, name: string, input: Row): Row =>
  said(secondsAgo, { type: 'tool_use', id, name, input }, 'tool_use')

export const answer = (secondsAgo: number, id: string, content: unknown, isError = false): Row => ({
  ...base(secondsAgo),
  type: 'user',
  message: {
    role: 'user',
    content: [{ tool_use_id: id, type: 'tool_result', content, ...(isError ? { is_error: true } : {}) }],
  },
})

export const attachment = (secondsAgo: number): Row => ({
  ...base(secondsAgo),
  attachment: { type: 'skill_listing', content: 'x'.repeat(2000) },
  type: 'attachment',
})

const lines = (rows: readonly Row[]): string => rows.map(row => `${JSON.stringify(row)}\n`).join('')

const DONE_ROWS = [
  prompt(
    840,
    `Kartlägg loggformatet och **rapportera** radtyperna.\n\n${Array.from({ length: 12 }, (_, n) => `- punkt ${n + 1} i uppdraget`).join('\n')}`,
  ),
  attachment(839),
  attachment(839),
  thinking(836, 4200),
  text(835, 'Jag listar mappen först.'),
  call(834, 'toolu_01', 'Bash', { command: 'ls subagents | head', description: 'List the folder' }),
  // A real answer holds escape sequences and CRLF: one of them drawn as it is
  // would refuse the whole tree.
  answer(832, 'toolu_01', '\u001b[32magent-one.jsonl\u001b[0m\r\nagent-one.meta.json\r\nrad 3\r\nrad 4\r\nrad 5\r\n'),
  call(830, 'toolu_02', 'Read', { file_path: 'C:\\Users\\kim\\shop\\README.md', offset: 10, limit: 20 }),
  answer(829, 'toolu_02', 'rad 10 i filen\nrad 11 i filen'),
  call(828, 'toolu_03', 'Bash', { command: 'npm audit' }),
  answer(827, 'toolu_03', 'npm error code ENOLOCK', true),
  call(826, 'toolu_04', 'Edit', { file_path: '/home/kim/shop/a.ts', old_string: 'let a = 1', new_string: 'const a = 1' }),
  answer(825, 'toolu_04', 'The file was updated.'),
  ...Array.from({ length: 10 }, (_, n) =>
    text(800 - n, `Steg ${n + 1}. ${'Filen har rader av flera slag. '.repeat(170)}`),
  ),
  call(610, 'toolu_05', 'SubagentHandback', { message: 'Radtyper: `user`, `assistant`, `attachment`.' }),
  answer(609, 'toolu_05', 'Delivered.'),
]

const LIVE_ROWS = [
  prompt(95, 'Hitta skills som kan hjälpa till.'),
  thinking(90, 1800, 'The skills folder is the place to start.'),
  call(40, 'toolu_11', 'Bash', { command: 'npm test' }),
]

const STOPPED_ROWS = [
  prompt(400, 'Granska servern.'),
  call(395, 'toolu_21', 'Grep', { pattern: 'eval', path: '/home/kim/shop/src' }),
  { ...prompt(390, ''), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
]

const FLOW_ROWS = [
  prompt(300, '[Workflow harness — user request] The harness relays the request below. This request wins:\n  Bygg klart bokningssidan.'),
  prompt(299, '[Workflow harness — computed task] Computed by a script. The computed task text follows:\n  Du bygger kalendern.\n  Rapportera vad du gjorde.'),
  call(290, 'toolu_31', 'Agent', { description: 'Rita ikoner', prompt: 'Rita.', subagent_type: 'general-purpose' }),
  answer(280, 'toolu_31', 'klart'),
  call(200, 'toolu_32', 'StructuredOutput', { done: ['Kalendern ritas', 'Testerna går'], notDone: [] }),
  answer(199, 'toolu_32', 'ok'),
]

type File = { text: string; mtimeMs: number }

/** The session folder, as the engine's `$.fs` answers for it. */
export const sessionFiles = (): Map<string, File> => {
  const files = new Map<string, File>()
  const put = (path: string, content: string, secondsAgo: number) =>
    files.set(path, { text: content, mtimeMs: NOW - secondsAgo * 1000 })
  const agent = (folder: string, id: string, rows: Row[], meta: Row, secondsAgo: number) => {
    put(`${folder}/agent-${id}.jsonl`, lines(rows), secondsAgo)
    put(`${folder}/agent-${id}.meta.json`, JSON.stringify(meta), secondsAgo)
  }
  const run = `${SUBAGENTS}/workflows/wf_demo-1`

  agent(SUBAGENTS, DONE, DONE_ROWS, { agentType: 'general-purpose', description: 'Kartlägg loggformatet', finished: true }, 609)
  agent(SUBAGENTS, LIVE, LIVE_ROWS, { agentType: 'Explore', description: 'Sök efter skills', parentAgentId: DONE, toolUseId: 'toolu_31' }, 40)
  agent(SUBAGENTS, STOPPED, STOPPED_ROWS, { agentType: 'general-purpose', description: 'Granska servern', stoppedByUser: true }, 390)
  agent(SUBAGENTS, WARMUP, [prompt(900, 'Warmup'), text(899, 'Ready.', 'end_turn')], { agentType: 'Explore' }, 899)
  agent(run, FLOW, FLOW_ROWS, { agentType: 'general-purpose', description: 'bygg:kalender', workflowPhase: 'Bygg', inWorkflowRun: true }, 199)
  put(
    `${run}/journal.jsonl`,
    lines([
      { type: 'launched' },
      { type: 'started', key: 'k', agentId: FLOW, label: 'bygg:kalender', phase: 'Bygg' },
      { type: 'result', key: 'k', agentId: FLOW, result: 'klart' },
    ]),
    198,
  )
  put(`${FOLDER}/${SESSION}/workflows/scripts/bokning-wf_demo-1.js`, '//', 301)

  return files
}

export const append = (files: Map<string, File>, id: string, rows: readonly Row[], at: number): void => {
  const path = `${SUBAGENTS}/agent-${id}.jsonl`

  files.set(path, { text: (files.get(path)?.text ?? '') + lines(rows), mtimeMs: at })
}

export const listed = (id: string, more: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  description: 'Sök efter skills',
  type: 'Explore',
  status: 'running',
  kind: 'local_agent',
  taskStatus: 'running',
  label: 'Sök efter skills',
  startTime: NOW - 95_000,
  cwd: '/home/kim/shop',
  tokenCount: 12_408,
  tokenSamples: [12_408],
  hasRow: true,
  ...more,
})

export const PANE = {
  plugin: 'subagent-console',
  component: 'Pane',
  requestId: 'console',
  props: {
    title: 'Subagenter',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

/** `/subagents` as the person's own Enter in a wide fullscreen terminal. */
export const RUN = {
  command: 'subagents',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 160 },
} as const

export type World = ReturnType<typeof world>

/** The engine beneath the mod: what each of its `$` calls is answered. */
export const world = (
  on: On,
  answers: {
    files?: Map<string, File>
    agents?: AgentInfo[]
    open?: { isPlaced: false; reason: string }
    view?: { deny?: string }
    store?: Record<string, unknown>
    transcriptPath?: string
    platform?: 'windows' | 'linux'
  } = {},
) => {
  const files = answers.files ?? sessionFiles()
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const seen = {
    files,
    agents: answers.agents ?? [listed(LIVE)],
    transcriptPath: answers.transcriptPath ?? TRANSCRIPT,
    clock: mock.clock(on, { now: NOW }),
    commands: [] as string[],
    tools: [] as string[],
    opens: [] as PaneOpenArgs[],
    closes: [] as string[],
    views: [] as (string | undefined)[],
    toasts: [] as string[],
    focused: [] as (string | undefined)[],
    /** Every path the mod asked the file system about. */
    paths: new Set<string>(),
    looks: 0,
    panes: [] as UiPane[],
    kept: undefined as unknown,
  }
  const fileAt = (path: string): File => {
    const file = files.get(path)

    seen.paths.add(path)
    if (file === undefined) {
      throw new Error(`fs: ${path} failed: ENOENT`)
    }

    return file
  }

  on('store.get', () => ({ value: answers.store?.language }))
  on('store.set', (_, e) => {
    seen.kept = e.value

    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({
    value: { transcriptPath: seen.transcriptPath, platform: answers.platform ?? 'linux' },
  }))
  on('agent.list', () => {
    seen.looks += 1

    return { value: seen.agents }
  })
  on('command.register', (_, e) => {
    seen.commands.push(e.name)

    return { value: { command: e.name } }
  })
  on('tool.register', (_, e) => {
    seen.tools.push(e.name)

    return { value: { tool: `mcp__subagent-console__${e.name}` } }
  })
  on('fs.list', (_, e) => {
    seen.paths.add(e.path)
    const inside = [...files.keys()].filter(path => path.startsWith(`${e.path}/`))

    if (inside.length === 0) {
      throw new Error(`fs.list: ${e.path} failed: ENOENT`)
    }
    const names = new Map<string, File | undefined>()

    for (const path of inside) {
      const [name = '', ...rest] = path.slice(e.path.length + 1).split('/')

      names.set(name, rest.length === 0 ? files.get(path) : undefined)
    }

    return {
      value: [...names].map(([name, file]) => ({
        name,
        kind: file === undefined ? ('dir' as const) : ('file' as const),
        size: file === undefined ? 0 : encoder.encode(file.text).length,
        mtimeMs: file?.mtimeMs ?? 0,
        isLink: false,
      })),
    }
  })
  on('fs.stat', (_, e) => {
    const file = fileAt(e.path)

    return {
      value: {
        kind: 'file' as const,
        size: encoder.encode(file.text).length,
        mtimeMs: file.mtimeMs,
        isLink: false,
        version: 1,
      },
    }
  })
  on('fs.read', (_, e) => {
    const bytes = encoder.encode(fileAt(e.path).text)
    const from = e.offset ?? 0
    const part = bytes.slice(from, e.length === undefined ? undefined : from + e.length)

    return {
      value:
        e.as === 'bytes'
          ? { base64: btoa(Array.from(part, byte => String.fromCharCode(byte)).join('')) }
          : decoder.decode(part),
    }
  })
  on('ui.panes', () => ({ value: seen.panes }))
  on('ui.open', (_, e) => {
    const isPlaced = answers.open === undefined

    seen.opens.push(e)
    seen.panes = [{ id: e.id, title: e.title ?? e.id, isShown: isPlaced, isFocused: false, isPlaced }]

    return { value: answers.open ?? { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    seen.closes.push(e.id)
    seen.panes = []

    return { value: undefined }
  })
  // No hook for `ui.scroll`: in this build the kit throws at a mod's own
  // `$.ui.scroll` before any hook hears it. The mod treats a scroll as a
  // nicety, and the tests do not assert it.
  // `$.ui.focus` is the event `ui.focus` under the mod's own name: a test hears
  // it by naming the plugin, and answers the event's own result.
  on('ui.focus', { plugin: '*' }, (_, e) => {
    seen.focused.push(e.element)

    return {}
  })
  on('ui.view', (_, e) => {
    seen.views.push(e.agentId)

    return { value: answers.view ?? {} }
  })
  on('ui.toast', (_, e) => {
    seen.toasts.push(String(e.text))

    return { value: undefined }
  })

  return seen
}

/** Every character a drawn tree shows, in the order written. */
export const shown = (node: unknown): string => {
  if (typeof node === 'string') {
    return node
  }
  if (node === null || typeof node !== 'object') {
    return ''
  }
  const { props, children } = node as { props?: Record<string, unknown>; children?: unknown[] }
  const own = ['label', 'text', 'source']
    .map(name => props?.[name])
    .filter((value): value is string => typeof value === 'string')

  return [...own, ...(children ?? []).map(shown)].join('\n').replace(/\u00a0/g, ' ')
}
