// The hall of the desktop app, after app/web/ui/podscene.mjs: Claude in the
// middle, pods on both sides, and a wall of small lights behind. It is one scene
// cut into upright tiles that stand edge to edge, one for each pod, so that every
// pod is a Button of its own while pipes and hoses run on from tile to tile.
import { WHEEL_DEFS, wheel } from './core'
import type { Hose } from './core'
import { exitSvg } from './exit'
import { line, linear, n, podSvg, radial } from './pods'
import type { Exit, PodKind } from './pods'

// The scene's own units.
const TILE = 160
const TALL = 216
const MIDDLE = 220
const POD_SCALE = 0.752
/** One cell of the desktop app is a little wider than this. */
const CELL = 7.2

export type Place = { column: number; row: number }

export type Scene = {
  /** Pods on each side of Claude, and rows of them. */
  side: number
  rows: number
  /** Where each pod hangs, the first one's place first. */
  places: Place[]
  /** CSS pixels, whole ones, so that no gap shows between tiles. */
  tileWidth: number
  tileHeight: number
  middleWidth: number
}

export const roomOf = (columns: number): number => Math.max(270, Math.min(1700, Math.floor(columns * CELL)))

export const sceneFor = (columns: number, pods: number): Scene => {
  const room = roomOf(columns)
  const most = Math.max(1, Math.min(5, Math.round((room / 2 - MIDDLE / 2) / 165)))
  const side = Math.max(1, Math.min(most, Math.ceil(pods / 2)))
  const scale = Math.min(1.25, room / (side * 2 * TILE + MIDDLE))
  const rows = Math.max(1, Math.ceil(pods / (side * 2)))
  // With two full rows the first ones hang in the lower: Claude is right above them.
  const order = Array.from({ length: rows }, (_, row) => row)

  if (pods >= side * 4) {
    order.splice(0, 2, 1, 0)
  }

  return {
    side,
    rows,
    // From Claude and outwards, left and right in turn.
    places: order.flatMap(row =>
      Array.from({ length: side }, (_, out) => [
        { column: side - 1 - out, row },
        { column: side + out, row },
      ]).flat(),
    ),
    tileWidth: Math.floor(TILE * scale),
    tileHeight: Math.round(TALL * scale),
    middleWidth: Math.floor(MIDDLE * scale),
  }
}

const centerOf = (scene: Scene): number => scene.side * TILE + MIDDLE / 2
const wheelAt = (scene: Scene): number => (scene.rows === 1 ? 94 : 206)
const leftOf = (scene: Scene, column: number): number =>
  column * TILE + (column < scene.side ? 0 : MIDDLE)

const escaped = (text: string): string =>
  text.replace(/[&<>"]/g, sign => `&#${sign.charCodeAt(0)};`)

// ---------------------------------------------------------------------------
// The wall. The same numbers every time, or the tiles would not meet.
// ---------------------------------------------------------------------------

type Tower = { from: number; to: number; svg: string }

const walls = new Map<number, Tower[]>()

const wallOf = (scene: Scene): Tower[] => {
  const known = walls.get(scene.side)

  if (known !== undefined) {
    return known
  }
  const middle = centerOf(scene)
  const count = 8 + scene.side * 6
  let seed = 17
  const dice = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647
  const towers = Array.from({ length: count }, (_, index): Tower => {
    const far = 1 - index / count
    const x = middle + (index % 2 === 0 ? -1 : 1) * (middle + 50 + (10 - middle) * far ** 0.7) * (0.8 + dice() * 0.35)
    const half = 62 - 46 * far
    const step = Math.round(20 - 13 * far)
    let lights = ''

    for (let row = 0; row < 5; row += 1) {
      for (let place = -3; place <= 3; place += 1) {
        const turn = place * 0.386
        const light = dice()

        lights +=
          light < 0.2
            ? ''
            : `<ellipse cx="${n(half + Math.sin(turn) * half)}" cy="${n((row + 0.5) * step)}" rx="${n(Math.cos(turn) * half * 0.12 + 0.4)}" ry="${n(step * 0.3)}" opacity="${((0.85 - 0.5 * far) * Math.cos(turn) * (0.4 + light * 0.6)).toFixed(2)}"/>`
      }
    }
    const [from, to] = [x - half, x + half]

    return {
      from,
      to,
      svg:
        `<defs><pattern id="t${index}" x="${n(from)}" width="${n(half * 2)}" height="${step * 5}" patternUnits="userSpaceOnUse"><rect width="130" height="100" fill="#0b0f12"/><g fill="rgb(${Math.round(226 - 58 * far)},${Math.round(124 - 12 * far)},${Math.round(40 + 22 * far)})">${lights}</g></pattern></defs>` +
        `<path d="M${n(from)} 0H${n(to)}V99999H${n(from)}Z" fill="url(#t${index})"/><rect x="${n(from)}" width="${n(half * 2)}" height="99999" fill="url(#stube)"/>`,
    }
  })

  walls.set(scene.side, towers)

  return towers
}

// ---------------------------------------------------------------------------
// The hoses from Claude to the pods.
// ---------------------------------------------------------------------------

export type Hoses = readonly { place: Place; hose: Hose }[]

type Box = { x: number; y: number; width: number; height: number }

const hosesIn = (scene: Scene, hoses: Hoses, box: Box): string => {
  const middle = centerOf(scene)
  const wheelY = wheelAt(scene)

  return hoses
    .map(({ place, hose }, index) => {
      // Those far down who are not at work: no hose, or the shaft would drown in them.
      if (hose === 'none' || (hose === 'dark' && place.row > 1)) {
        return ''
      }
      const x = leftOf(scene, place.column) + TILE / 2
      const top = place.row * TALL
      const side = x < middle ? -1 : 1
      const strands = [-1, 0, 1].map(off => {
        const end = x + off * 8

        return place.row === 0
          ? `M${n(middle + side * 84)} ${wheelY - 30 + off * 7}C${n(middle + side * 130)} ${wheelY - 44 + off * 7} ${n(x - side * 60)} ${off * 4 - 4} ${n(end)} 34`
          : place.row === 1
            ? `M${n(middle + side * 88)} ${wheelY + 24 + off * 7}C${n(middle + side * 150)} ${wheelY + 24 + off * 7} ${n(end)} ${top - 56} ${n(end)} ${top + 32}`
            : `M${n(middle + side * (50 + off * 7))} ${wheelY + 70}C${n(middle + side * (50 + off * 7))} ${top - 20} ${n(x - side * 50)} ${top - 36 + off * 5} ${n(end)} ${top + 32}`
      })
      const [from, to] = [Math.min(x - 24, middle + side * 40), Math.max(x + 24, middle + side * 40)]
      const [start, end] = place.row === 0 ? [-10, wheelY] : [wheelY - 10, top + 34]

      if (to < box.x || from > box.x + box.width || end < box.y || start > box.y + box.height) {
        return ''
      }
      const d = strands.join('')
      const isLit = hose === 'lit'

      return (
        (isLit ? line(d, 'rgba(255,140,50,.16)', 11) : '') +
        line(d, '#030405', 7.5) +
        line(d, '#1b2125', 5) +
        line(d, isLit ? '#ffaa54' : '#4c585f', 1.4) +
        (isLit
          ? strands
              .flatMap((path, strand) =>
                // Up, from the pod to Claude: what it finds.
                [0, 1].map(
                  spark =>
                    `<circle r="2" fill="#fff0cf" stroke="rgba(255,160,70,.45)" stroke-width="5"><animateMotion dur="3s" begin="-${n(spark * 1.5 + strand * 0.6 + (index % 3) * 0.4)}s" repeatCount="indefinite" keyPoints="1;0" keyTimes="0;1" calcMode="linear" path="${path}"/></circle>`,
                ),
              )
              .join('')
          : '')
      )
    })
    .join('')
}

// ---------------------------------------------------------------------------
// The tiles.
// ---------------------------------------------------------------------------

const MARK: Record<PodKind, string> = {
  on: '<circle r="9" fill="rgba(255,184,104,.3)"/><circle r="5" fill="#ffb868"/>',
  dim: '<circle r="4.2" fill="none" stroke="#ffb868" stroke-width="2"/>',
  open: '<path d="M-5 0L-1.5 4L5.5 -4.5" fill="none" stroke="#63cfae" stroke-width="2.2"/>',
  red: '<path d="M-4.5 -4.5L4.5 4.5M4.5 -4.5L-4.5 4.5" stroke="#f0604c" stroke-width="2.4"/>',
  off: '<rect x="-4.5" y="-4.5" width="9" height="9" rx="2" fill="#a0968a"/>',
}

/** The sign with a name and a job, its lower edge at `y`. Its letters stay readable in a small scene. */
const signAt = (
  scene: Scene,
  x: number,
  y: number,
  kind: PodKind,
  [name, job]: readonly [string, string],
  isPicked: boolean,
): string => {
  const size = Math.max(0.9, Math.min(1.45, TILE / scene.tileWidth))
  const width = Math.min(TILE / size - 4, Math.max(name.length * 8.2, job.length * 6.9) + 42)
  const text = (at: number, color: string, more: string, words: string): string =>
    `<text x="${n(32 - width / 2)}" y="${at}" fill="${color}" ${more}>${escaped(words)}</text>`

  return (
    `<g transform="translate(${n(x)} ${n(y)}) scale(${size.toFixed(3)})" font-family="'Segoe UI Variable Text','Segoe UI',-apple-system,system-ui,Roboto,sans-serif">` +
    (isPicked ? `<rect x="${n(-width / 2 - 4)}" y="-42" width="${n(width + 8)}" height="46" rx="8" fill="rgba(255,190,100,.3)"/>` : '') +
    `<rect x="${n(-width / 2)}" y="-38" width="${n(width)}" height="38" rx="5" fill="${isPicked ? '#ffe3b3' : '#11181c'}" stroke="${isPicked ? '#ffe3b3' : '#46525a'}"/>` +
    `<g transform="translate(${n(17 - width / 2)} -19)">${isPicked ? '<circle r="10.5" fill="#1b1409"/>' : ''}${MARK[kind]}</g>` +
    text(-21, isPicked ? '#17110a' : '#f4eee2', 'font-size="13.5" font-weight="600"', name) +
    text(-7, isPicked ? '#4a3a22' : '#b5b9b6', 'font-size="12.5"', job) +
    '</g>'
  )
}

const pipeAt = (y: number, from: number, width: number): string => {
  const clamps = Array.from({ length: Math.ceil(width / 40) + 1 }, (_, index) => (Math.floor(from / 40) + index) * 40 + 12)

  return (
    `<rect x="${from}" y="${y + 5}" width="${width}" height="18" fill="url(#spipe)"/><rect x="${from}" y="${y + 24}" width="${width}" height="7" fill="url(#spipe)"/>` +
    `<path d="${clamps.map(x => `M${x} ${y + 2}h11v24h-11Z`).join('')}" fill="#39434a"/>`
  )
}

const tileOf = (scene: Scene, box: Box, isBusy: boolean, size: [number, number], inside: string, defs = ''): string => {
  const middle = centerOf(scene)
  const { x, y, width, height } = box
  const place = `x="${x}" y="${y}" width="${width}" height="${height}"`
  const rows = Array.from({ length: Math.round(height / TALL) }, (_, row) => pipeAt(y + row * TALL, x, width))

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}" width="${size[0]}" height="${size[1]}" preserveAspectRatio="none"><defs>` +
    '<linearGradient id="stube"><stop stop-color="#020304" stop-opacity=".95"/><stop offset=".5" stop-color="#020304" stop-opacity=".1"/><stop offset="1" stop-color="#020304" stop-opacity=".95"/></linearGradient>' +
    '<linearGradient id="spipe" x2="0" y2="1"><stop stop-color="#0a0c0e"/><stop offset=".35" stop-color="#3d464b"/><stop offset=".7" stop-color="#15191c"/><stop offset="1" stop-color="#050607"/></linearGradient>' +
    linear('sdusk', [0, 0], [middle * 2, 0], 'rgba(0,0,0,.62)', 'rgba(0,0,0,.12)', 'rgba(0,0,0,.05)', 'rgba(0,0,0,.12)', 'rgba(0,0,0,.62)') +
    radial('swarm', [middle, wheelAt(scene)], 380, [`rgba(255,140,50,${isBusy ? 0.26 : 0.12})`, 'rgba(255,140,50,0)']) +
    `${defs}</defs><rect ${place} fill="#070a0c"/>` +
    wallOf(scene)
      .filter(tower => tower.to > x && tower.from < x + width)
      .map(tower => tower.svg)
      .join('') +
    `<rect ${place} fill="url(#sdusk)"/>${rows.join('')}${inside}</svg>`
  )
}

export type Tenant = {
  kind: PodKind
  who: number
  sign: readonly [string, string]
  isPicked: boolean
  robot: string
  exit?: Exit | undefined
}

/** Whoever the robot carries out right now: they pass every tile above their own. */
export type Leaving = { place: Place; who: number }

export const passing = (leaving: readonly Leaving[], { column, row }: Place): Leaving[] =>
  leaving.filter(({ place }) => place.column === column && place.row >= row)

/** One pod in its part of the hall, or the empty place where none hangs. */
export const podTile = (scene: Scene, place: Place, tenant: Tenant | undefined, hoses: Hoses, isBusy: boolean, leaving: readonly Leaving[] = []): string => {
  const box = { x: leftOf(scene, place.column), y: place.row * TALL, width: TILE, height: TALL }
  const x = box.x + TILE / 2
  const middleOf = (row: number): number => row * TALL + 8 + 148 * POD_SCALE
  const middleY = middleOf(place.row)
  // Everybody faces Claude.
  const mirror = place.column < scene.side ? '' : ' scale(-1 1)'
  const out = passing(leaving, place)
    .map(({ place: { row }, who }) => `<g transform="translate(${x} ${n(middleOf(row))})${mirror} scale(${POD_SCALE})">${exitSvg(who, Math.ceil(middleOf(row) / POD_SCALE + 115))}</g>`)
    .join('')
  let inside = `<rect x="${box.x}" y="${box.y}" width="${TILE}" height="${TALL}" fill="url(#swarm)"/>${hosesIn(scene, hoses, box)}`
  let defs = ''

  if (tenant !== undefined) {
    const { kind, who, sign, isPicked, robot, exit } = tenant
    const glow = kind === 'on' ? '255,132,40' : kind === 'red' ? '255,50,30' : undefined
    const pod = podSvg(kind, who, { isBare: true, robot, exit }).replace(
      /^<svg [^>]*>/,
      `<svg x="-81.2" y="${n(-148 * POD_SCALE)}" width="162.4" height="200" viewBox="-108 -148 216 266">`,
    )

    defs = glow === undefined ? '' : radial('sglow', [x, middleY], 80, [`rgba(${glow},.55)`, `rgba(${glow},.4)`, `rgba(${glow},0)`], [0, 0.6, 1])
    inside +=
      (glow === undefined ? '' : `<circle cx="${x}" cy="${n(middleY)}" r="80" fill="url(#sglow)"/>`) +
      `<g transform="translate(${x} ${n(middleY)})${mirror}">${pod}` +
      `${isPicked ? '<path d="M0 -77C46 -77 59 -26 59 16C59 58 37 77 0 77C-37 77 -59 58 -59 16C-59 -26 -46 -77 0 -77Z" fill="none" stroke="#ffe3b3" stroke-width="1.6" opacity=".9"/>' : ''}</g>` +
      out +
      signAt(scene, x, box.y + TALL - 5, kind, sign, isPicked)
  } else {
    inside += out
  }

  return tileOf(scene, box, isBusy, [scene.tileWidth, scene.tileHeight], inside, defs)
}

/** The shaft between the pods in pieces, `[first row, rows]`: a picture may be 4096 pixels high. */
export const shaftOf = ({ rows }: Scene): [number, number][] => [
  [0, Math.min(2, rows)],
  ...Array.from({ length: Math.ceil(Math.max(0, rows - 2) / 8) }, (_, at): [number, number] => [
    2 + at * 8,
    Math.min(8, rows - 2 - at * 8),
  ]),
]

/** One piece of the shaft between the pods; Claude is in the first. */
export const middleTile = (scene: Scene, [first, rows]: readonly [number, number], sign: readonly [string, string], hoses: Hoses, isBusy: boolean): string => {
  const middle = centerOf(scene)
  const box = { x: scene.side * TILE, y: first * TALL, width: MIDDLE, height: rows * TALL }
  const y = wheelAt(scene)
  const grooves = Array.from({ length: Math.ceil(box.height / 16) }, (_, at) => box.y + at * 16 + 8)
    .filter(at => at > y + 110)
    .map(at => `M${middle - 34} ${at}h68`)

  return tileOf(
    scene,
    box,
    isBusy,
    [scene.middleWidth, scene.tileHeight * rows],
    `<rect x="${middle - 34}" y="${box.y}" width="68" height="${box.height}" fill="url(#sshaft)"/>${line(grooves.join(''), 'rgba(0,0,0,.55)', 3)}` +
      `<rect x="${box.x}" y="${box.y}" width="${MIDDLE}" height="${box.height}" fill="url(#swarm)"/>${hosesIn(scene, hoses, box)}` +
      (first > 0
        ? ''
        : `<g transform="translate(${middle} ${y}) scale(.8)">${wheel(isBusy, 0.8)}</g>` +
          signAt(scene, middle, scene.rows === 1 ? TALL - 3 : y + 152, isBusy ? 'on' : 'dim', sign, false)),
    WHEEL_DEFS + linear('sshaft', [middle - 34, 0], [middle + 34, 0], '#07090a', '#3a444a', '#1a1f22', '#050607'),
  )
}

/** The face of one in a pod, for the card under the hall. */
export const faceSvg = (kind: PodKind, who: number): string =>
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 60" width="60" height="60"><defs><clipPath id="face"><circle cx="30" cy="30" r="30"/></clipPath></defs><g clip-path="url(#face)">' +
  podSvg(kind, who, { isBare: true }).replace(
    /^<svg [^>]*>/,
    `<svg width="60" height="60" viewBox="${kind === 'open' ? '-24 -86' : '-16 -82'} 58 58">`,
  ) +
  '</g></svg>'
