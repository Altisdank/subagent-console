// All visible words come from copy.json: { group: { key: text } }.
let copy = {};

export const LOCALE = 'en-GB';
export function setCopy(table) { copy = table; }

export function has(key) { return typeof lookup(key) === 'string'; }
function lookup(key) { return key.split('.').reduce((o, k) => (o === null || o === undefined ? o : o[k]), copy); }

export function t(key, vars) {
  const str = lookup(key);
  if (typeof str !== 'string') return key;
  return str.replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
}

const nf = new Intl.NumberFormat(LOCALE);
export function num(n) { return nf.format(n); }

export function tn(key, n, vars) { return t(key + (n === 1 ? '_one' : '_other'), { n: num(n), ...vars }); }

/** Like t(), but a placeholder may be a DOM node. Returns an array of strings and nodes. */
export function tx(key, vars) {
  const str = lookup(key);
  if (typeof str !== 'string') return [key];
  return str.split(/(\{\w+\})/).filter(Boolean).map((part) => {
    const m = /^\{(\w+)\}$/.exec(part);
    return m && vars && m[1] in vars ? vars[m[1]] : part;
  });
}
