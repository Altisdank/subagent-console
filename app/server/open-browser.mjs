// Open the default browser (PROTOTYPE). Pure command construction is separated from spawning so
// that the Windows/macOS branches can be unit-tested on Linux.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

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
