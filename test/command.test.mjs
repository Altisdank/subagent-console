// What a shell command is called in the list of steps, for people who do not read shell.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isShort, looksLikeCommand, readCommand } from '../app/web/ui/command.mjs';

const says = (cmd) => { const k = readCommand(cmd); return k && [k.kind, k.file || k.host || (k.files || []).join(' ') || ''].join(' ').trim(); };

test('commands in plain words', () => {
  for (const [cmd, want] of [
    ['cd /work/shop && npm test -- --watch=false 2>&1 | tail -40', 'tests'],
    ['node --test test/*.test.mjs', 'tests'],
    ['npm ci && npm run build', 'install'],
    ["cat > notes/plan.md <<'EOF'\n# Plan\nrm -rf everything; npm test\nEOF", 'write plan.md'],
    ["cat > run.js <<'E'\nconsole.log(1)\nE\nnode run.js", 'script run.js'],
    ['S=/tmp/x; sed -n "1,80p" $S/a.md; cat $S/b.md', 'read a.md b.md'],
    ['grep -rn "price;tax" src | head -20', 'search'],
    ['python3 -c "import json; print(1)"', 'snippet'],
    ['curl -s https://www.example.com/a?b=1 -o page.html', 'fetch example.com'],
    ['git status --short && git diff', 'changes'],
    ['git add -A; git commit -m "Fix the price; rows"', 'commit'],
    ["sed -i 's/a/b/' stock.csv", 'edit stock.csv'],
    ['ls -la /srv; du -sh /srv', 'list'],
    ['echo done >> log/build.txt', 'write build.txt'],
    ['cat a.txt 2>/dev/null', 'read a.txt'],
  ]) assert.equal(says(cmd), want, cmd);
});

test('what it does not recognise is left as it is, never guessed', () => {
  for (const cmd of ['terraform apply -auto-approve', 'ls && ./deploy-everything', 'cd /tmp', '', 'for f in *; do frobnicate "$f"; done']) assert.equal(readCommand(cmd), null, cmd);
});

test('short commands are readable as they are; words are not commands', () => {
  assert.ok(isShort('npm test') && isShort('git log --oneline'));
  assert.ok(!isShort('npm test && npm run build') && !isShort('x'.repeat(60)));
  for (const s of ['npm test', 'S=/tmp; cat $S/a', './run.sh', 'Get-Content x | more']) assert.ok(looksLikeCommand(s), s);
  for (const s of ['Run the tests', 'Count rows without a price', 'Compare old/new prices']) assert.ok(!looksLikeCommand(s), s);
});

test('odd input ends quickly and never throws', () => {
  const t0 = Date.now();
  for (const s of ['"'.repeat(20000), "'a".repeat(9000), '<<'.repeat(9000), '$('.repeat(9000), 'a='.repeat(9000), 'cat <<E\n'.repeat(3000), 'timeout -k '.repeat(2000), '\\'.repeat(9999)]) { readCommand(s); isShort(s); looksLikeCommand(s); }
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
});

test('every kind has words, now and afterwards', () => {
  const copy = JSON.parse(fs.readFileSync(new URL('../app/web/copy.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(copy.cmd), Object.keys(copy.cmdNow));
  for (const k of ['tests', 'install', 'commit', 'push', 'clone', 'script', 'snippet', 'write', 'edit', 'fetch', 'changes', 'git', 'read', 'search', 'folder', 'copy', 'move', 'remove', 'list', 'wait']) assert.ok(copy.cmd[k], k);
});
