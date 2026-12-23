// Run with: claude plugin test app
//
// Each test holds the engine's own `$` and an `on` whose hooks sit BENEATH the
// mod: they stand for the engine (`world.ts`).
import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { joined, sessionFolder } from '../hooks/files'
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
  sessionFiles,
  shown,
  text,
  thinking,
  world,
} from './world'

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/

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

/** How many subagents the list draws. */
const rows = async (ui: Mounted) =>
  (await ui.findAll({ type: 'Button' })).filter(one => one.key?.startsWith('open:')).length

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

  expect(seen.opens).toEqual([{ id: 'console', title: 'Subagenter', focus: true }])
  expect(ran.isTextDisplayOnly).toBe(true)
  expect(ran.text).toContain('Subagentpanelen är öppen.')
  expect(ran.text).toContain('/subagents')

  const closed = await $.command.run({ ...RUN, args: 'close' })

  expect(seen.closes).toEqual(['console'])
  expect(closed.text).toContain('Subagentpanelen är stängd.')
})

test('the list shows every subagent of the files, on every surface', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const all = shown(await ui.drawn())

    expect((await ui.find({ key: `open:${LIVE}` }))?.text).toContain('Sök efter skills')
    expect((await ui.find({ key: `open:${LIVE}` }))?.text).toContain('Jobbar')
    // Those who have ended stand under a heading that says how.
    for (const [heading, name] of [
      ['Stoppade', 'Granska servern'],
      ['Klara', 'Kartlägg loggformatet'],
    ] as const) {
      expect(all.indexOf(heading)).toBeGreaterThan(-1)
      expect(all.indexOf(heading)).toBeLessThan(all.indexOf(name))
    }
    // A workflow's agent is in no list of the engine's: the files name it.
    expect((await ui.find({ key: `open:${FLOW}` }))?.text).toContain('bygg:kalender')
    expect(all).toContain('Arbetsflöde: bokning · 1 av 1 klara')
    expect(all).toContain('4 subagenter. 1 jobbar just nu. 2 av 4 är klara.')
    // What it does right now, as a sentence.
    expect(all).toContain('Kör npm test…')
    // Claude Code's own warm-up is not work of the person's.
    expect(await ui.find({ key: `open:${WARMUP}` })).toBeUndefined()
    // Those at work come first, and the first nine rows have a digit.
    expect((await ui.find({ key: `open:${LIVE}` }))?.props.hotkey).toBe('1')
    await ui.unmount()
  }
})

test('a row is fitted to the width: the name first, then the details', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of SURFACES) {
    for (const [bodyColumns, has, hasNot] of [
      [24, 'Kartlägg', 'sedan'],
      [30, 'Kartlägg loggformatet', 'sedan'],
      [64, 'för 10\u00a0min sedan · 12k tokens', 'general-purpose'],
      [120, 'general-purpose', 'inget sådant'],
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
      'Uppdraget',
      'Tänkte i 4 s',
      'Jag listar mappen först.',
      'Körde ett kommando: List the folder',
      'Läste README.md, rad 10–29',
      'Körde npm audit',
      'Ändrade i a.ts',
    ].map(words => page.indexOf(words))

    expect(places).not.toContain(-1)
    expect([...places].sort((a, b) => a - b)).toEqual(places)
    // A failed command says so, with what came back.
    expect(page).toContain('Gick fel')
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
    expect(shown(await ui.drawn())).not.toContain('punkt 12 i uppdraget')
    await pressText(ui, 'Visa hela uppdraget')
    expect(shown(await ui.drawn())).toContain('punkt 12 i uppdraget')

    // The answer of a command: three lines, then all of it.
    expect(shown(await ui.drawn())).toContain('+2 rader')
    expect(shown(await ui.drawn())).not.toContain('rad 5')
    await pressText(ui, /List the folder/)

    const open = shown(await ui.drawn())

    expect(open).toContain('Kommando')
    expect(open).toContain('ls subagents | head')
    expect(open).toContain('Det här kom tillbaka')
    expect(open).toContain('rad 5')

    // An edit shows what went away and what came instead.
    await pressText(ui, /Ändrade i a\.ts/)
    expect((await ui.find({ type: 'Code', text: /const a = 1/ }))?.text).toContain('-let a = 1')
    expect(shown(await ui.drawn())).toContain('Det här ändrades')

    // And one more press folds it again.
    await pressText(ui, /List the folder/)
    expect(shown(await ui.drawn())).not.toContain('rad 5')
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
    const pages = Number(/Sida 1 av (\d+)/.exec(shown(await ui.drawn()))?.[1])

    expect(pages).toBeGreaterThan(1)
    expect(await ui.find({ key: 'older:top' })).toBeUndefined()

    for (let page = 1; page <= pages; page += 1) {
      const drawn = shown(await ui.drawn())

      expect(drawn).toContain(`Sida ${page} av ${pages}`)
      // Far under the 100,000 characters a tree draws, so nothing is cut and
      // the Buttons after the texts (the pager at the foot) are still there.
      expect(drawn.length).toBeLessThan(40_000)
      if (page < pages) {
        expect(await ui.find({ key: 'newer:bottom' })).toBeDefined()
        await ui.press({ key: 'newer:top' })
      }
    }
    // The last page ends in the final report and has no Next.
    expect(await ui.find({ type: 'Markdown', text: /Radtyper/ })).toBeDefined()
    expect(await ui.find({ key: 'newer:top' })).toBeUndefined()
    expect(shown(await ui.drawn())).toContain('2 systemrader dolda')
    await ui.press({ key: 'older:bottom' })
    expect(shown(await ui.drawn())).toContain(`Sida ${pages - 1} av ${pages}`)

    // From anywhere, one press goes to the report.
    await ui.press({ key: 'back' })
    await ui.press({ key: `open:${DONE}` })
    await ui.press({ key: 'jump' })
    expect(await ui.find({ type: 'Markdown', text: /Radtyper/ })).toBeDefined()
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
    expect(before).toContain('Kör npm test…')
    expect(before).toContain('Ingen slutrapport än.')
    // Never the engine's own English beside a Swedish label.
    expect(before).not.toContain('Running')
    // Who started it.
    expect(before).toContain('Startad av Kartlägg loggformatet')

    append(
      seen.files,
      LIVE,
      [
        answer(0, 'toolu_11', 'ok 12 tester'),
        text(0, 'Testerna går.'),
        call(0, 'toolu_12', 'WebFetch', { url: 'https://kim:hemligt@docs.example.com/a?b=c', prompt: 'x' }),
      ],
      seen.clock.now(),
    )
    await seen.clock.advance(2000)
    const after = shown(await ui.drawn())

    expect(after).toContain('ok 12 tester')
    expect(after).toContain('Testerna går.')
    // The page's host, never the name and password in an address.
    expect(after).toContain('Hämtar en sida från docs.example.com…')
    expect(after).not.toContain('Kör npm test…')
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

test('silence is never called done', async ($, on) => {
  const seen = world(on, { agents: [] })
  await opened($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const row = async () => (await ui.find({ key: `open:${LIVE}` }))?.text ?? ''

  expect(await row()).toContain('Jobbar')
  // No sign of an end, and the engine no longer names it.
  await seen.clock.advance(180_000)
  expect(await row()).toContain('Tyst i 3\u00a0min')
  expect(await row()).not.toContain('Klar')
  await ui.unmount()
})

test('an agent the engine still names is quiet, not gone', async ($, on) => {
  const seen = world(on)
  await opened($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await seen.clock.advance(300_000)
  const all = shown(await ui.drawn())

  expect(all).toContain('Tyst i 5 min')
  expect(all).toContain('1 jobbar just nu.')
  await ui.unmount()
})

test('where thoughts were not saved, one note says how to get them', async ($, on) => {
  world(on)
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${DONE}` })
    expect(await ui.findAll({ text: /Tankarna syns inte här/, type: 'Text' })).toHaveLength(1)
    expect(await ui.find({ type: 'Code', text: /showThinkingSummaries/ })).toBeUndefined()
    await ui.press({ key: 'explain' })
    expect((await ui.find({ type: 'Code', text: /showThinkingSummaries/ }))?.text).toContain(
      'CLAUDE_CODE_FORWARD_SUBAGENT_TEXT',
    )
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

    expect(drawn).toContain('Arbetsflöde: bokning · Bygg')
    expect(drawn).toContain('Det du bad om\nBygg klart bokningssidan.')
    expect(drawn).toContain('Du bygger kalendern.\nRapportera vad du gjorde.')
    expect(drawn).not.toContain('Workflow harness')
    expect(drawn).toContain('**Not done**')
    expect(drawn).toContain('- Kalendern ritas\n- Testerna går')
    // The subagent it started is one press away.
    await pressText(ui, 'Öppna ›')
    expect(shown(await ui.drawn())).toContain('Sök efter skills')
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
  expect(shown(await phone.drawn())).toContain('Sök efter skills')
  expect(shown(await desktop.drawn())).toContain('Uppdraget')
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
  expect(shown(await ui.drawn())).toContain('4 subagenter. 1 jobbar just nu.')
  // The seat changes: the same instance draws the full list again.
  await ui.redraw({ ...PANE.props, placement: 'dock' })
  expect(await ui.find({ key: `open:${DONE}` })).toBeDefined()
  await ui.unmount()
})

test('the language switch redraws, retitles and is kept', async ($, on) => {
  const seen = world(on)
  await opened($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await ui.press({ key: 'language' })
  expect(shown(await ui.drawn())).toContain('4 subagents. 1 is working right now.')
  expect(seen.opens[1]).toEqual({ id: 'console', title: 'Subagents' })
  expect(seen.kept).toEqual({ chosen: 'en', setting: 'sv' })
  await ui.press({ key: `open:${DONE}` })
  expect(shown(await ui.drawn())).toContain('Ran a command: List the folder')
  await ui.unmount()
})

test('a language kept by an earlier session is read at the start', async ($, on) => {
  world(on, { store: { language: { chosen: 'en', setting: 'sv' } } })
  expect((await opened($)).text).toContain('The subagent pane is open.')
})

test('the setting speaks English', { options: { language: 'en' } }, async ($, on) => {
  world(on)
  expect((await opened($)).text).toContain('The subagent pane is open.')
})

test(
  'a setting changed after the choice in the pane wins',
  { options: { language: 'en' } },
  async ($, on) => {
    world(on, { store: { language: { chosen: 'sv', setting: 'sv' } } })
    expect((await opened($)).text).toContain('The subagent pane is open.')
  },
)

test('where nothing draws, the command answers with a list', async ($, on) => {
  const seen = world(on, {
    open: { isPlaced: false, reason: 'no-surface: no surface is attached' },
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const ran = await $.command.run(RUN)

  expect(ran.text).toContain('4 subagenter. 1 jobbar just nu.')
  expect(ran.text).toContain('- Sök efter skills: Jobbar')
  expect(ran.text).toContain('- bygg:kalender: Klar')
  expect(ran.text).toContain('/subagents')
  // The engine's own reason is English for programmers: not shown.
  expect(ran.text).not.toContain('no-surface')
  // Nothing is left behind to turn up by itself later, and nothing polls.
  expect(seen.panes).toHaveLength(0)
  const looks = seen.looks

  await seen.clock.advance(20_000)
  expect(seen.looks).toBe(looks)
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

  expect(seen.opens).toEqual([{ id: 'console', title: 'Subagenter' }])
  // A text: the engine refuses an object as a registered tool's result, which
  // this kit does not check.
  expect(typeof (ran as { result?: unknown }).result).toBe('string')
  expect(String((ran as { result?: unknown }).result)).toContain('4 subagents in this session, 1 at work')
})

test('the tool says so where nothing draws, and leaves no pane behind', async ($, on) => {
  const seen = world(on, {
    open: { isPlaced: false, reason: 'no-surface: no surface is attached' },
  })
  await start($)
  const ran = await $.tool.call({ tool: 'mcp__subagent-console__open_pane', tool_use_id: 'toolu_x' })

  expect(String((ran as { result?: unknown }).result)).toContain('was not opened')
  expect(seen.panes).toHaveLength(0)
})

test('a session with no subagents says so', async ($, on) => {
  world(on, { files: new Map(), agents: [] })
  await opened($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(shown(await ui.drawn())).toContain('Inga subagenter i det här samtalet')
    await ui.unmount()
  }
})

test('an agent whose log is not on this machine is listed all the same', async ($, on) => {
  world(on, { files: new Map(), transcriptPath: '' })
  await opened($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: `open:${LIVE}` })
  expect(shown(await ui.drawn())).toContain('det finns ingen logg att läsa')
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
  expect(shown(await ui.drawn())).toContain('hör till ett annat samtal')
  await ui.press({ key: 'back' })
  expect(shown(await ui.drawn())).toContain('Inga subagenter i det här samtalet')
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

test('"Visa i chatten" only for an agent the engine holds', async ($, on) => {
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
      text: `${JSON.stringify(thinking(1000 + index, 5))}\n${JSON.stringify(text(1000 + index, 'Färdig.', 'end_turn'))}\n`,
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
    // One from far down, and back to where it was opened.
    await ui.press({ key: 'open:b59' })
    await ui.press({ key: 'back' })
    expect(await ui.find({ key: 'open:b59' })).toBeDefined()
    await ui.press({ key: 'fewer' })
    expect(await rows(ui)).toBe(30)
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

  expect(shown(await ui.drawn())).toContain('Inga subagenter i det här samtalet')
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
