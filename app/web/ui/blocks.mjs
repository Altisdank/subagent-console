// Draws one block of the timeline. Text from the log only ever becomes text nodes.
import { h, icon, st, copyText } from './dom.mjs';
import { t, tn, tx, num, LOCALE } from './i18n.mjs';
import { clean, dur, durFine, full, hms, size, firstLine, plain } from './format.mjs';
import { inline, md } from './markdown.mjs';
import { S, dirty, cwd, session, agentById } from './store.mjs';
import { kindOf, stepIcon, sentence, resultLabel, diffOf, inputText } from './steps.mjs';
import { failed, visibleSteps, FOLD_AT } from './compose.mjs';
import { markOf, wordOf } from './status.mjs';

const LINES = 40;
const CHARS = 5000;
const MAX_SHOWN = 400000;

/* --------------------------------------------------------- small pieces */

export function copyButton(getText, label) {
  const word = h('span', null, label || t('app.copy'));
  const btn = h('button', { class: 'btn btn--quiet btn--small', type: 'button', on: { click: async (e) => {
    e.preventDefault();
    const ok = await copyText(getText());
    word.textContent = ok ? t('app.copied') : t('error.copyFailed');
    setTimeout(() => { word.textContent = label || t('app.copy'); }, ok ? 1400 : 4000);
  } } }, icon('copy'), word);
  return btn;
}

function chevron() { return icon('chevron', 'tool__chev'); }

/** A small note: thought for this long first. Only the time is known. */
function thoughtNote(ms, key) {
  if (!ms || ms < 1000) return null;
  const say = t(key, { duration: dur(ms) });
  return h('span', { class: 'blk__pre', title: say }, icon('dots'), h('span', { 'aria-hidden': 'true' }, dur(ms)), h('span', { class: 'sr' }, say));
}

function wrap(cls, b, node, body) {
  return h('li', { class: 'blk blk--' + cls, data: { key: b.key } },
    h('div', { class: 'blk__time' }, b.ts ? h('time', { title: full(b.ts) }, hms(b.ts)) : null, thoughtNote(b.pre, 'block.thinkingShort')),
    h('span', { class: 'blk__node' }, node),
    h('div', { class: 'blk__body' }, body));
}

/** Text that was shortened on the way here is fetched whole on request, and remembered. */
async function fetchWhole(ev) {
  const o = S.open;
  if (!o || o.full.has(ev.id)) return;
  o.full.set(ev.id, null);
  let text = null;
  try {
    if (ev.spill && ev.spill.name) text = (await S.source.toolResult(session().id, ev.spill.name)).text;
    else {
      const rows = await S.source.row(o.id, ev.at);
      const hit = (rows || []).find((e) => e.id === ev.id);
      if (hit) text = hit.text;
    }
  } catch { /* the part that is here stays */ }
  if (typeof text === 'string') o.full.set(ev.id, text); else o.full.delete(ev.id);
  dirty('timeline');
}
/** A saved copy holds only what was put in it: the rest of a shortened text cannot be fetched. */
function notInCopy(ev) { return Boolean(ev && (ev.truncated || ev.spill) && S.source.kind === 'snapshot'); }
export function wholeText(ev) { const o = S.open; return (o && o.full.get(ev.id)) || ev.text || ''; }

function toggleWide(key, ev, btn) {
  const o = S.open;
  if (o.wide.has(key)) {
    o.wide.delete(key);
    const blk = btn.closest('.blk, .report');
    if (blk && blk.getBoundingClientRect().top < 0) blk.scrollIntoView({ block: 'start' });
  } else { o.wide.add(key); if (ev && (ev.truncated || ev.spill) && !notInCopy(ev)) fetchWhole(ev); }
  dirty('timeline');
}

/** Long prose is cut at a fixed height with a way to the rest. */
function foldable(b, text, moreKey, limit) {
  const gone = notInCopy(b.ev);
  const long = text.length > limit || text.split('\n').length > limit / 55 || (b.ev.truncated && !gone);
  const flat = S.open.expand;
  const all = flat || S.open.wide.has(b.key);
  const body = h('div', { class: 'prose' + (long && !all ? ' prose--cut' : '') }, prose(text), gone ? h('p', { class: 'io__more' }, t('block.toolNotInCopy')) : null);
  if (!long || flat) { if (b.ev.truncated && !gone && !S.open.full.get(b.ev.id) && flat) return [body, moreButton()]; return body; }
  function moreButton() {
    return h('button', { class: 'linkbtn more', type: 'button', 'aria-expanded': all, data: { fk: 'more' + b.key }, on: { click: (e) => toggleWide(b.key, b.ev, e.currentTarget) } }, t(all ? 'app.showLess' : moreKey));
  }
  return [body, moreButton()];
}
function prose(text) { return text.length > 200000 ? h('pre', null, clean(text.slice(0, MAX_SHOWN))) : md(text); }

/* -------------------------------------------------------------- pictures */

const RE_MIME = /^image\/(png|jpeg|gif|webp)$/;
const RE_B64 = /^[A-Za-z0-9+/=\s]+$/;
/** Only real picture data becomes a picture, never an address. */
export function pictureUrl(p) {
  if (!p) return null;
  if (typeof p === 'string') return /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/.test(p) ? p : null;
  if (typeof p.src === 'string') return pictureUrl(p.src);
  const src = p.source || p;
  const mime = src.media_type || src.mediaType || src.mime || src.type;
  return RE_MIME.test(mime || '') && typeof src.data === 'string' && RE_B64.test(src.data) ? 'data:' + mime + ';base64,' + src.data : null;
}
function picturesIn(ev) {
  for (const k of ['imageData', 'pictures', 'images']) if (Array.isArray(ev[k])) return ev[k].map(pictureUrl).filter(Boolean);
  return [];
}
const watcher = typeof IntersectionObserver === 'function' ? new IntersectionObserver((list) => { for (const x of list) if (x.isIntersecting) { watcher.unobserve(x.target); if (x.target.scLoad) x.target.scLoad(); } }, { rootMargin: '300px' }) : null;

function thumbs(ev) {
  const o = S.open;
  const count = Array.isArray(ev.images) ? ev.images.length : Number(ev.images) || 0;
  const box = h('div', { class: 'thumbs' });
  const fill = (urls) => {
    box.replaceChildren(...(urls.length ? urls.map((u) => {
      const img = h('img', { alt: t('block.image'), decoding: 'async' });
      img.src = u;
      return h('button', { class: 'thumb', type: 'button', title: t('block.imageEnlarge'), 'aria-label': t('block.imageEnlarge'), on: { click: () => enlarge(u) } }, img);
    }) : [h('p', { class: 'io__more' }, t('block.imageMissing'))]));
  };
  const here = picturesIn(ev);
  if (here.length) { fill(here); return box; }
  if (o.pictures.has(ev.id)) { fill(o.pictures.get(ev.id)); return box; }
  for (let i = 0; i < Math.min(count, 6); i++) box.append(h('span', { class: 'thumb thumb--wait' }));
  box.scLoad = async () => {
    let urls = [];
    try { const rows = await S.source.row(o.id, ev.at); const hit = (rows || []).find((e) => e.id === ev.id); if (hit) urls = picturesIn(hit); } catch { /* shown as missing */ }
    o.pictures.set(ev.id, urls);
    fill(urls);
  };
  if (watcher) watcher.observe(box); else box.scLoad();
  return box;
}
function enlarge(url) {
  const img = h('img', { alt: t('block.image') });
  img.src = url;
  const box = h('dialog', { class: 'lightbox', 'aria-label': t('block.image') }, img, h('button', { class: 'btn btn--solid lightbox__close', type: 'button' }, t('app.close')));
  box.addEventListener('click', () => box.close());
  box.addEventListener('close', () => box.remove());
  document.body.append(box);
  box.showModal();
}

/* ------------------------------------------------------- an opened step */

function output(key, text, ev, numbered) {
  const wide = S.open.wide.has(key);
  const src = clean(text.length > MAX_SHOWN ? text.slice(0, MAX_SHOWN) : text).replace(/\n+$/, '');
  const lines = src.split('\n');
  const cut = lines.length > LINES || src.length > CHARS;
  const gone = notInCopy(ev);
  const partial = Boolean(ev && (ev.truncated || ev.spill) && !gone && !S.open.full.get(ev.id));
  let shown = lines;
  if (cut && !wide) {
    shown = [];
    let n = 0;
    for (const l of lines) { if (shown.length >= LINES || n > CHARS) break; shown.push(l.length > CHARS ? l.slice(0, CHARS) + '…' : l); n += l.length; }
  }
  const pre = h('pre', { tabindex: 0 });
  const nums = numbered && shown.length <= 3000 ? shown.map((l) => /^\s*(\d+)(?:\t|→)(.*)$/.exec(l)) : null;
  if (nums && nums[0]) shown.forEach((l, i) => { const m = nums[i]; pre.append(...(m ? [h('span', { class: 'ln' }, m[1]), m[2]] : [l]), '\n'); });
  else pre.append(shown.join('\n'));
  const act = h('button', { class: 'linkbtn', type: 'button', data: { fk: 'all' + key }, on: { click: (e) => toggleWide(key, ev, e.currentTarget) } });
  let more = null;
  if (wide && (cut || partial) && !partial) { act.textContent = t('app.showLess'); more = h('p', { class: 'io__more' }, act); } else if (cut || partial) {
    act.textContent = partial && ev.chars ? t('block.toolShowWhole', { size: size(ev.chars) }) : partial && ev.spill ? t('block.toolShowWhole', { size: ev.spill.size }) : t('block.toolShowAll', { n: num(lines.length) });
    more = h('p', { class: 'io__more' }, h('span', null, t('block.toolTruncated', { n: num(shown.length) })), act);
  }
  if (gone) more = [more, h('p', { class: 'io__more' }, t('block.toolNotInCopy'))];
  return [pre, more];
}
function io(title, copy, body, cls) {
  return h('div', { class: 'io' + (cls ? ' ' + cls : '') }, h('h4', null, h('span', null, title), copy ? copyButton(copy) : null), body);
}
function diffView(step) {
  const rows = diffOf(step).rows;
  const key = 'd:' + step.key;
  const wide = S.open.wide.has(key);
  // far from any change there is nothing to see: keep three lines around each one
  let near = rows.map(() => false);
  rows.forEach(([k], i) => { if (k !== 'ctx') for (let j = Math.max(0, i - 3); j <= Math.min(rows.length - 1, i + 3); j++) near[j] = true; });
  if (wide || !near.includes(true)) near = rows.map(() => true);
  const pre = h('pre', { tabindex: 0, class: 'diffbox' });
  let n = 0;
  let skipped = 0;
  rows.forEach(([k, text], i) => {
    if (!near[i] || (!wide && n >= LINES * 2)) { skipped++; return; }
    if (k === 'gap' || (i && !near[i - 1])) pre.append(h('span', { class: 'diff diff--gap' }, '…'));
    if (k === 'gap') return;
    n++;
    pre.append(h('span', { class: 'diff diff--' + k }, (k === 'add' ? '+' : k === 'del' ? '\u2212' : ' ') + ' ' + text));
  });
  const act = skipped || wide ? h('p', { class: 'io__more' }, h('button', { class: 'linkbtn', type: 'button', on: { click: (e) => toggleWide(key, null, e.currentTarget) } }, wide ? t('app.showLess') : t('block.toolShowAll', { n: num(rows.length) }))) : null;
  return [pre, act];
}
const errorText = (text) => text.replace(/<\/?tool_use_error>/g, '');
/** The line of a failed step that says what went wrong; output before it is only noise. */
export function errorLine(text) {
  const lines = clean(errorText(text)).split('\n').map((l) => l.trim()).filter((l) => l && !/^exit code \d+$/i.test(l));
  const none = /\b(?:errors?|fail(?:ed|ures?)?)\W{0,3}0\b|\b(?:0|no) (?:errors?|fail(?:ed|ures?)?)\b/i; // "# fail 0" is good news
  const hit = lines.slice(0, 400).find((l) => !none.test(l) && /\b(\w*error|errors|fail(ed|ure)?|exception|timed out|timeout|not found|no such|cannot|can't|denied|refused|does not exist|invalid|rejected)\b/i.test(l));
  return firstLine(hit || lines.find((l) => !none.test(l)) || '', 220);
}

function rawBox(step) {
  const slot = h('div', { class: 'raw' });
  const btn = h('button', { class: 'linkbtn', type: 'button', title: t('agent.rawDataTooltip'), 'aria-expanded': 'false' }, t('agent.rawData'));
  btn.addEventListener('click', async () => {
    if (slot.childElementCount) { slot.replaceChildren(); btn.setAttribute('aria-expanded', 'false'); return; }
    btn.setAttribute('aria-expanded', 'true');
    const parts = [step.call, step.result].filter((e, i, l) => e && l.indexOf(e) === i);
    const got = await Promise.all(parts.map(async (e) => {
      if (S.source.caps && S.source.caps.rawRow && e.at !== undefined) { try { const r = await S.source.row(S.open.id, e.at); if (r && r.length) return r; } catch { /* what is loaded will do */ } }
      return [e];
    }));
    const text = JSON.stringify(got.flat(), (k, v) => (typeof v === 'string' && v.length > 100000 ? v.slice(0, 100000) + '…' : v), 2);
    slot.replaceChildren(h('pre', { tabindex: 0 }, clean(text)));
  });
  return h('div', { class: 'rawrow' }, btn, slot);
}

function detail(step) {
  const { tool, result } = step;
  const i = step.input || {};
  const out = [];
  const k = kindOf(tool);
  const isEdit = tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit';
  if (isEdit) out.push(io(t('block.changedTitle'), null, diffView(step)));
  else if (tool === 'Write') {
    const body = output('w:' + step.key, String(i.content || ''), null);
    if (/\.(md|txt)$/i.test(i.file_path || '') && body[0]) body[0].classList.add('wrapped'); // a letter reads badly sideways
    out.push(io(t('block.savedTitle'), () => String(i.content || ''), body));
  }
  else if (typeof i.command === 'string') out.push(io(t('block.toolCommand'), () => i.command, h('pre', { tabindex: 0, class: 'wrapped' }, clean(i.command))));
  else if (tool === 'Agent' || tool === 'Task') out.push(io(t('block.promptTitle'), () => String(i.prompt || ''), output('w:' + step.key, String(i.prompt || inputText(i)), null).map((x) => { if (x && x.tagName === 'PRE') x.classList.add('wrapped'); return x; })));
  else if (Object.keys(i).length) out.push(io(t('block.toolSent'), () => inputText(i), output('w:' + step.key, inputText(i), null)));
  if (result) {
    const bad = result.ok === false;
    const text = errorText(wholeText(result));
    const quiet = !bad && (isEdit || tool === 'Write');
    if (result.images) out.push(io(t('block.toolGotBack'), null, thumbs(result)));
    if (text.trim() && !quiet) {
      const body = output('r:' + step.key, text, result, tool === 'Read');
      if (k !== 'Read' && k !== 'Run' && body[0]) body[0].classList.add('wrapped');
      out.push(io(t('block.toolGotBack'), () => errorText(wholeText(result)), body, bad ? 'io--failed' : ''));
    } else if (!result.images && !quiet) out.push(io(t('block.toolGotBack'), null, h('p', { class: 'io__more' }, t('block.toolNoOutput'))));
  } else out.push(io(t('block.toolGotBack'), null, h('p', { class: 'io__more' }, t(step.open ? 'block.toolRunning' : 'block.toolNoAnswer'))));
  out.push(rawBox(step));
  return out;
}

/* --------------------------------------------------------------- a step */

export function isOpen(key) { const o = S.open; return o.expand ? !o.closed.has(key) : o.opened.has(key); }

export function childAgent(step) {
  const s = session();
  if (!s || !s.agents) return null;
  const id = step.result && step.result.agent && step.result.agent.agentId;
  return s.agents.find((a) => (step.callId && a.toolUseId === step.callId) || (id && a.agentId === id)) || null;
}

/** "Done in 2 min 34 s", or how the subagent is doing right now. */
function childWord(a) {
  const ms = markOf(a) === 'completed' && a.startedAt && a.endedAt ? a.endedAt - a.startedAt : 0;
  return ms ? t('block.doneIn', { duration: dur(ms) }) : wordOf(a);
}

function stepRow(step, act) {
  const bad = failed(step);
  const child = kindOf(step.tool) === 'Agent' ? childAgent(step) : null;
  const label = resultLabel(step, child ? { word: childWord(child) } : null);
  // a started subagent is a door, not a drawer: its task and its answer are on its own page
  if (child && !bad && !step.input.resume) {
    return h('div', { class: 'tool toolwrap toolwrap--link', data: { key: step.key } },
      h('div', { class: 'tool__sum tool__sum--link' }, icon(stepIcon(step)), h('span', { class: 'tool__what' }, sentence(step, cwd(), step.open)), h('span', { class: 'tool__res' }, label)),
      h('button', { class: 'btn btn--small', type: 'button', data: { fk: 'o' + step.key }, 'aria-label': t('agent.openAgent') + ' ' + clean(child.description), on: { click: () => act.go(child.id) } }, t('agent.openAgent')));
  }
  const took = step.result && step.result.durationMs ? t('block.stepTime', { time: hms(step.ts), duration: durFine(step.result.durationMs) }) : step.ts ? hms(step.ts) : '';
  const why = bad && step.result ? errorLine(step.result.text || '') : '';
  const box = h('details', { class: 'tool' + (bad ? ' tool--failed' : step.open ? ' tool--running' : ''), data: { key: step.key } },
    h('summary', { class: 'tool__sum', title: took, data: { fk: 's' + step.key } }, icon(stepIcon(step)),
      h('span', { class: 'tool__what' }, sentence(step, cwd(), step.open)),
      h('span', { class: 'tool__res' }, label), chevron(),
      why ? h('span', { class: 'tool__err' }, why) : null));
  const body = h('div', { class: 'tool__detail' });
  const fill = () => { if (!body.childElementCount) { body.append(...detail(step)); box.append(body); } };
  if (isOpen(step.key)) { box.open = true; fill(); }
  box.addEventListener('toggle', () => {
    const o = S.open;
    if (!o) return;
    if (box.open) { fill(); o.opened.add(step.key); o.closed.delete(step.key); act.opened(); } else { o.opened.delete(step.key); o.closed.add(step.key); }
  });
  const extra = [];
  if (step.result && step.result.images && !bad) extra.push(h('div', { class: 'tool__pics' }, thumbs(step.result)));
  return extra.length ? h('div', { class: 'toolwrap' }, box, extra) : box;
}

export function runSentence(steps, from, to) {
  const groups = {};
  for (const x of steps) {
    const k = kindOf(x.tool);
    const g = groups[k] || (groups[k] = new Set());
    const file = (k === 'Read' || k === 'Write') && (x.input.file_path || x.input.notebook_path);
    g.add(file || x.key);
  }
  const parts = Object.entries(groups).map(([k, g]) => [k, g.size]).sort((a, b) => b[1] - a[1]).map(([k, n]) => tn('tool.sum' + k, n));
  let list = new Intl.ListFormat(LOCALE, { style: 'long', type: 'conjunction' }).format(parts);
  list = list.charAt(0).toUpperCase() + list.slice(1) + '.';
  const bad = steps.filter(failed).length;
  const d = from && to ? to - from : 0;
  const head = d >= 1000 ? tn('block.runSteps', steps.length, { duration: dur(d) }) : tn('block.runStepsNoTime', steps.length);
  return [head + ' ' + list, bad ? h('span', { class: 'run__bad' }, ' ' + tn('roster.summaryFailed', bad)) : null];
}

/* ---------------------------------------------------------- the answer */

const splitKey = (k) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
/** A structured answer is laid out as headings and lists instead of code. */
function structured(v, depth) {
  if (v === null || v === undefined) return h('p', null, '–');
  if (typeof v === 'boolean') return h('p', null, t(v ? 'app.yes' : 'app.no'));
  if (typeof v !== 'object') return h('div', null, typeof v === 'string' ? md(v) : String(v));
  if (depth > 5) return h('pre', null, clean(JSON.stringify(v, null, 2)));
  if (Array.isArray(v)) {
    if (!v.length) return h('p', null, '–');
    return h('ul', null, v.map((x) => h('li', null, structured(x, depth + 1))));
  }
  return h('div', { class: 'fields' }, Object.entries(v).map(([k, x]) => {
    const words = splitKey(k);
    const name = words.charAt(0).toUpperCase() + words.slice(1);
    // short facts sit on one line with their name; texts and lists get a heading
    const brief = typeof x === 'number' || typeof x === 'boolean' || (typeof x === 'string' && !x.includes('\n') && x.length <= (depth ? 160 : 60));
    if (brief) return h('p', { class: 'field--line' }, h('span', null, name), typeof x === 'boolean' ? t(x ? 'app.yes' : 'app.no') : typeof x === 'string' ? inline(clean(x)) : String(x));
    return h('div', { class: 'field' }, h('h4', null, name), structured(x, depth + 1));
  }));
}
function answer(it) {
  const text = wholeText(it.ev);
  let v = it.ev.structured || null;
  if (it.ev.truncated && S.open.full.get(it.ev.id)) v = null;
  if (!v && /^\s*[{[]/.test(text)) { try { v = JSON.parse(text); } catch { v = null; } }
  return v && typeof v === 'object' ? structured(v, 0) : prose(text);
}

function reportCard(it) {
  if (it.ev.truncated && !notInCopy(it.ev)) fetchWhole(it.ev); // the one text nobody should have to ask twice for
  return h('section', { class: 'card report', 'aria-label': t('block.reportTitle') },
    h('header', { class: 'card__head' }, h('h3', null, t('block.reportTitle')), h('span', { class: 'card__note' }, t('block.reportNote')), copyButton(() => wholeText(it.ev))),
    h('div', { class: 'card__body' }, h('div', { class: 'prose' }, answer(it)), notInCopy(it.ev) ? h('p', { class: 'io__more' }, t('block.toolNotInCopy')) : null));
}

/* -------------------------------------------------------------- blocks */

export function blockSig(b, tail) {
  const o = S.open;
  const base = (S.open.expand ? 'x' : '') + (S.show.tools ? '' : 's') + (o.wide.has(b.key) ? 'w' : '') + (b.pre || 0) + '|' + (b.ts || '');
  switch (b.k) {
    case 'run': return base + (o.unfolded.has(b.key) ? 'u' : '') + (tail && b.steps.length > FOLD_AT ? 't' : '') + b.thought + b.steps.map((x) => {
      const child = kindOf(x.tool) === 'Agent' ? childAgent(x) : null;
      const w = ['w:', 'r:', 'd:'].map((p) => (o.wide.has(p + x.key) ? '1' : '')).join('.');
      return x.key + (x.result ? (x.result.ok === false ? 'x' : 'k') + (o.full.get(x.result.id) ? 'f' : '') : x.open ? '…' : '-') + w + (child ? child.id + markOf(child) + (markOf(child) === 'quiet' ? wordOf(child) : '') : '');
    }).join(',');
    case 'system': return base + b.events.length + Boolean(o.prev);
    case 'live': return base + b.text;
    case 'end': return base + b.mark;
    case 'older': case 'newer': return base + b.busy + b.n;
    case 'dropped': case 'unread': return base + b.n;
    default: return base + (b.ev && o.full.get(b.ev.id) ? 'f' : '') + (b.role || '');
  }
}

/** act: { opened(), go(agentId), unfold(key), older(), newer() } */
export function drawBlock(b, act, tail) {
  const o = S.open;
  switch (b.k) {
    case 'system': {
      const total = b.events.reduce((n, e) => n + (e.bytes || e.chars || 0), 0);
      const names = new Map();
      for (const e of b.events) { const k = e.name || e.subtype || 'system'; const g = names.get(k) || { n: 0, bytes: 0, text: '' }; g.n++; g.bytes += e.bytes || e.chars || 0; if (!g.text && e.text) g.text = e.text; names.set(k, g); }
      const say = o.prev ? t('block.systemPartial') : b.events.length === 1 ? t('block.systemInline', { size: size(total) }) : t('block.systemMany', { n: num(b.events.length), size: size(total) });
      return wrap('system', b, icon('layers'), h('details', { class: 'fold' }, h('summary', null, chevron(), h('span', null, say)),
        h('p', { class: 'fold__note' }, t('block.systemNote')),
        h('ul', { class: 'fold__list' }, [...names].map(([name, g]) => h('li', null, h('div', null, h('span', null, name.replace(/_/g, ' ') + (g.n > 1 ? ' (' + num(g.n) + ')' : '')), g.text ? h('p', { class: 'fold__text' }, clean(g.text)) : null), h('span', { class: 'num' }, size(g.bytes)))))));
    }
    case 'mail': {
      const from = b.ev.agentId ? (session().agents || []).find((x) => x.agentId === b.ev.agentId) : null;
      const name = clean((from && from.description) || b.ev.name || '');
      const title = b.sort === 'compact_summary' ? t('block.compactTitle') : b.sort === 'task_notification' || !name ? t('block.noticeTitle') : t(b.sort === 'agent_report' ? 'block.mailReport' : 'block.mailMessage', { name });
      return wrap('mail', b, icon(b.sort === 'compact_summary' ? 'layers' : 'say'), h('details', { class: 'fold fold--mail' }, h('summary', null, chevron(), h('span', null, title + ' '), h('span', { class: 'fold__peek' }, firstLine(plain(b.text), 90))), h('div', { class: 'prose' }, prose(wholeText(b.ev)))));
    }
    case 'prompt': {
      // what the person wrote themselves is known to them: one line, so that the task stands first
      if (b.role === 'before') return wrap('mail', b, icon('say'), h('details', { class: 'fold fold--mail' }, h('summary', null, chevron(), h('span', null, t('block.userPrompt') + ' '), h('span', { class: 'fold__peek' }, firstLine(plain(b.text), 90))), h('div', { class: 'prose' }, prose(wholeText(b.ev)))));
      const a = agentById(o.id);
      const parent = a && a.parentId && !/\.main$/.test(a.parentId) ? agentById(a.parentId) : null;
      const title = b.role === 'task' ? t('block.promptTitle') : b.role === 'later' ? t('block.followUpTitle') : t('block.userPrompt');
      const note = b.role === 'task' ? (a && a.workflow ? t('block.promptNoteFlow') : parent ? t('block.promptNoteAgent', { name: clean(parent.description) }) : t('block.promptNoteMain')) : '';
      return wrap('prompt', b, icon('brief'), h('section', { class: 'card' },
        h('header', { class: 'card__head' }, h('h3', null, title), note ? h('span', { class: 'card__note' }, note) : null),
        h('div', { class: 'card__body' }, b.ev.images ? thumbs(b.ev) : null, foldable(b, wholeText(b.ev), b.role === 'task' ? 'block.promptShowAll' : 'app.showMore', b.role === 'task' ? 900 : 500))));
    }
    case 'think': {
      const head = b.ms === null || b.ms < 1000 ? t('block.thinkingBrief') : t('block.thinkingFor', { duration: dur(b.ms) });
      if (b.state === 'update') return wrap('think', b, icon('dots'), h('div', { class: 'think' }, h('p', { class: 'think__head' }, t('block.thinkingUpdate')), h('div', { class: 'think__body' }, foldable(b, wholeText(b.ev), 'app.showMore', 1100))));
      if (!b.text) return wrap('think', b, icon('dots'), h('div', { class: 'think think--empty' }, h('p', { class: 'think__head', title: t('block.thinkingNotSaved') }, head)));
      return wrap('think', b, icon('dots'), h('div', { class: 'think' }, h('p', { class: 'think__head' }, head, b.state === 'summary' || b.state === 'highlights' ? h('span', { class: 'think__sort' }, t('block.thinkingSummary')) : null), h('div', { class: 'think__body' }, foldable(b, wholeText(b.ev), 'app.showMore', 1100))));
    }
    case 'text':
      return wrap('text', b, icon('say'), h('div', { 'aria-label': t('block.textLabel'), role: 'group' }, foldable(b, wholeText(b.ev), 'app.showMore', 1800)));
    case 'report':
      return wrap('report', b, icon('flag'), reportCard(b));
    case 'run': {
      const key = b.key;
      const flat = o.expand;
      const short = !S.show.tools;
      const canFold = !flat && (short || b.steps.length > FOLD_AT);
      const open = !canFold || o.unfolded.has(key);
      const shown = open ? b.steps : short ? [] : visibleSteps(b, tail);
      const rest = b.steps.length - shown.length;
      const head = b.steps.length >= 4 || short ? h('p', { class: 'run__head' }, h('span', null, runSentence(b.steps, b.ts, b.end)), thoughtNote(b.thought, 'block.runThought')) : null;
      const say = open ? t(short ? 'block.runHide' : 'block.runLess') : short ? t('block.runShow') : tn('block.runMore', rest);
      const more = canFold && (open || rest) ? h('button', { class: 'run__more', type: 'button', 'aria-expanded': open, data: { fk: 'run' + key }, on: { click: () => act.unfold(key) } }, chevron(), h('span', null, say)) : null;
      const rows = shown.map((x) => stepRow(x, act));
      const upside = tail && !open;
      return wrap('tools', b, icon(b.steps.length > 1 ? 'bolt' : stepIcon(b.steps[0])), h('div', { class: 'tools' + (upside ? ' tools--tail' : '') + (short && !open ? ' tools--short' : '') }, head, upside ? [more, rows] : [rows, more]));
    }
    case 'error': {
      if (b.source === 'interrupt') return wrap('end', b, st('killed'), h('p', { class: 'endmark' }, t('block.interrupted')));
      const text = clean(wholeText(b.ev));
      const line = firstLine(text, 300);
      return wrap('error', b, icon('alert'), h('div', { class: 'err', role: 'group' }, h('p', { class: 'err__title' }, t('block.errorTitle')), h('p', null, line),
        text.trim() !== line.trim() ? h('details', { class: 'fold' }, h('summary', null, chevron(), h('span', null, t('block.errorDetails'))), h('pre', null, text)) : null));
    }
    case 'live':
      return wrap('live', b, st(b.mark), h('p', { class: 'livenow' }, h('span', { class: 'livenow__head' }, t('block.liveTitle')), h('span', { class: 'livenow__what' }, b.nodes), h('span', { class: 'livenow__time', data: { since: b.since || '' } })));
    case 'end':
      return wrap('end', b, st(b.mark), h('p', { class: 'endmark' }, t(b.mark === 'completed' ? 'block.endCompleted' : b.mark === 'failed' ? 'block.endFailed' : 'block.endKilled', { time: hms(b.ts) })));
    case 'older': case 'newer':
      return h('li', { class: 'pager' }, h('button', { class: 'btn', type: 'button', disabled: b.busy, data: { fk: b.k }, on: { click: b.k === 'older' ? act.older : act.newer } }, b.busy ? t('loading.older') : t(b.k === 'older' ? 'agent.olderSteps' : 'agent.newerSteps')));
    case 'unread': return h('li', { class: 'hiddenline', data: { key: b.key } }, tn('block.unread', b.n));
    case 'dropped': return h('li', { class: 'hiddenline' }, tn('block.dropped', b.n));
    default: return h('li');
  }
}
