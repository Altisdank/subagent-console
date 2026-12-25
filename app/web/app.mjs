// Subagent Console for Claude - the page. It only reads, and only through a data source
// (web/sources): the local server, a folder dropped on the page, or data saved inside the page.
import { pickSource } from './sources/pick.mjs';
import { canReadDrops, folderSourceFromDrop, folderSourceFromInput } from './sources/folder.mjs';
import { h } from './ui/dom.mjs';
import { setCopy, t } from './ui/i18n.mjs';
import { S, agentById, dirty, dirtyAll, hold, isPhone, painter, prefs, session, tab } from './ui/store.mjs';
import { codeOf, dropSource, fillSession, firstAgent, loadTree, newestSession, nextSession, onTree, openAgent, subscribeTree } from './ui/data.mjs';
import { mountRoster, drawRoster, tickRoster, moveFocus, focusSelected, rosterScroller, focusAgentSearch, clearAgentSearch } from './ui/roster.mjs';
import { mountAgent, drawAgent, tickAgent, focusSearch, clearSearch, toggleFailed } from './ui/agentview.mjs';
import { drawTimeline, readPlace, tickTimeline, toTop } from './ui/timeline.mjs';
import { mountFacts, drawFacts, tickFacts } from './ui/facts.mjs';
import { mountTerrarium, drawTerrarium, tickTerrarium } from './ui/terrarium.mjs';
import { mountPicker, drawPicker } from './ui/picker.mjs';
import { mountChrome, drawChrome, drawPopups, drawScreens, tickChrome, closePopup } from './ui/chrome.mjs';
import { readRoute, writeRoute } from './ui/route.mjs';

const el = {};

/* ------------------------------------------------------------- navigation */

function setView(view) { S.view = view; document.body.dataset.view = view; }
function setMode(mode) { S.mode = mode; prefs.set('mode', mode === 'terrarium' ? mode : null); dirtyAll(); }

function go(agentId, opts) {
  const o = opts || {};
  if (!agentById(agentId)) return;
  if (S.agentId !== agentId || !S.open) {
    clearSearch();
    S.agentId = agentId;
    S.only = 'all';
    const list = isPhone() ? rosterScroller().scrollTop : 0;
    openAgent(agentId);
    if (o.place && S.open) Object.assign(S.open, { place: o.place, follow: false, opened: new Set(o.opened || []) });
    if (isPhone()) S.listTop = list;
  } else if (isPhone() && S.view === 'list') S.listTop = rosterScroller().scrollTop;
  S.phoneView = isPhone();
  if (!o.stay) setView('agent');
  if (!o.quiet) writeRoute(o.replace);
  dirty('roster', 'agent', 'timeline', 'facts');
}
function back() {
  closePopup();
  clearSearch();
  setView('list');
  S.phoneView = isPhone();
  writeRoute();
  requestAnimationFrame(() => { rosterScroller().scrollTop = S.listTop || 0; focusSelected(); });
}
let auto = null; // the conversation the page opened by itself. The page never leaves one that somebody chose, by click or by address
function choose(id) { auto = null; pick(id); }
function read(id) { auto = null; go(id); }
async function pick(sessionId, opts) {
  const o = opts || {};
  S.popup = null;
  const same = S.sessionId === sessionId;
  S.sessionId = sessionId;
  if (!same) { S.agentId = null; S.open = null; S.filter = 'all'; S.more.clear(); S.showInternal = false; clearAgentSearch(); }
  dirtyAll();
  const s = session();
  // asking for the conversation also makes a folder source read its logs to the end
  const filled = s && !same ? fillSession(sessionId) : null;
  if (filled) filled.catch(() => {});
  if (s && !s.agents) { try { await (filled || fillSession(sessionId)); } catch { s.agents = []; } if (S.sessionId !== sessionId) return; }
  if (o.agentId && agentById(o.agentId)) { go(o.agentId, o); return; }
  if (same && S.agentId) return;
  const first = firstAgent(session());
  if (first && !isPhone()) go(first.id, { ...o, replace: o.replace !== undefined ? o.replace : false });
  else { setView('list'); S.phoneView = isPhone(); if (!o.quiet) writeRoute(o.replace); rosterScroller().scrollTop = 0; }
}
function route() {
  const r = readRoute();
  if (!r) return;
  auto = null;
  if (r.agentId && r.sessionId === S.sessionId && agentById(r.agentId)) go(r.agentId, { quiet: true });
  else if (!r.agentId && r.sessionId === S.sessionId) { setView('list'); dirty('roster'); } else pick(r.sessionId, { agentId: r.agentId, quiet: true });
}

/* ---------------------------------------------------- the reader's place */

function snapshot() {
  const o = S.open;
  const p = o && o.state === 'ready' ? readPlace() : null;
  return { v: 1, sessionId: S.sessionId, auto: S.sessionId === auto, agentId: S.agentId, view: S.view, place: p ? { key: p.key, top: p.top } : null, follow: Boolean(o && o.follow && !o.ended), opened: o ? [...o.opened].slice(0, 200) : [] };
}
function keepPlace() { if (S.phase === 'ready') tab.set('place', snapshot()); }

/* ---------------------------------------------------------------- source */

let saved = null; // what to come back to after a reload
async function start(source) {
  S.source = source;
  S.phase = 'boot';
  S.reading = source.kind === 'folder';
  dirty('chrome', 'screens');
  try { await loadTree(); } catch (e) {
    S.problem = codeOf(e);
    if (source.kind === 'folder') { dropSource(); S.phase = 'start'; } else S.phase = 'error';
    dirtyAll();
    return;
  }
  settle();
}
function settle() {
  if (S.phase === 'ready' && S.sessions.has(S.sessionId)) {
    const next = S.sessionId === auto && !S.popup ? nextSession() : null;
    if (next) { auto = next.id; pick(next.id, { replace: true }); return; }
    if (!S.agentId && !isPhone()) { const a = firstAgent(session()); if (a) go(a.id, { replace: true }); }
    return;
  }
  const s = newestSession();
  if (!s) {
    if (S.source.kind === 'folder') { S.problem = 'no-logs'; dropSource(); S.phase = 'start'; } else { S.phase = 'empty'; subscribeTree(); }
    dirtyAll();
    return;
  }
  S.phase = 'ready';
  S.problem = null;
  S.sessionId = null;
  const r = readRoute();
  const mem = saved && S.sessions.has(saved.sessionId) ? saved : null;
  saved = null;
  auto = mem ? (mem.auto ? mem.sessionId : null) : r ? null : s.id;
  if (r && (!mem || r.agentId !== mem.agentId)) pick(r.sessionId, { agentId: r.agentId, replace: true });
  else if (mem) pick(mem.sessionId, { agentId: mem.agentId, place: mem.follow ? null : mem.place, opened: mem.opened, stay: isPhone() && mem.view === 'list', replace: true });
  else pick(s.id, { replace: true });
  subscribeTree();
}
async function boot() {
  S.phase = 'boot';
  S.problem = null;
  dirtyAll();
  let source = null;
  try { source = await pickSource(document); } catch (e) { S.phase = 'error'; S.problem = codeOf(e); dirtyAll(); return; }
  if (!source) { S.phase = 'start'; dirtyAll(); return; }
  await start(source);
}
async function takeFolder(promise) {
  if (S.source) saved = snapshot(); // read again: come back to the same place
  S.phase = 'boot'; S.reading = true; S.problem = null;
  dirtyAll();
  let source;
  try { source = await promise; } catch (e) { S.phase = 'start'; S.problem = codeOf(e) === 'generic' ? 'no-logs' : codeOf(e); dirtyAll(); return; }
  if (S.source) dropSource();
  await start(source);
}

function listenForFolders() {
  let depth = 0;
  const wants = (e) => S.phase === 'start' && e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const mark = (on) => { document.body.classList.toggle('is-dropping', on); };
  addEventListener('dragenter', (e) => { if (wants(e)) { e.preventDefault(); depth++; mark(true); } });
  addEventListener('dragover', (e) => { if (wants(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  addEventListener('dragleave', (e) => { if (wants(e) && --depth <= 0) { depth = 0; mark(false); } });
  addEventListener('drop', (e) => {
    if (!wants(e)) return;
    e.preventDefault();
    depth = 0;
    mark(false);
    if (!canReadDrops()) { S.problem = 'no-drop'; dirty('screens'); return; }
    takeFolder(folderSourceFromDrop(e.dataTransfer)); // must be read before this event ends
  });
}

/* -------------------------------------------------------------- keyboard */

function keys(e) {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
  const at = e.target;
  const typing = at.closest && at.closest('input, textarea, select');
  if (e.key === 'Escape') {
    if (closePopup()) return;
    if (at.id === 'agent-search' && clearAgentSearch()) return;
    if (clearSearch()) { if (typing) at.blur(); return; }
    if (typing) { at.blur(); return; }
    if (isPhone() && S.view === 'agent') back(); else if (!isPhone()) focusSelected();
    return;
  }
  if (S.phase !== 'ready' || S.mode === 'terrarium') return;
  const inRoster = el.roster.contains(at);
  if (typing) {
    if (at.id === 'agent-search' && e.key === 'ArrowDown') { e.preventDefault(); moveFocus(1); }
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    if ((inRoster || S.view === 'list') && focusAgentSearch()) return;
    focusSearch();
    return;
  }
  if (S.popup) return;
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (inRoster || at === document.body)) { e.preventDefault(); moveFocus(e.key === 'ArrowDown' ? 1 : -1); }
}

/* ------------------------------------------------------------------ page */

function build() {
  document.body.replaceChildren(...[...document.body.children].filter((x) => x.tagName === 'SCRIPT'));
  el.app = h('div', { class: 'app' });
  document.body.prepend(el.app);
  const parts = mountChrome(el.app, { mode: setMode, home: () => { if (isPhone()) { if (S.view === 'agent') back(); } else focusSelected(); }, retry: () => { loadTree().catch(() => {}); if (S.open) openAgent(S.open.id, S.open); }, reboot: () => { dropSource(); boot(); }, files: (list) => takeFolder(folderSourceFromInput(list)) });
  el.roster = h('nav', { class: 'roster', id: 'roster' });
  el.agent = h('main', { class: 'agent', id: 'agent' });
  el.facts = h('aside', { class: 'facts', id: 'facts' });
  el.panes = h('div', { class: 'panes' }, el.roster, el.agent, el.facts);
  el.terrarium = h('div', { class: 'terrarium', role: 'region' });
  el.app.append(el.panes, el.terrarium, parts.start);
  mountTerrarium(el.terrarium, { go: read, steps: () => { setMode('list'); setView('agent'); } });
  mountRoster(el.roster, { go: read, legend: () => { S.popup = S.popup === 'legend' ? null : 'legend'; dirty('popups', 'roster'); }, pick: choose });
  mountAgent(el.agent, { go: read, back });
  mountFacts(el.facts, { go: read, top: toTop, failed: toggleFailed });
  mountPicker(parts.picker, { pick: choose, closed: () => { const b = document.getElementById('session-btn'); if (b) b.focus({ preventScroll: true }); } });

  painter('chrome', () => { drawChrome(); el.roster.setAttribute('aria-label', t('a11y.roster')); el.facts.setAttribute('aria-label', t('a11y.facts')); el.panes.hidden = S.phase !== 'ready' || S.mode === 'terrarium'; el.terrarium.hidden = S.phase !== 'ready' || S.mode !== 'terrarium'; });
  painter('screens', drawScreens);
  // the columns of the list are not drawn while the terrarium is open: whatever is new there is news for the terrarium
  const ready = (fn) => () => { if (S.phase !== 'ready') return; if (S.mode === 'terrarium') dirty('terrarium'); else fn(); };
  painter('roster', ready(drawRoster));
  painter('agent', ready(drawAgent));
  painter('timeline', ready(drawTimeline));
  painter('facts', ready(drawFacts));
  painter('terrarium', () => { if (S.phase === 'ready' && S.mode === 'terrarium') drawTerrarium(); });
  painter('popups', () => { drawPopups(); drawPicker(); });

  setView('list');
  onTree(() => { if (S.phase === 'ready' || S.phase === 'empty') settle(); });
  // a redraw between press and release takes the pressed thing away, and the click with it; a second at most
  addEventListener('pointerdown', () => hold(1000), true);
  addEventListener('pointerup', () => hold(30), true);
  addEventListener('keydown', keys);
  addEventListener('popstate', route);
  addEventListener('hashchange', route);
  addEventListener('pagehide', keepPlace);
  document.addEventListener('visibilitychange', () => { if (document.hidden) keepPlace(); else dirtyAll(); });
  listenForFolders();
  matchMedia('(max-width: 719px)').addEventListener('change', dirtyAll);
  setInterval(() => { if (document.hidden) return; tickChrome(); if (S.phase !== 'ready') return; if (S.mode === 'terrarium') tickTerrarium(); else { tickRoster(); tickAgent(); tickTimeline(); tickFacts(); } }, 1000);
}

async function readCopy() {
  const inside = document.getElementById('sc-copy'); // put there when the page is one single file
  if (inside) return JSON.parse(inside.textContent);
  const r = await fetch('./copy.json');
  return r.json();
}

async function main(state) {
  if (prefs.get('look') === 'light') document.documentElement.dataset.look = 'light'; // dark unless the person picked light
  setCopy(await readCopy());
  for (const k of (prefs.get('hide') || '').split(' ')) if (k in S.show) S.show[k] = false;
  if (prefs.get('mode') === 'terrarium') S.mode = 'terrarium';
  S.noteClosed = prefs.get('note') === '1';
  saved = state && state.v === 1 ? state : tab.get('place');
  build();
  boot();
}

// On claude.ai a new version of the page reloads it; its "hot" store hands the reader's place over.
const hot = typeof window !== 'undefined' && window.claude && window.claude.hot;
let begun = false;
const begin = (state) => { if (!begun) { begun = true; main(state).catch((e) => { console.error(e); }); } };
try { if (hot && hot.snapshot) hot.snapshot(snapshot); } catch { /* only a comfort */ }
if (hot && hot.ready) { try { hot.ready(begin); } catch { begin(null); } setTimeout(() => begin(null), 1500); } else begin((hot && hot.data) || null);
