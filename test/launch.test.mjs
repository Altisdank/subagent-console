// Tests for scripts/launch.mjs. Run with: node --test test/launch.test.mjs
// They use two tiny fixtures in place of the real server and exporter, so they
// check the launcher's own promises: one report per run, exit code 0 always,
// a server that outlives the launcher, and a snapshot wherever a server cannot be.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const launcher = path.join(here, '..', 'scripts', 'launch.mjs')
const fixtures = path.join(here, 'fixtures')
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-console-test-'))
let counter = 0

function sandbox() {
  const dir = path.join(scratch, `case-${++counter}`)
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'cwd'), { recursive: true })
  return dir
}

function run(dir, args, extraEnv = {}) {
  const env = { ...process.env }
  // The tests decide the mode themselves, whatever kind of session runs them.
  delete env.SUBAGENT_CONSOLE_MODE
  delete env.CLAUDE_CODE_REMOTE
  Object.assign(env, {
    SUBAGENT_CONSOLE_STATE_DIR: path.join(dir, 'state'),
    SUBAGENT_CONSOLE_SERVER: path.join(fixtures, 'stub-server.mjs'),
    SUBAGENT_CONSOLE_EXPORTER: path.join(fixtures, 'stub-export.mjs'),
    CLAUDE_CODE_SESSION_ID: '11111111-2222-3333-4444-555555555555',
    ...extraEnv,
  })
  for (const [key, value] of Object.entries(extraEnv)) if (value === undefined) delete env[key]
  const result = spawnSync(process.execPath, [launcher, ...args], { cwd: path.join(dir, 'cwd'), env, encoding: 'utf8', timeout: 30000 })
  const fields = {}
  for (const line of result.stdout.split('\n')) {
    const at = line.indexOf(': ')
    if (at > 0) fields[line.slice(0, at)] = line.slice(at + 2)
  }
  return { status: result.status, stdout: result.stdout, fields }
}

after(() => {
  // Stop anything a failed test left running, then remove the scratch folder.
  for (const name of fs.readdirSync(scratch)) run(path.join(scratch, name), ['stop'])
  fs.rmSync(scratch, { recursive: true, force: true })
})

test('status says not-running when nothing was started', () => {
  const dir = sandbox()
  const { status, stdout, fields } = run(dir, ['status', '--mode', 'local'])
  assert.equal(status, 0)
  assert.ok(stdout.startsWith('SUBAGENT-CONSOLE-RESULT\n'))
  assert.equal(fields.result, 'not-running')
})

test('open starts a server that outlives the launcher, reuses it, and stop ends it', () => {
  const dir = sandbox()
  const first = run(dir, ['open', '--mode', 'local', '--no-browser', '--port', '0'])
  assert.equal(first.status, 0)
  assert.equal(first.fields.result, 'started')
  assert.match(first.fields.url, /^http:\/\/127\.0\.0\.1:\d+\/\?session=11111111-2222-3333-4444-555555555555$/)
  const pid = Number(first.fields.pid)
  assert.doesNotThrow(() => process.kill(pid, 0), 'the server is still alive after the launcher exited')

  const state = JSON.parse(fs.readFileSync(path.join(dir, 'state', 'server.json'), 'utf8'))
  assert.equal(state.root, path.resolve(here, '..'))

  const second = run(dir, ['open', '--mode', 'local', '--no-browser'])
  assert.equal(second.fields.result, 'already-running')
  assert.equal(Number(second.fields.pid), pid)

  assert.equal(run(dir, ['status']).fields.result, 'running')
  assert.equal(run(dir, ['stop']).fields.result, 'stopped')
  assert.equal(run(dir, ['status']).fields.result, 'not-running')
  assert.equal(fs.existsSync(path.join(dir, 'state', 'server.json')), false)
})

test('a server started by another copy of the plugin is replaced', () => {
  const dir = sandbox()
  const first = run(dir, ['open', '--mode', 'local', '--no-browser', '--port', '0'])
  const stateFile = path.join(dir, 'state', 'server.json')
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  fs.writeFileSync(stateFile, JSON.stringify({ ...state, root: '/somewhere/else/old-version' }))
  const second = run(dir, ['open', '--mode', 'local', '--no-browser', '--port', '0'])
  assert.equal(second.fields.result, 'started')
  assert.notEqual(second.fields.pid, first.fields.pid)
  run(dir, ['stop'])
})

test('a stale state file does not count as a running server', () => {
  const dir = sandbox()
  fs.writeFileSync(path.join(dir, 'state', 'server.json'), JSON.stringify({ app: 'subagent-console', pid: 999999, port: 9 }))
  assert.equal(run(dir, ['status']).fields.result, 'not-running')
})

test('in a cloud session open writes a snapshot into a folder git ignores', () => {
  const dir = sandbox()
  const { status, fields } = run(dir, ['open'], { CLAUDE_CODE_REMOTE: 'true' })
  assert.equal(status, 0)
  assert.equal(fields.result, 'snapshot')
  assert.equal(fields.mode, 'cloud')
  const folder = path.join(fs.realpathSync(path.join(dir, 'cwd')), '.subagent-console')
  assert.equal(path.dirname(fs.realpathSync(fields.file)), folder)
  assert.equal(fs.readFileSync(path.join(folder, '.gitignore'), 'utf8'), '*\n')
  assert.match(fields.next, /SendUserFile/)
})

test('snapshot honours --out and passes the session on', () => {
  const dir = sandbox()
  const out = path.join(dir, 'chosen', 'snap.html')
  const { fields } = run(dir, ['snapshot', '--mode', 'local', '--no-browser', '--out', out])
  assert.equal(fields.result, 'snapshot')
  assert.equal(fields.file, out)
  assert.match(fs.readFileSync(out, 'utf8'), /session=11111111-2222-3333-4444-555555555555/)
})

test('a snapshot asked for on the person\'s own computer goes to their Downloads folder', () => {
  const dir = sandbox()
  const home = path.join(dir, 'home')
  fs.mkdirSync(path.join(home, 'Downloads'), { recursive: true })
  const { fields } = run(dir, ['snapshot', '--mode', 'local', '--no-browser'], { HOME: home, USERPROFILE: home })
  assert.equal(fields.result, 'snapshot')
  assert.equal(path.dirname(fields.file), path.join(home, 'Downloads'))
  assert.match(path.basename(fields.file), /^subagent-console-11111111-\d{8}T\d{6}\.html$/)
})

test('a session id that is not a plain id is dropped, never passed on', () => {
  const dir = sandbox()
  const out = path.join(dir, 'snap.html')
  const { fields } = run(dir, ['snapshot', '--mode', 'local', '--no-browser', '--out', out, '--session', '../../etc/passwd'], {
    CLAUDE_CODE_SESSION_ID: undefined,
  })
  assert.equal(fields.result, 'snapshot')
  assert.match(fs.readFileSync(out, 'utf8'), /session=</)
})

test('when the server cannot start, open falls back to a snapshot and says why', () => {
  const dir = sandbox()
  const { status, fields } = run(dir, ['open', '--mode', 'local', '--no-browser'], { STUB_SERVER_FAIL: '1' })
  assert.equal(status, 0)
  assert.equal(fields.result, 'snapshot')
  assert.match(fields.note, /could not start/)
})

test('when nothing can be made the report is an error and the exit code is still 0', () => {
  const dir = sandbox()
  const { status, fields } = run(dir, ['open', '--mode', 'local', '--no-browser'], { STUB_SERVER_FAIL: '1', STUB_EXPORT_FAIL: '1' })
  assert.equal(status, 0)
  assert.equal(fields.result, 'error')
  assert.match(fields.error, /exit code 5/)
})

test('an unknown verb is an error report with exit code 0', () => {
  const dir = sandbox()
  const { status, fields } = run(dir, ['frobnicate'])
  assert.equal(status, 0)
  assert.equal(fields.result, 'error')
})

test('--json prints the report as one JSON object', () => {
  const dir = sandbox()
  const { stdout } = run(dir, ['status', '--json', '--mode', 'local'])
  assert.deepEqual(JSON.parse(stdout), { result: 'not-running', mode: 'local' })
})
