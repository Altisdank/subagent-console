// Draws the pods of app/hooks/pods.ts and the wheel and robot of core.ts small, for a terminal, and writes app/hooks/podpixels.ts.
// Only needed after a change to the picture. Needs Playwright and Node.js 22.15 or newer:
//   node --experimental-strip-types app/scripts/build-pane-pods.mjs
import fs from 'node:fs';
import { createRequire, registerHooks } from 'node:module';

// The pane's files import each other without an extension.
registerHooks({ resolve: (name, context, next) => next(context.parentURL?.includes('/app/hooks/') ? name + '.ts' : name, context) });
const { PEOPLE, podSvg } = await import('../hooks/pods.ts');
const { ROBOT, wheelSvg } = await import('../hooks/core.ts');

const { chromium } = createRequire(import.meta.url)('playwright');
const W = 20, COLORS = 64;
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const each = (make) => Array.from({ length: PEOPLE }, (_, who) => make(who));
const POD = [30, 38, 156, 210, 24]; // the part of the picture to take, without the hall, and the height it gets
const small = [
  ...['on', 'dim', 'open'].flatMap((kind) => each((who) => [kind + who, podSvg(kind, who, { isPlain: true }), POD])),
  ['off0', podSvg('off', 0, { isPlain: true }), POD],
  ['red0', podSvg('red', 0, { isPlain: true, exit: 'gone' }), POD],
  ...each((who) => [`red${who}held`, podSvg('red', who, { isPlain: true, robot: ROBOT }), POD]),
  ...[true, false].map((isBusy) => [isBusy ? 'coreBusy' : 'coreCalm', wheelSvg(isBusy), [0, 0, 264, 264, 20]]),
];

const browser = await chromium.launch();
const page = await browser.newPage();
const pictures = await page.evaluate(async ([sources, W]) => Promise.all(sources.map(async ([source, [x, y, w, h, H]]) => {
  const image = new Image(); image.src = source; await image.decode();
  const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d');
  const big = canvas(W * 8, H * 8); big.filter = 'brightness(1.25) contrast(1.15) saturate(1.15)'; big.drawImage(image, x, y, w, h, 0, 0, W * 8, H * 8);
  const tiny = canvas(W, H); tiny.imageSmoothingQuality = 'high'; tiny.drawImage(big.canvas, 0, 0, W, H);
  const { data } = tiny.getImageData(0, 0, W, H);
  return Array.from({ length: W * H }, (_, i) => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]);
})), [small.map(([, svg, part]) => ['data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'), part]), W]);
await browser.close();

// One palette for all of them (k-means): a terminal grid holds a limited number of colour pairs.
const all = pictures.flat();
const nearest = (colors, [r, g, b]) => colors.reduce((best, c, i) => { const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2; return d < best[1] ? [i, d] : best; }, [0, Infinity])[0];
const byLight = [...all].sort((a, b) => a[0] + a[1] + a[2] - b[0] - b[1] - b[2]);
let palette = Array.from({ length: COLORS }, (_, i) => byLight[Math.floor((i + 0.5) / COLORS * byLight.length)]);
for (let round = 0; round < 40; round++) {
  const sums = palette.map(() => [0, 0, 0, 0]);
  for (const c of all) { const s = sums[nearest(palette, c)]; s[0] += c[0]; s[1] += c[1]; s[2] += c[2]; s[3]++; }
  palette = palette.map((c, i) => (sums[i][3] ? sums[i].slice(0, 3).map((v) => v / sums[i][3]) : c));
}
// Claude Code draws a terminal grid in steps of 17 for each colour: choose the steps here.
const hex = (c) => c.map((v) => (Math.round(v / 17) * 17).toString(16).padStart(2, '0')).join('');
const rows = small.map(([name], i) => `  ${name}:\n    '${pictures[i].map((c) => DIGITS[nearest(palette, c)]).join('')}',`);
fs.writeFileSync(new URL('../hooks/podpixels.ts', import.meta.url), `// Written by app/scripts/build-pane-pods.mjs from the picture in pods.ts. Do not edit.
// Pictures ${W} pixels wide, a digit for each pixel, which names one of the ${COLORS} colours.

export const DIGITS = '${DIGITS}'
export const PALETTE =
  '${palette.map(hex).join('')}'
export const PIXELS: Readonly<Record<string, string>> = {
${rows.join('\n')}
}
`);
