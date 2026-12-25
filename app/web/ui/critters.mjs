// The small animals in the terrarium. Each is drawn from the side, facing right, and sits on the point 0,0.
import { s } from './dom.mjs';

const INK = '#241a18';
const oval = (cx, cy, rx, ry, fill, more) => s('ellipse', { cx, cy, rx, ry, fill, ...more });
const dot = (cx, cy, r, fill) => s('circle', { cx, cy, r, fill });
const fillOf = (d, fill) => s('path', { d, fill });
const line = (d, stroke, width) => s('path', { d, fill: 'none', stroke, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });

// colour, shadow, light
const HUES = [['#7cc05a', '#4f8f3f', '#cdeaa0'], ['#ef8e3f', '#bd5f29', '#ffd595'], ['#3fb3a2', '#26796f', '#abe9d8'], ['#e8779a', '#b34a70', '#ffc9d6'], ['#f0c04a', '#bd8a2a', '#fff0b4'], ['#6c9be6', '#446cb3', '#c9dfff'], ['#e2604f', '#a63a34', '#ffc0ac'], ['#a884dc', '#7455aa', '#dfccff']];

/** `mood` is open, happy (done), half (quiet) or out (failed). */
function eye(x, y, r, mood, lid) {
  if (mood === 'happy') return line(`M${x - r * 0.75} ${y + r * 0.2}q${r * 0.75} ${-r * 1.1} ${r * 1.5} 0`, INK, 2.8);
  if (mood === 'out') return line(`M${x - r * 0.55} ${y - r * 0.55}l${r * 1.1} ${r * 1.1}M${x + r * 0.55} ${y - r * 0.55}l${-r * 1.1} ${r * 1.1}`, INK, 2.6);
  return [dot(x, y, r, '#fffaf0'), dot(x + r * 0.28, y + r * 0.1, r * 0.58, INK), dot(x + r * 0.05, y - r * 0.2, r * 0.2, '#fff'),
    mood === 'half' ? fillOf(`M${x - r - 0.8} ${y + r * 0.1}a${r + 0.8} ${r + 0.8} 0 0 1 ${2 * r + 1.6} 0z`, lid) : null];
}
const smile = (x, y, w, mood) => line(mood === 'out' ? `M${x} ${y + 3}q${w / 2} -6 ${w} 0` : `M${x} ${y}q${w / 2} ${mood === 'happy' ? 11 : 6} ${w} -1`, INK, 2.2);

// each gives [body, head, arm]
const KINDS = {
  frog: ([c, d, l], m) => [
    [oval(-34, -13, 19, 13, d), line('M-44 -3h24', d, 7), oval(-16, -28, 26, 26, c), oval(-7, -22, 16, 19, l), dot(-34, -36, 4, d), dot(-28, -46, 3, d), line('M-12 -3h18', c, 7)],
    [dot(-23, -72, 11, c), dot(10, -74, 11, c), oval(-6, -58, 31, 20, c), oval(-3, -51, 24, 11, l), dot(-27, -55, 4, '#ff8f7d88'), dot(18, -56, 4, '#ff8f7d88'), eye(-22, -73, 8, m, d), eye(11, -75, 8, m, d), smile(-18, -54, 30, m)],
    [line('M-2 -32q6 16 24 23', d, 9), line('M-2 -33q6 16 24 23', c, 6.5), dot(23, -9, 4.4, c)]],
  gecko: ([c, d, l], m) => [
    [line('M-28 -7q-36 5 -38 -17q0 -14 12 -13q9 3 3 11', c, 8.5), fillOf('M-38 -1q-6 -36 14 -56l24 4q10 28 0 52z', c), fillOf('M-12 -1q-6 -30 4 -50l10 3q8 26 -2 47z', l), line('M-34 -3h16M-10 -3h16', d, 7), dot(-28, -40, 3.4, d), dot(-31, -26, 4, d), dot(-25, -14, 3, d)],
    [fillOf('M-30 -62q2 -23 27 -23q25 1 33 17q3 11 -9 15q-22 7 -40 2q-12 -3 -11 -11z', c), dot(-20, -72, 3, d), dot(-13, -79, 2.6, d), dot(4, -75, 11.5, c), eye(5, -75, 9, m, d), dot(26, -67, 1.5, INK), dot(-7, -61, 4, '#ff8f7d88'), smile(4, -60, 20, m)],
    [line('M-2 -34q8 18 24 25', d, 7.5), line('M-2 -35q8 18 24 25', c, 5.5), dot(19, -7, 3.2, c), dot(25, -7, 3.2, c), dot(24, -13, 3.2, c)]],
  turtle: ([c, d, l], m) => [
    [line('M-52 -7l-9 3', l, 6), oval(-38, -6, 12, 8, l), oval(4, -6, 12, 8, l), fillOf('M-56 -10q0 -47 34 -47q34 0 36 47z', c), line('M-22 -56v14l-14 10v22M-22 -42l14 10v22M-36 -32l-16 -3M-8 -32l18 -3', d, 2.6), line('M-56 -11h70', d, 8)],
    [line('M8 -24q8 -8 6 -26', l, 14), oval(17, -58, 19, 15, l), dot(8, -53, 3.6, '#ff8f7d88'), eye(20, -62, 6.6, m, c), s('circle', { cx: 20, cy: -62, r: 9.5, fill: 'none', stroke: INK, 'stroke-width': 2 }), line('M10.500 -62l-11 -3', INK, 2), smile(15, -50, 15, m)],
    [line('M6 -21q6 11 17 13', d, 9), line('M6 -22q6 11 17 13', l, 6.5)]],
  snail: ([c, d, l], m) => [
    [fillOf('M-66 -1q16 -13 42 -13q24 0 26 -20q2 -20 18 -20q18 1 14 24q-4 27 -26 29z', l), dot(-22, -37, 29, c), line('M-22 -37a5 5 0 0 1 10 0a11 11 0 0 1 -22 0a16 16 0 0 1 32 0a21 21 0 0 1 -37 14', d, 3.6)],
    [line('M14 -48L7 -72M24 -48L29 -73', l, 5), dot(6, -75, 7, l), dot(30, -76, 7, l), eye(6, -75, 5.8, m, d), eye(30, -76, 5.8, m, d), dot(13, -38, 3.4, '#ff8f7d88'), smile(16, -39, 13, m)],
    [line('M14 -24q3 12 12 15', d, 6.5), line('M14 -25q3 12 12 15', l, 4.6)]],
  beetle: ([c, d], m) => [
    [line('M-36 -12l-8 10M-18 -6l-4 5M-2 -10l4 8', INK, 4.5), oval(-19, -30, 30, 27, c), line('M-34 -53q14 26 6 49', INK, 2.6), dot(-36, -34, 6, INK), dot(-13, -40, 6, INK), dot(-12, -20, 5, INK), dot(-32, -16, 4.4, INK), line('M-42 -42q6 -12 17 -14', '#ffffff66', 4)],
    [line('M4 -64q-4 -16 -14 -18M16 -64q4 -14 14 -15', INK, 2.6), dot(-11, -82, 3.4, d), dot(31, -79, 3.4, d), oval(10, -52, 18, 16, '#3a2c33'), eye(5, -55, 6.2, m === 'happy' || m === 'out' ? 'open' : m, '#6a535c'), eye(19, -54, 6.2, m === 'happy' || m === 'out' ? 'open' : m, '#6a535c'), dot(0, -46, 3, '#ff8f7d99'), line(m === 'out' ? 'M7 -41q6 -5 12 0' : 'M7 -44q6 6 12 0', '#ffe9d6', 2)],
    [line('M2 -34q6 16 20 23M4 -26q6 12 22 18', INK, 4.4)]],
  chameleon: ([c, d, l], m) => [
    [line('M-32 -10q-30 6 -33 -14q0 -16 14 -16q12 1 11 12q-2 9 -10 6', c, 7.5), [[-41, -30], [-40, -42], [-33, -52], [-23, -58]].map(([x, y]) => dot(x, y, 4.6, d)), fillOf('M-40 -3q-8 -50 24 -56q24 2 22 34q-2 18 -12 22z', c), line('M-32 -40q10 8 6 30M-20 -50q12 12 8 40', l, 4.4), line('M-32 -3h14M-10 -3h14', d, 7)],
    [fillOf('M-19 -50q-12 -40 12 -41q12 4 28 18q15 9 14 17q-5 11 -24 11q-22 2 -30 -5z', c), fillOf('M-17 -62q-6 -28 8 -27q4 14 -2 27z', d), dot(8, -63, 11.5, d), dot(8, -63, 9.5, l), eye(9, -63, 6.8, m, d), smile(8, -50, 22, m)],
    [line('M-4 -32q8 16 26 23', d, 8), line('M-4 -33q8 16 26 23', c, 5.6), dot(23, -9, 3.8, c)]],
};
const KIND_OF = { lead: 'chameleon', lookout: 'chameleon', designer: 'chameleon', scout: 'gecko', reviewer: 'turtle', researcher: 'turtle', writer: 'snail', tester: 'beetle', fixer: 'beetle' }; // everybody else is a frog

/** What somebody looks like: the kind of animal goes with the job, the colour with the place in the line. */
export const lookOf = (job, i) => ({ kind: KIND_OF[job] || 'frog', hue: HUES[(i * 3 + 1) % HUES.length] });

export function critter({ kind, hue }, mood, works) {
  const [body, head, arm] = KINDS[kind](hue, mood);
  return s('g', { class: 'critter' + (works ? ' is-busy' : '') }, body,
    s('g', mood === 'out' ? { transform: 'translate(12 4) rotate(13)' } : { class: 'critter__head' }, head), s('g', { class: 'critter__arm' }, arm));
}
export function face(look) {
  return s('svg', { class: 'face', viewBox: '-34 -94 82 82', 'aria-hidden': 'true' }, s('rect', { x: -34, y: -94, width: 82, height: 82, fill: '#2c4a3b' }), dot(7, -46, 35, '#3d6650'), critter(look, 'open'));
}
