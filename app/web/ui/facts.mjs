// The right-hand column: plain facts, how full the agent's head is over time, and which tools it used.
import { h, s, icon, st } from './dom.mjs';
import { t, tn, num } from './i18n.mjs';
import { clean, compact, dur, full, hm, hms, modelName, when } from './format.mjs';
import { S, agentById, dirty, now, prefs, session } from './store.mjs';
import { elapsedMs, isActive, longWordOf, markOf } from './status.mjs';
import { kindOf } from './steps.mjs';
import { failed } from './compose.mjs';
import { compose } from './timeline.mjs';
import { copyButton, wholeText } from './blocks.mjs';

let root = null;
let act = null;
export function mountFacts(el, actions) { root = el; act = actions; }

export function factRows(a, o, actions) {
  const items = (o && o.items) || [];
  const mark = markOf(a);
  const active = isActive(a);
  const steps = a.toolCalls !== null && a.toolCalls !== undefined ? a.toolCalls : items.filter((x) => x.k === 'step').length;
  const bad = a.toolErrors !== null && a.toolErrors !== undefined ? a.toolErrors : items.filter(failed).length;
  const thinks = items.filter((x) => x.k === 'think' && x.state !== 'update');
  const thought = thinks.reduce((n, x) => n + (x.ms || 0), 0);
  const parent = a.parentId && !/\.main$/.test(a.parentId) ? agentById(a.parentId) : null;
  const rows = [];
  const add = (k, v, title) => { if (v !== null && v !== undefined && v !== '') rows.push(h('div', { class: 'kv__row' }, h('dt', title ? { title } : null, k), h('dd', null, v))); };
  add(t('facts.status'), [st(mark), longWordOf(a)]);
  if (a.startedAt) add(t('facts.started'), h('span', { title: full(a.startedAt) }, when(a.startedAt, now(), true)));
  if (a.endedAt && a.kind !== 'main') add(t('facts.ended'), h('span', { title: full(a.endedAt) }, when(a.endedAt, now(), true)));
  const ms = elapsedMs(a);
  if (ms !== null && a.kind !== 'main') add(t(active ? 'facts.durationRunning' : 'facts.duration'), h('span', { class: 'js-elapsed' }, dur(ms)));
  const go = (id, name) => h('button', { class: 'linkbtn', type: 'button', on: { click: () => actions.go(id) } }, name);
  const run = a.workflow && ((session() && session().workflows) || []).find((w) => w.runId === a.workflow.runId);
  const top = session() && session().main;
  if (run && run.name) add(t('facts.startedBy'), t('roster.flowGroup', { name: clean(run.name).replace(/[-_]+/g, ' ') }));
  else if (a.kind !== 'main') add(t('facts.startedBy'), parent ? go(parent.id, clean(parent.description)) : top ? go(top.id, t('conversation.main')) : t('conversation.main'));
  if (a.type && a.kind !== 'main') add(t('facts.type'), clean(a.type));
  if (a.model) add(t('facts.model'), h('code', { title: modelName(a.model) }, a.model), t('tooltip.model'));
  if (a.kind !== 'main' && a.background) add(t('facts.background'), t('app.yes'), t('tooltip.background'));
  if (steps) add(t('facts.steps'), tn('facts.usedValue', steps));
  if (bad) add(t('facts.errors'), [num(bad), ' ', h('button', { class: 'linkbtn', type: 'button', 'aria-pressed': S.only === 'errors', on: { click: () => actions.failed() } }, t(S.only === 'errors' ? 'agent.showEverything' : 'facts.errorsShow'))]);
  if (thinks.length && thought) add(t('facts.thinking'), tn('facts.thinkingValue', thinks.length, { duration: dur(thought) }));
  const tokens = a.tokens && a.tokens.context;
  if (tokens) add([t('facts.tokens'), h('span', { class: 'help', title: t('tooltip.tokens') }, icon('info'))], num(tokens));
  return h('dl', { class: 'kv' }, rows);
}

/* ------------------------------------------------------ tokens over time */

function samples(o) {
  const out = [];
  const seen = new Map();
  for (const p of o.pages) for (const e of p.events) {
    if (!e.usage || !e.ts) continue;
    const v = e.usage.total || 0;
    if (!v) continue;
    const id = e.msgId || e.id;
    if (seen.has(id)) { out[seen.get(id)][1] = Math.max(v, out[seen.get(id)][1]); continue; }
    seen.set(id, out.length);
    out.push([e.ts, v]);
  }
  return out.sort((a, b) => a[0] - b[0]); // rows of a log are not always written in time order
}
function thin(list, max) {
  if (list.length <= max) return list;
  const out = [];
  for (let i = 0; i < max; i++) out.push(list[Math.round(i * (list.length - 1) / (max - 1))]);
  return out;
}
function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 3, 4, 5, 6, 8, 10]) if (m * p >= v * 1.04) return m * p;
  return 10 * p;
}
const W = 288, H = 104, L = 2, RR = 286, T = 22, B = 82;

function spark(list) {
  const x0 = list[0][0];
  const x1 = Math.max(list[list.length - 1][0], x0 + 1);
  const max = niceMax(Math.max(...list.map((p) => p[1])));
  const X = (ts) => L + (ts - x0) / (x1 - x0) * (RR - L - 6);
  const Y = (v) => B - v / max * (B - T);
  const pts = list.map(([ts, v]) => [X(ts), Y(v)]);
  const line = pts.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join('');
  const [ex, ey] = pts[pts.length - 1];
  const last = list[list.length - 1];
  const cross = s('line', { class: 'spark__cross', x1: 0, x2: 0, y1: T, y2: B, visibility: 'hidden' });
  const tip = h('div', { class: 'spark__tip', hidden: true });
  const grid = (v) => s('line', { class: 'spark__grid', x1: L, x2: RR, y1: Y(v), y2: Y(v) });
  const tick = (x, y, txt, anchor) => s('text', { class: 'spark__tick', x, y, 'text-anchor': anchor }, txt);
  // a scale number is left out where the line runs through it
  const crossed = (y) => pts.some(([x, py], i) => (x < 40 || (i && pts[i - 1][0] < 40)) && py < y + 5 && py > y - 14);
  // the label of the last value sits above the line, and never over a scale number
  const valY = Math.max(ey - 9, 10);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' }, grid(max / 2), grid(max), grid(0),
    s('path', { class: 'spark__area', d: `${line}L${ex.toFixed(1)} ${B}L${pts[0][0].toFixed(1)} ${B}Z` }), s('path', { class: 'spark__line', d: line }), cross,
    tick(L, Y(max) - 4, compact(max)), crossed(Y(max / 2) - 4) ? null : tick(L, Y(max / 2) - 4, compact(max / 2)),
    s('circle', { class: 'spark__end', cx: ex, cy: ey, r: 5 }), s('text', { class: 'spark__val', x: RR, y: valY, 'text-anchor': 'end' }, num(last[1])),
    tick(L, B + 16, hm(x0)), tick(RR, B + 16, hm(x1), 'end'));
  const wrap = h('div', { class: 'spark', tabindex: 0, role: 'img', 'aria-label': t('chart.tokensTitle') + '. ' + t('chart.tokensPoint', { n: num(last[1]), time: hms(last[0]) }) }, svg, tip);
  let idx = -1;
  const show = (i) => {
    idx = Math.max(0, Math.min(list.length - 1, i));
    const x = pts[idx][0];
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    tip.textContent = t('chart.tokensPoint', { n: num(list[idx][1]), time: hms(list[idx][0]) });
    tip.style.left = Math.min(74, Math.max(26, x / W * 100)) + '%';
    tip.hidden = false;
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; idx = -1; };
  wrap.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width * W;
    let best = 0;
    pts.forEach(([x], i) => { if (Math.abs(x - px) < Math.abs(pts[best][0] - px)) best = i; });
    show(best);
  });
  wrap.addEventListener('pointerleave', hide);
  wrap.addEventListener('blur', hide);
  wrap.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') { show(idx + 1); e.preventDefault(); } else if (e.key === 'ArrowLeft') { show(idx < 0 ? list.length - 1 : idx - 1); e.preventDefault(); } });
  return wrap;
}
function table(list) {
  return h('div', { class: 'tablebox', tabindex: 0 }, h('table', { class: 'datatable' }, h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('chart.colTime')), h('th', { scope: 'col' }, t('chart.colTokens')))),
    h('tbody', null, thin(list, 60).map(([ts, v]) => h('tr', null, h('td', null, hms(ts)), h('td', null, num(v)))))));
}
function bars(items) {
  const counts = {};
  for (const x of items) if (x.k === 'step') { const k = kindOf(x.tool); counts[k] = (counts[k] || 0) + 1; }
  const list = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (!list.length) return null;
  const max = list[0][1];
  return h('section', { class: 'chart' }, h('h3', null, t('chart.toolsTitle')),
    h('ul', { class: 'bars' }, list.map(([k, n]) => h('li', null, h('span', null, t('tool.kind' + k)), h('span', { class: 'bars__n' }, num(n)), h('span', { class: 'bars__track' }, h('span', { class: 'bars__fill', vars: { '--w': (n / max * 100).toFixed(1) + '%' } }))))));
}

let lastStamp = '';
export function drawFacts() {
  if (!root) return;
  const a = agentById(S.agentId);
  const o = S.open;
  const ready = Boolean(a && o && o.state === 'ready');
  if (ready && !o.items) compose(o);
  const stamp = !a ? 'none' : [a.id, a.rev, a.status, markOf(a), S.only, S.table, S.noteClosed, ready ? o.items.length + ':' + Boolean(o.prev) + ':' + Boolean(o.report) : 'wait', session() && session().id].join();
  if (stamp === lastStamp) return;
  lastStamp = stamp;
  if (!a) { root.replaceChildren(h('h2', null, t('facts.title'))); return; }
  const kids = [h('h2', null, t('facts.title')), factRows(a, o, act)];
  if (ready) {
    const list = samples(o);
    const part = o.prev ? h('p', { class: 'facts__note' }, t('facts.partial', { n: num(o.items.filter((x) => x.k !== 'system').length) })) : null;
    if (list.length >= 2) {
      kids.push(h('section', { class: 'chart' }, h('div', null, h('h3', null, t('chart.tokensTitle')), h('p', { class: 'facts__note' }, t('chart.tokensNote'))), S.table ? table(list) : spark(thin(list, 160)), part,
        h('button', { class: 'linkbtn', type: 'button', on: { click: () => { S.table = !S.table; dirty('facts'); } } }, t(S.table ? 'chart.showChart' : 'chart.showTable'))));
    }
    const b = bars(o.items);
    if (b) kids.push(b);
    const acts = [];
    if (o.report && !isActive(a)) acts.push(copyButton(() => wholeText(o.report.ev), t('agent.copyReport')));
    if (S.noteClosed && o.items.some((x) => x.k === 'think' && !x.text)) acts.push(h('button', { class: 'linkbtn', type: 'button', on: { click: () => { S.noteClosed = false; S.why = true; prefs.set('note', null); act.top(); dirty('agent', 'facts'); } } }, t('facts.whyNoThoughts')));
    if (acts.length) kids.push(h('div', { class: 'facts__actions' }, acts));
  }
  root.replaceChildren(...kids);
}
/** Once a second: the running clock. */
export function tickFacts() {
  const a = agentById(S.agentId);
  if (!a || !isActive(a)) return;
  const text = dur(elapsedMs(a));
  for (const el of document.querySelectorAll('.js-elapsed')) if (el.textContent !== text) el.textContent = text;
}
