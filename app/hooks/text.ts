// Text helpers of the pane: cleaning, cutting, sizes and durations.
import { count, fill, words } from './strings'

const ANSI =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g
// Marks that turn the reading order of the text around them: invisible, and
// able to make a command read as another one.
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * What the engine takes as text: tab and newline are the only control
 * characters a Text, Markdown, Code or label may hold. Anything else refuses
 * the WHOLE tree, so every string is cleaned as it is read from a file.
 */
export const clean = (text: string): string =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(ANSI, '')
    .replace(CONTROL, '\ufffd')
    .replace(BIDI, '')

/** The first `max` characters, never half of a surrogate pair. */
export const head = (text: string, max: number): string => {
  if (text.length <= max) {
    return text
  }
  const code = text.charCodeAt(max - 1)
  const isHalf = code >= 0xd800 && code <= 0xdbff

  return text.slice(0, isHalf ? max - 1 : max)
}

/** One line of at most `max` characters, cleaned. */
export const oneLine = (text: string, max: number): string => {
  // Cut before cleaning: a tool's input may hold a whole file.
  const line = clean(head(text, max * 4 + 200))
    .replace(/\s+/g, ' ')
    .trim()

  return line.length <= max ? line : `${head(line, max - 1).trimEnd()}…`
}

/** The first `lines` lines, of at most `max` characters, and how many follow. */
export const firstLines = (
  text: string,
  lines: number,
  max: number,
): { text: string; more: number } => {
  const all = text.replace(/\s+$/, '').split('\n')
  const kept = all.slice(0, lines).join('\n')
  const shown = head(kept, max)

  return {
    text: shown.length < kept.length ? `${shown}…` : shown,
    more: Math.max(0, all.length - lines),
  }
}

const FENCE = /^ {0,3}```/
/** The line under a Markdown table's head: `| --- | :-: |`. */
const TABLE_RULE = /^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/

/** The head of the table that `part` ends inside of, to repeat over its rest. */
const headOfTable = (part: string): string => {
  const lines = part.split('\n')
  let from = lines.length

  while (from > 0 && lines[from - 1]?.includes('|')) {
    from -= 1
  }

  return TABLE_RULE.test(lines[from + 1] ?? '') ? `${lines[from]}\n${lines[from + 1]}\n` : ''
}

/**
 * Cuts a long Markdown text into parts of at most `size` characters, at a
 * paragraph or a line where one is near. A code fence cut in two is closed and
 * opened again, and a table gets its head again, so each part draws on its own.
 */
export const splitText = (text: string, size: number): string[] => {
  const parts: string[] = []
  let rest = text
  let opening = ''

  while (rest.length > size) {
    const window = rest.slice(0, size)
    const paragraph = window.lastIndexOf('\n\n')
    const line = window.lastIndexOf('\n')
    const at = paragraph > size / 2 ? paragraph : line > size / 2 ? line : head(rest, size).length
    const part = opening + rest.slice(0, at)
    const open = (part.match(/^ {0,3}```.*$/gm) ?? []).length % 2 === 1

    const isInTable = !open && /^\n[^\n]*\|/.test(rest.slice(at, at + size))

    parts.push(open ? `${part}\n\`\`\`` : part)
    opening = open ? '```\n' : isInTable ? headOfTable(part) : ''
    rest = rest.slice(at).replace(/^\n+/, '')
  }
  parts.push(opening + rest)

  return parts
}

// ---------------------------------------------------------------------------
// Tables on the terminal. It lays a Markdown table out for the whole window's
// width, not the pane's: beside the chat every row of it would wrap to pieces.
// ---------------------------------------------------------------------------

const WIDE =
  /\p{Emoji_Presentation}|[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/gu

/** How many cells of the terminal a text takes. */
const cellsOf = (text: string): number => [...text].length + (text.match(WIDE) ?? []).length

const splitRow = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map(cell => cell.replace(/\\\|/g, '|').trim())

/** A cell without its Markdown marks: in columns they would show as they are. */
const unmarked = (cell: string): string =>
  cell.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '')

/** One table: in columns where they fit in `width` cells, else row by row. */
const fittedTable = (table: readonly string[][], width: number): string => {
  const [names = [], ...body] = table
  const plain = table.map(row => names.map((_, at) => unmarked(row[at] ?? '')))
  const widths = names.map((_, at) => Math.max(...plain.map(row => cellsOf(row[at] ?? ''))))

  if (widths.reduce((sum, one) => sum + one + 2, -2) <= width) {
    const [head = '', ...rows] = plain.map(row =>
      row
        .map((cell, at) => cell + ' '.repeat((widths[at] ?? 0) - cellsOf(cell)))
        .join('  ')
        .trimEnd(),
    )
    const rule = widths.map(one => '─'.repeat(one)).join('  ')

    return ['```', head, rule, ...rows, '```'].join('\n')
  }

  return body
    .map(row => {
      const [title = '', ...others] = names
        .map((name, at) => ({ name, cell: row[at] ?? '' }))
        .filter(one => one.cell !== '')
        .map((one, at) => (at === 0 || one.name === '' ? one.cell : `${one.name}: ${one.cell}`))
      // Marks inside bold text would not be read as marks.
      const first = title === '' || /[*`[]/.test(title) ? title : `**${title}**`

      return [`- ${first}`, ...others.map(one => `  - ${one}`)].join('\n')
    })
    .join('\n')
}

/** The Markdown with each table in it written so that it fits in `width` cells. */
export const fitTables = (text: string, width: number): string => {
  if (!text.includes('|')) {
    return text
  }
  const lines = text.split('\n')
  const fitted: string[] = []
  let isCode = false

  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? ''

    if (FENCE.test(line)) {
      isCode = !isCode
    }
    if (isCode || !line.includes('|') || !TABLE_RULE.test(lines[at + 1] ?? '')) {
      fitted.push(line)
      continue
    }
    const table = [splitRow(line)]

    for (at += 2; lines[at]?.includes('|'); at += 1) {
      table.push(splitRow(lines[at] ?? ''))
    }
    at -= 1
    fitted.push('', fittedTable(table, width), '')
  }

  return fitted.join('\n')
}

/** 950, 4.2k, 88k, 1.3M. */
export const compact = (n: number): string =>
  n < 1000
    ? String(n)
    : n < 999_500
      ? `${(n / 1000).toFixed(n < 9_950 ? 1 : 0)}k`
      : `${(n / 1_000_000).toFixed(1)}M`

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** 12 s, 3 min 5 s, 1 h 4 min, 2 days. */
export const duration = (ms: number): string => {
  const { time } = words
  const seconds = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(seconds / 60)

  return seconds < 60
    ? fill(time.seconds, { s: seconds })
    : seconds < 3600
      ? seconds % 60 === 0
        ? fill(time.minutesOnly, { m: minutes })
        : fill(time.minutes, { m: minutes, s: seconds % 60 })
      : ms < DAY
        ? fill(time.hours, { h: Math.floor(minutes / 60), m: minutes % 60 })
        : count(time.days_one, time.days_other, Math.floor(ms / DAY))
}

/** The same without the seconds once it is a minute or more. */
export const roughly = (ms: number): string =>
  ms >= MINUTE && ms < HOUR
    ? fill(words.time.minutesOnly, { m: Math.floor(ms / MINUTE) })
    : duration(ms)

export const ago = (ms: number): string =>
  ms < 10_000 ? words.time.justNow : fill(words.time.ago, { duration: roughly(ms) })

/** "claude-fable-5-2" as people say it: "Fable 5.2". */
export const modelName = (id: string): string => {
  const parts = /^claude-([a-z])([a-z]*)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{6,8})?(?:\[.*\])?$/.exec(id)

  return parts === null
    ? id
    : `${parts[1]?.toUpperCase()}${parts[2]}\u00a0${parts[3]}${parts[4] === undefined ? '' : `.${parts[4]}`}`
}
