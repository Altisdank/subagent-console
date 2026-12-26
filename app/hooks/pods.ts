// One pod as a vector picture: the same people, pods and light as the web page
// draws on its canvas (app/web/ui/podscene.mjs), for the surfaces that draw Svg.
// A terminal gets it small, in half blocks (podcells.ts).
//
// Nothing from a log is ever written into the markup: only the state and a
// number that picks the person. So one text per kind and person, kept.

/** What the pod shows, by the same rule as the web page. */
export type PodKind = 'on' | 'dim' | 'open' | 'red' | 'off'
type Pose = 'asleep' | 'awake' | 'limp'
type Point = readonly [number, number]

export const POD_WIDTH = 140
export const POD_HEIGHT = 172

/** How many different people there are. */
export const PEOPLE = 5
const SKIN = ['#d8a07c', '#c48661', '#e6b795', '#8a5539', '#5f3a29']
const FLUID: Record<PodKind, readonly string[]> = {
  on: ['#ffcf7c', '#ee8427', '#7c2508', '#2a0903'],
  dim: ['#8b7a5e', '#5a4632', '#2c211a', '#120d0b'],
  red: ['#ff7a55', '#b3241a', '#520b0b', '#1d0404'],
  open: ['#d9efe2', '#4d7f78', '#16302f', '#081112'],
  off: ['#2a3034', '#171b1e', '#0c0e10', '#060708'],
}
const LAMP: Record<PodKind, string> = {
  on: '#ffb347',
  dim: '#8a7a60',
  red: '#ff4a30',
  open: '#63cfae',
  off: '#2f363a',
}

export const n = (value: number): string => String(Math.round(value * 10) / 10)
const stops = (colors: readonly string[], at?: readonly number[]): string =>
  colors
    .map((color, index) => {
      const place = at?.[index] ?? index / (colors.length - 1)

      return `<stop offset="${place}" stop-color="${color}"/>`
    })
    .join('')
export const linear = (id: string, from: Point, to: Point, ...colors: string[]): string =>
  `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${from[0]}" y1="${from[1]}" x2="${to[0]}" y2="${to[1]}">${stops(colors)}</linearGradient>`
export const radial = (id: string, at: Point, r: number, colors: readonly string[], places?: readonly number[]): string =>
  `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${at[0]}" cy="${at[1]}" r="${r}">${stops(colors, places)}</radialGradient>`

export const line = (d: string, color: string, width: number | string, more = ''): string =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"${more}/>`

const egg = (k = 1): string => {
  const w = 66 * k
  const h = 92 * k

  return `M0 ${n(-h)}C${n(w * 0.8)} ${n(-h)} ${n(w)} ${n(-h * 0.34)} ${n(w)} ${n(h * 0.12)}C${n(w)} ${n(h * 0.7)} ${n(w * 0.56)} ${n(h)} 0 ${n(h)}C${n(-w * 0.56)} ${n(h)} ${n(-w)} ${n(h * 0.7)} ${n(-w)} ${n(h * 0.12)}C${n(-w)} ${n(-h * 0.34)} ${n(-w * 0.8)} ${n(-h)} 0 ${n(-h)}Z`
}

// ---------------------------------------------------------------------------
// The person.
// ---------------------------------------------------------------------------

const limb = ([x0, y0]: Point, r0: number, [x1, y1]: Point, r1: number): string => {
  const angle = Math.atan2(y1 - y0, x1 - x0) + Math.PI / 2
  const s = Math.sin(angle)
  const c = Math.cos(angle)

  return `M${n(x0 + c * r0)} ${n(y0 + s * r0)}A${r0} ${r0} 0 0 1 ${n(x0 - c * r0)} ${n(y0 - s * r0)}L${n(x1 - c * r1)} ${n(y1 - s * r1)}A${r1} ${r1} 0 0 1 ${n(x1 + c * r1)} ${n(y1 + s * r1)}Z`
}

const TRUNK = {
  awake:
    'M-8 -38C-22 -28 -20 0 -17 26C-18 48 -8 54 4 50C12 38 9 20 13 0C16 -18 10 -32 5 -38Z',
  curled:
    'M-6 -36C-28 -28 -32 2 -25 26C-24 48 -12 56 2 51C9 38 3 24 8 4C12 -14 10 -28 5 -35Z',
}
const HEAD =
  'M-9 13C-20 6 -20 -18 -2 -20C9 -21 14 -13 13.5 -6C13.5 -3.5 17.5 0 17 2.2C16 3.6 14 3.4 14 4.4C15.4 7 14 8.4 13.6 9.4C13.4 14 8 16 3 14.5Z'

type Body = { sh: Point; hip: Point; far: readonly Point[]; near: readonly Point[]; head: readonly [number, number, number] }

/** Knee, foot, elbow and hand, on the far side and on the near one. */
const BODY: Record<Pose, Body> = {
  asleep: {
    sh: [-8, -20],
    hip: [-8, 42],
    far: [[27, 38], [4, 76], [6, 14], [30, 8]],
    near: [[31, 26], [15, 68], [13, 9], [30, -12]],
    head: [9, -51, 29],
  },
  awake: {
    sh: [-3, -22],
    hip: [-4, 40],
    far: [[4, 78], [-10, 100], [14, 4], [36, -2]],
    near: [[14, 74], [2, 98], [22, -6], [40, -26]],
    head: [3, -58, -9],
  },
  limp: {
    sh: [-6, -20],
    hip: [-8, 40],
    far: [[0, 74], [-18, 92], [2, 14], [4, 44]],
    near: [[10, 72], [-6, 96], [10, 10], [16, 40]],
    head: [10, -48, 54],
  },
}

/** The whole body as shapes, in the colours given; without any, for a clip. */
const shapes = (pose: Pose, skin: string, suit: string, back: string): string => {
  const body = BODY[pose]
  const [hx, hy, turn] = body.head
  const toe = pose === 'asleep' ? 3 : 6
  const part = (d: string, fill: string): string => `<path d="${d}" fill="${fill}"/>`
  const leg = ([knee = [0, 0], foot = [0, 0]]: readonly Point[], fill: string): string =>
    part(limb(body.hip, 12.5, knee, 8.6) + limb(knee, 8.4, foot, 5), fill) +
    part(limb(foot, 4.6, [foot[0] + 11, foot[1] + toe], 3), skin)
  const arm = ([, , elbow = [0, 0], hand = [0, 0]]: readonly Point[], fill: string): string =>
    part(limb(body.sh, 8, elbow, 5.6), fill) +
    part(limb(elbow, 5.4, hand, 3.7), skin) +
    `<ellipse cx="6" cy="4.4" rx="6" ry="4.4" transform="translate(${hand[0]} ${hand[1]}) rotate(-28) translate(-4 -5)" fill="${skin}"/>`

  return (
    leg(body.far, back) +
    arm(body.far, back) +
    part(pose === 'awake' ? TRUNK.awake : TRUNK.curled, suit) +
    leg(body.near, suit) +
    part(limb([-1, -32], 7.5, [hx - 3, hy + 8], 7), skin) +
    `<path d="${HEAD}" transform="translate(${hx} ${hy}) rotate(${turn})" fill="${skin}"/>` +
    arm(body.near, suit)
  )
}

const ROUND = radial('round', [2, -5], 25, ['rgba(255,235,205,.28)', 'rgba(60,24,10,.05)', 'rgba(26,8,3,.75)'], [0, 0.45, 1])

const person = (pose: Pose, skin: string): string => {
  const [hx, hy, turn] = BODY[pose].head
  const isAwake = pose === 'awake'
  // The edge light: the body in light, and the body itself a little lower.
  const rim = isAwake
    ? shapes(pose, '#f4fff6', '#bfe9dc', '#7fb3a8')
    : shapes(pose, '#ffe3b8', '#ffc981', '#d98c45')
  const face = isAwake
    ? '<ellipse cx="10.5" cy="-3.6" rx="1.9" ry="1.3" fill="#fff6e4"/><circle cx="11.2" cy="-3.6" r="1" fill="#10181c"/>' +
      line('M10.5 9.4L13.4 9', '#7a5038', 1)
    : line('M7 -3.6Q9.5 -1.8 12 -3.4', '#5a2c18', 1.1) +
      line('M9 3L-13 -3', '#14181b', 1.8) +
      '<ellipse cx="13" cy="7" rx="6" ry="6.6" fill="#14181b"/>' +
      line('M11.1 4.6A3.4 3.4 0 0 1 17.1 7.7', '#77858c', 1)

  return (
    `<g>${rim}</g><g clip-path="url(#body)"><g transform="translate(1.5 2.6)">${shapes(pose, skin, '#39424a', '#232a30')}</g>` +
    `<g transform="translate(${hx} ${hy}) rotate(${turn})"><path d="${HEAD}" fill="url(#round)"/></g>` +
    '<path d="M-75 -105H75V105H-75Z" fill="url(#shade)"/></g>' +
    line('M-6 -30C-13 -8 -11 18 -6 44', 'rgba(255,205,140,.34)', 0.9) +
    `<g transform="translate(${hx} ${hy}) rotate(${turn})"><ellipse cx="-3.5" rx="2.2" ry="3.8" fill="none" stroke="rgba(60,20,8,.5)" stroke-width="1.1"/>${face}</g>`
  )
}

// ---------------------------------------------------------------------------
// The pod.
// ---------------------------------------------------------------------------

const PORTS: readonly Point[] = [[-9, -40], [-23, -20], [-28, 0], [-26, 20]]
const POSE: Record<PodKind, Pose> = {
  on: 'asleep',
  dim: 'asleep',
  off: 'asleep',
  open: 'awake',
  red: 'limp',
}

const collar = (y: number, w: number): string => {
  const slots = Array.from({ length: Math.ceil((w * 2 - 10) / 9) }, (_, index) => `M${n(8.2 - w + index * 9)} ${y - 6}v12`)

  return `<rect x="${-w}" y="${y - 9}" width="${w * 2}" height="18" rx="5" fill="url(#steel)"/><path d="${slots.join('')}" stroke="rgba(0,0,0,.5)" stroke-width="2.4"/>`
}

/** Hoses from the collar up into the beam. Light runs along them at work. */
const cables = (kind: PodKind): string =>
  (kind === 'open' ? [0] : kind === 'off' ? [] : [-1, 0, 1])
    .map(side => {
      const d = `M${side * 9} -104C${side * 12} -120 ${46 + side * 9} -112 ${58 + side * 11} -134`
      const isOn = kind === 'on'

      return (
        line(d, '#050607', 8) +
        line(d, '#1b2125', 5) +
        line(d, isOn ? '#ffaa54' : '#56636a', 1.4) +
        (isOn
          ? `<circle r="2.6" fill="#fff0cf" stroke="rgba(255,160,70,.45)" stroke-width="4"><animateMotion dur="${2.6 + side * 0.5}s" repeatCount="indefinite" path="${d}"/></circle>`
          : '')
      )
    })
    .join('')

const bubbles = (who: number): string =>
  Array.from({ length: 7 }, (_, index) => {
    const seed = ((index + 1) * 37 + who * 53) % 100
    const seconds = 5 + (seed % 5)

    return (
      `<circle cx="${n((seed / 100 - 0.5) * 84)}" cy="84" r="${n(1 + (seed % 4) * 0.7)}" fill="none" stroke="rgba(255,236,200,.6)">` +
      `<animateTransform attributeName="transform" type="translate" from="0 0" to="${(seed % 9) - 4} -160" dur="${seconds}s" begin="${n(-seed / 11)}s" repeatCount="indefinite"/></circle>`
    )
  }).join('')

/** Loose cables in a pod with nobody in it. */
const LOOSE = line('M-8 -92C-16 -30 -26 -10 -22 24M1 -92C2 -30 10 -10 3 35M10 -92C20 -30 46 -10 28 46', '#2f373c', 3)

/** Seconds until the robot has hold of whoever failed (exit.ts). */
export const GRAB = 1.9

/** Whoever failed: on their way out with the robot, or gone. */
export type Exit = 'now' | 'gone'

/** Whoever failed, out of the pod, with ids of their own beside the pod's. */
export const limpSvg = (who: number): string =>
  `<defs>${linear('shade', [-20, -80], [26, 90], 'rgba(255,190,110,.34)', 'rgba(60,30,20,.12)', 'rgba(14,6,4,.74)')}${ROUND}<clipPath id="body">${shapes('limp', '#000', '#000', '#000').replaceAll(' fill="#000"', '')}</clipPath></defs>${person('limp', SKIN[who] ?? '')}`.replace(
    /(id="|url\(#)(shade|round|body)/g,
    '$1x$2',
  )

/**
 * One pod as an SVG document, with the robot (core.ts) in front of it if given.
 * `isPlain` leaves out what only blurs the picture when it is drawn small.
 * `isBare` leaves out the wall and the pipe, for a pod that hangs in a drawn hall.
 * `exit` leaves out whoever failed, for 'now' once the robot has hold of them.
 */
export const podSvg = (kind: PodKind, who: number, { isPlain = false, isBare = false, robot = '', exit }: { isPlain?: boolean; isBare?: boolean; robot?: string; exit?: Exit | undefined } = {}): string => {
  const pose = POSE[kind]
  const isWired = !isPlain && (kind === 'on' || kind === 'dim' || kind === 'red')
  const halo = { on: '255,132,40', red: '255,50,30', open: '110,200,185', dim: '0,0,0', off: '0,0,0' }[kind]
  const ribs = [-46, -8, 32]
    .flatMap(y => [-1, 1].map(side => {
      const turn = y < -30 ? -24 : y > 20 ? 17 : 0

      return `<g transform="translate(${side * (66 + (y < -30 ? -6 : 4))} ${y}) scale(${side} 1) rotate(${turn})"><path d="M-13 -5L9 -8.5Q16 0 9 8.5L-13 5Z" fill="url(#rib)"/><circle cx="4" r="2.6" fill="#0a0c0d"/></g>`
    }))
    .join('')
  const hoses = PORTS.map(([x, y], index) => {
    const d = `M${x} ${y}C${x - 20} ${y - 5} ${index * 2 - 50} ${y - 30} ${index * 9 - 42} -96`

    return line(d, '#080605', 5.4) + line(d, '#2b2f32', 3.2) + line(d, kind === 'on' ? '#ffc27a' : '#7a6a58', 0.9)
  }).join('')
  const ports = PORTS.map(
    ([x, y]) =>
      `<circle cx="${x}" cy="${y}" r="3.8" fill="#0b0d0e"/><circle cx="${x}" cy="${y}" r="1.8" fill="${kind === 'on' ? '#ffd79a' : kind === 'red' ? '#ff5a3c' : '#6e6252'}"/>`,
  ).join('')
  const body =
    kind === 'off' || exit === 'gone'
      ? LOOSE
      : `<g transform="translate(0 ${kind === 'open' ? 6 : 0})">${
          kind === 'on'
            ? '<animateTransform attributeName="transform" type="translate" values="0 -2;0 3;0 -2" dur="7s" repeatCount="indefinite"/>'
            : ''
        }${isWired ? hoses : ''}${person(pose, SKIN[who] ?? '')}${isWired ? ports : ''}</g>`
  const someone =
    exit === 'now'
      ? `<g>${body}<set attributeName="display" to="none" begin="${GRAB}s"/></g><g display="none">${LOOSE}<set attributeName="display" to="inline" begin="${GRAB}s"/></g>`
      : body
  const front = {
    on: ['rgba(255,180,90,.1)', 'rgba(200,80,20,.1)', 'rgba(90,24,6,.55)'],
    dim: ['rgba(60,40,30,.24)', 'rgba(30,20,16,.34)', 'rgba(14,8,6,.75)'],
    red: ['rgba(60,40,30,.24)', 'rgba(30,20,16,.34)', 'rgba(14,8,6,.75)'],
    // What is left of the fluid.
    open: ['rgba(226,130,50,0)', 'rgba(226,130,50,0)', 'rgba(226,130,50,0)', 'rgba(214,112,40,.75)'],
    off: ['rgba(0,0,0,0)', 'rgba(0,0,0,0)'],
  }[kind]

  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-108 -148 216 266" width="216" height="266"><defs>' +
    linear('hall', [0, -148], [0, 118], '#0b1116', '#101619', '#060809') +
    radial('halo', [0, 0], 150, [`rgba(${halo},.5)`, `rgba(${halo},.2)`, `rgba(${halo},0)`]) +
    linear('pipe', [0, -146], [0, -124], '#0a0c0e', '#3d464b', '#15191c', '#050607') +
    linear('steel', [-34, 0], [34, 0], '#0c0f10', '#5c6970', '#2a3135', '#0a0c0d') +
    linear('shell', [-66, -92], [66, 92], '#4b565c', '#1b2024', '#0b0d0f', '#23292d') +
    linear('rib', [0, -8], [0, 9], '#69777e', '#2b3237', '#0a0c0d') +
    radial('fluid', [-3, -8], 104, FLUID[kind], [0, 0.36, 0.76, 1]) +
    linear('front', [0, -92], [0, 92], ...front) +
    linear('sides', [-66, 0], [66, 0], 'rgba(0,0,0,.55)', 'rgba(0,0,0,0)', 'rgba(0,0,0,0)', 'rgba(0,0,0,.6)') +
    linear('shade', [-20, -80], [26, 90], pose === 'awake' ? 'rgba(214,244,232,.3)' : 'rgba(255,190,110,.34)', 'rgba(60,30,20,.12)', 'rgba(14,6,4,.74)') +
    ROUND +
    radial('lamp', [0, -96], 24, [LAMP[kind], 'rgba(0,0,0,0)']) +
    `<clipPath id="glass"><path d="${egg()}"/></clipPath><clipPath id="body">${kind === 'off' ? '' : shapes(pose, '#000', '#000', '#000').replaceAll(' fill="#000"', '')}</clipPath></defs>` +
    (isBare
      ? ''
      : '<rect x="-108" y="-148" width="216" height="266" rx="12" fill="url(#hall)"/>' +
        '<rect x="-108" y="-148" width="216" height="266" rx="12" fill="url(#halo)"/>' +
        '<path d="M-108 -144H108V-126H-108Z" fill="url(#pipe)"/><path d="M-80 -148v26M-28 -148v26M28 -148v26M80 -148v26" stroke="#39434a" stroke-width="9"/>') +
    '<path d="M-20 -128H20V-100H-20Z" fill="url(#steel)"/>' +
    `<path d="${egg(1.13)}" fill="url(#shell)" stroke="rgba(170,196,206,.4)" stroke-width="1.2"/><path d="${egg(1.045)}" fill="#050607"/>${ribs}` +
    `<g clip-path="url(#glass)"><path d="${egg()}" fill="url(#fluid)">${
      kind === 'on'
        ? '<animate attributeName="opacity" values=".84;1;.84" dur="3.7s" repeatCount="indefinite"/>'
        : ''
    }</path>${someone}<path d="${egg()}" fill="url(#front)"/>${kind === 'on' && !isPlain ? bubbles(who) : ''}<path d="${egg()}" fill="url(#sides)"/>` +
    (isPlain
      ? ''
      : line('M-48 22C-53 -22 -42 -58 -22 -76', `rgba(255,246,226,${kind === 'open' ? 0.16 : 0.5})`, 5) +
        line('M-38 44L-43 34', 'rgba(255,246,226,.5)', 2) +
        line('M50 40C46 62 32 76 18 82', `rgba(255,246,226,${kind === 'open' ? 0.1 : 0.2})`, 8)) +
    `</g><path d="${egg()}" fill="none" stroke="rgba(255,220,170,.3)" stroke-width="1.6"/>` +
    (kind === 'red' && !isPlain
      ? line('M30 -58L18 -34L30 -16L16 4M18 -34L-2 -28L-14 -38M30 -16L48 -10', 'rgba(255,214,200,.85)', 1.3)
      : '') +
    // The lid stands open.
    (kind === 'open'
      ? '<g transform="translate(56 -30) rotate(28) scale(.68)"><ellipse rx="22" ry="62" transform="translate(24 0) rotate(20)" fill="rgba(160,220,214,.13)" stroke="rgba(205,240,232,.65)" stroke-width="1.6"/></g>'
      : '') +
    cables(kind) +
    collar(-96, 34) +
    collar(95, 27) +
    (kind === 'off' ? '' : '<circle cy="-96" r="24" fill="url(#lamp)" opacity=".6"/>') +
    `<circle cy="-96" r="7" fill="#060708"/><circle cy="-96" r="4.2" fill="${LAMP[kind]}"/>${robot}</svg>`
  )
}

/** The same agent is always the same person. */
export const personOf = (agentId: string): number =>
  [...agentId].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % PEOPLE
