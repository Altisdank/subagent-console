// The machine in the middle of the pods, which is Claude itself, with its hoses
// down to the first row of pods, and the robot that comes to whoever was done
// last. Vector pictures after app/web/ui/podscene.mjs; see pods.ts.
import { POD_WIDTH, line, linear, n, radial } from './pods'

/** A hose to one pod: with light in it, dark, or none. */
export type Hose = 'lit' | 'dark' | 'none'

export const CORE_HEIGHT = 160

/** CSS pixels between two pods: about one column. */
const GAP = 8
const SCALE = 0.65
const MIDDLE = 112

export const coreWidth = (pods: number): number => pods * POD_WIDTH + (pods - 1) * GAP

const spokes = (count: number, draw: (index: number) => string, turn = 0): string =>
  Array.from(
    { length: count },
    (_, index) => `<g transform="rotate(${n(((index + turn) / count) * 360)})">${draw(index)}</g>`,
  ).join('')

const ring = (id: string, r: number, width: number): string =>
  `<circle r="${r}" fill="none" stroke="url(#${id})" stroke-width="${width}"/>`

/** The wheel alone, round 0,0 and 256 across. */
const wheel = (isBusy: boolean, ember = 0.4): string =>
  '<circle r="118" fill="#0a0c0d"/>' +
  ring('ring1', 111, 13) +
  ring('ring2', 92, 16) +
  ring('ring3', 72, 9) +
  spokes(36, index => `<path d="M105 0h12" stroke="${index % 3 === 0 ? '#7d8b92' : '#0a0c0d'}" stroke-width="3.2"/>`) +
  spokes(28, () => '<rect x="113" y="-6.5" width="15" height="13" rx="3" fill="url(#tooth)"/>', 0.5) +
  `<circle r="67" fill="url(#fire)" opacity="${isBusy ? 1 : ember}"/>` +
  `<g>${isBusy ? '<animateTransform attributeName="transform" type="rotate" from="0" to="-360" dur="70s" repeatCount="indefinite"/>' : ''}` +
  spokes(
    9,
    () =>
      `<path d="M68 -8Q40 2 ${isBusy ? 25 : 12} 17Q44 30 60 32A68 68 0 0 0 67.5 -8.1Z" fill="url(#blade)" stroke="rgba(255,180,100,.35)" stroke-width=".8"/>`,
  ) +
  '</g>' +
  (isBusy
    ? '<circle r="92" fill="url(#glow)" opacity=".95"><animate attributeName="opacity" values=".8;1;.8" dur="4.8s" repeatCount="indefinite"/></circle>'
    : '')

const ringOf = (id: string, r: number, a: string, b: string): string =>
  linear(id, [-r, -r], [r, r], a, b, '#1c2124', a)

const DEFS =
  ringOf('ring1', 78, '#5a676e', '#0b0d0f') +
  ringOf('ring2', 65, '#22292d', '#07090a') +
  ringOf('ring3', 51, '#6d7b82', '#121618') +
  linear('tooth', [0, -9], [0, 9], '#5a676e', '#1a1f22', '#0a0c0d') +
  linear('blade', [20, 0], [68, 26], 'rgba(12,8,6,.92)', '#39424a', '#0b0d0f') +
  radial('fire', [0, 0], 68, ['#fff6dc', '#ffcf72', '#e8701f', '#5a1504', '#140402'], [0, 0.2, 0.5, 0.85, 1]) +
  radial('glow', [0, 0], 92, ['rgba(255,253,238,1)', 'rgba(255,238,160,.9)', 'rgba(255,190,90,.35)', 'rgba(255,170,80,0)'], [0, 0.16, 0.42, 1])

/** The wheel by itself, for the small picture a terminal gets. */
export const wheelSvg = (isBusy: boolean): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-132 -132 264 264" width="264" height="264"><defs>${DEFS}</defs>${wheel(isBusy)}</svg>`

const hose = (at: number, x: number, middle: number, isLit: boolean): string => {
  const side = Math.abs(x - middle) < 60 ? 0 : Math.sign(x - middle)

  return [-1, 0, 1]
    .map(off => {
      const [x0, y0] = side === 0 ? [middle + off * 14, MIDDLE + 98] : [middle + side * 106, MIDDLE + 40 + off * 9]
      const end = x + off * 11
      const out = Math.min(90, Math.max(0, side * (end - x0)))
      const d = `M${n(x0)} ${n(y0)}C${n(x0 + side * out)} ${n(y0 + 10)} ${n(end)} 176 ${n(end)} 250`
      const seconds = 3 + off * 0.4

      return (
        line(d, '#030405', 9) +
        line(d, '#1b2125', 6) +
        line(d, isLit ? '#ffaa54' : '#56636a', 1.6) +
        (isLit
          ? [0, 1, 2]
              .map(
                // Up, from the pod to Claude: what it finds.
                spark =>
                  `<circle r="2.4" fill="#fff0cf" stroke="rgba(255,160,70,.4)" stroke-width="6"><animateMotion dur="${seconds}s" begin="${n(-(spark + at / 3) * (seconds / 3))}s" repeatCount="indefinite" keyPoints="1;0" keyTimes="0;1" calcMode="linear" path="${d}"/></circle>`,
              )
              .join('')
          : '')
      )
    })
    .join('')
}

/** Claude over the first row of pods, or over the hall of the desktop app, where they stand closer. */
export const coreSvg = (hoses: readonly Hose[], isBusy: boolean, isHall = false): string => {
  const wide = isHall ? hoses.length * (POD_WIDTH + GAP) : coreWidth(hoses.length)
  const width = wide / SCALE
  const height = CORE_HEIGHT / SCALE
  const middle = width / 2

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(width)} ${n(height)}" width="${wide}" height="${CORE_HEIGHT}"><defs>${DEFS}` +
    linear('hall', [0, 0], [0, height], ...(isHall ? ['#020403', '#020403'] : ['#05070a', '#101619', '#0b1116'])) +
    linear('shaft', [middle - 34, 0], [middle + 34, 0], '#050607', '#333c41', '#0d1012', '#050607') +
    radial('halo', [middle, MIDDLE], isHall ? 230 : 300, [`rgba(255,120,34,${isBusy ? 0.4 : isHall ? 0.22 : 0.08})`, 'rgba(255,120,34,0)']) +
    (isHall ? linear('dusk', [0, 0], [0, 70], '#020403', 'rgba(2,4,3,0)') : '') +
    `</defs><rect width="${n(width)}" height="${n(height)}" rx="${isHall ? 0 : 12}" fill="url(#hall)"/>` +
    `<path d="M${n(middle - 32)} 0h64v${n(height)}h-64Z" fill="url(#shaft)"/><rect width="${n(width)}" height="${n(height)}" rx="${isHall ? 0 : 12}" fill="url(#halo)"/>${isHall ? `<rect width="${n(width)}" height="70" fill="url(#dusk)"/>` : ''}` +
    hoses
      .map((one, at) =>
        one === 'none' ? '' : hose(at, (at * (POD_WIDTH + GAP) + (isHall ? GAP / 2 : 0) + POD_WIDTH / 2) / SCALE, middle, one === 'lit'),
      )
      .join('') +
    `<g transform="translate(${n(middle)} ${MIDDLE}) scale(.8)">${wheel(isBusy, isHall ? 0.8 : 0.4)}</g></svg>`
  )
}

const arm = (side: number, k: 0 | 1 | 2): string => {
  const open = [20, 34, 26][k] ?? 0
  const ex = side * (64 + k * 9 + open * 0.5)
  const ey = [-34, -6, 26][k] ?? 0
  const hx = side * (44 + open + k * 3)
  const hy = [48, 98, 146][k] ?? 0
  const joint = (x: number, y: number, r: number): string =>
    `<circle cx="${x}" cy="${y}" r="${r}" fill="#6d7c84"/><circle cx="${x}" cy="${y}" r="${r / 2}" fill="#0b0d0f"/>`
  const claw = [-7, 5]
    .map(q => `M${hx} ${hy}Q${hx + side * 5} ${hy + q + 5} ${hx - side * 13} ${hy + q * 1.5 + 5}`)
    .join('')

  return (
    ([[11, '#030405'], [8, '#39434a'], [4.6, '#59676f'], [1.4, '#b7c6cd']] as const)
      .map(
        ([width, color]) =>
          line(`M${side * 18} ${k * 7 - 8}L${ex} ${ey}`, color, width) +
          line(`M${ex} ${ey}Q${ex + side * 12} ${(ey + hy) / 2} ${hx} ${hy}`, color, n(width * 0.72)),
      )
      .join('') +
    joint(ex, ey, 7.4) +
    joint(hx, hy, 5) +
    line(claw, '#050607', 4.4) +
    line(claw, '#a4b3ba', 2.6)
  )
}

const LENSES = [[0, 4, 9], [-16, -1, 5], [16, -1, 5], [-8, 15, 3.4], [8, 15, 3.4], [-24, -9, 3], [24, -9, 3]] as const

/** The robot with its arms round a pod, in the space of a pod's picture. */
export const ROBOT =
  `<defs>${linear('hull', [-34, -44], [26, 30], '#a5b6be', '#414d54', '#12171a')}${radial('eyes', [0, 4], 46, ['rgba(255,140,50,.45)', 'rgba(255,140,50,0)'])}</defs>` +
  line('M0 -148V-120', '#040506', 13) +
  line('M0 -148V-120', '#20272b', 9) +
  line('M0 -148V-120', '#6d7c84', 2) +
  '<g transform="translate(0 -98) scale(.86)"><g><animateTransform attributeName="transform" type="translate" values="0 0;0 2.5;0 0" dur="5.5s" repeatCount="indefinite"/>' +
  arm(-1, 2) +
  arm(1, 2) +
  arm(-1, 1) +
  arm(1, 1) +
  '<path d="M-30 8C-40 -30 -18 -46 0 -46C18 -46 40 -30 30 8C20 26 -20 26 -30 8Z" fill="url(#hull)"/>' +
  line('M-31 -8Q0 -20 31 -8M-12 -44Q-17 -28 -14 -15M12 -44Q17 -28 14 -15', 'rgba(0,0,0,.6)', 1.6) +
  LENSES.map(
    ([x, y, r]) =>
      `<circle cx="${x}" cy="${y}" r="${r + 2}" fill="#050607"/><circle cx="${x}" cy="${y}" r="${n(r * 0.72)}" fill="#ff9b3d"/><circle cx="${n(x - r * 0.2)}" cy="${n(y - r * 0.24)}" r="${n(r * 0.2)}" fill="#fff"/>`,
  ).join('') +
  arm(-1, 0) +
  arm(1, 0) +
  '<circle cy="4" r="46" fill="url(#eyes)"/></g></g>'
