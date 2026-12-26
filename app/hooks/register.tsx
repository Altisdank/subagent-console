// Subagent Console: a pane beside the chat with every subagent of the session,
// and one press further in, all that one of them was asked, thought, did and
// answered.
//
//   strings.ts  the words
//   text.ts     cleaning and cutting text
//   files.ts    the session's log files, through `$.fs`
//   roster.ts   which subagents there are and how each stands
//   steps.ts    one log as the steps of a page
//   draw.tsx    the two screens
//   pods.ts     the picture of one agent's pod; core.ts Claude above them and the
//               robot; podcells.ts the same for a terminal; scene.ts the hall
//               of the desktop app
//   staff.ts    the name and the job each one has in it
//   crt.tsx     the dark look: warm in the app, green on black in a terminal
//   register.tsx (this file)  the command, the tool, the clock and the presses
//
// It only reads. It hooks nothing of Claude's own work: no model request, no
// conversation row and no tool call but its own `open_pane` passes through here.
import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput, RenderSurface } from 'claude-code'

import type { ConsoleAgent, ConsolePage, ConsoleView } from '../types'
import {
  MARKS,
  PLAIN_MARKS,
  detailScreen,
  glance,
  goneScreen,
  hoseOf,
  listAsText,
  listScreen,
  pickedCard,
  exitOf,
  podKindOf,
  podOrder,
  statusText,
} from './draw'
import type { PodPictures, Press, Table } from './draw'
import { readNewLines, tailOf } from './files'
import type { Tail } from './files'
import { CORE_HEIGHT, ROBOT, coreSvg, coreWidth } from './core'
import { BLACK, PAPER, crt } from './crt'
import { CORE_ROWS, POD_COLUMNS, POD_ROWS, coreCells, coreColumns, podCells } from './podcells'
import { exitSvg } from './exit'
import { POD_HEIGHT, POD_WIDTH, personOf, podSvg } from './pods'
import { isActive, lookAgain, newRoster, pathOf } from './roster'
import { faceSvg, middleTile, passing, podTile, sceneFor, shaftOf } from './scene'
import type { Place } from './scene'
import { staffOf } from './staff'
import { addLines, newStory, pagesOf } from './steps'
import type { Story } from './steps'
import { words } from './strings'
import { oneLine } from './text'

const PANE = 'console'
const POLL_MS = 2000
/** With nobody at work the ages are drawn anew every half minute. */
const IDLE_TICKS = 15
/** Opened agents kept in memory; an older one is read again when asked for. */
const STORIES = 6
/** The width from which a terminal docks a pane beside the chat. */
const DOCK_COLUMNS = 110
/** With fewer rows than this a header that stays put would leave no room to read. */
const ROOMY_ROWS = 18
/** Room round the screen of the desktop app, in cells. */
const EDGE = 2
/** The last steps the card under the pods shows. */
const CARD_STEPS = 12
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

// ---------------------------------------------------------------------------
// State. The tags decline what an earlier version of this file stored, which
// outlives a hot reload: change a tag when its value's fields change.
//
// It holds what the screens draw and no more: the list, and per surface the
// one page it shows. Whole logs stay in this module's memory.
//
// `memberOf(family, { requestId: id })` names one member. It is written out at
// each call: `claude plugin validate` reads `read` and `update` off the source.
// ---------------------------------------------------------------------------

const LIST: ConsoleView = { screen: 'list', isWhole: false, isPods: false }
const EMPTY: ConsolePage = { state: 'empty' }

const agentsHere = atom({ plugin: 'subagent-console', key: 'agents' } as const, [], {
  shape: 'agents-1',
})
const pageOf = atom({ plugin: 'subagent-console', key: 'page' } as const, EMPTY, {
  shape: 'page-2',
})
const viewOf = atom({ plugin: 'subagent-console', key: 'view' } as const, LIST, {
  shape: 'view-3',
})

// ---------------------------------------------------------------------------
// This module's memory. Lost at a hot reload; the files fill it again.
// ---------------------------------------------------------------------------

type OpenStory = { path: string; tail: Tail; story: Story; reading?: Promise<void> }

let roster = newRoster('')
let stories = new Map<string, OpenStory>()
let looking: Promise<void> | undefined
let timer: { cancel: () => void } | undefined
let isWindows = false
let ticks = 0

/** Looks at the files and publishes the list. Calls meanwhile share one look. */
function refresh($: EngineInterface): Promise<void> {
  looking ??= lookAndPublish($).finally(() => {
    looking = undefined
  })

  return looking
}

async function lookAndPublish($: EngineInterface): Promise<void> {
  const info = await $.session.info()

  isWindows = info.platform === 'windows'
  // `/clear` starts another conversation in the same process.
  if (info.transcriptPath !== roster.transcriptPath) {
    roster = newRoster(info.transcriptPath)
    stories = new Map()
  }
  const agents = await lookAgain($, roster)

  // A write redraws every reader: only when something changed.
  if (JSON.stringify(agents) !== JSON.stringify(await read($, agentsHere))) {
    await update($, agentsHere, () => agents)
  }
}

async function readStory($: EngineInterface, open: OpenStory): Promise<void> {
  const { lines, isNew } = await readNewLines($, open.tail)

  if (isNew) {
    open.story = newStory()
  }
  addLines(open.story, lines)
}

/** One agent's workflow with everything its log holds now; absent without a log. */
async function storyOf($: EngineInterface, agentId: string): Promise<OpenStory | undefined> {
  const path = pathOf(roster, agentId)

  if (path === undefined) {
    return undefined
  }
  let open = stories.get(agentId)

  if (open === undefined || open.path !== path) {
    open = { path, tail: tailOf(path), story: newStory() }
  }
  // Last used, last out.
  stories.delete(agentId)
  stories.set(agentId, open)
  for (const old of stories.keys()) {
    if (stories.size <= STORIES) {
      break
    }
    stories.delete(old)
  }
  const mine = open

  // Two surfaces on one agent share a read: the same lines are added once.
  mine.reading ??= readStory($, mine).finally(() => {
    delete mine.reading
  })
  await mine.reading

  return mine
}

/** Whose card stands under the pods: the one pressed, else the first at work. */
function pickedOf(
  view: ConsoleView,
  agents: readonly ConsoleAgent[],
  now: number,
): ConsoleAgent | undefined {
  const pickedId = view.screen === 'list' ? view.pickedId : undefined

  return agents.find(one => one.id === pickedId) ?? podOrder(agents, now)[0]
}

async function pageFor($: EngineInterface, view: ConsoleView): Promise<ConsolePage> {
  const agents = await read($, agentsHere)
  const isCard = view.screen === 'list'
  const agentId = isCard ? pickedOf(view, agents, await $.clock.now())?.id : view.agentId

  if (agentId === undefined) {
    return EMPTY
  }
  const agent = agents.find(one => one.id === agentId)
  let open: OpenStory | undefined

  try {
    open = await storyOf($, agentId)
  } catch {
    return { state: 'unreadable', agentId }
  }
  if (open === undefined) {
    return EMPTY
  }
  const { story, tail } = open
  const { pages, steps, reportPage } = pagesOf(
    story,
    new Set(isCard ? [] : view.opened),
    {
      // Gone quiet is not over: its last call may still be running.
      isOver: agent !== undefined && !isActive(agent) && agent.status !== 'stalled',
      isDone: agent?.status === 'completed',
    },
    (callId, childId) =>
      agents.find(one => one.id === childId || (callId !== '' && one.toolUseId === callId))?.id,
  )
  if (isCard) {
    const rows = pages.flat()
    const task = rows.find(row => row.kind === 'prompt' && row.role === 'task')

    return {
      state: 'card',
      agentId,
      task: task?.kind === 'prompt' ? oneLine(task.text, 400) : '',
      rows: rows
        .filter(row => row.kind === 'tool' || (row.kind !== 'prompt' && row.kind !== 'thinking' && !('isPart' in row)))
        .slice(-CARD_STEPS)
        .reverse()
        .map(row =>
          row.kind === 'tool' ? { ...row, got: '' } : { ...row, text: oneLine(row.text, 300) },
        ),
      tools: story.steps.filter(step => step.kind === 'tool').length,
    }
  }
  const page = view.page === 'last' ? pages.length - 1 : Math.min(view.page, pages.length - 1)

  return {
    state: 'ready',
    agentId,
    page,
    pages: pages.length,
    rows: pages[page] ?? [],
    steps,
    hidden: story.hidden,
    thinking:
      story.thoughtsWithout === 0
        ? story.thoughtsWithText === 0
          ? 'untold'
          : 'all'
        : story.thoughtsWithText === 0
          ? 'none'
          : 'some',
    isCut: tail.isCut,
    ...(reportPage === undefined ? {} : { reportPage }),
  }
}

/** Writes the page a surface shows, unless the person has moved on meanwhile. */
async function publishPage($: EngineInterface, surface: RenderSurface): Promise<void> {
  const view = await read($, memberOf(viewOf, { requestId: surface }))

  if (view.screen === 'list' && !(view.isPods && surface === 'desktop')) {
    return
  }
  const page = await pageFor($, view)
  const now = await read($, memberOf(viewOf, { requestId: surface }))

  if (JSON.stringify(now) !== JSON.stringify(view)) {
    return
  }
  const shown = await read($, memberOf(pageOf, { requestId: surface }))

  if (JSON.stringify(shown) !== JSON.stringify(page)) {
    await update($, memberOf(pageOf, { requestId: surface }), () => page)
  }
}

/** Shows a surface another screen, and reads what that screen needs. */
async function go($: EngineInterface, surface: RenderSurface, view: ConsoleView): Promise<void> {
  await update($, memberOf(viewOf, { requestId: surface }), () => view)
  await publishPage($, surface)
}

/**
 * Brings a place in the pane into view. A nicety, never a condition: a surface
 * may refuse it, so neither outcome may fail the press that asked.
 */
function scrollTo(
  $: EngineInterface,
  to: 'start' | 'end' | { key: string },
  block: 'start' | 'nearest' = 'start',
): Promise<void> {
  return $.ui.scroll({ in: PANE, to, block }).then(
    () => undefined,
    () => undefined,
  )
}

/**
 * Moves the pane's focus ring onto one of its Buttons, by `key`: after a change
 * of screen the ring would stand on nothing. Refused while the pane does not
 * hold the keys, which is fine: nothing to move then.
 */
function focusOn($: EngineInterface, key: string): Promise<void> {
  return $.ui.focus({ requestId: PANE, key }).then(
    () => undefined,
    () => undefined,
  )
}

// ---------------------------------------------------------------------------
// The clock: every two seconds while the pane is open, and not at all else.
// ---------------------------------------------------------------------------

async function tick($: EngineInterface): Promise<void> {
  const pane = (await $.ui.panes()).find(one => one.id === PANE)

  if (pane === undefined) {
    timer?.cancel()
    timer = undefined

    return
  }
  if (!pane.isPlaced) {
    // Open but drawn nowhere yet: a surface may still attach.
    return
  }
  await refresh($)
  for (const surface of SURFACES) {
    await publishPage($, surface)
  }
  ticks += 1
  // Ages and times move without any value changing: by the second while someone
  // works, and now and then when all are done.
  if (ticks % IDLE_TICKS === 0 || (await read($, agentsHere)).some(isActive)) {
    $.ui.invalidate('ui.render')
  }
}

function keepLooking($: EngineInterface): void {
  let isBusy = false

  timer ??= $.clock.every(POLL_MS, () => {
    if (isBusy) {
      return
    }
    isBusy = true
    tick($)
      // The session is ending, or a file moved: the next tick looks again.
      .catch(() => undefined)
      .finally(() => {
        isBusy = false
      })
  })
}

// ---------------------------------------------------------------------------
// The pane: reads state and draws; every write is in a handler of a press.
// ---------------------------------------------------------------------------

/** Pictures already made: there are few, and they are drawn every two seconds. */
const pictures = new Map<string, string>()

function once(key: string, make: () => string): string {
  const picture = pictures.get(key) ?? make()

  pictures.set(key, picture)

  return picture
}

/** How this surface draws the pods: as vector pictures, or in a terminal's cells. */
function podsOf($: EngineInterface, e: RenderInput<'Pane'>): PodPictures {
  if (e.surface === 'terminal') {
    const { Raster } = $.ui.resolve(e)

    return {
      pod: (kind, agentId, _, exit) => (
        <Raster
          key={`pod:${agentId}`}
          columns={POD_COLUMNS}
          rows={POD_ROWS}
          cells={podCells(kind, personOf(agentId), exit)}
        />
      ),
      core: (hoses, isBusy) => (
        <Raster
          key="core"
          columns={coreColumns(hoses.length)}
          rows={CORE_ROWS}
          cells={coreCells(hoses, isBusy)}
        />
      ),
    }
  }
  const { Box, Svg } = $.ui.resolve(e)

  return {
    pod: (kind, agentId, alt, exit) => {
      const who = personOf(agentId)

      return (
        <Svg
          source={once(`${kind}${who}${exit}`, () => podSvg(kind, who, { robot: exit === 'now' ? exitSvg(who, 270) : '', exit }))}
          alt={alt}
          width={POD_WIDTH}
          height={POD_HEIGHT}
        />
      )
    },
    core: (hoses, isBusy) => (
      <Svg
        source={once(`${hoses.join()}${isBusy}`, () => coreSvg(hoses, isBusy))}
        alt={words.pane.core}
        width={coreWidth(hoses.length)}
        height={CORE_HEIGHT}
      />
    ),
  }
}

/** The pane is dark on the two surfaces where every color in it is ours to set. */
async function drawPane($: EngineInterface, e: RenderInput<'Pane'>, canHoldHeader: boolean) {
  const { Box } = $.ui.resolve(e)
  const isDark = e.surface === 'desktop' || e.surface === 'terminal'
  const screen = await screenOf($, e, canHoldHeader)

  return isDark && e.props.placement !== 'widget' ? (
    <Box
      flexDirection="column"
      backgroundColor={e.surface === 'desktop' ? PAPER : BLACK}
      {...(e.surface === 'desktop' ? { padding: EDGE, minHeight: e.props.scroll.bodyRows } : {})}
    >
      {screen}
    </Box>
  ) : (
    screen
  )
}

/** The pods of the desktop app: one hall of tiles, and a card about the one picked. */
async function hallOf(
  $: EngineInterface,
  e: RenderInput<'Pane'>,
  table: Table,
  press: { pick: (agent: ConsoleAgent) => Press; read: (agent: ConsoleAgent) => Press },
): Promise<PodPictures['hall']> {
  if (e.surface !== 'desktop') {
    return undefined
  }
  const { Box, Button, Svg } = $.ui.resolve(e)
  const now = await $.clock.now()
  const view = await read($, memberOf(viewOf, { requestId: e.surface }))
  const page = await read($, memberOf(pageOf, { requestId: e.surface }))
  const everybody = await read($, agentsHere)
  const picked = pickedOf(view, everybody, now)
  const staff = staffOf(everybody)
  const nobody = { name: '', job: '' }
  const columns = e.props.bodyColumns - EDGE * 2

  return inOrder => {
    const scene = sceneFor(columns, inOrder.length)
    const isBusy = inOrder.some(isActive)
    const hoses = inOrder.map((agent, at) => ({ place: scene.places[at] as Place, hose: hoseOf(agent, now) }))
    const hosesKey = hoses.map(({ hose }) => hose).join()
    const leaving = inOrder.flatMap((agent, at) =>
      exitOf(agent, now) === 'now' ? [{ place: scene.places[at] as Place, who: personOf(agent.id) }] : [],
    )
    const shared = `${scene.side}/${scene.rows}/${scene.tileWidth}/${isBusy}/${hosesKey}`

    const tile = (column: number, row: number) => {
      const at = scene.places.findIndex(place => place.column === column && place.row === row)
      const agent = inOrder[at]
      const who = agent === undefined ? nobody : (staff.get(agent.id) ?? nobody)
      const isPicked = agent !== undefined && agent.id === picked?.id
      const kind = agent === undefined ? 'off' : podKindOf(agent, now)
      const exit = agent && exitOf(agent, now)
      const out = passing(leaving, { column, row }).map(one => `${one.place.row}${one.who}`).join()
      const picture = (
        <Svg
          source={once(`${shared}/${column}/${row}/${agent?.id}/${kind}/${who.name}/${isPicked}/${exit}/${out}`, () =>
            podTile(
              scene,
              { column, row },
              agent && {
                kind,
                who: personOf(agent.id),
                sign: [who.name, who.job],
                isPicked,
                robot: isPicked && exit !== 'now' ? ROBOT : '',
                exit,
              },
              hoses,
              isBusy,
              leaving,
            ),
          )}
          alt=""
          width={scene.tileWidth}
          height={scene.tileHeight}
        />
      )

      return agent === undefined ? (
        picture
      ) : (
        <Button
          key={`pick:${agent.id}`}
          plain
          label={`${who.name}, ${who.job}. ${agent.name}: ${statusText(agent, now)}`}
          onPress={press.pick(agent)}
        >
          {picture}
        </Button>
      )
    }
    const half = (from: number) => (
      <Box flexDirection="column">
        {Array.from({ length: scene.rows }, (_, row) => (
          <Box>{Array.from({ length: scene.side }, (__, at) => tile(from + at, row))}</Box>
        ))}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1} paddingTop={0.5}>
        <Box justifyContent="center">
          {half(0)}
          <Box flexDirection="column">
            {shaftOf(scene).map(piece => (
              <Svg
                source={once(`${shared}/shaft${piece[0]}`, () =>
                  middleTile(scene, piece, ['Claude', words.pods.job_lead], hoses, isBusy),
                )}
                alt={piece[0] === 0 ? words.pane.core : ''}
                width={scene.middleWidth}
                height={scene.tileHeight * piece[1]}
              />
            ))}
          </Box>
          {half(scene.side)}
        </Box>
        {picked !== undefined &&
          pickedCard(
            table,
            {
              agent: picked,
              staff: staff.get(picked.id) ?? nobody,
              face: (
                <Svg
                  source={once(`face/${podKindOf(picked, now)}/${personOf(picked.id)}`, () =>
                    faceSvg(podKindOf(picked, now), personOf(picked.id)),
                  )}
                  alt=""
                  width={60}
                  height={60}
                />
              ),
              page,
              now,
              isNarrow: columns < 80,
            },
            press.read(picked),
          )}
      </Box>
    )
  }
}

async function screenOf($: EngineInterface, e: RenderInput<'Pane'>, canHoldHeader: boolean) {
  const isDark = e.surface === 'desktop' || e.surface === 'terminal'
  const table =
    isDark && e.props.placement !== 'widget'
      ? crt($.ui.resolve(e), e.surface === 'desktop')
      : $.ui.resolve(e)
  const agents = await read($, agentsHere)
  const isTerminal = e.surface === 'terminal'
  const isKeyed = isTerminal && e.props.isFocused
  const marks = isTerminal && isWindows ? PLAIN_MARKS : MARKS
  const isHeaderFixed =
    canHoldHeader && isTerminal && e.props.scroll.bodyRows >= ROOMY_ROWS

  if (e.props.placement === 'widget') {
    return glance(table, agents)
  }
  const view = await read($, memberOf(viewOf, { requestId: e.surface }))
  const now = await $.clock.now()

  const openAgent =
    (agent: Pick<ConsoleAgent, 'id' | 'status'>, isLive: boolean): Press =>
    async press => {
      // One at work opens at its newest step and follows it; a finished one
      // opens at the top, where the task it was given stands.
      await go($, press.surface, {
        screen: 'detail',
        agentId: agent.id,
        page: isLive ? 'last' : 0,
        opened: [],
        isExplained: false,
        isWhole: view.isWhole,
        isPods: view.isPods,
      })
      await scrollTo($, isLive ? 'end' : 'start')
      await focusOn($, 'back')
    }

  if (view.screen === 'list') {
    const hall = view.isPods
      ? await hallOf($, e, table, {
          pick: agent => async press => {
            await go($, press.surface, { ...view, pickedId: agent.id })
            // In a low or narrow pane it stands below what is seen.
            await scrollTo($, { key: 'card' }, 'nearest')
          },
          read: agent => openAgent(agent, isActive(agent)),
        })
      : undefined

    return listScreen(
      table,
      marks,
      {
        agents,
        now,
        columns: e.props.bodyColumns,
        isWhole: view.isWhole,
        pod: view.isPods ? { ...podsOf($, e), ...(hall === undefined ? {} : { hall }) } : undefined,
        isKeyed,
        isHeaderFixed,
        mainAgentId: e.props.view.agentId,
      },
      {
        open: agent => openAgent(agent, isActive(agent)),
        whole: isWhole => press => go($, press.surface, { ...view, isWhole }),
        pods: isPods => press => go($, press.surface, { ...view, isPods }),
      },
    )
  }

  const back: Press = async press => {
    await go($, press.surface, {
      screen: 'list',
      isWhole: view.isWhole,
      isPods: view.isPods,
      pickedId: view.agentId,
    })
    await focusOn($, `open:${view.agentId}`)
  }
  const agent = agents.find(one => one.id === view.agentId)

  if (agent === undefined) {
    return goneScreen(table, back)
  }
  const page = await read($, memberOf(pageOf, { requestId: e.surface }))
  const last = page.state === 'ready' ? page.pages - 1 : 0
  const at = (to: number): number | 'last' => (to >= last && isActive(agent) ? 'last' : to)

  return detailScreen(
    table,
    marks,
    {
      agent,
      parentName: agents.find(one => one.id === agent.parentId)?.name,
      page,
      now,
      isExplained: view.isExplained,
      isKeyed,
      settingsFolder: isWindows ? '%USERPROFILE%\\.claude' : '~/.claude',
      isHeaderFixed,
      // The app's letters are a little wider than its cells.
      tableColumns: isTerminal ? e.props.bodyColumns : isDark ? Math.floor(e.props.bodyColumns * 0.82) : undefined,
    },
    {
      back,
      turn: to => async press => {
        await go($, press.surface, { ...view, page: at(to) })
        await scrollTo($, 'start')
      },
      toReport: to => async press => {
        await go($, press.surface, { ...view, page: at(to) })
        await scrollTo($, { key: 'report' })
      },
      toggle: id => press =>
        go($, press.surface, {
          ...view,
          // An unfolded step makes a page longer: stay on the one shown.
          page: page.state === 'ready' ? at(page.page) : view.page,
          opened: view.opened.includes(id)
            ? view.opened.filter(one => one !== id)
            : [...view.opened, id],
        }),
      explain: press => go($, press.surface, { ...view, isExplained: !view.isExplained }),
      openChild: id => {
        const child = agents.find(one => one.id === id)

        return openAgent({ id, status: child?.status ?? 'completed' }, child !== undefined && isActive(child))
      },
      showInMain: async () => {
        // Only a press may ask for it, and a surface may still say no.
        const shown = await $.ui.view({ agentId: agent.id })

        if (shown.deny !== undefined) {
          $.ui.toast(words.pane.cannotShow)
        }
      },
    },
  )
}

// ---------------------------------------------------------------------------
// What Claude Code asks of it.
// ---------------------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command
      .register({
        name: 'subagents',
        description: 'See every subagent and what each one does, thinks and writes',
        argumentHint: '[list|close]',
        // Typed while Claude works, it opens at once: that is when it is wanted.
        immediate: true,
      })
      .catch(() => undefined)
    await $.tool
      .register({
        name: 'open_pane',
        title: 'Subagent Console',
        description:
          'Opens the Subagent Console pane beside the chat, where the person can see every subagent of this session and read its whole workflow live. Changes nothing else. Use it when the person asks to see, watch or follow the subagents.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        searchHint: 'show watch subagents agents workflow pane console',
        isReadOnly: true,
        isDeferred: false,
      })
      .catch(() => undefined)
    // A reload of the plugin finds its pane still open.
    if ((await $.ui.panes().catch(() => [])).some(pane => pane.id === PANE)) {
      keepLooking($)
    }

    return next(e)
  })

  on('command.run', { command: 'subagents' }, async ($, e) => {
    const wish = e.args.trim().toLowerCase()

    if (wish === 'close') {
      await $.ui.close({ id: PANE })

      // For the person alone: the model does not read these rows.
      return { text: words.pane.closed, isTextDisplayOnly: true }
    }
    await refresh($)
    const asText = async () =>
      listAsText(await read($, agentsHere), await $.clock.now())

    if (wish === 'list') {
      return { text: await asText(), isTextDisplayOnly: true }
    }
    // Where the terminal docks no pane beside the chat it squeezes one in above
    // the prompt, a few rows high. Ask for the whole window there, until Esc.
    const { isFullscreen, columns } = e.presentation
    const isTerminal = (await $.session.surfaces())[0] === 'terminal'
    const isTight = isTerminal && (!isFullscreen || columns < DOCK_COLUMNS)
    // `focus` hands the pane the keyboard where the prompt is empty.
    const opened = await $.ui.open({
      id: PANE,
      title: words.roster.title,
      focus: true,
      ...(isTight ? { placement: 'full' as const, closeOnEscape: true as const } : {}),
    })

    keepLooking($)
    if (opened.isPlaced) {
      return { text: words.pane.opened, isTextDisplayOnly: true }
    }
    if (opened.reason.startsWith('no-surface')) {
      // The desktop app connects a moment after the first message. The pane is
      // left open: it shows up when the app is there.
      return { text: `${words.pane.notYet}\n\n${await asText()}`, isTextDisplayOnly: true }
    }

    return { text: `${words.pane.notWideEnough}\n\n${await asText()}`, isTextDisplayOnly: true }
  })

  on('tool.run', { tool: 'mcp__subagent-console__open_pane' }, async $ => {
    await refresh($)
    const agents = await read($, agentsHere)
    const opened = await $.ui.open({ id: PANE, title: words.roster.title })
    const counts = `Subagents in this session: ${agents.length}, at work now: ${agents.filter(isActive).length}.`

    keepLooking($)
    // Claude often calls this without having read the skill: say what comes next.
    const text = opened.isPlaced
      ? `The Subagent Console pane is open beside the chat. ${counts} It shows what the agents thought where Claude Code saved it, and says how to have it saved where not. The person opens the pane again any time by typing /subagents, and the same as a full page in the browser with /subagent-console:open.`
      : opened.reason.startsWith('no-surface')
        ? `Nothing here draws a pane yet. ${counts} It shows up by itself if the app is only starting. If the person does not see it, use the skill subagent-console:subagent-console from its step 2: it shows the same in the browser or as a file.`
        : `The pane is not visible yet: the window is too narrow for a pane nobody asked for by hand. ${counts} Tell the person to type /subagents, which opens it at any width.`

    // The engine takes a text here (or content blocks), and refuses an object.
    return { result: `${text} Answer in the language the person writes in.` }
  }).catch(() => ({
    deny: 'The Subagent Console pane could not be opened. The person can type /subagents.',
  }))

  // The terminal raises `ui.key` for a key pressed in the pane, before the pane
  // handles it: the left arrow goes back, as in a browser. `{}` takes the key.
  on('ui.key', { component: 'Pane', requestId: 'console', key: 'left' }, async ($, e, next) => {
    const view = await read($, memberOf(viewOf, { requestId: 'terminal' }))

    if (view.screen !== 'detail') {
      return next(e)
    }
    const list: ConsoleView = { screen: 'list', isWhole: view.isWhole, isPods: view.isPods }

    await update($, memberOf(viewOf, { requestId: 'terminal' }), () => list)
    await focusOn($, `open:${view.agentId}`)

    return {}
  })

  // An older Claude Code (2.1.333) refuses a whole tree in which one Box scrolls
  // by itself: there all of it scrolls, the header too.
  on('ui.render', { component: 'Pane', requestId: 'console' }, ($, e) =>
    drawPane($, e, true),
  ).catch(($, e) => drawPane($, e, false))
}
