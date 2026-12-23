// The frame around the columns: top bar, banners, the symbol key, and the start and error screens.
import { h, icon, st, brandMark } from './dom.mjs';
import { t, tx, getLang, setLang } from './i18n.mjs';
import { full, when } from './format.mjs';
import { S, dirty, dirtyAll, isLive, isPhone, prefs, session } from './store.mjs';
import { busyCount } from './data.mjs';
import { sessionTitle } from './agentview.mjs';
import { projectName } from './picker.mjs';
import { canReadDrops } from '../sources/folder.mjs';

const R = {};
let act = null;

export function mountChrome(app, actions) {
  act = actions;
  const root = document.documentElement;
  R.skip = h('a', { class: 'skip', href: '#steps', on: { click: (e) => { e.preventDefault(); const x = document.getElementById('steps'); if (x) x.focus(); } } });
  R.claude = h('span', { class: 'brand__for' });
  R.brand = h('button', { class: 'brand', type: 'button', on: { click: () => act.home() } }, brandMark(), h('span', { class: 'brand__name' }, 'Subagent Console ', R.claude));
  R.title = h('span', { class: 'session__title' });
  R.proj = h('span', { class: 'session__proj' });
  R.session = h('button', { class: 'session', type: 'button', id: 'session-btn', 'aria-haspopup': 'dialog', on: { click: (e) => { e.stopPropagation(); S.popup = S.popup === 'picker' ? null : 'picker'; dirty('popups', 'roster'); } } }, R.title, R.proj, icon('down'));
  R.live = h('span', { class: 'live', role: 'status' });
  R.langText = h('span', { class: 'long' });
  R.lang = h('button', { class: 'btn btn--quiet btn--lang', type: 'button', on: { click: () => { prefs.set('lang', setLang(getLang() === 'sv' ? 'en' : 'sv')); root.lang = getLang(); dirtyAll(); } } }, icon('globe'), R.langText);
  R.theme = h('button', { class: 'btn btn--quiet btn--icon', type: 'button', id: 'theme', on: { click: () => { root.dataset.theme = theme() === 'dark' ? 'light' : 'dark'; prefs.set('theme', root.dataset.theme); dirty('chrome'); } } });
  R.bar = h('header', { class: 'topbar' }, R.brand, R.session, h('span', { class: 'topbar__space' }), R.live, h('div', { class: 'topbar__actions' }, R.lang, R.theme));
  R.banner = h('div', { class: 'banner', role: 'status', hidden: true });
  R.legend = h('div', { class: 'pop pop--legend', id: 'legend', role: 'dialog', 'aria-labelledby': 'legend-title', hidden: true });
  R.picker = h('div', { class: 'pop pop--picker', id: 'picker', role: 'dialog', 'aria-labelledby': 'picker-title', hidden: true });
  R.scrim = h('div', { class: 'scrim', hidden: true, on: { click: closePopup } });
  R.start = h('div', { class: 'start', hidden: true });
  // one file input for the start screen and for reading the folder again
  R.input = h('input', { type: 'file', class: 'sr', webkitdirectory: true, multiple: true, tabindex: -1, 'aria-hidden': 'true', on: { change: (e) => { if (e.target.files.length) act.files([...e.target.files]); e.target.value = ''; } } });
  app.append(R.skip, R.bar, R.banner);
  document.body.append(R.scrim, R.legend, R.picker, R.input);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => dirty('chrome'));
  return { start: R.start, picker: R.picker };
}
export function theme() { return document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); }
export function closePopup() {
  if (!S.popup) return false;
  const back = document.getElementById(S.popup === 'picker' ? 'session-btn' : 'legend-btn');
  S.popup = null;
  dirty('popups', 'roster');
  if (back) back.focus({ preventScroll: true });
  return true;
}

export function drawChrome() {
  const dark = theme() === 'dark';
  document.title = t('app.fullName');
  R.skip.textContent = t('app.skipToSteps');
  R.claude.textContent = t('app.forClaude');
  R.brand.setAttribute('aria-label', t('app.fullName'));
  R.brand.title = t('app.tagline');
  R.langText.textContent = t('app.otherLanguage');
  R.lang.setAttribute('aria-label', t('app.otherLanguageLabel'));
  R.lang.title = t('app.otherLanguageLabel');
  R.theme.replaceChildren(icon(dark ? 'sun' : 'moon'));
  R.theme.title = t(dark ? 'app.themeToLight' : 'app.themeToDark');
  R.theme.setAttribute('aria-label', R.theme.title);

  const s = session();
  const ready = S.phase === 'ready' && Boolean(s);
  document.body.dataset.phase = S.phase;
  R.session.hidden = !ready;
  R.live.hidden = !ready;
  R.banner.hidden = true;
  if (!ready) return;
  R.title.textContent = sessionTitle(s);
  R.session.title = t('conversation.pick');
  R.proj.textContent = s.project ? projectName(s.project) : '';
  R.proj.title = s.project ? s.project.label || '' : '';
  const saved = S.source.savedAt;
  const state = S.conn.state;
  if (!isLive()) {
    R.live.replaceChildren(icon('clock'), h('span', null, saved ? t('app.savedCopy', { time: when(saved) }) : t('app.savedCopy', { time: '' }).trim()));
    R.live.title = saved ? full(saved) : '';
    R.banner.className = 'banner';
    R.banner.replaceChildren(icon('clock'), h('span', null, t('app.savedCopyNote', { time: when(saved || Date.now()) })));
    if (S.source.kind === 'folder') R.banner.append(h('button', { class: 'btn btn--small', type: 'button', on: { click: () => R.input.click() } }, t('start.again')));
    R.banner.hidden = !saved;
  } else if (state === 'live') {
    R.live.replaceChildren(st(busyCount(s) ? 'running' : 'quiet'), h('span', null, t('app.live')));
    R.live.title = t('app.liveTooltip');
  } else {
    R.live.replaceChildren(st('quiet'), h('span', null, t('app.reconnecting')));
    R.live.title = '';
    if (state === 'offline') {
      R.banner.className = 'banner banner--off';
      R.offline = h('span', null, offlineText());
      R.banner.replaceChildren(icon('alert'), h('span', null, h('b', null, t('error.offlineTitle') + '. '), R.offline), h('button', { class: 'btn btn--small', type: 'button', on: { click: () => act.retry() } }, t('error.offlineAction')));
      R.banner.hidden = false;
    }
  }
}
function offlineText() { const n = Math.max(0, Math.ceil(((S.conn.retryAt || 0) - Date.now()) / 1000)); return n ? t('error.offlineBody', { n }) : t('app.reconnecting'); }
export function tickChrome() { if (S.phase === 'ready' && S.conn.state === 'offline' && R.offline && R.offline.isConnected) R.offline.textContent = offlineText(); }

export function drawPopups() {
  const open = S.popup === 'legend';
  R.scrim.hidden = !S.popup;
  const btn = document.getElementById('session-btn');
  if (btn) btn.setAttribute('aria-expanded', String(S.popup === 'picker'));
  if (!open) { R.legend.hidden = true; return; }
  const key = (...k) => h('span', { class: 'keys' }, k.map((x) => h('kbd', null, x)));
  R.legend.replaceChildren(h('div', { class: 'pop__head' }, h('h2', { id: 'legend-title' }, t('app.help')), h('button', { class: 'btn btn--quiet', type: 'button', on: { click: closePopup } }, t('app.close'))),
    h('ul', { class: 'legend' }, ['running', 'quiet', 'completed', 'failed', 'killed', 'noResult', 'idle'].map((k) => h('li', null, st(k), h('b', null, t('status.' + k)), h('span', null, t('statusHelp.' + k))))),
    h('p', { class: 'pop__foot' }, t('roster.trackCaption')),
    h('div', { class: 'keysbox' }, h('h3', null, t('keys.title')), h('dl', null, [[['↑', '↓'], 'move'], [['Enter'], 'open'], [['/'], 'search'], [['Esc'], 'back']].map(([k, w]) => h('div', null, h('dt', null, key(...k)), h('dd', null, t('keys.' + w)))))));
  const wasHidden = R.legend.hidden;
  const link = document.getElementById('legend-btn');
  R.legend.style.top = !isPhone() && link ? Math.round(link.getBoundingClientRect().bottom + 8) + 'px' : '';
  R.legend.hidden = false;
  if (wasHidden) R.legend.querySelector('button').focus({ preventScroll: true });
}

/* ------------------------------------------------ start, loading, errors */

const F = () => h('code', null, '.claude');
export function drawScreens() {
  const el = R.start;
  const show = S.phase !== 'ready';
  el.hidden = !show;
  if (!show) { el.replaceChildren(); return; }
  if (S.phase === 'boot') { el.replaceChildren(h('div', { class: 'state', role: 'status' }, h('h3', null, t(S.reading ? 'start.reading' : 'loading.conversations')), h('div', { class: 'loadbar' }))); return; }
  if (S.phase === 'error') {
    const off = S.problem === 'offline';
    el.replaceChildren(h('div', { class: 'state state--error', role: 'alert' }, icon('alert'), h('h3', null, t(off ? 'error.offlineTitle' : 'error.logUnreadableTitle')), h('p', null, t(off ? 'error.stillRunning' : 'error.generic')), h('button', { class: 'btn btn--solid', type: 'button', on: { click: () => act.reboot() } }, t('error.retry'))));
    return;
  }
  if (S.phase === 'empty') { el.replaceChildren(h('div', { class: 'state' }, st('pending'), h('h3', null, t('empty.noConversationsTitle')), h('p', null, t('empty.noConversationsBody')))); return; }
  // the logs are on the computer: a phone has nothing to drag or choose
  if (isPhone() && matchMedia('(pointer: coarse)').matches) {
    el.replaceChildren(h('div', { class: 'startbox' }, h('div', { class: 'drop drop--pick' }, icon('folder', 'drop__icon'), h('h1', null, t('start.phoneTitle')), h('p', null, tx('start.phone', { folder: F() })))));
    return;
  }
  // where the browser refuses dropped folders the button comes first, and nobody is asked to drag
  const drops = canReadDrops();
  const refused = S.problem === 'no-drop';
  const wrong = S.problem === 'no-logs' || S.problem === 'not-found' || S.problem === 'unreadable';
  const other = !wrong && !refused && Boolean(S.problem);
  const pick = h('button', { class: 'btn' + (drops ? '' : ' btn--solid'), type: 'button', on: { click: () => R.input.click() } }, icon('folder'), t('start.pick'));
  el.replaceChildren(h('div', { class: 'startbox' },
    wrong ? h('div', { class: 'err start__err', role: 'alert' }, h('p', { class: 'err__title' }, t('start.wrongTitle')), h('p', null, tx('start.wrongBody', { folder: F(), projects: h('code', null, 'projects') }))) : null,
    other ? h('div', { class: 'err start__err', role: 'alert' }, h('p', null, t('error.generic'))) : null,
    refused ? h('div', { class: 'err start__err', role: 'alert' }, h('p', { class: 'err__title' }, t('start.noDropTitle')), h('p', null, t('start.noDropBody'))) : null,
    h('div', { class: 'drop' + (drops ? '' : ' drop--pick') }, icon('folder', 'drop__icon'),
      h('h1', null, h('span', { class: 'drop__idle' }, tx(drops ? 'start.title' : 'start.pickTitle', { folder: F() })), h('span', { class: 'drop__over' }, t('start.drop'))),
      h('p', null, t(drops ? 'start.body' : 'start.pickBody')),
      drops ? h('div', { class: 'drop__alt' }, h('span', null, t('start.or')), pick, h('span', null, t('start.pickNote') + ' ' + t('start.pickAsk')))
        : h('div', { class: 'drop__alt' }, pick, h('span', null, t('start.pickOnly') + ' ' + t('start.pickAsk')))),
    h('details', { class: 'fold start__where', open: true }, h('summary', null, icon('chevron', 'tool__chev'), h('span', null, t('start.whereTitle'))), h('p', null, tx('start.whereWindows', { path: h('code', null, '%USERPROFILE%'), folder: F() })), h('p', null, tx('start.whereMac', { folder: F() }))),
    h('p', { class: 'start__private' }, t('start.private'))));
}
