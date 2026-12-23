// The middle column: header of the opened agent, its controls, the notices and the follow pill.
import { h, icon, st } from './dom.mjs';
import { t, tn, tx } from './i18n.mjs';
import { clean } from './format.mjs';
import { S, agentById, dirty, isPhone, prefs } from './store.mjs';
import { headLine, isActive, markOf } from './status.mjs';
import { copyButton } from './blocks.mjs';
import { mountTimeline, followNow, goTo, showReport, setStepQuery, searchSummary, needleNow, compose } from './timeline.mjs';
import { factRows } from './facts.mjs';
import { reopen } from './data.mjs';

const R = {}; // the fixed elements of this column
let act = null;
let lastHead = '';

const SNIPPET = '{\n  "showThinkingSummaries": true,\n  "env": {\n    "CLAUDE_CODE_FORWARD_SUBAGENT_TEXT": "1"\n  }\n}';
const SHOW_KEY = { tools: 'showTools', thoughts: 'showThoughts', system: 'showSystem' };

export function mountAgent(root, actions) {
  act = actions;
  R.back = h('button', { class: 'agent__back', type: 'button', on: { click: () => act.back() } });
  R.find = h('button', { class: 'btn btn--quiet btn--icon agent__find', type: 'button', on: { click: () => { root.classList.toggle('is-searching'); if (root.classList.contains('is-searching')) R.input.focus(); else clearSearch(); } } }, icon('search'));
  R.mark = h('span', { class: 'agent__mark' });
  R.title = h('h2', { id: 'agent-title', tabindex: -1 });
  R.input = h('input', { type: 'search', autocomplete: 'off', spellcheck: 'false', id: 'step-search', on: { input: (e) => { clearTimeout(R.timer); const v = e.target.value; R.timer = setTimeout(() => setStepQuery(v), 160); } } });
  R.inputLabel = h('span', { class: 'sr' });
  R.hits = h('span', { class: 'search__n', role: 'status' });
  R.search = h('label', { class: 'search' }, icon('search'), R.inputLabel, R.input, R.hits);
  R.line = h('p', { class: 'agent__line' });
  R.parent = h('p', { class: 'agent__parent' });
  R.report = h('button', { class: 'btn', type: 'button', on: { click: () => goTo(S.open && (S.open.report || S.open.problem)) } });
  R.follow = h('button', { class: 'chip', type: 'button', on: { click: () => { if (S.open && S.open.follow) { S.open.follow = false; dirty('agent'); } else followNow(); } } });
  R.expand = h('button', { class: 'btn btn--quiet agent__expand', type: 'button', on: { click: toggleAll } });
  R.only = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'true', on: { click: toggleFailed } }, icon('check'), h('span'));
  R.showLabel = h('span', { class: 'agent__showlabel', id: 'show-label' });
  R.show = h('div', { class: 'agent__show', role: 'group', 'aria-labelledby': 'show-label' }, R.showLabel, Object.keys(SHOW_KEY).map((k) => h('button', { class: 'chip', type: 'button', data: { show: k }, on: { click: () => toggleShow(k) } }, icon('check'), h('span'))));
  R.bar = h('div', { class: 'agent__bar' }, R.report, R.follow, R.expand, h('span', { class: 'sep' }), R.show, R.only);
  R.backrow = h('div', { class: 'agent__backrow' }, R.back, R.find);
  R.head = h('header', { class: 'agent__head' }, h('div', { class: 'agent__top' }, h('div', { class: 'agent__title' }, R.mark, R.title), R.search), R.line, R.parent, R.bar);

  R.facts = h('details', { class: 'inlinefacts' });
  R.notice = h('div', { class: 'noticeslot' });
  R.empty = h('p', { class: 'noneline' });
  R.list = h('ol', { class: 'tl' });
  R.flow = h('div', { class: 'flow' }, R.facts, R.notice, R.empty, R.list);
  R.state = h('div', { class: 'stateslot' });
  R.scroll = h('div', { class: 'agent__scroll', id: 'steps', tabindex: -1 }, R.state, R.flow);
  R.pill = h('div', { class: 'pill', 'aria-live': 'polite' });
  root.append(R.backrow, R.head, R.scroll, R.pill);
  mountTimeline({ pane: root, scroll: R.scroll, flow: R.flow, list: R.list, empty: R.empty }, { go: act.go });
  R.root = root;
}

function toggleShow(k) {
  S.show = { ...S.show, [k]: !S.show[k] };
  prefs.set('hide', Object.keys(S.show).filter((x) => !S.show[x]).join(' ') || null);
  dirty('timeline', 'agent');
}
/** Open every step and every long text of this agent, or fold them again. */
function toggleAll() {
  const o = S.open;
  if (!o) return;
  o.expand = !o.expand;
  o.opened.clear(); o.closed.clear(); o.unfolded.clear();
  dirty('timeline', 'agent');
}
/** Only the steps that failed, or all of them again. */
export function toggleFailed() {
  const o = S.open;
  if (!o) return;
  S.only = S.only === 'errors' ? 'all' : 'errors';
  o.follow = false; o.from = null; o.until = null; o.fromStart = false;
  o.jump = 'top';
  dirty('timeline', 'agent', 'facts');
}
export function focusSearch() {
  if (!S.open || S.open.state !== 'ready') return false;
  if (isPhone()) R.root.classList.add('is-searching');
  R.input.focus();
  R.input.select();
  return true;
}
/** true when there was a search to clear */
export function clearSearch() {
  R.root.classList.remove('is-searching');
  const had = Boolean(R.input.value);
  R.input.value = '';
  clearTimeout(R.timer);
  if (S.stepQuery) setStepQuery('');
  return had;
}

/* --------------------------------------------------------------- notices */

function thinkingNotice(o) {
  if (!o.items || S.noteClosed) return null;
  const thinks = o.items.filter((it) => it.k === 'think');
  const missing = thinks.filter((it) => !it.text).length;
  if (!missing || !S.show.thoughts || S.stepQuery || S.only !== 'all') return null;
  const key = missing === thinks.length ? 'block.thinkingBannerAll' : 'block.thinkingBannerSome';
  return h('div', { class: 'notice', data: { key: 'notice' } }, icon('info'), h('div', null,
    h('p', null, t(key) + ' ', t('block.thinkingLegend') + ' ', h('button', { class: 'linkbtn', type: 'button', 'aria-expanded': S.why, on: { click: () => { S.why = !S.why; dirty('agent'); } } }, t('block.thinkingWhy'))),
    S.why ? whyBox() : null),
  h('button', { class: 'btn btn--quiet btn--icon notice__close', type: 'button', 'aria-label': t('app.close'), title: t('app.close'), on: { click: () => { S.noteClosed = true; S.why = false; prefs.set('note', '1'); dirty('agent', 'facts'); } } }, icon('close')));
}
function whyBox() {
  return h('div', { class: 'why' }, h('p', null, t('block.thinkingWhyText')), h('h4', null, t('block.thinkingHow')),
    h('p', null, tx('block.thinkingHowSteps', { file: h('code', null, 'settings.json'), folder: h('code', null, '.claude') })),
    h('div', { class: 'snippet' }, h('pre', { tabindex: 0 }, SNIPPET), copyButton(() => SNIPPET)),
    h('p', null, t('block.thinkingHowAsk')), h('p', null, tx('block.thinkingHowEnv', { env: h('code', null, 'env') })), h('p', null, t('block.thinkingHowNote')));
}

function stateBox(o, a) {
  if (!S.agentId) return h('div', { class: 'state' }, st('pending'), h('h3', null, t('empty.noSelectionTitle')), h('p', null, t('empty.noSelectionBody')));
  if (!o || o.state === 'loading') return h('div', { class: 'state', role: 'status' }, h('h3', null, t('loading.log')), h('div', { class: 'loadbar' }));
  if (o.state === 'error') {
    const gone = o.error === 'not-found';
    return h('div', { class: 'state state--error', role: 'alert' }, icon('alert'), h('h3', null, t(gone ? 'error.notFoundTitle' : o.error === 'offline' ? 'error.offlineTitle' : 'error.logUnreadableTitle')), h('p', null, t(gone ? 'error.notFoundBody' : o.error === 'offline' ? 'error.stillRunning' : 'error.logUnreadableBody')), h('button', { class: 'btn', type: 'button', on: { click: reopen } }, t('error.retry')));
  }
  if (!o.pages.some((p) => p.events.length)) return h('div', { class: 'state' }, st('pending'), h('h3', null, t(isActive(a) || (a && a.status === 'pending') ? 'empty.notStartedTitle' : 'status.noLog')), h('p', null, t(isActive(a) || (a && a.status === 'pending') ? 'empty.notStartedBody' : 'statusHelp.noLog')));
  return null;
}

/* --------------------------------------------------------------- drawing */

const text = (el, s) => { if (el.textContent !== s) el.textContent = s; };

export function drawAgent() {
  const o = S.open;
  const a = agentById(S.agentId);
  const ready = Boolean(o && o.state === 'ready' && a);
  const box = stateBox(o, a);
  const stamp = box ? [S.agentId, o && o.state, o && o.error, a && a.status].join() : '';
  if (R.state.dataset.stamp !== stamp) { R.state.dataset.stamp = stamp; R.state.replaceChildren(...(box ? [box] : [])); }
  R.flow.hidden = Boolean(box);
  R.head.hidden = !a;
  R.back.replaceChildren(icon('back'), t('app.backToAll'));
  R.find.hidden = !ready;
  R.find.setAttribute('aria-label', t('agent.search'));
  if (!a) { R.pill.replaceChildren(); return; }

  const mark = markOf(a);
  const main = a.kind === 'main';
  const headStamp = [a.id, mark].join();
  if (lastHead !== headStamp) { lastHead = headStamp; R.mark.replaceChildren(st(mark)); }
  text(R.title, main ? t('conversation.main') : clean(a.description || a.agentId));
  text(R.line, main && a.description ? headLine(a) : headLine(a));
  const p = a.parentId && !/\.main$/.test(a.parentId) ? agentById(a.parentId) : null;
  R.parent.hidden = !p;
  if (p) R.parent.replaceChildren(...tx('roster.startedBy', { name: h('button', { class: 'linkbtn', type: 'button', on: { click: () => act.go(p.id) } }, clean(p.description)) }));

  // the controls stay where they are while a log is read, so that nothing jumps
  R.bar.hidden = R.search.hidden = !ready && !(o && o.state === 'loading');
  text(R.showLabel, t('agent.show'));
  for (const b of R.show.querySelectorAll('.chip')) { b.setAttribute('aria-pressed', String(S.show[b.dataset.show])); text(b.lastChild, t('agent.' + SHOW_KEY[b.dataset.show])); }
  R.show.hidden = S.only === 'errors';
  R.only.hidden = S.only !== 'errors';
  text(R.only.lastChild, t('agent.onlyErrors'));
  text(R.expand, t(o && o.expand ? 'agent.collapseAll' : 'agent.expandAll'));
  text(R.inputLabel, t('agent.search'));
  R.input.placeholder = t('agent.searchPlaceholder');
  if (!ready) { R.report.hidden = R.follow.hidden = true; R.pill.replaceChildren(); R.pill.dataset.stamp = ''; return; }
  if (!o.items) compose(o);
  const active = isActive(a);
  const goal = active ? null : o.report || o.problem;
  R.report.hidden = !goal;
  if (goal) R.report.replaceChildren(icon(o.report ? 'flag' : 'alert'), h('span', null, t(o.report ? 'agent.jumpToReport' : 'agent.jumpToError')));
  R.follow.hidden = !active;
  R.follow.setAttribute('aria-pressed', String(o.follow));
  R.follow.title = t('agent.followLiveTooltip');
  R.follow.replaceChildren(icon('check'), h('span', null, t('agent.followLive')));
  text(R.hits, needleNow() ? (o.older ? '…' : searchSummary(o)) : '');

  R.scroll.setAttribute('aria-label', t('a11y.steps'));
  R.list.setAttribute('aria-label', t('a11y.steps'));
  text(R.empty, needleNow() ? t(o.older ? 'agent.partialSearch' : 'empty.searchNoHit', { query: S.stepQuery.trim() }) : t('agent.onlyEmpty'));
  const note = main && active ? null : thinkingNotice(o);
  const noteStamp = note ? [note.textContent, S.why].join() : '';
  if (R.notice.dataset.stamp !== noteStamp) { R.notice.dataset.stamp = noteStamp; R.notice.replaceChildren(...(note ? [note] : [])); }
  if (R.facts.dataset.agent !== a.id) { R.facts.dataset.agent = a.id; R.facts.open = false; }
  const factStamp = [a.id, a.rev, mark, o.items.length, S.only].join();
  if (R.facts.dataset.stamp !== factStamp) {
    const wasOpen = R.facts.open;
    R.facts.dataset.stamp = factStamp;
    R.facts.replaceChildren(h('summary', null, icon('chevron', 'tool__chev'), t('facts.title')), factRows(a, o, { ...act, failed: toggleFailed }));
    R.facts.open = wasOpen;
  }
  drawPill(o, a, active);
}

function drawPill(o, a, active) {
  let node = null;
  if (o.finished && o.report) node = h('button', { class: 'pill__b', type: 'button', on: { click: showReport } }, st(markOf(a)), h('span', null, t('agent.finishedWhilePaused')));
  else if (active && !o.follow && !needleNow()) {
    node = h('button', { class: 'pill__b', type: 'button', on: { click: followNow } }, icon('arrow'), h('span', null, o.fresh ? tn('agent.newSteps', o.fresh) + '. ' + t('agent.jumpToLatest') : t('agent.jumpToLatest')));
  }
  const stamp = node ? node.className + node.textContent : '';
  if (R.pill.dataset.stamp === stamp) return;
  R.pill.dataset.stamp = stamp;
  R.pill.replaceChildren(...(node ? [node] : []));
}

/** Once a second: the running clock in the header. */
export function tickAgent() {
  const a = agentById(S.agentId);
  if (a && isActive(a)) {
    text(R.line, headLine(a));
    if (lastHead !== [a.id, markOf(a)].join()) dirty('agent', 'timeline', 'facts');
  }
}
export function readableTitle(a) { return a.kind === 'main' ? t('conversation.main') : clean(a.description || a.agentId); }
export function sessionTitle(s) { return clean((s && s.title) || '').replace(/\s+/g, ' ').slice(0, 160) || t('conversation.untitled'); }
