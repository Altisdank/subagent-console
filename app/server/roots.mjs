// Where to look for transcripts. Pure path logic with injectable platform/env/home so
// that Windows and macOS behaviour can be unit-tested on Linux.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Candidate `projects` directories, most specific first.
 *   kind 'claude'  : a Claude Code config dir   -> <dir>/projects
 *   kind 'probe'   : a desktop-app data dir     -> searched (bounded) for .../projects folders
 * Nothing here is created or written; resolveRoots() skips candidates that do not exist.
 */
export function candidateRoots({ env = process.env, platform = process.platform, home = os.homedir(), extra = [] } = {}) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const out = [];
  const add = (dir, kind, why) => { if (dir) out.push({ dir, kind, why }); };

  for (const d of extra) add(d, 'given', '--root');
  if (env.CLAUDE_CONFIG_DIR) add(P.join(env.CLAUDE_CONFIG_DIR, 'projects'), 'claude', 'CLAUDE_CONFIG_DIR');
  add(P.join(home, '.claude', 'projects'), 'claude', '~/.claude');
  if (env.XDG_CONFIG_HOME) add(P.join(env.XDG_CONFIG_HOME, 'claude', 'projects'), 'claude', 'XDG_CONFIG_HOME');
  else if (platform !== 'win32') add(P.join(home, '.config', 'claude', 'projects'), 'claude', '~/.config/claude');

  // Desktop app data folders (UNVERIFIED on this Linux box - probed, never assumed).
  if (platform === 'win32') {
    if (env.APPDATA) add(P.join(env.APPDATA, 'Claude'), 'probe', '%APPDATA%\\Claude');
    if (env.LOCALAPPDATA) {
      add(P.join(env.LOCALAPPDATA, 'Claude'), 'probe', '%LOCALAPPDATA%\\Claude');
      add(P.join(env.LOCALAPPDATA, 'Packages'), 'probe-msix', 'MSIX package cache (Claude_*)');
    }
  } else if (platform === 'darwin') {
    add(P.join(home, 'Library', 'Application Support', 'Claude'), 'probe', '~/Library/Application Support/Claude');
  } else {
    add(P.join(env.XDG_CONFIG_HOME || P.join(home, '.config'), 'Claude'), 'probe', '~/.config/Claude');
  }
  return out;
}

/**
 * Whose console is it? Tells people on one computer apart, and two settings folders of one person,
 * without a name or a path in it. The same as Get-UserKey in subagent-console-mini.ps1.
 */
export function userKey({ env = process.env, home = os.homedir() } = {}) {
  return crypto.createHash('sha256').update(`${home}\n${env.CLAUDE_CONFIG_DIR || ''}`).digest('hex').slice(0, 12);
}

const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;

/** True if `dir` looks like a Claude Code `projects` folder: <dir>/<slug>/<uuid>.jsonl exists. */
export function looksLikeProjectsDir(dir, maxSlugs = 40) {
  let slugs;
  try { slugs = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  let seen = 0;
  for (const s of slugs) {
    if (!s.isDirectory()) continue;
    if (++seen > maxSlugs) break;
    let files;
    try { files = fs.readdirSync(path.join(dir, s.name)); } catch { continue; }
    for (const f of files) if (UUIDISH.test(f) || /^agent-[^.]+\.jsonl$/.test(f)) return true;
  }
  return false;
}

/** Bounded breadth-first search below a desktop-app folder for directories named `projects`. */
export function probeForProjects(base, { maxDepth = 6, maxDirs = 4000, msix = false } = {}) {
  const found = [];
  let queue = [[base, 0]];
  let visited = 0;
  while (queue.length && visited < maxDirs) {
    const next = [];
    for (const [dir, depth] of queue) {
      let ents;
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      visited++;
      for (const e of ents) {
        if (!e.isDirectory() || e.isSymbolicLink()) continue;
        if (msix && depth === 0 && !/^Claude[_-]|^AnthropicPBC/i.test(e.name)) continue; // only the app's own package
        if (e.name === 'node_modules' || e.name === 'Cache' || e.name === 'GPUCache' || e.name === 'Code Cache') continue;
        const p = path.join(dir, e.name);
        if (e.name === 'projects' && looksLikeProjectsDir(p)) { found.push(p); continue; }
        if (depth + 1 < maxDepth) next.push([p, depth + 1]);
      }
      if (visited >= maxDirs) break;
    }
    queue = next;
  }
  return found;
}

/**
 * Resolve candidates to existing, de-duplicated (by realpath) roots: [{ id, dir, label, why }].
 * None there yet: the folder Claude Code makes the first time it runs, so that a console can wait for it.
 */
export function resolveRoots(opts = {}) {
  const homes = [opts.home || os.homedir()];
  try { homes.push(fs.realpathSync(homes[0])); } catch { /* no such folder */ } // the home folder may be a link
  const seen = new Set();
  const roots = [];
  const add = (dir, why) => {
    const home = homes.find((x) => dir === x || dir.startsWith(x + path.sep));
    const label = home ? '~' + dir.slice(home.length) : dir;
    roots.push({ id: 'r' + roots.length, dir, label, why });
  };
  const push = (dir, why) => {
    let real;
    try { real = fs.realpathSync(dir); } catch { return; }
    let st;
    try { st = fs.statSync(real); } catch { return; }
    if (!st.isDirectory()) return;
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (seen.has(key)) return;
    seen.add(key);
    add(real, why);
  };
  for (const c of candidateRoots(opts)) {
    if (c.kind === 'given') {
      // accept a projects folder, a config folder (has ./projects), the folder that holds .claude, or
      // any folder with transcripts in it
      const sub = [path.join(c.dir, 'projects'), path.join(c.dir, '.claude', 'projects')].find((d) => looksLikeProjectsDir(d));
      push(sub || c.dir, c.why);
    } else if (c.kind === 'claude') push(c.dir, c.why);
    else if (opts.probe !== false) for (const p of probeForProjects(c.dir, { msix: c.kind === 'probe-msix' })) push(p, c.why);
  }
  if (!roots.length) { const [first] = candidateRoots(opts); add(first.dir, first.why); }
  return roots;
}
