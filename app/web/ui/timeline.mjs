// The scrolling story of one agent: which blocks are drawn, following live, and keeping the reader's place.
import { reconcile } from './dom.mjs';
import { t, tn } from './i18n.mjs';
import { dur } from './format.mjs';
import { S, agentById, cwd, dirty, isPhone, now } from './store.mjs';
import { buildItems, layout, reportOf, problemOf, matches, passes } from './compose.mjs';
import { sentence, activitySentence } from './steps.mjs';
import { blockSig, drawBlock } from './blocks.mjs';
import { groupOf, isActive, markOf } from './status.mjs';
import { eventsOf, fillOlder, loadOlder, loadedEvents } from './data.mjs';

const DRAW = 260; // blocks and steps drawn from the start
const DRAW_MAX = 420; // never more than this at once
const STEP_BACK = 120;
const NEAR_END = 90; // px from the bottom that still counts as "at the end"

let ui = null; // { pane, scroll, flow, list, empty }
let act = null;
let shownFor = null; // the open agent the DOM currently shows
let ownTop = -1; // where we last scrolled to ourselves; any other place is the reader's doing

export function mountTimeline(refs, actions) {
  ui = refs;
  act = { ...actions, opened: pauseIfFollowing, unfold, older, newer };
  for (const el of [ui.scroll, ui.pane]) el.addEventListener('scroll', onScroll, { passive: true });
}

export function scroller() { return isPhone() ? ui.pane : ui.scroll; }
function atEnd() { const x = scroller(); return x.scrollHeight - x.scrollTop - x.clientHeight < NEAR_END; }
function setTop(y) { const x = scroller(); x.scrollTop = y; ownTop = x.scrollTop; }
export function toEnd() { setTop(scroller().scrollHeight); }
export function toTop() { setTop(0); }
/** Put one block at the upper edge. */
function toBlock(key) {
  const el = [...ui.list.querySelectorAll('[data-key]')].find((x) => x.dataset.key === key);
  if (!el) return false;
  setTop(scroller().scrollTop + el.getBoundingClientRect().top - scroller().getBoundingClientRect().top - (isPhone() ? 56 : 16));
  return true;
}

function onScroll() {
  const o = S.open;
  if (!o || o.state !== 'ready' || Math.abs(scroller().scrollTop - ownTop) < 2) return;
  ownTop = -1;
  const active = isActive(agentById(o.id));
  if (!active || o.until) return;
  const end = atEnd();
  if (end !== o.follow) { o.follow = end; if (end) o.fresh = 0; dirty('agent'); }
}
function pauseIfFollowing() { const o = S.open; if (o && o.follow) { o.follow = false; dirty('agent'); } }

/* -------------------------------------------------------------- the place */

// The first thing the reader can see, by key, and where on the screen it stands.
export function readPlace() {
  if (!ui || !S.open) return null;
  const box = scroller().getBoundingClientRect();
  const top = isPhone() ? box.top + 44 : box.top;
  let best = null;
  for (const el of ui.flow.querySelectorAll('[data-key]')) {
    const r = el.getBoundingClientRect();
    if (r.height === 0 || r.bottom <= top + 4) continue;
    if (r.top > box.bottom) break;
    best = { el, key: el.dataset.key, top: r.top - box.top };
    if (r.top >= top - 4) break; // starts on screen: a better anchor than one that began above
  }
  return best;
}
export function goToPlace(place) {
  if (!place) return false;
  const el = place.el && place.el.isConnected ? place.el : [...ui.flow.querySelectorAll('[data-key]')].find((x) => x.dataset.key === place.key);
  if (!el) return false;
  const moved = el.getBoundingClientRect().top - scroller().getBoundingClientRect().top - place.top;
  if (Math.abs(moved) >= 1) setTop(scroller().scrollTop + moved);
  return true;
}

/* ------------------------------------------------------------ the window */

const weight = (b) => (b.k === 'run' ? Math.max(1, b.steps.length) : 1);
const firstKey = (b) => (b.k === 'run' ? b.steps[0].key : b.key);
const lastKey = (b) => (b.k === 'run' ? b.steps[b.steps.length - 1].key : b.key);
const holds = (b, key) => (b.k === 'run' ? b.steps.some((x) => x.key === key) : b.key === key);

function back(blocks, end, room) { let i = end; let w = 0; while (i > 0 && w + weight(blocks[i - 1]) <= room) w += weight(blocks[--i]); return Math.min(i, Math.max(0, end - 1)); }
function forth(blocks, start, room) { let i = start; let w = 0; while (i < blocks.length && w + weight(blocks[i]) <= room) w += weight(blocks[i++]); return Math.max(i, Math.min(blocks.length, start + 1)); }

function windowOf(o, blocks) {
  // a finished agent is read from the beginning, as soon as its whole log is here
  if (o.fromStart && !o.prev) {
    o.fromStart = false;
    const pager = ui.list.querySelector('[data-fk="older"]');
    const passed = pager && pager.getBoundingClientRect().bottom < scroller().getBoundingClientRect().top;
    if (!passed && blocks.length) {
      const at = o.place ? Math.max(0, blocks.findIndex((b) => holds(b, o.place.key) || b.key === o.place.key)) : 0; // or where the reader was before a reload
      const begin = back(blocks, at + 1, STEP_BACK / 2);
      const last = forth(blocks, begin, DRAW);
      o.from = firstKey(blocks[begin]);
      o.until = last < blocks.length ? lastKey(blocks[last - 1]) : null;
    }
  }
  let end = o.until ? blocks.findIndex((b) => holds(b, o.until)) + 1 : blocks.length;
  if (end <= 0) { end = blocks.length; o.until = null; }
  let start = o.from ? blocks.findIndex((b) => holds(b, o.from)) : -1;
  if (start === -1 || start >= end) start = back(blocks, end, DRAW);
  const total = blocks.slice(start, end).reduce((n, b) => n + weight(b), 0);
  if (total > DRAW_MAX) {
    if (o.follow || !isActive(agentById(o.id))) start = back(blocks, end, DRAW);
    else { end = forth(blocks, start, DRAW_MAX); o.until = blocks[end - 1] ? lastKey(blocks[end - 1]) : null; }
  } else if (total < DRAW && !o.until) start = back(blocks, end, DRAW); // room left: show what has been read since
  o.from = blocks[start] ? firstKey(blocks[start]) : null;
  return [start, end];
}

async function older() {
  const o = S.open;
  if (!o.blocks) return;
  pauseIfFollowing();
  let i = o.from ? o.blocks.findIndex((b) => holds(b, o.from)) : 0;
  if (i < 30 && o.prev) { await loadOlder(o); if (S.open !== o) return; compose(o); i = o.from ? o.blocks.findIndex((b) => holds(b, o.from)) : 0; }
  const start = back(o.blocks, Math.max(i, 0), STEP_BACK);
  if (!o.blocks[start]) return;
  o.from = firstKey(o.blocks[start]);
  const end = forth(o.blocks, start, DRAW_MAX - 1);
  o.until = end < o.blocks.length ? lastKey(o.blocks[end - 1]) : null;
  dirty('timeline');
}
function newer() {
  const o = S.open;
  const i = o.blocks.findIndex((b) => holds(b, o.until));
  if (i === -1) { o.until = null; dirty('timeline'); return; }
  const end = forth(o.blocks, i + 1, STEP_BACK);
  o.until = end < o.blocks.length ? lastKey(o.blocks[end - 1]) : null;
  o.from = firstKey(o.blocks[back(o.blocks, end, DRAW_MAX - 1)]);
  dirty('timeline');
}
function unfold(key) {
  const o = S.open;
  if (o.unfolded.has(key)) o.unfolded.delete(key); else o.unfolded.add(key);
  pauseIfFollowing();
  dirty('timeline');
}

/** Follow again from the newest step. */
export function followNow() {
  const o = S.open;
  if (!o) return;
  o.from = null; o.until = null; o.fresh = 0; o.fromStart = false;
  o.follow = isActive(agentById(o.id));
  dirty('timeline', 'agent');
  o.jump = 'end';
}
/** Go to one thing in the story: the final report, or what went wrong. */
export function goTo(item) {
  const o = S.open;
  if (!o || !item) return;
  o.follow = false; o.finished = false; o.fromStart = false;
  const i = o.blocks ? o.blocks.findIndex((b) => holds(b, item.key)) : -1;
  if (i >= 0) {
    const end = forth(o.blocks, i, STEP_BACK);
    o.until = end < o.blocks.length ? lastKey(o.blocks[end - 1]) : null;
    o.from = firstKey(o.blocks[back(o.blocks, i + 1, DRAW)]);
    const run = o.blocks[i];
    if (run.k === 'run') { o.unfolded.add(run.key); o.opened.add(item.key); }
  }
  o.jump = item.key;
  dirty('timeline', 'agent');
}
export function showReport() { if (S.open) goTo(S.open.report); }

/* ------------------------------------------------------------- composing */

export function compose(o) {
  const a = agentById(o.id);
  const active = isActive(a);
  const stamp = String(active);
  if (!o.items || o.stamp !== stamp) {
    o.items = buildItems(eventsOf(o), { main: Boolean(a && a.kind === 'main'), active, complete: !o.prev || o.head.length > 0, whole: !o.prev });
    o.report = a && a.kind === 'main' ? null : reportOf(o.items, a && a.status === 'completed');
    o.problem = a && a.status === 'failed' ? problemOf(o.items) : null;
    o.stamp = stamp;
  }
  const needle = needleNow();
  // in older logs the report is the text the agent ended with: it gets the same card
  o.blocks = layout(o.items, { show: S.show, only: S.only, needle, extra: o.hits }).map((b) => (o.report && b.key === o.report.key && b.k === 'text' ? { ...b, k: 'report' } : b));
  return o;
}
export function needleNow() { const q = S.stepQuery.trim().toLowerCase(); return q.length >= 2 ? q : ''; }
export function hitCount(o) {
  const needle = needleNow();
  return o.items ? o.items.filter((it) => it.k !== 'system' && passes(it, S.only) && matches(it, needle, o.hits)).length : 0;
}
function liveBlock(o, a) {
  const last = [...o.items].reverse().find((it) => it.k !== 'system');
  let nodes;
  let since = a.lastActivityAt || (last && last.ts) || now();
  if (a.status === 'stalled') nodes = [t('roster.nowSilent')];
  else if (last && last.k === 'step' && last.open) { nodes = sentence(last, cwd(), true); since = last.ts || since; } else nodes = activitySentence(last && last.k === 'think' ? { kind: 'thinking' } : last && last.k === 'prompt' ? { kind: 'thinking' } : { kind: 'tool_result' }, cwd());
  return { k: 'live', key: 'live', ts: since, mark: markOf(a), nodes, text: markOf(a) + nodes.map((x) => (typeof x === 'string' ? x : x.textContent)).join(''), since };
}

/* --------------------------------------------------------------- drawing */

export function drawTimeline() {
  const o = S.open;
  if (!ui) return;
  const clear = () => reconcile(ui.list, [], { key: (b) => b.key, sig: () => '', render: () => null });
  if (!o || o.state === 'error') { clear(); shownFor = null; return; }
  if (o.state !== 'ready') { if (shownFor !== o.id) clear(); return; }
  const a = agentById(o.id);
  const first = shownFor !== o.id;
  shownFor = o.id;
  if (first) setTop(0);
  const place = first || o.follow ? null : readPlace();
  compose(o);
  const active = isActive(a);
  const narrowed = Boolean(needleNow()) || S.only !== 'all';

  // the agent finished while it was open
  if (!active && !o.ended && a && groupOf(a) !== 'active' && markOf(a) !== 'idle') {
    if (a.status !== 'completed' || o.report) {
      o.ended = true;
      if (o.follow && o.report) { goTo(o.report); } else if (o.report) o.finished = true;
      o.follow = false;
      dirty('agent', 'facts');
    }
  } else if (active) o.ended = false;

  const [start, end] = windowOf(o, o.blocks);
  const tail = active && end === o.blocks.length;
  const rows = [];
  if (!narrowed) for (const b of o.blocks.slice(0, start)) if (b.k === 'system' || (b.k === 'prompt' && (b.role === 'task' || b.role === 'before'))) rows.push(b);
  if (start > rows.length || o.prev) rows.push({ k: 'older', key: 'older', busy: o.older && !narrowed, n: 0 });
  else if (o.dropped) rows.push({ k: 'dropped', key: 'dropped', n: o.dropped });
  rows.push(...o.blocks.slice(start, end));
  if (end < o.blocks.length) rows.push({ k: 'newer', key: 'newer', busy: false, n: 0 });
  else if (!narrowed && a) {
    if (active) rows.push(liveBlock(o, a));
    else if (['completed', 'failed', 'killed'].includes(markOf(a)) && a.endedAt) rows.push({ k: 'end', key: 'end', ts: a.endedAt, mark: markOf(a) });
  }

  const lastRun = tail ? [...rows].reverse().find((b) => b.k === 'run') : null;
  reconcile(ui.list, rows, { key: (b) => b.key, sig: (b) => blockSig(b, b === lastRun), render: (b) => drawBlock(b, act, b === lastRun) });
  ui.list.classList.toggle('tl--narrowed', narrowed);
  ui.empty.hidden = !(narrowed && !o.blocks.length && !o.older);

  const jump = o.jump;
  o.jump = null;
  if (jump === 'top') toTop();
  else if (jump && jump !== 'end' && toBlock(jump)) { /* there */ } else if (jump === 'end' || o.follow) toEnd();
  else if (o.place) { if (goToPlace(o.place) || !o.prev) o.place = null; } else goToPlace(place);
  if (S.stepQuery || highlighted) highlight(needleNow());
  tickTimeline();
}

/** Once a second: how long the newest step has been going. */
export function tickTimeline() {
  if (!ui || !S.open) return;
  for (const el of ui.list.querySelectorAll('.livenow__time')) {
    const since = Number(el.dataset.since);
    const ms = since ? now() - since : 0;
    const text = ms >= 3000 ? dur(ms) : '';
    if (el.textContent !== text) el.textContent = text;
  }
}

/* -------------------------------------------------------------- searching */

let highlighted = false;
// Marks hits without touching the DOM, where the browser can (all current ones).
function highlight(needle) {
  if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight !== 'function') return;
  CSS.highlights.delete('sc-hit');
  highlighted = Boolean(needle);
  if (!needle) return;
  const ranges = [];
  const boxes = new Set();
  const walk = document.createTreeWalker(ui.list, NodeFilter.SHOW_TEXT);
  while (ranges.length < 800) {
    const n = walk.nextNode();
    if (!n) break;
    const text = n.data.toLowerCase();
    if (text.length !== n.data.length) continue;
    for (let i = text.indexOf(needle); i !== -1 && ranges.length < 800; i = text.indexOf(needle, i + needle.length)) {
      const r = new Range();
      r.setStart(n, i); r.setEnd(n, i + needle.length);
      ranges.push(r);
      const pre = n.parentElement && n.parentElement.closest('pre');
      if (pre && !boxes.has(pre)) { boxes.add(pre); const at = r.getBoundingClientRect(); const box = pre.getBoundingClientRect(); if (at.top > box.bottom - 20) pre.scrollTop += at.top - box.top - 40; }
    }
  }
  if (ranges.length) CSS.highlights.set('sc-hit', new Highlight(...ranges));
}

let before = null; // where the reader was when the search began
let asked = 0;
export function setStepQuery(q) {
  const o = S.open;
  const had = needleNow();
  if (!had && q.trim().length >= 2 && o) { before = { id: o.id, place: readPlace(), opened: new Set(o.opened), follow: o.follow }; o.follow = false; }
  S.stepQuery = q;
  const needle = needleNow();
  if (!o || needle === had) { dirty('agent'); return; }
  o.hits = null;
  o.from = null; o.until = null;
  if (!needle) {
    if (before && before.id === o.id) { o.opened = before.opened; o.place = before.place; o.follow = before.follow && isActive(agentById(o.id)); }
    before = null;
    compose(o);
    if (o.place) { const i = o.blocks.findIndex((b) => holds(b, o.place.key) || b.key === o.place.key); if (i > 0) o.from = firstKey(o.blocks[Math.max(0, i - 20)]); }
    dirty('timeline', 'agent');
    return;
  }
  openHits(o, needle);
  o.jump = 'top';
  dirty('timeline', 'agent');
  const mine = ++asked;
  fillOlder(o, () => S.open === o && needleNow() && loadedEvents(o) < 20000).then(() => { if (S.open === o && mine === asked && needleNow()) { compose(o); openHits(o, needleNow()); dirty('timeline', 'agent'); } });
  // long outputs are shortened in the list: the source searches the whole text
  if (S.source.caps && S.source.caps.search) {
    S.source.search(q.trim(), { sessionId: o.id.split('.')[0], limit: 200 }).then((r) => {
      if (S.open !== o || mine !== asked) return;
      const ids = (r.hits || []).filter((x) => x.agentId === o.id).map((x) => x.eventId);
      if (ids.length) { o.hits = new Set(ids); dirty('timeline', 'agent'); }
    }).catch(() => {});
  }
}
/** A hit inside a folded step opens it (the first ones; the rest still show as rows). */
function openHits(o, needle) {
  if (!o.items) compose(o);
  let n = 0;
  if (before && before.id === o.id) o.opened = new Set(before.opened);
  for (const it of [...o.items].reverse()) {
    if (it.k !== 'step' || n >= 12 || !matches(it, needle, o.hits)) continue;
    const line = sentence(it, cwd(), false).map((x) => (typeof x === 'string' ? x : x.textContent)).join('').toLowerCase();
    if (!line.includes(needle)) { o.opened.add(it.key); n++; }
  }
}
export function searchSummary(o) { return tn('agent.searchHits', hitCount(o)); }
