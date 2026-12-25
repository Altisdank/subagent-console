// The pods: the same subagents as in the list, as people asleep in pods while cables draw out what they find. Who somebody is (name, job)
// is made up here from the order they started in and the task they got; what they do is from the logs.
import { h, icon, st, reconcile } from './dom.mjs';
import { t, tn, num } from './i18n.mjs';
import { clean, compact, dur, firstSentence, hms, when } from './format.mjs';
import { S, agentById, cwd, dirty, now, session } from './store.mjs';
import { elapsedMs, groupOf, isActive, markOf, nowLine, wordOf } from './status.mjs';
import { learnOutcomes, realAgents } from './data.mjs';
import { sentence } from './steps.mjs';
import { compose } from './timeline.mjs';
import { CORE, SEATS, VH, VW, podScene, portrait } from './podscene.mjs';

const LOG_SHOWN = 12;
const STAFF_MAX = 400;

const R = {};
let act = null;
let level = 0;
let scene = null;
let shown = { lead: null, here: [] };
let levelFor; // the agent and the place the level was last chosen for

export function mountPods(root, actions) {
  act = actions;
  R.root = root;
  R.title = h('h1');
  R.sum = h('p', { class: 'pods__dim', 'aria-live': 'polite' });
  R.prev = h('button', { class: 'btn btn--quiet btn--icon', type: 'button', on: { click: () => turn(-1) } }, icon('back'));
  R.next = h('button', { class: 'btn btn--quiet btn--icon', type: 'button', on: { click: () => turn(1) } }, icon('chevron'));
  R.level = h('span', { class: 'num', role: 'status' });
  R.levels = h('div', { class: 'pods__levels' }, R.prev, R.level, R.next);
  R.scene = h('canvas', { class: 'hall__scene', width: VW, height: VH, 'aria-hidden': 'true' });
  const who = (e) => { const box = R.scene.getBoundingClientRect(), i = scene ? scene.at((e.clientX - box.left) / box.width * VW, (e.clientY - box.top) / box.height * VH) : null; return i === -2 ? shown.lead : shown.here[i]; };
  R.scene.addEventListener('click', (e) => { const p = who(e); if (p) act.go(p.a.id); }); // the sign is the button for keyboards
  R.scene.addEventListener('mousemove', (e) => { R.scene.classList.toggle('is-hot', Boolean(who(e))); });
  R.signs = h('div', { class: 'hall__signs' });
  R.stage = h('div', { class: 'hall' }, h('div', { class: 'hall__inner' }, R.scene, R.signs));
  R.who = h('div', { class: 'who' });
  R.log = h('ol', { class: 'log' });
  R.logTitle = h('h3');
  R.logNone = h('p', { class: 'pods__dim' });
  R.steps = h('button', { class: 'btn', type: 'button', on: { click: () => act.steps() } });
  R.logBox = h('section', { class: 'notes__log' }, h('div', { class: 'pods__head' }, R.logTitle, R.steps), R.logNone, R.log);
  R.staffTitle = h('h2');
  R.staff = h('ol', { class: 'staff' });
  root.append(h('main', { class: 'pods__main' }, h('header', { class: 'pods__head' }, h('div', { class: 'pods__name' }, R.title, R.sum), R.levels), R.stage, h('aside', { class: 'notes' }, R.who, R.logBox), h('section', { class: 'pods__staff' }, R.staffTitle, R.staff)));
}
function turn(by) { level += by; dirty('pods'); }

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
/** Everyone in the pods, the lead first and then in the order they started, so that nobody moves. */
export function staffOf(sess) {
  const agents = [...realAgents(sess)].sort((a, b) => (a.startedAt || Infinity) - (b.startedAt || Infinity) || (a.id < b.id ? -1 : 1));
  return [...(sess.main ? [{ a: sess.main, name: 'Claude' }] : []), ...agents.map((a, i) => ({ a, name: NAMES[i % NAMES.length] + (i >= NAMES.length ? ' ' + (Math.floor(i / NAMES.length) + 1) : '') }))]
    .map((p) => ({ ...p, job: jobOf(p.a) }));
}

/* ---------------------------------------------------------------- drawing */

const calm = matchMedia('(prefers-reduced-motion: reduce)');
let playing = false;
/** Keeps the picture moving, about 30 times a second, for as long as it can be seen. */
function play() {
  if (playing) return;
  playing = true;
  let last = 0;
  const frame = (ms) => {
    playing = !R.root.hidden && !calm.matches;
    if (playing) requestAnimationFrame(frame);
    if (R.root.hidden || ms - last < 30) return;
    last = ms;
    scene.draw(calm.matches ? 12 : ms / 1000, Math.min(2, R.scene.clientWidth / VW * devicePixelRatio), calm.matches);
  };
  requestAnimationFrame(frame);
}
function face(p, i) { const c = h('canvas', { class: 'face', 'aria-hidden': 'true' }); portrait(c, i, markOf(p.a)); return c; }
const ring = (p) => p.a.id === S.agentId;
const jobWord = (p) => t('pods.job_' + p.job);
const task = (p) => (p.a.kind === 'main' ? clean(session().title || '') || t('conversation.main') : clean(p.a.description || p.a.type || ''));

export function drawPods() {
  const sess = session();
  if (!sess) return;
  const staff = staffOf(sess);
  const chosen = staff.findIndex(ring);
  if (chosen >= 0) learnOutcomes([staff[chosen].a]);
  const crew = staff.filter((p) => p.a.kind !== 'main');
  const place = crew.findIndex(ring);
  const moved = S.agentId + place !== levelFor;
  levelFor = S.agentId + place;
  if (moved && place >= 0) level = Math.floor(place / SEATS.length);
  const levels = Math.max(1, Math.ceil(crew.length / SEATS.length));
  level = Math.max(0, Math.min(levels - 1, level));
  const busy = crew.filter((p) => isActive(p.a) && markOf(p.a) === 'running').length;
  const quiet = crew.filter((p) => markOf(p.a) === 'quiet').length;
  const done = crew.filter((p) => groupOf(p.a) === 'done').length;

  R.root.setAttribute('aria-label', t('pods.title'));
  R.title.textContent = t('pods.title');
  R.sum.textContent = crew.length ? [busy ? tn('roster.summaryRunning', busy) : t('roster.summaryNoneRunning'), quiet ? tn('roster.summaryQuiet', quiet) : '', t('roster.summaryDone', { done: num(done), total: num(crew.length) })].filter(Boolean).join(' ') : t('empty.noSubagentsTitle') + '.';
  R.levels.hidden = levels < 2;
  R.level.textContent = t('pods.level', { n: num(level + 1), total: num(levels) });
  R.prev.disabled = level === 0; R.next.disabled = level === levels - 1;
  for (const [b, k] of [[R.prev, 'levelBefore'], [R.next, 'levelNext']]) { b.title = t('pods.' + k); b.setAttribute('aria-label', b.title); }

  const here = crew.slice(level * SEATS.length, (level + 1) * SEATS.length);
  const lead = staff.find((p) => p.a.kind === 'main') || null;
  shown = { lead, here };
  const signs = [...(lead ? [{ p: lead, x: CORE[0], y: CORE[1] + 148 }] : []), ...here.map((p, i) => ({ p, x: SEATS[i][0], y: SEATS[i][1] + 112 }))];
  reconcile(R.signs, signs, { key: (d) => d.p.a.id, sig: ({ p, x, y }) => [x, y, markOf(p.a), ring(p), p.name, p.job].join(), render: ({ p, x, y }) =>
    h('button', { class: 'sign', type: 'button', title: task(p), 'aria-pressed': ring(p), data: { fk: 'sign', agent: p.a.id }, vars: { '--x': (x / VW * 100).toFixed(2) + '%', '--y': (y / VH * 100).toFixed(2) + '%' }, on: { click: () => act.go(p.a.id) } },
      st(markOf(p.a)), h('span', null, h('b', null, p.name), h('small', null, jobWord(p)), h('span', { class: 'sr' }, wordOf(p.a)))) });
  if (!scene) scene = podScene(R.scene);
  scene.set({ chosen: lead && ring(lead) ? -2 : here.findIndex(ring), crew: here.map((p) => { const mark = markOf(p.a); return { id: p.a.id, mark, line: mark === 'running' ? nowLine(p.a, cwd()) : '' }; }) });
  play();

  // on a phone the hall is wider than the screen: bring the chosen one, or the middle, into view
  if (moved) R.stage.scrollLeft = (place >= 0 ? SEATS[place % SEATS.length][0] / VW : 0.5) * R.stage.scrollWidth - R.stage.clientWidth / 2;

  R.staffTitle.textContent = t('pods.staff');
  reconcile(R.staff, staff.slice(0, STAFF_MAX), { key: (p) => p.a.id, sig: (p) => [p.name, p.job, task(p), markOf(p.a), wordOf(p.a), ring(p)].join(), render: (p) => h('li', null,
    h('button', { class: 'staff__btn', type: 'button', 'aria-current': ring(p) ? 'true' : null, data: { fk: 'staff' }, on: { click: () => act.go(p.a.id) } },
      face(p, crew.indexOf(p)), h('span', { class: 'staff__who' }, h('b', null, p.name), ' ', h('span', null, jobWord(p))), h('span', { class: 'staff__task' }, task(p)), h('span', { class: 'staff__state' }, st(markOf(p.a)), wordOf(p.a)))) });
  drawSide(staff[chosen], crew.indexOf(staff[chosen]));
}

let sideStamp = '';
function drawSide(p, i) {
  R.logBox.hidden = !p;
  if (!p) { sideStamp = ''; R.who.replaceChildren(h('p', { class: 'pods__dim' }, t('pods.pick'))); return; }
  const { a } = p;
  const line = groupOf(a) === 'done' ? '' : nowLine(a, cwd());
  const tokens = a.tokens && a.tokens.context;
  const stamp = [a.id, p.name, a.rev, wordOf(a), line, task(p)].join();
  if (stamp !== sideStamp) {
    sideStamp = stamp;
    const fact = (word, value, cls) => h('div', null, h('dt', null, word), h('dd', cls ? { class: cls } : null, value));
    R.who.replaceChildren(
      h('div', { class: 'who__top' }, face(p, i), h('div', null, h('h2', null, p.name), h('p', null, jobWord(p)), h('p', { class: 'who__state' }, st(markOf(a)), wordOf(a)))),
      h('h3', null, t('pods.assignment')), h('p', null, task(p)),
      ...(line && line !== wordOf(a) ? [h('p', { class: 'pods__dim' }, line)] : []),
      h('dl', { class: 'who__facts' }, elapsedMs(a) !== null && a.kind !== 'main' ? fact(t(isActive(a) ? 'facts.durationRunning' : 'facts.duration'), dur(elapsedMs(a)), 'js-pods-clock') : null, fact(t('facts.steps'), tn('facts.usedValue', a.toolCalls || 0)), tokens ? fact(t('facts.tokens'), compact(tokens)) : null));
  }
  const o = S.open;
  const ready = o && o.id === a.id && o.state === 'ready';
  if (ready) compose(o);
  const log = ready ? o.items.filter((it) => /^(text|step|report|error)$/.test(it.k)).slice(-LOG_SHOWN).reverse() : [];
  R.logTitle.textContent = t('pods.log');
  R.logNone.hidden = log.length > 0;
  R.logNone.textContent = t(ready ? 'pods.logNone' : o && o.state === 'error' ? 'error.logUnreadableTitle' : 'loading.log');
  R.steps.textContent = t('pods.allSteps');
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
export function tickPods() {
  const a = agentById(S.agentId);
  const clock = R.who.querySelector('.js-pods-clock');
  if (a && clock && isActive(a)) clock.textContent = dur(elapsedMs(a));
  dirty('pods');
}
