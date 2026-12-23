// A shell command in plain words: "Ran the tests" instead of forty characters of shell. It only names
// what the command visibly does; what it does not recognise is shown as the command itself.

// colour codes, invisible characters
const clean = (v) => String(v === null || v === undefined ? '' : v)
  .replace(/[\u001b\u009b][[()#;?]*(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]/g, '')
  .replace(/\r\n?/g, '\n')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
const baseName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);

const TESTS = /(?:^|\s)(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\S*|(?:npx\s+)?(?:jest|vitest|mocha|ava|playwright\s+test)\b|node\s+(?:\S+\s+)*?--test\b|(?:python3?\s+-m\s+)?pytest\b|(?:cargo|go|dotnet|mvn|gradle)\s+test\b|claude\s+plugin\s+test\b)/;
const INSTALL = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:i|install|ci|add)\b|pip3?\s+install\b|python3?\s+-m\s+pip\s+install\b|(?:apt|apt-get|brew|winget|choco)\s+(?:-\S+\s+)*install\b)/;
const READ = /^(?:cat|head|tail|less|more|bat|jq|wc|nl|type|Get-Content|gc)$/;
const SEARCH = /^(?:grep|egrep|fgrep|rg|ag|ack|Select-String|findstr)$/;
const LIST = /^(?:ls|find|fd|tree|du|df|stat|file|dir|Get-ChildItem|gci|which|where)$/;
const SCRIPT = /^(?:node|python3?|bash|sh|zsh|ruby|perl|deno|bun|tsx|ts-node|pwsh|powershell)$/;
const SCRIPT_FILE = /\.(?:m?[jt]sx?|cjs|py|sh|rb|pl|ps1)$/i;
const LOOK = /^(?:status|diff|log|show|blame|branch|ls-files|rev-parse|remote|grep|shortlog|describe)$/;
const RANK = { tests: 9, install: 8, commit: 8, push: 8, clone: 8, script: 7, write: 6, edit: 6, snippet: 6, fetch: 5, changes: 4, git: 4, read: 3, search: 3, folder: 2, copy: 2, move: 2, remove: 2, list: 1, wait: 0.5 };

/** The parts of a command line between ; && || | and new lines. Quotes and here-documents stay whole. */
function parts(cmd) {
  const out = [];
  let cur = '';
  let quote = '';
  let deep = 0;
  let piped = false;
  let ends = []; // words that close the here-documents begun on this line
  const cut = (pipe) => { if (cur.trim()) out.push({ text: cur.trim(), piped }); cur = ''; piped = pipe; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) { cur += c; if (c === '\\' && quote === '"') cur += cmd[++i] || ''; else if (c === quote) quote = ''; continue; }
    if (c === '\\') { cur += c + (cmd[++i] || ''); continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; cur += c; continue; }
    if (c === '(') deep++;
    if (c === ')' && deep) deep--;
    if (c === '<' && cmd[i + 1] === '<' && cmd[i + 2] !== '<') {
      const m = /^<<-?\s*(['"]?)([\w.-]+)\1/.exec(cmd.slice(i, i + 60));
      if (m) { ends.push(m[2]); cur += ' <<' + m[2]; i += m[0].length - 1; continue; }
    }
    if (c === '\n' && ends.length) {
      const rest = cmd.slice(i + 1).split('\n');
      let n = 0;
      for (const end of ends) { while (n < rest.length && rest[n].trim() !== end) n++; n++; }
      i += rest.slice(0, n).join('\n').length;
      ends = [];
      cut(false);
      continue;
    }
    if (!deep && (c === ';' || c === '\n')) { cut(false); continue; }
    if (!deep && c === '|') { const or = cmd[i + 1] === '|'; if (or) i++; cut(!or); continue; }
    if (!deep && c === '&' && cmd[i + 1] === '&') { i++; cut(false); continue; }
    cur += c;
  }
  cut(false);
  return out;
}
const unquote = (w) => w.replace(/^(['"])(.*)\1$/, '$2');
const wordsOf = (s) => (s.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\])+/g) || []);
/** Where "> file" sends the output; null for /dev/null and for streams. */
function target(s) {
  const bare = s.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, (q) => (/\s|>/.test(q) ? '_'.repeat(q.length) : q));
  const m = /(?:^|[^0-9&>=-])>>?\s*(?!&)(\S+)/.exec(bare);
  const at = m ? unquote(m[1]) : '';
  return at && !/^\/dev\/|^_+$/.test(at) ? at : null;
}
/** The name of a file, or nothing when it does not look like one: a wrong name is worse than none. */
const nameOf = (path) => { const n = baseName(unquote(path)); return /^[\w@.][\w@.+ -]*$/.test(n) && /\.\w+$/.test(n) ? n : ''; };

function kindOfPart({ text, piped }) {
  let s = text.replace(/^(?:(?:then|do|else|if|while|until|!|\{|\(|time|sudo|nohup|exec|command)\s+|\w+=(?:"[^"]*"|'[^']*'|\$\([^)]*\)|\S)*(?:\s+|$)|timeout\s+(?:-\S+\s+)*\S+\s+|env\s+)+/, '');
  if (!s || /^(?:for|case|function)\b/.test(s)) return null;
  const args = wordsOf(s);
  const head = baseName(unquote(args[0] || ''));
  const rest = args.slice(1);
  const plain = rest.filter((w) => !/^-/.test(w) && !/^[<>|&\d]/.test(w));
  if (TESTS.test(' ' + s)) return { kind: 'tests' };
  if (INSTALL.test(s)) return { kind: 'install' };
  if (/^(?:cat|echo|printf|tee)$/.test(head)) {
    const file = head === 'tee' ? plain[0] : target(s);
    if (file) return { kind: 'write', file: nameOf(file) };
    if (head !== 'cat') return null;
  }
  if (head === 'sed') {
    if (/^-[a-zA-Z]*i/.test(rest.find((w) => /^-[a-zA-Z]*i/.test(w)) || '')) return { kind: 'edit', file: nameOf(plain[plain.length - 1] || '') };
    // what is left after the script: quoted, s/../../ or a line range (already dropped with the numbers)
    return piped ? null : { kind: 'read', files: plain.filter((w) => !/^['"]|^[sy][/|#,]/.test(w)).map(nameOf) };
  }
  if (READ.test(head)) return piped ? null : { kind: 'read', files: (head === 'jq' ? plain.slice(1) : plain).map(nameOf) };
  if (SEARCH.test(head)) return piped ? null : { kind: 'search' };
  if (LIST.test(head)) return { kind: 'list' };
  if (SCRIPT.test(head)) {
    const file = rest.find((w) => !/^-/.test(w));
    if (file && SCRIPT_FILE.test(unquote(file)) && !rest.slice(0, rest.indexOf(file)).some((w) => /^-(?:e|c|p|-eval)$/.test(w))) return { kind: 'script', file: nameOf(file) };
    return { kind: 'snippet' };
  }
  if (SCRIPT_FILE.test(head) && /[\\/]/.test(args[0])) return { kind: 'script', file: head };
  if (head === 'curl' || head === 'wget' || /^(?:Invoke-WebRequest|iwr|irm)$/.test(head)) {
    const m = /\bhttps?:\/\/([\w.-]+)|\b(localhost|127\.0\.0\.1)\b/.exec(s);
    return { kind: 'fetch', host: m ? (m[1] || m[2]).replace(/^www\./, '') : '' };
  }
  if (head === 'git') {
    const verb = plain.filter((w, i) => !(rest[rest.indexOf(w) - 1] === '-C' && i === 0))[0] || '';
    return { kind: LOOK.test(verb) ? 'changes' : verb === 'commit' || verb === 'push' || verb === 'clone' ? verb : 'git' };
  }
  if (head === 'mkdir') return { kind: 'folder' };
  if (head === 'cp') return { kind: 'copy' };
  if (head === 'mv') return { kind: 'move' };
  if (/^(?:rm|rmdir|del|Remove-Item)$/.test(head)) return { kind: 'remove' };
  if (head === 'sleep' || head === 'wait') return { kind: 'wait' };
  return /^(?:cd|pushd|popd|export|set|echo|true|false|test|\[|\[\[|done|fi|esac|sort|uniq|cut|tr|awk|xargs|column|exit|kill|source|\.)$/.test(head) ? null : { kind: '?' };
}

/**
 * What a command does, or null when it is better shown as it is: { kind, file, files, host, text }.
 * The most telling part wins: writing a file and then running the tests is "ran the tests".
 */
export function readCommand(command) {
  const cmd = clean(command).replace(/\\\n/g, ' ').slice(0, 20000);
  // on one line (as in the list) the here-document can no longer be told from what follows it
  const at = cmd.includes('\n') ? -1 : cmd.search(/<<-?\s*['"]?[A-Za-z_]/);
  let best = null;
  let unknown = false;
  const files = [];
  for (const p of parts(at > 0 ? cmd.slice(0, at) : cmd)) {
    const k = kindOfPart(p);
    if (!k) continue;
    if (k.kind === '?') { unknown = true; continue; }
    if (k.kind === 'read') files.push(...k.files.filter(Boolean));
    if (!best || RANK[k.kind] > RANK[best.kind]) best = { ...k, text: p.text.replace(/\s+/g, ' ') };
  }
  if (!best || (unknown && RANK[best.kind] < 5)) return null; // something else in there may be the point
  if (best.kind === 'read') best = { ...best, files: [...new Set(files)] };
  return best;
}

/** Short enough to be read as it is: one command, nothing chained, sent or quoted at length. */
export function isShort(command) { const c = clean(command).trim(); return c.length > 0 && c.length <= 44 && !/[\n;|<>`]|&&|\$\(/.test(c); }

/** Does this text look like a command, rather than the agent's own words about one? */
export function looksLikeCommand(text) {
  return /^(?:\w+=|[a-z./~$({"'[-])/.test(text) || /&&|\|\||\$\(|\s[|;<>]\s|;\s|\s--?\w/.test(text);
}
