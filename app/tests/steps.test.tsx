// The parts with no pane in them: a log's lines to steps, steps to pages, and
// the words.
import { expect, test } from 'claude-code/testing'

import type { ConsoleRow } from '../types'
import { addLines, callOf, newStory, pagesOf, sentence } from '../hooks/steps'
import { wordsFor } from '../hooks/strings'
import { clean, compact, duration, firstLines, modelName, oneLine, splitText } from '../hooks/text'
import { answer, attachment, call, prompt, text, thinking } from './world'

const sv = wordsFor('sv')
const en = wordsFor('en')

const rowsOf = (
  log: readonly (object | string)[],
  opened: readonly string[] = [],
  isDone = true,
): ConsoleRow[] => {
  const story = newStory()

  addLines(story, log.map(row => (typeof row === 'string' ? row : JSON.stringify(row))))

  return pagesOf(story, new Set(opened), { isOver: isDone, isDone }, (_, id) => id).pages.flat()
}

const kinds = (rows: readonly ConsoleRow[]): string[] =>
  rows.map(row => (row.kind === 'prompt' ? `prompt:${row.role}` : row.kind))

test('a call as a sentence, done and under way', () => {
  for (const [tool, input, done, now] of [
    ['Read', { file_path: '/a/b/SPEC.md' }, 'Läste SPEC.md', 'Läser SPEC.md…'],
    ['Read', { file_path: 'C:\\shop\\bild.PNG' }, 'Tittade på bilden bild.PNG', 'Läser bild.PNG…'],
    ['Bash', { command: 'npm test' }, 'Körde npm test', 'Kör npm test…'],
    ['Bash', { command: 'x', description: 'Kör testerna' }, 'Körde ett kommando: Kör testerna', 'Kör ett kommando: Kör testerna…'],
    ['Grep', { pattern: 'eval', path: '/a/src' }, 'Sökte efter ”eval” i src', 'Söker efter ”eval”…'],
    ['WebFetch', { url: 'https://user:pw@example.com:8080/x' }, 'Hämtade en sida från example.com', 'Hämtar en sida från example.com…'],
    ['Task', { description: 'Rita ikoner' }, 'Tog hjälp av subagenten Rita ikoner', 'Tar hjälp av subagenten Rita ikoner…'],
    ['Workflow', { script: 'x' }, 'Startade ett arbetsflöde', 'Startar ett arbetsflöde…'],
    ['mcp__claude_ai_Google_Drive__read_file', {}, 'Använde read file från Google Drive', 'Använder read file från Google Drive…'],
    ['SomethingNew', {}, 'Använde verktyget SomethingNew', 'Använder verktyget SomethingNew…'],
  ] as const) {
    expect(sentence(sv, callOf(tool, input), false)).toBe(done)
    expect(sentence(sv, callOf(tool, input), true)).toBe(now)
  }
  expect(sentence(en, callOf('Read', { file_path: 'a.ts', offset: 5, limit: 10 }), false)).toBe(
    'Read a.ts, lines 5–14',
  )
})

test('input of the wrong shape is no reason to stop', () => {
  for (const input of [{}, { file_path: 7 }, { command: null }, { pattern: [1, 2] }, { url: '' }]) {
    for (const tool of ['Read', 'Bash', 'Grep', 'WebFetch', 'Edit', 'Write', 'Workflow', 'constructor']) {
      expect(typeof sentence(sv, callOf(tool, input), true)).toBe('string')
    }
  }
})

test('thoughts without words in a row are one row, with words their own', () => {
  const rows = rowsOf([
    prompt(100, 'Gör det.'),
    thinking(90, 2000),
    thinking(80, 3000),
    thinking(70, 1000, 'I should look first.'),
    text(60, 'Klart.', 'end_turn'),
  ])

  expect(kinds(rows)).toEqual(['prompt:task', 'thinking', 'thinking', 'report'])
  expect(rows[1]).toMatchObject({ durationMs: 5000, text: '' })
  expect(rows[2]).toMatchObject({ text: 'I should look first.' })
})

test('the last text is the report only of an agent that is done', () => {
  const log = [prompt(100, 'Gör det.'), text(60, 'Jag börjar.')]

  expect(kinds(rowsOf(log, [], true))).toEqual(['prompt:task', 'report'])
  expect(kinds(rowsOf(log, [], false))).toEqual(['prompt:task', 'text'])
})

test('a report that was refused is a failed step, the next one is the report', () => {
  const rows = rowsOf([
    prompt(100, 'Gör det.'),
    call(90, 'toolu_1', 'StructuredOutput', { done: 1 }),
    answer(89, 'toolu_1', 'done must be a list', true),
    call(80, 'toolu_2', 'StructuredOutput', { openQuestions: ['Vilken färg?'] }),
    answer(79, 'toolu_2', 'ok'),
  ])

  expect(kinds(rows)).toEqual(['prompt:task', 'tool', 'report'])
  expect(rows[1]).toMatchObject({ isError: true, got: 'done must be a list' })
  expect(rows[2]).toMatchObject({ text: '**Open questions**\n\n- Vilken färg?' })
})

test('what is said to the agent on the way, and news from others', () => {
  const rows = rowsOf([
    prompt(100, 'Gör det.'),
    text(90, 'Jag börjar.'),
    prompt(80, 'Glöm inte testerna.'),
    prompt(
      70,
      '<task-notification><task-id>a9</task-id><status>completed</status><summary>Agent "Rita" finished</summary></task-notification>',
    ),
  ])

  expect(kinds(rows)).toEqual(['prompt:task', 'text', 'prompt:later', 'note'])
  expect(rows[3]).toMatchObject({ sort: 'notice', text: 'Agent "Rita" finished' })
})

test('a torn line, a foreign line and injected context', () => {
  const story = newStory()

  addLines(story, [
    '',
    '{"type":"user","mess',
    'not json at all',
    '[1,2]',
    'null',
    JSON.stringify(attachment(5)),
    JSON.stringify({ type: 'data-flow-records', records: [] }),
    JSON.stringify(prompt(4, 'Hej')),
  ])
  expect(story.steps).toHaveLength(1)
  expect(story.hidden).toBe(1)
})

test('an answer with no call in sight is left out, a call with no answer waits', () => {
  const log = [answer(100, 'toolu_gone', 'text'), call(90, 'toolu_1', 'Bash', { command: 'sleep 99' })]

  expect(rowsOf(log, [], false)).toMatchObject([{ kind: 'tool', isRunning: true }])
  // In a log that has ended nothing is still running.
  expect(rowsOf(log, [], true)).toMatchObject([{ kind: 'tool', isRunning: false }])
})

test('a very long text is drawn in parts, and nothing of it is lost', () => {
  const long = Array.from({ length: 900 }, (_, n) => `Rad ${n} i rapporten.`).join('\n\n')
  const rows = rowsOf([prompt(100, 'Gör det.'), call(90, 'toolu_1', 'SubagentHandback', { message: long })])
  const parts = rows.filter(row => row.kind === 'report')

  expect(parts.length).toBeGreaterThan(2)
  expect(new Set(parts.map(part => part.id)).size).toBe(parts.length)
  expect(parts.map(part => (part.kind === 'report' ? part.text : '')).join('\n\n')).toBe(long)
})

test('a code fence cut in two is closed and opened again', () => {
  const code = `Så här:\n\n\`\`\`js\n${'const a = 1\n'.repeat(1500)}\`\`\`\n\nKlart.`

  for (const part of splitText(code, 6000)) {
    expect((part.match(/^```/gm) ?? []).length % 2).toBe(0)
    expect(part.length).toBeLessThan(6100)
  }
})

test('cleaning, cutting and counting', () => {
  expect(clean('\u001b[31mröd\u001b[0m\r\nrad\u0000\u0007')).toBe('röd\nrad\ufffd\ufffd')
  expect(clean('\u001b]0;titel\u0007text')).toBe('text')
  // Marks that turn the text around could make a command read as another.
  expect(clean('rm \u202egnp.exe')).toBe('rm gnp.exe')
  expect(oneLine('  en\n\ttvå   tre ', 20)).toBe('en två tre')
  // Never half of an emoji.
  expect(oneLine(`${'a'.repeat(8)}😀😀`, 10)).toBe(`${'a'.repeat(8)}…`)
  expect(firstLines('1\n2\n3\n4\n', 3, 100)).toEqual({ text: '1\n2\n3', more: 1 })
  expect(duration(45_000, sv)).toBe('45\u00a0s')
  expect(duration(125_000, sv)).toBe('2\u00a0min 5\u00a0s')
  expect(duration(3_900_000, sv)).toBe('1\u00a0tim 5\u00a0min')
  expect(duration(50 * 3_600_000, sv)).toBe('2\u00a0dygn')
  expect(compact(4211, sv)).toBe('4,2k')
  expect(compact(4211, en)).toBe('4.2k')
  expect(compact(88_473, sv)).toBe('88k')
  expect(modelName('claude-fable-5-2')).toBe('Fable\u00a05.2')
  expect(modelName('something-else')).toBe('something-else')
})

test('both languages have every text, with the same places to fill', () => {
  const places = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort()

  for (const [group, texts] of Object.entries(sv)) {
    const other = en[group as keyof typeof en] as Record<string, string>

    expect(Object.keys(other)).toEqual(Object.keys(texts))
    for (const [name, words] of Object.entries(texts)) {
      expect(other[name]).not.toBe('')
      expect(places(other[name] ?? '')).toEqual(places(words))
    }
  }
})
