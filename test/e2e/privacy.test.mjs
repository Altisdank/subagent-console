// Private values that real logs contain (e-mail, account ids, memory, system prompt, thinking
// signatures, keys next to the logs) are planted in the fake folder. None may reach the API, the
// page or a saved copy. The first test proves the planted values really are on disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CANARIES } from '../fixtures/gen-fixtures.mjs';
import { workspace, openPage, openAgent, steps, T, skip, until } from './harness.mjs';

const w = workspace();
test.after(() => w.close());
const fx = w.fixtures(['core']);
const M = fx.manifest;
const leaks = (text, set) => Object.entries(set).filter(([, v]) => text.includes(v)).map(([k]) => k);
const all = { ...CANARIES.never, ...CANARIES.notInCopies };

test('the planted values are on disk, where real logs have them', () => {
  let disk = '';
  for (const f of fs.readdirSync(fx.claudeDir, { recursive: true })) { const p = path.join(fx.claudeDir, String(f)); if (fs.statSync(p).isFile()) disk += fs.readFileSync(p, 'utf8'); }
  assert.deepEqual(leaks(disk, all), Object.keys(all));
});

test('API: every endpoint, every agent, every single row', async () => {
  const srv = await w.server(fx);
  const found = {};
  let answers = 0;
  const get = async (q) => {
    const r = await srv.get(q);
    answers++;
    for (const name of leaks(r.text, CANARIES.never)) (found[name] ||= new Set()).add(q.replace(/[0-9a-f-]{36}(\.\w+)?/, '<id>').replace(/\d+$/, '<row>'));
    return r.status === 200 && r.text.startsWith('{') ? JSON.parse(r.text) : null;
  };
  await get('/api/health');
  await get('/api/tree?agents=all');
  const lists = [];
  for (const s of Object.values(M.sessions)) { await get('/api/sessions/' + s.id); lists.push(`/api/sessions/${s.id}/events`); await get(`/api/sessions/${s.id}/tool-results/b0spilled1.txt`); }
  const ids = Object.values(M.agents).filter((a) => a.id).map((a) => a.id);
  for (const id of ids) { await get('/api/agents/' + id); lists.push(`/api/agents/${id}/events`); }
  for (const list of lists) {
    const page = await get(list + '?limit=2000');
    const id = page.id;
    for (const at of new Set(page.events.map((e) => e.at))) await get(`/api/agents/${id}/rows/${at}`);
  }
  for (const [name, value] of Object.entries(CANARIES.never)) {
    const r = JSON.parse((await srv.get('/api/search?limit=50&q=' + encodeURIComponent(value.slice(0, 60)))).text); // the answer repeats the question: look at the hits only
    if (r.hits.length) (found[name] ||= new Set()).add('/api/search finds it');
  }
  for (const q of ['/.credentials.json', '/../.claude/.credentials.json', '/api/sessions/..%2f..%2f.credentials/events', '/manifest.json']) await get(q);
  assert.ok(answers > 300, `only ${answers} answers were checked`);
  assert.deepEqual(Object.fromEntries(Object.entries(found).map(([k, v]) => [k, [...v]])), {});
});

test('page: everything opened, system rows included', { skip }, async () => {
  const srv = await w.server(fx);
  const { page, close } = await openPage(await w.browser(), srv.url);
  await openAgent(page, M.agents.attachments);
  await page.getByRole('button', { name: T('agent.depthAll'), exact: true }).or(page.getByRole('radio', { name: T('agent.depthAll'), exact: true })).first().click();
  // open whatever can be opened, also rows that load their content on demand
  for (let round = 0; round < 4; round++) {
    for (const b of await steps(page).locator('button[aria-expanded="false"], details:not([open]) > summary').all()) await b.click({ timeout: 1500 }).catch(() => {});
    await page.waitForTimeout(150);
  }
  await until(() => steps(page).innerText().then((t) => t.includes('12 procent')), 'the report');
  const html = await page.content();
  assert.deepEqual(leaks(html, CANARIES.never), []);
  await close();
});

test('saved copy: no private values, no injected context at all', async () => {
  const file = await w.exportCopy(fx, ['--session', M.sessions.current.id]);
  const html = fs.readFileSync(file, 'utf8');
  assert.ok(html.includes(M.agents.report.report.slice(0, 30)), 'the copy holds the real content');
  assert.deepEqual(leaks(html, all), []);
  assert.ok(html.length < 1_500_000, 'the 200 KB attachments stayed at home');
});

test('saved copy: secrets are masked unless asked otherwise', async () => {
  const secret = 'sk-ant-api03-' + 'Q'.repeat(40);
  fx.live.append('running', [{ do: 'say', text: 'Nyckeln är ' + secret }]);
  const masked = fs.readFileSync(await w.exportCopy(fx, ['--session', M.sessions.current.id]), 'utf8');
  assert.ok(masked.includes('Nyckeln är') && !masked.includes(secret));
});
