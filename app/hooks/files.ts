// The session's own log files, read through `$.fs`. They are the source of
// truth: every subagent has one, a workflow's agents and finished ones too.
//
// Every function here that takes `$` is a function DECLARATION: `claude plugin
// validate` follows `$` across an import only into one.
import type { EngineInterface } from 'claude-code'

/** The most one `$.fs.read` answers. */
const CHUNK_BYTES = 4 * 1024 * 1024
/** A longer line (a picture inside a tool result) is dropped and counted. */
const LINE_BYTES = 16 * 1024 * 1024
/** Of a larger log only the newest part is read. */
export const LOG_BYTES = 48 * 1024 * 1024
const NEWLINE = 10

const AGENT_FILE = /^agent-([A-Za-z0-9_-]{1,120})\.jsonl$/
const RUN_FOLDER = /^[A-Za-z0-9_-]{1,120}$/

export type FileStamp = { path: string; size: number; mtimeMs: number }

export type AgentFile = FileStamp & {
  id: string
  meta?: FileStamp
  /** The workflow run whose folder holds it; absent for an ordinary subagent. */
  runId?: string
}

export type RunFolder = { runId: string; journal?: FileStamp }

export type SessionFiles = { agents: AgentFile[]; runs: RunFolder[] }

/** `C:\…\<sid>.jsonl` and `/…/<sid>.jsonl` alike: the folder beside the file. */
export const sessionFolder = (transcriptPath: string): string =>
  transcriptPath.replace(/\.jsonl$/, '')

export const joined = (folder: string, ...names: string[]): string => {
  const separator = folder.includes('\\') ? '\\' : '/'

  return [folder, ...names].join(separator)
}

async function entriesOf($: EngineInterface, path: string) {
  // No folder yet: no subagent has run.
  return $.fs.list(path).catch(() => [])
}

async function scanFolder(
  $: EngineInterface,
  folder: string,
  found: AgentFile[],
  runId?: string,
): Promise<{ hasWorkflows: boolean; journal?: FileStamp }> {
  const metas = new Map<string, FileStamp>()
  const from = found.length
  let hasWorkflows = false
  let journal: FileStamp | undefined

  for (const entry of await entriesOf($, folder)) {
    // Links are never followed: they are `other`, neither file nor folder.
    if (entry.kind === 'dir') {
      hasWorkflows ||= entry.name === 'workflows'
      continue
    }
    if (entry.kind !== 'file') {
      continue
    }
    const stamp = {
      path: joined(folder, entry.name),
      size: entry.size,
      mtimeMs: entry.mtimeMs,
    }
    const id = AGENT_FILE.exec(entry.name)?.[1]

    if (id !== undefined) {
      found.push({ id, ...stamp, ...(runId === undefined ? {} : { runId }) })
    } else if (entry.name.endsWith('.meta.json')) {
      metas.set(entry.name.slice(0, -'.meta.json'.length), stamp)
    } else if (entry.name === 'journal.jsonl') {
      journal = stamp
    }
  }
  for (const file of found.slice(from)) {
    const meta = metas.get(`agent-${file.id}`)

    if (meta !== undefined) {
      file.meta = meta
    }
  }

  return { hasWorkflows, ...(journal === undefined ? {} : { journal }) }
}

/** Every subagent log of the session, from listings alone: no file is opened. */
export async function listSession(
  $: EngineInterface,
  transcriptPath: string,
): Promise<SessionFiles> {
  const folder = joined(sessionFolder(transcriptPath), 'subagents')
  const agents: AgentFile[] = []
  const runs: RunFolder[] = []
  const top = await scanFolder($, folder, agents)

  if (top.hasWorkflows) {
    for (const entry of await entriesOf($, joined(folder, 'workflows'))) {
      if (entry.kind === 'dir' && RUN_FOLDER.test(entry.name)) {
        const run = await scanFolder($, joined(folder, 'workflows', entry.name), agents, entry.name)

        runs.push({
          runId: entry.name,
          ...(run.journal === undefined ? {} : { journal: run.journal }),
        })
      }
    }
  }

  return { agents, runs }
}

/**
 * What `<session>/workflows/` says of the runs: a run's name is in its script's
 * file name, and `<runId>.json` is written when the run ends.
 */
export async function readRuns(
  $: EngineInterface,
  transcriptPath: string,
): Promise<{ names: Map<string, string>; records: Map<string, FileStamp> }> {
  const folder = joined(sessionFolder(transcriptPath), 'workflows')
  const names = new Map<string, string>()
  const records = new Map<string, FileStamp>()

  for (const entry of await entriesOf($, folder)) {
    if (entry.kind === 'file' && entry.name.endsWith('.json')) {
      records.set(entry.name.slice(0, -'.json'.length), {
        path: joined(folder, entry.name),
        size: entry.size,
        mtimeMs: entry.mtimeMs,
      })
    }
  }
  for (const entry of await entriesOf($, joined(folder, 'scripts'))) {
    const parts = /^(.*)-(wf_[A-Za-z0-9_-]+)\.js$/.exec(entry.name)

    if (parts?.[1] !== undefined && parts[2] !== undefined) {
      names.set(parts[2], parts[1])
    }
  }

  return { names, records }
}

/** A small JSON file as a plain object; undefined when it cannot be read. */
export async function readJson(
  $: EngineInterface,
  path: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = JSON.parse(await $.fs.read(path))

    return value !== null && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    // Absent, or caught half written: the next look reads it again.
    return undefined
  }
}

/**
 * The whole lines inside one byte range. A range that starts or ends inside a
 * line leaves that line out, so a cut character never reaches a line.
 */
export async function readWindow(
  $: EngineInterface,
  file: FileStamp,
  offset: number,
  length: number,
): Promise<string[]> {
  const text = await $.fs.read(file.path, { offset, length })
  const lines = text.split('\n')

  lines.pop()
  if (offset > 0) {
    lines.shift()
  }

  return lines
}

/** How far into a growing JSONL file its reader has come. */
export type Tail = {
  path: string
  /** The byte the next read starts at: always the start of a line. */
  offset: number
  /** True while the bytes read belong to a line too long to keep. */
  isSkipping: boolean
  /** Lines left out because they were too long. */
  dropped: number
  /** True when the log was so large that its older part was left out. */
  isCut: boolean
}

export const tailOf = (path: string): Tail => ({
  path,
  offset: 0,
  isSkipping: false,
  dropped: 0,
  isCut: false,
})

const bytesOf = (base64: string): Uint8Array => {
  const from = (
    Uint8Array as unknown as { fromBase64?: (text: string) => Uint8Array }
  ).fromBase64

  return typeof from === 'function'
    ? from.call(Uint8Array, base64)
    : Uint8Array.from(atob(base64), character => character.charCodeAt(0))
}

/**
 * The whole lines added since the last call; a line still being written is left
 * for the next one. `isNew` says the file was started over (it shrank), so what
 * was read before is void.
 */
export async function readNewLines(
  $: EngineInterface,
  tail: Tail,
): Promise<{ lines: string[]; isNew: boolean }> {
  const { size } = await $.fs.stat(tail.path)
  const decoder = new TextDecoder()
  const lines: string[] = []
  const isNew = size < tail.offset
  let held: Uint8Array[] = []
  let heldBytes = 0

  if (isNew) {
    tail.offset = 0
    tail.isSkipping = false
    tail.isCut = false
    tail.dropped = 0
  }
  if (tail.offset === 0 && size > LOG_BYTES) {
    tail.offset = size - LOG_BYTES
    tail.isCut = true
    // The cut lands inside a line: skip to the next one.
    tail.isSkipping = true
    tail.dropped = -1
  }

  let cursor = tail.offset

  while (cursor < size) {
    const length = Math.min(CHUNK_BYTES, size - cursor)
    const { base64 } = await $.fs.read(tail.path, { as: 'bytes', offset: cursor, length })
    const bytes = bytesOf(base64)

    if (bytes.length === 0) {
      break
    }

    let start = 0

    // `indexOf` finds each line's end: the hooks environment may have no JIT,
    // where a loop over 4 MiB of bytes takes about a second.
    for (
      let end = bytes.indexOf(NEWLINE);
      end !== -1;
      end = bytes.indexOf(NEWLINE, end + 1)
    ) {
      if (tail.isSkipping) {
        tail.isSkipping = false
        tail.dropped += 1
      } else {
        const piece = bytes.subarray(start, end)

        if (held.length === 0) {
          lines.push(decoder.decode(piece))
        } else {
          const whole = new Uint8Array(heldBytes + piece.length)
          let at = 0

          for (const part of held) {
            whole.set(part, at)
            at += part.length
          }
          whole.set(piece, at)
          lines.push(decoder.decode(whole))
        }
      }
      held = []
      heldBytes = 0
      start = end + 1
      tail.offset = cursor + start
    }

    if (start < bytes.length && !tail.isSkipping) {
      const rest = bytes.subarray(start)

      if (heldBytes + rest.length > LINE_BYTES) {
        tail.isSkipping = true
        held = []
        heldBytes = 0
      } else {
        held.push(rest)
        heldBytes += rest.length
      }
    }
    cursor += bytes.length
    if (tail.isSkipping) {
      tail.offset = cursor
    }
  }

  return { lines, isNew }
}
