// Three small things. Without this file the page still works: all ways to start stand below each other.

/* ------------------------------------------------- the film, if there is one */

const film = document.getElementById('film');
const video = film.querySelector('video');
const noFilm = () => { film.hidden = true; };
if (video.error || video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) noFilm();
else video.querySelector('source').addEventListener('error', noFilm);

/* -------------------------------------------------------------- copy buttons */

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* not allowed: try the old way */ }
  const box = document.createElement('textarea');
  box.value = text;
  box.className = 'unseen';
  document.body.append(box);
  const before = document.activeElement;
  box.select();
  let done = false;
  try { done = document.execCommand('copy'); } catch { /* then the person has to do it */ }
  box.remove();
  if (before) before.focus({ preventScroll: true });
  return done;
}

for (const button of document.querySelectorAll('[data-copy]')) {
  const code = document.getElementById(button.dataset.copy);
  let timer;
  button.addEventListener('click', async () => {
    const done = await copy(code.textContent);
    if (!done) getSelection().selectAllChildren(code); // at least it is marked, ready for Ctrl+C
    button.textContent = done ? 'Copied' : 'Press Ctrl+C';
    document.getElementById('said').textContent = done ? 'Copied' : 'The line is selected. Press Ctrl+C to copy it.';
    clearTimeout(timer);
    timer = setTimeout(() => { button.textContent = 'Copy'; document.getElementById('said').textContent = ''; }, 2500);
  });
}

/* -------------------------------------- one way to start at a time, in tabs */

const box = document.querySelector('[data-tabs]');
const list = box.querySelector('[role="tablist"]');
const tabs = [...list.querySelectorAll('[role="tab"]')];
const panel = (tab) => document.getElementById(tab.getAttribute('aria-controls'));

function show(tab) {
  for (const t of tabs) {
    t.setAttribute('aria-selected', String(t === tab));
    t.tabIndex = t === tab ? 0 : -1;
    panel(t).hidden = t !== tab;
  }
  document.querySelector('.beside').hidden = tab !== tabs[0]; // the drawing shows where it opens on Windows
}

for (const tab of tabs) {
  const p = panel(tab);
  p.setAttribute('role', 'tabpanel');
  p.setAttribute('aria-labelledby', tab.id);
  p.querySelector('h3').classList.add('unseen'); // the tab says it now
  tab.addEventListener('click', () => show(tab));
}
list.addEventListener('keydown', (e) => {
  const at = tabs.indexOf(document.activeElement);
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (to === undefined || at < 0) return;
  e.preventDefault();
  const tab = tabs[(to + tabs.length) % tabs.length];
  show(tab);
  tab.focus();
});
box.classList.add('has-tabs');
list.hidden = false;
show(tabs[0]);

// Links such as #start-mac open that tab.
function follow() {
  const tab = tabs.find((t) => '#' + t.getAttribute('aria-controls') === location.hash);
  if (!tab) return;
  show(tab);
  panel(tab).scrollIntoView();
}
addEventListener('hashchange', follow);
// The same link a second time changes no address, so listen to the links too.
for (const a of document.querySelectorAll('a[href^="#start-"]')) a.addEventListener('click', () => { if (a.hash === location.hash) setTimeout(follow); });
follow();
