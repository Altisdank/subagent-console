// What the terminal window says, in Swedish and English, and which of the two to use.

/** 'sv' when the computer is set to Swedish, else 'en'. */
export function detectLang({ env = process.env, platform = process.platform, locale = Intl.DateTimeFormat().resolvedOptions().locale } = {}) {
  // Windows programs such as Git Bash set LANG to English whatever Windows itself is set to.
  const set = platform === 'win32' ? '' : env.LC_ALL || env.LC_MESSAGES || env.LANG || '';
  const from = set && !/^(C|POSIX)\b/.test(set) ? set : String(locale || '');
  return /^sv\b|^sv_/i.test(from) ? 'sv' : 'en';
}

const en = {
  help: (v, port) => `Subagent Console for Claude ${v}
See every subagent Claude Code has started and read all of what it did.
Only reads. Nothing leaves this computer.

Usage: subagent-console [options]

  --port <n>          port to listen on (default ${port}; the next free one if it is taken)
  --no-open           do not open the browser
  --lan               also reachable from your phone on the same Wi-Fi (adds an access code)
  --root <folder>     also read this folder, for example a copied .claude folder (repeatable)
  --export <file>     save one session as a single HTML file and exit
  --session <id>      with --export: which session (default: the latest)
  --lang sv|en        language (default: the computer's in this window, Swedish on the page)
  --redact            hide what looks like passwords and keys (always on for --export)
  --no-redact         do not hide anything, not even in --export
  --token             ask for an access code on this computer too
  --allow-host <name> also answer to this name, for a tunnel or proxy (repeatable; adds an access code)
  --no-watch          only look for news on a timer (for network drives that send no signals)
  -h, --help          this text
  -v, --version       version
`,
  badOption: (m) => `Did not understand the command: ${m}`,
  badPort: '--port must be a number between 0 and 65535',
  badLang: '--lang must be sv or en',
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
  crashed: 'Something went wrong:',
};

const sv = {
  help: (v, port) => `Subagent Console for Claude ${v}
Se alla subagenter som Claude Code har startat och läs allt de gjorde.
Läser bara. Inget lämnar datorn.

Användning: subagent-console [val]

  --port <n>          port att lyssna på (${port} om inget anges; är den upptagen tas nästa lediga)
  --no-open           öppna inte webbläsaren
  --lan               går också att öppna i mobilen på samma wifi (då krävs en kod)
  --root <mapp>       läs även den här mappen, till exempel en kopierad .claude-mapp (kan anges flera gånger)
  --export <fil>      spara en session som en enda HTML-fil och avsluta
  --session <id>      med --export: vilken session (annars den senaste)
  --lang sv|en        språk (annars datorns språk i det här fönstret och svenska på sidan)
  --redact            dölj sådant som ser ut som lösenord och nycklar (alltid på vid --export)
  --no-redact         dölj ingenting, inte heller vid --export
  --token             kräv kod även på den här datorn
  --allow-host <namn> svara även på det här namnet, för en tunnel eller proxy (kan anges flera gånger; då krävs en kod)
  --no-watch          leta bara efter nytt med jämna mellanrum (för nätverksmappar som inte säger till)
  -h, --help          den här texten
  -v, --version       version
`,
  badOption: (m) => `Förstod inte kommandot: ${m}`,
  badPort: '--port ska vara ett tal mellan 0 och 65535',
  badLang: '--lang ska vara sv eller en',
  badSession: '--session ska vara ett sessions-id',
  badHost: (h) => `--allow-host ska vara ett namn, till exempel min-dator.example: ${h}`,
  noFolder: (f) => `--root: mappen finns inte: ${f}`,
  none: 'Hittade inga loggar från Claude Code på den här datorn.\nHar Claude Code använts här? Ligger loggarna någon annanstans kan du peka ut mappen med --root <mapp>.',
  noSession: 'Hittade ingen session att spara.',
  exportFailed: (m) => `Det gick inte att spara filen: ${m}`,
  shortened: 'Sessionen var för stor för en fil, så långa svar eller de äldsta stegen är nedkortade. Sidan visar var.',
  wrote: (f, kb, agents, events) => `Sparade ${f} (${kb} kB, ${agents} agenter, ${events} händelser)`,
  already: 'Subagent Console är redan igång. Öppnar den.',
  taken: (p, q) => `Port ${p} var upptagen, använder ${q}.`,
  reading: 'Läser',
  open: 'Öppna',
  phone: 'I mobilen (samma wifi)',
  stop: 'Stäng fönstret eller tryck Ctrl+C för att avsluta.',
  crashed: 'Något gick fel:',
};

export const TEXT = { sv, en };
