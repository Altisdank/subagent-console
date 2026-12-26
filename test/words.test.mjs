// The pane cannot import JSON, so app/hooks/strings.ts repeats wording from app/web/copy.json. Keep them equal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const page = JSON.parse(read('app/web/copy.json'));
const each = (table, fn) => { for (const [group, words] of Object.entries(table)) for (const [key, value] of Object.entries(words)) fn(group, key, value); };

test('the pane and the web page use the same words', () => {
  const src = read('app/hooks/strings.ts');
  const table = src.slice(src.indexOf('export const words = '), src.indexOf('export type Words')).replace('export const words =', 'return');
  const pane = new Function(table)();
  let compared = 0;
  each(pane, (group, key, value) => {
    if (group === 'pane') return; // what only the pane says
    compared++;
    assert.equal(value, page[group] && page[group][key], `${group}.${key}`);
  });
  assert.ok(compared > 100, 'compared ' + compared);
});

test('one table, in English, with both forms of every count', () => {
  each(page, (group, key, value) => {
    assert.equal(typeof value, 'string', `${group}.${key} is one text, not one per language`);
    assert.doesNotMatch(value, /[åäöÅÄÖ]/, `${group}.${key} is in English`);
    if (key.endsWith('_one')) assert.ok(page[group][key.replace(/_one$/, '_other')], `${group}.${key} has a form for many`);
  });
});

test('the pane and the web page give a subagent the same name and job', () => {
  const tables = (p) => [...read(p).matchAll(/^const (?:NAMES|JOBS) = [^]*?(?=^export|\n\])/gm)].map(([table]) => table.replace(/[;.]\n|\n/g, '').toLowerCase());
  const names = tables('app/hooks/staff.ts');
  assert.ok(names.join('').includes('builder'));
  assert.deepEqual(names, tables('app/web/ui/pods.mjs'));
});
