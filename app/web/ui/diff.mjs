// Line diff for Edit steps. Small inputs get a real diff; huge ones are shown as removed + added.
export function lineDiff(before, after) {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const out = a.slice(0, start).map((x) => ['ctx', x]);
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  if (x.length * y.length > 200000) {
    for (const l of x) out.push(['del', l]);
    for (const l of y) out.push(['add', l]);
  } else {
    const w = y.length + 1;
    const lcs = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { out.push(['ctx', x[i]]); i++; j++; } else if (i < x.length && (j >= y.length || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) out.push(['del', x[i++]]);
      else out.push(['add', y[j++]]);
    }
  }
  for (const l of a.slice(endA)) out.push(['ctx', l]);
  return out;
}

export function countDiff(rows) {
  let added = 0;
  let removed = 0;
  for (const [k] of rows) if (k === 'add') added++; else if (k === 'del') removed++;
  return { added, removed };
}

/** The edits of one Edit / MultiEdit / NotebookEdit call. */
export function editsOf(input) {
  const list = Array.isArray(input.edits) ? input.edits : [input];
  return list.filter((e) => e && typeof e === 'object').map((e) => [String(e.old_string || ''), String(e.new_string !== undefined ? e.new_string : e.new_source || '')]);
}
