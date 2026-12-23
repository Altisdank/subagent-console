// Open the default browser. Pure command construction is separated from spawning so
// that the Windows/macOS branches can be unit-tested on Linux.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Characters cmd.exe treats specially. Our URLs never contain them; refuse rather than escape. */
const CMD_UNSAFE = /[&|<>^"%!\s]/;

export function browserCommand(url, { platform = process.platform, env = process.env, isWsl = false } = {}) {
  if (!/^https?:\/\/[A-Za-z0-9.\[\]:-]+(\/[A-Za-z0-9._~\/?=-]*)?$/.test(url) || CMD_UNSAFE.test(url)) throw new Error('refusing to open unexpected URL');
  if (platform === 'win32') {
    // `start` is a cmd builtin; the empty "" is the window title (otherwise a quoted URL would be taken as title).
    return { cmd: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', 'start', '""', url], opts: { windowsVerbatimArguments: true, windowsHide: true } };
  }
  if (platform === 'darwin') return { cmd: 'open', args: [url], opts: {} };
  if (isWsl) return { cmd: 'cmd.exe', args: ['/d', '/s', '/c', 'start', '""', url], opts: {} };
  return { cmd: 'xdg-open', args: [url], opts: {} };
}

export function detectWsl() {
  if (process.platform !== 'linux') return false;
  try { return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8')); } catch { return false; }
}

/* ------------------------------------------------------ a window of its own */
// Edge and Chrome can show one page in a plain window: no address bar, no tabs. The window gets a small
// browser profile of its own, so its process ends when it is closed and it can stand where it stood the last time.

const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

/** Edge or Chrome on this computer, or null. SUBAGENT_CONSOLE_BROWSER names another browser of that family. */
export function findAppBrowser({ platform = process.platform, env = process.env, exists = isFile } = {}) {
  if (env.SUBAGENT_CONSOLE_BROWSER) return exists(env.SUBAGENT_CONSOLE_BROWSER) ? env.SUBAGENT_CONSOLE_BROWSER : null;
  const list = [];
  if (platform === 'win32') {
    const bases = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
    for (const exe of ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe']) for (const b of bases) list.push(path.win32.join(b, exe));
  } else if (platform === 'darwin') {
    for (const name of ['Google Chrome', 'Microsoft Edge']) for (const b of ['/Applications', path.posix.join(env.HOME || '/', 'Applications')]) list.push(`${b}/${name}.app/Contents/MacOS/${name}`);
  } else {
    for (const name of ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'microsoft-edge-stable']) for (const b of (env.PATH || '').split(':').filter(Boolean)) list.push(path.posix.join(b, name));
  }
  return list.find((f) => exists(f)) || null;
}

/** The folder of the window's browser profile. The Windows installer removes it again (same name there). */
export function windowDir({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'subagent-console-window');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'subagent-console-window');
  return path.posix.join(env.XDG_STATE_HOME || path.posix.join(home, '.local', 'state'), 'subagent-console-window');
}

/**
 * Where the window was when it was last closed, as "width,height,x,y" or "max"; '' when unknown or no longer
 * on the screen ("x,y,width,height" of all screens together). The browser writes this down but does not find
 * it again: it reads the dots of 127.0.0.1 as steps in a path.
 */
export function savedPlace(preferences, screen) {
  let p;
  try { p = JSON.parse(preferences).browser.app_window_placement['127']['0']['0']['1_/']; } catch { return ''; }
  if (!p || ![p.left, p.top, p.right, p.bottom].every(Number.isInteger)) return '';
  const [w, h] = [p.right - p.left, p.bottom - p.top];
  if (w < 200 || h < 200 || w > 9999 || h > 9999) return '';
  const s = /^(-?\d+),(-?\d+),(\d+),(\d+)$/.exec(screen || '');
  if (s) {
    const [x, y, sw, sh] = s.slice(1).map(Number);
    // enough of the title bar must be there to take hold of
    if (p.left + w - 80 < x || p.left + 80 > x + sw || p.top < y - 10 || p.top + 40 > y + sh) return '';
  }
  return p.maximized ? 'max' : [w, h, p.left, p.top].join(',');
}

/** Arguments for the window. `place`: "width,height,x,y", "width,height" or "max". */
export function windowArgs(url, dir, place) {
  const args = [`--app=${url}`, `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--force-dark-mode'];
  const m = /^(\d{3,5}),(\d{3,5})(?:,(-?\d{1,5}),(-?\d{1,5}))?$/.exec(place || '');
  if (place === 'max') args.push('--start-maximized');
  if (m) args.push(`--window-size=${m[1]},${m[2]}`);
  if (m && m[3] !== undefined) args.push(`--window-position=${m[3]},${m[4]}`);
  return args;
}

/** Opens the window. Resolves to its process, or null when there is no such browser or it did not start. */
export function openWindow(url, { env = process.env } = {}) {
  return new Promise((resolve) => {
    let c;
    try {
      const [page, hash = ''] = url.split('#');
      browserCommand(page); // refuses an address that is not ours
      if (!/^[A-Za-z0-9-]{0,80}$/.test(hash)) throw new Error('refusing to open unexpected URL');
      const exe = findAppBrowser({ env });
      if (!exe || detectWsl()) { resolve(null); return; }
      const dir = windowDir({ env });
      let place = '';
      try { place = savedPlace(fs.readFileSync(path.join(dir, 'Default', 'Preferences'), 'utf8'), env.SUBAGENT_CONSOLE_SCREEN); } catch { /* the first time */ }
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'subagent-console-window.txt'), 'Size and place of the Subagent Console window. Safe to delete when it is closed.\n');
      c = spawn(exe, windowArgs(url, dir, place || env.SUBAGENT_CONSOLE_PLACE || '460,900'), { stdio: 'ignore', detached: process.platform !== 'win32' });
    } catch { resolve(null); return; }
    c.on('error', () => resolve(null));
    c.on('spawn', () => { c.unref(); resolve(c); });
  });
}

/** Is there any point in trying? (no display on a server / in a cloud container / over SSH) */
export function canOpenBrowser({ platform = process.platform, env = process.env, isWsl = detectWsl() } = {}) {
  if (env.SUBAGENT_CONSOLE_NO_OPEN || env.CI || env.CLAUDE_CODE_REMOTE) return false;
  if (platform === 'win32' || platform === 'darwin' || isWsl) return true;
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/** Fire and forget. Never throws; resolves true if the launcher process started. */
export function openBrowser(url) {
  return new Promise((resolve) => {
    let c;
    try {
      const { cmd, args, opts } = browserCommand(url, { isWsl: detectWsl() });
      c = spawn(cmd, args, { ...opts, stdio: 'ignore', detached: process.platform !== 'win32' });
    } catch { resolve(false); return; }
    c.on('error', () => resolve(false));
    c.on('spawn', () => { c.unref(); resolve(true); });
  });
}
