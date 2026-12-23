// A small, safe markdown renderer: it builds nodes directly and knows no HTML at all, so markup in
// a transcript stays visible text. Quantifiers are bounded to keep hostile input linear.
import { h, frag } from './dom.mjs';
import { clean } from './format.mjs';

const INLINE = /(`{1,3})([^`\n]{1,2000}?)\1(?!`)|\*\*([^\n]{1,1200}?)\*\*|__([^_\n]{1,600})__|~~([^~\n]{1,600})~~|\*([^\s*][^*\n]{0,600})\*(?![\w*])|_([^\s_][^_\n]{0,600})_(?![\w_])|!?\[([^\]\n]{1,400})\]\(([^()\s]{1,1500}(?:\([^()\s]{0,200}\)[^()\s]{0,200})?)(?:\s+"[^"\n]{0,200}")?\)|(https?:\/\/[^\s<>`"'|]{1,1500})/g;

/** Only http and https become links; everything else stays text. */
export function safeLink(href, label) {
  let url = null;
  try { url = new URL(href); } catch { /* not a URL */ }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  return h('a', { href: url.href, rel: 'noopener noreferrer', target: '_blank' }, label);
}

export function inline(text, depth) {
  const d = depth || 0;
  if (d > 3) return [text];
  const out = [];
  let last = 0;
  INLINE.lastIndex = 0;
  const re = d === 0 ? INLINE : new RegExp(INLINE.source, 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    const at = re.lastIndex;
    let node = null;
    let end = at;
    // snake_case and 2*3*4 are not emphasis
    if ((m[6] !== undefined || m[7] !== undefined) && m.index > 0 && /[\w*]/.test(text[m.index - 1])) { re.lastIndex = m.index + 1; continue; }
    // nor is mcp__server__tool
    if (m[4] !== undefined && ((m.index > 0 && /\w/.test(text[m.index - 1])) || /^\.?\w/.test(text.slice(at, at + 2)))) { re.lastIndex = m.index + 2; continue; }
    if (m[2] !== undefined) node = h('code', null, m[2].trim() || m[2]);
    else if (m[3] !== undefined) node = h('strong', null, inline(m[3], d + 1));
    else if (m[4] !== undefined) node = h('strong', null, inline(m[4], d + 1));
    else if (m[5] !== undefined) node = h('s', null, inline(m[5], d + 1));
    else if (m[6] !== undefined) node = h('em', null, inline(m[6], d + 1));
    else if (m[7] !== undefined) node = h('em', null, inline(m[7], d + 1));
    else if (m[8] !== undefined) node = safeLink(m[9], frag(inline(m[8], d + 1))) || h('span', null, m[8] + ' (' + m[9] + ')');
    else if (m[10] !== undefined) {
      let u = m[10].replace(/[.,;:!?*_]+$/, '');
      if (u.endsWith(')') && !u.includes('(')) u = u.replace(/\)+$/, '');
      end = m.index + u.length;
      node = safeLink(u, u);
    }
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(node || text.slice(m.index, end));
    last = end;
    re.lastIndex = Math.max(end, m.index + 1);
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const RE_LIST = /^(\s{0,24})([-*+]|\d{1,6}[.)])\s+(.*)$/;
const RE_BREAK = /^\s{0,3}(```|~~~|#{1,6}\s|>|\||([-*_])\s*(\2\s*){2,}$)/;

function paragraph(lines) {
  const kids = [];
  lines.forEach((line, i) => {
    if (i) {
      // a line that ends early was broken on purpose; long lines were only wrapped
      const prev = lines[i - 1];
      kids.push(prev.length < 60 || /( {2}|\\)$/.test(prev) ? h('br') : ' ');
    }
    kids.push(inline(line.trim().replace(/\\$/, '')));
  });
  return h('p', null, kids);
}

function list(L, start) {
  const first = RE_LIST.exec(L[start]);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const el = h(ordered ? 'ol' : 'ul', ordered && parseInt(first[2], 10) !== 1 ? { start: parseInt(first[2], 10) } : null);
  let i = start;
  let li = null;
  let gap = false;
  while (i < L.length) {
    const line = L[i];
    if (!line.trim()) { gap = true; i++; if (i < L.length && !RE_LIST.test(L[i]) && !/^\s{2,}/.test(L[i])) break; continue; }
    const m = RE_LIST.exec(line);
    if (m && m[1].length <= base + 1) {
      if (m[1].length < base - 1 || /\d/.test(m[2]) !== ordered) break;
      const task = /^\[( |x|X)\]\s+(.*)$/.exec(m[3]);
      li = h('li', null, task ? [h('span', { class: 'task' + (task[1] === ' ' ? '' : ' task--done'), 'aria-hidden': 'true' }), inline(task[2])] : inline(m[3]));
      el.append(li);
      i++;
    } else if (m && li) {
      const sub = list(L, i);
      li.append(sub.el);
      i = sub.next;
    } else if (/^\s*(```|~~~)/.test(line) && li) {
      const f = fence(L, i);
      li.append(f.el);
      i = f.next;
    } else {
      if (RE_BREAK.test(line) || (gap && !/^\s{2,}/.test(line)) || !li) break;
      li.append(gap ? h('br') : ' ', ...inline(line.trim()));
      i++;
    }
    gap = false;
  }
  return { el, next: Math.max(i, start + 1) };
}

function fence(L, start) {
  const m = /^(\s*)(```+|~~~+)/.exec(L[start]);
  const buf = [];
  let i = start + 1;
  while (i < L.length && !L[i].trim().startsWith(m[2])) buf.push(m[1] && L[i].startsWith(m[1]) ? L[i++].slice(m[1].length) : L[i++]);
  return { el: h('pre', { tabindex: 0 }, h('code', null, buf.join('\n'))), next: i + 1 };
}

function cells(row) {
  const out = [''];
  const src = row.trim();
  for (let i = src[0] === '|' ? 1 : 0; i < src.length; i++) {
    if (src[i] === '\\' && src[i + 1] === '|') { out[out.length - 1] += '|'; i++; } else if (src[i] === '|') { if (i < src.length - 1) out.push(''); } else out[out.length - 1] += src[i];
  }
  return out.slice(0, 24).map((c) => c.trim());
}

/** Markdown text -> DocumentFragment. */
export function md(source) {
  const L = clean(source).split('\n');
  const out = frag();
  let i = 0;
  while (i < L.length) {
    const line = L[i];
    if (!line.trim()) { i++; continue; }
    if (/^\s{0,3}(```|~~~)/.test(line)) { const f = fence(L, i); out.append(f.el); i = f.next; continue; }
    const hd = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (hd) {
      let text = hd[2].trimEnd();
      if (text.endsWith(' #') || text.endsWith('##')) { let e = text.length; while (e && text[e - 1] === '#') e--; text = text.slice(0, e).trimEnd(); }
      out.append(h(hd[1].length <= 2 ? 'h3' : 'h4', null, inline(text)));
      i++;
      continue;
    }
    if (/^\s{0,3}([-*_])\s*(\1\s*){2,}$/.test(line)) { out.append(h('hr')); i++; continue; }
    if (/^\s{0,3}\|/.test(line) && i + 1 < L.length && /^\s{0,3}\|?\s*:?-{1,}:?\s*(\||$)/.test(L[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < L.length && /^\s{0,3}\|/.test(L[i])) rows.push(cells(L[i++]));
      out.append(h('div', { class: 'tablewrap', tabindex: 0 }, h('table', null,
        h('thead', null, h('tr', null, head.map((c) => h('th', { scope: 'col' }, inline(c))))),
        h('tbody', null, rows.map((r) => h('tr', null, r.map((c) => h('td', null, inline(c)))))))));
      continue;
    }
    if (RE_LIST.test(line)) { const l = list(L, i); out.append(l.el); i = l.next; continue; }
    if (/^\s{0,3}>/.test(line)) {
      const buf = [];
      while (i < L.length && /^\s{0,3}>/.test(L[i])) buf.push(L[i++].replace(/^\s{0,3}>\s?/, ''));
      out.append(h('blockquote', null, paragraph(buf.filter((x) => x.trim()))));
      continue;
    }
    const buf = [];
    while (i < L.length && L[i].trim() && (buf.length === 0 || (!RE_BREAK.test(L[i]) && !RE_LIST.test(L[i])))) buf.push(L[i++]);
    out.append(paragraph(buf));
  }
  return out;
}
