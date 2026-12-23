// Text helpers of the pane: cleaning, cutting, sizes and durations.
import { count, fill } from './strings'
import type { Words } from './strings'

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

/**
 * Cuts a long Markdown text into parts of at most `size` characters, at a
 * paragraph or a line where one is near. A code fence cut in two is closed and
 * opened again, so each part draws on its own.
 */
export const splitText = (text: string, size: number): string[] => {
  const parts: string[] = []
  let rest = text
  let fence = ''

  while (rest.length > size) {
    const window = rest.slice(0, size)
    const paragraph = window.lastIndexOf('\n\n')
    const line = window.lastIndexOf('\n')
    const at = paragraph > size / 2 ? paragraph : line > size / 2 ? line : head(rest, size).length
    const part = fence + rest.slice(0, at)
    const open = (part.match(/^ {0,3}```.*$/gm) ?? []).length % 2 === 1

    parts.push(open ? `${part}\n\`\`\`` : part)
    fence = open ? '```\n' : ''
    rest = rest.slice(at).replace(/^\n+/, '')
  }
  parts.push(fence + rest)

  return parts
}

/** 950, 4,2k, 88k, 1,3M: the comma or the point is the language's. */
export const compact = (n: number, words: Words): string => {
  const point = (text: string): string =>
    words.app.otherLanguage === 'English' ? text.replace('.', ',') : text

  return n < 1000
    ? String(n)
    : n < 999_500
      ? point(`${(n / 1000).toFixed(n < 9_950 ? 1 : 0)}k`)
      : point(`${(n / 1_000_000).toFixed(1)}M`)
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** 12 s, 3 min 5 s, 1 tim 4 min, 2 dygn. */
export const duration = (ms: number, words: Words): string => {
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
export const roughly = (ms: number, words: Words): string =>
  ms >= MINUTE && ms < HOUR
    ? fill(words.time.minutesOnly, { m: Math.floor(ms / MINUTE) })
    : duration(ms, words)

export const ago = (ms: number, words: Words): string =>
  ms < 10_000 ? words.time.justNow : fill(words.time.ago, { duration: roughly(ms, words) })

/** "claude-fable-5-2" as people say it: "Fable 5.2". */
export const modelName = (id: string): string => {
  const parts = /^claude-([a-z])([a-z]*)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{6,8})?(?:\[.*\])?$/.exec(id)

  return parts === null
    ? id
    : `${parts[1]?.toUpperCase()}${parts[2]}\u00a0${parts[3]}${parts[4] === undefined ? '' : `.${parts[4]}`}`
}
