// DOM helpers. Every string becomes a text node; nothing here parses markup.
const SVG = 'http://www.w3.org/2000/svg';
const BLOCKED = /^(on|style$|srcdoc$|innerhtml$|outerhtml$)/i;

function addKids(el, kids) {
  for (const k of kids) {
    if (k === null || k === undefined || k === false || k === true || k === '') continue;
    if (Array.isArray(k)) addKids(el, k);
    else el.append(k); // a node, or a string that becomes a text node
  }
  return el;
}

/** h('button', { class: 'btn', on: { click }, data: { id }, 'aria-pressed': true }, 'text', node, [nodes]) */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'on') for (const [name, fn] of Object.entries(v)) el.addEventListener(name, fn);
    else if (k === 'data') for (const [name, val] of Object.entries(v)) { if (val !== null && val !== undefined) el.dataset[name] = val; }
    else if (k === 'vars') for (const [name, val] of Object.entries(v)) el.style.setProperty(name, val);
    else if (BLOCKED.test(k)) throw new Error('blocked attribute ' + k);
    else el.setAttribute(k, v === true && !k.startsWith('aria-') ? '' : String(v));
  }
  return addKids(el, kids);
}

export function frag(...kids) { return addKids(document.createDocumentFragment(), kids); }

export function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, String(v));
  return addKids(el, kids);
}

/* ------------------------------------------------------------------ icons */

const P = (d) => ['path', { d }];
const DOT = (cx) => ['circle', { cx, cy: 8, r: 1.15, fill: 'currentColor', stroke: 'none' }];
const ICONS = {
  file: [P('M4 1.75h5l3 3v9.5H4z'), P('M9 1.75v3h3')],
  picture: [['rect', { x: 2.25, y: 3, width: 11.5, height: 10, rx: 1.25 }], ['circle', { cx: 5.6, cy: 6.4, r: 1.1 }], P('M2.75 11.5 6.5 8.75l2.25 1.75 2.5-2.5 2.5 2.25')],
  pencil: [P('M10.75 2.75l2.5 2.5-7.5 7.5-3 .5.5-3z'), P('M9.25 4.25l2.5 2.5')],
  terminal: [P('M3 4.5 7 8l-4 3.5M8.5 12H13')],
  search: [['circle', { cx: 7, cy: 7, r: 4.25 }], P('M10.25 10.25 13.5 13.5')],
  globe: [['circle', { cx: 8, cy: 8, r: 6 }], P('M2 8h12M8 2c2.1 2.2 2.1 9.8 0 12M8 2c-2.1 2.2-2.1 9.8 0 12')],
  branch: [['circle', { cx: 4, cy: 3.5, r: 1.75 }], ['circle', { cx: 4, cy: 12.5, r: 1.75 }], ['circle', { cx: 12, cy: 8, r: 1.75 }], P('M4 5.25v5.5M4 8h6.25')],
  spark: [P('M8 1.75 9.6 6.4 14.25 8 9.6 9.6 8 14.25 6.4 9.6 1.75 8 6.4 6.4z')],
  list: [P('M2.5 4.25l1.25 1.25L6 3.25M8.5 4.5h5M2.5 10.25l1.25 1.25L6 9.25M8.5 10.5h5')],
  plug: [P('M5.5 1.75v3M10.5 1.75v3M3.75 4.75h8.5v2.5a4.25 4.25 0 0 1-8.5 0zM8 11.5v2.75')],
  bolt: [P('M9 1.75 3.5 9h4l-1 5.25L12.5 7h-4z')],
  dots: [DOT(3.25), DOT(8), DOT(12.75)],
  say: [P('M2.75 3.25h10.5v7.5H7.5L4.5 13.5v-2.75H2.75z')],
  brief: [['rect', { x: 3.25, y: 2.75, width: 9.5, height: 11.5, rx: 1.25 }], P('M6 2.75v-1h4v1M6 7h4M6 9.75h4')],
  flag: [P('M3.5 14.25V2.25M3.5 3h8.25L10 5.75 11.75 8.5H3.5')],
  layers: [P('M8 2.25 13.75 5 8 7.75 2.25 5zM2.25 8 8 10.75 13.75 8M2.25 11 8 13.75 13.75 11')],
  alert: [P('M8 2.25 14.25 13.25H1.75z'), P('M8 6.5v3.25M8 11.55v.1')],
  info: [['circle', { cx: 8, cy: 8, r: 6 }], P('M8 7.25V11M8 4.95v.1')],
  sun: [['circle', { cx: 8, cy: 8, r: 3 }], P('M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.05 1.05M11.55 11.55l1.05 1.05M3.4 12.6l1.05-1.05M11.55 4.45l1.05-1.05')],
  moon: [P('M13.25 9.5A5.75 5.75 0 0 1 6.5 2.75 5.75 5.75 0 1 0 13.25 9.5z')],
  copy: [['rect', { x: 5.25, y: 5.25, width: 8, height: 8, rx: 1.25 }], P('M10.75 5.25V3.5a.75.75 0 0 0-.75-.75H3.5a.75.75 0 0 0-.75.75V10c0 .41.34.75.75.75h1.75')],
  check: [['path', { d: 'M3.25 8.6l3.1 3.1 6.4-7.2', 'stroke-width': 2 }]],
  clock: [['circle', { cx: 8, cy: 8, r: 6 }], P('M8 4.75V8l2.25 1.5')],
  chevron: [P('M6 3.5 10.5 8 6 12.5')],
  down: [P('M3.5 6 8 10.5 12.5 6')],
  back: [P('M10 3.5 5.5 8l4.5 4.5')],
  arrow: [P('M8 2.75v10.5M3.75 9 8 13.25 12.25 9')],
  close: [P('M4 4l8 8M12 4l-8 8')],
  folder: [P('M1.75 4h4.5l1.5 1.75h6.5v7.5H1.75z')],
  help: [['circle', { cx: 8, cy: 8, r: 6 }], P('M6.35 6.3a1.7 1.7 0 1 1 2.5 1.5c-.6.33-.85.7-.85 1.35M8 11.2v.1')],
};

// The shapes repeat hundreds of times in a long timeline: build once, then clone.
const cache = new Map();
function cached(key, build) {
  let el = cache.get(key);
  if (!el) { el = build(); cache.set(key, el); }
  return el.cloneNode(true);
}

export function icon(name, cls) {
  return cached('i:' + name + ':' + (cls || ''), () => s('svg', { class: 'icon' + (cls ? ' ' + cls : ''), viewBox: '0 0 16 16', 'aria-hidden': 'true' }, (ICONS[name] || ICONS.bolt).map(([tag, a]) => s(tag, a))));
}

const LINE = { fill: 'none', stroke: 'currentColor', 'stroke-width': 2.1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
const STATUS = {
  running: () => [s('circle', { class: 'st__halo', cx: 8, cy: 8, r: 7.5 }), s('circle', { class: 'st__lamp', cx: 8, cy: 8, r: 3.9 })],
  quiet: () => [s('circle', { class: 'st__dimlamp', cx: 8, cy: 8, r: 3.9 })],
  waiting: () => [s('rect', { x: 4.25, y: 3.5, width: 2.75, height: 9, rx: 1, fill: 'currentColor' }), s('rect', { x: 9, y: 3.5, width: 2.75, height: 9, rx: 1, fill: 'currentColor' })],
  idle: () => [s('path', { d: 'M12.9 9.9A5.6 5.6 0 0 1 6.1 3.1 5.6 5.6 0 1 0 12.9 9.9z', fill: 'currentColor' })],
  completed: () => [s('path', { d: 'M3.25 8.6l3.1 3.1 6.4-7.2', ...LINE })],
  failed: () => [s('path', { d: 'M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5', ...LINE })],
  killed: () => [s('rect', { x: 4, y: 4, width: 8, height: 8, rx: 1.5, fill: 'currentColor' })],
  noResult: () => [s('path', { d: 'M3.75 8h8.5', ...LINE })],
  pending: () => [s('circle', { cx: 8, cy: 8, r: 5.25, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-dasharray': '0.1 3.2', 'stroke-linecap': 'round' })],
};
STATUS.wasRunning = STATUS.quiet;

/** The status mark: always a shape of its own, always next to the word. */
export function st(status, cls) {
  const key = STATUS[status] ? status : 'pending';
  return cached('s:' + key + ':' + (cls || ''), () => s('svg', { class: 'st st--' + key + (cls ? ' ' + cls : ''), viewBox: '0 0 16 16', 'aria-hidden': 'true' }, STATUS[key]()));
}

export function brandMark() {
  return s('svg', { class: 'brand__mark', viewBox: '0 0 20 20', 'aria-hidden': 'true' },
    s('circle', { class: 'lit', cx: 3.6, cy: 4.7, r: 2.2 }), s('rect', { x: 8, y: 3.5, width: 10, height: 2.4, rx: 1.2 }),
    s('circle', { class: 'dim', cx: 3.6, cy: 10, r: 1.4 }), s('rect', { class: 'dim', x: 8, y: 8.8, width: 10, height: 2.4, rx: 1.2 }),
    s('circle', { class: 'dim', cx: 3.6, cy: 15.3, r: 1.4 }), s('rect', { class: 'dim', x: 8, y: 14.1, width: 7, height: 2.4, rx: 1.2 }));
}

/* -------------------------------------------------------- keyed updating */

/**
 * Make `parent` show `items`, reusing the element of every item whose signature did not change.
 * Unchanged elements are never touched, so open details, focus and selection survive an update.
 */
export function reconcile(parent, items, { key, sig, render }) {
  const old = parent.scRows || new Map();
  const next = new Map();
  const wanted = new Set(items.map(key));
  for (const [k, row] of old) if (!wanted.has(k)) { row.el.remove(); old.delete(k); }
  let at = parent.firstChild;
  for (const item of items) {
    const k = key(item);
    if (next.has(k)) continue;
    const g = sig(item);
    let row = old.get(k);
    if (row && row.sig !== g) {
      const active = document.activeElement;
      const fk = active && active !== document.body && row.el.contains(active) ? active.dataset.fk || '' : null;
      const el = render(item);
      if (at === row.el) at = el;
      row.el.replaceWith(el);
      row = { el, sig: g };
      if (fk) {
        const again = [...el.querySelectorAll('[data-fk]')].find((n) => n.dataset.fk === fk);
        if (again) again.focus({ preventScroll: true });
      }
    } else if (!row) row = { el: render(item), sig: g };
    next.set(k, row);
    if (row.el === at) at = at.nextSibling;
    else parent.insertBefore(row.el, at);
  }
  parent.scRows = next;
}

/** Copy text; falls back to a hidden textarea where the clipboard API is refused. */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* try the old way */ }
  try {
    const ta = h('textarea', { class: 'sr', readonly: true });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}
