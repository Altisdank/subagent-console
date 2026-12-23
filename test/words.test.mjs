// The pane cannot import JSON, so app/hooks/strings.ts repeats wording from app/web/copy.json. Keep them equal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('the pane and the web page use the same words', () => {
  const src = read('app/hooks/strings.ts');
  const plain = src.slice(0, src.indexOf('/** Anything but')).replace(/export type.*\n/g, '').replace('const en: Words =', 'const en =').replace(/export /g, '');
  const pane = new Function(plain + '\nreturn { sv, en };')();
  const page = JSON.parse(read('app/web/copy.json'));
  let compared = 0;
  for (const lang of ['sv', 'en']) {
    for (const [group, words] of Object.entries(pane[lang])) {
      if (group === 'pane') continue; // what only the pane says
      for (const [key, value] of Object.entries(words)) { compared++; assert.equal(value, page[lang][group][key], `${lang}.${group}.${key}`); }
    }
  }
  assert.ok(compared > 200, 'compared ' + compared);
});
