// Data source over data embedded in the page (server/snapshot.mjs writes it). Nothing is ever fetched.
//   data = { format, exportedAt, version, redacted, tree, events: { <agent id>: [event] }, limits }
// limits (null when everything fitted): { maxBytes, resultChars, inputChars, textChars, droppedSteps,
//   agents: { <agent id>: { dropped, kept } }, leftOut: [ids] }
import { searchHit } from '../../core/indexer.mjs';
import { SourceError, parseCursor } from './common.mjs';

export { SourceError };

export function createSnapshotSource(data) {
  if (!data || !data.tree || !data.events) throw new SourceError('unreadable', 'the saved data in this page is damaged');
  const tables = new Map(); // agent id -> [{ at, i }]: where each row starts in its event list
  const limits = data.limits || null;

  function findSession(id) {
    for (const project of data.tree.projects) for (const session of project.sessions) if (session.id === id) return { project, session };
    throw new SourceError('not-found', 'this session is not in the saved copy');
  }
  function findAgent(id) {
    for (const p of data.tree.projects) for (const s of p.sessions) for (const a of [s.main, ...(s.agents || [])]) if (a && a.id === id) return a;
    throw new SourceError('not-found', 'this agent is not in the saved copy');
  }
  function rowsOf(id) {
    let t = tables.get(id);
    if (!t) {
      t = [];
      (data.events[id] || []).forEach((e, i) => { if (!t.length || t[t.length - 1].at !== e.at) t.push({ at: e.at, i }); });
      tables.set(id, t);
    }
    return t;
  }
  const rowAt = (t, off) => { const i = t.findIndex((r) => r.at >= off); return i === -1 ? t.length : i; };

  return {
    kind: 'snapshot', live: false, savedAt: data.exportedAt || null, limits,
    caps: { search: true, rawRow: false },
    async tree() { return data.tree; },
    async session(sessionId) {
      const { project, session } = findSession(sessionId);
      return { project: { id: project.id, label: project.label }, session };
    },
    async events(agentId, { from, before, tail, limit } = {}) {
      const agent = findAgent(agentId);
      const list = data.events[agentId] || [];
      const t = rowsOf(agentId);
      const per = Math.max(1, Math.min(2000, Number(limit) || 400));
      let i0;
      let i1;
      if (tail !== undefined || before !== undefined) {
        const c = parseCursor(before);
        i1 = c ? rowAt(t, c.off) : t.length;
        i0 = Math.max(0, i1 - Math.max(1, Math.min(2000, Number(tail) || per)));
      } else {
        const c = parseCursor(from);
        i0 = c ? rowAt(t, c.off) : 0;
        i1 = Math.min(t.length, i0 + per);
      }
      const end = t.length ? t[t.length - 1].at + 1 : 0;
      const off = (i) => '0-' + (i < t.length ? t[i].at : end);
      const cut = limits && limits.agents && limits.agents[agentId];
      return {
        id: agentId, gen: 0, from: off(i0), next: off(i1), prev: i0 > 0 ? off(i0) : null, eof: i1 >= t.length, reset: false, rows: i1 - i0, totalRows: t.length,
        events: i1 > i0 ? list.slice(t[i0].i, i1 < t.length ? t[i1].i : undefined) : [], agent,
        ...(cut && i0 === 0 ? { dropped: cut.dropped } : null), // steps older than these were left out of the file
      };
    },
    async row(agentId, at) {
      findAgent(agentId);
      const evs = (data.events[agentId] || []).filter((e) => e.at === Number(at));
      if (!evs.length) throw new SourceError('not-found', 'this step is not in the saved copy');
      return evs; // as saved: long texts may be shortened, see caps.rawRow
    },
    async toolResult() { throw new SourceError('not-found', 'long outputs kept in their own files are not in a saved copy'); },
    async search(raw, { sessionId, limit } = {}) {
      const q = String(raw ?? '');
      if (q.length < 2 || q.length > 200) throw new SourceError('unreadable', 'q must be 2-200 characters');
      const needle = q.toLowerCase();
      const max = Math.max(1, Math.min(200, Number(limit) || 50));
      const t0 = Date.now();
      const hits = [];
      let truncated = false;
      for (const [id, list] of Object.entries(data.events)) {
        if (sessionId && id.split('.')[0] !== sessionId) continue;
        for (const e of list) {
          const hit = searchHit(id, e, needle);
          if (hit) hits.push(hit);
          if (hits.length >= max) { truncated = true; break; }
        }
        if (truncated) break;
      }
      return { q, scope: sessionId ? 'session' : 'all', tookMs: Date.now() - t0, scannedBytes: 0, truncated, hits };
    },
    subscribe() { return () => {}; },
    close() {},
  };
}
