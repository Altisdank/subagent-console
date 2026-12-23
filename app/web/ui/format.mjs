// Numbers, times and text made readable. Pure functions.
import { t, tn, num, LOCALE } from './i18n.mjs';

const MIN = 60000;
const HOUR = 3600000;
const DAY = 86400000;

/** Remove terminal colour codes and invisible control characters. */
export function clean(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/\u001b\][^\u0007\u001b]{0,2000}(?:\u0007|\u001b\\)/g, '')
    .replace(/[\u001b\u009b][[()#;?]*(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]/g, '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
}

export function dur(ms) {
  const sec = Math.max(0, Math.round((ms || 0) / 1000));
  if (sec < 60) return t('time.seconds', { s: sec });
  if (sec < 3600) return sec % 60 === 0 ? t('time.minutesOnly', { m: sec / 60 }) : t('time.minutes', { m: Math.floor(sec / 60), s: sec % 60 });
  return t('time.hours', { h: num(Math.floor(sec / 3600)), m: Math.floor((sec % 3600) / 60) });
}
/** Short durations keep one decimal: 0.3 s. */
export function durFine(ms) {
  if (ms >= 9950) return dur(ms);
  return new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 }).format(Math.max(0.1, ms / 1000)) + '\u00a0s';
}
/** Rounded for "quiet for": whole minutes are enough. */
export function durCoarse(ms) {
  if (ms < MIN) return t('time.seconds', { s: Math.round(ms / 1000) });
  if (ms < HOUR) return t('time.minutesOnly', { m: Math.floor(ms / MIN) });
  if (ms < DAY) return t('time.hours', { h: Math.floor(ms / HOUR), m: Math.floor((ms % HOUR) / MIN) });
  return tn('time.days', Math.floor(ms / DAY));
}

const two = (n) => String(n).padStart(2, '0');
export function hm(ts) { const d = new Date(ts); return two(d.getHours()) + ':' + two(d.getMinutes()); }
export function hms(ts) { const d = new Date(ts); return hm(ts) + ':' + two(d.getSeconds()); }

function dayDiff(ts, now) {
  const a = new Date(ts); const b = new Date(now);
  return Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()) - new Date(a.getFullYear(), a.getMonth(), a.getDate())) / DAY);
}
/** "14:02", "yesterday 14:02", "3 Dec 14:02"; exact: with seconds for today */
export function when(ts, now, exact) {
  if (!ts) return '';
  const d = dayDiff(ts, now || Date.now());
  if (d === 0) return exact ? hms(ts) : hm(ts);
  if (d === 1 || d === -1) return new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' }).format(-d, 'day') + ' ' + hm(ts);
  const far = d > 300 || d < -300;
  return new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short', ...(far ? { year: 'numeric' } : {}) }).format(ts) + ' ' + hm(ts);
}
export function full(ts) {
  return t('tooltip.timestamp', { date: new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' }).format(ts), time: hms(ts) });
}

export function compact(n) { return new Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: n < 10000 ? 1 : 0 }).format(n); }
export function size(bytes) {
  if (bytes >= 1e6) return t('units.mb', { n: new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 }).format(bytes / 1e6) });
  return t('units.kb', { n: num(Math.max(1, Math.round(bytes / 1000))) });
}

/** "claude-fable-5-2" -> "Fable 5.2" */
export function modelName(id) {
  if (!id) return '';
  let m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{6,8})?(?:\[.*\])?$/.exec(id);
  if (m) return m[1][0].toUpperCase() + m[1].slice(1) + ' ' + m[2] + (m[3] ? '.' + m[3] : '');
  m = /^claude-(\d)-(?:(\d)-)?([a-z]+)/.exec(id);
  if (m) return m[3][0].toUpperCase() + m[3].slice(1) + ' ' + m[1] + (m[2] ? '.' + m[2] : '');
  return id;
}

export function baseName(p) { return String(p).split(/[\\/]/).filter(Boolean).pop() || String(p); }
/** Paths relative to the project; long foreign paths keep their last parts. */
export function shortPath(p, cwd) {
  let q = clean(p).replace(/\n/g, ' ');
  if (cwd && q.length > cwd.length && q.startsWith(cwd) && /[\\/]/.test(q[cwd.length])) q = q.slice(cwd.length + 1);
  const parts = q.split(/[\\/]/).filter(Boolean);
  return /^([\\/]|[A-Za-z]:)/.test(q) && parts.length > 3 ? '…/' + parts.slice(-2).join('/') : q;
}
export function lastFolder(p) { return p ? baseName(p) : ''; }

/** Text without markdown marks, on one line. */
export function plain(text) {
  return clean(text).slice(0, 4000)
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\[([^\]\n]{1,200})\]\([^)\n]{1,500}\)/g, '$1')
    .replace(/(\*\*|__|`|~~)/g, '')
    .replace(/\s+/g, ' ').trim();
}
/** The first real sentence of a report; headings alone say little, so they are skipped. */
export function firstSentence(text, max) {
  const lines = clean(text).slice(0, 6000).split('\n');
  const body = lines.filter((l) => l.trim() && !/^\s*(#{1,6}\s|\||```|[-=*_]{3,}\s*$)/.test(l));
  const p = plain((body.length ? body : lines).slice(0, 4).join('\n'));
  const m = /^.{12,}?[.!?](?=\s|$)/.exec(p);
  const one = m ? m[0] : p;
  const lim = max || 160;
  return one.length > lim ? one.slice(0, lim - 1).trimEnd() + '…' : one;
}
export function firstLine(text, max) {
  const line = clean(text).split('\n').find((l) => l.trim()) || '';
  const lim = max || 200;
  return line.length > lim ? line.slice(0, lim - 1) + '…' : line;
}
