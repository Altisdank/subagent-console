// Node-side byte scanner (PROTOTYPE). Reads a transcript in bounded chunks, finds line boundaries on
// BYTES (0x0A can never be part of a multi-byte UTF-8 character) and hands each complete line to
// the shared core. Used by: the index (stats), the tailer (appended rows) and the events API (range reads).
import fs from 'node:fs';
import {
  LIMITS, LK, classifyHead, normalizeLine, addEventsToStats, addWindowsToStats, redactText,
} from '../core/normalize.mjs';

export const CHUNK = 1 << 20; // 1 MiB read buffer; grows only if a single row is larger

/**
 * Iterate complete lines of file `fd` in [from, to). Calls onLine(buf, start, end, fileOffset).
 * Returns the file offset just after the last COMPLETE line (the new cursor). A trailing partial
 * line (no "\n" yet) is left unread: the next call starts from the returned cursor.
 */
export function scanRange(fd, from, to, onLine, state) {
  const st = state || {};
  let buf = st.buf && st.buf.length >= CHUNK ? st.buf : (st.buf = Buffer.allocUnsafe(CHUNK));
  let have = 0;
  let pos = from;
  while (pos < to) {
    if (have === buf.length) {
      const nb = Buffer.allocUnsafe(buf.length * 2);
      buf.copy(nb, 0, 0, have);
      buf = nb;
      st.buf = buf;
    }
    const n = fs.readSync(fd, buf, have, Math.min(buf.length - have, to - pos), pos);
    if (n <= 0) break; // file shrank underneath us: the caller notices via stat
    pos += n;
    have += n;
    let s = 0;
    for (;;) {
      const nl = buf.indexOf(10, s);
      if (nl === -1 || nl >= have) break;
      let e = nl;
      if (e > s && buf[e - 1] === 13) e--; // tolerate CRLF
      if (e > s) onLine(buf, s, e, pos - have + s);
      s = nl + 1;
    }
    if (s > 0) {
      buf.copy(buf, 0, s, have);
      have -= s;
    }
  }
  return pos - have;
}

// Whole-row searches, bounded to the row: subarray() is a zero-copy view, so indexOf stops at `e`
// (Buffer.indexOf(pat, s) alone would run on to the end of the 1 MiB chunk for every miss).
function lineAccess(buf, s, e) {
  let view = null;
  const v = () => view || (view = buf.subarray(s, e));
  return {
    has: (pat) => v().indexOf(pat, 0, 'latin1') !== -1,
    lastWindow: (pat, size) => { const i = v().lastIndexOf(pat, undefined, 'latin1'); return i === -1 ? null : buf.latin1Slice(s + i, Math.min(e, s + i + size)); },
  };
}

/**
 * Fold one line into `stats`. mode:
 *   'full'      JSON.parse every row (reference, slowest)
 *   'selective' skip attachment/bookkeeping rows by head test; parse the rest; rows > bigLine by windows
 *   'windows'   never parse unless the head test is unsure
 * `table` (optional) collects [offset, length, lk] of conversation rows for random access later.
 */
export function foldLine(stats, mode, buf, s, e, off, table, calls) {
  const len = e - s;
  if (mode === 'full') {
    stats.lines++; stats.bytes += len;
    let o;
    try { o = JSON.parse(buf.utf8Slice(s, e)); } catch { stats.bad = (stats.bad || 0) + 1; return; }
    addEventsToStats(stats, normalizeLine(o, { at: off, len, calls }));
    if (table && (o.type === 'user' || o.type === 'assistant')) table.push(off, len);
    return;
  }
  const head = buf.latin1Slice(s, Math.min(e, s + LIMITS.headWindow));
  if (mode === 'selective') {
    const k = classifyHead(head);
    if (k.sure && (k.lk === LK.ATTACHMENT || k.lk === LK.BOOKKEEPING)) {
      stats.lines++; stats.bytes += len; stats.skippedBytes += len;
      if (k.lk === LK.ATTACHMENT) { stats.attachments++; if (table) table.push(off, len); } // listed (lazy), never parsed
      return;
    }
    if (table) table.push(off, len);
    if (k.sure && len > LIMITS.bigLine) {
      addWindowsToStats(stats, head, buf.latin1Slice(Math.max(s, e - LIMITS.tailWindow), e), len, lineAccess(buf, s, e));
      return;
    }
    stats.lines++; stats.bytes += len;
    let o;
    try { o = JSON.parse(buf.utf8Slice(s, e)); } catch { stats.bad = (stats.bad || 0) + 1; return; }
    addEventsToStats(stats, normalizeLine(o, { at: off, len, calls }));
    return;
  }
  // 'windows'
  const tail = buf.latin1Slice(Math.max(s, e - LIMITS.tailWindow), e);
  const k = addWindowsToStats(stats, head, tail, len, lineAccess(buf, s, e));
  if (!k.sure) {
    let o;
    try { o = JSON.parse(buf.utf8Slice(s, e)); } catch { stats.bad = (stats.bad || 0) + 1; return; }
    addEventsToStats(stats, normalizeLine(o, { at: off, len, calls }));
    if (table && (o.type === 'user' || o.type === 'assistant')) table.push(off, len);
  } else if (table && (k.lk === LK.USER || k.lk === LK.ASSISTANT)) table.push(off, len);
}

/** Scan [from, size) of a file into stats; returns the new cursor. */
export function scanFileInto(path, from, stats, mode, table, state) {
  const fd = fs.openSync(path, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    return scanRange(fd, from, size, (buf, s, e, off) => foldLine(stats, mode, buf, s, e, off, table), state);
  } finally {
    fs.closeSync(fd);
  }
}

/** One raw row -> normalised events (shared by the tailer and the events API). */
export function rowToEvents(buf, s, e, off, opts, out) {
  const o = opts || {};
  const len = e - s;
  const k = classifyHead(buf.latin1Slice(s, Math.min(e, s + LIMITS.headWindow)));
  if (k.sure && k.lk === LK.BOOKKEEPING) return;
  if (k.sure && k.lk === LK.ATTACHMENT && !o.full) {
    // injected context: listed with name + size, body fetched only when somebody opens it
    out.push({ id: 'L' + off, ts: null, kind: 'system', subtype: 'attachment', name: k.attType || 'attachment', bytes: len, at: off, lazy: true });
    return;
  }
  let obj;
  try { obj = JSON.parse(buf.utf8Slice(s, e)); } catch { out.push({ id: 'L' + off, ts: null, kind: 'error', source: 'parse', text: 'Unreadable row (' + len + ' bytes)', at: off }); return; }
  for (const ev of normalizeLine(obj, { at: off, len, calls: o.calls, full: o.full, redact: o.redact ? redactText : null })) out.push(ev);
}

const SPAN = 4 << 20;

/**
 * Read rows [i0, i1) of a row table (flat [offset, length, offset, length, ...]) and normalise them.
 * Works for contiguous files and for rows that are interleaved with other agents' rows (legacy
 * inline sidechains): rows are addressed by offset, a few MiB are read per positioned read.
 */
export function readRows(path, table, i0, i1, opts) {
  const events = [];
  if (i1 <= i0) return events;
  const fd = fs.openSync(path, 'r');
  try {
    let buf = Buffer.allocUnsafe(SPAN);
    let bufStart = 0;
    let bufEnd = 0;
    for (let i = i0; i < i1; i++) {
      const off = table[i * 2];
      const len = table[i * 2 + 1];
      if (off < bufStart || off + len > bufEnd) {
        if (len > buf.length) buf = Buffer.allocUnsafe(len);
        const n = fs.readSync(fd, buf, 0, buf.length, off);
        bufStart = off;
        bufEnd = off + n;
        if (n < len) break; // the file shrank underneath us; the poller will reset this agent
      }
      rowToEvents(buf, off - bufStart, off - bufStart + len, off, opts, events);
    }
  } finally {
    fs.closeSync(fd);
  }
  return events;
}

/** Index of the first row whose offset is >= off (binary search in the flat table). */
export function rowIndexAt(table, off) {
  let lo = 0;
  let hi = table.length / 2;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (table[mid * 2] < off) lo = mid + 1; else hi = mid; }
  return lo;
}
