// console-pane: a two-level pane beside the chat.
//
//   level 1  the list of subagents (one Button a row)
//   level 2  one agent's workflow (prompt, thinking, text, tool calls, report),
//            paged, under a header that stays put, with a Back button
//
// The data is fake for now (`seedDemo`): the real mod fills the same atoms
// from `session.append`, `$.agent.list()` and `$.session.messages()`.
//
// Rules this file keeps to, each learned from the engine refusing a tree:
//   - every text goes through `clean()`: one control character (an ANSI
//     escape, NUL, BEL, DEL, a C1 control) refuses the WHOLE tree
//   - a tree draws its first 100,000 characters of text and drops the controls
//     after the cut, so a page stays far under that and the Buttons that
//     matter (Back, the pager) are written BEFORE the long texts
//   - a render hook only reads state; every write is in a handler
//   - every Button in a list has its own `key`
import { atom, memberOf, read, update } from 'claude-code'
import type {
  Elements,
  EngineInterface,
  Register,
  ThemeKey,
  UiPressArgument,
} from 'claude-code'

import type {
  ConsoleAgent,
  ConsoleLanguage,
  ConsoleRow,
  ConsoleStatus,
  ConsoleView,
} from '../types'

const PANE = 'console'
// The command's name is written as a literal where it is registered and where
// it is matched: `claude plugin validate` then reads the `command.run` hook as
// one that "answers its own command", not as a gate on someone else's.

/** The texts of one page: far under the 100,000 a tree draws. */
const PAGE_CHARS = 24_000
/** One row's text; the rest is counted, not drawn. */
const ROW_CHARS = 6_000
/** The scrolling Box's right padding: where the terminal's scrollbar shows. */
const GUTTER = 3

// ---------------------------------------------------------------------------
// State. The tags decline what an earlier version of this file stored, which
// outlives a hot reload: change a tag when its value's fields change.
// ---------------------------------------------------------------------------

const agents = atom({ plugin: 'console-pane', key: 'agents' } as const, [], {
  shape: 'agents-1',
})
/** A family: `memberOf(rowsOf, { requestId: agentId })` is one agent's rows. */
const rowsOf = atom({ plugin: 'console-pane', key: 'rows' } as const, [], {
  shape: 'rows-1',
})
/** A family: one view per surface, so a phone and a desktop each keep theirs. */
const viewOf = atom(
  { plugin: 'console-pane', key: 'view' } as const,
  { screen: 'list' },
  { shape: 'view-1' },
)
const language = atom(
  { plugin: 'console-pane', key: 'language' } as const,
  'sv',
)

// `memberOf(family, { requestId: id })` names one member. It is written out at
// each call: `claude plugin validate` reads `read` and `update` calls off the
// source, and refuses a source hidden behind a helper function of the mod's.

// ---------------------------------------------------------------------------
// Words: Swedish by default, English as the option.
// ---------------------------------------------------------------------------

type Words = {
  title: string
  summary: (total: number, running: number) => string
  empty: string
  emptyHint: string
  other: string
  back: string
  showInMain: string
  cannotShow: (reason: string) => string
  gone: string
  page: (page: number, pages: number) => string
  older: string
  newer: string
  prompt: string
  report: string
  thinking: (seconds: number | undefined, tokens: number | undefined) => string
  thinkingHidden: string
  toolRunning: string
  noRows: string
  working: string
  clipped: (count: number) => string
  keys: string
  keysDetail: string
  tokens: (count: string) => string
  tools: (count: number) => string
  ago: (age: string) => string
  status: Record<ConsoleStatus, string>
  opened: string
  closed: string
  waiting: (reason: string) => string
  seeded: (count: number) => string
}

const WORDS: Record<ConsoleLanguage, Words> = {
  sv: {
    title: 'Subagenter',
    summary: (total, running) =>
      running > 0 ? `${total} st, ${running} arbetar` : `${total} st`,
    empty: 'Inga subagenter än.',
    emptyHint: 'De dyker upp här så fort Claude startar en.',
    other: 'English',
    back: 'Tillbaka',
    showInMain: 'Visa i huvudfönstret',
    cannotShow: reason => `Kan inte visa den i huvudfönstret: ${reason}`,
    gone: 'Den här subagenten finns inte kvar.',
    page: (page, pages) => `Sida ${page} av ${pages}`,
    older: 'Föregående',
    newer: 'Nästa',
    prompt: 'Uppdraget den fick',
    report: 'Slutrapport',
    thinking: (seconds, tokens) =>
      ['Tänker', seconds === undefined ? '' : `${seconds} s`, tokens === undefined ? '' : `${tokens} tokens`]
        .filter(part => part !== '')
        .join(' · '),
    thinkingHidden: '(själva tankarna sparas inte i loggen)',
    toolRunning: 'kör …',
    noRows: 'Inget att visa än.',
    working: 'Arbetar',
    clipped: count => `… ${count} tecken till visas inte här`,
    keys: 'Tab: flytta · Enter eller siffra: öppna · Esc: till prompten',
    keysDetail: 'b eller ←: tillbaka · n/p: byt sida · PgUp/PgDn: rulla',
    tokens: count => `${count} tokens`,
    tools: count => `${count} verktygsanrop`,
    ago: age => `${age} sedan`,
    status: {
      pending: 'väntar på start',
      running: 'arbetar',
      waiting: 'väntar',
      idle: 'vilar',
      completed: 'klar',
      failed: 'misslyckades',
      killed: 'stoppad',
    },
    opened: 'Subagentpanelen är öppen.',
    closed: 'Subagentpanelen är stängd.',
    waiting: reason => `Panelen är öppnad men visas inte än: ${reason}`,
    seeded: count => `Laddade ${count} exempelagenter.`,
  },
  en: {
    title: 'Subagents',
    summary: (total, running) =>
      running > 0 ? `${total}, ${running} working` : `${total}`,
    empty: 'No subagents yet.',
    emptyHint: 'They show up here as soon as Claude starts one.',
    other: 'Svenska',
    back: 'Back',
    showInMain: 'Show in the main view',
    cannotShow: reason => `Cannot show it in the main view: ${reason}`,
    gone: 'This subagent is no longer here.',
    page: (page, pages) => `Page ${page} of ${pages}`,
    older: 'Previous',
    newer: 'Next',
    prompt: 'The task it was given',
    report: 'Final report',
    thinking: (seconds, tokens) =>
      ['Thinking', seconds === undefined ? '' : `${seconds} s`, tokens === undefined ? '' : `${tokens} tokens`]
        .filter(part => part !== '')
        .join(' · '),
    thinkingHidden: '(the thoughts themselves are not kept in the log)',
    toolRunning: 'running …',
    noRows: 'Nothing to show yet.',
    working: 'Working',
    clipped: count => `… ${count} more characters are not shown here`,
    keys: 'Tab: move · Enter or a digit: open · Esc: to the prompt',
    keysDetail: 'b or ←: back · n/p: turn the page · PgUp/PgDn: scroll',
    tokens: count => `${count} tokens`,
    tools: count => `${count} tool calls`,
    ago: age => `${age} ago`,
    status: {
      pending: 'waiting to start',
      running: 'working',
      waiting: 'waiting',
      idle: 'resting',
      completed: 'done',
      failed: 'failed',
      killed: 'stopped',
    },
    opened: 'The subagent pane is open.',
    closed: 'The subagent pane is closed.',
    waiting: reason => `The pane is open but not drawn yet: ${reason}`,
    seeded: count => `Loaded ${count} example agents.`,
  },
}

/** A stored value may be anything older code wrote: fall back to Swedish. */
const wordsFor = (spoken: unknown): Words =>
  spoken === 'en' ? WORDS.en : WORDS.sv

// ---------------------------------------------------------------------------
// Text helpers.
// ---------------------------------------------------------------------------

const ANSI =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

/**
 * What the engine takes as text: tab and newline are the only control
 * characters a Text, Markdown, Code or label may hold. Anything else refuses
 * the whole tree, so escape sequences go and stray controls show as U+FFFD.
 */
const clean = (text: string): string =>
  text.replace(/\r\n?/g, '\n').replace(ANSI, '').replace(CONTROL, '\ufffd')

/** The first `max` characters, never half of a surrogate pair. */
const head = (text: string, max: number): string => {
  const code = text.charCodeAt(max - 1)
  const isHalf = code >= 0xd800 && code <= 0xdbff

  return text.slice(0, isHalf ? max - 1 : max)
}

const clip = (text: string, words: Words, max = ROW_CHARS): string => {
  const safe = clean(text)

  return safe.length <= max
    ? safe
    : `${head(safe, max)}\n${words.clipped(safe.length - max)}`
}

const oneLine = (text: string, max: number): string => {
  const line = clean(text).replace(/\s+/g, ' ').trim()

  return line.length <= max ? line : `${head(line, max - 1)}…`
}

const compact = (count: number): string =>
  count < 1000
    ? String(count)
    : count < 1_000_000
      ? `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`
      : `${(count / 1_000_000).toFixed(1)}M`

const age = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000))

  return seconds < 60
    ? `${seconds} s`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)} min`
      : `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`
}

// ---------------------------------------------------------------------------
// Paging: whole rows to a page, by the characters the page would draw.
// ---------------------------------------------------------------------------

const cost = (row: ConsoleRow): number => {
  const size = (text: string | undefined) =>
    Math.min(text?.length ?? 0, ROW_CHARS)

  return (
    80 +
    (row.kind === 'tool'
      ? size(row.name) + size(row.input) + size(row.result)
      : size(row.text))
  )
}

const paginate = (rows: readonly ConsoleRow[]): ConsoleRow[][] => {
  const pages: ConsoleRow[][] = []
  let page: ConsoleRow[] = []
  let used = 0

  for (const row of rows) {
    const size = cost(row)

    if (page.length > 0 && used + size > PAGE_CHARS) {
      pages.push(page)
      page = []
      used = 0
    }
    page.push(row)
    used += size
  }
  pages.push(page)

  return pages
}

// ---------------------------------------------------------------------------
// Drawing. The helpers take the surface's table: elements are not globals.
// The ten elements below are on all four surfaces.
// ---------------------------------------------------------------------------

type Table = Pick<
  Elements['terminal'],
  'Box' | 'Text' | 'Button' | 'Markdown' | 'Code' | 'Progress'
>

const MARK: Record<ConsoleStatus, { glyph: string; color: ThemeKey }> = {
  pending: { glyph: '○', color: 'inactive' },
  running: { glyph: '●', color: 'claude' },
  waiting: { glyph: '◐', color: 'warning' },
  idle: { glyph: '○', color: 'inactive' },
  completed: { glyph: '✔', color: 'success' },
  failed: { glyph: '✘', color: 'error' },
  killed: { glyph: '■', color: 'warning' },
}

const rowView = (table: Table, words: Words, row: ConsoleRow) => {
  const { Box, Text, Markdown, Code } = table

  switch (row.kind) {
    case 'prompt':
      return (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor="promptBorder"
          paddingX={1}
        >
          <Text weight="semibold" color="suggestion">
            {words.prompt}
          </Text>
          <Markdown text={clip(row.text, words)} />
        </Box>
      )
    case 'thinking': {
      const seconds =
        row.durationMs === undefined
          ? undefined
          : Math.max(1, Math.round(row.durationMs / 1000))

      return (
        <Box flexDirection="column">
          <Text dimColor italic>
            ✻ {words.thinking(seconds, row.tokens)}
            {row.text === '' ? ` ${words.thinkingHidden}` : ''}
          </Text>
          {row.text !== '' && <Markdown dimColor text={clip(row.text, words)} />}
        </Box>
      )
    }
    case 'text':
      return <Markdown text={clip(row.text, words)} />
    case 'tool':
      return (
        <Box flexDirection="column">
          <Text>
            <Text color={row.isError === true ? 'error' : 'claude'}>⏺</Text>{' '}
            <Text weight="semibold">{oneLine(row.name, 80)}</Text>
          </Text>
          <Box paddingLeft={2} flexDirection="column">
            <Code
              source={clip(row.input, words)}
              language={row.name === 'Bash' ? 'bash' : 'json'}
            />
            {row.result === undefined ? (
              <Text dimColor>{words.toolRunning}</Text>
            ) : row.isError === true ? (
              <Text color="error">{clip(row.result, words)}</Text>
            ) : (
              <Text dimColor>{clip(row.result, words)}</Text>
            )}
          </Box>
        </Box>
      )
    case 'report':
      return (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor="success"
          paddingX={1}
        >
          <Text weight="semibold" color="success">
            {words.report}
          </Text>
          <Markdown text={clip(row.text, words)} />
        </Box>
      )
  }
}

// ---------------------------------------------------------------------------
// Fake data, until the real feeds are wired in.
// ---------------------------------------------------------------------------

const DEMO_AGENTS = (now: number): ConsoleAgent[] => [
  {
    id: 'a1f0c0ffee0000001',
    description: 'Kartlägg loggformatet',
    type: 'general-purpose',
    status: 'completed',
    model: 'claude-fable-5-2',
    startTime: now - 14 * 60_000,
    tokenCount: 88_473,
    toolUseCount: 2,
  },
  {
    id: 'a2f0c0ffee0000002',
    description: 'Sök efter skills',
    type: 'Explore',
    status: 'running',
    model: 'claude-fable-5-2',
    startTime: now - 95_000,
    tokenCount: 12_408,
    toolUseCount: 7,
  },
  {
    id: 'a3f0c0ffee0000003',
    description: 'Granska säkerheten',
    type: 'general-purpose',
    status: 'failed',
    model: 'claude-haiku-5-5',
    startTime: now - 6 * 60_000,
    tokenCount: 4_211,
    toolUseCount: 1,
  },
]

const DEMO_ROWS: Record<string, ConsoleRow[]> = {
  a1f0c0ffee0000001: [
    {
      kind: 'prompt',
      text: 'Read the subagent log files and **report** which line types they hold.\n\n- one JSON object a line\n- look at `type` first',
    },
    { kind: 'thinking', text: '', durationMs: 4200, tokens: 311 },
    { kind: 'text', text: 'I will list the folder first, then sample a file.' },
    {
      kind: 'tool',
      id: 'toolu_01',
      name: 'Bash',
      input: 'ls ~/.claude/projects/-home-user/*/subagents | head',
      // A real tool result holds escape sequences: `clean()` must take them out.
      result: '\u001b[32magent-a805a818.jsonl\u001b[0m\r\nagent-a805a818.meta.json\r\n',
    },
    {
      kind: 'tool',
      id: 'toolu_02',
      name: 'Read',
      input: '{"file_path":"/root/.claude/projects/-home-user/x/subagents/agent-a805a818.jsonl"}',
      result: '{"type":"user","message":{"role":"user","content":"…"}}',
    },
    // Long rows, so the workflow takes more than one page.
    ...Array.from({ length: 8 }, (_, index): ConsoleRow => ({
      kind: 'text',
      text: `Step ${index + 1}. ${'The file holds user, assistant and attachment lines. '.repeat(110)}`,
    })),
    {
      kind: 'report',
      text: 'Line types: `user`, `assistant`, `attachment`, `data-flow-records`.',
    },
  ],
  a2f0c0ffee0000002: [
    { kind: 'prompt', text: 'Find skills that could help build the console.' },
    {
      kind: 'thinking',
      text: 'The skills folder is the place to start.',
      durationMs: 1800,
      tokens: 96,
    },
    {
      kind: 'tool',
      id: 'toolu_11',
      name: 'Grep',
      input: '{"pattern":"console","path":"~/.claude/skills"}',
    },
  ],
  a3f0c0ffee0000003: [
    { kind: 'prompt', text: 'Review the server for unsafe file access.' },
    {
      kind: 'tool',
      id: 'toolu_21',
      name: 'Bash',
      input: 'npm audit',
      result: 'npm error code ENOLOCK',
      isError: true,
    },
  ],
}

/**
 * Brings the top or the foot of the pane into view. A nicety, never a
 * condition: a surface may refuse it (`{ deny }`), and `claude plugin test`
 * has no implementation of a mod's own `$.ui.scroll` (it throws there), so
 * neither outcome may fail the press that asked.
 */
const scrollTo = ($: EngineInterface, to: 'start' | 'end'): Promise<void> =>
  $.ui.scroll({ in: PANE, to }).then(
    () => undefined,
    () => undefined,
  )

/**
 * Moves the pane's focus ring onto one of its elements, by `key`. The ring is
 * the person's: after they have moved it, `autoFocus` no longer applies, so a
 * screen change says where the ring belongs (Back on the detail screen, the
 * row just left on the list). Denied while the pane does not hold the keys,
 * which is fine: nothing to move then.
 */
const focusOn = ($: EngineInterface, key: string): Promise<void> =>
  $.ui.focus({ requestId: PANE, key }).then(
    () => undefined,
    () => undefined,
  )

const LIST: ConsoleView = { screen: 'list' }

const seedDemo = async ($: EngineInterface): Promise<number> => {
  const list = DEMO_AGENTS(await $.clock.now())

  await update($, agents, () => list)
  for (const agent of list) {
    await update($, memberOf(rowsOf, { requestId: agent.id }), () => DEMO_ROWS[agent.id] ?? [])
  }

  return list.length
}

// ---------------------------------------------------------------------------
// The module.
// ---------------------------------------------------------------------------

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'console-pane',
      description: 'Show every subagent and its workflow in a pane',
      argumentHint: '[demo|close]',
    })

    // The language outlives the session in `$.store`; `$.state` holds it now.
    const stored = await $.store.get('language').catch(() => undefined)

    if (stored === 'sv' || stored === 'en') {
      await update($, language, () => stored)
    }
    if ((await read($, agents)).length === 0) {
      await seedDemo($)
    }
    if (options.openAtStart === true) {
      // Unasked: the engine draws it only where it is a sidebar, and answers
      // `{ isPlaced: false, reason }` anywhere else. Not awaited: the session
      // does not wait on a pane.
      void $.ui.open({ id: PANE, title: wordsFor(await read($, language)).title })
    }
    // Ages and the spinner move while an agent runs. `every` stops at a reload.
    $.clock.every(5000, () => {
      void read($, agents).then(list => {
        if (list.some(agent => agent.status === 'running')) {
          $.ui.invalidate('ui.render')
        }
      })
    })

    return next(e)
  })

  on('command.run', { command: 'console-pane' }, async ($, e) => {
    const words = wordsFor(await read($, language))
    const argument = e.args.trim()

    if (argument === 'close') {
      await $.ui.close({ id: PANE })

      // For the person alone: the model does not read this row.
      return { text: words.closed, isTextDisplayOnly: true }
    }
    const seeded = argument === 'demo' ? await seedDemo($) : undefined
    // Asked for: placed at any width. `focus` hands the pane the keyboard
    // (Tab, arrows, hotkeys) where the prompt is empty; Esc gives it back.
    const opened = await $.ui.open({ id: PANE, title: words.title, focus: true })
    const lines = [
      opened.isPlaced ? words.opened : words.waiting(opened.reason),
      seeded === undefined ? '' : words.seeded(seeded),
    ]

    return {
      text: lines.filter(line => line !== '').join(' '),
      isTextDisplayOnly: true,
    }
  })

  // The terminal raises `ui.key` for a key pressed in the pane, before the
  // pane handles it: the left arrow goes back, as in a browser. Only keys the
  // matcher names wait on this hook, and it has 50 ms to answer. `{}` takes
  // the key; `next(e)` lets it go on.
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'left' }, async ($, e, next) => {
    const view = await read($, memberOf(viewOf, { requestId: 'terminal' }))

    if (view.screen !== 'detail') {
      return next(e)
    }
    await update($, memberOf(viewOf, { requestId: 'terminal' }), () => LIST)
    await focusOn($, `open:${view.agentId}`)

    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button, Progress } = table
    const words = wordsFor(await read($, language))
    const list = await read($, agents)
    const view: ConsoleView = await read($, memberOf(viewOf, { requestId: e.surface }))
    const now = await $.clock.now()
    const running = list.filter(agent => agent.status === 'running').length
    // Cells across the scrolling Box: what a one-line row is fitted to.
    const columns = Math.max(24, e.props.bodyColumns - GUTTER)
    // The key hints are the terminal's: there the pane is worked by keys.
    const isKeyed = e.surface === 'terminal' && e.props.isFocused

    // -- handlers: closures the press runs, the only place state is written --
    const back = (from: string) => async (press: UiPressArgument) => {
      await update($, memberOf(viewOf, { requestId: press.surface }), () => LIST)
      await focusOn($, `open:${from}`)
    }

    const open = (agent: ConsoleAgent) => async (press: UiPressArgument) => {
      const isLive = agent.status === 'running'
      const pages = paginate(await read($, memberOf(rowsOf, { requestId: agent.id }))).length

      // A live agent opens at its newest page and follows the end; a finished
      // one opens at its first page, where the task it was given stands.
      const to: ConsoleView = {
        screen: 'detail',
        agentId: agent.id,
        page: isLive ? pages - 1 : 0,
      }

      await update($, memberOf(viewOf, { requestId: press.surface }), () => to)
      await scrollTo($, isLive ? 'end' : 'start')
      await focusOn($, 'back')
    }

    const turn = (agentId: string, page: number) => async (press: UiPressArgument) => {
      const to: ConsoleView = { screen: 'detail', agentId, page }

      await update($, memberOf(viewOf, { requestId: press.surface }), () => to)
      await scrollTo($, 'start')
    }

    const showInMain = (agentId: string) => async () => {
      // Only a press may ask for it, and a surface may still say no.
      const shown = await $.ui.view({ agentId })

      if (shown.deny !== undefined) {
        $.ui.toast(words.cannotShow(shown.deny))
      }
    }

    const switchLanguage = async () => {
      // `update` reads the value afresh: never write one captured at draw time.
      const next = await update($, language, now => (now === 'sv' ? 'en' : 'sv'))

      await $.store.set('language', next).catch(() => undefined)
      // Opening an open id retitles it: no second pane.
      await $.ui.open({ id: PANE, title: wordsFor(next).title })
    }

    // -- the widget seat (desktop app, minimized): a glance, no controls -----
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          <Text weight="semibold">{words.title}</Text>
          <Text color={running > 0 ? 'claude' : 'inactive'}>
            {words.summary(list.length, running)}
          </Text>
        </Box>
      )
    }

    // -- level 2: one agent ---------------------------------------------------
    if (view.screen === 'detail') {
      const agent = list.find(one => one.id === view.agentId)

      if (agent === undefined) {
        return (
          <Box flexDirection="column" gap={1}>
            <Button
              key="back"
              hotkey="b"
              label={`‹ ${words.back}`}
              onPress={back(view.agentId)}
            />
            <Text dimColor>{words.gone}</Text>
          </Box>
        )
      }
      const pages = paginate(await read($, memberOf(rowsOf, { requestId: agent.id })))
      const page = Math.min(Math.max(0, view.page), pages.length - 1)
      const rows = pages[page] ?? []
      const mark = MARK[agent.status]
      const pager = (place: 'top' | 'bottom') => (
        <Box gap="sm" alignItems="center">
          {page > 0 && (
            <Button
              key={`older:${place}`}
              {...(place === 'top' ? { hotkey: 'p' } : {})}
              label={`‹ ${words.older}`}
              onPress={turn(agent.id, page - 1)}
            />
          )}
          <Text dimColor>{words.page(page + 1, pages.length)}</Text>
          {page < pages.length - 1 && (
            <Button
              key={`newer:${place}`}
              {...(place === 'top' ? { hotkey: 'n' } : {})}
              label={`${words.newer} ›`}
              onPress={turn(agent.id, page + 1)}
            />
          )}
        </Box>
      )

      return (
        <Box flexDirection="column">
          {/* The header: written first, so no cut of the texts takes it. */}
          <Box flexDirection="column">
            <Box justifyContent="space-between">
              <Button
                key="back"
                hotkey="b"
                autoFocus
                label={`‹ ${words.back}`}
                onPress={back(agent.id)}
              />
              <Button
                key="view"
                plain
                dimColor
                label={words.showInMain}
                onPress={showInMain(agent.id)}
              />
            </Box>
            <Text weight="semibold" wrap="truncate-end">
              <Text color={mark.color}>{mark.glyph}</Text>{' '}
              {oneLine(agent.description, 200)}
            </Text>
            <Text dimColor wrap="truncate-end">
              {[
                oneLine(agent.type, 40),
                agent.model === undefined ? '' : oneLine(agent.model, 40),
                words.status[agent.status],
                words.tokens(compact(agent.tokenCount)),
                words.tools(agent.toolUseCount),
              ]
                .filter(part => part !== '')
                .join(' · ')}
            </Text>
            {/* No `value`: a task with no known end (a spinner on the terminal).
                `valueText` stands where a surface would write its own English
                "Running…" beside the label. */}
            {agent.status === 'running' && (
              <Progress label={words.working} valueText="…" />
            )}
            {pages.length > 1 && pager('top')}
            {isKeyed && <Text dimColor>{words.keysDetail}</Text>}
          </Box>
          {/* The body: the one Box that scrolls on the terminal. Elsewhere the
              whole tree scrolls, so the pager is written again at its foot. */}
          <Box overflowY="scroll" flexDirection="column" gap={1} paddingRight={GUTTER}>
            {rows.length === 0 && <Text dimColor>{words.noRows}</Text>}
            {rows.map(row => rowView(table, words, row))}
            {pages.length > 1 && pager('bottom')}
          </Box>
        </Box>
      )
    }

    // -- level 1: the list ----------------------------------------------------
    return (
      <Box flexDirection="column">
        <Box justifyContent="space-between">
          <Text weight="semibold">
            {words.title}{' '}
            <Text dimColor>{words.summary(list.length, running)}</Text>
          </Text>
          <Button
            key="language"
            plain
            dimColor
            label={words.other}
            onPress={switchLanguage}
          />
        </Box>
        <Box overflowY="scroll" flexDirection="column" paddingRight={GUTTER}>
          {list.length === 0 && (
            <Box flexDirection="column">
              <Text dimColor>{words.empty}</Text>
              <Text dimColor>{words.emptyHint}</Text>
            </Box>
          )}
          {list.map((agent, index) => {
            const mark = MARK[agent.status]
            const isInMain = e.props.view.agentId === agent.id
            // One line a row: the terminal's `1: `, the mark, the name, then
            // as many of the dim details as the width leaves room for, in
            // this order. The name comes first: the mark already says the state.
            const lead = 6
            const name = oneLine(agent.description, 60)
            const details: string[] = []
            let used = lead + name.length

            for (const more of [
              words.status[agent.status],
              words.ago(age(now - agent.startTime)),
              words.tokens(compact(agent.tokenCount)),
              oneLine(agent.type, 24),
            ]) {
              const cost = more.length + (details.length === 0 ? 1 : 3)

              if (used + cost > columns) {
                break
              }
              details.push(more)
              used += cost
            }
            const dim = details.join(' · ')

            return (
              // One Button a row: the whole row is one press. Its children
              // change (an age, a count), so its address is the `key`.
              <Button
                key={`open:${agent.id}`}
                plain
                {...(index < 9 ? { hotkey: String(index + 1) } : {})}
                {...(index === 0 ? { autoFocus: true as const } : {})}
                onPress={open(agent)}
              >
                <Text color={mark.color}>{mark.glyph}</Text>{' '}
                {oneLine(name, Math.max(8, columns - lead))}
                <Text dimColor>
                  {dim === '' ? '' : ` ${dim}`}
                  {isInMain ? ' ◀' : ''}
                </Text>
              </Button>
            )
          })}
        </Box>
        {isKeyed && <Text dimColor>{words.keys}</Text>}
      </Box>
    )
  })
}
