// The hall of the desktop app: how the pods are set out under Claude, and what
// is drawn besides the pods. Everything is measured in CSS pixels and sits in
// pictures, texts too, so the pipe runs unbroken from pod to pod.
import { CORE_HEIGHT } from './core'
import { AMBER, BLACK, BRIGHT, DIM, GREEN, RED } from './crt'
import { linear, n } from './pods'
import type { PodKind } from './pods'

/** The hall's own pod is 228 by 266. */
const TALL = 266 / 228
/** Eight units of the core's picture for every pod of 140 and its gap. */
const TILE = 148
/** One cell of the desktop app is a little wider than this. */
const CELL = 7.2
const LABEL = 38

export type Hall = {
  /** Pods of those at work, large, in the first row. */
  inFront: number
  front: number
  inRow: number
  small: number
  width: number
  coreHeight: number
}

/** How many pods to a row and how wide, so that both kinds of row end alike. */
export const hallFor = (columns: number): Hall => {
  const room = Math.max(280, Math.min(1500, columns * CELL))
  const inFront = Math.max(2, Math.min(6, Math.round(room / 230)))
  const front = Math.min(240, Math.floor(room / inFront))
  const width = front * inFront
  const inRow = Math.max(inFront, Math.round(width / 146))

  return {
    inFront,
    front,
    inRow,
    small: width / inRow,
    width,
    coreHeight: Math.round((CORE_HEIGHT * front) / TILE),
  }
}

export const tallOf = (width: number): number => Math.round(width * TALL)
export const labelHeight = (width: number): number => (width > 180 ? LABEL + 6 : LABEL)

const escaped = (text: string): string =>
  text.replace(/[&<>"]/g, sign => `&#${sign.charCodeAt(0)};`)

const COLORS: Record<PodKind, [string, string]> = {
  on: [AMBER, GREEN],
  dim: ['#d09a4c', DIM],
  open: [GREEN, DIM],
  red: [RED, RED],
  off: [DIM, DIM],
}

/** The name and one line more, under a pod. */
export const labelSvg = (kind: PodKind, name: string, under: string, width: number): string => {
  const isLarge = width > 180
  const size = isLarge ? 14 : 12
  const most = Math.max(6, Math.floor((width - 14) / (size * 0.61)))
  const cut = (text: string): string => (text.length > most ? `${text.slice(0, most - 1)}…` : text)
  const row = (text: string, y: number, color: string, weight: number): string =>
    `<text x="8" y="${y}" fill="${color}" font-weight="${weight}">${escaped(cut(text))}</text>`

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${labelHeight(width)}" font-family="Consolas,Menlo,'DejaVu Sans Mono','Courier New',monospace" font-size="${size}">` +
    `<rect width="100%" height="100%" fill="${BLACK}"/>${row(name, size + 1, COLORS[kind][0], 700)}${row(under, size * 2 + 5, COLORS[kind][1], 400)}</svg>`
  )
}

/** The pipe where no pod hangs. */
export const railSvg = (width: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-114 -148 228 266" width="${n(width)}" height="${tallOf(width)}"><defs>${linear('pipe', [0, -146], [0, -124], '#0a0c0e', '#3d464b', '#15191c', '#050607')}</defs>` +
  `<rect x="-114" y="-148" width="228" height="266" fill="${BLACK}"/><path d="M-114 -144H114V-126H-114Z" fill="url(#pipe)"/><path d="M-80 -148v26M-28 -148v26M28 -148v26M80 -148v26" stroke="#39434a" stroke-width="9"/></svg>`

/** `> SUBAGENTS` with a cursor that blinks. */
export const titleSvg = (title: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="190" height="24" font-family="Consolas,Menlo,'DejaVu Sans Mono','Courier New',monospace" font-size="17" font-weight="700"><rect width="100%" height="100%" fill="${BLACK}"/>` +
  `<text y="17" fill="${BRIGHT}" xml:space="preserve">&gt; ${escaped(title)}<tspan fill="${GREEN}">█<animate attributeName="fill" values="${GREEN};${BLACK}" calcMode="discrete" dur="1.1s" repeatCount="indefinite"/></tspan></text></svg>`
