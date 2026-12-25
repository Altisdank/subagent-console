// The left column: every subagent of the conversation, grouped so that what is going on comes first.
import { h, icon, st, reconcile } from './dom.mjs';
import { t, tn, num } from './i18n.mjs';
import { clean, dur, hm, when } from './format.mjs';
import { S, cwd, dirty, isPhone, now, session } from './store.mjs';
import { elapsedMs, endOf, groupOf, isActive, markOf, nowLine, wordOf } from './status.mjs';
import { learnOutcomes, newerSession, realAgents } from './data.mjs';

const SMALL = 15; // up to this many are read at a glance: one list in the order they started, as on the clock above it
const DONE_SHOWN = 12;
const MORE_STEP = 60;
const ROWS_MAX = 400;
const FLOW_OPEN_UPTO = 3; // a run with more agents than this starts folded

let R = {};
let act = null;

export function mountRoster(root, actions) {
  act = actions;
  R.title = h('h1');
  R.help = h('button', { class: 'linkbtn', type: 'button', id: 'legend-btn', on: { click: (e) => { e.stopPropagation(); act.legend(); } } });
  R.summary = h('p', { class: 'roster__summary', 'aria-live': 'polite' });
  R.newer = h('p', { class: 'roster__newer', hidden: true });
  R.fleet = h('div', { class: 'fleetbar', role: 'img' });
  R.tabs = h('div', { class: 'tabs', role: 'group' });
  R.input = h('input', { type: 'search', autocomplete: 'off', spellcheck: 'false', id: 'agent-search', on: { input: (e) => { S.agentQuery = e.target.value; dirty('roster'); } } });
  R.inputLabel = h('span', { class: 'sr' });
  R.search = h('label', { class: 'search search--roster' }, icon('search'), R.inputLabel, R.input);
  R.axis = h('div', { class: 'roster__axis' });
  R.list = h('ol', { class: 'roster__list' });
  R.none = h('div', { class: 'roster__none' });
  R.mainrow = h('ol', { class: 'roster__main' });
  R.body = h('div', { class: 'roster__scroll', tabindex: -1 }, R.list, R.none, R.mainrow);
  R.head = h('header', { class: 'roster__head' }, h('div', { class: 'roster__titlerow' }, R.title, R.help), R.summary, R.newer, R.fleet, R.tabs, R.search);
  root.append(R.head, R.axis, R.body);
  R.root = root;
}
export function focusAgentSearch() { if (R.search.hidden) return false; R.input.focus(); R.input.select(); return true; }
export function clearAgentSearch() { const had = Boolean(S.agentQuery); S.agentQuery = ''; R.input.value = ''; if (had) dirty('roster'); return had; }
export function rosterScroller() { return isPhone() ? R.root : R.body; }

/* --------------------------------------------------------------- grouping */

/** "research:format-history" under a phase heading reads "format history". */
export function shortName(a, inGroup) {
  const name = clean(a.description || a.agentId).replace(/\s+/g, ' ').trim();
  if (!inGroup) return name;
  const m = /^([\w .-]{2,40}):\s*(\S.*)$/.exec(name);
  const tail = m ? m[2] : name;
  return /\s/.test(tail) ? tail : tail.replace(/[-_]+/g, ' ');
}
function flowName(run) { return clean(run.name || '').replace(/[-_]+/g, ' ') || run.runId; }

function arrange(s) {
  const all = (s.agents || []).filter((a) => S.showInternal || !a.internal);
  const q = S.agentQuery.trim().toLowerCase();
  const keep = (a) => (S.filter === 'all' || groupOf(a) === S.filter) && (!q || [a.description, a.type, a.workflow && a.workflow.phase, nowLine(a, cwd())].some((x) => x && String(x).toLowerCase().includes(q)));
  const flat = S.filter !== 'all' || Boolean(q);
  const byStart = (a, b) => (a.startedAt || Infinity) - (b.startedAt || Infinity);
  const byEnd = (a, b) => (endOf(b) || 0) - (endOf(a) || 0);
  const ids = new Set(all.map((a) => a.id));
  const kids = new Map();
  const roots = [];
  for (const a of all) {
    if (a.workflow && a.workflow.runId) continue;
    if (a.parentId && ids.has(a.parentId)) { if (!kids.has(a.parentId)) kids.set(a.parentId, []); kids.get(a.parentId).push(a); } else roots.push(a);
  }
  const liveDeep = (a, d) => groupOf(a) === 'active' || (d < 6 && (kids.get(a.id) || []).some((x) => liveDeep(x, d + 1)));
  const items = [];
  const seen = new Set();
  const row = (a, depth, group) => {
    if (seen.has(a.id)) return;
    seen.add(a.id);
    if (!flat || keep(a)) items.push({ type: 'row', key: a.id, a, depth: Math.min(depth, 3), group });
    for (const c of (kids.get(a.id) || []).sort(byStart)) row(c, depth + 1, group);
  };
  const cap = (list, id, first) => {
    if (flat) return list.slice(0, ROWS_MAX);
    const n = S.more.get(id) || first;
    return list.slice(0, Math.min(n, ROWS_MAX));
  };
  // how many agents the heading speaks for, counting nested ones and those inside a run
  const countIn = (id, list) => {
    if (id === 'active') return all.filter((a) => groupOf(a) === 'active').length;
    const deep = (a, d) => 1 + (d < 6 ? (kids.get(a.id) || []).reduce((n, c) => n + deep(c, d + 1), 0) : 0);
    return list.reduce((n, x) => n + (x.run ? x.run.agents.length : deep(x, 0)), 0);
  };
  const section = (id, title, list, first) => {
    if (!list.length) return;
    const mark = items.length;
    const shown = cap(list, id, first);
    for (const x of shown) if (x.run) flow(x.run); else row(x, 0, id);
    if (items.length === mark) return;
    if (!flat) items.splice(mark, 0, { type: 'section', key: 'sec:' + id, title, n: countIn(id, list) });
    if (shown.length < list.length) items.push({ type: 'more', key: 'more:' + id, id, n: list.length - shown.length, to: (S.more.get(id) || first) + MORE_STEP });
  };

  // workflow runs are one entry each, placed where their most active agent belongs
  const runs = new Map();
  for (const w of s.workflows || []) runs.set(w.runId, { runId: w.runId, name: w.name, agents: [] });
  for (const a of all) if (a.workflow && a.workflow.runId) { if (!runs.has(a.workflow.runId)) runs.set(a.workflow.runId, { runId: a.workflow.runId, name: a.workflow.name || null, agents: [] }); runs.get(a.workflow.runId).agents.push(a); }
  const flow = (run) => {
    const list = run.agents.sort(byStart);
    const wanted = flat ? list.filter((a) => keep(a) || (kids.get(a.id) || []).some(keep)) : list;
    if (!wanted.length) return;
    const chosen = S.flows.get(run.runId);
    const open = flat || (chosen === undefined ? list.length <= FLOW_OPEN_UPTO || all.length <= SMALL : chosen);
    const done = list.filter((a) => groupOf(a) === 'done').length;
    const bad = list.filter((a) => markOf(a) === 'failed').length;
    items.push({ type: 'flow', key: 'flow:' + run.runId, run, open, fixed: flat, done, bad, total: list.length });
    const visible = open ? wanted : list.filter((a) => groupOf(a) === 'active' || markOf(a) === 'failed' || a.id === S.agentId);
    let phase = null;
    const phases = new Set(list.map((a) => (a.workflow && a.workflow.phase) || ''));
    const order = [...phases];
    for (const a of [...visible].sort((x, y) => order.indexOf((x.workflow && x.workflow.phase) || '') - order.indexOf((y.workflow && y.workflow.phase) || ''))) {
      const p = (a.workflow && a.workflow.phase) || '';
      if (p && phases.size > 1 && p !== phase) items.push({ type: 'phase', key: 'phase:' + run.runId + ':' + p, title: /^\d+$/.test(p) ? t('roster.phase', { n: p }) : clean(p) });
      phase = p;
      row(a, 1, 'flow');
    }
    if (!flat && list.length > visible.length) items.push({ type: 'flowmore', key: 'flowmore:' + run.runId, run, n: list.length });
    else if (!flat && open && list.length > FLOW_OPEN_UPTO) items.push({ type: 'flowless', key: 'flowmore:' + run.runId, run });
  };
  const flows = [...runs.values()].filter((r) => r.agents.length).map((run) => ({ run, live: run.agents.some((a) => liveDeep(a, 0)), end: Math.max(...run.agents.map((a) => endOf(a) || 0)), start: Math.min(...run.agents.map((a) => a.startedAt || Infinity)) }));

  if (!runs.size && all.length <= SMALL) {
    for (const a of roots.sort(byStart)) row(a, 0, 'all');
    return { items, all };
  }
  const active = roots.filter((a) => liveDeep(a, 0)).sort(byStart);
  const rest = roots.filter((a) => !liveDeep(a, 0));
  section('active', t('roster.sectionActive'), [...active, ...flows.filter((f) => f.live)], ROWS_MAX);
  section('failed', t('roster.sectionFailed'), rest.filter((a) => markOf(a) === 'failed').sort(byEnd), 20);
  section('stopped', t('roster.sectionStopped'), rest.filter((a) => /^(killed|noResult)$/.test(markOf(a))).sort(byEnd), 8);
  const done = [...rest.filter((a) => groupOf(a) === 'done').map((a) => ({ a, end: endOf(a) || 0 })), ...flows.filter((f) => !f.live)].sort((x, y) => y.end - x.end).map((x) => (x.run ? x : x.a));
  section('done', t('roster.sectionDone'), done, DONE_SHOWN);
  return { items, all };
}

/* -------------------------------------------------------------- time axis */

let span = null; // { from, to, live }
function measure(all) {
  const starts = all.map((a) => a.startedAt).filter(Boolean);
  if (!starts.length) { span = null; return; }
  const live = all.some(isActive);
  const from = Math.min(...starts);
  const to = Math.max(from + 60000, live ? now() : Math.max(...all.map((a) => endOf(a) || 0)));
  span = { from, to, live };
}
const pct = (ts) => Math.min(100, (ts - span.from) / (span.to - span.from) * 100).toFixed(2) + '%';
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080, 43200].map((m) => m * 60000);
function drawAxis() {
  R.axis.hidden = !span;
  if (!span) return;
  const len = span.to - span.from;
  const step = STEPS.find((x) => len / x <= 4.5) || len;
  const zone = new Date(span.from).getTimezoneOffset() * 60000;
  const ticks = [];
  for (let x = Math.ceil((span.from - zone) / step) * step + zone; x < span.to - len * 0.14; x += step) if (x - span.from > len * 0.05) ticks.push(x);
  const days = step >= 1440 * 60000;
  const label = (x) => (days ? when(x, now()).replace(/ \d\d:\d\d$/, '') : hm(x));
  const last = span.live ? '' : days ? label(span.to) : hm(span.to);
  R.axis.title = t('roster.trackCaption');
  R.axis.replaceChildren(...ticks.filter((x) => label(x) !== last).map((x) => h('span', { vars: { '--x': pct(x) } }, label(x))), h('span', { class: 'is-now' }, last || t('roster.axisNow')));
}

/* ------------------------------------------------------------------ rows */

const parts = new WeakMap(); // row element -> its changing pieces

function agentRow(item) {
  const { a } = item;
  const mark = markOf(a);
  const main = a.kind === 'main';
  const sel = a.id === S.agentId;
  const time = h('span', { class: 'row__time', title: t('tooltip.elapsed') });
  const bar = h('span', { class: 'row__bar' });
  const word = h('span', { class: 'row__state' }, wordOf(a));
  const line = nowLine(a, cwd());
  const li = h('li', { class: `row is-${mark}${item.depth ? ' is-child d' + item.depth : ''}${sel ? ' is-selected' : ''}${main ? ' row--main' : ''}` },
    h('button', { class: 'row__btn', type: 'button', data: { fk: 'row', agent: a.id }, 'aria-current': sel ? 'true' : null, on: { click: () => act.go(a.id) } },
      st(mark), h('span', { class: 'row__name' }, main ? t('conversation.main') : shortName(a, item.group === 'flow'), a.internal ? h('span', { class: 'row__tag' }, t('roster.internalTag')) : null), word,
      line ? h('span', { class: 'row__now', title: line }, line) : null, time),
    main ? null : h('span', { class: 'row__track' }, bar));
  parts.set(li, { a, time, bar, word });
  paintRow(li);
  return li;
}
function paintRow(li) {
  const p = parts.get(li);
  if (!p) return;
  const ms = p.a.kind === 'main' && !isActive(p.a) ? null : elapsedMs(p.a);
  const text = ms === null ? '' : dur(ms);
  if (p.time.textContent !== text) p.time.textContent = text;
  if (span && p.a.startedAt && p.a.kind !== 'main') {
    const from = pct(p.a.startedAt); const to = pct(endOf(p.a));
    if (p.from !== from || p.to !== to) {
      p.from = from; p.to = to;
      p.bar.style.setProperty('--from', from); p.bar.style.setProperty('--to', to);
      p.bar.parentElement.title = isActive(p.a) ? t('roster.trackRunning', { from: hm(p.a.startedAt), duration: text }) : t('roster.trackEnded', { from: hm(p.a.startedAt), to: hm(endOf(p.a)), duration: text });
    }
  }
}

function draw(item) {
  switch (item.type) {
    case 'row': return agentRow(item);
    case 'section': return h('li', { class: 'sec' }, h('h2', null, item.title), item.n ? h('span', { class: 'sec__n' }, num(item.n)) : null);
    case 'phase': return h('li', { class: 'phase' }, item.title);
    case 'flow': return h('li', { class: 'wf' }, h('button', { class: 'wf__btn', type: 'button', disabled: item.fixed, 'aria-expanded': item.open, data: { fk: 'flow' }, on: { click: () => { S.flows.set(item.run.runId, !item.open); dirty('roster'); } } },
      icon('chevron', 'tool__chev'), h('span', { class: 'wf__name' }, t('roster.flowGroup', { name: flowName(item.run) })),
      h('span', { class: 'wf__n' }, t('roster.flowProgress', { done: num(item.done), total: num(item.total) }) + (item.bad ? '. ' + tn('roster.summaryFailed', item.bad).replace(/\.$/, '') : '')),
      h('span', { class: 'wf__bar' }, h('span', { class: 'wf__fill', vars: { '--w': (item.total ? item.done / item.total * 100 : 0).toFixed(1) + '%' } }))));
    case 'flowmore': case 'flowless': return h('li', { class: 'morerow' }, h('button', { class: 'linkbtn', type: 'button', data: { fk: 'fm' }, on: { click: () => { S.flows.set(item.run.runId, item.type === 'flowmore'); dirty('roster'); } } }, item.type === 'flowmore' ? t('roster.showAllAgents', { n: num(item.n) }) : t('roster.showFewer')));
    case 'more': return h('li', { class: 'morerow' }, h('button', { class: 'linkbtn', type: 'button', data: { fk: 'more' }, on: { click: () => { S.more.set(item.id, item.to); dirty('roster'); } } }, tn('roster.showMore', item.n)));
    default: return h('li');
  }
}
function sig(item) {
  switch (item.type) {
    case 'row': return [markOf(item.a), wordOf(item.a), nowLine(item.a, cwd()), item.a.description, item.depth, item.group, item.a.id === S.agentId, item.a.startedAt, item.a.endedAt].join('|');
    case 'section': return item.title + item.n;
    case 'flow': return [item.open, item.fixed, item.done, item.bad, item.total, item.run.name].join('|');
    case 'more': return item.n + ':' + item.to;
    case 'flowmore': case 'flowless': return item.type + item.n;
    default: return item.title;
  }
}

/* --------------------------------------------------------------- drawing */

export function drawRoster() {
  const s = session();
  if (!s) return;
  const text = (el, v) => { if (el.textContent !== v) el.textContent = v; };
  const real = realAgents(s);
  const internal = (s.agents || []).length - real.length;
  const { items, all } = arrange(s);
  measure(all);
  text(R.title, t('roster.title'));
  text(R.help, t('app.help'));
  R.help.setAttribute('aria-expanded', String(S.popup === 'legend'));
  const total = real.length;
  const count = (f) => real.filter(f).length;
  const running = count((a) => markOf(a) === 'running');
  const quiet = count((a) => markOf(a) === 'quiet');
  const done = count((a) => markOf(a) === 'completed');
  const bad = count((a) => markOf(a) === 'failed');
  const saved = count((a) => markOf(a) === 'wasRunning');
  text(R.summary, !total ? '' : [running ? tn('roster.summaryRunning', running) : saved ? '' : t('roster.summaryNoneRunning'), quiet ? tn('roster.summaryQuiet', quiet) : '', done === total ? t('roster.summaryAllDone', { total: num(total) }) : t('roster.summaryDone', { done: num(done), total: num(total) }), bad ? tn('roster.summaryFailed', bad) : ''].filter(Boolean).join(' ').replace(/(\d) (?=\S)/g, '$1\u00a0'));

  const segs = [['running', running], ['quiet', quiet], ['waiting', count((a) => markOf(a) === 'waiting')], ['completed', done], ['failed', bad], ['killed', count((a) => /^(killed|noResult)$/.test(markOf(a)))], ['pending', count((a) => /^(pending|idle|wasRunning)$/.test(markOf(a)))]].filter(([, n]) => n);
  const say = ([k, n]) => t('chart.fleetSegment', { status: t('status.' + k), n: num(n), total: num(total) });
  R.fleet.hidden = !total;
  R.fleet.setAttribute('aria-label', t('a11y.fleetBar') + ': ' + segs.map(say).join('. '));
  R.fleet.replaceChildren(...segs.map((x) => h('span', { class: 'fleetbar__seg fleetbar__seg--' + x[0], vars: { '--n': x[1] }, title: say(x) })));

  const newer = newerSession();
  const offer = newer ? newer.id : '';
  R.newer.hidden = !newer;
  if (R.newer.dataset.stamp !== offer) {
    R.newer.dataset.stamp = offer;
    R.newer.replaceChildren(...(newer ? [t('conversation.newer') + ' ', h('button', { class: 'linkbtn', type: 'button', on: { click: () => act.pick(newer.id) } }, t('conversation.switchTo'))] : []));
  }

  R.tabs.hidden = total < 2;
  R.tabs.setAttribute('aria-label', t('roster.filterLabel'));
  const tabs = [['all', 'roster.filterAll', total], ['active', 'roster.filterActive', count((a) => groupOf(a) === 'active')], ['done', 'roster.filterDone', count((a) => groupOf(a) === 'done')], ['ended', 'roster.filterEnded', count((a) => groupOf(a) === 'ended')]];
  reconcile(R.tabs, tabs, { key: (x) => x[0], sig: (x) => x[2] + ':' + (S.filter === x[0]), render: ([k, key, n]) => h('button', { class: 'chip', type: 'button', data: { fk: 't' + k }, 'aria-pressed': S.filter === k, on: { click: () => { S.filter = k; dirty('roster'); } } }, t(key) + ' ', h('span', { class: 'chip__n' }, num(n))) });
  R.search.hidden = total <= SMALL && !S.agentQuery;
  R.input.placeholder = t('agent.searchAgentsPlaceholder');
  text(R.inputLabel, t('agent.searchAgentsPlaceholder'));

  reconcile(R.mainrow, s.main ? [{ type: 'row', key: s.main.id, a: s.main, depth: 0 }] : [], { key: (x) => x.key, sig, render: draw });
  drawAxis();
  reconcile(R.list, items, { key: (x) => x.key, sig, render: draw });
  for (const li of R.list.children) paintRow(li);

  const none = [];
  if (!total && !internal) none.push(h('div', { class: 'state' }, h('h3', null, t('empty.noSubagentsTitle')), h('p', null, t('empty.noSubagentsBody'))));
  else if (!items.length && total) none.push(h('div', { class: 'state' }, h('h3', null, S.agentQuery.trim() ? t('empty.searchNoHit', { query: S.agentQuery.trim() }) : t('empty.noMatchTitle')), S.agentQuery.trim() ? null : h('p', null, t('empty.noMatchBody')), h('button', { class: 'btn', type: 'button', on: { click: () => { S.filter = 'all'; clearAgentSearch(); dirty('roster'); } } }, t('empty.noMatchAction'))));
  if (internal && S.filter === 'all') none.push(h('div', { class: 'internal' }, h('button', { class: 'linkbtn', type: 'button', 'aria-pressed': S.showInternal, title: t('roster.internalNote'), on: { click: () => { S.showInternal = !S.showInternal; dirty('roster'); } } }, S.showInternal ? t('roster.internalHide') : tn('roster.internalShow', internal)), S.showInternal ? h('p', null, t('roster.internalNote')) : null));
  const stamp = none.map((x) => x.textContent).join('|');
  if (R.none.dataset.stamp !== stamp) { R.none.dataset.stamp = stamp; R.none.replaceChildren(...none); }
  learnOutcomes(items.filter((x) => x.type === 'row').map((x) => x.a).slice(0, 60));
}

/** Once a second: clocks and growing bars; a change of state redraws the list. */
let ticks = 0;
export function tickRoster() {
  const s = session();
  if (!s) return;
  const rows = [...R.mainrow.children, ...R.list.children];
  // silence changes a state too, also from "active" to "given up", and no message says so
  if (rows.some((li) => parts.has(li) && !li.classList.contains('is-' + markOf(parts.get(li).a)))) { dirty('roster', 'chrome'); return; }
  if (!rows.some((li) => parts.has(li) && isActive(parts.get(li).a))) return;
  if (++ticks % 5 === 0 && span && span.live) { span.to = Math.max(span.from + 60000, now()); drawAxis(); for (const li of rows) paintRow(li); }
  let changed = false;
  for (const li of rows) {
    const p = parts.get(li);
    if (!p || !isActive(p.a)) continue;
    paintRow(li);
    if (p.word.textContent !== wordOf(p.a)) changed = true;
  }
  if (changed) dirty('roster');
}

/** Arrow keys walk through the rows that are on screen. */
export function moveFocus(step) {
  const all = [...R.root.querySelectorAll('.row__btn, .wf__btn:not(:disabled), .morerow .linkbtn')];
  if (!all.length) return;
  let i = all.indexOf(document.activeElement);
  if (i === -1) i = all.findIndex((x) => x.dataset.agent === S.agentId);
  const next = all[Math.max(0, Math.min(all.length - 1, i + step))];
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: 'nearest' });
}
export function focusSelected() { const el = [...R.root.querySelectorAll('.row__btn')].find((x) => x.dataset.agent === S.agentId); if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); } }
