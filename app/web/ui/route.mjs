// Addresses are plain #names: #agent-<conversation>-<agent>, #main-<conversation>, #list-<conversation>.
import { S } from './store.mjs';
import { sessionsByAge } from './data.mjs';

const short = (sid) => String(sid).slice(0, 8);

export function nameFor() {
  if (!S.sessionId) return '';
  if (S.view === 'list' && S.phoneView) return 'list-' + short(S.sessionId);
  if (!S.agentId) return 'list-' + short(S.sessionId);
  const agent = S.agentId.split('.').slice(1).join('.');
  return agent === 'main' ? 'main-' + short(S.sessionId) : 'agent-' + short(S.sessionId) + '-' + agent;
}

/** Reads the address: { sessionId, agentId } or null when it names nothing we have. */
export function readRoute() {
  let name = '';
  try { name = decodeURIComponent(location.hash.replace(/^#/, '')); } catch { return null; }
  if (!name) return null;
  for (const s of sessionsByAge()) {
    const k = short(s.id);
    if (name === 'list-' + k) return { sessionId: s.id, agentId: null };
    if (name === 'main-' + k) return { sessionId: s.id, agentId: s.id + '.main' };
    if (name.startsWith('agent-' + k + '-')) return { sessionId: s.id, agentId: s.id + '.' + name.slice(k.length + 7) };
  }
  return null;
}

export function writeRoute(replace) {
  const next = '#' + nameFor();
  if (location.hash === next) return;
  try { if (replace) history.replaceState(null, '', next); else history.pushState(null, '', next); } catch { try { location.hash = next; } catch { /* the page works without an address */ } }
}
