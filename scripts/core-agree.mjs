// Checks, on real transcripts, that the statistics made from windows of a row (no JSON.parse) equal the
// exact ones, and that no row is taken for something it is not. Reads only.
//   node scripts/core-agree.mjs [folder]...      default: ~/.claude/projects
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LIMITS, LK, normalizeLine, parseLine, createStats, addEventsToStats, addWindowsToStats } from '../app/core/normalize.mjs';
import { lineAccess } from '../app/server/scan.mjs';

const roots = process.argv.length > 2 ? process.argv.slice(2) : [path.join(os.homedir(), '.claude', 'projects')];
const files = [];
function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.isFile() && e.name.endsWith('.jsonl') && e.name !== 'journal.jsonl') files.push(p);
  }
}
for (const r of roots) walk(r);

const FIELDS = ['startTs', 'firstTs', 'lastTs', 'prompts', 'thinking', 'thinkingWords', 'thinkingMs', 'texts', 'toolCalls', 'toolResults', 'toolErrors', 'reports', 'errors', 'attachments',
  'outTokens', 'thinkingTokens', 'contextTokens', 'model', 'done', 'interrupted', 'failed', 'reopened', 'cut', 'open', 'doing', 'tools'];
const view = (st) => ({ ...st, open: st.openCalls.map((c) => c.id).join(), doing: st.last && [st.last.kind, st.last.tool || '', st.last.ts].join(), tools: JSON.stringify(st.tools) });
const total = { files: files.length, lines: 0, agree: 0, differ: 0, parsedAnyway: 0, misclassified: 0, damaged: 0 };
for (const f of files) {
  const buf = fs.readFileSync(f);
  const exact = createStats();
  const win = createStats();
  for (let start = 0, nl; (nl = buf.indexOf(10, start)) !== -1; start = nl + 1) { // a last row without its end is still being written
    if (nl === start) continue;
    total.lines++;
    const o = parseLine(buf.toString('utf8', start, nl));
    if (!o) { total.damaged++; continue; }
    const evs = normalizeLine(o, { at: start, len: nl - start });
    addEventsToStats(exact, evs);
    const head = buf.latin1Slice(start, Math.min(nl, start + LIMITS.headWindow));
    const tail = buf.latin1Slice(Math.max(start, nl - LIMITS.tailWindow), nl);
    const k = addWindowsToStats(win, head, tail, nl - start, lineAccess(buf, start, nl));
    if (!k.sure) { total.parsedAnyway++; addEventsToStats(win, evs); }
    const want = o.type === 'assistant' ? LK.ASSISTANT : o.type === 'user' ? LK.USER : o.type === 'attachment' ? LK.ATTACHMENT : o.type === 'system' ? LK.SYSTEM : LK.BOOKKEEPING;
    if (k.sure && k.lk !== want) { total.misclassified++; console.log('MISCLASSIFIED', path.basename(f), start, o.type, k.lk); }
  }
  const a = view(exact);
  const b = view(win);
  const diff = FIELDS.filter((x) => a[x] !== b[x]);
  if (diff.length) { total.differ++; console.log('DIFFERS', path.basename(f), diff.map((x) => `${x}: exact=${a[x]} windows=${b[x]}`).join('; ').slice(0, 600)); } else total.agree++;
}
console.log(JSON.stringify(total));
process.exit(total.differ || total.misclassified ? 1 : 0);
