// The office: the same subagents as in the list, as people at desks. Who somebody is (name, job, looks)
// is made up here from the order they started in and the task they got; what they do is from the logs.
import { h, s, icon, st, reconcile } from './dom.mjs';
import { t, tn, num } from './i18n.mjs';
import { clean, compact, dur, firstSentence, hms, when } from './format.mjs';
import { S, agentById, cwd, dirty, now, session } from './store.mjs';
import { elapsedMs, groupOf, isActive, markOf, nowLine, wordOf } from './status.mjs';
import { learnOutcomes, realAgents } from './data.mjs';
import { sentence } from './steps.mjs';
import { compose } from './timeline.mjs';

const DESKS = 8; // on one floor: two rows of four
const LOG_SHOWN = 12;
const STAFF_MAX = 400;

const R = {};
let act = null;
let floor = 0;
let floorFor; // the agent and desk the floor was last chosen for

export function mountOffice(root, actions) {
  act = actions;
  R.root = root;
  R.title = h('h1');
  R.sum = h('p', { class: 'office__sum', 'aria-live': 'polite' });
  R.prev = h('button', { class: 'btn btn--quiet btn--icon', type: 'button', on: { click: () => turn(-1) } }, icon('back'));
  R.next = h('button', { class: 'btn btn--quiet btn--icon', type: 'button', on: { click: () => turn(1) } }, icon('chevron'));
  R.floor = h('span', { class: 'num', role: 'status' });
  R.lift = h('div', { class: 'office__lift' }, R.prev, R.floor, R.next);
  R.desks = s('g');
  R.scene = s('svg', { class: 'office__scene', viewBox: `0 0 ${VW} ${VH}`, 'aria-hidden': 'true' }, room(), R.desks);
  R.tags = h('div', { class: 'office__tags' });
  R.stage = h('div', { class: 'office__stage' }, h('div', { class: 'office__room' }, R.scene, R.tags));
  R.staffTitle = h('h2');
  R.staff = h('ol', { class: 'staff' });
  R.main = h('main', { class: 'office__main' }, h('header', { class: 'office__head' }, h('div', null, R.title, R.sum), R.lift), R.stage, h('section', { class: 'office__staff' }, R.staffTitle, R.staff));
  R.who = h('div', { class: 'who' });
  R.log = h('ol', { class: 'log' });
  R.logTitle = h('h3');
  R.logNone = h('p', { class: 'office__sum' });
  R.steps = h('button', { class: 'btn', type: 'button', on: { click: () => act.steps() } });
  R.logBox = h('section', null, R.logTitle, R.logNone, R.log, R.steps);
  R.side = h('aside', { class: 'office__side' }, R.who, R.logBox);
  root.append(R.main, R.side);
}
function turn(by) { floor += by; dirty('office'); }

/* ------------------------------------------------------------- who is who */

const NAMES = 'Alva Bo Cleo Dex Edda Finn Gia Hugo Ines Jory Kaya Liv Milo Nell Otis Pia Quin Remy Suki Teo Una Vera Wim Yara Zane Ada Beck Cora Dov Elio Faye Gus Hana Ivo Juno Kit Lena Mika Noor Odin Posy Rafa Sami Tove Uma Vito Wren Zoe'.split(' ');
// the first line that fits the task names the job
const JOBS = [
  ['tester', /\b(tests?|testing|qa|e2e)\b/], ['lookout', /\b(watch|monitor|keep an eye|logs?)\b/], ['reviewer', /\b(review|audit|security|verify|check|validate|critic)/],
  ['designer', /\b(design|css|styles?|layout|ui|ux|icons?|logo)\b/], ['writer', /\b(translat\w*|docs?|documentation|readme|e?mails?|texts?|copy|article)\b/],
  ['scout', /\b(explore|find|map|search|scout|locate|look for)\b/], ['researcher', /\b(research|read|study|investigate|compare|learn)/],
  ['fixer', /\b(fix|clean|repair|debug|migrat|refactor|remove)/], ['builder', /\b(build|write|implement|add|create|make|code|update|set up)\b/],
];
export function jobOf(a) {
  if (a.kind === 'main') return 'lead';
  const find = (x) => (JOBS.find(([, re]) => re.test(clean(x || '').toLowerCase())) || [])[0];
  return find(a.description) || find(a.type) || 'helper';
}
/** Everyone in the office, the lead first and then in the order they started, so that nobody changes desk. */
export function staffOf(sess) {
  const agents = [...realAgents(sess)].sort((a, b) => (a.startedAt || Infinity) - (b.startedAt || Infinity) || (a.id < b.id ? -1 : 1));
  return [...(sess.main ? [{ a: sess.main, name: 'Claude' }] : []), ...agents.map((a, i) => ({ a, name: NAMES[i % NAMES.length] + (i >= NAMES.length ? ' ' + (Math.floor(i / NAMES.length) + 1) : '') }))]
    .map((p, i) => ({ ...p, desk: i + 1, job: jobOf(p.a), look: lookOf(i) }));
}

/* --------------------------------------------------------- pixel people */

const SKIN = [['#f3c3a0', '#d99c7c'], ['#a9694a', '#864e37'], ['#e0a37a', '#bd8060'], ['#7b4a38', '#5f3629'], ['#fad7bd', '#e0ae92']];
const HAIR = ['#3a2a3c', '#e5a545', '#c4532f', '#6d4430', '#cf5b86', '#2f7f7a', '#efe2cf'];
const SHIRT = [['#2fa58a', '#1f7d69'], ['#e8894a', '#bf6630'], ['#5d86d6', '#4166ae'], ['#d95f7f', '#ad4361'], ['#e7bd55', '#bd9336'], ['#8d6bc4', '#6c4da1']];
const lookOf = (i) => ({ skin: SKIN[(i * 3 + 1) % 5], hair: HAIR[(i * 5) % 7], shirt: SHIRT[i % 6], style: (i * 2 + (i >> 2)) % 5, glasses: i % 3 === 0, phones: i % 4 !== 2 });
const HEAD = `
....HHHHHH....
..HHHhhhHHHH..
.HHHhhHHHHHHH.
.HHHHHHHHHHHH.
HHHHHHHSHSSHH.
HHHHHSSSSSSSS.
HHHHSSSSESSES.
HHHsSSSSESSES.
.HHsSSSSSSSSS.
.HHSSSBSSSSSB.
..HsSSSSSMMS..
...sSSSSSSS...
....ssSSS.....`;
const STYLES = [ // laid over the head: [column, row, pixels]
  [], // short
  [[0, 5, 'HHHH\nHHH.\nHHH.\nHHH.\nHHH.\nHHH.\nHHHH\n.HHH\n.HHH\n..HH']], // long
  [[-2, -1, '.HHH\nHHhH\nHHHH\n.HH.']], // bun
  [[0, -1, '...HH.HH.HH...\n.HH.........H.\nH............H\nH............H'], [-1, 3, 'H\nH\nH\n.\nH']], // curls
  [[1, -1, '...CCCCCC...\n.CCCccCCCCC.\nCCCcCCCCCCCC\nCCCCCCCCCCCCcc']], // cap
];
const BODY = `
....TTTTT....
...TTTTTTT...
..TTTTTTTTT..
..TTTTTTTTT..
..TTTTTTTTT..
..TTTTTTTT...
..TTTTTTTT...
..PPPPPPPPPP.
..PPPPPPPPPPP
.........pPPP
..........PPP
..........PPP
..........WWWW`;
const REACH = `
tTT......
.tTTT..SS
..tTTTTSS
...tttt..`;
const REST = `
tTT.
.tTT
.tTT
.tTT
.tSS`;

const lines = (map) => map.replace(/^\n/, '').split('\n');
/** Pixels as one path for each colour, so a person is a dozen elements and not three hundred. */
function px(map, colours, x, y, z) {
  const d = {};
  lines(map).forEach((row, j) => { for (const m of row.matchAll(/([^.])\1*/g)) d[m[1]] = (d[m[1]] || '') + `M${(x + m.index * z).toFixed(1)} ${(y + j * z).toFixed(1)}h${(m[0].length * z + 0.25).toFixed(2)}v${(z + 0.25).toFixed(2)}h-${(m[0].length * z + 0.25).toFixed(2)}z`; });
  return Object.entries(d).map(([k, path]) => s('path', { d: path, fill: colours[k] }));
}
function head(look, x, y, z, asleep) {
  const c = { H: look.hair, h: look.hair === '#3a2a3c' ? '#5b4560' : '#ffffff55', S: look.skin[0], s: look.skin[1], E: asleep ? look.skin[1] : '#2a1f30', B: '#e8796f66', M: '#8d4146', C: look.shirt[1], c: look.shirt[0] };
  const out = [px(HEAD, c, x, y, z)];
  for (const [dx, dy, map] of STYLES[look.style]) out.push(px(map, c, x + dx * z, y + dy * z, z));
  if (look.glasses) out.push(px('GGGGGGGGG\nG..GG...G\nG..GG...G\nGGGG.GGGG', { G: '#2a1f30' }, x + 5 * z, y + 5 * z, z * 0.98));
  if (look.phones) out.push(px('...AAAA...\n.AA....A..\nA.........\nA.........\nA.........\nFF........\nFFF.......\nFFF.......\nFF........', { A: '#f4e6d2', F: '#ffb868' }, x + z, y - z * 0.9, z));
  return out;
}
function face(look) {
  return s('svg', { class: 'face', viewBox: '0 0 48 48', 'aria-hidden': 'true' }, s('rect', { width: 48, height: 48, fill: '#6b5475' }), px('..TTTTTTT..\n.TTTTTTTTT.\nTTTTTTTTTTT', { T: look.shirt[0] }, 7, 40, 3), head(look, 4, 5, 2.85));
}

/* ------------------------------------------------- the room, in isometric */

const W = 672, D = 420, WALL = 158; // the floor and the height of the walls
const OX = D + 18, OY = WALL + 16;
const VW = W + D + 36, VH = OY + (W + D) / 2 + 34;
const P = (x, y, z) => [x - y, (x + y) / 2 - (z || 0)];
const at = (list) => list.map((p) => P(...p).map((n) => n.toFixed(1)).join()).join(' ');
const poly = (fill, ...list) => s('polygon', { points: at(list), fill });
const EDGE = '#4a3a55';
/** A box, with the three sides one can see: top, left, right. */
function box(x, y, z, w, d, up, [top, left, right]) {
  const X = x + w, Y = y + d, Z = z + up;
  return s('g', { stroke: EDGE, 'stroke-width': 1, 'stroke-linejoin': 'round' }, poly(left, [x, Y, Z], [X, Y, Z], [X, Y, z], [x, Y, z]), poly(right, [X, y, Z], [X, Y, Z], [X, Y, z], [X, y, z]), poly(top, [x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z]));
}
const rect = (x, y, w, h2, fill, more) => s('rect', { x, y, width: w, height: h2, fill, ...more });
const deskAt = (i) => [40 + (i % 4) * 154, 46 + Math.floor(i / 4) * 172];

// The evening sky from the top down, in bands: a gradient element is not on the list of elements the page may use.
const SKY = [[51, 39, 92], [99, 56, 110], [147, 73, 127], [193, 105, 113], [238, 138, 98], [255, 203, 122]]
  .flatMap((c, i, all) => (all[i + 1] ? [0, 0.25, 0.5, 0.75].map((k) => `rgb(${c.map((v, j) => Math.round(v + (all[i + 1][j] - v) * k))})`) : [`rgb(${c})`]));

/** The view of the town at dusk in one wall. The group is drawn flat and then leaned onto the wall. */
function windows(len, seed, matrix) {
  const x0 = 34, x1 = len - 62, n = Math.round((x1 - x0) / 92);
  const w = (x1 - x0) / n;
  let r = seed * 7919;
  const rnd = (m) => { r = (r * 16807) % 2147483647; return r % m; };
  const town = (fill, base, spread, lit) => { const out = []; for (let x = x0; x < x1;) { const b = 13 + rnd(20), up = base + rnd(spread); out.push(rect(x, -44 - up, Math.min(b, x1 - x), up, fill)); if (lit) for (let k = 0; k < 4; k++) if (rnd(3)) out.push(rect(x + 3 + rnd(Math.max(1, b - 8)), -44 - 6 - rnd(Math.max(1, up - 8)), 2.6, 3.4, '#ffd08a')); x += b; } return out; };
  const top = -(WALL - 22), high = WALL - 66;
  return s('g', { transform: matrix },
    rect(x0 - 5, top - 5, x1 - x0 + 10, high + 10, '#3d2f48'), SKY.map((c, i) => rect(x0, top + high * i / SKY.length, x1 - x0, high / SKY.length + 0.6, c)),
    Array.from({ length: 12 }, () => rect(x0 + rnd(x1 - x0 - 4), top + 3 + rnd(26), 1.8, 1.8, '#ffe9cf')),
    seed === 2 ? s('circle', { cx: x0 + (x1 - x0) * 0.58, cy: -74, r: 15, fill: '#ffe3a3' }) : null,
    Array.from({ length: 5 }, () => rect(x0 + rnd(x1 - x0 - 50), top + 14 + rnd(30), 24 + rnd(26), 2.6, '#ffc9b066')),
    town('#a0567f', 18, 26), town('#54356a', 8, 30, true),
    Array.from({ length: n }, (_, i) => s('path', { d: `M${x0 + i * w + w * 0.5} ${top}l${w * 0.2} 0l${-w * 0.42} ${high}l${-w * 0.2} 0z`, fill: '#ffffff12' })),
    Array.from({ length: n - 1 }, (_, i) => rect(x0 + (i + 1) * w - 2.5, top, 5, high, '#3d2f48')),
    rect(x0 - 8, -42, x1 - x0 + 16, 6, '#d9c0cd'));
}
function plant(x, y, z, k) {
  const leaf = (a, b, c, d, fill) => s('path', { d: `M0 0Q${a} ${b} ${c} ${d}Q${a * 0.2} ${b * 0.9} 0 0z`, fill, stroke: '#1d5d50', 'stroke-width': 1 });
  const [px0, py0] = P(x, y, z);
  return s('g', { transform: `translate(${px0} ${py0}) scale(${k})` }, s('ellipse', { cx: 0, cy: 0, rx: 17, ry: 7, fill: '#2a1f3040' }),
    s('g', { transform: 'translate(0 -18)' }, leaf(-30, -14, -27, -34, '#2f9c7c'), leaf(30, -14, 27, -34, '#2f9c7c'), leaf(-20, -30, -13, -52, '#49b795'), leaf(20, -30, 14, -50, '#49b795'), leaf(-9, -30, 1, -58, '#74d6b6')),
    s('path', { d: 'M-12 -20h24l-4 21q-8 4-16 0z', fill: '#f0dfd0', stroke: EDGE }));
}
function room() {
  const tiles = [];
  for (let i = 0; i < 8; i++) for (let j = 0; j < 5; j++) if ((i + j) % 2) tiles.push(poly('#7d6785', [i * 84, j * 84], [(i + 1) * 84, j * 84], [(i + 1) * 84, (j + 1) * 84], [i * 84, (j + 1) * 84]));
  const time = new Date(now());
  const hand = (turnBy, len, wide) => s('line', { x1: 0, y1: 0, x2: 0, y2: -len, stroke: '#3d2f48', 'stroke-width': wide, 'stroke-linecap': 'round', transform: `rotate(${turnBy})` });
  return s('g', { transform: `translate(${OX} ${OY})` },
    box(-8, -8, -16, W + 16, D + 16, 16, ['#5d4b69', '#46374f', '#392c42']),
    poly('#735e7c', [0, 0], [W, 0], [W, D], [0, D]), tiles,
    poly('#b096b2', [0, 0, 0], [W, 0, 0], [W, 0, WALL], [0, 0, WALL]), poly('#9d84a4', [0, 0, 0], [0, D, 0], [0, D, WALL], [0, 0, WALL]),
    windows(W, 2, 'matrix(1 .5 0 1 0 0)'), s('g', null, windows(D, 1, 'matrix(-1 .5 0 1 0 0)')),
    // light from the windows on the floor
    s('g', { fill: '#ffb87a', opacity: 0.13 }, [70, 260, 450].map((x) => s('polygon', { points: at([[x, 0], [x + 130, 0], [x + 190, 150], [x + 60, 150]]) }))),
    poly('#cdb3c6', [0, 0, 9], [W, 0, 9], [W, 0, 0], [0, 0, 0]), poly('#bba1b8', [0, 0, 9], [0, D, 9], [0, D, 0], [0, 0, 0]),
    box(-8, -8, WALL, W + 8, 8, 5, ['#ead5dc', '#cdb3c6', '#a88fad']), box(-8, 0, WALL, 8, D, 5, ['#ead5dc', '#cdb3c6', '#a88fad']),
    s('g', { transform: `matrix(-1 .5 0 1 0 0) translate(${D - 30} -104) scale(-1 1)` }, s('circle', { r: 16, fill: '#f8ecdc', stroke: '#3d2f48', 'stroke-width': 3 }), hand(time.getHours() * 30 + time.getMinutes() / 2, 8, 2.6), hand(time.getMinutes() * 6, 12, 1.8)),
    s('g', { transform: `matrix(1 .5 0 1 0 0) translate(${W - 47} -122)` }, rect(0, 0, 33, 42, '#f8ecdc', { stroke: '#3d2f48', 'stroke-width': 2 }), rect(4, 4, 25, 34, '#ffb27c'), s('circle', { cx: 20, cy: 14, r: 5, fill: '#fff0c4' }), s('path', { d: 'M4 38V27l8-8 7 9 5-5 5 6v9z', fill: '#7a4a78' })),
    plant(24, D - 26, 0, 1.15), plant(W - 26, 26, 0, 1.15));
}

/* ------------------------------------------------------------------ desks */

const AWAY = /^(killed|noResult|pending)$/; // nobody is at the desk
const AT_IT = /^(running|wasRunning)$/;

/** What is on the screen says how it goes; only somebody who works has code on it. */
function screen(mark, i) {
  const on = (kids) => s('g', { transform: 'matrix(1 .5 0 1 0 0)' }, kids);
  const line = (x, y, w, fill) => rect(x, y, w, 2.6, fill);
  const code = [['#ffb868', 4, 12], ['#74d6b6', 8, 22], ['#f4e6d2', 8, 15], ['#d95f7f', 12, 20], ['#74d6b6', 8, 12], ['#f4e6d2', 4, 17]];
  const mid = (d, c) => s('path', { d, fill: 'none', stroke: c, 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  if (AT_IT.test(mark)) return on(s('g', { class: 'desk__code' }, code.map(([c, x, w], k) => line(x, 5 + k * 5.4, w + ((i * 7 + k * 5) % 14), c))));
  if (mark === 'completed') return on(mid('M17 20l7 7 13-14', '#63cfae'));
  if (mark === 'failed') return on(mid('M19 12l14 14M33 12l-14 14', '#ff7a66'));
  if (mark === 'quiet' || mark === 'waiting' || mark === 'idle') return on([14, 24, 34].map((x) => rect(x, 17, 4.5, 4.5, '#8a7c96')));
  return on([]);
}
function deskArt(p, i) {
  const mark = p ? markOf(p.a) : 'empty';
  const sel = p && p.a.id === S.agentId;
  const here = p && !AWAY.test(mark);
  const works = AT_IT.test(mark);
  const wall = sel ? ['#ffe0ae', '#cbb1c8', '#b79cb7'] : ['#e2cbd6', '#bfa5bf', '#a98fae'];
  const [x, y] = deskAt(i);
  const [gx, gy] = P(x, y);
  const lit = here && mark !== 'idle';
  const mug = p ? p.look.shirt[0] : '#cdb3c6';
  const hx = -44, hy = -30, z = 3.2; // the top left corner of the person
  return s('g', { class: `desk is-${mark}${sel ? ' is-selected' : ''}`, transform: `translate(${(OX + gx).toFixed(1)} ${(OY + gy).toFixed(1)})` },
    poly(works ? '#ffb86838' : '#4d3c5a55', [4, 4], [146, 4], [146, 134], [4, 134]),
    sel ? s('polyline', { points: at([[0, 138], [150, 138], [150, 60]]), fill: 'none', stroke: '#ffe0ae', 'stroke-width': 3, 'stroke-linejoin': 'round' }) : null,
    box(0, 0, 0, 150, 5, 52, wall), box(0, 5, 0, 5, 122, 52, wall),
    // on the walls of the booth: notes and a poster
    s('g', { transform: 'matrix(1 .5 0 1 0 0)' }, rect(108, -42, 11, 11, '#ffd877'), rect(123, -39, 11, 11, i % 2 ? '#f29a9a' : '#8fdcc4')),
    s('g', { transform: 'matrix(-1 .5 0 1 5 2.5)' }, rect(78, -44, 24, 30, '#f8ecdc'), rect(81, -41, 18, 24, ['#8fc7d8', '#ffb27c', '#b7a0dc'][i % 3])),
    p && i % 3 !== 1 ? plant(22, 108, 0, 0.62) : null,
    // the desk
    box(100, 10, 0, 38, 44, 27, ['#e8d8d2', '#c9b1c0', '#a88fad']), poly('#4a3a5570', [30, 60], [140, 60], [140, 18], [30, 18]),
    box(24, 7, 27, 120, 50, 5, ['#f7ebdf', '#d8c2c8', '#b99fb6']),
    works ? s('polygon', { points: at([[48, 24, 32], [104, 24, 32], [116, 56, 32], [40, 56, 32]]), fill: '#ffb86850' }) : null,
    box(66, 14, 32, 18, 8, 6, ['#4a3a55', '#33283d', '#2a2033']),
    box(46, 14, 38, 60, 5, 42, ['#54445f', '#2a2033', '#231a2b']),
    s('g', { transform: `translate(${P(49.5, 19, 76).join(' ')})` }, s('polygon', { points: '0,0 53,26.5 53,63 0,36.5', fill: lit ? '#1c1830' : '#17131d' }), p ? screen(mark, p.desk) : null),
    box(56, 40, 32, 36, 11, 2, ['#5d4c69', '#3d2f48', '#33283d']),
    s('g', { transform: `translate(${P(122, 32, 32).join(' ')})` }, s('path', { d: 'M5 -9q8 0 6 5t-7 3', fill: 'none', stroke: mug, 'stroke-width': 2.4 }), rect(-6, -13, 12, 13, mug, { rx: 2 }), s('ellipse', { cx: 0, cy: -13, rx: 6, ry: 2.6, fill: '#5b3a34' }), works ? s('path', { class: 'desk__steam', d: 'M-2 -18q-3 -4 0 -7t0 -7M3 -19q-3 -3 0 -6', fill: 'none', stroke: '#ffffff70', 'stroke-width': 1.5, 'stroke-linecap': 'round' }) : null),
    // the chair and whoever sits on it
    s('g', { transform: here ? null : 'translate(-14 10)' },
      s('ellipse', { cx: -22, cy: 66, rx: 32, ry: 13, fill: '#2a1f3045' }),
      s('path', { d: 'M-24 44v16M-24 58l-16 7M-24 58l15 7M-24 58l-3 13M-24 58l17 -2M-24 58l-18 -1', fill: 'none', stroke: '#2f2438', 'stroke-width': 4, 'stroke-linecap': 'round' }),
      s('path', { d: 'M-40 38l20 -6 18 8 -20 8z', fill: '#54445f', stroke: '#2f2438' }),
      here ? person(p, mark, hx, hy, z) : null,
      s('path', { d: 'M-50 14q0 -5 5 -4l8 3q4 1 4 5v18q0 5 -5 4l-8 -4q-4 -2 -4 -6z', fill: '#4d3e59', stroke: '#2f2438' }), s('path', { d: 'M-45 18l7 3M-45 23l7 3', stroke: '#75627f', 'stroke-width': 1.6 })));
}
function person(p, mark, x, y, z) {
  const { look } = p;
  const c = { T: look.shirt[0], t: look.shirt[1], u: look.shirt[1], S: look.skin[0], P: '#4b4470', p: '#393358', W: '#f8ecdc' };
  const works = AT_IT.test(mark);
  const down = mark === 'failed';
  return s('g', { class: 'person' }, px(BODY, c, x + z, y + 12 * z, z),
    s('g', down ? { transform: `rotate(24 ${x + 6 * z} ${y + 12 * z}) translate(3 5)` } : { class: 'person__head' }, head(look, x, y, z, down || mark === 'idle')),
    works || down ? s('g', { class: 'person__arm' }, px(REACH, c, x + 5.5 * z, y + 14 * z, z)) : px(REST, c, x + 5 * z, y + 14.5 * z, z));
}

/* ---------------------------------------------------------------- drawing */

const ring = (p) => p.a.id === S.agentId;
const jobWord = (p) => t('office.job_' + p.job);
const task = (p) => (p.a.kind === 'main' ? clean(session().title || '') || t('conversation.main') : clean(p.a.description || p.a.type || ''));

export function drawOffice() {
  const sess = session();
  if (!sess) return;
  const staff = staffOf(sess);
  const chosen = staff.findIndex(ring);
  if (chosen >= 0) learnOutcomes([staff[chosen].a]);
  const moved = S.agentId + chosen !== floorFor;
  floorFor = S.agentId + chosen;
  if (moved && chosen >= 0) floor = Math.floor(chosen / DESKS);
  const floors = Math.max(1, Math.ceil(staff.length / DESKS));
  floor = Math.max(0, Math.min(floors - 1, floor));
  const crew = staff.filter((p) => p.a.kind !== 'main');
  const busy = crew.filter((p) => isActive(p.a) && markOf(p.a) === 'running').length;
  const quiet = crew.filter((p) => markOf(p.a) === 'quiet').length;
  const done = crew.filter((p) => groupOf(p.a) === 'done').length;

  R.root.setAttribute('aria-label', t('office.title'));
  R.title.textContent = t('office.title');
  R.sum.textContent = crew.length ? [busy ? tn('roster.summaryRunning', busy) : t('roster.summaryNoneRunning'), quiet ? tn('roster.summaryQuiet', quiet) : '', t('roster.summaryDone', { done: num(done), total: num(crew.length) })].filter(Boolean).join(' ') : t('empty.noSubagentsTitle') + '.';
  R.lift.hidden = floors < 2;
  R.floor.textContent = t('office.floor', { n: num(floor + 1), total: num(floors) });
  R.prev.disabled = floor === 0; R.next.disabled = floor === floors - 1;
  for (const [b, k] of [[R.prev, 'floorDown'], [R.next, 'floorUp']]) { b.title = t('office.' + k); b.setAttribute('aria-label', b.title); }

  const here = Array.from({ length: DESKS }, (_, i) => ({ i, p: staff[floor * DESKS + i] || null }));
  reconcile(R.desks, here, { key: (d) => d.i, sig: (d) => (d.p ? [d.p.a.id, markOf(d.p.a), ring(d.p)].join() : ''), render: (d) => {
    const g = deskArt(d.p, d.i);
    if (d.p) g.addEventListener('click', () => act.go(d.p.a.id)); // the name tag is the button for keyboards
    return g;
  } });
  reconcile(R.tags, here.filter((d) => d.p), { key: (d) => d.p.a.id, sig: (d) => [d.i, markOf(d.p.a), ring(d.p), d.p.name, d.p.job].join(), render: ({ i, p }) => {
    const [x, y] = deskAt(i);
    const [px1, py1] = P(x + 90, y + 124);
    return h('button', { class: 'tag', type: 'button', title: task(p), 'aria-pressed': ring(p), data: { fk: 'tag', agent: p.a.id }, vars: { '--x': ((OX + px1) / VW * 100).toFixed(2) + '%', '--y': ((OY + py1) / VH * 100).toFixed(2) + '%' }, on: { click: () => act.go(p.a.id) } },
      st(markOf(p.a)), h('span', null, h('b', null, p.name), h('small', null, jobWord(p)), h('span', { class: 'sr' }, wordOf(p.a))));
  } });

  // on a phone the room is wider than the screen: bring the chosen desk, or the middle, into view
  if (moved) { const [x, y] = chosen >= 0 ? deskAt(chosen % DESKS) : [W / 2, D / 2]; R.stage.scrollLeft = (OX + x - y) / VW * R.stage.scrollWidth - R.stage.clientWidth / 2; }

  R.staffTitle.textContent = t('office.staff');
  reconcile(R.staff, staff.slice(0, STAFF_MAX), { key: (p) => p.a.id, sig: (p) => [p.name, p.job, task(p), markOf(p.a), wordOf(p.a), ring(p)].join(), render: (p) => h('li', null,
    h('button', { class: 'staff__btn', type: 'button', 'aria-current': ring(p) ? 'true' : null, data: { fk: 'staff' }, on: { click: () => act.go(p.a.id) } },
      face(p.look), h('span', { class: 'staff__who' }, h('b', null, p.name), ' ', h('span', null, jobWord(p))), h('span', { class: 'staff__task' }, task(p)), h('span', { class: 'staff__state' }, st(markOf(p.a)), wordOf(p.a)))) });
  drawSide(staff[chosen]);
}

let sideStamp = '';
function drawSide(p) {
  R.logBox.hidden = !p;
  if (!p) { sideStamp = ''; R.who.replaceChildren(h('p', { class: 'office__sum' }, t('office.pick'))); return; }
  const { a } = p;
  const line = groupOf(a) === 'done' ? '' : nowLine(a, cwd());
  const tokens = a.tokens && a.tokens.context;
  const stamp = [a.id, p.name, p.desk, a.rev, wordOf(a), line, task(p)].join();
  if (stamp !== sideStamp) {
    sideStamp = stamp;
    const fact = (word, value, cls) => h('div', null, h('dt', null, word), h('dd', cls ? { class: cls } : null, value));
    R.who.replaceChildren(
      h('div', { class: 'who__top' }, face(p.look), h('div', null, h('h2', null, p.name), h('p', null, t('office.jobAtDesk', { job: jobWord(p), n: num(p.desk) })), h('p', { class: 'who__state' }, st(markOf(a)), wordOf(a)))),
      h('h3', null, t('office.assignment')), h('p', null, task(p)),
      ...(line && line !== wordOf(a) ? [h('p', { class: 'office__sum' }, line)] : []),
      h('dl', { class: 'who__facts' }, elapsedMs(a) !== null && a.kind !== 'main' ? fact(t(isActive(a) ? 'facts.durationRunning' : 'facts.duration'), dur(elapsedMs(a)), 'js-office-clock') : null, fact(t('facts.steps'), tn('facts.usedValue', a.toolCalls || 0)), tokens ? fact(t('facts.tokens'), compact(tokens)) : null));
  }
  const o = S.open;
  const ready = o && o.id === a.id && o.state === 'ready';
  if (ready) compose(o);
  const log = ready ? o.items.filter((it) => /^(text|step|report|error)$/.test(it.k)).slice(-LOG_SHOWN).reverse() : [];
  R.logTitle.textContent = t('office.log');
  R.logNone.hidden = log.length > 0;
  R.logNone.textContent = t(ready ? 'office.logNone' : o && o.state === 'error' ? 'error.logUnreadableTitle' : 'loading.log');
  R.steps.textContent = t('office.allSteps');
  reconcile(R.log, log, { key: (it) => it.key, sig: (it) => [Boolean(it.result), it.open, it === o.report].join(), render: (it) => {
    const bad = it.k === 'error' || (it.result && it.result.ok === false);
    const last = it.k === 'report' || it === o.report;
    return h('li', { class: bad ? 'is-bad' : last ? 'is-report' : it.open ? 'is-now' : null },
      h('time', { title: it.ts ? when(it.ts, now(), true) : null }, it.ts ? hms(it.ts) : ''),
      last ? h('b', null, t('block.reportTitle')) : bad ? h('b', null, t('block.toolFailed')) : null,
      h('p', null, it.k === 'step' ? sentence(it, cwd(), it.open) : firstSentence(it.text, 220)));
  } });
}
/** Once a second: clocks, and people who have gone quiet. */
export function tickOffice() {
  const a = agentById(S.agentId);
  const clock = R.who.querySelector('.js-office-clock');
  if (a && clock && isActive(a)) clock.textContent = dur(elapsedMs(a));
  dirty('office');
}
