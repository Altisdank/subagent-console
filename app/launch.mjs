#!/usr/bin/env node
// Subagent Console launcher.
//
// One short, cross-platform entry point shared by the slash commands, the
// skill and the Windows launchers. It needs Node.js 18 or newer and nothing
// else (no npm install).
//
//   node launch.mjs open       start (or reuse) the local web console and open the browser;
//                              in a cloud session, write a snapshot instead
//   node launch.mjs snapshot   write one self-contained HTML snapshot
//   node launch.mjs status     say whether the local console is running
//   node launch.mjs stop       stop the local console
//
// Options: --session <id>  --project <dir>  --claude-dir <dir>  --port <n>
//          --out <file>  --max-bytes <n>  --mode local|cloud  --no-browser  --json
// Environment: SUBAGENT_CONSOLE_MODE=local|cloud overrides the automatic choice,
//          SUBAGENT_CONSOLE_STATE_DIR moves the folder for the pid file, log and snapshots.
//
// Contract with callers: every verb prints a small "key: value" report that
// starts with the line SUBAGENT-CONSOLE-RESULT and exits 0, also on failure
// (result: error). A skill or command file that runs a command inline is
// aborted by a non-zero exit, so this script never produces one on purpose.
//
// It takes fixed verbs and flags only, never free text from a prompt.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const APP = 'subagent-console'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Where the web console lives inside the plugin. The build decides these
// paths; change them here only.
const ENTRY = {
  server: process.env.SUBAGENT_CONSOLE_SERVER || path.join(ROOT, 'server', 'server.mjs'),
  exporter: process.env.SUBAGENT_CONSOLE_EXPORTER || path.join(ROOT, 'server', 'export.mjs'),
}

const DEFAULT_PORT = 47800
const START_TIMEOUT_MS = 8000
const EXPORT_TIMEOUT_MS = 120000
const BOOLEAN_FLAGS = new Set(['no-browser', 'json', 'help'])
const VERBS = new Set(['open', 'snapshot', 'status', 'stop', 'help'])

const NEXT = {
  opened:
    'Tell the person the Subagent Console is open in their browser, give the url as a link, and say it updates live. /subagent-console:stop stops it.',
  notOpened: 'No browser was opened from here. Give the person the url as a link to click. It updates live.',
  snapshotCloud:
    'This session runs in the cloud, where a page on localhost cannot reach the person. Hand over the snapshot: call SendUserFile with this file and display "render". Do not read the file yourself, it can be large. Say it is a copy from now, not live.',
  snapshotLocal:
    'Give the person the full path of the snapshot file. Do not read the file yourself, it can be large. It is a copy from now, not live.',
  cannotServe:
    'The web console could not be started here. Offer the Subagents pane (/subagents) or the standalone page web/standalone.html in the plugin folder, opened in Chrome or Edge.',
  stopped: 'Tell the person the Subagent Console has been stopped.',
}

function parseArgs(argv) {
  const args = { verb: 'open', flags: {} }
  const rest = argv.slice()
  if (rest.length && !rest[0].startsWith('-')) args.verb = rest.shift()
  while (rest.length) {
    const word = rest.shift()
    if (!word.startsWith('--')) continue
    const key = word.slice(2)
    if (BOOLEAN_FLAGS.has(key)) args.flags[key] = true
    else if (rest.length && !rest[0].startsWith('--')) args.flags[key] = rest.shift()
  }
  return args
}

function pluginVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version || ''
  } catch {
    return ''
  }
}

function userName() {
  try {
    return os.userInfo().username.replace(/[^A-Za-z0-9_.-]/g, '_') || 'user'
  } catch {
    return 'user'
  }
}

// Small files that only matter while the computer is on: the running server's
// pid and port, its log, and snapshots. The temp folder is per user on Windows
// and macOS; on Linux the user name keeps two people apart.
function stateDir() {
  const dir = process.env.SUBAGENT_CONSOLE_STATE_DIR || path.join(os.tmpdir(), `${APP}-${userName()}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

// Where a snapshot goes when the caller names no file.
//   cloud: a folder git ignores inside the session's working folder, because
//          the tool that hands a file to the person reads there without asking;
//   local, asked for: the person's Downloads folder, where they will look for it;
//   otherwise: the temp folder above.
function snapshotDir(where, asked) {
  const candidates = []
  if (where === 'cloud') candidates.push(path.join(process.cwd(), '.subagent-console'))
  else if (asked) candidates.push(path.join(os.homedir(), 'Downloads'))
  for (const dir of candidates) {
    try {
      if (where === 'cloud') {
        fs.mkdirSync(dir, { recursive: true })
        const ignore = path.join(dir, '.gitignore')
        if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n')
      }
      fs.accessSync(dir, fs.constants.W_OK)
      return dir
    } catch {
      // not there or read-only: try the next place
    }
  }
  return stateDir()
}

function claudeDir(flags) {
  return path.resolve(flags['claude-dir'] || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'))
}

function sessionId(flags) {
  const id = flags.session || process.env.CLAUDE_CODE_SESSION_ID || ''
  return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : ''
}

function mode(flags) {
  const forced = flags.mode || process.env.SUBAGENT_CONSOLE_MODE
  if (forced === 'local' || forced === 'cloud') return forced
  // Claude Code sets this in sessions that run in Anthropic's cloud.
  return process.env.CLAUDE_CODE_REMOTE === 'true' ? 'cloud' : 'local'
}

function readState(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'))
    return state && typeof state === 'object' ? state : null
  } catch {
    return null
  }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function portAnswers(port, host = '127.0.0.1', timeoutMs = 800) {
  return new Promise(resolve => {
    const socket = net.connect({ port, host })
    const done = ok => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

function portFree(port, host = '127.0.0.1') {
  return new Promise(resolve => {
    const probe = net.createServer()
    probe.once('error', () => resolve(false))
    probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolve(true)))
  })
}

function anyFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen({ port: 0, host }, () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

async function pickPort(flags) {
  const wanted = Number.parseInt(flags.port ?? DEFAULT_PORT, 10)
  if (Number.isInteger(wanted) && wanted > 0 && wanted < 65536 && (await portFree(wanted))) return wanted
  return anyFreePort()
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function runningServer(file) {
  const state = readState(file)
  if (!state || state.app !== APP) return null
  if (!pidAlive(state.pid) || !(await portAnswers(state.port))) return null
  return state
}

async function stopServer(state) {
  try {
    process.kill(state.pid)
  } catch {
    // already gone
  }
  // Gone means the process is gone or its port is closed: where nothing reaps
  // an ended process at once, its id lingers for a while after it has stopped.
  for (let i = 0; i < 30; i++) {
    if (!pidAlive(state.pid) || !(await portAnswers(state.port, '127.0.0.1', 300))) return true
    await sleep(100)
  }
  return false
}

function withSession(url, id) {
  if (!id) return url
  const out = new URL(url)
  out.searchParams.set('session', id)
  return out.href
}

// Opens the default browser without going through a shell, so no part of the
// URL or path is ever parsed as a command. The opener is started on its own and
// not waited for: on Linux it can stay in the foreground for as long as the
// browser it started.
function openInBrowser(target, flags) {
  if (flags['no-browser']) return Promise.resolve('skipped (--no-browser)')
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) return Promise.resolve('skipped (remote shell)')
  let command
  let args
  if (process.platform === 'win32') {
    command = 'rundll32.exe'
    args = ['url.dll,FileProtocolHandler', target]
  } else if (process.platform === 'darwin') {
    command = 'open'
    args = [target]
  } else {
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return Promise.resolve('skipped (no display)')
    command = 'xdg-open'
    args = [target]
  }
  return new Promise(resolve => {
    let child
    try {
      child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
    } catch (error) {
      resolve(`failed (${error.message})`)
      return
    }
    child.once('error', error => resolve(`failed (${error.code || error.message})`))
    child.unref()
    // A missing program reports within a few milliseconds; silence means it ran.
    setTimeout(() => resolve('opened'), 400)
  })
}

function tail(file, maxChars = 600) {
  try {
    return fs.readFileSync(file, 'utf8').slice(-maxChars).trim().replace(/\s*\n\s*/g, ' | ')
  } catch {
    return ''
  }
}

async function startServer(flags, dir, stateFile) {
  if (!fs.existsSync(ENTRY.server)) {
    return { ok: false, error: `the console's server file is missing: ${ENTRY.server}` }
  }
  const port = await pickPort(flags)
  const logFile = path.join(dir, 'server.log')
  const log = fs.openSync(logFile, 'w')
  fs.rmSync(stateFile, { force: true })
  const child = spawn(
    process.execPath,
    [ENTRY.server, '--host', '127.0.0.1', '--port', String(port), '--claude-dir', claudeDir(flags), '--state-file', stateFile],
    {
      cwd: ROOT,
      // Its own session (POSIX) or process group (Windows), so it stays up
      // after this launcher and the shell that ran it are gone.
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true,
      env: { ...process.env, SUBAGENT_CONSOLE_LAUNCHED: '1' },
    },
  )
  const failed = new Promise(resolve => {
    child.once('error', error => resolve(`could not start Node (${error.message})`))
    child.once('exit', code => resolve(`the server stopped at once with exit code ${code}`))
  })
  child.unref()
  fs.closeSync(log)

  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline) {
    const state = readState(stateFile)
    if (state && state.app === APP && state.pid && (await portAnswers(state.port))) {
      // Remember which copy of the plugin started it: an update moves the
      // plugin to a new folder, and the old server should then be replaced.
      const kept = { ...state, root: ROOT, version: pluginVersion() }
      fs.writeFileSync(stateFile, JSON.stringify(kept))
      return { ok: true, state: kept }
    }
    const early = await Promise.race([failed, sleep(120).then(() => null)])
    if (early) return { ok: false, error: `${early}. Log: ${tail(logFile) || '(empty)'}` }
  }
  try {
    process.kill(child.pid)
  } catch {
    // already gone
  }
  return { ok: false, error: `the server did not answer within ${START_TIMEOUT_MS / 1000} s. Log: ${tail(logFile) || '(empty)'}` }
}

function exportSnapshot(flags, dir) {
  // `dir` is used only when --out names no file.
  if (!fs.existsSync(ENTRY.exporter)) {
    return { ok: false, error: `the snapshot exporter is missing: ${ENTRY.exporter}` }
  }
  const id = sessionId(flags)
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')
  const out = path.resolve(flags.out || path.join(dir, `subagent-console-${id ? id.slice(0, 8) : 'all'}-${stamp}.html`))
  const args = [ENTRY.exporter, '--claude-dir', claudeDir(flags), '--out', out]
  if (id) args.push('--session', id)
  if (flags.project) args.push('--project', path.resolve(flags.project))
  if (flags['max-bytes']) args.push('--max-bytes', String(flags['max-bytes']))
  const run = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: EXPORT_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  })
  if (run.error) return { ok: false, error: `the exporter could not run (${run.error.message})` }
  if (run.status !== 0) {
    const why = (run.stderr || run.stdout || '').trim().slice(-600).replace(/\s*\n\s*/g, ' | ')
    return { ok: false, error: `the exporter failed with exit code ${run.status}: ${why || '(no output)'}` }
  }
  if (!fs.existsSync(out)) return { ok: false, error: `the exporter wrote no file at ${out}` }
  return { ok: true, file: out, bytes: fs.statSync(out).size, session: id }
}

function report(fields, flags) {
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(fields)}\n`)
    return
  }
  const lines = ['SUBAGENT-CONSOLE-RESULT']
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue
    lines.push(`${key}: ${String(value).replace(/\r?\n/g, ' ')}`)
  }
  process.stdout.write(`${lines.join('\n')}\n`)
}

async function snapshot(flags, note) {
  const where = mode(flags)
  // `note` is set when this is the stand-in for a console that could not start.
  const snap = exportSnapshot(flags, snapshotDir(where, !note))
  if (!snap.ok) return report({ result: 'error', mode: where, error: snap.error, note, next: NEXT.cannotServe }, flags)
  // On the person's own computer the file is shown at once; in the cloud
  // there is no browser to show it in.
  const browser = where === 'local' ? await openInBrowser(pathToFileURL(snap.file).href, flags) : undefined
  report(
    {
      result: 'snapshot',
      mode: where,
      file: snap.file,
      bytes: snap.bytes,
      session: snap.session,
      browser,
      note,
      next: where === 'cloud' ? NEXT.snapshotCloud : NEXT.snapshotLocal,
    },
    flags,
  )
}

async function open(flags) {
  const where = mode(flags)
  if (where === 'cloud') return snapshot(flags)

  const dir = stateDir()
  const stateFile = path.join(dir, 'server.json')
  let state = await runningServer(stateFile)
  let result = 'already-running'
  if (state && state.root && state.root !== ROOT) {
    // Started by another copy of the plugin, such as the version before an update.
    await stopServer(state)
    state = null
  }
  if (!state) {
    const started = await startServer(flags, dir, stateFile)
    if (!started.ok) {
      // A sandbox that forbids listening, or a missing file: a snapshot needs no server.
      return snapshot(flags, `the live console could not start: ${started.error}`)
    }
    state = started.state
    result = 'started'
  }
  const url = withSession(state.url || `http://127.0.0.1:${state.port}/`, sessionId(flags))
  const browser = await openInBrowser(url, flags)
  report(
    {
      result,
      mode: where,
      url,
      browser,
      pid: state.pid,
      port: state.port,
      version: state.version,
      log: path.join(dir, 'server.log'),
      next: browser === 'opened' ? NEXT.opened : NEXT.notOpened,
    },
    flags,
  )
}

async function status(flags) {
  const state = await runningServer(path.join(stateDir(), 'server.json'))
  if (!state) return report({ result: 'not-running', mode: mode(flags) }, flags)
  report({ result: 'running', mode: mode(flags), url: state.url, pid: state.pid, port: state.port, version: state.version }, flags)
}

async function stop(flags) {
  const stateFile = path.join(stateDir(), 'server.json')
  const state = await runningServer(stateFile)
  if (!state) {
    fs.rmSync(stateFile, { force: true })
    return report({ result: 'not-running', mode: mode(flags) }, flags)
  }
  if (!(await stopServer(state))) {
    return report({ result: 'error', error: `process ${state.pid} did not stop` }, flags)
  }
  fs.rmSync(stateFile, { force: true })
  report({ result: 'stopped', pid: state.pid, next: NEXT.stopped }, flags)
}

function help() {
  process.stdout.write(
    [
      'Subagent Console launcher',
      '  node launch.mjs open | snapshot | status | stop',
      '  --session <id>      session to show first (default: this Claude Code session)',
      '  --project <dir>     project folder to show',
      '  --claude-dir <dir>  Claude Code settings folder (default: ~/.claude)',
      '  --port <n>          preferred port (default 47800)',
      '  --out <file>        where a snapshot is written',
      '  --max-bytes <n>     upper size of a snapshot',
      '  --mode local|cloud  skip the automatic choice',
      '  --no-browser        do not open a browser',
      '  --json              print the report as one JSON object',
      '',
    ].join('\n'),
  )
}

async function main() {
  const { verb, flags } = parseArgs(process.argv.slice(2))
  if (flags.help || verb === 'help') return help()
  if (!VERBS.has(verb)) {
    return report({ result: 'error', error: `unknown verb "${verb}"; use open, snapshot, status or stop` }, flags)
  }
  if (verb === 'open') return open(flags)
  if (verb === 'snapshot') return snapshot(flags)
  if (verb === 'status') return status(flags)
  return stop(flags)
}

main().catch(error => {
  // Last line of defence: still a report, still exit 0.
  const why = String(error && error.message ? error.message : error).replace(/\r?\n/g, ' ')
  process.stdout.write(`SUBAGENT-CONSOLE-RESULT\nresult: error\nerror: ${why}\n`)
})
