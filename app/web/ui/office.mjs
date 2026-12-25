// The office, a terrarium: the same subagents as in the list, as people at desks in a glass tank. Who somebody is (name, job, looks)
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
  R.scene = s('svg', { class: 'office__scene', viewBox: `0 0 ${VW} ${VH}`, 'aria-hidden': 'true' }, room(), R.desks, glass());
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
/** Everyone in the terrarium, the lead first and then in the order they started, so that nobody changes desk. */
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
  return s('svg', { class: 'face', viewBox: '0 0 48 48', 'aria-hidden': 'true' }, s('rect', { width: 48, height: 48, fill: '#3f5b46' }), px('..TTTTTTT..\n.TTTTTTTTT.\nTTTTTTTTTTT', { T: look.shirt[0] }, 7, 40, 3), head(look, 4, 5, 2.85));
}

/* ------------------------------------------------- the room, in isometric */

const W = 672, D = 452, WALL = 158; // the floor and the height of the walls
const SOIL = 34; // how deep the ground is, seen through the glass in front
const OX = D + 18, OY = WALL + 16;
const VW = W + D + 36, VH = OY + (W + D) / 2 + SOIL + 18;
const P = (x, y, z) => [x - y, (x + y) / 2 - (z || 0)];
const at = (list) => list.map((p) => P(...p).map((n) => n.toFixed(1)).join()).join(' ');
const poly = (fill, ...list) => s('polygon', { points: at(list), fill });
const EDGE = '#2c2119';
/** A box, with the three sides one can see: top, left, right. */
function box(x, y, z, w, d, up, [top, left, right]) {
  const X = x + w, Y = y + d, Z = z + up;
  return s('g', { stroke: EDGE, 'stroke-width': 1, 'stroke-linejoin': 'round' }, poly(left, [x, Y, Z], [X, Y, Z], [X, Y, z], [x, Y, z]), poly(right, [X, y, Z], [X, Y, Z], [X, Y, z], [X, y, z]), poly(top, [x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z]));
}
const rect = (x, y, w, h2, fill, more) => s('rect', { x, y, width: w, height: h2, fill, ...more });
const deskAt = (i) => [40 + (i % 4) * 154, 46 + Math.floor(i / 4) * 172];

// What is behind the glass, from the top down, in bands: a gradient element is not on the list of elements the page may use.
const HAZE = [[17, 34, 36], [23, 56, 52], [44, 88, 68], [104, 122, 72], [196, 150, 80], [240, 178, 98]]
  .flatMap((c, i, all) => (all[i + 1] ? [0, 0.25, 0.5, 0.75].map((k) => `rgb(${c.map((v, j) => Math.round(v + (all[i + 1][j] - v) * k))})`) : [`rgb(${c})`]));
const dice = (seed) => { let r = seed * 7919; return (m) => { r = (r * 16807) % 2147483647; return r % m; }; };
const spot = (turn, len) => [Math.sin(turn) * len, -Math.cos(turn) * len];

/** One broad leaf from (x, y), leaning `turn` degrees from straight up. */
function blade(x, y, len, wide, turn, fill, rib) {
  return s('g', { transform: `translate(${x} ${y}) rotate(${turn})` }, s('path', { d: `M0 0C${-wide} ${-len * 0.25} ${-wide * 0.8} ${-len * 0.75} 0 ${-len}C${wide * 0.8} ${-len * 0.75} ${wide} ${-len * 0.25} 0 0z`, fill }), rib ? s('path', { d: `M0 -2V${-len * 0.9}`, stroke: rib, 'stroke-width': 1.2 }) : null);
}
/** A fern or palm leaf: a bent stem with small leaves on both sides, as one path. */
function frond(x, y, len, turn, bend, fill) {
  let d = '';
  const n = Math.round(len / 5);
  for (let i = 1; i <= n; i++) {
    const k = i / n;
    const [px0, py0] = spot((turn + bend * k * 0.5) * Math.PI / 180, len * k);
    const lean = (turn + bend * k) * Math.PI / 180;
    const size = len * 0.3 * Math.sin(Math.PI * Math.min(1, k * 0.86 + 0.14)) + 2;
    for (const side of [-1, 1]) {
      const [ex, ey] = spot(lean + side * 1.05, size), [mx, my] = spot(lean + side * 0.5, size * 0.55);
      d += `M${(x + px0).toFixed(1)} ${(y + py0).toFixed(1)}q${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}q${(-mx * 1.1).toFixed(1)} ${(2.6 - my * 0.4).toFixed(1)} ${(-ex).toFixed(1)} ${(-ey).toFixed(1)}z`;
    }
  }
  const [ex, ey] = spot((turn + bend * 0.5) * Math.PI / 180, len), [mx, my] = spot(turn * Math.PI / 180, len * 0.5);
  return s('g', null, s('path', { d, fill }), s('path', { d: `M${x} ${y}Q${(x + mx).toFixed(1)} ${(y + my).toFixed(1)} ${(x + ex).toFixed(1)} ${(y + ey).toFixed(1)}`, fill: 'none', stroke: fill, 'stroke-width': 1.6 }));
}
/** The jungle behind one glass wall. It is drawn flat and then leaned onto the wall; the inner svg cuts it off at the frame. */
function jungle(len, seed, matrix) {
  const rnd = dice(seed);
  const row = (step, draw) => Array.from({ length: Math.ceil(len / step) + 1 }, (_, i) => draw(i * step + rnd(step), i));
  const lean = (m) => rnd(m * 2) - m;
  return s('g', { transform: matrix }, s('svg', { x: 0, y: -WALL, width: len, height: WALL },
    HAZE.map((c, i) => rect(0, WALL * i / HAZE.length, len, WALL / HAZE.length + 0.6, c)),
    seed === 2 ? [[34, '#ffdf9a33'], [24, '#ffdf9a55'], [16, '#ffe9b8']].map(([r, fill]) => s('circle', { cx: len * 0.54, cy: 78, r, fill })) : null,
    row(46, (x) => frond(x, WALL + 4, 86 + rnd(40), lean(26), lean(46), '#5f8a5a')),
    row(38, (x, i) => (i % 3 ? frond(x, WALL + 6, 62 + rnd(34), lean(34), lean(60), '#2f6a50') : blade(x, WALL + 4, 74 + rnd(26), 15, lean(24), '#38775a', '#5a9a72'))),
    row(30, (x, i) => (i % 2 ? blade(x, WALL + 5, 34 + rnd(20), 11, lean(38), '#1f4a3c', '#3a7259') : frond(x, WALL + 6, 40 + rnd(20), lean(40), lean(60), '#1b4236'))),
    // vines from the lid
    row(74, (x) => { const long = 26 + rnd(48); return s('g', null, s('path', { d: `M${x} 0q6 ${long / 2} 0 ${long}`, fill: 'none', stroke: '#1a3f34', 'stroke-width': 2 }), Array.from({ length: Math.floor(long / 9) }, (_, k) => blade(x + 2, 8 + k * 9, 12, 4.5, k % 2 ? 118 : 242, k % 3 ? '#4f8f62' : '#74b07a'))); }),
    // light that falls in, and drops on the glass
    row(120, (x) => s('path', { d: `M${x} 0h26l-60 ${WALL}h-26z`, fill: '#fff4d611' })),
    row(17, (x) => s('ellipse', { cx: x, cy: 12 + rnd(WALL - 50), rx: 1.1, ry: 1.7, fill: '#e9fff077' }))));
}
/** Leaves that grow out of the ground. */
function plant(x, y, z, k, kind) {
  const [px0, py0] = P(x, y, z);
  const [dark, mid, light] = [['#2b6b4d', '#3f8c5f', '#6db77c'], ['#46682f', '#6a8f3c', '#a3bd57'], ['#7a3550', '#b04d64', '#e58a7d']][kind || 0];
  return s('g', { transform: `translate(${px0} ${py0}) scale(${k})` }, s('ellipse', { cx: 0, cy: 0, rx: 20, ry: 8, fill: '#16120d55' }),
    kind === 1 ? [frond(0, 0, 40, -66, -46, dark), frond(0, 0, 40, 66, 46, dark), frond(0, 0, 50, -36, -44, mid), frond(0, 0, 50, 36, 44, mid), frond(0, 0, 56, -6, 30, light)]
      : [blade(0, 0, 38, 9, -58, dark), blade(0, 0, 38, 9, 58, dark), blade(0, 0, 50, 10, -30, mid, dark), blade(0, 0, 50, 10, 30, mid, dark), blade(0, 0, 58, 9, 2, light, mid)]);
}
/** A flat patch on the ground with an uneven edge. */
function patch(x, y, rx, ry, seed, fill) {
  const rnd = dice(seed);
  const p = Array.from({ length: 11 }, (_, i) => { const a = i / 11 * Math.PI * 2, r = 0.82 + rnd(36) / 100; return P(x + Math.cos(a) * rx * r, y + Math.sin(a) * ry * r); });
  const mid = p.map((q, i) => { const n = p[(i + 1) % p.length]; return [(q[0] + n[0]) / 2, (q[1] + n[1]) / 2]; });
  const f = (q) => q.map((v) => v.toFixed(1)).join(' ');
  return s('path', { d: `M${f(mid[10])}` + p.map((q, i) => `Q${f(q)} ${f(mid[i])}`).join('') + 'z', fill });
}
function stone(x, y, r, fill) {
  const [cx, cy] = P(x, y);
  return s('g', { transform: `translate(${cx} ${cy})` }, s('ellipse', { cx: 1, cy: 1, rx: r * 1.15, ry: r * 0.5, fill: '#16120d55' }), s('path', { d: `M${-r} 0q${r * 0.1} ${-r * 0.95} ${r * 0.9} ${-r}q${r * 0.9} ${r * 0.1} ${r * 1.1} ${r}q${-r} ${r * 0.5} ${-2 * r} 0z`, fill }), s('path', { d: `M${-r * 0.55} ${-r * 0.5}q${r * 0.3} ${-r * 0.4} ${r * 0.8} ${-r * 0.36}`, fill: 'none', stroke: '#ffffff30', 'stroke-width': 2, 'stroke-linecap': 'round' }));
}
/** The snake goes round the front row for ever. It is one line, and its colours are dashes that move along it. */
function snake() {
  const round = [[14, 384], [661, 384], [661, 199], [14, 199]];
  const p = [];
  round.forEach(([x, y], i) => {
    const [X, Y] = round[(i + 1) % 4], len = Math.hypot(X - x, Y - y), n = Math.round(len / 60);
    for (let k = 0; k < n * 10; k++) { const f = k / (n * 10), sway = Math.sin(f * n * Math.PI * 2) * (i === 1 ? 5 : 9); p.push(P(x + (X - x) * f + (Y - y) / len * sway, y + (Y - y) * f + (X - x) / len * sway, 3)); }
  });
  const d = 'M' + p.map((q) => q.map((v) => v.toFixed(1)).join(' ')).join('L') + 'z';
  const line = (width, stroke, dash) => s('path', { d, pathLength: 1000, fill: 'none', stroke, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-dasharray': dash });
  const bands = Array.from({ length: 11 }, (_, i) => (i < 10 ? '3 5' : '3')).join(' '); // 83 long
  return s('g', { class: 'snake' },
    s('g', { transform: 'translate(2 4)', opacity: 0.35 }, line(9, '#120d09', '0 6 94 900')),
    line(4, '#c9702f', '96 904'), line(7.5, '#c9702f', '0 8 88 904'), line(10, '#e08a3c', '0 20 74 906'),
    s('g', { class: 'snake__bands' }, line(4.5, '#7a3320', `0 14 ${bands} 903`)),
    line(12.5, '#e08a3c', '0 93 3 904'), line(1.4, '#ff6b6b', '0 99 6 895'), line(3.6, '#1a1210', '0 96.4 0.01 903.59'));
}
function room() {
  const time = new Date(now());
  const hand = (turnBy, len, wide) => s('line', { x1: 0, y1: 0, x2: 0, y2: -len, stroke: '#2c2119', 'stroke-width': wide, 'stroke-linecap': 'round', transform: `rotate(${turnBy})` });
  const rnd = dice(5);
  const metal = ['#4a4038', '#2b2420', '#1f1a17'];
  const grit = (n, make) => Array.from({ length: n }, () => make());
  // the ground as seen through the glass: moss, earth, clay balls
  const layer = (z, up, left, right) => [poly(left, [0, D, z], [W, D, z], [W, D, z - up], [0, D, z - up]), poly(right, [W, 0, z], [W, D, z], [W, D, z - up], [W, 0, z - up])];
  const ball = (x, y, z) => { const [cx, cy] = P(x, y, z); return s('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: 3 + rnd(3), fill: ['#b0683f', '#8f5335', '#c98a5a'][rnd(3)] }); };
  const tuft = () => { const [x, y] = P(8 + rnd(W - 16), 8 + rnd(D - 16)); return s('path', { d: `M${x} ${y}l-3 -7l4 5l1 -8l2 8l4 -5l-3 7z`, fill: ['#7d9a55', '#5d7d48', '#92ab5f'][rnd(3)] }); };
  return s('g', { transform: `translate(${OX} ${OY})` },
    poly('#0000004d', [-14, D + 40, -SOIL], [W + 40, D + 40, -SOIL], [W + 40, -14, -SOIL], [-14, -14, -SOIL]),
    box(-8, -8, -SOIL - 8, W + 16, D + 16, 8, metal),
    layer(0, 7, '#5f7a45', '#4c6439'), layer(-7, 15, '#4b3427', '#3b281e'), layer(-22, SOIL - 22, '#6e4530', '#563524'),
    grit(70, () => ball(rnd(W), D, -26 - rnd(5))), grit(46, () => ball(W, rnd(D), -26 - rnd(5))),
    poly('#51663f', [0, 0], [W, 0], [W, D], [0, D]),
    [[90, 60, 120, 60], [330, 120, 160, 70], [580, 90, 80, 70], [120, 250, 90, 90], [420, 300, 170, 60], [600, 280, 60, 90]].map(([x, y, rx, ry], i) => patch(x, y, rx, ry, i + 3, i % 2 ? '#5d7547' : '#475a38')),
    patch(330, 386, 300, 22, 21, '#8f7650'), patch(330, 386, 270, 13, 22, '#a3885e'), patch(655, 300, 12, 90, 23, '#8f7650'),
    grit(90, tuft),
    jungle(W, 2, 'matrix(1 .5 0 1 0 0)'), jungle(D, 3, 'matrix(-1 .5 0 1 0 0)'),
    // the light of the evening on the ground
    s('g', { fill: '#ffcf7a', opacity: 0.12 }, [70, 260, 450].map((x) => s('polygon', { points: at([[x, 0], [x + 130, 0], [x + 190, 150], [x + 60, 150]]) }))),
    // the frame: a rail at the bottom, a post in the corner, a lid of metal at the top
    poly('#3a312a', [0, 0, 7], [W, 0, 7], [W, 0, 0], [0, 0, 0]), poly('#2f2822', [0, 0, 7], [0, D, 7], [0, D, 0], [0, 0, 0]),
    poly('#3a312a', [0, 0, WALL], [5, 0, WALL], [5, 0, 0], [0, 0, 0]), poly('#2f2822', [0, 0, WALL], [0, 5, WALL], [0, 5, 0], [0, 0, 0]),
    [W / 2].map((x) => poly('#3a312a', [x - 3, 0, WALL], [x + 3, 0, WALL], [x + 3, 0, 0], [x - 3, 0, 0])),
    box(-8, -8, WALL - 4, W + 8, 8, 10, metal), box(-8, 0, WALL - 4, 8, D, 10, metal), box(W - 5, -5, -2, 5, 5, WALL, metal), box(-5, D - 5, -2, 5, 5, WALL, metal),
    s('g', { transform: `matrix(-1 .5 0 1 0 0) translate(${D - 40} -104) scale(-1 1)` }, s('circle', { r: 17, fill: '#f3e3c4', stroke: '#2c2119', 'stroke-width': 3.5 }), hand(time.getHours() * 30 + time.getMinutes() / 2, 8, 2.6), hand(time.getMinutes() * 6, 12, 1.8)),
    // a gecko on the glass
    s('g', { transform: `matrix(1 .5 0 1 0 0) translate(${W - 76} -96) rotate(-32)` }, s('path', { d: 'M-22 3q-14 2 -20 -8M-8 -4l-7 -10M-8 4l-7 9M10 -4l5 -10M10 4l5 9', fill: 'none', stroke: '#8fd07a', 'stroke-width': 4, 'stroke-linecap': 'round' }), s('ellipse', { cx: 0, cy: 0, rx: 22, ry: 6.5, fill: '#8fd07a' }), s('ellipse', { cx: 25, cy: 0, rx: 9, ry: 7, fill: '#a6e08d' }), [[-12, -1], [-2, 2], [8, -2]].map(([cx, cy]) => s('circle', { cx, cy, r: 2.2, fill: '#e08a3c' })), [-4.5, 4.5].map((cy) => s('circle', { cx: 28, cy, r: 1.8, fill: '#16120d' }))),
    // the pond
    patch(588, 422, 42, 27, 34, '#3b2c20'), patch(588, 422, 36, 22, 34, '#2f7d86'), patch(582, 418, 20, 11, 33, '#58a9a6'),
    plant(20, D - 60, 0, 1.25, 1), plant(W - 22, 24, 0, 1.2), plant(22, 26, 0, 1.1, 2),
    snake(),
    stone(642, 440, 13, '#7b7166'), stone(528, 432, 9, '#8d8375'), stone(300, 436, 15, '#6f665c'), stone(328, 442, 8, '#8d8375'), stone(64, 434, 11, '#7b7166'),
    plant(500, D - 14, 0, 0.62, 1), plant(270, D - 16, 0, 0.7, 2), plant(110, D - 16, 0, 0.8), plant(408, D - 12, 0, 0.55, 1), plant(W - 10, 372, 0, 0.6));
}
/** The two glass sides nearest to you: only edges and reflections, over everything else. */
function glass() {
  const edge = (opacity, ...list) => s('polyline', { points: at(list), fill: 'none', stroke: '#e4f5e8', 'stroke-width': 1.5, opacity });
  return s('g', { class: 'glass', transform: `translate(${OX} ${OY})` },
    [[90, 34], [140, 12], [470, 46]].map(([x, w]) => poly('#eafff00d', [x, D, WALL], [x + w, D, WALL], [x + w - 70, D, 0], [x - 70, D, 0])), poly('#eafff00d', [W, 250, WALL], [W, 210, WALL], [W, 270, 0], [W, 310, 0]),
    edge(0.13, [0, D, WALL], [W, D, WALL], [W, 0, WALL]), edge(0.13, [W, D, WALL], [W, D, 0]), edge(0.45, [W, D, 0], [W, D, -SOIL]), edge(0.45, [0, D, 0], [W, D, 0], [W, 0, 0]));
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
  if (mark === 'quiet' || mark === 'waiting' || mark === 'idle') return on([14, 24, 34].map((x) => rect(x, 17, 4.5, 4.5, '#8f927c')));
  return on([]);
}
function deskArt(p, i) {
  const mark = p ? markOf(p.a) : 'empty';
  const sel = p && p.a.id === S.agentId;
  const here = p && !AWAY.test(mark);
  const works = AT_IT.test(mark);
  const wall = [sel ? '#ffe0ae' : '#7f9a52', '#8a6345', '#6d4c36']; // bark with moss on top
  const [x, y] = deskAt(i);
  const [gx, gy] = P(x, y);
  const lit = here && mark !== 'idle';
  const mug = p ? p.look.shirt[0] : '#b9a78c';
  const hx = -44, hy = -30, z = 3.2; // the top left corner of the person
  return s('g', { class: `desk is-${mark}${sel ? ' is-selected' : ''}`, transform: `translate(${(OX + gx).toFixed(1)} ${(OY + gy).toFixed(1)})` },
    poly(works ? '#ffb86866' : '#2a2c1c66', [4, 4], [146, 4], [146, 134], [4, 134]),
    sel ? s('polyline', { points: at([[0, 138], [150, 138], [150, 60]]), fill: 'none', stroke: '#ffe0ae', 'stroke-width': 3, 'stroke-linejoin': 'round' }) : null,
    box(0, 0, 0, 150, 5, 52, wall), box(0, 5, 0, 5, 122, 52, wall),
    // on the walls of the booth: the grain of the bark, notes and a flower
    s('g', { transform: 'matrix(1 .5 0 1 0 0)', fill: 'none', stroke: '#5b3f2d', 'stroke-width': 1.4 }, s('path', { d: 'M8 -34q20 5 40 0M20 -20q30 -5 56 1M60 -43q18 4 36 0' })),
    s('g', { transform: 'matrix(1 .5 0 1 0 0)' }, rect(108, -42, 11, 11, '#ffd877'), rect(123, -39, 11, 11, i % 2 ? '#f29a9a' : '#8fdcc4')),
    s('g', { transform: 'matrix(-1 .5 0 1 5 2.5)' }, s('path', { d: 'M70 -36q18 5 40 0M66 -14q20 -5 44 1', fill: 'none', stroke: '#4e3626', 'stroke-width': 1.4 }), [-70, -25, 25, 70].map((turn) => blade(92, -20, 19, 5, turn, '#5f9a5c')), s('circle', { cx: 92, cy: -21, r: 6, fill: ['#f4c95d', '#e8796f', '#c9a4e6'][i % 3] }), s('circle', { cx: 92, cy: -21, r: 2.4, fill: '#fff3d6' })),
    p && i % 3 !== 1 ? plant(20, 110, 0, 0.6, i % 2) : null,
    // the desk
    box(100, 10, 0, 38, 44, 27, ['#a8744a', '#7c5436', '#61412b']), poly('#1d150e66', [30, 60], [140, 60], [140, 18], [30, 18]),
    box(24, 7, 27, 120, 50, 5, ['#dcae79', '#a87749', '#8a5f3b']),
    works ? s('polygon', { points: at([[48, 24, 32], [104, 24, 32], [116, 56, 32], [40, 56, 32]]), fill: '#ffb86850' }) : null,
    box(66, 14, 32, 18, 8, 6, ['#463c34', '#2c2520', '#221d19']),
    box(46, 14, 38, 60, 5, 42, ['#51463d', '#27211d', '#1f1a17']),
    s('g', { transform: `translate(${P(49.5, 19, 76).join(' ')})` }, s('polygon', { points: '0,0 53,26.5 53,63 0,36.5', fill: lit ? '#14211f' : '#12110f' }), p ? screen(mark, p.desk) : null),
    box(56, 40, 32, 36, 11, 2, ['#51463d', '#332b25', '#27211d']),
    s('g', { transform: `translate(${P(122, 32, 32).join(' ')})` }, s('path', { d: 'M5 -9q8 0 6 5t-7 3', fill: 'none', stroke: mug, 'stroke-width': 2.4 }), rect(-6, -13, 12, 13, mug, { rx: 2 }), s('ellipse', { cx: 0, cy: -13, rx: 6, ry: 2.6, fill: '#5b3a34' }), works ? s('path', { class: 'desk__steam', d: 'M-2 -18q-3 -4 0 -7t0 -7M3 -19q-3 -3 0 -6', fill: 'none', stroke: '#ffffff70', 'stroke-width': 1.5, 'stroke-linecap': 'round' }) : null),
    // the heat lamp over the desk is on for as long as somebody works there
    works ? s('polygon', { class: 'desk__heat', points: '-52,-44 -30,-50 74,30 58,62 -46,72', fill: '#ffcf7a4d' }) : null,
    // the chair and whoever sits on it
    s('g', { transform: here ? null : 'translate(-14 10)' },
      s('ellipse', { cx: -22, cy: 66, rx: 32, ry: 13, fill: '#16120d55' }),
      s('path', { d: 'M-24 44v16M-24 58l-16 7M-24 58l15 7M-24 58l-3 13M-24 58l17 -2M-24 58l-18 -1', fill: 'none', stroke: '#221b16', 'stroke-width': 4, 'stroke-linecap': 'round' }),
      s('path', { d: 'M-40 38l20 -6 18 8 -20 8z', fill: '#4f5a42', stroke: '#221b16' }),
      here ? person(p, mark, hx, hy, z) : null,
      s('path', { d: 'M-50 14q0 -5 5 -4l8 3q4 1 4 5v18q0 5 -5 4l-8 -4q-4 -2 -4 -6z', fill: '#465039', stroke: '#221b16' }), s('path', { d: 'M-45 18l7 3M-45 23l7 3', stroke: '#6f7c5b', 'stroke-width': 1.6 })),
    // the lamp itself
    s('path', { d: 'M-66 -12V-44q0 -17 17 -17', fill: 'none', stroke: '#221b16', 'stroke-width': 3.4, 'stroke-linecap': 'round' }),
    s('g', { transform: 'translate(-46 -61) rotate(-24)' },
      works ? s('ellipse', { cx: 0, cy: 18, rx: 11, ry: 6, fill: '#fff0c2' }) : null,
      s('path', { d: 'M-5 0h10l10 17q-15 6 -30 0z', fill: works ? '#d9673c' : '#5b4a3e', stroke: '#221b16', 'stroke-width': 1.4, 'stroke-linejoin': 'round' }), rect(-4, -5, 8, 6, '#221b16')));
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
    const [px1, py1] = P(x + 107, y + 101);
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
