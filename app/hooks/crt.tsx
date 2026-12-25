// The look of the pane: a black screen with green letters, as on an old
// terminal. Wraps a surface's own elements, so the screens in draw.tsx need not
// know of it. Markdown and Code take no color of their own and would be dark on
// black in a light app, so they are written here as plain colored texts.
import type { Color, RenderChildren, ThemeKey } from 'claude-code'

import type { Table } from './draw'

export const BLACK = '#020403'
export const GREEN = '#46f07c'
export const BRIGHT = '#b6ffca'
export const DIM = '#2fae5b'
export const AMBER = '#ffb454'
export const RED = '#ff6a52'

const COLOR: Partial<Record<ThemeKey, string>> = {
  claude: AMBER,
  warning: '#d09a4c',
  error: RED,
  success: GREEN,
  suggestion: GREEN,
  inactive: DIM,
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
  const colorOf = (color: Color | undefined, isDim: boolean | undefined): string =>
    color === undefined ? (isDim === true ? DIM : GREEN) : (COLOR[color as ThemeKey] ?? color)

  // An element takes its children from between its tags, never from a prop.
  const Letters = ({ dimColor, color, children, ...rest }: Props<'Text'>) => (
    <Text mono {...rest} color={colorOf(color, dimColor)}>
      {children}
    </Text>
  )

  const Lines = ({ text, isDim }: { text: string; isDim: boolean }) => {
    const strong = isDim ? DIM : BRIGHT
    const parts: (string | ReturnType<typeof mark>)[] = []
    const mark = (written: string, isStrong: boolean) => (
      <Text color={strong} {...(isStrong ? { weight: 'semibold' as const } : {})}>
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

      if (isCode) {
        parts.push(mark(line, false))
      } else if (heading !== null) {
        parts.push(mark((heading[1] ?? '').replaceAll('**', '').toUpperCase(), true))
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
      <Text mono color={isDim ? DIM : GREEN}>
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
      <Box borderStyle="round" borderColor={DIM} paddingX={1}>
        <Text mono color={BRIGHT}>
          {format === 'diff'
            ? source.split('\n').map((line, at) => (
                <Text color={line.startsWith('+') ? GREEN : line.startsWith('-') ? RED : DIM}>
                  {(at === 0 ? '' : '\n') + line}
                </Text>
              ))
            : source}
        </Text>
      </Box>
    ),
    Progress: ({ label, valueText }) => (
      <Text mono color={AMBER}>
        {'>> '}
        {label ?? ''} <Text color={DIM}>{valueText ?? ''}</Text>
      </Text>
    ),
    // A desktop draws a Button in the app's own colors, except round a card.
    Button: ({ children, ...rest }: Props<'Button'>) => {
      if (!isDesktop && !isEmpty(children) && !isCard(children)) {
        return (
          <Button {...rest}>
            <Text color={GREEN}>{children}</Text>
          </Button>
        )
      }
      if (!isDesktop || isCard(children)) {
        return isEmpty(children) ? <Button {...rest} /> : <Button {...rest}>{children}</Button>
      }
      const { dimColor, label, ...kept } = rest

      return (
        <Button {...kept} {...(label === undefined ? {} : { label })} plain>
          <Box backgroundColor={BLACK}>
            <Letters {...(dimColor === true ? { dimColor } : {})}>
              {isEmpty(children) ? (rest.plain === true ? label : `[ ${label} ]`) : children}
            </Letters>
          </Box>
        </Button>
      )
    },
  } as Table
}
