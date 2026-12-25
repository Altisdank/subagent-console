// The one state object of the page, the remembered choices, and the redraw scheduler.
export const S = {
  phase: 'boot', // boot | start | error | ready
  problem: null, // { code } for the start and error screens
  source: null,
  tree: null,
  sessions: new Map(), // id -> session (with .project)
  sessionId: null,
  agentId: null,
  mode: 'list', // list | terrarium
  view: 'list', // which column a phone shows: list | agent
  conn: { state: 'live', retryAt: 0 },
  filter: 'all',
  agentQuery: '',
  showInternal: false,
  flows: new Map(), // runId -> opened by hand?
  more: new Map(), // section -> how many rows
  open: null, // the opened agent, see newOpen()
  show: { tools: true, thoughts: true, system: true }, // what the steps of every agent show
  only: 'all', // all | errors
  stepQuery: '',
  why: false,
  noteClosed: false,
  table: false,
  popup: null, // legend | picker
  outcomes: new Map(), // agent id -> first sentence of its report
};

export function newOpen(id) {
  return {
    id, state: 'loading', error: null,
    pages: [], seen: new Set(), head: [], prev: null, next: null, total: 0,
    follow: null, // null until the log is read: then on for an agent that works
    fresh: 0, ended: false, older: false,
    expand: false, // everything unfolded
    fromStart: false, // a finished agent: begin at its first step
    opened: new Set(), closed: new Set(), unfolded: new Set(), wide: new Set(), full: new Map(), pictures: new Map(),
    from: null, until: null, // the drawn window, as block keys (null = open ended)
    place: null, items: null, blocks: null, hits: null,
  };
}

/** Times are measured against the moment a saved copy was made, not against today. */
export function now() { return S.source && S.source.savedAt ? S.source.savedAt : Date.now(); }
export function isLive() { return Boolean(S.source && S.source.live); }
export function session() { return S.sessions.get(S.sessionId) || null; }
export function agentById(id) {
  const s = session();
  if (!s || !id) return null;
  if (s.main && s.main.id === id) return s.main;
  return (s.agents || []).find((a) => a.id === id) || null;
}
export function cwd() { const s = session(); return s && s.project && /^(~?[\\/]|[A-Za-z]:)/.test(s.project.label || '') ? s.project.label : ''; }

const phoneQuery = typeof matchMedia === 'function' ? matchMedia('(max-width: 719px)') : null;
export function isPhone() { return Boolean(phoneQuery && phoneQuery.matches); }

/* --------------------------------------------------- remembered choices */

export const prefs = {
  get(k) { try { return localStorage.getItem('sc-' + k); } catch { return null; } },
  set(k, v) { try { if (v === null) localStorage.removeItem('sc-' + k); else localStorage.setItem('sc-' + k, v); } catch { /* fine without it */ } },
};
export const tab = {
  get(k) { try { return JSON.parse(sessionStorage.getItem('sc-' + k)); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem('sc-' + k, JSON.stringify(v)); } catch { /* fine without it */ } },
};

/* ------------------------------------------------------------- redrawing */

const painters = {};
const ORDER = ['chrome', 'screens', 'roster', 'agent', 'timeline', 'facts', 'terrarium', 'popups'];
let dirtySet = new Set();
let queued = false;
let heldUntil = 0;

export function painter(name, fn) { painters[name] = fn; }
/** Mark parts of the page for redrawing; many calls in one frame become one redraw. */
export function dirty(...names) {
  for (const n of names) dirtySet.add(n);
  if (queued) return;
  queued = true;
  const run = () => { if (queued) { if (Date.now() < heldUntil) setTimeout(run, 40); else flush(); } };
  if (document.hidden) setTimeout(run, 200);
  else { requestAnimationFrame(run); setTimeout(run, 300); }
}
export function hold(ms) { heldUntil = Date.now() + ms; }
export function flush() {
  queued = false;
  const set = dirtySet;
  dirtySet = new Set();
  for (const n of ORDER) if (set.has(n) && painters[n]) painters[n]();
}
export function dirtyAll() { dirty(...ORDER); }
