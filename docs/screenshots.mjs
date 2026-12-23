#!/usr/bin/env node
// Takes every picture in docs/images again, from the invented example conversation (never from real logs).
// Needs Playwright with Chromium, like the browser tests.
//
//   node docs/screenshots.mjs [output folder]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { workspace, openPage, openAgent, steps, skip, wait, T } from '../test/e2e/harness.mjs';

const OUT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), 'images'));
const MAX_BYTES = 500_000;
const DESKTOP = { size: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'en-GB' };
const PHONE = { size: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-GB' };

/* ------------------------------------------------------- smaller PNG files */

/** Pixels of an 8-bit RGB or RGBA PNG, the only kinds Chromium writes, as RGB. */
function decode(png) {
  let width, height, bpp;
  const data = [];
  for (let p = 8; p < png.length;) {
    const size = png.readUInt32BE(p);
    const type = png.toString('latin1', p + 4, p + 8);
    const body = png.subarray(p + 8, p + 8 + size);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); bpp = body[9] === 6 ? 4 : 3; }
    if (type === 'IDAT') data.push(body);
    p += size + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  const stride = width * bpp;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const a = x >= bpp ? px[at - bpp] : 0;
      const b = y ? px[at - stride] : 0;
      const c = x >= bpp && y ? px[at - stride - bpp] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      px[at] = raw[y * (stride + 1) + 1 + x] + guess;
    }
  }
  const rgb = new Uint32Array(width * height);
  for (let i = 0; i < rgb.length; i++) rgb[i] = (px[i * bpp] << 16) | (px[i * bpp + 1] << 8) | px[i * bpp + 2];
  return { width, height, rgb };
}

const distance = (a, b) => ((a >> 16) - (b >> 16)) ** 2 + (((a >> 8) & 255) - ((b >> 8) & 255)) ** 2 + ((a & 255) - (b & 255)) ** 2;

/** The same picture with at most 256 colours: the most common ones exactly (soft glows need them), the rest by the nearest. */
function compact(png) {
  const { width, height, rgb } = decode(png);
  const count = new Map();
  for (const c of rgb) count.set(c, (count.get(c) || 0) + 1);
  const common = [...count.keys()].sort((a, b) => count.get(b) - count.get(a) || a - b);
  let palette;
  for (let gap = 0; !palette || palette.length > 256; gap += 3) {
    palette = common.slice(0, 150);
    for (const c of common.slice(150)) if (palette.length <= 256 && palette.every((p) => distance(p, c) > gap)) palette.push(c);
  }
  const nearest = new Map(common.map((c) => [c, palette.reduce((best, p, i) => (distance(p, c) < distance(palette[best], c) ? i : best), 0)]));
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows[y * (width + 1) + 1 + x] = nearest.get(rgb[y * width + x]);
  const chunk = (type, body) => {
    const named = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const out = Buffer.alloc(named.length + 8);
    out.writeUInt32BE(body.length, 0); named.copy(out, 4); out.writeUInt32BE(crc(named), named.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 3;
  return Buffer.concat([png.subarray(0, 8), chunk('IHDR', head), chunk('PLTE', Buffer.from(palette.flatMap((c) => [c >> 16, (c >> 8) & 255, c & 255]))),
    chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/* ------------------------------------------------------------ the pictures */

function save(name, png) {
  const small = compact(png);
  if (small.length > MAX_BYTES) throw new Error(`${name} is ${small.length} bytes, more than ${MAX_BYTES}`);
  fs.writeFileSync(path.join(OUT, name), small);
  console.log(`${name}  ${Math.round(small.length / 1000)} kB`);
}

if (skip) { console.error(skip); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
const w = workspace();
try {
  const fx = w.fixtures(['demo']);
  const agent = (name) => {
    const found = Object.values(fx.manifest.agents).find((a) => a.description === name);
    if (!found) throw new Error(`the example conversation has no subagent "${name}"`);
    return found;
  };
  const done = agent('Map how bookings are stored');
  const atWork = agent('Write the cancellation flow');

  const server = await w.server(fx);
  const browser = await w.browser();
  const shoot = async (view, agent, button) => {
    const { page, seen, close } = await openPage(browser, server.url, view);
    await page.locator('[data-agent]').first().waitFor();
    if (agent) { await openAgent(page, agent); await steps(page).waitFor(); }
    if (button) await page.getByRole('button', { name: button }).first().click();
    await page.evaluate(() => document.fonts.ready);
    await wait(700); // the first scroll and fades are over
    if (seen.errors.length) throw new Error(seen.errors.join('\n'));
    const png = await page.screenshot();
    await close();
    return png;
  };

  save('overview.png', await shoot(DESKTOP, done));
  save('at-work.png', await shoot(DESKTOP, atWork));
  save('final-report.png', await shoot(DESKTOP, done, T('agent.jumpToReport')));

  const pair = [await shoot(PHONE), await shoot(PHONE, atWork)].map((png) => `<img src="data:image/png;base64,${png.toString('base64')}">`);
  const frame = await browser.newPage({ viewport: { width: 860, height: 892 }, deviceScaleFactor: 2 });
  await frame.setContent(`<style>body{margin:0;padding:24px;display:flex;gap:32px;background:#0d0c0a}img{width:390px;height:844px;border-radius:28px;box-shadow:0 0 0 1px #3a342b}</style>${pair.join('')}`);
  await frame.locator('img').last().waitFor();
  save('phone.png', await frame.screenshot());
} finally { await w.close(); }
