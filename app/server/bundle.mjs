// Turns the web app (an ES module graph plus css and json) into ONE self-contained HTML page.
// Needed because a page opened from file:// may not import sibling modules, and a claude.ai artifact
// may not load them. Every module keeps its own function scope, so names never collide and the code in
// the page is the code in the repository.
//
// Supported module syntax (the project rule, anything else throws at build time): static relative
// imports, named exports, `import * as`, re-exports, side-effect imports, default import of a .json file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP_DIR = path.join(HERE, '..');
export const WEB_DIR = path.join(APP_DIR, 'web');

/* ------------------------------------------------------------ 1. scanner */

const RE_WORD = /[A-Za-z0-9_$\u0080-\uffff]/;
// A "/" after one of these words starts a regular expression, not a division.
const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'instanceof', 'do', 'else', 'yield', 'await']);

/**
 * Walk the code once and report every word that is real code (not in a string, comment, template text
 * or regular expression): onWord(word, index, depth, previousToken). Only what finding import/export needs.
 */
function scan(code, onWord, onPunct) {
  const n = code.length;
  let i = 0;
  let depth = 0;
  let prev = ''; // last significant token: a word or one punctuation character
  const templates = []; // brace depth at which each open `${` returns to template text

  const skipString = (q) => {
    i++;
    while (i < n && code[i] !== q) i += code[i] === '\\' ? 2 : 1;
    i++;
  };
  const skipTemplate = () => { // i is just inside the text of a template literal
    while (i < n) {
      const c = code[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { i++; prev = '`'; return; }
      if (c === '$' && code[i + 1] === '{') { i += 2; templates.push(depth); depth++; prev = '{'; return; }
      i++;
    }
  };
  const skipRegex = () => { // returns false when this "/" cannot be a regular expression
    let j = i + 1;
    let cls = false;
    for (; j < n; j++) {
      const c = code[j];
      if (c === '\n') return false;
      if (c === '\\') { j++; continue; }
      if (c === '[') cls = true;
      else if (c === ']') cls = false;
      else if (c === '/' && !cls) break;
    }
    if (j >= n) return false;
    j++;
    while (j < n && RE_WORD.test(code[j])) j++;
    i = j;
    return true;
  };

  while (i < n) {
    const c = code[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '/' && code[i + 1] === '/') { const nl = code.indexOf('\n', i); i = nl === -1 ? n : nl; continue; }
    if (c === '/' && code[i + 1] === '*') { const e = code.indexOf('*/', i + 2); i = e === -1 ? n : e + 2; continue; }
    if (c === '"' || c === "'") { skipString(c); prev = '"'; continue; }
    if (c === '`') { i++; skipTemplate(); continue; }
    if (RE_WORD.test(c)) {
      let j = i + 1;
      while (j < n && RE_WORD.test(code[j])) j++;
      const word = code.slice(i, j);
      const at = i;
      i = j;
      onWord(word, at, depth, prev);
      prev = word;
      continue;
    }
    if (c === '/') {
      const operand = prev !== '' && (RE_WORD.test(prev[0]) ? !REGEX_AFTER.has(prev) : prev === ')' || prev === ']' || prev === '"' || prev === '`');
      if (!operand && skipRegex()) { prev = '"'; continue; }
    }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') {
      depth--;
      if (c === '}' && templates.length && templates[templates.length - 1] === depth) { templates.pop(); i++; skipTemplate(); continue; }
    }
    if (onPunct) onPunct(c, i, depth);
    prev = c;
    i++;
  }
  if (depth !== 0) throw new Error('unbalanced brackets');
}

/* ------------------------------------------------- 2. imports and exports */

const ID = '[A-Za-z_$][\\w$]*';
const FROM = '\\s*from\\s*(["\'])([^"\'\\n]+)\\1(?:\\s*with\\s*\\{[^}]*\\})?[ \\t]*;?';
const RE_IMPORT_NAMES = new RegExp('^import\\s*\\{([^}]*)\\}' + FROM.replace('\\1', '\\2'));
const RE_IMPORT_NS = new RegExp('^import\\s*\\*\\s*as\\s+(' + ID + ')' + FROM.replace('\\1', '\\2'));
const RE_IMPORT_DEFAULT = new RegExp('^import\\s+(' + ID + ')' + FROM.replace('\\1', '\\2'));
const RE_IMPORT_BARE = /^import\s*(["'])([^"'\n]+)\1[ \t]*;?/;
const RE_EXPORT_FROM = new RegExp('^export\\s*\\{([^}]*)\\}' + FROM.replace('\\1', '\\2'));
const RE_EXPORT_STAR = new RegExp('^export\\s*\\*(?:\\s*as\\s+(' + ID + '))?' + FROM.replace('\\1', '\\2'));
const RE_EXPORT_NAMES = /^export\s*\{([^}]*)\}[ \t]*;?/;
const RE_EXPORT_DECL = new RegExp('^export\\s+(async\\s+function\\s*\\*?|function\\s*\\*?|class|const|let|var)\\s*(' + ID + ')');
const RE_CALLABLE = new RegExp('^\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^()]*\\)\\s*=>|' + ID + '\\s*=>)');

/** "a, b as c" -> [["a","a"],["b","c"]] */
function nameList(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(s);
    if (!m) throw new Error('unsupported name list: ' + s);
    return [m[1], m[2] || m[1]];
  });
}

/** Parse one module: its dependencies, its exports and its body without import/export syntax. */
export function parseModule(code, name) {
  const fail = (what, at) => { throw new Error(`${name}:${code.slice(0, at).split('\n').length}: ${what}`); };
  const imports = []; // { spec, names: [[theirs, local]], ns, side }
  const exports = new Map(); // exported name -> { local } | { spec, theirs } ; kind: function|class|const|callable|let
  const stars = [];
  const cuts = []; // [start, end, replacement]
  const words = [];
  const commas = [];
  let awaits = false;

  try {
    scan(code, (word, at, depth, prev) => {
      if (prev === '.' || (word !== 'import' && word !== 'export' && word !== 'await')) return;
      if (word === 'await') { if (depth === 0) awaits = true; return; }
      words.push([word, at, depth]);
    }, (c, at, depth) => { if (depth === 0 && (c === ',' || c === ';')) commas.push([c, at]); });
  } catch (e) { throw new Error(name + ': ' + e.message); }

  for (const [word, at, depth] of words) {
    const rest = code.slice(at);
    if (word === 'import') {
      if (/^import\s*\(/.test(rest)) fail('unsupported: dynamic import()', at);
      if (/^import\s*\./.test(rest)) fail('unsupported: import.meta', at);
    }
    if (depth !== 0) { if (/^(import|export)\s*[:(,}=]/.test(rest)) continue; fail('unsupported: ' + word + ' inside a block', at); }
    let m;
    if (word === 'import') {
      if ((m = RE_IMPORT_NAMES.exec(rest))) imports.push({ spec: m[3], names: nameList(m[1]) });
      else if ((m = RE_IMPORT_NS.exec(rest))) imports.push({ spec: m[3], names: [], ns: m[1] });
      else if ((m = RE_IMPORT_DEFAULT.exec(rest)) && m[3].endsWith('.json')) imports.push({ spec: m[3], names: [], ns: m[1] });
      else if ((m = RE_IMPORT_BARE.exec(rest))) imports.push({ spec: m[2], names: [], side: true });
      else fail('unsupported import form', at);
      cuts.push([at, at + m[0].length, '']);
    } else if ((m = RE_EXPORT_FROM.exec(rest))) {
      imports.push({ spec: m[3], names: [], side: true });
      for (const [theirs, mine] of nameList(m[1])) exports.set(mine, { spec: m[3], theirs });
      cuts.push([at, at + m[0].length, '']);
    } else if ((m = RE_EXPORT_STAR.exec(rest))) {
      imports.push({ spec: m[3], names: [], side: true });
      if (m[1]) exports.set(m[1], { spec: m[3], theirs: '*' }); else stars.push(m[3]);
      cuts.push([at, at + m[0].length, '']);
    } else if ((m = RE_EXPORT_NAMES.exec(rest))) {
      for (const [local, mine] of nameList(m[1])) exports.set(mine, { local, kind: 'unknown' });
      cuts.push([at, at + m[0].length, '']);
    } else if ((m = RE_EXPORT_DECL.exec(rest))) {
      const word2 = m[1].replace(/\s+/g, ' ');
      const kind = /function/.test(word2) ? 'function' : word2;
      const add = (id, tail) => exports.set(id, { local: id, kind: kind === 'const' && RE_CALLABLE.test(tail) ? 'callable' : kind });
      add(m[2], rest.slice(m[0].length));
      if (kind === 'const' || kind === 'let' || kind === 'var') {
        // further declarators: export const a = 1, b = 2;
        for (const [c, p] of commas) {
          if (p < at + m[0].length) continue;
          if (c === ';' || /\n(?=[^\s,])/.test(code.slice(at, p))) break;
          const d = new RegExp('^,\\s*(' + ID + ')').exec(code.slice(p));
          if (d) add(d[1], code.slice(p + d[0].length));
        }
      }
      cuts.push([at, at + /^export\s+/.exec(rest)[0].length, '']);
    } else fail('unsupported export form', at);
  }

  let body = '';
  let pos = 0;
  for (const [s, e, r] of cuts) { body += code.slice(pos, s) + r; pos = e; }
  body += code.slice(pos);

  for (const [mine, x] of exports) {
    // Importers copy the value once. A binding that changes later would silently go stale: refuse it.
    if (x.kind !== 'let' && x.kind !== 'var') continue;
    const id = x.local.replace(/\$/g, '\\$');
    const writes = body.match(new RegExp('(?<![\\w$.])' + id + '\\s*(?:=(?![=>])|[-+*/%&|^]=|\\+\\+|--|\\?\\?=|\\|\\|=|&&=)|(?:\\+\\+|--)' + id + '(?![\\w$])', 'g')) || [];
    if (writes.length > 1) throw new Error(`${name}: unsupported: exported "${mine}" is reassigned; export a function that returns it`);
  }
  // Inside an inline <script> these two sequences end or derail the element, wherever they stand.
  if (/<\/script|<!--/i.test(code)) throw new Error(name + ' contains "</script" or "<!--": not allowed in sources that get inlined');
  // Compiled, never run: finds syntax errors now, and tells a real top-level await from `async () => await x`.
  const compile = (prefix) => new vm.Script(`(${prefix}() => {\n${body}\n})`, { filename: name, lineOffset: -1 });
  try { compile(''); awaits = false; } catch (e) { if (!awaits) throw new Error(name + ': ' + e.message); compile('async '); }
  return { name, body, imports, exports, stars, awaits };
}

/* ---------------------------------------------------------- 3. the bundle */

/** modules: Map(id -> parsed module | { json }), resolve(fromId, spec) -> id. Returns the script text. */
function emit(entry, modules, resolve) {
  const order = [];
  const state = new Map(); // id -> 1 (being visited) | 2 (done)
  const late = new Set(); // "importer\0dependency" pairs that close an import cycle
  (function visit(id) {
    state.set(id, 1);
    for (const im of modules.get(id).imports || []) {
      const dep = resolve(id, im.spec);
      if (state.get(dep) === 1) late.add(id + '\0' + dep);
      else if (!state.has(dep)) visit(dep);
    }
    state.set(id, 2);
    order.push(id);
  })(entry);
  const num = new Map(order.map((id, i) => [id, i]));

  // Follow re-exports to the module that owns the name.
  function owner(id, name, seen = new Set()) {
    const mod = modules.get(id);
    if (seen.has(id)) return null;
    seen.add(id);
    const x = mod.exports.get(name);
    if (x) return x.spec === undefined ? { id, x } : x.theirs === '*' ? { id: resolve(id, x.spec), star: true } : owner(resolve(id, x.spec), x.theirs, seen);
    for (const s of mod.stars) { const o = owner(resolve(id, s), name, seen); if (o) return o; }
    return null;
  }

  const out = ["(() => {\n'use strict';\nconst __sc = [];"];
  for (const id of order) {
    const mod = modules.get(id);
    const k = num.get(id);
    if (mod.json !== undefined) { out.push(`// ${mod.name}\n__sc[${k}] = ${safeJson(mod.json)};`); continue; }
    const head = [];
    for (const im of mod.imports) {
      const dep = resolve(id, im.spec);
      const target = modules.get(dep);
      const cyclic = late.has(id + '\0' + dep);
      if (im.ns) {
        if (cyclic) throw new Error(`${mod.name}: unsupported: "import * as" from ${target.name} in an import cycle`);
        head.push(`const ${im.ns} = __sc[${num.get(dep)}];`);
      }
      const direct = [];
      for (const [theirs, local] of im.names) {
        const o = owner(dep, theirs);
        if (!o) throw new Error(`${mod.name}: ${target.name} has no export named "${theirs}"`);
        if (!cyclic) { direct.push(theirs === local ? theirs : theirs + ': ' + local); continue; }
        // The other module has not run yet. A function can be reached when it is called; a value cannot.
        if (o.star || !['function', 'callable', 'unknown'].includes(o.x.kind)) throw new Error(`${mod.name}: unsupported: "${theirs}" from ${target.name} is a value in an import cycle`);
        head.push(`const ${local} = (...a) => __sc[${num.get(dep)}].${theirs}(...a);`);
      }
      if (direct.length) head.push(`const { ${direct.join(', ')} } = __sc[${num.get(dep)}];`);
    }
    const names = new Map();
    const collect = (from, seen) => { // export * from: every name the other module offers
      if (seen.has(from)) return;
      seen.add(from);
      const m = modules.get(from);
      for (const n of m.exports.keys()) if (!names.has(n)) names.set(n, `__sc[${num.get(from)}].${n}`);
      for (const s of m.stars) collect(resolve(from, s), seen);
    };
    for (const [n, x] of mod.exports) names.set(n, x.spec === undefined ? x.local : x.theirs === '*' ? `__sc[${num.get(resolve(id, x.spec))}]` : `__sc[${num.get(resolve(id, x.spec))}].${x.theirs}`);
    for (const s of mod.stars) collect(resolve(id, s), new Set([id]));
    if (mod.awaits && id !== entry) throw new Error(mod.name + ': unsupported: top-level await outside the entry module');
    const ret = names.size ? 'return { __proto__: null, ' + [...names].map(([n, v]) => (n === v ? n : n + ': ' + v)).join(', ') + ' };' : 'return {};';
    out.push(`// ${mod.name}\n__sc[${k}] = (${mod.awaits ? 'async ' : ''}() => {${head.length ? '\n' + head.join('\n') : ''}\n${mod.body.trim()}\n${ret}\n})();`);
  }
  out.push('})();');
  return out.join('\n');
}

/** Bundle the graph that starts at `entry` (a file below `root`). */
export function bundleModules(entry, { root = APP_DIR } = {}) {
  const modules = new Map();
  const short = (f) => path.relative(root, f).split(path.sep).join('/');
  const resolved = new Map();
  const resolve = (from, spec) => {
    const key = from + '\0' + spec;
    if (resolved.has(key)) return resolved.get(key);
    if (!/^\.{1,2}\//.test(spec)) throw new Error(`${short(from)}: unsupported import "${spec}": only relative paths`);
    let f = path.resolve(path.dirname(from), spec);
    // The server offers app/core at /core/, so "./core/x.mjs" written in app/web means app/core/x.mjs.
    const webCore = path.join(root, 'web', 'core') + path.sep;
    if (!fs.existsSync(f) && f.startsWith(webCore)) f = path.join(root, 'core', f.slice(webCore.length));
    if (!fs.existsSync(f)) throw new Error(`${short(from)}: cannot find "${spec}"`);
    if (path.relative(root, f).startsWith('..')) throw new Error(`${short(from)}: "${spec}" is outside the app folder`);
    resolved.set(key, f);
    return f;
  };
  const queue = [path.resolve(entry)];
  for (let i = 0; i < queue.length; i++) {
    const f = queue[i];
    if (modules.has(f)) continue;
    const code = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
    const mod = f.endsWith('.json') ? { name: short(f), json: JSON.parse(code), imports: [], exports: new Map(), stars: [] } : parseModule(code, short(f));
    modules.set(f, mod);
    for (const im of mod.imports) queue.push(resolve(f, im.spec));
  }
  return { code: emit(path.resolve(entry), modules, resolve), files: [...modules.keys()].map(short) };
}

/** The same for sources given as text, in any order; the last one is the entry. */
export function inlineModules(sources) {
  const stem = (p) => path.posix.normalize(p).replace(/\.m?js$/, '');
  const modules = new Map(sources.map(({ name, code }) => [name, parseModule(code, name)]));
  const resolve = (from, spec) => {
    const want = stem(path.posix.join(path.posix.dirname(from), spec));
    for (const id of modules.keys()) if (stem(id) === want) return id;
    throw new Error(`${from}: cannot find "${spec}"`);
  };
  return emit(sources[sources.length - 1].name, modules, resolve);
}

/* ------------------------------------------------------------ 4. the page */

export const sha256 = (s) => "'sha256-" + crypto.createHash('sha256').update(s, 'utf8').digest('base64') + "'";

/** JSON for a <script> element: no "<" (cannot end the element) and no raw U+FFFD (publishing refuses it). */
export function safeJson(o) {
  return JSON.stringify(o).replace(/[<\u2028\u2029\ufffd]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');

const MIME = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
function dataUri(file) {
  const type = MIME[path.extname(file)];
  if (!type) throw new Error('cannot inline ' + path.basename(file));
  return `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;
}

/** A css file with its @imports and local url()s pulled in. */
function inlineCss(file, seen = new Set()) {
  if (seen.has(file)) return '';
  seen.add(file);
  const dir = path.dirname(file);
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
    .replace(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)["']?\s*\)?\s*;/g, (_, spec) => inlineCss(path.resolve(dir, spec), seen))
    .replace(/url\(\s*(["']?)(?!data:|#)([^"')]+)\1\s*\)/g, (_, q, spec) => {
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(spec)) throw new Error(path.basename(file) + ': remote url() is not allowed: ' + spec);
      return `url("${dataUri(path.resolve(dir, spec))}")`;
    });
}

const attr = (tag, name) => { const m = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag); return m ? m[1] ?? m[2] ?? m[3] : null; };

/**
 * One self-contained page made from web/index.html.
 *   blocks       { id: value }  -> <script type="application/json" id="…"> elements the app reads
 *   title        text of <title>;  description: <meta name="claude:search">, always right after it
 *   lang         value of <html lang>
 *   csp          false leaves the policy out: claude.ai puts its own policy (and scripts) on an artifact
 *   connect      connect-src of the policy: 'none' for a saved copy
 */
export function buildPage({ webDir = WEB_DIR, root = APP_DIR, blocks = {}, title = 'Subagent Console for Claude', description = '', lang = 'sv', csp = true, connect = "'none'" } = {}) {
  const local = (ref) => path.join(webDir, ref.replace(/^\.?\//, '').replace(/[?#].*$/, ''));
  let html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->\n?/g, '');
  let css = '';
  let entry = null;
  let icon = '';
  html = html.replace(/[ \t]*<link\b[^>]*>\n?/gi, (tag) => {
    const rel = String(attr(tag, 'rel') || '').toLowerCase();
    const href = attr(tag, 'href') || '';
    if (rel === 'stylesheet') { css += inlineCss(local(href)) + '\n'; return ''; }
    if (/\bicon\b/.test(rel) && !icon) icon = `<link rel="icon" href="${href.startsWith('data:') ? href : dataUri(local(href))}">\n`;
    return ''; // modulepreload, manifest, touch icons: they only name other files
  });
  html = html.replace(/[ \t]*<style\b[^>]*>([\s\S]*?)<\/style>\n?/gi, (_, body) => { css += body + '\n'; return ''; });
  html = html.replace(/[ \t]*<script\b([^>]*)>([\s\S]*?)<\/script>\n?/gi, (tag, a, body) => {
    const src = attr(' ' + a, 'src');
    if (!src || body.trim() || entry) throw new Error('index.html may hold one <script type="module" src="…"> and no other script');
    entry = local(src);
    return '';
  });
  if (!entry) throw new Error('index.html has no <script type="module" src="…">');
  if (/<\/style/i.test(css)) throw new Error('a stylesheet contains "</style"');
  css = css.trim() + '\n';

  const { code, files } = bundleModules(entry, { root });
  const script = '\n' + code + '\n';
  const style = '\n' + css;
  const data = Object.entries(blocks).map(([id, value]) => `<script type="application/json" id="${escapeHtml(id)}">${safeJson(value)}</script>\n`).join('');
  const policy = `default-src 'none'; script-src ${sha256(script)}; style-src ${sha256(style)}; img-src data: blob:; font-src data:; connect-src ${connect}; base-uri 'none'; form-action 'none'`;
  const head = [
    '<meta charset="utf-8">',
    csp ? `<meta http-equiv="Content-Security-Policy" content="${policy}">` : '',
    `<title>${escapeHtml(title)}</title>`,
    description ? `<meta name="claude:search" content="${escapeHtml(description)}">` : '',
  ].filter(Boolean).join('\n') + '\n';
  html = html.replace(/[ \t]*<meta\b[^>]*\bcharset\s*=[^>]*>\n?/i, '').replace(/[ \t]*<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy[^>]*>\n?/gi, '').replace(/[ \t]*<title>[\s\S]*?<\/title>\n?/i, '');
  // Function replacements: the inserted text may contain "$&", which a string replacement would expand.
  html = html.replace(/<head\b[^>]*>\n?/i, (m) => m.trimEnd() + '\n' + head);
  html = html.replace(/<\/head>/i, (m) => icon + '<style>' + style + '</style>\n' + m);
  html = html.replace(/<html\b[^>]*>/i, (m) => (/\slang\s*=/.test(m) ? m.replace(/\slang\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/, ` lang="${escapeHtml(lang)}"`) : m.replace('>', ` lang="${escapeHtml(lang)}">`)));
  html = html.replace(/<\/body>/i, (m) => data + '<script>' + script + '</script>\n' + m);
  if (html.includes('\ufffd')) throw new Error('the page contains U+FFFD (a source file is not valid UTF-8, or has that character in it)');
  return { html, bytes: Buffer.byteLength(html), files };
}
