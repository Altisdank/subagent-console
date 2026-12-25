// Everything that talks to the source: the tree, one conversation, one agent's events, live updates.
import { S, dirty, newOpen, session, agentById, isLive } from './store.mjs';
import { firstSentence } from './format.mjs';
import { groupOf, isActive, markOf } from './status.mjs';

const FIRST_PAGE = 200;
const OLDER_PAGE = 400;
const FILL_BELOW = 1500; // logs up to this many rows are read whole in the background
const PAGE_EVENTS = 600;
const KEEP_EVENTS = 6000; // while following, older pages are let go beyond this

export function codeOf(e) { return (e && e.code) || 'generic'; }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------- the tree */

// What the live stream says while a list is on its way is newer than that list.
const waiting = new Set(); // one Map per list being read: agent id -> agent
function listen() {
  const heard = new Map();
  waiting.add(heard);
  return {
    end() { waiting.delete(heard); },
    merge(s) {
      const newer = (a) => { const b = a && heard.get(a.id); return b && (b.rev || 0) >= (a.rev || 0) ? b : a; };
      if (s.main) s.main = newer(s.main);
      if (!s.agents) return;
      const known = new Set(s.agents.map((a) => a.id));
      s.agents = s.agents.map(newer).concat([...heard.values()].filter((a) => a.sessionId === s.id && a.kind !== 'main' && !known.has(a.id)));
    },
  };
}

let treeTimer = 0;
let afterTree = null;
export function onTree(fn) { afterTree = fn; }
export async function loadTree() {
  const live = listen();
  let tree;
  try { tree = await S.source.tree(); } finally { live.end(); }
  const old = S.sessions;
  S.tree = tree;
  S.sessions = new Map();
  for (const p of tree.projects || []) for (const s of p.sessions || []) {
    s.project = p;
    live.merge(s);
    const before = old.get(s.id);
    if (!s.agents && before && before.agents && before.lastActivityAt === s.lastActivityAt) { s.agents = before.agents; s.workflows = before.workflows; }
    S.sessions.set(s.id, s);
  }
  const s = session();
  if (s && !s.agents) await fillSession(s.id);
  dirty('chrome', 'roster', 'agent', 'facts', 'popups');
  if (afterTree) afterTree();
}
export function reloadTreeSoon() {
  if (treeTimer) return;
  treeTimer = setTimeout(async () => { treeTimer = 0; try { await loadTree(); } catch { /* the next change tries again */ } }, 700);
}
export async function fillSession(id) {
  const s = S.sessions.get(id);
  if (!s) return;
  const live = listen();
  let r;
  try { r = await S.source.session(id); } finally { live.end(); }
  const got = r && r.session ? r.session : r;
  if (!got || !got.agents) return;
  live.merge(got);
  Object.assign(S.sessions.get(id) || s, got, { project: s.project }); // the tree may have been read again meanwhile
  dirty('chrome', 'roster', 'agent', 'facts', 'popups');
}

export function realAgents(s) { return (s && s.agents ? s.agents : []).filter((a) => !a.internal); }
export function agentCount(s) { return s.agents ? realAgents(s).length : (s.counts && s.counts.agents) || 0; }
const countOf = (s, marks) => (s.agents ? realAgents(s).filter((a) => marks.includes(markOf(a))).length : (s.counts && s.counts.running) || 0);
/** Working as far as anyone can see. Quiet ones have their own word and are counted apart. */
export function runningCount(s) { return countOf(s, ['running']); }
export function busyCount(s) { return countOf(s, ['running', 'quiet']); }

export function sessionsByAge() { return [...S.sessions.values()].sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0)); }
/** The conversation to open first: the newest one that has subagents, else simply the newest. */
export function newestSession() {
  const all = sessionsByAge();
  return all.find((s) => agentCount(s) > 0) || all[0] || null;
}
/** A newer conversation got subagents while an older, finished one is open: offer it, never switch by itself. */
export function newerSession() {
  const cur = session();
  const top = isLive() ? newestSession() : null;
  return cur && top && top.id !== cur.id && runningCount(top) > 0 && busyCount(cur) === 0 ? top : null;
}
/** An open conversation without subagents holds nothing to read: the newer one that has them takes its place. */
export function nextSession() {
  const cur = session();
  const top = isLive() ? newestSession() : null;
  return cur && top && top.id !== cur.id && agentCount(cur) === 0 && agentCount(top) > 0 && (top.lastActivityAt || 0) > (cur.lastActivityAt || 0) ? top : null;
}
/** The agent to open first on a wide screen: one that works right now, else the last one that finished. */
export function firstAgent(s) {
  const list = realAgents(s);
  const by = (f, key) => list.filter(f).sort((a, b) => (b[key] || 0) - (a[key] || 0))[0];
  return by((a) => markOf(a) === 'running', 'lastActivityAt') || by((a) => groupOf(a) === 'active', 'lastActivityAt') || by((a) => a.status === 'completed', 'endedAt') || by(() => true, 'lastActivityAt') || s.main || null;
}

/* --------------------------------------------------------------- one agent */

function take(o, events) {
  const fresh = [];
  for (const e of events) if (!o.seen.has(e.id)) { o.seen.add(e.id); fresh.push(e); }
  return fresh;
}
export function eventsOf(o) {
  const out = o.pages.flatMap((p) => p.events);
  if (!o.prev || !o.head.length) return out;
  return o.head.filter((e) => !o.seen.has(e.id)).concat(out);
}
export function loadedEvents(o) { return o.pages.reduce((n, p) => n + p.events.length, 0); }

let ticket = 0;
export async function openAgent(id, keep) {
  const mine = ++ticket;
  const o = keep || newOpen(id);
  if (!keep) S.open = o;
  o.state = 'loading';
  dirty('roster', 'agent', 'timeline', 'facts');
  let page;
  try {
    page = await S.source.events(id, { tail: FIRST_PAGE });
  } catch (e) {
    if (mine !== ticket) return;
    o.state = 'error';
    o.error = codeOf(e);
    dirty('agent', 'timeline', 'facts');
    subscribe(null, null);
    return;
  }
  if (mine !== ticket) return;
  o.pages = []; o.seen = new Set(); o.head = []; o.items = null;
  o.pages.push({ from: page.prev || page.from || null, events: take(o, page.events || []) });
  o.prev = page.prev || null;
  o.next = page.next || null;
  o.total = page.totalRows || 0;
  o.dropped = page.dropped || 0;
  o.state = 'ready';
  if (page.agent) patchAgent(page.agent);
  const a = agentById(id);
  if (!keep) o.ended = !isActive(a);
  if (o.follow === null || !isActive(a)) o.follow = isActive(a);
  if (!keep) o.fromStart = !o.follow;
  dirty('roster', 'agent', 'timeline', 'facts');
  subscribe(id, o.next);
  if (o.prev) {
    // the task sits at the top of the log, far above the newest rows
    try {
      const head = await S.source.events(id, { limit: 60 });
      if (S.open !== o) return;
      const first = (head.events || []).findIndex((e) => e.kind === 'thinking' || e.kind === 'text' || e.kind === 'tool_call' || e.kind === 'report');
      o.head = (head.events || []).slice(0, first === -1 ? undefined : first).filter((e) => e.kind === 'prompt' || e.kind === 'system' || e.kind === 'meta');
      o.items = null;
      dirty('timeline');
    } catch { /* the task shows when the older steps are read */ }
    if (o.total && o.total <= FILL_BELOW) await fillOlder(o, () => S.open === o && loadedEvents(o) < 20000);
  }
}

/** Read one older page into memory. Nothing on screen moves. */
export async function loadOlder(o, rows) {
  if (!o.prev || o.older || o.state !== 'ready') return false;
  o.older = true;
  dirty('timeline');
  try {
    const page = await S.source.events(o.id, { before: o.prev, limit: rows || OLDER_PAGE });
    if (S.open !== o) return false;
    if (page.reset) { o.older = false; reopen(); return false; }
    o.pages.unshift({ from: page.prev || null, events: take(o, page.events || []) });
    o.prev = page.prev || null;
    o.dropped = page.dropped || o.dropped;
    o.items = null;
    return true;
  } catch { return false; } finally { o.older = false; dirty('timeline', 'facts', 'agent'); }
}
let filling = null;
export async function fillOlder(o, go) {
  if (filling === o) return;
  filling = o;
  try {
    while (o.prev && go()) {
      if (!(await loadOlder(o))) break;
      await wait(30);
    }
  } finally { if (filling === o) filling = null; }
}

export function reopen() { if (S.open) openAgent(S.open.id, S.open); }

function append(o, events, next) {
  const fresh = take(o, events);
  if (next) o.next = next;
  if (!fresh.length) return;
  let page = o.pages[o.pages.length - 1];
  if (!page || page.events.length > PAGE_EVENTS) { page = { from: null, events: [] }; o.pages.push(page); }
  page.events.push(...fresh);
  o.total += fresh.length;
  if (!o.follow) o.fresh += fresh.filter((e) => e.kind === 'tool_call' || e.kind === 'text' || e.kind === 'report' || (e.kind === 'thinking' && e.text)).length;
  if (o.follow && loadedEvents(o) > KEEP_EVENTS && o.pages.length > 2 && o.pages[1].from) {
    for (const e of o.pages[0].events) o.seen.delete(e.id);
    o.pages.shift();
    o.prev = o.pages[0].from;
  }
  o.items = null;
  dirty('timeline', 'facts', 'agent');
}

/* ------------------------------------------------------------ live updates */

export function patchAgent(a) {
  for (const heard of waiting) heard.set(a.id, a);
  const s = S.sessions.get(a.sessionId);
  if (!s) { reloadTreeSoon(); return; }
  if (a.kind === 'main') s.main = a;
  else {
    const firstOne = s.id !== S.sessionId && !a.internal && agentCount(s) === 0; // the open conversation may have to give way
    if (!s.agents) { if (s.id === S.sessionId || firstOne) reloadTreeSoon(); return; }
    const i = s.agents.findIndex((x) => x.id === a.id);
    if (i >= 0) s.agents[i] = a;
    else {
      s.agents.push(a);
      if (a.workflow || firstOne) reloadTreeSoon(); // the run's name and agent list come with the tree
    }
  }
  if ((a.lastActivityAt || 0) > (s.lastActivityAt || 0)) s.lastActivityAt = a.lastActivityAt;
}

/** Forget everything of the old source before a new one takes over. */
export function dropSource() {
  if (stop) stop();
  stop = null; subject = null; ticket++;
  if (S.source && S.source.close) S.source.close();
  S.source = null; S.tree = null; S.sessions = new Map(); S.open = null; S.sessionId = null; S.agentId = null;
}

let stop = null;
let subject = null;
function subscribe(agentId, from) {
  if (!S.source || !S.source.subscribe) return;
  const before = stop;
  const mine = {};
  subject = mine;
  let off = null;
  try { off = S.source.subscribe({ agentId, from }, (m) => { if (subject === mine) handle(m); }); } catch { off = null; }
  stop = typeof off === 'function' ? off : null;
  if (before) before();
}
export function subscribeTree() { if (isLive() && !stop) subscribe(null, null); }

function handle(m) {
  const o = S.open;
  switch (m.type) {
    case 'agent':
      patchAgent(m.agent);
      if (m.agent.sessionId === S.sessionId) dirty('chrome', 'roster');
      if (o && m.agent.id === o.id) dirty('agent', 'timeline', 'facts');
      break;
    case 'removed': {
      const s = S.sessions.get(m.sessionId || String(m.id).split('.')[0]);
      if (s && s.agents) s.agents = s.agents.filter((a) => a.id !== m.id);
      if (o && o.id === m.id) { o.state = 'error'; o.error = 'not-found'; dirty('agent', 'timeline', 'facts'); }
      dirty('roster');
      reloadTreeSoon(); // with its last file the whole conversation is gone
      break;
    }
    case 'append': if (o && o.id === m.id && o.state === 'ready') append(o, m.events || [], m.next); break;
    case 'reset': if (o && o.id === m.id) reopen(); break;
    case 'tree': reloadTreeSoon(); break;
    case 'connection': {
      const was = S.conn.state;
      S.conn = { state: m.state, retryAt: m.retryInMs ? Date.now() + m.retryInMs : 0, since: m.state === 'live' ? 0 : S.conn.since || Date.now() };
      if (m.state === 'live' && was === 'offline') reloadTreeSoon();
      dirty('chrome');
      break;
    }
    default: break;
  }
}

/* ------------------------------------------- what the finished ones said */

const asked = new Set();
let asking = false;
/** Read the first sentence of the final report for finished agents in the list, one at a time. */
export async function learnOutcomes(agents) {
  if (asking) return;
  asking = true;
  try {
    for (const a of agents) {
      if (S.outcomes.has(a.id) || asked.has(a.id) || a.outcome || (a.bytes || 0) > 3e7) continue;
      if (a.status !== 'completed' && a.status !== 'failed') continue;
      if (!S.source || S.sessionId !== a.sessionId) break;
      asked.add(a.id);
      try {
        const r = await S.source.events(a.id, { tail: 6 });
        const line = outcomeFrom(r.events || [], a.status);
        if (line) { S.outcomes.set(a.id, line); dirty('roster'); }
      } catch { /* the time it finished is shown instead */ }
      await wait(15);
    }
  } finally { asking = false; }
}
function outcomeFrom(events, status) {
  const back = [...events].reverse();
  const e = back.find((x) => (status === 'failed' ? x.kind === 'error' : x.kind === 'report')) || back.find((x) => x.kind === 'report') || back.find((x) => x.kind === 'text');
  if (!e) return '';
  let text = e.text || '';
  if (e.structured || /^\s*[{[]/.test(text)) text = structuredSummary(e.structured || text);
  return firstSentence(text);
}
/** A structured answer has no prose of its own: use its first readable sentence. */
export function structuredSummary(v) {
  let o = v;
  if (typeof v === 'string') { try { o = JSON.parse(v); } catch { return ''; } }
  let best = '';
  const walk = (x, d) => {
    if (best || d > 3) return;
    if (typeof x === 'string') { if (x.length > 25 && /\s/.test(x)) best = x; } else if (x && typeof x === 'object') for (const y of Object.values(x)) walk(y, d + 1);
  };
  walk(o, 0);
  return best;
}
