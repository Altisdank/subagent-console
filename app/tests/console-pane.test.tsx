// Run with: claude plugin test <this mod's folder>
//
// Each test holds the engine's own `$` and an `on` whose hooks sit BENEATH the
// mod: they stand for the engine. A call on `$` (`$.ui.open`) is answered
// `{ value }`; an event (`session.start`, `ui.scroll`) by its own result.
// The kit itself answers `$.state`, `ui.render` and `$.ui.invalidate`.
import { expect, mock, test } from 'claude-code/testing'
import type { On, PaneOpenArgs, RenderElement } from 'claude-code'

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

const FIRST = 'a1f0c0ffee0000001' // done, a long workflow (several pages)
const LIVE = 'a2f0c0ffee0000002' // still working
const NOW = 1_800_000_000_000

const PANE = {
  plugin: 'console-pane',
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

/** `/console-pane` as the person's own Enter in a wide fullscreen terminal. */
const RUN = {
  command: 'console-pane',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 160 },
} as const

type World = {
  opens: PaneOpenArgs[]
  closes: string[]
  views: (string | undefined)[]
  toasts: string[]
  focused: (string | undefined)[]
}

/** The engine beneath the mod: what each of its `$` calls is answered. */
const world = (
  on: On,
  answers: {
    open?: { isPlaced: false; reason: string }
    view?: { deny?: string }
    store?: Record<string, unknown>
  } = {},
): World => {
  const seen: World = { opens: [], closes: [], views: [], toasts: [], focused: [] }

  mock.clock(on, { now: NOW })
  mock.store(on, answers.store ?? {})
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', (_, e) => {
    seen.opens.push(e)

    return { value: answers.open ?? { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    seen.closes.push(e.id)

    return { value: undefined }
  })
  // No hook for `ui.scroll`: in this build the kit throws `no implementation
  // for ui.scroll` at a mod's own `$.ui.scroll` before any hook hears it, so
  // the mod treats a scroll as a nicety and the tests do not assert it.
  // The mod's own `$.ui.focus` is the event `ui.focus` under its name: a test
  // hears it by naming the plugin, and answers the event's own result.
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
const shown = (node: unknown): string => {
  if (typeof node === 'string') {
    return node
  }
  if (node === null || typeof node !== 'object') {
    return ''
  }
  const { props, children } = node as {
    props?: Record<string, unknown>
    children?: unknown[]
  }
  const own = ['label', 'text', 'source']
    .map(name => props?.[name])
    .filter((value): value is string => typeof value === 'string')

  return [...own, ...(children ?? []).map(shown)].join('\n')
}

test('the list shows every agent, on every surface', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    // A query's `key` is the whole key; its `text` a substring or a RegExp.
    expect((await ui.find({ key: `open:${FIRST}` }))?.text).toContain(
      'Kartlägg loggformatet',
    )
    expect((await ui.find({ key: `open:${LIVE}` }))?.text).toContain('arbetar')
    expect(await ui.findAll({ type: 'Button', text: /sedan/ })).toHaveLength(3)
    // The first nine rows carry a digit hotkey.
    expect((await ui.find({ key: `open:${FIRST}` }))?.props.hotkey).toBe('1')
    await ui.unmount()
  }
})

test('a row is fitted to the width: the name first, then the details', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const narrow = await $.ui.mount({
      ...PANE,
      surface,
      props: { ...PANE.props, bodyColumns: 30 },
    })
    const tight = (await narrow.find({ key: `open:${FIRST}` }))?.text

    expect(tight).toContain('Kartlägg loggformatet')
    expect(tight).not.toContain('sedan')
    await narrow.unmount()

    const wide = await $.ui.mount({
      ...PANE,
      surface,
      props: { ...PANE.props, bodyColumns: 110 },
    })
    const roomy = (await wide.find({ key: `open:${FIRST}` }))?.text

    expect(roomy).toContain('klar · 14 min sedan · 88k tokens · general-purpose')
    await wide.unmount()
  }
})

test('a row opens the workflow, Back returns to the list', async ($, on) => {
  const seen = world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${FIRST}` })
    expect(await ui.find({ key: 'back' })).toBeDefined()
    expect(await ui.find({ key: `open:${FIRST}` })).toBeUndefined()
    // The task it was given is the first thing on a finished agent's page 1.
    expect(
      (await ui.find({ type: 'Markdown', text: /which line types/ }))?.text,
    ).toContain('report')
    expect(await ui.find({ type: 'Code', text: /subagents \| head/ })).toBeDefined()

    await ui.press({ key: 'back' })
    expect(await ui.find({ key: `open:${FIRST}` })).toBeDefined()
    expect(await ui.find({ key: 'back' })).toBeUndefined()
    await ui.unmount()
  }
  // The ring is sent to Back on the way in and to the row on the way out.
  expect(seen.focused).toEqual(
    SURFACES.flatMap(() => ['back', `open:${FIRST}`]),
  )
})

test('a long workflow is paged, and no page reaches the cut', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${FIRST}` })
    const first = shown(await ui.drawn())
    const pages = Number(/Sida 1 av (\d+)/.exec(first)?.[1])

    expect(pages).toBeGreaterThan(1)
    expect(await ui.find({ key: 'older:top' })).toBeUndefined()

    for (let page = 1; page <= pages; page += 1) {
      const text = shown(await ui.drawn())

      expect(text).toContain(`Sida ${page} av ${pages}`)
      // Far under the 100,000 characters a tree draws, so nothing is cut and
      // every Button after the texts (the pager at the foot) is still there.
      expect(text.length).toBeLessThan(40_000)
      expect(text).not.toContain('not drawn')
      if (page < pages) {
        expect(await ui.find({ key: 'newer:bottom' })).toBeDefined()
        await ui.press({ key: 'newer:top' })
      }
    }
    // The last page ends in the final report and has no Next.
    expect(await ui.find({ type: 'Markdown', text: /Line types/ })).toBeDefined()
    expect(await ui.find({ key: 'newer:top' })).toBeUndefined()
    await ui.press({ key: 'older:bottom' })
    expect(shown(await ui.drawn())).toContain(`Sida ${pages - 1} av ${pages}`)
    await ui.unmount()
  }
})

test('an escape sequence in a tool result never reaches a tree', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${FIRST}` })
    const text = shown(await ui.drawn())

    // The fake result holds `ESC[32m…ESC[0m` and CRLF: one of them undrawn
    // would have refused the whole tree, and the Back button with it.
    expect(text).toContain('agent-a805a818.jsonl\nagent-a805a818.meta.json')
    expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)).toBe(false)
    await ui.unmount()
  }
})

test('a live agent shows a spinner and its running tool call', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.press({ key: `open:${LIVE}` })
    const text = shown(await ui.drawn())

    // A task still running draws a Progress with no value: a spinner on the
    // terminal, the label and its figure elsewhere, never the engine's own
    // English "Running…" beside a Swedish label.
    expect(text).toContain('Arbetar')
    expect(text).not.toContain('Running')
    expect(await ui.find({ type: 'Text', text: /kör …/ })).toBeDefined()
    await ui.unmount()
  }
})

test('each surface keeps its own place', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const phone = await $.ui.mount({ ...PANE, surface: 'mobile' })

  await desktop.press({ key: `open:${FIRST}` })
  expect(await desktop.find({ key: 'back' })).toBeDefined()
  expect(await phone.find({ key: 'back' })).toBeUndefined()
  expect(await phone.find({ key: `open:${FIRST}` })).toBeDefined()
  await desktop.unmount()
  await phone.unmount()
})

test('the widget seat draws a glance with no controls', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({
    ...PANE,
    surface: 'desktop',
    props: { ...PANE.props, placement: 'widget', anchoredEdges: ['bottom', 'right'] },
  })

  expect(await ui.findAll({ type: 'Button' })).toHaveLength(0)
  expect(shown(await ui.drawn())).toContain('3 st, 1 arbetar')
  // The seat changes: the same instance draws the full list again.
  await ui.redraw({ ...PANE.props, placement: 'dock' })
  expect(await ui.findAll({ type: 'Button', text: /sedan/ })).toHaveLength(3)
  await ui.unmount()
})

test('the language switch redraws, retitles and is kept in the store', async ($, on) => {
  const seen = world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const before = seen.opens.length

    expect((await ui.find({ key: 'language' }))?.text).toBe('English')
    await ui.press({ key: 'language' })
    expect((await ui.find({ key: 'language' }))?.text).toBe('Svenska')
    expect(shown(await ui.drawn())).toContain('Subagents')
    expect(seen.opens.slice(before)).toEqual([{ id: 'console', title: 'Subagents' }])
    // Back to Swedish for the next surface.
    await ui.press({ key: 'language' })
    expect((await ui.find({ key: 'language' }))?.text).toBe('English')
    await ui.unmount()
  }
})

test('a language kept by an earlier session is read at the start', async ($, on) => {
  world(on, { store: { language: 'en' } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(shown(await ui.drawn())).toContain('Subagents')
  await ui.unmount()
})

test('the command opens the pane, asked for and with the keyboard', async ($, on) => {
  const seen = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ran = await $.command.run({ ...RUN, args: '' })

  expect(seen.opens).toEqual([{ id: 'console', title: 'Subagenter', focus: true }])
  expect(ran).toMatchObject({
    text: 'Subagentpanelen är öppen.',
    isTextDisplayOnly: true,
  })

  const closed = await $.command.run({ ...RUN, args: 'close' })

  expect(seen.closes).toEqual(['console'])
  expect(closed.text).toBe('Subagentpanelen är stängd.')
})

test('where no surface places a pane, the command says why', async ($, on) => {
  world(on, {
    open: { isPlaced: false, reason: 'no-surface: no surface is attached' },
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })

  const ran = await $.command.run({ ...RUN, args: '' })

  expect(ran.text).toContain('no-surface: no surface is attached')
})

test('by default the pane does not open by itself', async ($, on) => {
  const seen = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(seen.opens).toHaveLength(0)
})

test(
  'with openAtStart it opens unasked, and without the keyboard',
  { options: { openAtStart: true } },
  async ($, on) => {
    const seen = world(on)
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

    expect(seen.opens).toEqual([{ id: 'console', title: 'Subagenter' }])
  },
)

test('"Show in the main view" asks the engine and says why not', async ($, on) => {
  const seen = world(on, { view: { deny: 'no agent holds the id' } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await ui.press({ key: `open:${FIRST}` })
  await ui.press({ key: 'view' })
  expect(seen.views).toEqual([FIRST])
  expect(seen.toasts).toEqual([
    'Kan inte visa den i huvudfönstret: no agent holds the id',
  ])
  await ui.unmount()
})

test('a value an earlier version stored is declined', async ($, on) => {
  world(on)
  // What older code wrote under `agents` outlives a reload: no tag, other
  // fields. The atom's shape tag reads it as the initial (an empty list).
  on('state.get', { plugin: 'console-pane', key: 'agents' }, () => ({
    value: { value: [{ name: 'old' }], version: 7 },
  }))

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(shown(await ui.drawn())).toContain('Inga subagenter än.')
    expect(await ui.findAll({ type: 'Button', text: /sedan/ })).toHaveLength(0)
    await ui.unmount()
  }
})

test('a drawing the mod leaves goes to the engine', async ($, on) => {
  world(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })

  const ui = await $.ui.mount({ ...PANE, requestId: 'other', surface: 'desktop' })
  const drawn: RenderElement = await ui.drawn()

  expect(shown(drawn)).toBe('engine')
  await ui.unmount()
})
