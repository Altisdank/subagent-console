// Choosing another conversation: projects, and in each the ones with subagents first.
import { h, icon, st } from './dom.mjs';
import { t, tn, num } from './i18n.mjs';
import { clean, lastFolder, when } from './format.mjs';
import { S, dirty, now } from './store.mjs';
import { agentCount, runningCount } from './data.mjs';
import { sessionTitle } from './agentview.mjs';

const PER_PROJECT = 6;
let query = '';
const more = new Map();
let box = null;
let listEl = null;
let act = null;

export function mountPicker(root, actions) { box = root; act = actions; }

export function projectName(p) { return lastFolder(clean(p.label || p.slug || '')) || p.id; }

function row(s) {
  const n = agentCount(s);
  const run = runningCount(s);
  const sel = s.id === S.sessionId;
  return h('li', null, h('button', { class: 'pick__row' + (sel ? ' is-selected' : ''), type: 'button', 'aria-current': sel ? 'true' : null, data: { id: s.id }, on: { click: () => act.pick(s.id) } },
    run ? st('running') : h('span', { class: 'pick__dot' }),
    h('span', { class: 'pick__title' }, sessionTitle(s)),
    h('span', { class: 'pick__when' }, when(s.lastActivityAt, now())),
    h('span', { class: 'pick__info' }, n ? tn('roster.count', n) : t('conversation.noAgents'), run ? ', ' + t('conversation.running', { n: num(run) }) : '')));
}

function fill() {
  const q = query.trim().toLowerCase();
  const kids = [];
  const projects = (S.tree && S.tree.projects ? S.tree.projects : []).map((p) => {
    const list = (p.sessions || []).filter((s) => !q || sessionTitle(s).toLowerCase().includes(q) || projectName(p).toLowerCase().includes(q));
    const age = (a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0);
    const withAgents = list.filter((s) => agentCount(s) > 0).sort(age);
    const without = list.filter((s) => agentCount(s) === 0).sort(age);
    return { p, withAgents, without, top: withAgents.length ? withAgents[0].lastActivityAt || 0 : 0, any: list.length ? Math.max(...list.map((s) => s.lastActivityAt || 0)) : 0 };
  }).filter((x) => x.withAgents.length || x.without.length).sort((a, b) => b.top - a.top || b.any - a.any);
  for (const { p, withAgents, without } of projects) {
    const all = [...withAgents, ...without];
    const cur = all.findIndex((s) => s.id === S.sessionId);
    const max = Math.max(more.get(p.id) || PER_PROJECT, cur + 1);
    const shown = q ? all.slice(0, 60) : all.slice(0, max);
    kids.push(h('section', { class: 'pick__proj' }, h('h3', { title: clean(p.label || '') }, icon('folder'), projectName(p)), h('ul', null, shown.map(row)),
      shown.length < all.length && !q ? h('button', { class: 'linkbtn', type: 'button', on: { click: () => { more.set(p.id, shown.length + 20); fill(); } } }, tn('conversation.showMore', Math.min(20, all.length - shown.length))) : null));
  }
  if (!kids.length) kids.push(h('p', { class: 'noneline' }, t('conversation.noMatch')));
  listEl.replaceChildren(...kids);
}

export function drawPicker() {
  const open = S.popup === 'picker';
  if (box.hidden === !open && !open) return;
  if (!open) { box.hidden = true; box.replaceChildren(); listEl = null; return; }
  if (listEl) {
    const y = listEl.scrollTop;
    const id = listEl.contains(document.activeElement) && document.activeElement.dataset.id;
    fill();
    listEl.scrollTop = y;
    if (id) for (const b of listEl.querySelectorAll('[data-id]')) if (b.dataset.id === id) b.focus({ preventScroll: true });
    return;
  }
  query = '';
  listEl = h('div', { class: 'pick__list' });
  const input = h('input', { type: 'search', autocomplete: 'off', spellcheck: 'false', placeholder: t('conversation.search'), 'aria-label': t('conversation.search'), on: { input: (e) => { query = e.target.value; fill(); } } });
  box.replaceChildren(h('div', { class: 'pop__head' }, h('h2', { id: 'picker-title' }, t('conversation.pick')), h('button', { class: 'btn btn--quiet', type: 'button', on: { click: () => { S.popup = null; dirty('popups'); act.closed(); } } }, t('app.close'))),
    h('label', { class: 'search search--wide' }, icon('search'), input), listEl);
  fill();
  box.hidden = false;
  const sel = listEl.querySelector('.is-selected');
  if (matchMedia('(pointer: fine)').matches) input.focus(); else if (sel) sel.focus({ preventScroll: true });
  if (sel) sel.scrollIntoView({ block: 'nearest' });
}
