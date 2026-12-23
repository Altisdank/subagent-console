// Snapshot export (PROTOTYPE): ONE self-contained HTML file. No build step: the ES modules are
// concatenated at export time (imports dropped, "export " stripped) into a single inline module
// script, and the Content-Security-Policy in the file pins that exact script by SHA-256 hash and
// forbids every network connection - a snapshot cannot phone home, even if a bug let markup through.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readRows } from './scan.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Turn ES module sources (dependency order) into one module script body. */
export function inlineModules(sources) {
  return sources.map(({ name, code }) => {
    const body = code
      .replace(/^import\s[^;]*?from\s+['"][^'"]+['"];?[ \t]*$/gm, '') // static imports: provided by concatenation
      .replace(/^export\s+(?=(async\s+)?(function|const|let|class)\b)/gm, '')
      .replace(/^export\s*\{[^}]*\};?[ \t]*$/gm, '');
    if (/^\s*(import|export)\s/m.test(body)) throw new Error('unsupported import/export form in ' + name);
    // Source rule (also a unit test): these two sequences would end or derail an inline <script>.
    if (/<\/script|<!--/i.test(body)) throw new Error(name + ' contains "</script" or "<!--": not allowed in sources that get inlined');
    return '// ---- ' + name + '\n' + body;
  }).join('\n');
}

const sha256 = (s) => "'sha256-" + crypto.createHash('sha256').update(s, 'utf8').digest('base64') + "'";
// JSON inside <script type="application/json">: "<" must not be able to start "</script>" or "<!--".
const safeJson = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export async function exportSnapshot(index, { file, session, lang = 'sv', coreFile, version = '0' }) {
  const tree = index.tree();
  let chosen = null;
  for (const p of tree.projects) for (const s of p.sessions) if (session ? s.id === session : !chosen || s.lastActivityAt > chosen.s.lastActivityAt) chosen = { p, s };
  if (!chosen) throw new Error('no session to export');
  const events = {};
  let n = 0;
  const keys = [...index.sessions.get(chosen.s.id).agents];
  for (const key of keys) {
    const a = index.agents.get(key);
    await index.ensureScanned(a);
    events[key] = readRows(a.path, a.table, 0, a.table.length / 2, { redact: index.redact, calls: a.calls });
    n += events[key].length;
  }
  // summaries AFTER the scan so the snapshot carries exact counters
  const fresh = index.tree();
  let sess = null;
  let proj = null;
  for (const p of fresh.projects) for (const s of p.sessions) if (s.id === chosen.s.id) { sess = s; proj = p; }
  const data = { format: 1, exportedAt: Date.now(), version, redacted: index.redact, tree: { rev: fresh.rev, generatedAt: fresh.generatedAt, roots: [], projects: [{ ...proj, sessions: [sess] }] }, events };

  const web = path.join(HERE, '..', 'web');
  const script = inlineModules([
    { name: 'core/normalize.mjs', code: fs.readFileSync(coreFile, 'utf8') },
    { name: 'web/app.mjs', code: fs.readFileSync(path.join(web, 'app.mjs'), 'utf8') },
  ]);
  const style = fs.readFileSync(path.join(web, 'style.css'), 'utf8');
  const csp = `default-src 'none'; script-src ${sha256(script)}; style-src ${sha256(style)}; img-src data:; base-uri 'none'; form-action 'none'`;
  const html = `<!doctype html>
<html lang="${lang === 'en' ? 'en' : 'sv'}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Subagent Console - snapshot</title>
<style>${style}</style>
</head>
<body>
<header><h1>Subagent Console</h1><span id="status">…</span></header>
<main><nav id="tree" aria-label="Agents"></nav><section id="events"></section></main>
<script type="application/json" id="sc-data">${safeJson(data)}</script>
<script type="module">${script}</script>
</body>
</html>
`;
  fs.writeFileSync(file, html);
  return { file, bytes: Buffer.byteLength(html), agents: keys.length, events: n };
}
