// Prototype page: proves the data path end to end (tree -> events -> live stream) with the shared
// core module, under the server's strict CSP. NOT the real UI. Rule zero: transcript text only ever
// reaches the DOM through textContent / createTextNode.
import { KINDS, CORE_VERSION, normalizeJsonl } from './core/normalize.mjs';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const snapshotEl = document.getElementById('sc-data');
const SNAP = snapshotEl ? JSON.parse(snapshotEl.textContent) : null;
const state = { tree: null, open: null, cursor: null, es: null, count: 0 };
window.__sc = state; // for the tests

function label(e) {
  switch (e.kind) {
    case 'thinking': return e.hidden ? '(thought for ' + Math.round((e.durationMs || 0) / 100) / 10 + ' s - text not stored)' : e.text;
    case 'tool_call': return e.tool + ': ' + (e.summary || '');
    case 'tool_result': return (e.ok ? '' : 'ERROR ') + e.text.slice(0, 600) + (e.truncated ? ' …' : '');
    case 'system': return (e.name || e.subtype) + (e.bytes ? ' (' + Math.round(e.bytes / 1024) + ' kB)' : '');
    default: return e.text || '';
  }
}
function addEvents(events) {
  const box = $('events');
  const frag = document.createDocumentFragment();
  for (const e of events) {
    const d = el('div', 'ev ' + (KINDS.includes(e.kind) ? e.kind : 'meta'));
    d.dataset.id = e.id;
    d.append(el('div', 'k', e.kind + (e.ts ? ' · ' + new Date(e.ts).toLocaleTimeString() : '')), document.createTextNode(label(e)));
    frag.append(d);
    state.count++;
  }
  box.append(frag);
  $('status').textContent = state.count + ' events · core v' + CORE_VERSION;
}
function renderTree() {
  const nav = $('tree');
  nav.replaceChildren();
  for (const p of state.tree.projects) for (const s of p.sessions) {
    nav.append(el('h2', null, s.title.slice(0, 60)));
    for (const a of [s.main, ...(s.agents || [])].filter(Boolean)) {
      const b = el('button', null, (a.kind === 'main' ? '★ ' : '') + a.description + ' — ' + a.status + (a.toolCalls != null ? ' · ' + a.toolCalls + ' calls' : ''));
      b.dataset.id = a.id;
      if (a.id === state.open) b.setAttribute('aria-current', 'true');
      b.addEventListener('click', () => openAgent(a.id));
      nav.append(b);
    }
  }
}
async function openAgent(id) {
  state.open = id; state.count = 0;
  $('events').replaceChildren();
  renderTree();
  if (SNAP) { addEvents(SNAP.events[id] || []); return; }
  const r = await (await fetch('/api/agents/' + encodeURIComponent(id) + '/events?tail=200')).json();
  addEvents(r.events);
  state.cursor = r.next;
  if (state.es) state.es.close();
  state.es = new EventSource('/api/stream?rev=' + state.tree.rev + '&agent=' + encodeURIComponent(id) + '&from=' + encodeURIComponent(r.next));
  state.es.addEventListener('append', (m) => { const d = JSON.parse(m.data); if (d.id === state.open) { addEvents(d.events); state.cursor = d.next; } });
  state.es.addEventListener('agent', (m) => { const a = JSON.parse(m.data).agent; for (const p of state.tree.projects) for (const s of p.sessions) { if (s.main && s.main.id === a.id) s.main = a; if (s.agents) { const i = s.agents.findIndex((x) => x.id === a.id); if (i >= 0) s.agents[i] = a; else if (s.id === a.sessionId && a.kind !== 'main') s.agents.push(a); } } renderTree(); });
  state.es.addEventListener('reset', () => openAgent(id));
}
async function boot() {
  if (SNAP) { state.tree = SNAP.tree; renderTree(); $('status').textContent = 'snapshot ' + new Date(SNAP.exportedAt).toLocaleString(); return; }
  state.tree = await (await fetch('/api/tree')).json();
  renderTree();
  $('status').textContent = 'live';
}
window.__scNormalizeJsonl = normalizeJsonl; // lets the test compare browser output with Node output
boot();
