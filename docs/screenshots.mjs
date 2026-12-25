#!/usr/bin/env node
// Takes every picture in docs/images again, from the invented example conversation (never from real logs):
// the ones in README.md, and the ones on the website (docs/index.html), whose names begin with "site-".
// Not pane-terminal.png and pane-pods.jpg: they show the pane inside Claude Code, with the same example.
// Needs Playwright with Chromium, like the browser tests.
//
//   node docs/screenshots.mjs [output folder]
//
// The website's demo page, docs/demo/index.html, is the product's own export of the same conversation:
//
//   node test/fixtures/gen-fixtures.mjs --out <tmp> --demo
//   HOME=<tmp> node app/cli.mjs --export docs/demo/index.html
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { workspace, openPage, openAgent, steps, roster, skip, wait, ROOT, T } from '../test/e2e/harness.mjs';

const OUT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), 'images'));
const MAX_BYTES = 500_000;
// The story ends at 14:32, but the example logs always end now. So use the time zone where it is about two in the afternoon.
const EAST = 14 - new Date().getUTCHours();
const VIEW = { deviceScaleFactor: 2, locale: 'en-GB', timezoneId: EAST ? `Etc/GMT${EAST > 0 ? '-' : '+'}${Math.abs(EAST)}` : 'Etc/GMT' }; // yes, the sign is the other way round
const DESKTOP = { ...VIEW, size: { width: 1440, height: 900 } };
const PHONE = { ...VIEW, size: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const at = (view, width, height) => ({ ...view, size: { width, height } });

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
  const small = name.endsWith('.jpg') ? png : compact(png);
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
  const failed = agent('Run the whole test suite');

  const server = await w.server(fx);
  const browser = await w.browser();
  /** `part(page)` gives the rectangle to keep; without it the picture is the whole window. */
  const shoot = async (view, agent, button, part, photo) => {
    const { page, seen, close } = await openPage(browser, server.url, view);
    await page.locator('[data-agent]').first().waitFor();
    if (agent) { await openAgent(page, agent); await steps(page).waitFor(); }
    if (button) await page.getByRole('button', { name: button }).first().click();
    await page.evaluate(() => document.fonts.ready);
    await wait(photo ? 3000 : 700); // the first scroll and fades are over, and the robot is where it is going
    if (seen.errors.length) throw new Error(seen.errors.join('\n'));
    const png = await page.screenshot({ ...(part && { clip: await part(page) }), ...(photo && { type: 'jpeg', quality: 82 }) });
    await close();
    return png;
  };

  save('overview.png', await shoot(DESKTOP, done));
  save('at-work.png', await shoot(DESKTOP, atWork));
  save('final-report.png', await shoot(DESKTOP, done, T('agent.jumpToReport')));
  const pods = await shoot(DESKTOP, atWork, T('pods.title'), null, true);
  save('pods.jpg', pods); // too many colours for a small PNG

  const pair = [await shoot(PHONE), await shoot(PHONE, atWork)].map((png) => `<img src="data:image/png;base64,${png.toString('base64')}">`);
  const frame = await browser.newPage({ viewport: { width: 860, height: 892 }, deviceScaleFactor: 2 });
  await frame.setContent(`<style>body{margin:0;padding:24px;display:flex;gap:32px;background:#0d0c0a}img{width:390px;height:844px;border-radius:28px;box-shadow:0 0 0 1px #3a342b}</style>${pair.join('')}`);
  await frame.locator('img').last().waitFor();
  save('phone.png', await frame.screenshot());

  /* ---------------------------------------------------------- the website */

  save('site-tablet.png', await shoot(at(DESKTOP, 900, 760), atWork));
  save('site-phone.png', await shoot(at(PHONE, 390, 640)));
  save('site-window.png', await shoot(at(DESKTOP, 460, 900))); // as wide as the window is the first time

  // The list, down to the last row that is wanted whole.
  save('site-list.png', await shoot(DESKTOP, done, null, async (page) => {
    const pane = await roster(page).boundingBox();
    const last = await roster(page).locator('[data-agent]').filter({ hasText: 'Check the date rules' }).first().boundingBox();
    return { x: pane.x, y: pane.y, width: pane.width, height: last.y + last.height + 4 - pane.y };
  }));

  // Pieces of one subagent's steps, from the row with the first text to the row with the last one.
  const piece = (from, to) => async (page) => {
    const row = async (text) => (await steps(page).locator('.tl > li').filter({ hasText: text }).first().boundingBox());
    const [a, b] = [await row(from), await row(to)];
    const side = Math.min(16, a.x);
    return { x: a.x - side, y: a.y - 8, width: a.width + 2 * side, height: b.y + b.height - a.y + 16 };
  };
  for (const [name, who, from, to] of [
    ['task', done, T('block.promptTitle'), T('block.promptTitle')],
    ['steps', done, 'I will start with an overview', 'Looked for files'],
    ['thought', done, 'There is both', 'sqlite3'], // the thought, and what it did because of it
    ['report', done, T('block.reportTitle'), T('block.reportTitle')],
    ['failed', failed, 'timed out', 'Ended with an error'],
  ]) {
    save(`site-${name}.png`, await shoot(at(DESKTOP, 1440, 3200), who, null, piece(from, to)));
    save(`site-${name}-phone.png`, await shoot(at(PHONE, 390, 4200), who, null, piece(from, to)));
  }

  // What a link to the website shows in a chat or on social media, and the icon in the browser tab.
  const data = (png) => `data:image/${png[0] === 0xff ? 'jpeg' : 'png'};base64,${png.toString('base64')}`;
  const draw = async (width, height, html, photo) => {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.setContent(html);
    await page.locator('img').last().waitFor();
    const png = await page.screenshot(photo && { type: 'jpeg', quality: 88 });
    await page.close();
    return png;
  };
  const icon = data(fs.readFileSync(path.join(ROOT, 'app', '.claude-plugin', 'icon.png')));
  save('social.jpg', await draw(1200, 630, `<style>
    body { margin: 0; height: 630px; overflow: hidden; background: #0F0D0B; color: #F1E9DA; font: 400 30px/1.4 system-ui, sans-serif; }
    header { padding: 52px 64px 0; } h1 { margin: 0; font-size: 64px; line-height: 1.1; font-weight: 600; letter-spacing: -0.02em; } h1 span { font-weight: 400; color: #BDB2A2; }
    p { margin: 14px 0 0; color: #BDB2A2; } img { position: absolute; left: 64px; top: 238px; width: 1200px; border-radius: 10px; box-shadow: 0 0 0 1px #7D7263; }
    </style><header><h1>Subagent Console <span>for Claude</span></h1><p>See what every subagent is doing, step by step.</p></header><img src="${data(pods)}">`, true));
  for (const px of [64, 180]) save(`icon-${px}.png`, await draw(px, px, `<style>body{margin:0}img{display:block;width:${px}px;height:${px}px}</style><img src="${icon}">`));
} finally { await w.close(); }
