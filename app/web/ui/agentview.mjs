// The middle column: header of the opened agent, its controls, the notices and the follow pill.
import { h, icon, st } from './dom.mjs';
import { t, tn, tx, num } from './i18n.mjs';
import { clean } from './format.mjs';
import { S, agentById, dirty, isPhone, prefs } from './store.mjs';
import { headLine, isActive, markOf } from './status.mjs';
import { copyButton } from './blocks.mjs';
import { mountTimeline, followNow, showReport, setStepQuery, searchSummary, needleNow, filterCounts, compose } from './timeline.mjs';
import { FILTERS } from './compose.mjs';
import { factRows } from './facts.mjs';
import { reopen } from './data.mjs';

const R = {}; // the fixed elements of this column
let act = null;
let lastHead = '';

const SNIPPET = '{\n  "showThinkingSummaries": true,\n  "env": {\n    "CLAUDE_CODE_FORWARD_SUBAGENT_TEXT": "1"\n  }\n}';
const FILTER_KEY = { errors: 'onlyErrors', commands: 'onlyCommands', files: 'onlyFiles', web: 'onlyWeb', text: 'onlyText', thoughts: 'onlyThoughts' };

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
  R.report = h('button', { class: 'btn', type: 'button', on: { click: showReport } });
  R.follow = h('button', { class: 'chip', type: 'button', on: { click: () => { if (S.open && S.open.follow) { S.open.follow = false; dirty('agent'); } else followNow(); } } });
  R.depth = h('div', { class: 'seg', role: 'group' }, ['short', 'medium', 'all'].map((d) => h('button', { class: 'seg__b', type: 'button', data: { depth: d }, on: { click: () => setDepth(d) } })));
  R.only = h('select', { class: 'select', id: 'only', on: { change: (e) => { S.only = e.target.value; if (S.open) { S.open.follow = false; S.open.from = null; S.open.until = null; S.open.jump = S.only === 'all' ? null : 'top'; } dirty('timeline', 'agent'); } } });
  R.onlyLabel = h('label', { class: 'agent__showlabel', for: 'only' });
  R.bar = h('div', { class: 'agent__bar' }, R.report, R.follow, R.depth, h('span', { class: 'only' }, R.onlyLabel, R.only));
  R.flag = h('button', { class: 'btn btn--quiet btn--icon', type: 'button', on: { click: showReport } }, icon('flag'));
  R.backrow = h('div', { class: 'agent__backrow' }, R.back, R.flag, R.find);
  R.head = h('header', { class: 'agent__head' }, h('div', { class: 'agent__top' }, h('div', { class: 'agent__title' }, R.mark, R.title), R.search), R.line, R.parent, R.bar);

  R.facts = h('details', { class: 'inlinefacts' });
  R.notice = h('div', { class: 'noticeslot' });
  R.reportSlot = h('div', { class: 'reportslot' });
  R.story = h('h3', { class: 'story' });
  R.empty = h('p', { class: 'noneline' });
  R.list = h('ol', { class: 'tl' });
  R.flow = h('div', { class: 'flow' }, R.reportSlot, R.facts, R.notice, R.story, R.empty, R.list);
  R.state = h('div', { class: 'stateslot' });
  R.scroll = h('div', { class: 'agent__scroll', id: 'steps', tabindex: -1 }, R.state, R.flow);
  R.pill = h('div', { class: 'pill', 'aria-live': 'polite' });
  root.append(R.backrow, R.head, R.scroll, R.pill);
  mountTimeline({ pane: root, scroll: R.scroll, flow: R.flow, report: R.reportSlot, story: R.story, list: R.list, empty: R.empty }, { go: act.go, top: showReport, depth: setDepth });
  R.root = root;
}

export function setDepth(d) {
  S.depth = d;
  prefs.set('depth', d);
  if (S.open) { S.open.opened.clear(); S.open.closed.clear(); }
  dirty('timeline', 'agent');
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
  if (!missing || S.depth === 'short' || S.stepQuery || S.only !== 'all') return null;
  const key = missing === thinks.length ? 'block.thinkingBannerAll' : 'block.thinkingBannerSome';
  return h('div', { class: 'notice', data: { key: 'notice' } }, icon('info'), h('div', null,
    h('p', null, t(key) + ' ', S.depth === 'medium' ? t('block.thinkingLegend') + ' ' : '', h('button', { class: 'linkbtn', type: 'button', 'aria-expanded': S.why, on: { click: () => { S.why = !S.why; dirty('agent'); } } }, t('block.thinkingWhy'))),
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
  const stamp = box ? [S.agentId, o && o.state, o && o.error, document.documentElement.lang, a && a.status].join() : '';
  if (R.state.dataset.stamp !== stamp) { R.state.dataset.stamp = stamp; R.state.replaceChildren(...(box ? [box] : [])); }
  R.flow.hidden = Boolean(box);
  R.head.hidden = !a;
  R.back.replaceChildren(icon('back'), t('app.backToAll'));
  R.find.hidden = !ready;
  if (!ready) R.flag.hidden = true;
  R.find.setAttribute('aria-label', t('agent.search'));
  if (!a) { R.pill.replaceChildren(); return; }

  const mark = markOf(a);
  const main = a.kind === 'main';
  const headStamp = [a.id, mark, document.documentElement.lang].join();
  if (lastHead !== headStamp) { lastHead = headStamp; R.mark.replaceChildren(st(mark)); }
  text(R.title, main ? t('conversation.main') : clean(a.description || a.agentId));
  text(R.line, main && a.description ? headLine(a) : headLine(a));
  const p = a.parentId && !/\.main$/.test(a.parentId) ? agentById(a.parentId) : null;
  R.parent.hidden = !p;
  if (p) R.parent.replaceChildren(...tx('roster.startedBy', { name: h('button', { class: 'linkbtn', type: 'button', on: { click: () => act.go(p.id) } }, clean(p.description)) }));

  R.bar.hidden = !ready;
  R.search.hidden = !ready;
  if (!ready) { R.pill.replaceChildren(); return; }
  if (!o.items) compose(o);
  const active = isActive(a);
  R.report.hidden = R.flag.hidden = !o.report || active;
  R.flag.setAttribute('aria-label', t('agent.jumpToReport'));
  R.report.replaceChildren(icon('flag'), h('span', null, t('agent.jumpToReport')));
  R.follow.hidden = !active || isPhone(); // on a phone the pill at the lower edge does this
  R.follow.setAttribute('aria-pressed', String(o.follow));
  R.follow.title = t('agent.followLiveTooltip');
  R.follow.replaceChildren(o.follow ? st(mark) : icon('arrow', 'keep'), h('span', null, t(o.follow ? 'agent.followingLive' : 'agent.followLive')));
  R.depth.setAttribute('aria-label', t('agent.depthLabel'));
  for (const b of R.depth.children) {
    const d = b.dataset.depth;
    text(b, t(d === 'short' ? 'agent.depthShort' : d === 'medium' ? 'agent.depthMedium' : 'agent.depthAll'));
    b.title = t(d === 'short' ? 'agent.depthShortHelp' : d === 'medium' ? 'agent.depthMediumHelp' : 'agent.depthAllHelp');
    b.setAttribute('aria-pressed', String(S.depth === d));
  }
  text(R.onlyLabel, t('agent.showOnly'));
  const counts = filterCounts(o);
  const optStamp = document.documentElement.lang + JSON.stringify(counts) + S.only;
  if (R.only.dataset.stamp !== optStamp) {
    R.only.dataset.stamp = optStamp;
    R.only.replaceChildren(h('option', { value: 'all' }, t('agent.onlyAll')), ...FILTERS.map((f) => h('option', { value: f, disabled: !counts[f] && S.only !== f }, t('agent.' + FILTER_KEY[f]) + ' (' + num(counts[f]) + ')')));
    R.only.value = S.only;
  }
  text(R.inputLabel, t('agent.search'));
  R.input.placeholder = t('agent.searchPlaceholder');
  text(R.hits, needleNow() ? (o.older ? '…' : searchSummary(o)) : '');

  R.scroll.setAttribute('aria-label', t('a11y.steps'));
  R.list.setAttribute('aria-label', t('a11y.steps'));
  text(R.story, t('agent.storyTitle'));
  text(R.empty, needleNow() ? t(o.older ? 'agent.partialSearch' : 'empty.searchNoHit', { query: S.stepQuery.trim() }) : t('agent.onlyEmpty'));
  const note = main && active ? null : thinkingNotice(o);
  const noteStamp = note ? [note.textContent, S.why, document.documentElement.lang].join() : '';
  if (R.notice.dataset.stamp !== noteStamp) { R.notice.dataset.stamp = noteStamp; R.notice.replaceChildren(...(note ? [note] : [])); }
  if (R.facts.dataset.agent !== a.id) { R.facts.dataset.agent = a.id; R.facts.open = false; }
  const factStamp = [a.id, a.rev, mark, o.items.length, document.documentElement.lang].join();
  if (R.facts.dataset.stamp !== factStamp) {
    const wasOpen = R.facts.open;
    R.facts.dataset.stamp = factStamp;
    R.facts.replaceChildren(h('summary', null, icon('chevron', 'tool__chev'), t('facts.title')), factRows(a, o, act));
    R.facts.open = wasOpen;
  }
  drawPill(o, a, active);
}

function drawPill(o, a, active) {
  let node = null;
  if (o.finished && o.report) node = h('button', { class: 'pill__b', type: 'button', on: { click: showReport } }, st(markOf(a)), h('span', null, t('agent.finishedWhilePaused')));
  else if (active && !o.follow && !needleNow()) {
    node = h('button', { class: 'pill__b', type: 'button', on: { click: followNow } }, icon('arrow'), h('span', null, o.fresh ? tn('agent.newSteps', o.fresh) + '. ' + t('agent.jumpToLatest') : t('agent.jumpToLatest')));
  } else if (active && o.follow && isPhone()) node = h('span', { class: 'pill__b pill__b--on' }, st(markOf(a)), h('span', null, t('agent.followingLive')));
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
    if (lastHead !== [a.id, markOf(a), document.documentElement.lang].join()) dirty('agent', 'timeline', 'facts');
  }
}
export function readableTitle(a) { return a.kind === 'main' ? t('conversation.main') : clean(a.description || a.agentId); }
export function sessionTitle(s) { return clean((s && s.title) || '').replace(/\s+/g, ' ').slice(0, 160) || t('conversation.untitled'); }
