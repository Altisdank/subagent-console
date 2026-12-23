// The parts with no pane in them: a log's lines to steps, steps to pages, and
// the words.
import { expect, test } from 'claude-code/testing'

import type { ConsoleRow } from '../types'
import { addLines, callOf, newStory, pagesOf, sentence } from '../hooks/steps'
import { count, fill, words } from '../hooks/strings'
import {
  clean,
  compact,
  duration,
  firstLines,
  fitTables,
  modelName,
  oneLine,
  splitText,
} from '../hooks/text'
import { answer, attachment, call, prompt, text, thinking } from './world'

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
    ['Read', { file_path: '/a/b/SPEC.md' }, 'Read SPEC.md', 'Reading SPEC.md…'],
    ['Read', { file_path: 'C:\\shop\\photo.PNG' }, 'Looked at the image photo.PNG', 'Reading photo.PNG…'],
    ['Bash', { command: 'npm test' }, 'Ran npm test', 'Running npm test…'],
    ['Bash', { command: 'x', description: 'Run the tests' }, 'Ran a command: Run the tests', 'Running a command: Run the tests…'],
    ['Grep', { pattern: 'eval', path: '/a/src' }, 'Searched for “eval” in src', 'Searching for “eval”…'],
    ['WebFetch', { url: 'https://user:pw@example.com:8080/x' }, 'Fetched a page from example.com', 'Fetching a page from example.com…'],
    ['Task', { description: 'Draw icons' }, 'Started the subagent Draw icons', 'Starting the subagent Draw icons…'],
    ['Workflow', { script: 'x' }, 'Started a workflow', 'Starting a workflow…'],
    ['mcp__claude_ai_Google_Drive__read_file', {}, 'Used read file from Google Drive', 'Using read file from Google Drive…'],
    ['SomethingNew', {}, 'Used the tool SomethingNew', 'Using the tool SomethingNew…'],
  ] as const) {
    expect(sentence(callOf(tool, input), false)).toBe(done)
    expect(sentence(callOf(tool, input), true)).toBe(now)
  }
  expect(sentence(callOf('Read', { file_path: 'a.ts', offset: 5, limit: 10 }), false)).toBe(
    'Read a.ts, lines 5–14',
  )
})

test('input of the wrong shape is no reason to stop', () => {
  for (const input of [{}, { file_path: 7 }, { command: null }, { pattern: [1, 2] }, { url: '' }]) {
    for (const tool of ['Read', 'Bash', 'Grep', 'WebFetch', 'Edit', 'Write', 'Workflow', 'constructor']) {
      expect(typeof sentence(callOf(tool, input), true)).toBe('string')
    }
  }
})

test('thoughts without words in a row are one row, with words their own', () => {
  const rows = rowsOf([
    prompt(100, 'Do it.'),
    thinking(90, 2000),
    thinking(80, 3000),
    thinking(70, 1000, 'I should look first.'),
    text(60, 'All done.', 'end_turn'),
  ])

  expect(kinds(rows)).toEqual(['prompt:task', 'thinking', 'thinking', 'report'])
  expect(rows[1]).toMatchObject({ durationMs: 5000, text: '' })
  expect(rows[2]).toMatchObject({ text: 'I should look first.' })
})

test('the last text is the report only of an agent that is done', () => {
  const log = [prompt(100, 'Do it.'), text(60, 'I begin.')]

  expect(kinds(rowsOf(log, [], true))).toEqual(['prompt:task', 'report'])
  expect(kinds(rowsOf(log, [], false))).toEqual(['prompt:task', 'text'])
})

test('a report that was refused is a failed step, the next one is the report', () => {
  const rows = rowsOf([
    prompt(100, 'Do it.'),
    call(90, 'toolu_1', 'StructuredOutput', { done: 1 }),
    answer(89, 'toolu_1', 'done must be a list', true),
    call(80, 'toolu_2', 'StructuredOutput', { openQuestions: ['Which colour?'] }),
    answer(79, 'toolu_2', 'ok'),
  ])

  expect(kinds(rows)).toEqual(['prompt:task', 'tool', 'report'])
  expect(rows[1]).toMatchObject({ isError: true, got: 'done must be a list' })
  expect(rows[2]).toMatchObject({ text: '**Open questions**\n\n- Which colour?' })
})

test('what is said to the agent on the way, and news from others', () => {
  const rows = rowsOf([
    prompt(100, 'Do it.'),
    text(90, 'I begin.'),
    prompt(80, 'Do not forget the tests.'),
    prompt(
      70,
      '<task-notification><task-id>a9</task-id><status>completed</status><summary>Agent "Draw" finished</summary></task-notification>',
    ),
  ])

  expect(kinds(rows)).toEqual(['prompt:task', 'text', 'prompt:later', 'note'])
  expect(rows[3]).toMatchObject({ sort: 'notice', text: 'Agent "Draw" finished' })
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
    JSON.stringify(prompt(4, 'Hello')),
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
  const long = Array.from({ length: 900 }, (_, n) => `Row ${n} of the report.`).join('\n\n')
  const rows = rowsOf([prompt(100, 'Do it.'), call(90, 'toolu_1', 'SubagentHandback', { message: long })])
  const parts = rows.filter(row => row.kind === 'report')

  expect(parts.length).toBeGreaterThan(2)
  expect(new Set(parts.map(part => part.id)).size).toBe(parts.length)
  expect(parts.map(part => (part.kind === 'report' ? part.text : '')).join('\n\n')).toBe(long)
})

test('a code fence cut in two is closed and opened again', () => {
  const code = `Like this:\n\n\`\`\`js\n${'const a = 1\n'.repeat(1500)}\`\`\`\n\nDone.`

  for (const part of splitText(code, 6000)) {
    expect((part.match(/^```/gm) ?? []).length % 2).toBe(0)
    expect(part.length).toBeLessThan(6100)
  }
})

test('cleaning, cutting and counting', () => {
  expect(clean('\u001b[31mröd\u001b[0m\r\nrad\u0000\u0007')).toBe('röd\nrad\ufffd\ufffd')
  expect(clean('\u001b]0;title\u0007text')).toBe('text')
  // Marks that turn the text around could make a command read as another.
  expect(clean('rm \u202egnp.exe')).toBe('rm gnp.exe')
  expect(oneLine('  en\n\ttvå   tre ', 20)).toBe('en två tre')
  // Never half of an emoji.
  expect(oneLine(`${'a'.repeat(8)}😀😀`, 10)).toBe(`${'a'.repeat(8)}…`)
  expect(firstLines('1\n2\n3\n4\n', 3, 100)).toEqual({ text: '1\n2\n3', more: 1 })
  expect(duration(45_000)).toBe('45\u00a0s')
  expect(duration(125_000)).toBe('2\u00a0min 5\u00a0s')
  expect(duration(3_900_000)).toBe('1\u00a0h 5\u00a0min')
  expect(duration(50 * 3_600_000)).toBe('2\u00a0days')
  expect(compact(4211)).toBe('4.2k')
  expect(compact(88_473)).toBe('88k')
  expect(modelName('claude-fable-5-2')).toBe('Fable\u00a05.2')
  expect(modelName('something-else')).toBe('something-else')
})

test('a table is written to fit the pane: in columns, or row by row', () => {
  const table = '| File | Status |\n| --- | :-: |\n| `a.ts` | **fixed** |\n| b \\| c | ✅ |'

  // Room for it: columns, with no marks of Markdown left in them.
  expect(fitTables(`Here:\n${table}\nDone.`, 40)).toBe(
    'Here:\n\n```\nFile   Status\n─────  ──────\na.ts   fixed\nb | c  ✅\n```\n\nDone.',
  )
  // No room: each row an item, every cell with its column's name.
  expect(fitTables(table, 10)).toBe('\n- `a.ts`\n  - Status: **fixed**\n- **b | c**\n  - Status: ✅\n')
  // Not a table: a pipe in a text, and a table that a code block shows.
  for (const text of ['a | b\nc | d', `\`\`\`\n${table}\n\`\`\``]) {
    expect(fitTables(text, 10)).toBe(text)
  }
})

test('a table cut in two has its head on both parts', () => {
  const rows = Array.from({ length: 200 }, (_, n) => `| file-${n}.ts | the finding in file ${n} |`)
  const parts = splitText(['| File | Finding |', '| --- | --- |', ...rows].join('\n'), 3000)

  expect(parts.length).toBeGreaterThan(2)
  for (const part of parts) {
    expect(part.startsWith('| File | Finding |\n| --- | --- |\n| file-')).toBe(true)
  }
  expect(parts.join('\n').match(/the finding/g)).toHaveLength(200)
})

test('a log that repeats a uuid or leaves it out: every step has an id of its own', () => {
  const rows = rowsOf(
    ['u1', 'u1', undefined, undefined].map((uuid, n) => ({
      ...call(100 - n, `toolu_${n}`, 'Bash', { command: `echo ${n}` }),
      uuid,
    })),
  )

  expect(new Set(rows.map(row => row.id)).size).toBe(4)
})

test('every place in a text is filled, and a count has a form for one', () => {
  expect(fill('{a} of {b}{c}', { a: 1, b: 'two' })).toBe('1 of two')
  expect(count(words.block.moreLines_one, words.block.moreLines_other, 1)).toBe('+1 line')
  expect(count(words.block.moreLines_one, words.block.moreLines_other, 2)).toBe('+2 lines')
})

test('shell commands are said in plain words, like on the web page', () => {
  const say = (command: string, isRunning = false): string =>
    sentence(callOf('Bash', { command }), isRunning)

  expect(say('ls docs')).toBe('Ran ls docs')
  expect(say('cd /work/invented && npm test 2>&1 | tail -5; echo done')).toContain('Ran the tests')
  expect(say('sed -n 1,200p src/a.mjs; sed -n 1,80p src/deep/b.mjs | head')).toBe('Read a.mjs and b.mjs')
  expect(say('python3 tools/make-report.py --long-option value --other x', true)).toBe('Running the script make-report.py…')
  expect(say('frobnicate --with a --lot of --unknown words --and=more things')).toContain('Ran a command: frobnicate')
})
