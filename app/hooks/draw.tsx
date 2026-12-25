// How the pane looks. Pure: it takes what is known and answers elements; every
// press handler comes in from `register.tsx`.
//
// Rules this file keeps to, each learned from the engine refusing a tree:
//   - texts were cleaned where they were read (`clean()`): one control
//     character refuses the WHOLE tree
//   - a tree draws its first 100,000 characters and drops the Buttons after
//     the cut, so a page stays far under that, and Back and the pager are
//     written before the long texts
//   - every Button in a list has its own `key`
//   - only Box, Text, Button, Markdown, Code and Progress: all four surfaces
//     have them, a phone too. The picture of a pod differs: `register.tsx`
//     hands it in
import type { Elements, RenderElement, ThemeKey, UiPressArgument } from 'claude-code'

import type {
  ConsoleAgent,
  ConsolePage,
  ConsoleRow,
  ConsoleSent,
  ConsoleStatus,
} from '../types'
import type { Hose } from './core'
import type { Hall } from './hall'
import type { PodKind } from './pods'
import { isActive } from './roster'
import { sentence } from './steps'
import { count, fill, words } from './strings'
import { ago, compact, duration, fitTables, modelName, oneLine, roughly } from './text'

export type Table = Pick<
  Elements['terminal'],
  'Box' | 'Text' | 'Button' | 'Markdown' | 'Code' | 'Progress'
>

export type Press = (press: UiPressArgument) => Promise<void>

/** Draws one agent's pod, and Claude above them, the way a surface can. */
export type PodPictures = {
  pod: (kind: PodKind, agentId: string, alt: string, isHeld: boolean) => RenderElement
  core: (hoses: readonly Hose[], isBusy: boolean) => RenderElement
  /** Where the pods hang side by side under Claude: the desktop app. */
  hall?: Hall & {
    hang: (agent: ConsoleAgent, kind: PodKind, under: string, isHeld: boolean, width: number) => RenderElement
    rail: (width: number) => RenderElement
    over: (hoses: readonly Hose[], isBusy: boolean) => RenderElement
  }
}

/** The scrolling Box's right padding: where the terminal's scrollbar shows. */
export const GUTTER = 3

/** What a box around a text takes of the width: its border and its padding. */
const FRAME = 4

const scrolling = (isScrolling: boolean) =>
  isScrolling ? { overflowY: 'scroll' as const } : {}

/** Up to a minute of silence is "Jobbar"; past it, "Tyst i 3 min". */
const QUIET_MS = 60_000
const LOST_MS = 24 * 60 * 60_000

/** Rows of the list before "Visa alla", and the most it ever draws. */
const LIST_ROWS = 30
const LIST_MOST = 300

/** Cells across one pod and what stands under it. */
const POD_CELLS = 20
/** The most pods in a row that Claude has hoses to. */
const HOSES = 6

// ---------------------------------------------------------------------------
// Marks. A Windows console font holds few symbols: `plain` keeps to those.
// ---------------------------------------------------------------------------

export type Marks = {
  status: Record<ConsoleStatus, string>
  quiet: string
  step: string
  thought: string
  closed: string
  open: string
}

export const MARKS: Marks = {
  status: {
    pending: '○',
    running: '●',
    waiting: '◐',
    idle: '○',
    completed: '✔',
    failed: '✘',
    stopped: '■',
    stalled: '◐',
  },
  quiet: '◐',
  step: '●',
  thought: '✻',
  closed: '▸',
  open: '▾',
}

export const PLAIN_MARKS: Marks = {
  status: {
    pending: '○',
    running: '●',
    waiting: '◦',
    idle: '○',
    completed: '√',
    failed: '×',
    stopped: '■',
    stalled: '◦',
  },
  quiet: '◦',
  step: '●',
  thought: '·',
  closed: '►',
  open: '▼',
}

const COLOR: Record<ConsoleStatus, ThemeKey> = {
  pending: 'inactive',
  running: 'claude',
  waiting: 'warning',
  idle: 'inactive',
  completed: 'success',
  failed: 'error',
  stopped: 'warning',
  stalled: 'warning',
}

// ---------------------------------------------------------------------------
// Words about one agent.
// ---------------------------------------------------------------------------

/** Milliseconds since its log grew, for an agent that has not ended. */
const quietOf = (agent: ConsoleAgent, now: number): number =>
  agent.hasLog && (agent.status === 'running' || agent.status === 'stalled')
    ? Math.max(0, now - agent.lastAt)
    : 0

/** Nothing for a whole day: it will not come back, and it left no result. */
const isLost = (agent: ConsoleAgent, now: number): boolean =>
  agent.status === 'stalled' && quietOf(agent, now) > LOST_MS

const isQuiet = (agent: ConsoleAgent, now: number): boolean =>
  agent.status === 'stalled' || quietOf(agent, now) > QUIET_MS

const markOf = (marks: Marks, agent: ConsoleAgent, now: number): string =>
  isLost(agent, now)
    ? marks.status.stopped
    : isQuiet(agent, now)
      ? marks.quiet
      : marks.status[agent.status]

const colorOf = (agent: ConsoleAgent, now: number): ThemeKey =>
  isQuiet(agent, now) ? 'warning' : COLOR[agent.status]

const POD: Record<ConsoleStatus, PodKind> = {
  pending: 'off',
  running: 'on',
  waiting: 'dim',
  idle: 'dim',
  completed: 'open',
  failed: 'red',
  stopped: 'off',
  stalled: 'dim',
}

const podKindOf = (agent: ConsoleAgent, now: number): PodKind =>
  isLost(agent, now) ? 'off' : isQuiet(agent, now) ? 'dim' : POD[agent.status]

/** Never "klar" for silence: it says how long nothing has been written. */
export const statusText = (agent: ConsoleAgent, now: number): string => {
  const { status } = words

  if (isLost(agent, now)) {
    return status.noResult
  }
  if (agent.status === 'stalled' || isQuiet(agent, now)) {
    return fill(status.quietFor, { duration: roughly(quietOf(agent, now)) })
  }

  return agent.status === 'stopped' ? status.killed : status[agent.status]
}

/** What it is doing right now, or '' once it has ended. */
export const activityText = (agent: ConsoleAgent): string => {
  switch (agent.status) {
    case 'pending':
      return words.roster.nowPending
    case 'idle':
      return words.roster.nowIdle
    case 'waiting':
      return agent.doing?.say === 'Agent'
        ? words.roster.nowWaitingAgent
        : agent.doing === undefined
          ? words.roster.nowWaiting
          : sentence(agent.doing, true)
    case 'stalled':
      return words.roster.nowSilent
    case 'running':
      return agent.doing !== undefined
        ? sentence(agent.doing, true)
        : (agent.label ?? words.toolNow.thinkingNext)
    default:
      return ''
  }
}

const took = (agent: ConsoleAgent, now: number): string => {
  if (agent.startedAt === undefined || agent.status === 'pending') {
    return ''
  }
  const ms = (agent.endedAt ?? (isLost(agent, now) ? agent.lastAt : now)) - agent.startedAt

  return ms < 1000 ? '' : duration(ms)
}

export const summaryText = (agents: readonly ConsoleAgent[]): string => {
  const total = agents.length
  const of = (status: ConsoleStatus) => agents.filter(agent => agent.status === status).length
  const running = of('running') + of('waiting')
  const done = of('completed')
  const failed = of('failed')
  const { roster } = words

  return [
    `${count(roster.count_one, roster.count_other, total)}.`,
    running > 0
      ? count(roster.summaryRunning_one, roster.summaryRunning_other, running)
      : roster.summaryNoneRunning,
    done === 0 || total === 1
      ? ''
      : done === total
        ? fill(roster.summaryAllDone, { total })
        : fill(roster.summaryDone, { done, total }),
    failed > 0 ? count(roster.summaryFailed_one, roster.summaryFailed_other, failed) : '',
  ]
    .filter(part => part !== '')
    .join(' ')
}

// ---------------------------------------------------------------------------
// The list.
// ---------------------------------------------------------------------------

type Section = { title: string; agents: ConsoleAgent[] }

const sectionsOf = (agents: readonly ConsoleAgent[], now: number): Section[] => {
  const { roster } = words
  const titleOf = (agent: ConsoleAgent): string =>
    agent.status === 'completed'
      ? roster.sectionDone
      : agent.status === 'failed'
        ? roster.sectionFailed
        : agent.status === 'stopped' || isLost(agent, now)
          ? roster.sectionStopped
          : roster.sectionActive

  return [
    roster.sectionActive,
    roster.sectionFailed,
    roster.sectionStopped,
    roster.sectionDone,
  ]
    .map(title => ({ title, agents: agents.filter(agent => titleOf(agent) === title) }))
    .filter(section => section.agents.length > 0)
}

/** Each workflow run in one line: its name and how far it has come. */
const flowLines = (agents: readonly ConsoleAgent[]): string[] => {
  const runs = new Map<string, { name: string; done: number; total: number; lastAt: number }>()

  for (const agent of agents) {
    if (agent.runId === undefined) {
      continue
    }
    const run = runs.get(agent.runId) ?? { name: agent.flow ?? '', done: 0, total: 0, lastAt: 0 }

    run.total += 1
    run.done += agent.status === 'completed' ? 1 : 0
    run.lastAt = Math.max(run.lastAt, agent.lastAt)
    runs.set(agent.runId, run)
  }

  return [...runs.values()]
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, 3)
    .map(
      run =>
        `${fill(words.roster.flowGroup, { name: run.name })} · ${fill(words.roster.flowProgress, run)}`,
    )
}

/** As many details as the width leaves room for, in this order. */
const detailsOf = (
  agent: ConsoleAgent,
  now: number,
  room: number,
  /** Under a heading that says "Klara" a row need not say "Klar" again. */
  isUnderHeading: boolean,
): string => {
  const isOver = agent.endedAt !== undefined
  const wanted = [
    isOver && isUnderHeading ? '' : statusText(agent, now),
    isOver ? ago(now - agent.lastAt) : took(agent, now),
    agent.tokens > 0 ? fill(words.pane.tokens, { n: compact(agent.tokens) }) : '',
    isOver ? took(agent, now) : '',
    agent.type,
  ].filter(part => part !== '')
  const kept: string[] = []
  let used = 0

  for (const part of wanted) {
    const size = part.length + (kept.length === 0 ? 1 : 3)

    if (used + size > room) {
      break
    }
    kept.push(part)
    used += size
  }

  return kept.join(' · ')
}

export type ListPresses = {
  open: (agent: ConsoleAgent) => Press
  whole: (isWhole: boolean) => Press
  pods: (isPods: boolean) => Press
}

export const listScreen = (
  table: Table,
  marks: Marks,
  seen: {
    agents: readonly ConsoleAgent[]
    now: number
    /** Cells across the pane's body. */
    columns: number
    isWhole: boolean
    /** Draws a pod, where the person chose pods over rows. */
    pod: PodPictures | undefined
    /** The title drawn as a picture, where the surface can. */
    title: RenderElement | undefined
    /** The pane has the keyboard, on the terminal: the key hints help. */
    isKeyed: boolean
    /** The title stays put while the rows scroll; else the whole tree scrolls. */
    isHeaderFixed: boolean
    mainAgentId: string | undefined
  },
  press: ListPresses,
) => {
  const { Box, Text, Button } = table
  const { agents, now, isWhole, pod } = seen
  const columns = Math.max(20, seen.columns - GUTTER)
  const most = isWhole ? LIST_MOST : LIST_ROWS
  let index = 0

  const buttonOf = (agent: ConsoleAgent) => {
    const at = index

    index += 1

    return {
      // What a Button says changes (an age, a count), so its address is the `key`.
      key: `open:${agent.id}`,
      plain: true as const,
      // The desktop app draws a light key beside each: left out there.
      ...(at < 9 && seen.title === undefined ? { hotkey: String(at + 1) } : {}),
      ...(at === 0 ? { autoFocus: true as const } : {}),
      onPress: press.open(agent),
    }
  }

  const podCard = (agent: ConsoleAgent, pictures: PodPictures, isHeld: boolean) => {
    const status = statusText(agent, now)
    const button = buttonOf(agent)
    const image = pictures.pod(
      podKindOf(agent, now),
      agent.id,
      fill(words.pane.pod, { name: agent.name, status }),
      isHeld,
    )
    const mark = <Text color={colorOf(agent, now)}>{markOf(marks, agent, now)}</Text>
    const under = (
      <Text dimColor wrap="truncate-end">
        {isQuiet(agent, now)
          ? status
          : activityText(agent) || detailsOf(agent, now, POD_CELLS, false)}
      </Text>
    )

    return (
      <Box flexDirection="column" width={POD_CELLS}>
        {image}
        <Button {...button}>
          {mark} {oneLine(agent.name, POD_CELLS - 5)}
        </Button>
        {under}
      </Box>
    )
  }

  const row = (agent: ConsoleAgent) => {
    // The terminal writes `1: ` before a row with a hotkey, then the mark.
    const lead = 5
    const name = oneLine(agent.name, Math.max(12, columns - lead))
    const dim = detailsOf(agent, now, columns - lead - name.length, true)
    const activity = activityText(agent)

    return (
      <Box flexDirection="column">
        {/* One Button a row: the whole row is one press. */}
        <Button {...buttonOf(agent)}>
          <Text color={colorOf(agent, now)}>{markOf(marks, agent, now)}</Text> {name}
          <Text dimColor>
            {dim === '' ? '' : ` ${dim}`}
            {seen.mainAgentId === agent.id ? ' ◄' : ''}
          </Text>
        </Button>
        {activity !== '' && (
          <Box paddingLeft={lead}>
            <Text dimColor wrap="truncate-end">
              {activity}
            </Text>
          </Box>
        )}
      </Box>
    )
  }

  const sections = sectionsOf(agents, now)
  const flows = flowLines(agents)
  // At work first, then the latest done; what failed or was stopped hangs last.
  const inPods = [words.roster.sectionActive, words.roster.sectionDone]
    .flatMap(title => sections.filter(section => section.title === title))
    .flatMap(section =>
      section.title === words.roster.sectionDone
        ? [...section.agents].sort((a, b) => (b.endedAt ?? b.lastAt) - (a.endedAt ?? a.lastAt))
        : section.agents,
    )
    .concat(
      sections
        .filter(({ title }) => title !== words.roster.sectionActive && title !== words.roster.sectionDone)
        .flatMap(section => section.agents),
    )
    .slice(0, most)
  const inRow = Math.min(HOSES, Math.max(1, Math.floor((columns + 1) / (POD_CELLS + 1))))
  // The robot is with whoever was done last.
  const latest = inPods
    .filter(agent => agent.status === 'completed')
    .sort((a, b) => (b.endedAt ?? b.lastAt) - (a.endedAt ?? a.lastAt))[0]
  const hoseOf = (agent: ConsoleAgent): Hose => {
    const kind = podKindOf(agent, now)

    return kind === 'on' ? 'lit' : kind === 'off' ? 'none' : 'dark'
  }
  const isBusy = agents.some(agent => podKindOf(agent, now) === 'on')

  const hallOf = (hall: NonNullable<PodPictures['hall']>) => {
    const active = inPods.filter(agent => isActive(agent) && !isLost(agent, now))
    // The latest done has the last large place, beside those at work.
    const front = inPods
      .filter(agent => agent !== latest)
      .slice(0, hall.inFront - (latest === undefined ? 0 : 1))
      .concat(latest ?? [])
    const inOrder = active.length === 0 && latest !== undefined ? [latest, ...front.slice(0, -1)] : front
    const others = inPods.filter(agent => !front.includes(agent))
    const rows = [inOrder]

    for (let at = 0; at < others.length; at += hall.inRow) {
      rows.push(others.slice(at, at + hall.inRow))
    }

    return (
      <Box flexDirection="column" paddingTop={1}>
        {hall.over(
          Array.from({ length: hall.inFront }, (_, at) => {
            const agent = inOrder[at]

            return agent === undefined ? 'none' : hoseOf(agent)
          }),
          isBusy,
        )}
        {rows.map((agentsInRow, at) => {
          const width = at === 0 ? hall.front : hall.small

          return (
            <Box alignItems="flex-start">
              {agentsInRow.map(agent => {
                const status = statusText(agent, now)

                return (
                  <Box flexShrink={0}>
                    <Button
                      key={`open:${agent.id}`}
                      plain
                      label={fill(words.pane.pod, { name: agent.name, status })}
                      onPress={press.open(agent)}
                    >
                      {hall.hang(
                        agent,
                        podKindOf(agent, now),
                        isQuiet(agent, now)
                          ? status
                          : activityText(agent) || detailsOf(agent, now, POD_CELLS, false),
                        agent === latest,
                        width,
                      )}
                    </Button>
                  </Box>
                )
              })}
              {Array.from(
                { length: (at === 0 ? hall.inFront : hall.inRow) - agentsInRow.length },
                () => <Box flexShrink={0}>{hall.rail(width)}</Box>,
              )}
            </Box>
          )
        })}
      </Box>
    )
  }
  const done = agents.filter(agent => agent.status === 'completed').length
  const cells = Math.min(40, columns - 12)
  const filled = Math.round((cells * done) / Math.max(1, agents.length))

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" columnGap={1} paddingRight={GUTTER}>
        {seen.title ?? <Text weight="semibold">{words.roster.title}</Text>}
        {agents.length > 0 && (
          <Button
            key="look"
            hotkey="v"
            label={pod === undefined ? words.pods.title : words.pods.list}
            onPress={press.pods(pod === undefined)}
          />
        )}
      </Box>
      {agents.length > 0 && <Text dimColor>{summaryText(agents)}</Text>}
      {agents.length > 0 && seen.title !== undefined && (
        <Text>
          [{'█'.repeat(filled)}
          <Text dimColor>{'░'.repeat(cells - filled)}</Text>] {done}/{agents.length}
        </Text>
      )}
      {flows.map(line => (
        <Text dimColor wrap="truncate-end">
          {line}
        </Text>
      ))}
      <Box {...scrolling(seen.isHeaderFixed)} flexDirection="column" paddingRight={GUTTER}>
        {agents.length === 0 && (
          <Box flexDirection="column" paddingTop={1}>
            <Text>{words.empty.noSubagentsTitle}</Text>
            <Text dimColor>{words.empty.noConversationsBody}</Text>
          </Box>
        )}
        {pod?.hall !== undefined && inPods.length > 0 && hallOf(pod.hall)}
        {pod !== undefined && pod.hall === undefined && (
          // No headings: a pod shows how it is going, and they stand close.
          <Box flexDirection="column" paddingTop={1}>
            {inPods.length > 0 &&
              pod.core(
                inPods.slice(0, inRow).map(hoseOf),
                isBusy,
              )}
            <Box flexWrap="wrap" gap={1}>
              {inPods.map(agent => podCard(agent, pod, agent === latest))}
            </Box>
          </Box>
        )}
        {pod === undefined &&
          sections.map(section => {
            const shown = section.agents.slice(0, Math.max(0, most - index))

            return (
              shown.length > 0 && (
                <Box flexDirection="column" paddingTop={1}>
                  <Text weight="semibold" dimColor>
                    {section.title} {section.agents.length}
                  </Text>
                  {shown.map(row)}
                </Box>
              )
            )
          })}
        {agents.length > most && !isWhole && (
          <Box paddingTop={1}>
            <Button
              key="whole"
              label={fill(words.roster.showAllAgents, { n: agents.length })}
              onPress={press.whole(true)}
            />
          </Box>
        )}
        {agents.length > most && isWhole && (
          <Text dimColor>{fill(words.pane.more, { n: agents.length - most })}</Text>
        )}
        {isWhole && agents.length > LIST_ROWS && (
          <Box paddingTop={1}>
            <Button key="fewer" label={words.roster.showFewer} onPress={press.whole(false)} />
          </Box>
        )}
      </Box>
      {seen.isKeyed && agents.length > 0 && <Text dimColor>{words.pane.keysList}</Text>}
    </Box>
  )
}

/** The desktop app's small seat: a glance, no controls. */
export const glance = (table: Table, agents: readonly ConsoleAgent[]) => {
  const { Box, Text } = table

  return (
    <Box flexDirection="column">
      <Text weight="semibold">{words.roster.title}</Text>
      <Text dimColor>
        {agents.length === 0 ? words.empty.noSubagentsTitle : summaryText(agents)}
      </Text>
    </Box>
  )
}

/** The list where nothing can draw a pane: a few lines of text. */
export const listAsText = (
  agents: readonly ConsoleAgent[],
  now: number,
): string => {
  if (agents.length === 0) {
    return `${words.empty.noSubagentsTitle}. ${words.empty.noConversationsBody}`
  }
  const lines = agents.slice(0, LIST_ROWS).map(agent => {
    const activity = activityText(agent)

    return `- ${agent.name}: ${detailsOf(agent, now, 80, false)}${activity === '' ? '' : ` (${activity})`}`
  })

  if (agents.length > LIST_ROWS) {
    lines.push(`- ${fill(words.pane.more, { n: agents.length - LIST_ROWS })}`)
  }

  return [summaryText(agents), '', ...lines].join('\n')
}

// ---------------------------------------------------------------------------
// One agent's workflow.
// ---------------------------------------------------------------------------

export type DetailPresses = {
  back: Press
  turn: (page: number) => Press
  toReport: (page: number) => Press
  toggle: (stepId: string) => Press
  explain: Press
  openChild: (agentId: string) => Press
  showInMain: Press
}

/** Tools whose answer says little until it is asked for. */
const SILENT = new Set([
  'Read',
  'ReadRange',
  'ReadImage',
  'Write',
  'Edit',
  'NotebookEdit',
  'Skill',
  'ToolSearch',
  'TodoWrite',
])

const cutNote = (table: Table, cut: number | undefined) =>
  cut !== undefined &&
  cut > 0 && <table.Text dimColor>{fill(words.pane.clipped, { n: cut })}</table.Text>

/** A Markdown text, and under it how much of it was left out. */
const prose = (table: Table, row: { text: string; cut?: number }, isDim = false) => {
  const { Box, Markdown } = table

  return (
    <Box flexDirection="column">
      <Markdown text={row.text} {...(isDim ? { dimColor: true } : {})} />
      {cutNote(table, row.cut)}
    </Box>
  )
}

const titled = (
  table: Table,
  title: string,
  color: ThemeKey,
  body: RenderElement,
  key?: string,
) => {
  const { Box, Text } = table

  return (
    <Box
      {...(key === undefined ? {} : { key })}
      flexDirection="column"
      borderStyle="round"
      borderColor={color}
      paddingX={1}
    >
      <Text weight="semibold" color={color}>
        {title}
      </Text>
      {body}
    </Box>
  )
}

/** A call the log never answered did not succeed: it was cut off. */
const stepColor = (row: Extract<ConsoleRow, { kind: 'tool' }>): ThemeKey =>
  row.isError ? 'error' : row.isRunning ? 'claude' : row.got === undefined ? 'warning' : 'success'

const sentTitle = (say: string, sent: ConsoleSent): string =>
  sent.isDiff === true
    ? words.block.changedTitle
    : sent.language !== undefined
      ? words.block.toolCommand
      : say === 'Write'
        ? words.block.savedTitle
        : words.block.toolSent

const toolRow = (
  table: Table,
  marks: Marks,
  row: Extract<ConsoleRow, { kind: 'tool' }>,
  press: DetailPresses,
) => {
  const { Box, Text, Button, Code } = table
  const { block } = words
  const got = row.got ?? ''
  const isBare = !row.isOpen && !row.isError && SILENT.has(row.call.say)
  const sent = row.sent
  const notes = [
    row.moreLines > 0 ? count(block.moreLines_one, block.moreLines_other, row.moreLines) : '',
    row.moreChars > 0 ? fill(words.pane.clipped, { n: row.moreChars }) : '',
    row.isSpilled ? block.toolSavedToDisk : '',
  ].filter(note => note !== '')
  const childId = row.childId

  return (
    <Box flexDirection="column">
      <Button key={`step:${row.id}`} plain onPress={press.toggle(row.id)}>
        <Text color={stepColor(row)}>
          {marks.step}
        </Text>{' '}
        {sentence(row.call, row.isRunning)}
        <Text dimColor>
          {row.isError ? ` · ${block.toolFailed}` : ''}
          {row.durationMs !== undefined && row.durationMs >= 1000
            ? ` · ${duration(row.durationMs)}`
            : ''}{' '}
          {row.isOpen ? marks.open : marks.closed}
        </Text>
      </Button>
      <Box flexDirection="column" paddingLeft={2}>
        {row.isOpen && sent !== undefined && sent.text !== '' && (
          <Box flexDirection="column">
            <Text dimColor>{sentTitle(row.call.say, sent)}</Text>
            <Code
              source={sent.text}
              {...(sent.language === undefined ? {} : { language: sent.language })}
              {...(sent.path === undefined ? {} : { path: sent.path })}
              {...(sent.isDiff === true ? { format: 'diff' as const } : {})}
            />
            {cutNote(table, sent.cut)}
          </Box>
        )}
        {row.isOpen && !row.isRunning && <Text dimColor>{block.toolGotBack}</Text>}
        {row.isOpen && !row.isRunning && got.trim() === '' && (
          <Text dimColor italic>
            {row.images > 0 ? block.image : block.toolNoOutput}
          </Text>
        )}
        {!isBare && got.trim() !== '' && (
          <Text {...(row.isError ? { color: 'error' as const } : { dimColor: !row.isOpen })}>
            {got}
          </Text>
        )}
        {!isBare && notes.length > 0 && <Text dimColor>{notes.join(' · ')}</Text>}
        {childId !== undefined && (
          <Button
            key={`child:${row.id}`}
            label={`${words.agent.openAgent} ›`}
            onPress={press.openChild(childId)}
          />
        )}
      </Box>
    </Box>
  )
}

const rowView = (
  table: Table,
  marks: Marks,
  row: ConsoleRow,
  press: DetailPresses,
) => {
  const { Box, Text, Button, Markdown } = table
  const { block } = words

  switch (row.kind) {
    case 'prompt':
      return row.isPart ? (
        prose(table, row)
      ) : (
        titled(
          table,
          row.role === 'user'
            ? block.userPrompt
            : row.role === 'later'
              ? block.followUpTitle
              : block.promptTitle,
          'suggestion',
          <Box flexDirection="column">
            {prose(table, row)}
            {(row.isFolded || row.isOpen) && (
              <Button
                key={`step:${row.id}`}
                label={row.isFolded ? block.promptShowAll : words.app.showLess}
                onPress={press.toggle(row.id)}
              />
            )}
          </Box>,
        )
      )
    case 'note':
      return titled(
        table,
        row.sort === 'notice' || row.name === ''
          ? block.noticeTitle
          : fill(row.sort === 'report' ? block.mailReport : block.mailMessage, { name: row.name }),
        'suggestion',
        <Markdown text={row.text} />,
      )
    case 'thinking':
      return row.isPart ? (
        prose(table, row, true)
      ) : (
        <Box flexDirection="column">
          <Text dimColor italic>
            {marks.thought}{' '}
            {row.durationMs >= 1000
              ? fill(block.thinkingFor, { duration: duration(row.durationMs) })
              : block.thinkingBrief}
          </Text>
          {row.text !== '' && <Box paddingLeft={2}>{prose(table, row, true)}</Box>}
        </Box>
      )
    case 'text':
      return prose(table, row)
    case 'report':
      return row.isPart
        ? prose(table, row)
        : titled(table, block.reportTitle, 'success', prose(table, row), 'report')
    case 'error':
      return row.isStop ? (
        <Text color="warning">
          {marks.status.stopped} {block.interrupted}
        </Text>
      ) : (
        titled(table, block.errorTitle, 'error', <Text>{row.text}</Text>)
      )
    case 'tool':
      return toolRow(table, marks, row, press)
  }
}

const SETTINGS = `{
  "showThinkingSummaries": true,
  "env": { "CLAUDE_CODE_FORWARD_SUBAGENT_TEXT": "1" }
}`

/** A row whose Markdown may hold tables, with each of them fitted to the pane. */
const fitted = (row: ConsoleRow, columns: number | undefined): ConsoleRow =>
  columns === undefined || row.kind === 'tool' || row.kind === 'error'
    ? row
    : { ...row, text: fitTables(row.text, Math.max(20, columns - GUTTER - FRAME)) }

/** Said once a page: why the thoughts are not here, and how to get them. */
const thinkingNote = (
  table: Table,
  isSome: boolean,
  isExplained: boolean,
  settingsFolder: string,
  explain: Press,
) => {
  const { Box, Text, Button, Code } = table
  const { block } = words

  return (
    <Box flexDirection="column">
      <Text dimColor>{isSome ? block.thinkingBannerSome : block.thinkingBannerAll}</Text>
      <Button
        key="explain"
        plain
        dimColor
        label={isExplained ? words.app.showLess : `${block.thinkingHow} ›`}
        onPress={explain}
      />
      {isExplained && (
        <Box flexDirection="column" paddingLeft={2}>
          <Text>
            {fill(block.thinkingHowSteps, { file: 'settings.json', folder: settingsFolder })}
          </Text>
          <Code source={SETTINGS} language="json" />
          <Text dimColor>{fill(block.thinkingHowEnv, { env: 'env' })}</Text>
          <Text dimColor>{block.thinkingHowNote}</Text>
          <Text dimColor>{words.pane.thinkingAsk}</Text>
        </Box>
      )}
    </Box>
  )
}

export const goneScreen = (table: Table, back: Press) => {
  const { Box, Text, Button } = table

  return (
    <Box flexDirection="column" gap={1}>
      <Button key="back" hotkey="b" autoFocus label={`‹ ${words.app.backToAll}`} onPress={back} />
      <Text dimColor>{words.pane.gone}</Text>
    </Box>
  )
}

export const detailScreen = (
  table: Table,
  marks: Marks,
  seen: {
    agent: ConsoleAgent
    parentName: string | undefined
    page: ConsolePage
    now: number
    isExplained: boolean
    isKeyed: boolean
    /** Where the person's own settings are, as their computer writes it. */
    settingsFolder: string
    /** The header stays put while the steps scroll; else the whole tree scrolls. */
    isHeaderFixed: boolean
    /** The pane's width, where tables have to be fitted to it by hand. */
    tableColumns: number | undefined
  },
  press: DetailPresses,
) => {
  const { Box, Text, Button, Progress } = table
  const { agent, page, now } = seen
  const { block } = words
  const ready = page.state === 'ready' && page.agentId === agent.id ? page : undefined
  const isUnreadable = page.state === 'unreadable' && page.agentId === agent.id
  const activity = activityText(agent)
  const isLast = ready !== undefined && ready.page === ready.pages - 1
  const reportPage = ready?.reportPage
  const from = [
    agent.flow === undefined ? '' : fill(words.roster.flowGroup, { name: agent.flow }),
    agent.phase ?? '',
    seen.parentName === undefined ? '' : fill(words.roster.startedBy, { name: seen.parentName }),
  ].filter(part => part !== '')

  const pager = (place: 'top' | 'bottom') =>
    ready !== undefined &&
    ready.pages > 1 && (
      <Box columnGap={1} flexWrap="wrap" alignItems="center">
        {ready.page > 0 && (
          <Button
            key={`older:${place}`}
            {...(place === 'top' ? { hotkey: 'p' } : {})}
            label={`‹ ${words.pane.older}`}
            onPress={press.turn(ready.page - 1)}
          />
        )}
        <Text dimColor>{fill(words.pane.page, { page: ready.page + 1, pages: ready.pages })}</Text>
        {!isLast && (
          <Button
            key={`newer:${place}`}
            {...(place === 'top' ? { hotkey: 'n' } : {})}
            label={`${words.pane.newer} ›`}
            onPress={press.turn(ready.page + 1)}
          />
        )}
      </Box>
    )

  // Something moves on the screen only while something moves in the log.
  const rightNow =
    activity !== '' &&
    (agent.status === 'running' || agent.status === 'waiting' ? (
      // The time of this step, not of the whole work, which the line above says.
      <Progress label={activity} valueText={duration(Math.max(0, now - agent.lastAt))} />
    ) : (
      <Text dimColor>{activity}</Text>
    ))

  return (
    <Box flexDirection="column">
      {/* The header: written first, so no cut of the texts takes it. */}
      <Box flexDirection="column">
        <Box justifyContent="space-between" columnGap={1} flexWrap="wrap">
          <Button
            key="back"
            hotkey="b"
            autoFocus
            label={`‹ ${words.app.backToAll}`}
            onPress={press.back}
          />
          {agent.isListed && (
            <Button
              key="view"
              plain
              dimColor
              label={words.pane.showInMain}
              onPress={press.showInMain}
            />
          )}
        </Box>
        <Text weight="semibold">
          <Text color={colorOf(agent, now)}>{markOf(marks, agent, now)}</Text> {agent.name}
        </Text>
        <Text dimColor>
          {[
            statusText(agent, now),
            took(agent, now),
            ready === undefined || ready.steps === 0
              ? ''
              : count(words.facts.stepsValue_one, words.facts.stepsValue_other, ready.steps),
            agent.tokens > 0 ? fill(words.pane.tokens, { n: compact(agent.tokens) }) : '',
            agent.type,
            agent.model === undefined ? '' : modelName(agent.model),
          ]
            .filter(part => part !== '')
            .join(' · ')}
        </Text>
        {from.length > 0 && <Text dimColor>{from.join(' · ')}</Text>}
        {/* The step that failed says it itself, on the page it stands on. */}
        {agent.error !== undefined && ready?.rows.some(row => row.kind === 'error') !== true && (
          <Text color="error">{agent.error}</Text>
        )}
        {rightNow}
        {pager('top')}
        {reportPage !== undefined && (
          <Button
            key="jump"
            hotkey="r"
            label={words.agent.jumpToReport}
            onPress={press.toReport(reportPage)}
          />
        )}
        {seen.isKeyed && (
          // Only keys that do something here: any other goes to the prompt.
          <Text dimColor>
            {[
              words.pane.keysBack,
              ready !== undefined && ready.pages > 1 ? words.pane.keysPage : '',
              reportPage === undefined ? '' : words.pane.keysReport,
              words.pane.keysScroll,
            ]
              .filter(part => part !== '')
              .join(' · ')}
          </Text>
        )}
      </Box>
      {/* The body: the one Box that scrolls where the header stays put. Else
          the whole tree scrolls, so the pager is written again at its foot. */}
      <Box
        {...scrolling(seen.isHeaderFixed)}
        flexDirection="column"
        gap={1}
        paddingRight={GUTTER}
      >
        {!agent.hasLog && <Text dimColor>{words.statusHelp.noLog}</Text>}
        {isUnreadable && (
          <Box flexDirection="column">
            <Text color="warning">{words.error.logUnreadableTitle}</Text>
            <Text dimColor>{words.error.logUnreadableBody}</Text>
          </Box>
        )}
        {agent.hasLog && !isUnreadable && ready === undefined && (
          <Text dimColor>{words.loading.log}</Text>
        )}
        {ready?.isCut === true && <Text dimColor>{words.error.tooBig}</Text>}
        {(ready?.thinking === 'none' || ready?.thinking === 'some') &&
          thinkingNote(
            table,
            ready.thinking === 'some',
            seen.isExplained,
            seen.settingsFolder,
            press.explain,
          )}
        {ready !== undefined && ready.rows.length === 0 && (
          <Text dimColor>{words.empty.notStartedBody}</Text>
        )}
        {ready?.rows.map(row => rowView(table, marks, fitted(row, seen.tableColumns), press))}
        {isLast && activity !== '' && !seen.isHeaderFixed && (
          <Text>
            <Text weight="semibold">{block.liveTitle}:</Text> {activity}
          </Text>
        )}
        {isLast && activity !== '' && reportPage === undefined && (
          <Text dimColor>{words.agent.noReportYet}</Text>
        )}
        {isLast && ready !== undefined && ready.hidden > 0 && (
          <Text dimColor>
            {count(block.systemHidden_one, block.systemHidden_other, ready.hidden)}
          </Text>
        )}
        {pager('bottom')}
      </Box>
    </Box>
  )
}
