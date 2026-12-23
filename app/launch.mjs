#!/usr/bin/env node
// Subagent Console launcher: one short entry point shared by the slash commands
// and the skill, the same line in Bash and PowerShell. It needs Node.js 18.3 or
// newer and nothing else, and works from a copy of this folder alone.
//
//   node launch.mjs open       start (or reuse) the console and open the browser;
//                              in a cloud session, write a snapshot instead
//   node launch.mjs snapshot   write one self-contained HTML file
//   node launch.mjs status     say whether the console is running
//   node launch.mjs stop       stop the console this launcher started
//
// Contract with callers: every verb prints a small "key: value" report that
// starts with the line SUBAGENT-CONSOLE-RESULT and exits 0, also on failure
// (result: error), so a caller always has something to read.
// It takes fixed verbs and flags only, never free text from a prompt.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const APP = 'subagent-console'
const ROOT = path.dirname(fileURLToPath(import.meta.url))
const CLI = path.join(ROOT, 'cli.mjs')
const HOST = '127.0.0.1'
const DEFAULT_PORT = 4477
const START_TIMEOUT_MS = 10000
const EXPORT_TIMEOUT_MS = 120000
const BOOLEAN_FLAGS = new Set(['no-open', 'json', 'help'])
const VALUE_FLAGS = new Set(['session', 'root', 'port', 'lang', 'out', 'mode'])

const HELP = `Subagent Console launcher
  node launch.mjs open | snapshot | status | stop
  --session <id>      session to show first (default: this Claude Code session)
  --root <dir>        extra folder to read logs from
  --port <n>          preferred port (default ${DEFAULT_PORT})
  --lang sv|en        language of the page (default: the plugin's setting)
  --out <file>        where a snapshot is written
  --mode local|cloud  skip the automatic choice (or set SUBAGENT_CONSOLE_MODE)
  --no-open           do not open a browser (or set SUBAGENT_CONSOLE_NO_OPEN)
  --json              print the report as one JSON object
`

const NEXT = {
  opened:
    'Tell the person the console is open in their browser, give the url as a link, and say it updates live. /subagent-console:stop stops it.',
  notOpened: 'No browser was opened from here. Give the person the url as a link to click. It updates live.',
  snapshotCloud:
    'This session runs in the cloud, where a page on localhost cannot reach the person. Hand over the snapshot: call SendUserFile with this file and display "render". Do not read the file yourself, it can be large. Say it is a copy from now, not live.',
  snapshotLocal:
    'Give the person the full path of the snapshot file. Do not read the file yourself, it can be large. It is a copy from now, not live.',
  cannotServe:
    'Offer the Subagents pane (/subagents) or the page web/standalone.html in the plugin folder, opened in Chrome or Edge.',
  stopped: 'Tell the person the console has been stopped.',
  elsewhere:
    'It was not started from here, so it was left alone. The person stops it in the window it was started from: Ctrl+C, or close the window.',
}

/* ------------------------------------------------------------------ input */

function parseArgs(argv) {
  const rest = argv.slice()
  const verb = rest.length && !rest[0].startsWith('-') ? rest.shift() : 'open'
  const flags = {}
  while (rest.length) {
    const word = rest.shift()
    const key = word === '-h' ? 'help' : word.replace(/^--/, '')
    if (BOOLEAN_FLAGS.has(key)) flags[key] = true
    else if (word.startsWith('--') && VALUE_FLAGS.has(key) && rest.length && !rest[0].startsWith('--')) flags[key] = rest.shift()
    else return { verb, flags, problem: `unknown or incomplete option "${word}"` }
  }
  return { verb, flags }
}

function mode(flags) {
  const forced = flags.mode || process.env.SUBAGENT_CONSOLE_MODE
  if (forced === 'local' || forced === 'cloud') return forced
  // Claude Code sets this in sessions that run in Anthropic's cloud.
  return process.env.CLAUDE_CODE_REMOTE === 'true' ? 'cloud' : 'local'
}

function sessionId(flags) {
  const id = flags.session || process.env.CLAUDE_CODE_SESSION_ID || ''
  return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : ''
}

function claudeDir() {
  return path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'))
}

function readJson(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

const manifest = () => readJson(path.join(ROOT, '.claude-plugin', 'plugin.json'))

// --lang, else the plugin's own "language" setting, else that setting's default, so the page
// and the pane agree. The setting is read here and not written on the command line by the skill:
// a build that does not fill in ${user_config.language} would hand the shell a line it cannot parse.
function language(flags) {
  const known = value => (value === 'sv' || value === 'en' ? value : undefined)
  if (known(flags.lang)) return flags.lang
  const configs = readJson(path.join(claudeDir(), 'settings.json'))?.pluginConfigs
  for (const [key, value] of Object.entries(configs || {})) {
    if (key === APP || key.startsWith(`${APP}@`)) {
      const chosen = known(value?.options?.language)
      if (chosen) return chosen
    }
  }
  return known(manifest()?.userConfig?.language?.default)
}

/** What a running console must have been started with to be the one this launcher would start. */
function identity(flags) {
  return JSON.stringify([ROOT, manifest()?.version, claudeDir(), language(flags), flags.root && path.resolve(flags.root)])
}

function cliArgs(flags, args) {
  const lang = language(flags)
  if (lang) args.push('--lang', lang)
  if (flags.root) args.push('--root', path.resolve(flags.root))
  return [CLI, ...args]
}

/* ---------------------------------------------------------------- folders */

// The running console's pid and port, its log, and stand-in snapshots. The temp
// folder is per user on Windows and macOS. On Linux it is shared, so the folder
// must be ours: anyone could have made one with this name first.
function stateDir() {
  let user = 'user'
  try {
    user = os.userInfo().username.replace(/[^A-Za-z0-9_.-]/g, '_') || user
  } catch {
    // no such user in this container: the plain name will do
  }
  const places = [
    process.env.SUBAGENT_CONSOLE_STATE_DIR,
    path.join(os.tmpdir(), `${APP}-${user}`),
    path.join(os.homedir(), '.cache', APP),
  ]
  for (const dir of places) {
    if (!dir) continue
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const stat = fs.lstatSync(dir)
      if (stat.isDirectory() && (!process.getuid || stat.uid === process.getuid())) return dir
    } catch {
      // cannot be made: try the next place
    }
  }
  throw new Error('no folder to keep the console\'s own small files in')
}

// Where a snapshot goes when the caller names no file.
//   cloud: a folder git ignores inside the session's working folder, because the
//          tool that hands a file to the person may read there without asking;
//   local, asked for: the person's Downloads folder, where they will look for it;
//   otherwise: the folder above.
function snapshotDir(where, asked) {
  try {
    if (where === 'cloud') {
      const dir = path.join(process.cwd(), '.subagent-console')
      fs.mkdirSync(dir, { recursive: true })
      const ignore = path.join(dir, '.gitignore')
      if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n')
      fs.accessSync(dir, fs.constants.W_OK)
      return dir
    }
    if (asked) {
      const dir = path.join(os.homedir(), 'Downloads')
      fs.accessSync(dir, fs.constants.W_OK)
      return dir
    }
  } catch {
    // not there, or read-only
  }
  return stateDir()
}

/* ------------------------------------------------------ the running console */

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** What answers on this port, if it is a console a browser on this computer can open; else null. */
function health(port, timeout = 800) {
  return new Promise(resolve => {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return resolve(null)
    const request = http.get({ host: HOST, port, path: '/api/health', timeout, agent: false }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        body += chunk
        if (body.length > 65536) request.destroy()
      })
      response.on('end', () => {
        try {
          const answer = JSON.parse(body)
          // auth "required": started with an access code that we do not have.
          resolve(answer.app === APP && answer.auth !== 'required' ? answer : null)
        } catch {
          resolve(null)
        }
      })
    })
    request.on('timeout', () => request.destroy())
    request.on('error', () => resolve(null))
    request.on('close', () => resolve(null))
  })
}

/** The console this launcher started, or null. */
async function ownConsole(stateFile) {
  const state = readJson(stateFile)
  if (!state || state.app !== APP || !pidAlive(state.pid)) return null
  const answer = await health(state.port)
  if (!answer || (answer.pid && answer.pid !== state.pid)) return null
  return state
}

async function stopConsole(state) {
  try {
    process.kill(state.pid)
  } catch {
    // already gone
  }
  // Where nothing reaps an ended process at once, its id lingers after it has
  // stopped, so a closed port counts too.
  for (let i = 0; i < 40; i++) {
    if (!pidAlive(state.pid) || !(await health(state.port, 300))) return true
    await sleep(100)
  }
  return false
}

function portFree(port) {
  return new Promise(resolve => {
    const probe = net.createServer()
    probe.once('error', () => resolve(false))
    probe.listen({ port, host: HOST, exclusive: true }, () => {
      const found = probe.address().port
      probe.close(() => resolve(found))
    })
  })
}

function preferredPort(flags) {
  const port = Number(flags.port ?? DEFAULT_PORT)
  return Number.isInteger(port) && port >= 0 && port < 65536 ? port : DEFAULT_PORT
}

function logTail(file, maxChars = 600) {
  try {
    return fs.readFileSync(file, 'utf8').slice(-maxChars).trim().replace(/\s*\n\s*/g, ' | ')
  } catch {
    return ''
  }
}

async function startConsole(flags, dir, stateFile) {
  // The wanted port, else any free one.
  const port = (await portFree(preferredPort(flags))) || (await portFree(0))
  if (!port) return { error: 'this computer does not let programs listen on a local port' }
  const logFile = path.join(dir, 'server.log')
  fs.rmSync(stateFile, { force: true })
  const log = fs.openSync(logFile, 'w', 0o600)
  let child
  try {
    child = spawn(process.execPath, cliArgs(flags, ['--no-open', '--port', String(port)]), {
      // Not the plugin's folder: on Windows that would lock it against updates.
      cwd: dir,
      // Its own session (POSIX) or process group (Windows), so it stays up after
      // this launcher and the shell that ran it are gone.
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true,
    })
  } catch (error) {
    return { error: `Node could not be started (${error.message})` }
  } finally {
    fs.closeSync(log)
  }
  let ended = ''
  child.once('error', error => (ended = `Node could not be started (${error.message})`))
  child.once('exit', code => (ended = `it stopped at once with exit code ${code}`))
  child.unref()

  const why = () => `Log: ${logTail(logFile) || '(empty)'}`
  const deadline = Date.now() + START_TIMEOUT_MS
  while (!ended && Date.now() < deadline) {
    const answer = await health(port, 500)
    if (answer?.pid && answer.pid !== child.pid) {
      // Someone else started one on this port at the same moment; ours steps back by itself.
      return { state: { port, version: answer.version } }
    }
    if (answer) {
      const state = { app: APP, pid: child.pid, port, version: answer.version, identity: identity(flags) }
      fs.writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 })
      return { state }
    }
    await sleep(80)
  }
  if (!ended) {
    try {
      process.kill(child.pid)
    } catch {
      // already gone
    }
    ended = `it did not answer within ${START_TIMEOUT_MS / 1000} s`
  }
  return { error: `${ended}. ${why()}` }
}

/* ---------------------------------------------------------------- browser */

// Opens the default browser without going through a shell, so no part of a URL
// or path is ever read as a command. The opener is not waited for: on Linux it
// can stay in the foreground as long as the browser it started.
function openInBrowser(target, flags) {
  if (flags['no-open'] || process.env.SUBAGENT_CONSOLE_NO_OPEN) return 'not opened (switched off)'
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) return 'not opened (remote shell)'
  let command = 'xdg-open'
  let args = [target]
  if (process.platform === 'win32') {
    command = 'rundll32.exe'
    args = ['url.dll,FileProtocolHandler', target]
  } else if (process.platform === 'darwin') {
    command = 'open'
  } else if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return 'not opened (no display)'
  }
  return new Promise(resolve => {
    const failed = error => resolve(`failed (${error.code || error.message})`)
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
      child.once('error', failed)
      child.unref()
    } catch (error) {
      failed(error)
    }
    // A missing program reports within a few milliseconds; silence means it ran.
    setTimeout(() => resolve('opened'), 400)
  })
}

// #list-<start of the session id> is the page's own address for one session (web/ui/route.mjs).
function pageUrl(port, id) {
  return `http://${HOST}:${port}/${id ? `#list-${id.slice(0, 8)}` : ''}`
}

/* ------------------------------------------------------------------ verbs */

function exportSnapshot(flags, dir) {
  const id = sessionId(flags)
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')
  const file = path.resolve(flags.out || path.join(dir, `subagent-console-${id ? id.slice(0, 8) : 'latest'}-${stamp}.html`))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const args = ['--export', file]
  if (id) args.push('--session', id)
  const run = spawnSync(process.execPath, cliArgs(flags, args), {
    encoding: 'utf8',
    timeout: EXPORT_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  })
  if (run.error) return { error: `the snapshot could not be made (${run.error.message})` }
  if (run.status !== 0 || !fs.existsSync(file)) {
    const why = (run.stderr || run.stdout || '').trim().slice(0, 600).replace(/\s*\n\s*/g, ' | ')
    return { error: `the snapshot could not be made (exit code ${run.status}): ${why || 'no output'}` }
  }
  return { file, bytes: fs.statSync(file).size, session: id }
}

// `note` is set when this stands in for a console that could not start.
async function snapshot(flags, note) {
  const where = mode(flags)
  const made = exportSnapshot(flags, snapshotDir(where, !note))
  if (made.error) return { result: 'error', mode: where, error: made.error, note, next: NEXT.cannotServe }
  return {
    result: 'snapshot',
    mode: where,
    ...made,
    // In the cloud there is no browser to show it in.
    browser: where === 'local' ? await openInBrowser(pathToFileURL(made.file).href, flags) : undefined,
    note,
    next: where === 'cloud' ? NEXT.snapshotCloud : NEXT.snapshotLocal,
  }
}

async function open(flags) {
  const where = mode(flags)
  if (where === 'cloud') return snapshot(flags)

  const dir = stateDir()
  const stateFile = path.join(dir, 'server.json')
  let result = 'already-running'
  let state = await ownConsole(stateFile)
  if (state && state.identity !== identity(flags)) {
    // Started by the copy before an update, for another settings folder, or in another language.
    await stopConsole(state)
    state = null
  }
  if (!state) {
    // One the person started another way (double-click, npx) is just as good.
    const port = preferredPort(flags)
    const other = await health(port)
    if (other) state = { port, version: other.version }
  }
  if (!state) {
    const started = await startConsole(flags, dir, stateFile)
    // No server allowed here (a strict sandbox): a snapshot needs none.
    if (started.error) return snapshot(flags, `the live console could not start: ${started.error}`)
    state = started.state
    result = 'started'
  }
  const url = pageUrl(state.port, sessionId(flags))
  const browser = await openInBrowser(url, flags)
  return {
    result,
    mode: where,
    url,
    browser,
    pid: state.pid,
    version: state.version,
    log: state.pid ? path.join(dir, 'server.log') : undefined,
    next: browser === 'opened' ? NEXT.opened : NEXT.notOpened,
  }
}

async function status(flags) {
  const state = await ownConsole(path.join(stateDir(), 'server.json'))
  if (state) return { result: 'running', url: pageUrl(state.port), pid: state.pid, version: state.version }
  const port = preferredPort(flags)
  const other = await health(port)
  return other ? { result: 'running', url: pageUrl(port), version: other.version } : { result: 'not-running' }
}

async function stop(flags) {
  const stateFile = path.join(stateDir(), 'server.json')
  const state = await ownConsole(stateFile)
  if (state) {
    if (!(await stopConsole(state))) return { result: 'error', error: `process ${state.pid} did not stop` }
    fs.rmSync(stateFile, { force: true })
    return { result: 'stopped', next: NEXT.stopped }
  }
  fs.rmSync(stateFile, { force: true })
  const port = preferredPort(flags)
  if (await health(port)) return { result: 'running-elsewhere', url: pageUrl(port), next: NEXT.elsewhere }
  return { result: 'not-running' }
}

/* ----------------------------------------------------------------- report */

function report(fields, json) {
  if (json) return process.stdout.write(`${JSON.stringify(fields)}\n`)
  const lines = ['SUBAGENT-CONSOLE-RESULT']
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue
    lines.push(`${key}: ${String(value).replace(/[\r\n]+/g, ' ')}`)
  }
  return process.stdout.write(`${lines.join('\n')}\n`)
}

const VERBS = { open, snapshot: flags => snapshot(flags), status, stop }
const { verb, flags, problem } = parseArgs(process.argv.slice(2))

if (flags.help || verb === 'help') process.stdout.write(HELP)
else if (problem) report({ result: 'error', error: problem }, flags.json)
else if (!Object.hasOwn(VERBS, verb)) {
  report({ result: 'error', error: `unknown verb "${verb}"; use open, snapshot, status or stop` }, flags.json)
} else {
  try {
    report(await VERBS[verb](flags), flags.json)
  } catch (error) {
    report({ result: 'error', error: error?.message || error, next: NEXT.cannotServe }, flags.json)
  }
}
