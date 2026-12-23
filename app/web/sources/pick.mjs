// Which data source does this page have? Data inside the page wins, then a server that answers, else
// null: the page then shows its start screen and uses folderSourceFromDrop / folderSourceFromInput.
import { createServerSource } from './server.mjs';
import { createFolderSource, createMiniBackend } from './folder.mjs';
import { createSnapshotSource } from './snapshot.mjs';
import { SourceError } from './common.mjs';

export { SourceError };

async function health(ms) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  try {
    const r = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin', signal: stop.signal });
    const h = r.ok ? await r.json() : null;
    return h && h.app === 'subagent-console' ? h : null;
  } catch { return null; } finally { clearTimeout(timer); } // a static host, an artifact, a stopped server
}

export async function pickSource(doc = document) {
  const el = doc.getElementById('sc-data');
  if (el) {
    let data;
    try { data = JSON.parse(el.textContent); } catch (e) { throw new SourceError('unreadable', 'the saved data in this page is damaged', e); }
    return createSnapshotSource(data);
  }
  const where = (doc.defaultView || globalThis).location;
  if (!where || !/^https?:$/.test(where.protocol)) return null;
  const h = await health(5000);
  if (!h) return null;
  return h.mode === 'mini' ? createFolderSource({ backend: createMiniBackend() }) : createServerSource();
}
