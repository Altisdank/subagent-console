// What the terminal window says.
export const TEXT = {
  help: (v, port) => `Subagent Console for Claude ${v}
See every subagent Claude Code has started and read all of what it did.
Only reads. Nothing leaves this computer.

Usage: subagent-console [options]

  --port <n>          port to listen on (default ${port}; the next free one if it is taken)
  --no-open           do not open it, only show the address
  --tab               open an ordinary browser tab instead of a window of its own
  --lan               also reachable from your phone on the same Wi-Fi (adds an access code)
  --root <folder>     also read this folder, for example a copied .claude folder (repeatable)
  --export <file>     save one session as a single HTML file and exit
  --session <id>      with --export: which session (default: the latest)
  --redact            hide what looks like passwords and keys (--export does that by itself)
  --no-redact         with --export: keep passwords, keys, e-mail addresses and your user name
  --token             ask for an access code on this computer too
  --allow-host <name> also answer to this name, for a tunnel or proxy (repeatable; adds an access code)
  --no-watch          only look for news on a timer (for network drives that send no signals)
  -h, --help          this text
  -v, --version       version
`,
  badOption: (m) => `Did not understand the command: ${m}`,
  badPort: '--port must be a number between 0 and 65535',
  badSession: '--session must be a session id',
  badHost: (h) => `--allow-host must be a name such as my-computer.example: ${h}`,
  noFolder: (f) => `--root: there is no such folder: ${f}`,
  none: 'Found no Claude Code logs on this computer.\nHas Claude Code been used here? If the logs are somewhere else, name the folder with --root <folder>.',
  noSession: 'Found no session to save.',
  exportFailed: (m) => `Could not save the file: ${m}`,
  shortened: 'The session was too big for one file, so long results or the oldest steps were shortened. The page says where.',
  wrote: (f, kb, agents, events) => `Saved ${f} (${kb} kB, ${agents} agents, ${events} events)`,
  already: 'Subagent Console is already running. Opening it.',
  taken: (p, q) => `Port ${p} was taken, using ${q}.`,
  reading: 'Reads',
  open: 'Open',
  phone: 'On the phone (same Wi-Fi)',
  stop: 'Close this window or press Ctrl+C to stop.',
  stopWithWindow: 'It stops by itself when you close the Subagent Console window (or press Ctrl+C here).',
  crashed: 'Something went wrong:',
};
