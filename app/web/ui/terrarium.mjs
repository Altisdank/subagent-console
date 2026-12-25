// The terrarium: the same subagents as in the list, as small animals at work in a glass tank. Who somebody is (name, job, looks)
// is made up here from the order they started in and the task they got; what they do is from the logs.
import { h, s, icon, st, reconcile } from './dom.mjs';
import { t, tn, num } from './i18n.mjs';
import { clean, compact, dur, firstSentence, hms, when } from './format.mjs';
import { S, agentById, cwd, dirty, now, session } from './store.mjs';
import { elapsedMs, groupOf, isActive, markOf, nowLine, wordOf } from './status.mjs';
import { learnOutcomes, realAgents } from './data.mjs';
import { sentence } from './steps.mjs';
import { compose } from './timeline.mjs';
import { critter, face, lookOf } from './critters.mjs';

const LOG_SHOWN = 12;
const STAFF_MAX = 400;
const VW = 1400, VH = 600; // the picture of the tank
// Where one can sit, in the order the places are taken: the middle first, and from there up, down and out.
const SEATS = [[550, 312], [410, 152], [835, 312], [690, 472], [270, 312], [690, 152], [975, 152], [410, 472], [1115, 312], [130, 152], [970, 472], [1265, 152], [130, 472], [1265, 472]];

const R = {};
let act = null;
let tank = 0;
let tankFor; // the agent and the place the tank was last chosen for

export function mountTerrarium(root, actions) {
  act = actions;
  R.root = root;
  R.title = h('h1');
  R.sum = h('p', { class: 'terra__dim', 'aria-live': 'polite' });
  R.prev = h('button', { class: 'btn btn--quiet btn--icon', type: 'button', on: { click: () => turn(-1) } }, icon('back'));
  R.next = h('button', { class: 'btn btn--quiet btn--icon', type: 'button', on: { click: () => turn(1) } }, icon('chevron'));
  R.tank = h('span', { class: 'num', role: 'status' });
  R.tanks = h('div', { class: 'terra__tanks' }, R.prev, R.tank, R.next);
  R.seats = s('g');
  R.scene = s('svg', { class: 'tank__scene', viewBox: `0 0 ${VW} ${VH}`, 'aria-hidden': 'true' }, scenery(), R.seats, glass());
  R.signs = h('div', { class: 'tank__signs' });
  R.stage = h('div', { class: 'tank' }, h('div', { class: 'tank__inner' }, R.scene, R.signs));
  R.who = h('div', { class: 'who' });
  R.log = h('ol', { class: 'log' });
  R.logTitle = h('h3');
  R.logNone = h('p', { class: 'terra__dim' });
  R.steps = h('button', { class: 'btn', type: 'button', on: { click: () => act.steps() } });
  R.logBox = h('section', { class: 'notes__log' }, h('div', { class: 'terra__head' }, R.logTitle, R.steps), R.logNone, R.log);
  R.staffTitle = h('h2');
  R.staff = h('ol', { class: 'staff' });
  root.append(h('main', { class: 'terra__main' }, h('header', { class: 'terra__head' }, h('div', { class: 'terra__name' }, R.title, R.sum), R.tanks), R.stage, h('aside', { class: 'notes' }, R.who, R.logBox), h('section', { class: 'terra__staff' }, R.staffTitle, R.staff)));
}
function turn(by) { tank += by; dirty('terrarium'); }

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
/** Everyone in the terrarium, the lead first and then in the order they started, so that nobody moves. */
export function staffOf(sess) {
  const agents = [...realAgents(sess)].sort((a, b) => (a.startedAt || Infinity) - (b.startedAt || Infinity) || (a.id < b.id ? -1 : 1));
  return [...(sess.main ? [{ a: sess.main, name: 'Claude' }] : []), ...agents.map((a, i) => ({ a, name: NAMES[i % NAMES.length] + (i >= NAMES.length ? ' ' + (Math.floor(i / NAMES.length) + 1) : '') }))]
    .map((p) => ({ ...p, job: jobOf(p.a) })).map((p, i) => ({ ...p, look: lookOf(p.job, i) }));
}

/* ------------------------------------------------------- what grows in it */

const rect = (x, y, w, h2, fill, more) => s('rect', { x, y, width: w, height: h2, fill, ...more });
const shape = (d, fill, more) => s('path', { d, fill, ...more });
const line = (d, stroke, width, more) => s('path', { d, fill: 'none', stroke, 'stroke-width': width, 'stroke-linecap': 'round', ...more });
const oval = (cx, cy, rx, ry, fill, more) => s('ellipse', { cx, cy, rx, ry, fill, ...more });

// What is behind the glass, from the top down, in bands: a gradient element is not on the list of elements the page may use.
const HAZE = [[17, 34, 36], [23, 56, 52], [44, 88, 68], [104, 122, 72], [196, 150, 80], [240, 178, 98]]
  .flatMap((c, i, all) => (all[i + 1] ? Array.from({ length: 10 }, (_, k) => k / 10).map((k) => `rgb(${c.map((v, j) => Math.round(v + (all[i + 1][j] - v) * k))})`) : [`rgb(${c})`]));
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

/** Leaves that grow out of the ground, or out of a crack in the bark. */
function plant(x, y, k, kind) {
  const [dark, mid, light] = [['#2b6b4d', '#3f8c5f', '#6db77c'], ['#46682f', '#6a8f3c', '#a3bd57'], ['#7a3550', '#b04d64', '#e58a7d']][kind || 0];
  return s('g', { transform: `translate(${x} ${y}) scale(${k})` },
    kind === 1 ? [frond(0, 0, 40, -66, -46, dark), frond(0, 0, 40, 66, 46, dark), frond(0, 0, 50, -36, -44, mid), frond(0, 0, 50, 36, 44, mid), frond(0, 0, 56, -6, 30, light)]
      : [blade(0, 0, 38, 9, -58, dark), blade(0, 0, 38, 9, 58, dark), blade(0, 0, 50, 10, -30, mid, dark), blade(0, 0, 50, 10, 30, mid, dark), blade(0, 0, 58, 9, 2, light, mid)]);
}
const BARK = ['#7a5538', '#5b3d29', '#9a7048'];
const MOSS = '#7f9a4c';
/** A branch from (x, y) by way of (cx, cy) to (ex, ey), thick at the trunk and thin at the end, with moss on top. */
function branch(x, y, cx, cy, ex, ey, wide, thin) {
  return s('g', null, shape(`M${x} ${y - wide / 2}Q${cx} ${cy - wide * 0.4} ${ex} ${ey - thin / 2}q${thin * 0.6 * Math.sign(ex - x)} ${thin / 2} 0 ${thin}Q${cx} ${cy + wide * 0.5} ${x} ${y + wide * 0.8}z`, BARK[0]),
    line(`M${x} ${y + wide * 0.45}Q${cx} ${cy + wide * 0.28} ${ex} ${ey + thin * 0.2}`, BARK[1], 5), line(`M${x} ${y - wide / 2}Q${cx} ${cy - wide * 0.4} ${ex} ${ey - thin / 2}`, MOSS, 5));
}
/** A tree from the ground to the lid. `lean` moves the top sideways. */
function tree(x, lean) {
  const at = (k, side) => x + lean * k * k + side * (46 - 16 * k);
  return s('g', null, shape(`M${x - 104} 528Q${x - 50} 500 ${at(0, -1)} 420Q${at(0.5, -1)} 260 ${at(1, -1)} 0H${at(1, 1)}Q${at(0.5, 1)} 260 ${at(0, 1)} 420Q${x + 56} 500 ${x + 112} 530Q${x + 40} 512 ${x + 6} 536Q${x - 40} 512 ${x - 104} 528z`, BARK[0]),
    shape(`M${at(0, 0.35)} 510Q${at(0.5, 0.5)} 260 ${at(1, 0.4)} 0H${at(1, 1)}Q${at(0.5, 1)} 260 ${at(0, 1)} 420Q${x + 56} 500 ${x + 112} 530Q${x + 50} 508 ${at(0, 0.35)} 510z`, BARK[1]),
    [-0.62, -0.25, 0.12].map((k, i) => line(`M${at(0, k)} ${470 - i * 18}Q${at(0.4, k - 0.1)} 330 ${at(0.62, k)} ${200 + i * 22}M${at(0.75, k)} ${130 + i * 12}L${at(0.95, k)} 26`, i === 0 ? BARK[2] : BARK[1], 3)),
    oval(at(0.45, -0.5), 236, 11, 16, BARK[1]), oval(at(0.45, -0.5) + 1, 238, 6, 10, '#2a1b13'));
}
/** A shelf fungus on a trunk: a seat with a rim. */
const shelf = (x, y) => s('g', null, shape(`M${x - 84} ${y}Q${x - 60} ${y + 34} ${x} ${y + 34}T${x + 84} ${y}z`, '#a35a35'), line(`M${x - 66} ${y + 13}Q${x} ${y + 40} ${x + 66} ${y + 13}`, '#d98d52', 4), oval(x, y, 85, 11, '#e9b27a'), oval(x, y - 1, 66, 7, '#d3945b'));
const stump = (x, y) => s('g', null, oval(x, y + 52, 96, 13, '#0f150d66'), shape(`M${x - 66} ${y}q2 34 -26 54q24 -6 38 -2q24 10 48 1q30 9 50 0q18 -4 40 2q-24 -20 -18 -55z`, BARK[0]), shape(`M${x + 22} ${y}q2 40 14 54q14 0 48 1q-24 -20 -18 -55z`, BARK[1]), line(`M${x - 44} ${y + 14}q2 20 -6 32M${x - 14} ${y + 16}v26M${x + 38} ${y + 14}q0 18 8 30`, BARK[1], 3),
  oval(x, y, 67, 12, '#dcae79'), oval(x, y, 47, 8, 'none', { stroke: '#b98452', 'stroke-width': 2 }), oval(x + 2, y, 25, 4, 'none', { stroke: '#b98452', 'stroke-width': 2 }), line(`M${x - 66} ${y + 5}q30 14 62 10`, MOSS, 6));
const rock = (x, y) => s('g', null, oval(x, y + 50, 104, 13, '#0f150d66'), shape(`M${x - 74} ${y - 2}q30 -10 78 -8q56 0 70 12q20 18 24 48q-90 14 -194 2q-6 -34 22 -54z`, '#777064'), shape(`M${x + 30} ${y + 2}q30 -8 44 0q20 18 24 48q-40 8 -84 6q24 -26 16 -54z`, '#5e584e'), shape(`M${x - 74} ${y - 2}q30 -10 78 -8q56 0 70 12q-70 10 -148 -4z`, '#989082'), line(`M${x - 70} ${y + 22}q20 8 44 2M${x - 40} ${y + 36}q24 6 40 -2`, '#5e584e', 3), shape(`M${x - 92} ${y + 28}q26 -4 34 10q14 6 6 16q-30 2 -44 -2z`, MOSS));
const log = (x, y) => s('g', null, oval(x, y + 48, 108, 12, '#0f150d66'), shape(`M${x - 84} ${y - 3}h160q18 6 18 25t-18 25h-160z`, BARK[0]), shape(`M${x - 84} ${y + 26}h178q-2 18 -18 21h-160z`, BARK[1]), line(`M${x - 40} ${y + 12}h70M${x - 10} ${y + 24}h84M${x + 40} ${y + 8}h36`, BARK[1], 3), line(`M${x - 70} ${y - 2}h136`, MOSS, 7), oval(x - 84, y + 22, 17, 25, '#dcae79'), oval(x - 84, y + 22, 10, 16, 'none', { stroke: '#b98452', 'stroke-width': 2 }), oval(x - 84, y + 22, 4, 7, '#b98452'));
const swing = (x, y) => s('g', null, [-58, 58].map((k) => [line(`M${x + k} ${y + 4}Q${x + k * 0.86} 170 ${x + k * 1.05} 14`, '#4f7a3f', 5), [70, 120, 176, 236].map((v, i) => blade(x + k * 0.97, v, 16, 6, (i % 2 ? 1 : -1) * 70, i % 2 ? '#6fa85a' : '#558f4b'))]),
  rect(x - 82, y - 4, 164, 15, BARK[2], { rx: 6 }), rect(x - 82, y + 5, 164, 7, BARK[1], { rx: 3 }), line(`M${x - 40} ${y + 1}h50M${x + 24} ${y + 1}h34`, '#7a5538', 2));

/** The snake crosses the tank for ever. It is one line, and its colours are dashes that move along it. */
function snake() {
  const d = 'M' + Array.from({ length: 173 }, (_, i) => `${-160 + i * 10} ${(535 + Math.sin(i / 4.6) * 8).toFixed(1)}`).join('L');
  const part = (width, stroke, dash) => line(d, stroke, width, { pathLength: 1000, 'stroke-linejoin': 'round', 'stroke-dasharray': dash });
  const bands = Array.from({ length: 11 }, (_, i) => (i < 10 ? '3 5' : '3')).join(' '); // 83 long
  return s('g', { class: 'snake' }, s('g', { transform: 'translate(2 6)', opacity: 0.35 }, part(10, '#120d09', '0 6 94 900')),
    part(4, '#c9702f', '96 904'), part(8, '#c9702f', '0 8 88 904'), part(12, '#e08a3c', '0 20 74 906'), part(5, '#7a3320', `0 14 ${bands} 903`),
    part(15, '#e08a3c', '0 92 4 904'), part(1.8, '#ff6b6b', '0 100 6 894'), part(4, '#1a1210', '0 96 0.01 903.99'));
}
function scenery() {
  const rnd = dice(11);
  const lean = (m) => rnd(m * 2) - m;
  const row = (step, draw) => Array.from({ length: Math.ceil(VW / step) + 1 }, (_, i) => draw(i * step + rnd(step), i));
  return s('g', null,
    HAZE.map((c, i) => rect(0, 540 * i / HAZE.length, VW, 540 / HAZE.length + 1, c)),
    Array.from({ length: 14 }, (_, i) => s('circle', { cx: 1030, cy: 330, r: 250 - i * 17, fill: '#ffdf9a08' })),
    s('g', { opacity: 0.55 }, row(92, (x) => frond(x, 530, 230 + rnd(150), lean(22), lean(50), '#4b7d58')), row(76, (x) => blade(x, 530, 170 + rnd(120), 30, lean(26), '#33684f', '#46805f'))),
    row(64, (x, i) => (i % 2 ? frond(x, 534, 110 + rnd(80), lean(38), lean(60), '#235443') : blade(x, 534, 90 + rnd(70), 20, lean(40), '#1f4c3d', '#2f6450'))),
    // the cliff and its waterfall
    shape('M1400 40V540H1010Q1034 470 1032 330Q1036 312 1080 312H1184Q1176 230 1184 158Q1200 150 1230 152H1340Q1352 80 1400 40z', '#5a5449'), shape('M1400 40V540H1290Q1330 400 1318 160H1340Q1352 80 1400 40z', '#48433a'),
    shape('M1034 322Q1040 306 1084 308H1196V322Q1110 330 1034 322zM1184 164Q1190 148 1234 148H1344L1340 164Q1260 172 1184 164z', '#857d6e'), line('M1060 360q30 14 70 6M1050 420q40 16 90 2M1210 200q40 12 80 2M1206 260q30 16 60 6M1196 370q40 12 90 -2M1070 480q40 10 80 0', '#48433a', 4),
    line('M1040 312Q1050 306 1086 308H1178M1190 154Q1204 148 1236 149H1330', MOSS, 5),
    shape('M1348 92q26 -18 52 -22V520H1346Q1356 300 1348 92z', '#4c9aa0'), s('g', { class: 'fall' }, [1358, 1371, 1385].map((x, i) => line(`M${x} ${92 - i * 8}V516`, i % 2 ? '#d5f3ec' : '#8fd0cd', 4, { 'stroke-dasharray': '34 22' }))),
    // two trees with their branches
    branch(270, 176, 180, 150, 34, 158, 36, 16), branch(270, 190, 350, 158, 506, 160, 38, 14), tree(270, -26),
    branch(836, 178, 740, 150, 600, 160, 36, 14), branch(836, 192, 930, 156, 1070, 160, 38, 14), tree(836, 30),
    shelf(270, 312), shelf(835, 312), swing(550, 312),
    // leaves under the lid
    row(58, (x, i) => { const long = 24 + rnd(60); return i % 3 ? frond(x, 10, 54 + rnd(34), 180 + lean(40), lean(40), i % 2 ? '#2c6a4c' : '#3c7f56') : s('g', null, line(`M${x} 10q8 ${long / 2} 0 ${long}`, '#1a3f34', 3), Array.from({ length: Math.floor(long / 11) }, (_, k) => blade(x + 3, 20 + k * 11, 15, 6, k % 2 ? 118 : 242, k % 3 ? '#4f8f62' : '#74b07a'))); }),
    // the ground
    shape('M0 512Q160 496 330 508T700 504T1040 510T1400 502V560H0z', '#51703f'), shape('M0 536Q240 520 520 532T1000 530T1400 526V566H0z', '#5f7f47'),
    Array.from({ length: 60 }, () => { const x = 14 + rnd(VW - 28), y = 518 + rnd(38); return shape(`M${x} ${y}l-3 -8l4 5l1 -9l3 9l4 -5l-3 8z`, ['#86a65a', '#466337', '#9ab865'][rnd(3)]); }),
    oval(1352, 536, 74, 17, '#3b2c20'), oval(1354, 535, 66, 13, '#3a8a92'), oval(1360, 532, 34, 5, '#8fd0cd'),
    [[56, 516, 0.9, 1], [212, 520, 0.8, 0], [322, 520, 0.7, 2], [548, 524, 0.95, 1], [596, 520, 0.6, 0], [820, 526, 0.75, 2], [872, 520, 0.9, 1], [1106, 522, 0.95, 0], [1150, 524, 0.6, 2], [346, 176, 0.42, 1], [900, 176, 0.42, 1], [1196, 312, 0.55, 1], [1330, 150, 0.5, 0], [58, 158, 0.4, 2]].map((p) => plant(...p)),
    log(970, 472), stump(130, 472), rock(410, 472), stump(690, 472), rock(1265, 472),
    snake(),
    // earth and clay balls, seen through the glass
    rect(0, 560, VW, 40, '#4b3427'), rect(0, 556, VW, 7, '#6d8a4d'), rect(0, 576, VW, 24, '#5f3b29'),
    Array.from({ length: 150 }, (_, i) => s('circle', { cx: i * 9.4 + rnd(8), cy: 577 + rnd(9), r: 4 + rnd(4), fill: ['#b0683f', '#8f5335', '#c98a5a'][rnd(3)] })),
    s('g', { class: 'fireflies' }, [[90, 270], [480, 230], [640, 260], [735, 390], [930, 250], [1010, 420], [350, 400], [1180, 110]].map(([cx, cy]) => s('g', null, s('circle', { cx, cy, r: 8, fill: '#ffe08a2e' }), s('circle', { cx, cy, r: 2.6, fill: '#ffeeb0' })))));
}
/** The glass in front, the lid and the frame. */
function glass() {
  return s('g', { class: 'glass' }, [[180, 60], [262, 18], [940, 90], [1056, 22]].map(([x, w]) => shape(`M${x} 0h${w}l-190 600h${-w}z`, '#f2fff40b')),
    rect(0, 0, VW, 20, '#2b2420'), rect(0, 17, VW, 4, '#4a4038'), Array.from({ length: 34 }, (_, i) => rect(26 + i * 40, 6, 28, 4, '#15110f', { rx: 2 })),
    rect(0, 588, VW, 12, '#2b2420'), rect(0, 587, VW, 3, '#4a4038'), rect(0, 0, 10, VH, '#2b2420'), rect(VW - 10, 0, 14, VH, '#2b2420'), rect(10, 20, 2, 568, '#ffffff2e'), rect(VW - 12, 20, 2, 568, '#ffffff2e'));
}

/* ------------------------------------------------------------- the places */

const AWAY = /^(killed|noResult|pending)$/; // nobody is there
const AT_IT = /^(running|wasRunning)$/;
const MOOD = { completed: 'happy', failed: 'out', quiet: 'half', waiting: 'half', idle: 'half' };

/** What is on the screen says how it goes; only somebody who works has code on it. */
function laptop(mark, i) {
  if (AWAY.test(mark)) return s('g', null, shape('M18 -2h52l6 -6h-50z', '#3a3430'), shape('M18 -5h52l6 -6h-50z', '#564d46'));
  const code = [['#ffb868', 4, 11], ['#74d6b6', 7, 20], ['#f4e6d2', 7, 13], ['#ef7f93', 10, 15], ['#74d6b6', 7, 10]];
  const mid = (d, c) => line(d, c, 4.5, { 'stroke-linejoin': 'round' });
  return s('g', null, shape('M14 -1h44l12 -8h-42z', '#6b6159'), shape('M22 -3h30l5 -4h-28z', '#3a3430'), shape('M30 -8h44l8 -36q0 -3 -3 -3h-39q-3 0 -3 3z', '#564d46'),
    s('g', { transform: 'matrix(1 0 -.2 1 40.500 -44)' }, rect(0, 0, 38, 32, AT_IT.test(mark) ? '#14211f' : '#171a18', { rx: 1.5 }),
      AT_IT.test(mark) ? s('g', { class: 'code' }, code.map(([c, x, w], k) => rect(x, 5 + k * 5.2, w + ((i * 7 + k * 5) % 9), 2.6, c))) : mark === 'completed' ? mid('M11 17l6 6 11-13', '#63cfae') : mark === 'failed' ? mid('M12 9l14 14M26 9l-14 14', '#ff7a66') : [9, 17, 25].map((x) => rect(x, 14, 4.5, 4.5, '#8f927c'))));
}
/** The mushrooms beside somebody glow for as long as that one works. */
function lamp(on) {
  const one = (x, k) => s('g', { transform: `translate(${x} 0) scale(${k})` }, shape('M-4 1q2 -10 0 -20h9q-2 10 1 20z', on ? '#fff0cf' : '#8d7d6a'), shape('M-17 -17q1 -19 18 -19t18 19q-18 6 -36 0z', on ? '#ffad4a' : '#6e5443'), oval(-5, -26, 3.4, 2.6, on ? '#fff0cf' : '#8d7d6a'), oval(7, -24, 2.6, 2, on ? '#fff0cf' : '#8d7d6a'));
  return s('g', null, on ? s('g', { class: 'glow' }, Array.from({ length: 12 }, (_, k) => s('circle', { cx: -64, cy: -26, r: 104 - k * 8, fill: '#ffb75e', opacity: 0.042 }))) : null, one(-72, 1), one(-52, 0.6));
}
function seat(p, i) {
  const mark = markOf(p.a);
  const works = AT_IT.test(mark);
  const [x, y] = SEATS[i];
  return s('g', { class: `seat is-${mark}`, transform: `translate(${x} ${y})` },
    rect(-86, -94, 176, 100, 'transparent'), ring(p) ? [oval(0, 0, 92, 15, '#ffe6bf55'), oval(0, 0, 92, 15, 'none', { stroke: '#ffe6bf', 'stroke-width': 3 })] : null,
    lamp(works), s('g', { transform: 'translate(2 0)' }, laptop(mark, i), AWAY.test(mark) ? null : critter(p.look, MOOD[mark] || 'open', mark === 'running')),
    mark === 'quiet' ? s('g', null, oval(44, -76, 17, 11, '#f4e6d2'), shape('M34 -69l-6 9l14 -5z', '#f4e6d2'), [37, 44, 51].map((cx) => s('circle', { cx, cy: -76, r: 2.2, fill: '#5b4a3e' }))) : null);
}

/* ---------------------------------------------------------------- drawing */

const ring = (p) => p.a.id === S.agentId;
const jobWord = (p) => t('terrarium.job_' + p.job);
const task = (p) => (p.a.kind === 'main' ? clean(session().title || '') || t('conversation.main') : clean(p.a.description || p.a.type || ''));

export function drawTerrarium() {
  const sess = session();
  if (!sess) return;
  const staff = staffOf(sess);
  const chosen = staff.findIndex(ring);
  if (chosen >= 0) learnOutcomes([staff[chosen].a]);
  const moved = S.agentId + chosen !== tankFor;
  tankFor = S.agentId + chosen;
  if (moved && chosen >= 0) tank = Math.floor(chosen / SEATS.length);
  const tanks = Math.max(1, Math.ceil(staff.length / SEATS.length));
  tank = Math.max(0, Math.min(tanks - 1, tank));
  const crew = staff.filter((p) => p.a.kind !== 'main');
  const busy = crew.filter((p) => isActive(p.a) && markOf(p.a) === 'running').length;
  const quiet = crew.filter((p) => markOf(p.a) === 'quiet').length;
  const done = crew.filter((p) => groupOf(p.a) === 'done').length;

  R.root.setAttribute('aria-label', t('terrarium.title'));
  R.title.textContent = t('terrarium.title');
  R.sum.textContent = crew.length ? [busy ? tn('roster.summaryRunning', busy) : t('roster.summaryNoneRunning'), quiet ? tn('roster.summaryQuiet', quiet) : '', t('roster.summaryDone', { done: num(done), total: num(crew.length) })].filter(Boolean).join(' ') : t('empty.noSubagentsTitle') + '.';
  R.tanks.hidden = tanks < 2;
  R.tank.textContent = t('terrarium.tank', { n: num(tank + 1), total: num(tanks) });
  R.prev.disabled = tank === 0; R.next.disabled = tank === tanks - 1;
  for (const [b, k] of [[R.prev, 'tankBefore'], [R.next, 'tankNext']]) { b.title = t('terrarium.' + k); b.setAttribute('aria-label', b.title); }

  const here = staff.slice(tank * SEATS.length, (tank + 1) * SEATS.length).map((p, i) => ({ i, p }));
  reconcile(R.seats, here, { key: (d) => d.p.a.id, sig: ({ i, p }) => [i, p.job, markOf(p.a), ring(p)].join(), render: ({ i, p }) => {
    const g = seat(p, i);
    g.addEventListener('click', () => act.go(p.a.id)); // the sign is the button for keyboards
    return g;
  } });
  reconcile(R.signs, here, { key: (d) => d.p.a.id, sig: ({ i, p }) => [i, markOf(p.a), ring(p), p.name, p.job].join(), render: ({ i, p }) => {
    const [x, y] = SEATS[i];
    return h('button', { class: y > 400 ? 'sign sign--stake' : 'sign', type: 'button', title: task(p), 'aria-pressed': ring(p), data: { fk: 'sign', agent: p.a.id }, vars: { '--x': (x / VW * 100).toFixed(2) + '%', '--y': ((y + 18) / VH * 100).toFixed(2) + '%', '--tilt': [-1.6, 1.1, -0.6, 1.8, -1.2][i % 5] + 'deg' }, on: { click: () => act.go(p.a.id) } },
      h('span', { class: 'sign__st' }, st(markOf(p.a))), h('span', null, h('b', null, p.name), h('small', null, jobWord(p)), h('span', { class: 'sr' }, wordOf(p.a))));
  } });

  // on a phone the tank is wider than the screen: bring the chosen place, or the middle, into view
  if (moved) R.stage.scrollLeft = (chosen >= 0 ? SEATS[chosen % SEATS.length][0] / VW : 0.5) * R.stage.scrollWidth - R.stage.clientWidth / 2;

  R.staffTitle.textContent = t('terrarium.staff');
  reconcile(R.staff, staff.slice(0, STAFF_MAX), { key: (p) => p.a.id, sig: (p) => [p.name, p.job, task(p), markOf(p.a), wordOf(p.a), ring(p)].join(), render: (p) => h('li', null,
    h('button', { class: 'staff__btn', type: 'button', 'aria-current': ring(p) ? 'true' : null, data: { fk: 'staff' }, on: { click: () => act.go(p.a.id) } },
      face(p.look), h('span', { class: 'staff__who' }, h('b', null, p.name), ' ', h('span', null, jobWord(p))), h('span', { class: 'staff__task' }, task(p)), h('span', { class: 'staff__state' }, st(markOf(p.a)), wordOf(p.a)))) });
  drawSide(staff[chosen]);
}

let sideStamp = '';
function drawSide(p) {
  R.logBox.hidden = !p;
  if (!p) { sideStamp = ''; R.who.replaceChildren(h('p', { class: 'terra__dim' }, t('terrarium.pick'))); return; }
  const { a } = p;
  const line = groupOf(a) === 'done' ? '' : nowLine(a, cwd());
  const tokens = a.tokens && a.tokens.context;
  const stamp = [a.id, p.name, a.rev, wordOf(a), line, task(p)].join();
  if (stamp !== sideStamp) {
    sideStamp = stamp;
    const fact = (word, value, cls) => h('div', null, h('dt', null, word), h('dd', cls ? { class: cls } : null, value));
    R.who.replaceChildren(
      h('div', { class: 'who__top' }, face(p.look), h('div', null, h('h2', null, p.name), h('p', null, jobWord(p)), h('p', { class: 'who__state' }, st(markOf(a)), wordOf(a)))),
      h('h3', null, t('terrarium.assignment')), h('p', null, task(p)),
      ...(line && line !== wordOf(a) ? [h('p', { class: 'terra__dim' }, line)] : []),
      h('dl', { class: 'who__facts' }, elapsedMs(a) !== null && a.kind !== 'main' ? fact(t(isActive(a) ? 'facts.durationRunning' : 'facts.duration'), dur(elapsedMs(a)), 'js-terra-clock') : null, fact(t('facts.steps'), tn('facts.usedValue', a.toolCalls || 0)), tokens ? fact(t('facts.tokens'), compact(tokens)) : null));
  }
  const o = S.open;
  const ready = o && o.id === a.id && o.state === 'ready';
  if (ready) compose(o);
  const log = ready ? o.items.filter((it) => /^(text|step|report|error)$/.test(it.k)).slice(-LOG_SHOWN).reverse() : [];
  R.logTitle.textContent = t('terrarium.log');
  R.logNone.hidden = log.length > 0;
  R.logNone.textContent = t(ready ? 'terrarium.logNone' : o && o.state === 'error' ? 'error.logUnreadableTitle' : 'loading.log');
  R.steps.textContent = t('terrarium.allSteps');
  reconcile(R.log, log, { key: (it) => it.key, sig: (it) => [Boolean(it.result), it.open, it === o.report].join(), render: (it) => {
    const bad = it.k === 'error' || (it.result && it.result.ok === false);
    const last = it.k === 'report' || it === o.report;
    return h('li', { class: bad ? 'is-bad' : last ? 'is-report' : it.open ? 'is-now' : null },
      h('time', { title: it.ts ? when(it.ts, now(), true) : null }, it.ts ? hms(it.ts) : ''),
      last ? h('b', null, t('block.reportTitle')) : bad ? h('b', null, t('block.toolFailed')) : null,
      h('p', null, it.k === 'step' ? sentence(it, cwd(), it.open) : firstSentence(it.text, 220)));
  } });
}
/** Once a second: clocks, and those who have gone quiet. */
export function tickTerrarium() {
  const a = agentById(S.agentId);
  const clock = R.who.querySelector('.js-terra-clock');
  if (a && clock && isActive(a)) clock.textContent = dur(elapsedMs(a));
  dirty('terrarium');
}
