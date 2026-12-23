// Proves on the REAL transcripts that the window-based (no JSON.parse) stats equal the exact (parse) stats.
import fs from 'node:fs';
import path from 'node:path';
import { LIMITS, LK, normalizeLine, createStats, addEventsToStats, addWindowsToStats, classifyHead } from '../app/core/normalize.mjs';

const root = process.argv[2] || '/root/.claude/projects';
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile() && e.name.endsWith('.jsonl') && e.name !== 'journal.jsonl') files.push(p); } })(root);

const FIELDS = ['startTs', 'interrupted', 'errors', 'prompts', 'thinking', 'thinkingMs', 'texts', 'toolCalls', 'toolResults', 'toolErrors', 'reports', 'attachments', 'firstTs', 'lastTs', 'outTokens', 'thinkingTokens', 'contextTokens', 'done'];
let ok = 0, bad = 0, unsure = 0, lines = 0, misclass = 0;
for (const f of files) {
  const buf = fs.readFileSync(f);
  const exact = createStats();
  const win = createStats();
  let start = 0;
  while (start < buf.length) {
    let nl = buf.indexOf(10, start); if (nl === -1) nl = buf.length;
    const len = nl - start;
    if (len > 0) {
      lines++;
      const o = JSON.parse(buf.toString('utf8', start, nl));
      const evs = normalizeLine(o, { at: start, len });
      addEventsToStats(exact, evs);
      const head = buf.latin1Slice(start, Math.min(nl, start + LIMITS.headWindow));
      const tail = buf.latin1Slice(Math.max(start, nl - LIMITS.tailWindow), nl);
      const line = {
        has: (pat) => { const i = buf.indexOf(pat, start, 'latin1'); return i !== -1 && i < nl; },
        lastWindow: (pat, size) => { const i = buf.lastIndexOf(pat, nl - 1, 'latin1'); return i >= start ? buf.latin1Slice(i, Math.min(nl, i + size)) : null; },
      };
      const k = addWindowsToStats(win, head, tail, len, line);
      if (!k.sure) { unsure++; addEventsToStats(win, evs); }
      // classification must agree with the parsed type
      const want = o.type === 'assistant' ? LK.ASSISTANT : o.type === 'user' ? LK.USER : o.type === 'attachment' ? LK.ATTACHMENT : o.type === 'system' ? LK.SYSTEM : LK.BOOKKEEPING;
      if (k.sure && k.lk !== want) { misclass++; console.log('MISCLASS', path.basename(f), start, o.type, k); }
    }
    start = nl + 1;
  }
  const diff = FIELDS.filter((k) => exact[k] !== win[k]);
  if (diff.length) { bad++; console.log('DIFF', path.relative(root, f), diff.map((k) => `${k}: exact=${exact[k]} win=${win[k]}`).join('; ')); }
  else ok++;
}
console.log(JSON.stringify({ files: files.length, lines, agree: ok, differ: bad, unsureLines: unsure, misclassified: misclass }));
process.exit(bad || misclass ? 1 : 0);
