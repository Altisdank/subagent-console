// Subagent Console: a pane beside the chat with every subagent of the session,
// and one press further in, all that one of them was asked, thought, did and
// answered.
//
//   strings.ts  the words, Swedish and English
//   text.ts     cleaning and cutting text
//   files.ts    the session's log files, through `$.fs`
//   roster.ts   which subagents there are and how each stands
//   steps.ts    one log as the steps of a page
//   draw.tsx    the two screens
//   register.tsx (this file)  the command, the tool, the clock and the presses
//
// It only reads. It hooks nothing of Claude's own work: no tool call, no model
// request, no conversation row passes through here.
import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderSurface } from 'claude-code'

import type { ConsoleAgent, ConsolePage, ConsoleView } from '../types'
import { MARKS, PLAIN_MARKS, detailScreen, glance, goneScreen, listAsText, listScreen } from './draw'
import type { Press } from './draw'
import { readNewLines, tailOf } from './files'
import type { Tail } from './files'
import { isActive, lookAgain, newRoster, pathOf } from './roster'
import { addLines, newStory, pagesOf } from './steps'
import type { Story } from './steps'
import { wordsFor } from './strings'
import type { Language } from './strings'

const PANE = 'console'
const POLL_MS = 2000
/** With nobody at work the ages are drawn anew every half minute. */
const IDLE_TICKS = 15
/** Opened agents kept in memory; an older one is read again when asked for. */
const STORIES = 6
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

const LIST: ConsoleView = { screen: 'list', isWhole: false }
const EMPTY: ConsolePage = { state: 'empty' }

const agentsHere = atom({ plugin: 'subagent-console', key: 'agents' } as const, [], {
  shape: 'agents-1',
})
const pageOf = atom({ plugin: 'subagent-console', key: 'page' } as const, EMPTY, {
  shape: 'page-1',
})
const viewOf = atom({ plugin: 'subagent-console', key: 'view' } as const, LIST, {
  shape: 'view-1',
})
const language = atom({ plugin: 'subagent-console', key: 'language' } as const, 'sv')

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

async function pageFor(
  $: EngineInterface,
  view: Extract<ConsoleView, { screen: 'detail' }>,
): Promise<ConsolePage> {
  const { agentId } = view
  const agents = await read($, agentsHere)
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
    new Set(view.opened),
    {
      // Gone quiet is not over: its last call may still be running.
      isOver: agent !== undefined && !isActive(agent) && agent.status !== 'stalled',
      isDone: agent?.status === 'completed',
    },
    (callId, childId) =>
      agents.find(one => one.id === childId || (callId !== '' && one.toolUseId === callId))?.id,
  )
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

  if (view.screen !== 'detail') {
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
function scrollTo($: EngineInterface, to: 'start' | 'end' | { key: string }): Promise<void> {
  return $.ui.scroll({ in: PANE, to, block: 'start' }).then(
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
// The language: what the person last chose in the pane, until the plugin's own
// setting is changed after that.
// ---------------------------------------------------------------------------

type Choice = { chosen: Language; setting: Language }

const choiceOf = (stored: unknown): Partial<Choice> =>
  stored !== null && typeof stored === 'object' ? (stored as Partial<Choice>) : {}

export const register: Register = (on, options) => {
  const setting: Language = options.language === 'en' ? 'en' : 'sv'

  on('session.start', async ($, e, next) => {
    const stored = choiceOf(await $.store.get('language').catch(() => undefined))
    const spoken = stored.setting === setting && stored.chosen !== undefined ? stored.chosen : setting

    await update($, language, () => (spoken === 'en' ? 'en' : 'sv'))
    await $.command
      .register({
        name: 'subagents',
        description:
          spoken === 'en'
            ? 'See every subagent and what each one does, thinks and writes'
            : 'Se alla subagenter och vad var och en gör, tänker och skriver',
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
        searchHint: 'show watch subagents agents workflow pane console visa subagenter',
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
    const words = wordsFor(await read($, language))
    const wish = e.args.trim().toLowerCase()

    if (wish === 'close' || wish === 'stäng') {
      await $.ui.close({ id: PANE })

      // For the person alone: the model does not read these rows.
      return { text: words.pane.closed, isTextDisplayOnly: true }
    }
    await refresh($)
    const asText = async () =>
      listAsText(words, await read($, agentsHere), await $.clock.now())

    if (wish === 'list' || wish === 'lista') {
      return { text: await asText(), isTextDisplayOnly: true }
    }
    // `focus` hands the pane the keyboard where the prompt is empty.
    const opened = await $.ui.open({ id: PANE, title: words.roster.title, focus: true })

    if (opened.isPlaced) {
      keepLooking($)

      return { text: words.pane.opened, isTextDisplayOnly: true }
    }
    if (opened.reason.startsWith('no-surface')) {
      // Nothing here draws a pane. Closed again, so none turns up later unasked.
      await $.ui.close({ id: PANE })

      return { text: `${await asText()}\n\n${words.pane.notDrawn}`, isTextDisplayOnly: true }
    }
    keepLooking($)

    return { text: `${words.pane.notWideEnough}\n\n${await asText()}`, isTextDisplayOnly: true }
  })

  on('tool.run', { tool: 'mcp__subagent-console__open_pane' }, async $ => {
    await refresh($)
    const words = wordsFor(await read($, language))
    const agents = await read($, agentsHere)
    const opened = await $.ui.open({ id: PANE, title: words.roster.title })
    const counts = `${agents.length} subagents in this session, ${agents.filter(isActive).length} at work.`

    if (!opened.isPlaced && opened.reason.startsWith('no-surface')) {
      await $.ui.close({ id: PANE })
    } else {
      keepLooking($)
    }
    const text = opened.isPlaced
      ? `The Subagent Console pane is open beside the chat. ${counts} The person opens it again any time by typing /subagents.`
      : opened.reason.startsWith('no-surface')
        ? `Nothing here can draw a pane, so it was not opened. ${counts}`
        : `The pane is not visible yet: the window is too narrow for a pane nobody asked for by hand. ${counts} Tell the person to type /subagents, which opens it at any width.`

    // The engine takes a text here (or content blocks), and refuses an object.
    return { result: text }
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
    const list: ConsoleView = { screen: 'list', isWhole: view.isWhole }

    await update($, memberOf(viewOf, { requestId: 'terminal' }), () => list)
    await focusOn($, `open:${view.agentId}`)

    return {}
  })

  // Reads state and draws; every write is in a handler below.
  on('ui.render', { component: 'Pane', requestId: 'console' }, async ($, e) => {
    const table = $.ui.resolve(e)
    const words = wordsFor(await read($, language))
    const agents = await read($, agentsHere)
    const isTerminal = e.surface === 'terminal'
    const isKeyed = isTerminal && e.props.isFocused
    const marks = isTerminal && isWindows ? PLAIN_MARKS : MARKS

    if (e.props.placement === 'widget') {
      return glance(table, words, agents)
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
        })
        await scrollTo($, isLive ? 'end' : 'start')
        await focusOn($, 'back')
      }

    if (view.screen === 'list') {
      return listScreen(
        table,
        words,
        marks,
        {
          agents,
          now,
          columns: e.props.bodyColumns,
          isWhole: view.isWhole,
          isKeyed,
          mainAgentId: e.props.view.agentId,
        },
        {
          open: agent => openAgent(agent, isActive(agent)),
          whole: isWhole => press => go($, press.surface, { screen: 'list', isWhole }),
          language: async () => {
            // `update` reads the value afresh: never one captured at draw time.
            const chosen = await update($, language, spoken => (spoken === 'en' ? 'sv' : 'en'))

            await $.store.set('language', { chosen, setting }).catch(() => undefined)
            // Opening an open id retitles it: no second pane.
            await $.ui.open({ id: PANE, title: wordsFor(chosen).roster.title })
          },
        },
      )
    }

    const back: Press = async press => {
      await go($, press.surface, { screen: 'list', isWhole: view.isWhole })
      await focusOn($, `open:${view.agentId}`)
    }
    const agent = agents.find(one => one.id === view.agentId)

    if (agent === undefined) {
      return goneScreen(table, words, back)
    }
    const page = await read($, memberOf(pageOf, { requestId: e.surface }))
    const last = page.state === 'ready' ? page.pages - 1 : 0
    const at = (to: number): number | 'last' => (to >= last && isActive(agent) ? 'last' : to)

    return detailScreen(
      table,
      words,
      marks,
      {
        agent,
        parentName: agents.find(one => one.id === agent.parentId)?.name,
        page,
        now,
        isExplained: view.isExplained,
        isKeyed,
        settingsFolder: isWindows ? '%USERPROFILE%\\.claude' : '~/.claude',
        isHeaderFixed: isTerminal,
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
  })
}
