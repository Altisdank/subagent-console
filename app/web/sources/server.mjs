// Data source over the local Node server: JSON for reading, one EventSource for everything live.
// If the event stream cannot be opened but the server answers, the same updates come from polling.
import { SourceError, parseCursor, sessionOf, callHandler } from './common.mjs';

export { SourceError };

const RETRY_MS = [1000, 2000, 4000, 8000, 15000];
const MAX_AGENTS = 8; // the server follows at most this many agents per stream

export function createServerSource({ base = '', EventSource: ES = globalThis.EventSource, fetch: fetchFn, pollMs = 1500 } = {}) {
  const root = String(base).replace(/\/+$/, '');
  const doFetch = fetchFn || ((...a) => globalThis.fetch(...a));
  const subs = new Set(); // { agentId, gen, off, reading, queue, rev, handler }
  let rev = -1;
  let es = null;
  let esAgents = new Set(); // what the open stream follows
  let live = false;
  let failures = 0;
  let timer = null;
  let polling = false;
  let closed = false;
  let epoch = 0; // grows with every connection, so that answers to an older one are ignored

  async function get(path) {
    let r;
    try { r = await doFetch(root + path, { cache: 'no-store', credentials: 'same-origin' }); } catch (e) { throw new SourceError('offline', 'The server does not answer', e); }
    if (!r.ok) {
      const code = r.status === 404 ? 'not-found' : r.status === 413 ? 'too-big' : 'unreadable';
      throw new SourceError(code, `HTTP ${r.status} for ${path.split('?')[0]}`);
    }
    try { return await r.json(); } catch (e) { throw new SourceError('unreadable', 'Bad answer for ' + path.split('?')[0], e); }
  }
  const agentPath = (id) => '/api/agents/' + encodeURIComponent(id);
  function query(o) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null) q.set(k, String(v));
    const s = q.toString();
    return s ? '?' + s : '';
  }

  const tell = (message) => { for (const s of [...subs]) callHandler(s.handler, message); };
  const status = (state, retryInMs) => tell(retryInMs === undefined ? { type: 'connection', state } : { type: 'connection', state, retryInMs });

  /* ---------------------------------------------------------------- live */

  // Hand rows to a subscriber exactly once: everything before its own cursor has been seen already.
  function deliver(sub, gen, events, next) {
    if (!subs.has(sub)) return;
    if (gen !== sub.gen) { sub.gen = gen; sub.off = 0; callHandler(sub.handler, { type: 'reset', id: sub.agentId }); }
    const fresh = events.filter((e) => e.at === undefined || e.at >= sub.off);
    const c = parseCursor(next);
    if (c && c.off > sub.off) sub.off = c.off;
    if (fresh.length) callHandler(sub.handler, { type: 'append', id: sub.agentId, events: fresh, next: sub.gen + '-' + sub.off });
  }

  // Read forward from the subscriber's cursor to the end of the file. Rows that the stream brings
  // meanwhile wait, so that they come after the ones before them.
  async function catchUp(sub) {
    if (sub.reading) return;
    sub.reading = true;
    try {
      for (;;) {
        const r = await get(agentPath(sub.agentId) + '/events' + query({ from: sub.gen + '-' + sub.off, limit: 2000 }));
        if (r.reset && r.gen === sub.gen) { sub.off = 0; callHandler(sub.handler, { type: 'reset', id: sub.agentId }); }
        deliver(sub, r.gen, r.events, r.next);
        if (polling && r.agent && r.agent.rev !== sub.rev) { sub.rev = r.agent.rev; tell({ type: 'agent', agent: r.agent }); } // no stream says it
        if (r.eof || !r.rows || !subs.has(sub)) break;
      }
    } catch (e) {
      if (e.code === 'not-found') callHandler(sub.handler, { type: 'removed', id: sub.agentId, sessionId: sessionOf(sub.agentId) });
      // anything else: the connection logic notices and tries again
    } finally {
      sub.reading = false;
      for (const m of sub.queue.splice(0)) deliver(sub, m.gen, m.events, m.next);
    }
  }

  function onAppend(m) {
    for (const sub of [...subs]) if (sub.agentId === m.id) { if (sub.reading) sub.queue.push(m); else deliver(sub, m.gen, m.events, m.next); }
  }

  function connect() {
    clearTimeout(timer);
    timer = null;
    if (closed || !subs.size) return;
    if (typeof ES !== 'function') { startPolling(); return; }
    dropStream();
    const mine = ++epoch;
    esAgents = new Set();
    let q = 'rev=' + rev;
    for (const sub of subs) {
      if (!sub.agentId || esAgents.has(sub.agentId) || esAgents.size >= MAX_AGENTS) continue;
      // The stream sends everything after this cursor, without gaps: first what is missing, then what is new.
      const first = [...subs].filter((s) => s.agentId === sub.agentId).reduce((a, b) => (b.off < a.off ? b : a));
      esAgents.add(sub.agentId);
      q += '&agent=' + encodeURIComponent(sub.agentId) + '&from=' + first.gen + '-' + first.off;
    }
    const stream = new ES(root + '/api/stream?' + q);
    es = stream;
    const on = (name, fn) => stream.addEventListener(name, (ev) => {
      if (mine !== epoch) return;
      let data;
      try { data = JSON.parse(ev.data); } catch { return; }
      if (typeof data.rev === 'number' && name !== 'hello') rev = Math.max(rev, data.rev);
      fn(data);
    });
    on('hello', (m) => {
      const restarted = typeof m.rev === 'number' && m.rev < rev; // a new server process counts from the start
      if (restarted || rev < 0) rev = m.rev;
      failures = 0;
      polling = false;
      live = true;
      status('live');
      if (restarted) tell({ type: 'tree' });
    });
    on('agent', (m) => tell({ type: 'agent', agent: m.agent }));
    on('removed', (m) => tell({ type: 'removed', id: m.id, sessionId: m.sessionId || sessionOf(m.id) }));
    on('resync', () => tell({ type: 'tree' }));
    on('append', onAppend);
    on('reset', (m) => { for (const s of [...subs]) if (s.agentId === m.id) { s.gen = m.gen; s.off = 0; s.queue = []; callHandler(s.handler, { type: 'reset', id: m.id }); } });
    // Reconnecting is done here and not by EventSource: it would repeat the first address, with old cursors.
    stream.onerror = () => { if (mine === epoch) lost(); };
  }

  function dropStream() {
    epoch++;
    if (es) { es.onerror = null; es.close(); es = null; }
    esAgents = new Set();
    live = false;
  }

  async function lost() {
    dropStream();
    const mine = epoch;
    failures++;
    const wait = RETRY_MS[Math.min(failures, RETRY_MS.length) - 1];
    if (failures > 1) {
      let answers = false;
      try { answers = Boolean((await get('/api/health')).app); } catch { /* really away */ }
      if (mine !== epoch || closed || !subs.size) return;
      if (answers) { startPolling(); return; }
    }
    status(failures > 3 ? 'offline' : 'reconnecting', wait);
    timer = setTimeout(connect, wait);
  }

  function startPolling() {
    if (polling) return;
    polling = true;
    const mine = ++epoch;
    let since = Date.now();
    let seen = rev;
    const step = async () => {
      timer = null;
      if (mine !== epoch || closed || !subs.size) return;
      try {
        const h = await get('/api/health');
        if (mine !== epoch) return;
        if (!live) { live = true; failures = 0; status('live'); }
        for (const sub of [...subs]) if (sub.agentId) await catchUp(sub);
        if (typeof h.rev === 'number' && h.rev !== seen) { seen = h.rev; rev = h.rev; tell({ type: 'tree' }); }
        if (typeof ES === 'function' && Date.now() - since > 30_000) { since = Date.now(); polling = false; connect(); return; }
        timer = setTimeout(step, pollMs);
      } catch {
        if (mine !== epoch) return;
        live = false;
        failures++;
        const wait = RETRY_MS[Math.min(failures, RETRY_MS.length) - 1];
        status(failures > 3 ? 'offline' : 'reconnecting', wait);
        timer = setTimeout(step, wait);
      }
    };
    step();
  }

  const onOnline = () => { if (!live && subs.size) { polling = false; connect(); } };
  if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('online', onOnline);

  /* ----------------------------------------------------------- interface */

  return {
    kind: 'server', live: true, savedAt: null,
    caps: { search: true, rawRow: true },
    async tree() {
      const t = await get('/api/tree');
      if (typeof t.rev === 'number' && !live) rev = t.rev; // the stream then tells what changed after this
      return t;
    },
    session: (sessionId) => get('/api/sessions/' + encodeURIComponent(sessionId)),
    events: (agentId, { from, before, tail, limit } = {}) => get(agentPath(agentId) + '/events' + query({ from, before, tail, limit })),
    row: async (agentId, at) => (await get(agentPath(agentId) + '/rows/' + Number(at))).events,
    async toolResult(sessionId, name) {
      const r = await get('/api/sessions/' + encodeURIComponent(sessionId) + '/tool-results/' + encodeURIComponent(name));
      return { text: r.text, truncated: r.truncated, bytes: r.bytes };
    },
    search: (q, { sessionId, limit } = {}) => get('/api/search' + query({ q, session: sessionId, limit })),
    subscribe({ agentId = null, from = null } = {}, handler) {
      const c = parseCursor(from) || { gen: 0, off: 0 };
      const sub = { agentId, gen: c.gen, off: c.off, reading: false, queue: [], rev: null, handler };
      subs.add(sub);
      if (closed) return () => {};
      if (live && (!agentId || esAgents.has(agentId) || polling)) {
        Promise.resolve().then(() => { if (subs.has(sub)) callHandler(handler, { type: 'connection', state: 'live' }); });
        if (agentId) catchUp(sub);
      } else if (!polling) { clearTimeout(timer); timer = setTimeout(connect, 0); } // several subscriptions made at once share one stream
      return () => {
        subs.delete(sub);
        if (!subs.size) { clearTimeout(timer); timer = null; polling = false; dropStream(); }
      };
    },
    close() {
      closed = true;
      subs.clear();
      clearTimeout(timer);
      polling = false;
      dropStream();
      if (typeof globalThis.removeEventListener === 'function') globalThis.removeEventListener('online', onOnline);
    },
  };
}
