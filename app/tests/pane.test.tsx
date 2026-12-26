// Run with: claude plugin test app
//
// Each test holds the engine's own `$` and an `on` whose hooks sit BENEATH the
// mod: they stand for the engine (`world.ts`).
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { joined, sessionFolder } from '../hooks/files'
import { middleTile, podTile, sceneFor } from '../hooks/scene'
import { exitOf, podOrder } from '../hooks/draw'
import type { ConsoleAgent } from '../types'
import { fill, words } from '../hooks/strings'
import {
  DONE,
  FLOW,
  LIVE,
  NOW,
  PANE,
  RUN,
  SURFACES,
  WARMUP,
  answer,
  append,
  call,
  listed,
  prompt,
  sessionFiles,
  shown,
  text,
  thinking,
  world,
} from './world'

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/

const ONE_WORKING = `${fill(words.roster.count_other, { n: 4 })}. ${fill(words.roster.summaryRunning_one, { n: 1 })}`

const start = ($: Engine) =>
  $.session.start({ cwd: '/home/kim/shop', surface: 'desktop', isInteractive: true })

/** A session in which the person has typed /subagents. */
const opened = async ($: Engine) => {
  await start($)

  return $.command.run(RUN)
}

type Mounted = Pick<Awaited<ReturnType<Engine['ui']['mount']>>, 'find' | 'findAll' | 'press'>

/** Presses the first Button that shows a text. */
const pressText = async (ui: Mounted, text: string | RegExp) => {
  const key = (await ui.find({ type: 'Button', text }))?.key

  if (key === undefined) {
    throw new Error(`no Button shows ${String(text)}`)
  }
  await ui.press({ key })
}

/** The surfaces that get the black screen with green letters. */
const isDark = (surface: string): boolean => surface === 'terminal' || surface === 'desktop'

/** How many subagents the list draws. */
const rows = async (ui: Mounted) =>
  (await ui.findAll({ type: 'Button' })).filter(one => /^(open|pick):/.test(one.key ?? '')).length

test('the start registers a command and a tool, and opens nothing', async ($, on) => {
  const seen = world(on)

  await start($)
  await seen.clock.advance(20_000)
  // Not the skill's name: `/subagent-console` stays the skill.
  expect(seen.commands).toEqual(['subagents'])
  expect(seen.tools).toEqual(['open_pane'])
  expect(seen.opens).toHaveLength(0)
  // No pane open: no file is looked at and no list asked for.
  expect(seen.paths.size).toBe(0)
  expect(seen.looks).toBe(0)
})

test('the command opens the pane with the keyboard and says how to get it back', async ($, on) => {
  const seen = world(on)
  const ran = await opened($)

  expect(seen.opens).toEqual([{ id: 'console', title: 'Subagents', focus: true }])
  expect(ran.isTextDisplayOnly).toBe(true)
  expect(ran.text).toContain('The subagent pane is open.')
  expect(ran.text).toContain('/subagents')

  const closed = await $.command.run({ ...RUN, args: 'close' })

  expect(seen.closes).toEqual(['console'])
  expect(closed.text).toContain('The subagent pane is closed.')
})

test('a terminal too narrow for a dock gives the whole window, until Esc', async ($, on) => {
  const seen = world(on)
  await start($)

  await $.command.run({ ...RUN, presentation: { isFullscreen: true, columns: 80 } })
  await $.command.run({ ...RUN, presentation: { isFullscreen: false, columns: 160 } })
  await $.command.run({ ...RUN, presentation: { isFullscreen: true, columns: 110 } })
  expect(seen.opens.map(one => [one.placement, one.closeOnEscape])).toEqual([
    ['full', true],
    ['full', true],
    [undefined, undefined],
  ])
})

test('an app decides for itself where the pane goes', async ($, on) => {
  const seen = world(on, { surfaces: ['mobile'] })
  await start($)

  await $.command.run({ ...RUN, presentation: { isFullscreen: false, columns: 80 } })
  expect(seen.opens).toEqual([{ id: 'console', title: 'Subagents', focus: true }])
})

test('a low pane scrolls as one: a header that stays would leave no room', async ($, on) => {
  world(on)
  await opened($)
  const scrolling = async (surface: (typeof SURFACES)[number], bodyRows: number) => {
    const props = { ...PANE.props, scroll: { offset: 0, bodyRows } }
    const ui = await $.ui.mount({ ...PANE, surface, props })
    const count = async () =>
      (await ui.findAll({ type: 'Box' })).filter(one => one.props.overflowY === 'scroll').length
    const list = await count()

    await ui.press({ key: `open:${DONE}` })
    const detail = await count()

    await ui.press({ key: 'back' })
    await ui.unmount()

    return [list, detail]
  }

  expect(await scrolling('terminal', 24)).toEqual([1, 1])
  expect(await scrolling('terminal', 6)).toEqual([0, 0])
  expect(await scrolling('desktop', 40)).toEqual([0, 0])
})

test('a table is fitted to the pane where its letters are drawn one by one', async ($, on) => {
  const seen = world(on)
  await opened($)
  append(
    seen.files,
    DONE,
    [text(1, `| File | Finding |\n| --- | --- |\n| a.ts | ${'long '.repeat(20)}|`, 'end_turn')],
    NOW,
  )

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${DONE}` })
    while ((await ui.find({ key: 'newer:top' })) !== undefined) {
      await ui.press({ key: 'newer:top' })
    }
    const drawn = shown(await ui.drawn())

    expect(/• \n?a\.ts\n+  • Finding: long/.test(drawn)).toBe(isDark(surface))
    expect(drawn.includes('| a.ts | long')).toBe(!isDark(surface))
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('the list shows every subagent of the files, on every surface', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const all = shown(await ui.drawn())

    expect((await ui.find({ key: `open:${LIVE}` }))?.text).toContain('Search for skills')
    expect((await ui.find({ key: `open:${LIVE}` }))?.text).toContain('Working')
    // Those who have ended stand under a heading that says how.
    for (const [heading, name] of [
      ['Stopped', 'Review the server'],
      ['Done', 'Map the log format'],
    ] as const) {
      expect(all.indexOf(heading)).toBeGreaterThan(-1)
      expect(all.indexOf(heading)).toBeLessThan(all.indexOf(name))
    }
    // A workflow's agent is in no list of the engine's: the files name it.
    expect((await ui.find({ key: `open:${FLOW}` }))?.text).toContain('build:calendar')
    expect(all).toContain('Workflow: booking · 1 of 1 done')
    expect(all).toContain(`${ONE_WORKING} ${fill(words.roster.summaryDone, { done: 2, total: 4 })}`)
    // What it does right now, as a sentence.
    expect(all).toContain('Running npm test…')
    // Claude Code's own warm-up is not work of the person's.
    expect(await ui.find({ key: `open:${WARMUP}` })).toBeUndefined()
    // Those at work come first, and the first nine rows have a digit.
    expect((await ui.find({ key: `open:${LIVE}` }))?.props.hotkey).toBe(surface === 'desktop' ? undefined : '1')
    await ui.unmount()
  }
})

test('a row is fitted to the width: the name first, then the details', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of SURFACES) {
    for (const [bodyColumns, has, hasNot] of [
      [24, 'Map the log', 'ago'],
      [30, 'Map the log format', 'ago'],
      [56, '10\u00a0min ago · 12k tokens', 'general-purpose'],
      [120, 'general-purpose', 'no such thing'],
    ] as const) {
      const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns } })
      const row = (await ui.find({ key: `open:${DONE}` }))?.text ?? ''

      expect(row).toContain(has)
      expect(row).not.toContain(hasNot)
      if (bodyColumns < 100) {
        expect(row.length).toBeLessThan(bodyColumns)
      }
      await ui.unmount()
    }
  }
})

test('a row opens the workflow, Back returns to the list', async ($, on) => {
  const seen = world(on)
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${DONE}` })
    expect(await ui.find({ key: 'back' })).toBeDefined()
    expect(await ui.find({ key: `open:${DONE}` })).toBeUndefined()

    const page = shown(await ui.drawn())

    // The task, the thinking, the text and the calls, in that order.
    const places = [
      'The task',
      'Thought for 4 s',
      'I list the folder first.',
      'Ran a command: List the folder',
      'Read README.md, lines 10–29',
      'Ran npm audit',
      'Changed a.ts',
    ].map(words => page.indexOf(words))

    expect(places).not.toContain(-1)
    expect([...places].sort((a, b) => a - b)).toEqual(places)
    // A failed command says so, with what came back.
    expect(page).toContain('Failed')
    expect(page).toContain('npm error code ENOLOCK')

    await ui.press({ key: 'back' })
    expect(await ui.find({ key: `open:${DONE}` })).toBeDefined()
    await ui.unmount()
  }
  // The ring goes to Back on the way in and to the row on the way out.
  expect(seen.focused).toEqual(SURFACES.flatMap(() => ['back', `open:${DONE}`]))
})

test('long texts are folded, and one press unfolds them', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${DONE}` })
    expect(shown(await ui.drawn())).not.toContain('point 12 of the task')
    await pressText(ui, 'Show the whole task')
    expect(shown(await ui.drawn())).toContain('point 12 of the task')

    // The answer of a command: three lines, then all of it.
    expect(shown(await ui.drawn())).toContain('+2 lines')
    expect(shown(await ui.drawn())).not.toContain('row 5')
    await pressText(ui, /List the folder/)

    const open = shown(await ui.drawn())

    expect(open).toContain('Command')
    expect(open).toContain('ls subagents | head')
    expect(open).toContain('Result')
    expect(open).toContain('row 5')

    // An edit shows what went away and what came instead.
    await pressText(ui, /Changed a\.ts/)
    expect(shown(await ui.drawn())).toContain('-let a = 1')
    expect(shown(await ui.drawn())).toContain('What changed')

    // And one more press folds it again.
    await pressText(ui, /List the folder/)
    expect(shown(await ui.drawn())).not.toContain('row 5')
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('a long workflow is paged, and no page reaches the cut', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${DONE}` })
    const pages = Number(/Page 1 of (\d+)/.exec(shown(await ui.drawn()))?.[1])

    expect(pages).toBeGreaterThan(1)
    expect(await ui.find({ key: 'older:top' })).toBeUndefined()

    for (let page = 1; page <= pages; page += 1) {
      const drawn = shown(await ui.drawn())

      expect(drawn).toContain(`Page ${page} of ${pages}`)
      // Far under the 100,000 characters a tree draws, so nothing is cut and
      // the Buttons after the texts (the pager at the foot) are still there.
      expect(drawn.length).toBeLessThan(40_000)
      if (page < pages) {
        expect(await ui.find({ key: 'newer:bottom' })).toBeDefined()
        await ui.press({ key: 'newer:top' })
      }
    }
    // The last page ends in the final report and has no Next.
    expect(await ui.find({ type: isDark(surface) ? 'Text' : 'Markdown', text: /Row types/ })).toBeDefined()
    expect(await ui.find({ key: 'newer:top' })).toBeUndefined()
    expect(shown(await ui.drawn())).toContain('2 system lines hidden')
    await ui.press({ key: 'older:bottom' })
    expect(shown(await ui.drawn())).toContain(`Page ${pages - 1} of ${pages}`)

    // From anywhere, one press goes to the report.
    await ui.press({ key: 'back' })
    await ui.press({ key: `open:${DONE}` })
    await ui.press({ key: 'jump' })
    expect(await ui.find({ type: isDark(surface) ? 'Text' : 'Markdown', text: /Row types/ })).toBeDefined()
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('an escape sequence in a tool result never reaches a tree', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${DONE}` })
    const drawn = shown(await ui.drawn())

    expect(drawn).toContain('agent-one.jsonl\nagent-one.meta.json')
    expect(CONTROL.test(drawn)).toBe(false)
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('control characters in names, tools and calls never reach a tree', async ($, on) => {
  const files = sessionFiles()
  const path = [...files.keys()].find(one => one.endsWith(`agent-${DONE}.jsonl`)) ?? ''
  const evil = (words: string) => `\u001b[31m${words}\u0000\u0007\u009b`
  const input = { file_path: evil('/a/b.ts'), old_string: evil('old'), new_string: evil('new') }

  files.set(path, {
    text: [
      prompt(20, evil('do it')),
      call(19, evil('id'), evil('Tool'), { [evil('name')]: evil('value') }),
      call(18, 'toolu_e', 'Edit', input),
      call(17, 'toolu_m', evil('mcp__server__tool'), {}),
      text(16, `| ${evil('a')} | b |\n| --- | --- |\n| ${evil('c')} | d |`, 'end_turn'),
    ]
      .map(row => `${JSON.stringify({ ...row, uuid: evil('uuid') })}\n`)
      .join(''),
    mtimeMs: NOW - 16_000,
  })
  files.set(path.replace('.jsonl', '.meta.json'), {
    text: JSON.stringify({ description: evil('Map'), agentType: evil('type'), parentAgentId: evil('x') }),
    mtimeMs: NOW - 16_000,
  })
  world(on, { files })
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // Also as escapes: a key or a path is not among the words shown.
    const isClean = async () => !/\\u00[01][\da-f]|[\u007f-\u009f]/.test(JSON.stringify(await ui.drawn()))

    expect(shown(await ui.drawn())).toContain('Map')
    expect(await isClean()).toBe(true)
    await ui.press({ key: `open:${DONE}` })
    await pressText(ui, /Changed b\.ts/)
    expect(shown(await ui.drawn())).toContain('-old')
    expect(await isClean()).toBe(true)
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('a live agent opens at its newest step and is followed', async ($, on) => {
  const seen = world(on)
  await opened($)

  for (const surface of SURFACES) {
    seen.files.clear()
    for (const [path, file] of sessionFiles()) {
      seen.files.set(path, file)
    }
    await seen.clock.advance(2000)
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${LIVE}` })
    const before = shown(await ui.drawn())

    // The words of its thinking are in this log, so they are here.
    expect(before).toContain('The skills folder is the place to start.')
    expect(before).toContain('Running npm test…')
    expect(before).toContain('No final report yet.')
    // How long this step has taken, not the whole work.
    expect(JSON.stringify(await ui.drawn())).toMatch(/"[45]\d\u00a0s"/)
    // Who started it.
    expect(before).toContain('Started by Map the log format')

    append(
      seen.files,
      LIVE,
      [
        answer(0, 'toolu_11', 'ok 12 tests'),
        text(0, 'The tests pass.'),
        call(0, 'toolu_12', 'WebFetch', { url: 'https://kim:secret@docs.example.com/a?b=c', prompt: 'x' }),
      ],
      seen.clock.now(),
    )
    await seen.clock.advance(2000)
    const after = shown(await ui.drawn())

    expect(after).toContain('ok 12 tests')
    expect(after).toContain('The tests pass.')
    // The page's host, never the name and password in an address.
    expect(after).toContain('Fetching a page from docs.example.com…')
    expect(after).not.toContain('Running npm test…')
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('silence is never called done', async ($, on) => {
  const seen = world(on, { agents: [] })
  await opened($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const row = async () => (await ui.find({ key: `open:${LIVE}` }))?.text ?? ''
  const isMoving = async () => shown(await ui.drawn()).includes('>> ')

  expect(await row()).toContain('Working')
  await ui.press({ key: `open:${LIVE}` })
  expect(await isMoving()).toBe(true)
  // No sign of an end, and the engine no longer names it.
  await seen.clock.advance(180_000)
  // No sign of progress either, for one that may be stuck.
  expect(await isMoving()).toBe(false)
  expect(shown(await ui.drawn())).toContain(words.roster.nowSilent)
  await ui.press({ key: 'back' })
  expect(await row()).toContain('Quiet for 3\u00a0min')
  expect(await row()).not.toContain('Done')
  await ui.unmount()
})

test('an agent the engine still names is quiet, not gone', async ($, on) => {
  const seen = world(on)
  await opened($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await seen.clock.advance(300_000)
  const all = shown(await ui.drawn())

  expect(all).toContain('Quiet for 5 min')
  expect(all).toContain(fill(words.roster.summaryRunning_one, { n: 1 }))
  await ui.unmount()
})

test('where thoughts were not saved, one note says how to get them', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${DONE}` })
    expect(await ui.findAll({ text: /The thoughts are missing here/, type: 'Text' })).toHaveLength(1)
    expect(shown(await ui.drawn())).not.toContain('showThinkingSummaries')
    await ui.press({ key: 'explain' })
    expect(shown(await ui.drawn())).toContain('CLAUDE_CODE_FORWARD_SUBAGENT_TEXT')
    await ui.press({ key: 'back' })

    // Where they were saved there is nothing to explain.
    await ui.press({ key: `open:${LIVE}` })
    expect(await ui.find({ key: 'explain' })).toBeUndefined()
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('a workflow agent shows its task without the frame, its report as a list', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${FLOW}` })
    const drawn = shown(await ui.drawn())

    expect(drawn).toContain('Workflow: booking · Build')
    expect(drawn).toContain('What you asked for\nFinish the booking page.')
    expect(drawn).toContain('You build the calendar.\nReport what you did.')
    expect(drawn).not.toContain('Workflow harness')
    expect(drawn).toContain(isDark(surface) ? 'Not done' : '**Not done**')
    expect(drawn).toContain(
      isDark(surface) ? '• The calendar is drawn\n• The tests pass' : '- The calendar is drawn\n- The tests pass',
    )
    // The subagent it started is one press away.
    await pressText(ui, 'Open ›')
    expect(shown(await ui.drawn())).toContain('Search for skills')
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('each surface keeps its own place', async ($, on) => {
  world(on)
  await opened($)
  const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const phone = await $.ui.mount({ ...PANE, surface: 'mobile' })

  await desktop.press({ key: `open:${DONE}` })
  expect(await desktop.find({ key: 'back' })).toBeDefined()
  expect(await phone.find({ key: 'back' })).toBeUndefined()
  await phone.press({ key: `open:${LIVE}` })
  expect(shown(await phone.drawn())).toContain('Search for skills')
  expect(shown(await desktop.drawn())).toContain('The task')
  await desktop.unmount()
  await phone.unmount()
})

test('the widget seat draws a glance with no controls', async ($, on) => {
  world(on)
  await opened($)
  const ui = await $.ui.mount({
    ...PANE,
    surface: 'desktop',
    props: { ...PANE.props, placement: 'widget', anchoredEdges: ['bottom', 'right'] },
  })

  expect(await ui.findAll({ type: 'Button' })).toHaveLength(0)
  expect(shown(await ui.drawn())).toContain(ONE_WORKING)
  // The seat changes: the same instance draws the full list again.
  await ui.redraw({ ...PANE.props, placement: 'dock' })
  expect(await ui.find({ key: `open:${DONE}` })).toBeDefined()
  await ui.unmount()
})

test('before the app is there, the command answers with a list and the pane waits', async ($, on) => {
  const seen = world(on, {
    open: { isPlaced: false, reason: 'no-surface: no surface is attached' },
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const ran = await $.command.run(RUN)

  expect(ran.text).toContain(ONE_WORKING)
  expect(ran.text).toContain('- Search for skills: Working')
  expect(ran.text).toContain('- build:calendar: Done')
  expect(ran.text).toContain('/subagents')
  // The engine's own reason is written for programmers: not shown.
  expect(ran.text).not.toContain('no-surface')
  // It waits for the app without reading anything, and is kept up to date from then on.
  expect(seen.closes).toHaveLength(0)
  expect(seen.panes).toHaveLength(1)
  const looks = seen.looks

  await seen.clock.advance(20_000)
  expect(seen.looks).toBe(looks)
  seen.panes = seen.panes.map(pane => ({ ...pane, isPlaced: true, isShown: true }))
  await seen.clock.advance(4000)
  expect(seen.looks).toBe(looks + 2)
})

test('the pane is looked after only while it is open', async ($, on) => {
  const seen = world(on)
  await opened($)
  const first = seen.looks

  await seen.clock.advance(6000)
  expect(seen.looks).toBe(first + 3)
  // The person closes it with its own mark: the clock stops by itself.
  seen.panes = []
  await seen.clock.advance(20_000)
  expect(seen.looks).toBe(first + 3)
})

test('Claude can open it with the tool', async ($, on) => {
  const seen = world(on)
  await start($)
  const ran = await $.tool.call({ tool: 'mcp__subagent-console__open_pane', tool_use_id: 'toolu_x' })

  expect(seen.opens).toEqual([{ id: 'console', title: 'Subagents' }])
  // A text: the engine refuses an object as a registered tool's result, which
  // this kit does not check.
  expect(typeof (ran as { result?: unknown }).result).toBe('string')
  expect(String((ran as { result?: unknown }).result)).toContain('Subagents in this session: 4, at work now: 1.')
})

test('the tool says so where nothing draws yet, and leaves the pane open', async ($, on) => {
  const seen = world(on, {
    open: { isPlaced: false, reason: 'no-surface: no surface is attached' },
  })
  await start($)
  const ran = await $.tool.call({ tool: 'mcp__subagent-console__open_pane', tool_use_id: 'toolu_x' })

  expect(String((ran as { result?: unknown }).result)).toContain('Nothing here draws a pane yet')
  // And what shows them instead.
  expect(String((ran as { result?: unknown }).result)).toContain('subagent-console:subagent-console')
  expect(seen.panes).toHaveLength(1)
})

test('a session with no subagents says so', async ($, on) => {
  world(on, { files: new Map(), agents: [] })
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(shown(await ui.drawn())).toContain('No subagents in this conversation')
    await ui.unmount()
  }
})

test('an agent whose log is not on this machine is listed all the same', async ($, on) => {
  world(on, { files: new Map(), transcriptPath: '' })
  await opened($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: `open:${LIVE}` })
  expect(shown(await ui.drawn())).toContain('there is no log to read')
  await ui.unmount()
})

test('/clear starts over: the old agents go with the old conversation', async ($, on) => {
  const seen = world(on)
  await opened($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await ui.press({ key: `open:${DONE}` })
  seen.transcriptPath = '/home/kim/.claude/projects/-home-kim-shop/another.jsonl'
  seen.agents = []
  await seen.clock.advance(2000)
  expect(shown(await ui.drawn())).toContain('belongs to another conversation')
  await ui.press({ key: 'back' })
  expect(shown(await ui.drawn())).toContain('No subagents in this conversation')
  await ui.unmount()
})

test('a Windows terminal: marks its font has, and paths as Windows writes them', async ($, on) => {
  world(on, { platform: 'windows' })
  await opened($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ key: `open:${DONE}` }))?.text).toContain('√')
  // A folder as the person can paste it into Explorer.
  await ui.press({ key: `open:${DONE}` })
  await ui.press({ key: 'explain' })
  expect(shown(await ui.drawn())).toContain('%USERPROFILE%\\.claude')
  await ui.unmount()

  const folder = sessionFolder('C:\\Users\\kim\\.claude\\projects\\C--shop\\one.jsonl')

  expect(joined(folder, 'subagents', 'workflows')).toBe(
    'C:\\Users\\kim\\.claude\\projects\\C--shop\\one\\subagents\\workflows',
  )
})

test('"Show in the chat" only for an agent the engine holds', async ($, on) => {
  const seen = world(on, { view: { deny: 'no agent under that id' }, agents: [listed(LIVE)] })
  await opened($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await ui.press({ key: `open:${DONE}` })
  expect(await ui.find({ key: 'view' })).toBeUndefined()
  await ui.press({ key: 'back' })
  await ui.press({ key: `open:${LIVE}` })
  await ui.press({ key: 'view' })
  expect(seen.views).toEqual([LIVE])
  expect(seen.toasts).toHaveLength(1)
  expect(seen.toasts[0]).not.toContain('no agent')
  await ui.unmount()
})

test('a session with many subagents: thirty rows, then all of them', async ($, on) => {
  const files = sessionFiles()
  const folder = [...files.keys()].find(path => path.endsWith(`agent-${DONE}.jsonl`)) ?? ''

  for (let index = 0; index < 60; index += 1) {
    files.set(folder.replace(DONE, `b${index}`), {
      text: `${JSON.stringify(thinking(1000 + index, 5))}\n${JSON.stringify(text(1000 + index, 'Finished.', 'end_turn'))}\n`,
      mtimeMs: NOW - (1000 + index) * 1000,
    })
  }
  world(on, { files })
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(await rows(ui)).toBe(30)
    await ui.press({ key: 'whole' })
    expect(await rows(ui)).toBe(64)
    await ui.press({ key: 'look' })
    expect(await rows(ui)).toBe(64)
    if (surface !== 'desktop') {
      expect(await ui.findAll({ type: surface === 'terminal' ? 'Raster' : 'Svg' })).toHaveLength(65)
    }
    await ui.press({ key: 'look' })
    // One from far down, and back to where it was opened.
    await ui.press({ key: 'open:b59' })
    await ui.press({ key: 'back' })
    expect(await ui.find({ key: 'open:b59' })).toBeDefined()
    await ui.press({ key: 'fewer' })
    expect(await rows(ui)).toBe(30)
    await ui.unmount()
  }
})

test('the hall of the desktop app: tiles edge to edge, and a card about the one picked', async ($, on) => {
  world(on)
  await opened($)

  for (const bodyColumns of [40, 90, 165, 400]) {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns } })

    await ui.press({ key: 'look' })
    const tiles = (await ui.findAll({ type: 'Svg' })).filter(one => Number(one.props.height) > 60)
    const core = tiles.find(one => one.props.alt === words.pane.core)
    const area = tiles.reduce((sum, one) => sum + Number(one.props.width) * Number(one.props.height), 0)

    expect(await rows(ui)).toBe(4)
    // They fill one rectangle that fits the pane.
    const width = area / Number(core?.props.height)

    expect(Number.isInteger(width)).toBe(true)
    expect(width).toBeLessThan(Math.max(281, bodyColumns * 7.45))
    expect(String(core?.props.source)).toContain('animateMotion')
    // The first at work is picked until another is pressed: robot, card and log follow.
    const hull = async () =>
      (await ui.findAll({ type: 'Button' })).filter(one => JSON.stringify(one).includes('url(#hull)')).map(one => one.key)

    expect(await hull()).toEqual([`pick:${LIVE}`])
    await ui.press({ key: `pick:${DONE}` })
    expect(await hull()).toEqual([`pick:${DONE}`])
    expect(shown(await ui.drawn())).toContain(words.pods.log)
    expect(shown(await ui.drawn())).not.toContain(words.loading.log)
    await ui.press({ key: 'whole-log' })
    expect(shown(await ui.drawn())).toContain('The task')
    await ui.press({ key: 'back' })
    expect(await hull()).toEqual([`pick:${DONE}`])
    // Each surface remembers it, the next width of this one too.
    await ui.press({ key: `pick:${LIVE}` })
    await ui.press({ key: 'look' })
    expect(await rows(ui)).toBe(4)
    await ui.unmount()
  }
})

test('no tile of the hall is larger than a picture may be, and names are only text', () => {
  for (const columns of [30, 100, 160, 300]) {
    const scene = sceneFor(columns, 30)
    const hoses = scene.places.slice(0, 30).map(place => ({ place, hose: 'lit' as const }))
    const tiles = hoses.map(({ place }, at) =>
      podTile(scene, place, { kind: 'on', who: at % 5, sign: ['<b>&"', 'Tester'], isPicked: true, robot: '' }, hoses, true),
    )

    expect(Math.max(...tiles.map(tile => tile.length), middleTile(scene, [0, 2], ['Claude', ''], hoses, true).length)).toBeLessThan(131_072)
    expect(tiles[0]).toContain('&#60;b&#62;&#38;&#34;')
    expect(new Set(scene.places.map(({ column, row }) => `${column},${row}`)).size).toBe(scene.places.length)
  }
})

test('whoever has just failed is carried out through the tiles above, and is gone after that', () => {
  const agent = (id: string, status: string, endedAt: number) => ({ id, status, endedAt, lastAt: endedAt }) as unknown as ConsoleAgent
  const [old, failed, done] = [agent('a', 'completed', 1_000), agent('b', 'failed', 50_000), agent('c', 'completed', 60_000)]

  expect(podOrder([old, failed, done] as ConsoleAgent[], 61_000).map(({ id }) => id)).toEqual(['c', 'b', 'a'])
  expect(exitOf(failed as ConsoleAgent, 55_000)).toBe('now')
  expect(exitOf(failed as ConsoleAgent, 90_000)).toBe('gone')
  expect(exitOf(done as ConsoleAgent, 61_000)).toBe(undefined)

  const scene = sceneFor(100, 30)
  const leaving = [{ place: { column: 1, row: 1 }, who: 2 }]
  const tile = (column: number, row: number, exit?: 'now' | 'gone') =>
    podTile(scene, { column, row }, { kind: exit ? 'red' : 'on', who: 2, sign: ['Alva', 'Tester'], isPicked: false, robot: '', exit }, [], true, leaving)
  const carried = 'id="xbody"'

  expect(tile(1, 1, 'now')).toContain(carried)
  expect(tile(1, 0)).toContain(carried)
  expect(tile(1, 2)).not.toContain(carried)
  expect(tile(0, 1)).not.toContain(carried)
  expect(tile(1, 1, 'now').length).toBeLessThan(131_072)
  // An empty pod has nobody in it: no mask, no face.
  expect(tile(0, 0, 'gone')).not.toContain('#14181b')
})

test('the pods: everybody as a picture, one press from their work, and back', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const type = surface === 'terminal' ? 'Raster' : 'Svg'

    expect(await ui.findAll({ type })).toHaveLength(0)
    await ui.press({ key: 'look' })
    // Claude over them, and the four.
    const [core, ...pods] = await ui.findAll({ type })

    expect(pods).toHaveLength(4)
    if (surface === 'terminal') {
      expect(core?.props.key).toBe('core')
    } else {
      expect(core?.props.alt).toBe(words.pane.core)
      // Light runs in the hose of the one at work, and nobody has failed: no robot.
      expect(String(core?.props.source)).toContain('animateMotion')
      expect(pods.filter(one => String(one.props.source).includes('url(#hull)'))).toHaveLength(0)
    }
    expect(await rows(ui)).toBe(4)
    if (surface !== 'terminal') {
      // At work is lit, done is awake: not the same picture. Each says whose it is.
      expect(new Set(pods.map(one => one.props.source)).size).toBeGreaterThan(1)
      expect(pods.map(one => one.props.alt)).toContain('Pod of Search for skills: Working')
      // Nothing from a log goes into the markup.
      expect(pods.some(one => String(one.props.source).includes('Search'))).toBe(false)
    }
    await ui.press({ key: `open:${LIVE}` })
    expect(await ui.findAll({ type })).toHaveLength(0)
    await ui.press({ key: 'back' })
    expect(await ui.findAll({ type })).toHaveLength(5)
    await ui.press({ key: 'look' })
    expect(await ui.findAll({ type })).toHaveLength(0)
    await ui.unmount()
  }
})

test('a value an earlier version stored is declined', async ($, on) => {
  world(on)
  // What older code wrote outlives a reload: another tag, other fields.
  on('state.get', { plugin: 'subagent-console', key: 'agents' }, () => ({
    value: { value: [{ name: 'old' }], version: 7 },
  }))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect(shown(await ui.drawn())).toContain('No subagents in this conversation')
  await ui.unmount()
})

test('another pane is left to its own plugin', async ($, on) => {
  world(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  const ui = await $.ui.mount({ ...PANE, requestId: 'other', surface: 'desktop' })

  expect(shown(await ui.drawn())).toBe('engine')
  await ui.unmount()
})
