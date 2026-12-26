// The look of the pane, dark whatever the app's own theme is: warm in the desktop
// app, like the web page, and black with green letters in a terminal. Wraps a
// surface's own elements, so the screens in draw.tsx need not know of it.
// Markdown and Code take no color of their own and would be dark on black in a
// light app, so they are written here as plain colored texts.
import type { Color, RenderChildren } from 'claude-code'

import type { Table } from './draw'

export const BLACK = '#020403'
export const PAPER = '#0f0d0b'
export const CARD = '#161310'
export const ROW = '#1f1b16'
export const EDGE_COLOR = '#3b3024'

type Look = { text: string; strong: string; dim: string; frame: string } & Record<
  'claude' | 'warning' | 'error' | 'success' | 'suggestion' | 'inactive',
  string
>

const GREEN: Look = {
  text: '#46f07c',
  strong: '#b6ffca',
  dim: '#2fae5b',
  frame: '#2fae5b',
  claude: '#ffb454',
  warning: '#d09a4c',
  error: '#ff6a52',
  success: '#46f07c',
  suggestion: '#46f07c',
  inactive: '#2fae5b',
}

/** The colors of app/web/tokens.css. */
const WARM: Look = {
  text: '#f1e9da',
  strong: '#ffe3b3',
  dim: '#b5aa9a',
  frame: EDGE_COLOR,
  claude: '#ffb868',
  warning: '#e0a765',
  error: '#f58a78',
  success: '#63cfae',
  suggestion: '#c9a15a',
  inactive: '#b5aa9a',
}

type Props<Name extends keyof Table> = Parameters<Table[Name]>[0] & { children?: RenderChildren }

type Piece = { text: string; isStrong?: boolean; isCode?: boolean }

/** `**strong**` and `` `code` `` in one line. */
const piecesOf = (line: string): Piece[] =>
  line
    .split(/(\*\*[^*]+\*\*|`[^`]+`)/)
    .filter(part => part !== '')
    .map(part =>
      part.length > 4 && part.startsWith('**') && part.endsWith('**')
        ? { text: part.slice(2, -2), isStrong: true }
        : part.length > 2 && part.startsWith('`') && part.endsWith('`')
          ? { text: part.slice(1, -1), isCode: true }
          : { text: part },
    )

const isEmpty = (children: RenderChildren | undefined): boolean =>
  children === undefined || (Array.isArray(children) && children.length === 0)

/** A Button round a Box paints itself: it is left as it is. */
const isCard = (children: RenderChildren | undefined): boolean =>
  [children].flat(2).some(one => (one as { type?: string } | null | undefined)?.type === 'Box')

export const crt = (table: Table, isDesktop: boolean): Table => {
  const { Box, Text, Button } = table
  const look = isDesktop ? WARM : GREEN
  const colorOf = (color: Color | undefined, isDim: boolean | undefined): string =>
    color === undefined ? (isDim === true ? look.dim : look.text) : (look[color as keyof Look] ?? color)

  // An element takes its children from between its tags, never from a prop.
  const Letters = ({ dimColor, color, children, ...rest }: Props<'Text'>) => (
    <Text {...rest} color={colorOf(color, dimColor)}>
      {children}
    </Text>
  )

  const Lines = ({ text, isDim }: { text: string; isDim: boolean }) => {
    const strong = isDim ? look.dim : look.strong
    const parts: (string | ReturnType<typeof mark>)[] = []
    const mark = (written: string, isStrong: boolean) => (
      // Code, and the rows of a table, keep one width a letter.
      <Text color={strong} {...(isStrong ? { weight: 'semibold' as const } : { mono: true })}>
        {written}
      </Text>
    )
    const add = (written: string) => {
      const last = parts.at(-1)

      if (typeof last === 'string') {
        parts[parts.length - 1] = last + written
      } else {
        parts.push(written)
      }
    }
    let isCode = false

    text.split('\n').forEach((line, at) => {
      if (/^\s*(```|~~~)/.test(line)) {
        isCode = !isCode

        return
      }
      if (at > 0) {
        add('\n')
      }
      const heading = /^#{1,6}\s+(.*)$/.exec(line)

      if (isCode || line.startsWith('|')) {
        parts.push(mark(line, false))
      } else if (heading !== null) {
        const title = (heading[1] ?? '').replaceAll('**', '')

        parts.push(mark(isDesktop ? title : title.toUpperCase(), true))
      } else {
        for (const piece of piecesOf(line.replace(/^(\s*)[-*+]\s+/, '$1• '))) {
          if (piece.isStrong === true || piece.isCode === true) {
            parts.push(mark(piece.text, piece.isStrong === true))
          } else {
            add(piece.text)
          }
        }
      }
    })

    return (
      <Text color={isDim ? look.dim : look.text}>
        {parts}
      </Text>
    )
  }

  return {
    ...table,
    Box: ({ borderColor, children, ...rest }: Props<'Box'>) => (
      <Box {...rest} {...(borderColor === undefined ? {} : { borderColor: colorOf(borderColor, false) })}>
        {children}
      </Box>
    ),
    Text: Letters,
    Markdown: ({ text, dimColor }) => <Lines text={text} isDim={dimColor === true} />,
    Code: ({ source, format }) => (
      <Box borderStyle="round" borderColor={look.frame} paddingX={1}>
        <Text mono color={look.strong}>
          {format === 'diff'
            ? source.split('\n').map((line, at) => (
                <Text color={line.startsWith('+') ? look.success : line.startsWith('-') ? look.error : look.dim}>
                  {(at === 0 ? '' : '\n') + line}
                </Text>
              ))
            : source}
        </Text>
      </Box>
    ),
    Progress: ({ label, valueText }) => (
      <Text color={look.claude}>
        {isDesktop ? '● ' : '>> '}
        {label ?? ''} <Text color={look.dim}>{valueText ?? ''}</Text>
      </Text>
    ),
    // A desktop draws a Button in the app's own colors, except round a card.
    Button: ({ children, ...rest }: Props<'Button'>) => {
      if (!isDesktop && !isEmpty(children) && !isCard(children)) {
        return (
          <Button {...rest}>
            <Text color={look.text}>{children}</Text>
          </Button>
        )
      }
      if (!isDesktop || isCard(children)) {
        return isEmpty(children) ? <Button {...rest} /> : <Button {...rest}>{children}</Button>
      }
      const isPlain = rest.plain === true
      const { dimColor, label, hotkey, ...kept } = rest

      return (
        // The app draws a light key beside a hotkey: not on every row and pod.
        <Button
          {...kept}
          {...(label === undefined ? {} : { label })}
          {...(isPlain || hotkey === undefined ? {} : { hotkey })}
          plain
        >
          <Box
            {...(isPlain
              ? { backgroundColor: PAPER }
              : { backgroundColor: CARD, borderStyle: 'round' as const, borderColor: look.frame, paddingX: 1 })}
          >
            <Letters {...(dimColor === true ? { dimColor } : {})}>
              {isEmpty(children) ? label : children}
            </Letters>
          </Box>
        </Button>
      )
    },
  } as Table
}
