// Whoever fails is taken out: the robot comes down, takes hold, and carries them
// up and out of the picture. It plays once, from when the picture is first drawn.
import { GRIP, ROBOT } from './core'
import { GRAB, limpSvg, line, n } from './pods'

const LIFT = GRAB + 0.6

/** In the space of a pod's picture; `rise` is how far up the picture's edge is. */
export const exitSvg = (who: number, rise: number): string => {
  const total = Number(n(LIFT + 1 + rise / 300))
  const at = (second: number): string => (second / total).toFixed(4)
  const move = (first: number): string =>
    `<animateTransform attributeName="transform" type="translate" dur="${total}s" fill="freeze" calcMode="spline" values="0 ${first};0 ${first};0 0;0 0;0 4;0 -3;0 0;0 ${-rise}" ` +
    `keyTimes="0;${[0.3, 1.6, GRAB, GRAB + 0.2, GRAB + 0.4, LIFT].map(at).join(';')};1" keySplines="0 0 1 1;.3 0 .2 1;${Array(4).fill('.4 0 .6 1').join(';')};.5 0 .7 1"/>`
  const until = '<set attributeName="display" to="none" begin="' + GRAB + 's"/>'
  const from = '<set attributeName="display" to="inline" begin="' + GRAB + 's"/>'
  const cable = `M0 ${n(-rise - 150)}V-140`

  return (
    `<g display="none">${from}<g>${move(0)}${limpSvg(who)}</g></g>` +
    `<g transform="translate(0 ${-rise})">${move(-rise)}${line(cable, '#040506', 13)}${line(cable, '#20272b', 9)}${line(cable, '#6d7c84', 2)}` +
    `<g>${until}${ROBOT}</g><g display="none">${from}${GRIP}</g></g>`
  )
}
