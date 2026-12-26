// The picture behind the pods: a dark hall, people asleep in amber fluid, and cables that draw out what they find.
// Everything is drawn on one canvas, in a space of 1400 by 700, and shows only what the marks and lines it is given say.
export const VW = 1400, VH = 700;
export const CORE = [700, 236];
export const SEATS = [[492, 186], [908, 186], [300, 178], [1100, 178], [112, 190], [1288, 190], [506, 512], [894, 512], [306, 520], [1094, 520], [110, 512], [1290, 512]];
const PW = 66, PH = 92; // half the width and height of a pod
const TAU = Math.PI * 2;

const dice = (seed) => { let r = seed * 7919 + 13; return () => (r = (r * 16807) % 2147483647) / 2147483647; };
const mix = (a, b, k) => a + (b - a) * k;
function layer(w, h, scale, draw) { const c = document.createElement('canvas'); c.width = w * scale; c.height = h * scale; const g = c.getContext('2d'); g.scale(scale, scale); draw(g); return c; }
function glow(g, x, y, r, rgb, power) {
  const f = g.createRadialGradient(x, y, 0, x, y, r);
  f.addColorStop(0, `rgba(${rgb},${power})`); f.addColorStop(0.35, `rgba(${rgb},${power * 0.42})`); f.addColorStop(0.7, `rgba(${rgb},${power * 0.1})`); f.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = f; g.fillRect(x - r, y - r, 2 * r, 2 * r);
}
const across = (g, x0, y0, x1, y1, ...stops) => { const f = g.createLinearGradient(x0, y0, x1, y1); stops.forEach((c, i) => f.addColorStop(i / (stops.length - 1), c)); return f; };

/* ------------------------------------------------------------------ hall */

function hall(g) {
  g.fillStyle = across(g, 0, 0, 0, VH, '#05070a', '#0b1116', '#101619', '#090b0d', '#030405'); g.fillRect(0, 0, VW, VH);
  glow(g, 700, 330, 620, '62,84,92', 0.5);
  const rnd = dice(3);
  // towers of pods, far away first
  const far = [];
  for (let i = 0; i < 26; i++) { const z = 1 - i / 26; far.push([z, 700 + (i % 2 ? 1 : -1) * mix(760, 60, Math.pow(z, 0.7)) * (0.78 + rnd() * 0.4)]); }
  for (const [z, x] of far) {
    const w = mix(92, 15, z), row = mix(27, 6.5, z), dim = mix(1, 0.62, z);
    g.fillStyle = across(g, x - w, 0, x + w, 0, '#020304', `rgb(${mix(17, 38, z)},${mix(20, 48, z)},${mix(23, 54, z)})`, '#040506'); g.fillRect(x - w, 0, w * 2, VH);
    for (let y = -row + rnd() * row; y < VH; y += row) {
      g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(x - w, y + row * 0.42, w * 2, row * 0.16);
      for (let k = -3; k <= 3; k++) {
        const a = k / 3.5 * 1.35, px = x + Math.sin(a) * w * 0.98, pw = Math.cos(a) * w * 0.12 + 0.4, lit = rnd();
        if (lit < 0.16) continue;
        const f = dim * Math.cos(a) * (0.35 + lit * 0.65);
        g.fillStyle = `rgba(${mix(226, 168, z)},${mix(104, 92, z) + lit * 34},${mix(40, 62, z)},${f})`;
        g.beginPath(); g.ellipse(px, y, pw, row * 0.3, 0, 0, TAU); g.fill();
        if (z < 0.5) { g.fillStyle = `rgba(255,214,150,${f * 0.6})`; g.beginPath(); g.ellipse(px - pw * 0.2, y - row * 0.09, pw * 0.36, row * 0.1, 0, 0, TAU); g.fill(); }
      }
    }
    g.fillStyle = `rgba(${mix(6, 46, z)},${mix(9, 62, z)},${mix(12, 70, z)},${mix(0.05, 0.13, z)})`; g.fillRect(0, 0, VW, VH); // air between the towers
  }
  // the hall is darker behind the ones in front
  g.fillStyle = 'rgba(3,5,7,.2)'; g.fillRect(0, 0, VW, VH); glow(g, 700, 600, 300, '196,108,48', 0.16);
  const v = g.createRadialGradient(700, 320, 240, 700, 330, 860); v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.82)'); g.fillStyle = v; g.fillRect(0, 0, VW, VH);
}
/** Beams and pipes the pods hang on. */
function rig(g) {
  const pipe = (y, r, tone) => { g.fillStyle = across(g, 0, y - r, 0, y + r, '#0a0c0e', tone, '#15191c', '#050607'); g.fillRect(0, y - r, VW, r * 2); };
  for (const y of [30, 362]) {
    pipe(y, 11, '#3d464b'); pipe(y + 20, 5, '#2c3337');
    for (let x = 22; x < VW; x += 47) { g.fillStyle = across(g, x - 7, 0, x + 7, 0, '#0b0d0f', '#4a5459', '#0b0d0f'); g.fillRect(x - 7, y - 14, 14, 28); }
  }
  for (const [x, y] of SEATS) { // the arm that holds each pod, and the hoses under it
    const top = y - PH - 20;
    g.fillStyle = across(g, x - 24, 0, x + 24, 0, '#07090a', '#48535a', '#1a1f22', '#060708'); g.fillRect(x - 22, top - 34, 44, 40);
    g.lineCap = 'round';
    for (const [dx, k] of [[-14, -34], [0, 6], [15, 32]]) for (const [w, c] of [[8, '#050607'], [5, '#20272b'], [1.4, '#56636a']]) { g.lineWidth = w; g.strokeStyle = c; g.beginPath(); g.moveTo(x + dx - (w < 2 ? 1.5 : 0), y + PH + 4); g.bezierCurveTo(x + dx, y + PH + 40, x + k, y + PH + 30, x + k * 1.7, y + PH + 90); g.stroke(); }
  }
}

/* ---------------------------------------------------------------- people */

const SKIN = ['#d8a07c', '#8a5539', '#c48661', '#5f3a29', '#e6b795'];
/** Curled up asleep, or upright and awake. Drawn facing right around 0,0; lit from above and from behind. */
function person(i, pose) {
  return layer(150, 210, 3, (g) => {
    g.translate(75, 105);
    const awake = pose === 'awake', limp = pose === 'limp';
    const shape = (skin, suit, back) => {
      const limb = (x0, y0, r0, x1, y1, r1, c) => { const a = Math.atan2(y1 - y0, x1 - x0) + Math.PI / 2, s = Math.sin(a), k = Math.cos(a); g.fillStyle = c; g.beginPath(); g.arc(x0, y0, r0, a, a + Math.PI); g.lineTo(x1 - k * r1, y1 - s * r1); g.arc(x1, y1, r1, a + Math.PI, a); g.closePath(); g.fill(); };
      const J = awake
        ? { hip: [-4, 40], knee: [14, 74], foot: [2, 98], knee2: [4, 78], foot2: [-10, 100], sh: [-3, -22], el: [22, -6], hand: [40, -26], el2: [14, 4], hand2: [36, -2] }
        : limp ? { hip: [-8, 40], knee: [10, 72], foot: [-6, 96], knee2: [0, 74], foot2: [-18, 92], sh: [-6, -20], el: [10, 10], hand: [16, 40], el2: [2, 14], hand2: [4, 44] }
          : { hip: [-8, 42], knee: [31, 26], foot: [15, 68], knee2: [27, 38], foot2: [4, 76], sh: [-8, -20], el: [13, 9], hand: [30, -12], el2: [6, 14], hand2: [30, 8] };
      const leg = (k, f, c) => { limb(...J.hip, 12.5, ...J[k], 8.6, c); limb(...J[k], 8.4, ...J[f], 5, c); limb(...J[f], 4.6, J[f][0] + 11, J[f][1] + (awake || limp ? 6 : 3), 3, skin); };
      const arm = (e, h2, c) => { limb(...J.sh, 8, ...J[e], 5.6, c); limb(...J[e], 5.4, ...J[h2], 3.7, skin); g.beginPath(); g.ellipse(J[h2][0] + 2, J[h2][1] - 1, 6, 4.4, -0.5, 0, TAU); g.fill(); };
      leg('knee2', 'foot2', back); arm('el2', 'hand2', back);
      // the trunk: a bent back
      g.fillStyle = suit; g.beginPath();
      if (awake) { g.moveTo(-8, -38); g.bezierCurveTo(-22, -28, -20, 0, -17, 26); g.bezierCurveTo(-18, 48, -8, 54, 4, 50); g.bezierCurveTo(12, 38, 9, 20, 13, 0); g.bezierCurveTo(16, -18, 10, -32, 5, -38); } else { g.moveTo(-6, -36); g.bezierCurveTo(-28, -28, -32, 2, -25, 26); g.bezierCurveTo(-24, 48, -12, 56, 2, 51); g.bezierCurveTo(9, 38, 3, 24, 8, 4); g.bezierCurveTo(12, -14, 10, -28, 5, -35); }
      g.closePath(); g.fill();
      leg('knee', 'foot', suit);
      // neck and head
      const [hx, hy, turn] = awake ? [3, -58, -0.16] : limp ? [10, -48, 0.95] : [9, -51, 0.5];
      limb(-1, -32, 7.5, hx - 3, hy + 8, 7, skin);
      g.save(); g.translate(hx, hy); g.rotate(turn); g.fillStyle = skin;
      g.beginPath(); g.moveTo(-9, 13); g.bezierCurveTo(-20, 6, -20, -18, -2, -20); g.bezierCurveTo(9, -21, 14, -13, 13.5, -6); g.bezierCurveTo(13.5, -3.5, 17.5, 0, 17, 2.2); g.bezierCurveTo(16, 3.6, 14, 3.4, 14, 4.4); g.bezierCurveTo(15.4, 7, 14, 8.4, 13.6, 9.4); g.bezierCurveTo(13.4, 14, 8, 16, 3, 14.5); g.closePath(); g.fill(); g.restore();
      arm('el', 'hand', suit);
      return [hx, hy, turn];
    };
    const skin = SKIN[(i * 2) % 5];
    const rim = layer(150, 210, 3, () => {}); const r = rim.getContext('2d'); r.setTransform(3, 0, 0, 3, 225, 315);
    // the edge light: the whole body in light, and the body itself laid over it a little lower
    const draw = g; const at = awake ? shape('#f4fff6', '#bfe9dc', '#7fb3a8') : shape('#ffe3b8', '#ffc981', '#d98c45');
    const body = layer(150, 210, 3, () => {}); const b = body.getContext('2d'); b.translate(75, 105);
    { const keep = g; g = b; shape(skin, '#39424a', '#232a30'); g = keep; }
    draw.save(); draw.globalCompositeOperation = 'source-atop'; draw.shadowColor = 'rgba(30,14,6,.9)'; draw.shadowBlur = 7; draw.drawImage(body, -75 + 1.5, -105 + 2.6, 150, 210); draw.shadowBlur = 0;
    draw.fillStyle = across(draw, -20, -80, 26, 90, awake ? 'rgba(214,244,232,.3)' : 'rgba(255,190,110,.34)', 'rgba(60,30,20,.12)', 'rgba(14,6,4,.74)'); draw.fillRect(-75, -105, 150, 210); draw.restore();
    // seams of the suit, ear, eye, and the mask with its hose
    draw.strokeStyle = 'rgba(255,205,140,.34)'; draw.lineWidth = 0.9; draw.beginPath(); draw.moveTo(-6, -30); draw.bezierCurveTo(-13, -8, -11, 18, -6, 44); draw.stroke();
    const [hx, hy, turn] = at; draw.save(); draw.translate(hx, hy); draw.rotate(turn);
    { const f = draw.createRadialGradient(5, -9, 3, -2, 0, 25); f.addColorStop(0, 'rgba(255,235,205,.28)'); f.addColorStop(0.45, 'rgba(60,24,10,.05)'); f.addColorStop(1, 'rgba(26,8,3,.75)'); draw.globalCompositeOperation = 'source-atop'; draw.fillStyle = f; draw.fillRect(-19, -20, 37, 36); // the roundness of the head, the eye socket and the cheek
      draw.fillStyle = 'rgba(50,18,8,.26)'; draw.beginPath(); draw.ellipse(9, -4, 5, 3.2, 0.2, 0, TAU); draw.fill(); draw.fillStyle = 'rgba(50,18,8,.1)'; draw.beginPath(); draw.ellipse(4, 6, 4, 6, 0.3, 0, TAU); draw.fill(); draw.globalCompositeOperation = 'source-over'; }
    draw.strokeStyle = 'rgba(60,20,8,.5)'; draw.lineWidth = 1.1; draw.beginPath(); draw.ellipse(-3.5, 0, 2.2, 3.8, -0.2, 0, TAU); draw.stroke();
    if (awake) { draw.fillStyle = '#fff6e4'; draw.beginPath(); draw.ellipse(10.5, -3.6, 1.9, 1.3, 0, 0, TAU); draw.fill(); draw.fillStyle = '#10181c'; draw.beginPath(); draw.arc(11.2, -3.6, 1, 0, TAU); draw.fill(); draw.strokeStyle = 'rgba(50,20,10,.55)'; draw.lineWidth = 1; draw.beginPath(); draw.moveTo(10.5, 9.4); draw.lineTo(13.4, 9); draw.stroke(); } else { draw.beginPath(); draw.moveTo(7, -3.6); draw.quadraticCurveTo(9.5, -1.8, 12, -3.4); draw.stroke(); draw.fillStyle = '#14181b'; draw.beginPath(); draw.ellipse(13, 7, 6, 6.6, 0.1, 0, TAU); draw.fill(); draw.strokeStyle = '#77858c'; draw.lineWidth = 1; draw.beginPath(); draw.arc(14, 6.4, 3.4, -2.6, 0.4); draw.stroke(); draw.strokeStyle = '#14181b'; draw.lineWidth = 1.8; draw.beginPath(); draw.moveTo(9, 3); draw.lineTo(-13, -3); draw.stroke(); }
    draw.restore();
  });
}

/* ------------------------------------------------------------------ pods */

function egg(g, k) { const w = PW * (k || 1), h = PH * (k || 1); g.beginPath(); g.moveTo(0, -h); g.bezierCurveTo(w * 0.8, -h, w, -h * 0.34, w, h * 0.12); g.bezierCurveTo(w, h * 0.7, w * 0.56, h, 0, h); g.bezierCurveTo(-w * 0.56, h, -w, h * 0.7, -w, h * 0.12); g.bezierCurveTo(-w, -h * 0.34, -w * 0.8, -h, 0, -h); g.closePath(); }
const FLUID = { // middle, body, edge
  on: ['#ffcf7c', '#ee8427', '#7c2508', '#2a0903'], dim: ['#8b7a5e', '#5a4632', '#2c211a', '#120d0b'], red: ['#ff7a55', '#b3241a', '#520b0b', '#1d0404'], open: ['#d9efe2', '#4d7f78', '#16302f', '#081112'], off: ['#2a3034', '#171b1e', '#0c0e10', '#060708'],
};
/** The shell behind and round the glass. */
function shell(g) {
  g.save();
  g.shadowColor = '#000'; g.shadowBlur = 26; g.shadowOffsetY = 12; egg(g, 1.13); g.fillStyle = across(g, -PW, -PH, PW, PH, '#4b565c', '#1b2024', '#0b0d0f', '#23292d'); g.fill(); g.restore();
  egg(g, 1.13); g.lineWidth = 1.2; g.strokeStyle = 'rgba(170,196,206,.4)'; g.stroke(); egg(g, 1.045); g.fillStyle = '#050607'; g.fill();
  // ribs that grip it
  for (const side of [-1, 1]) for (const y of [-46, -8, 32]) {
    g.save(); g.translate(side * (PW + (y < -30 ? -6 : 4)), y); g.scale(side, 1); g.rotate(y < -30 ? -0.42 : y > 20 ? 0.3 : 0);
    g.fillStyle = across(g, 0, -8, 0, 9, '#69777e', '#2b3237', '#0a0c0d'); g.beginPath(); g.moveTo(-13, -5); g.lineTo(9, -8.5); g.quadraticCurveTo(16, 0, 9, 8.5); g.lineTo(-13, 5); g.closePath(); g.fill(); g.fillStyle = '#0a0c0d'; g.beginPath(); g.arc(4, 0, 2.6, 0, TAU); g.fill(); g.restore();
  }
}
function collar(g, y, w) { g.fillStyle = across(g, -w, 0, w, 0, '#0c0f10', '#5c6970', '#2a3135', '#0a0c0d'); g.beginPath(); g.roundRect(-w, y - 9, w * 2, 18, 5); g.fill(); g.fillStyle = 'rgba(0,0,0,.5)'; for (let x = -w + 7; x < w - 3; x += 9) g.fillRect(x, y - 6, 2.4, 12); }
function glass(g, open) {
  egg(g); g.save(); g.clip();
  g.fillStyle = across(g, -PW, 0, PW, 0, 'rgba(0,0,0,.55)', 'rgba(0,0,0,0)', 'rgba(0,0,0,0)', 'rgba(0,0,0,.6)'); g.fillRect(-PW, -PH, PW * 2, PH * 2);
  g.lineCap = 'round';
  g.strokeStyle = `rgba(255,246,226,${open ? 0.16 : 0.5})`; g.lineWidth = 5; g.beginPath(); g.moveTo(-48, 22); g.bezierCurveTo(-53, -22, -42, -58, -22, -76); g.stroke();
  g.lineWidth = 2; g.beginPath(); g.moveTo(-38, 44); g.lineTo(-43, 34); g.stroke(); g.strokeStyle = `rgba(255,246,226,${open ? 0.1 : 0.2})`; g.lineWidth = 8; g.beginPath(); g.moveTo(50, 40); g.bezierCurveTo(46, 62, 32, 76, 18, 82); g.stroke();
  g.restore(); egg(g); g.lineWidth = 1.6; g.strokeStyle = 'rgba(255,220,170,.3)'; g.stroke();
}

/* --------------------------------------------------------- core and robot */

function core(g) {
  const [x, y] = [0, 0];
  g.save(); g.shadowColor = '#000'; g.shadowBlur = 40; g.fillStyle = '#0a0c0d'; g.beginPath(); g.arc(x, y, 118, 0, TAU); g.fill(); g.restore();
  for (const [r, w, a, b] of [[111, 13, '#5a676e', '#0b0d0f'], [92, 16, '#22292d', '#07090a'], [72, 9, '#6d7b82', '#121618']]) { g.lineWidth = w; g.strokeStyle = across(g, -r, -r, r, r, a, b, '#1c2124', a); g.beginPath(); g.arc(x, y, r, 0, TAU); g.stroke(); }
  for (let i = 0; i < 36; i++) { g.save(); g.rotate(i / 36 * TAU); g.fillStyle = i % 3 ? '#0a0c0d' : '#7d8b92'; g.fillRect(105, -1.6, 12, 3.2); g.restore(); }
  for (let i = 0; i < 28; i++) { g.save(); g.rotate((i + 0.5) / 28 * TAU); g.fillStyle = across(g, 0, -9, 0, 9, '#5a676e', '#1a1f22', '#0a0c0d'); g.beginPath(); g.roundRect(113, -6.5, 15, 13, 3); g.fill(); g.restore(); }
}
function iris(g, t, p, busy) {
  const f = g.createRadialGradient(0, 0, 3, 0, 0, 68); f.addColorStop(0, '#fff6dc'); f.addColorStop(0.2, '#ffcf72'); f.addColorStop(0.5, '#e8701f'); f.addColorStop(0.85, '#5a1504'); f.addColorStop(1, '#140402'); g.globalAlpha = 0.25 + 0.75 * p; g.fillStyle = f; g.beginPath(); g.arc(0, 0, 67, 0, TAU); g.fill(); g.globalAlpha = 1;
  // the iris
  for (let k = 0; k < 9; k++) { g.save(); g.rotate(k / 9 * TAU - t * 0.09); g.fillStyle = across(g, 20, 0, 68, 26, 'rgba(12,8,6,.92)', '#39424a', '#0b0d0f'); g.beginPath(); g.moveTo(68, -8); g.quadraticCurveTo(40, 2, 21 + (busy ? 4 : -9) + Math.sin(t * 1.3) * 2, 17); g.quadraticCurveTo(44, 30, 60, 32); g.arc(0, 0, 68, 0.5, -0.12, true); g.closePath(); g.fill(); g.strokeStyle = 'rgba(255,180,100,.35)'; g.lineWidth = 0.8; g.stroke(); g.restore(); }
}
function robot(g, t, reach, light, grip) {
  // an own design: a hanging machine with a ring of lenses, and long jointed arms that close round a pod
  const arm = (side, k) => {
    const s1 = Math.sin(t * 1.1 + k * 1.7 + side) * (4 - reach * 2.6), open = mix(-10, [20, 34, 26][k], reach) - grip * [30, 48, 44][k];
    const ex = side * (64 + k * 9 + open * 0.5), ey = [-34, -6, 26][k] + s1, hx = side * (44 + open + k * 3), hy = [48, 98, 146][k] * mix(0.62, 1, reach) + s1;
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const [w, c] of [[11, '#030405'], [8, '#39434a'], [4.6, '#59676f'], [1.4, '#b7c6cd']]) { g.lineWidth = w; g.strokeStyle = c; g.beginPath(); g.moveTo(side * 18, -8 + k * 7); g.lineTo(ex, ey); g.stroke(); g.lineWidth = w * 0.72; g.beginPath(); g.moveTo(ex, ey); g.quadraticCurveTo(ex + side * 12, (ey + hy) / 2, hx, hy); g.stroke(); }
    for (const [jx, jy, r] of [[ex, ey, 7.4], [hx, hy, 5]]) { g.fillStyle = '#6d7c84'; g.beginPath(); g.arc(jx, jy, r, 0, TAU); g.fill(); g.fillStyle = '#0b0d0f'; g.beginPath(); g.arc(jx, jy, r * 0.5, 0, TAU); g.fill(); }
    g.strokeStyle = '#0a0c0d'; for (const [w, c] of [[4.4, '#050607'], [2.6, '#a4b3ba']]) { g.lineWidth = w; g.strokeStyle = c; for (const q of [-7, 5]) { g.beginPath(); g.moveTo(hx, hy); g.quadraticCurveTo(hx + side * 5, hy + q + 5, hx - side * 13, hy + q * 1.5 + 5); g.stroke(); } }
  };
  arm(-1, 2); arm(1, 2); arm(-1, 1); arm(1, 1);
  g.save(); g.shadowColor = '#000'; g.shadowBlur = 16;
  g.fillStyle = across(g, -34, -44, 26, 30, '#a5b6be', '#414d54', '#12171a'); g.beginPath(); g.moveTo(-30, 8); g.bezierCurveTo(-40, -30, -18, -46, 0, -46); g.bezierCurveTo(18, -46, 40, -30, 30, 8); g.bezierCurveTo(20, 26, -20, 26, -30, 8); g.closePath(); g.fill(); g.restore();
  g.strokeStyle = 'rgba(0,0,0,.6)'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(-31, -8); g.quadraticCurveTo(0, -20, 31, -8); g.moveTo(-12, -44); g.quadraticCurveTo(-17, -28, -14, -15); g.moveTo(12, -44); g.quadraticCurveTo(17, -28, 14, -15); g.stroke();
  for (const [x, y, r] of [[0, 4, 9], [-16, -1, 5], [16, -1, 5], [-8, 15, 3.4], [8, 15, 3.4], [-24, -9, 3], [24, -9, 3]]) { g.fillStyle = '#050607'; g.beginPath(); g.arc(x, y, r + 2, 0, TAU); g.fill(); g.fillStyle = light; g.beginPath(); g.arc(x, y, r * 0.72, 0, TAU); g.fill(); g.fillStyle = 'rgba(255,255,255,.9)'; g.beginPath(); g.arc(x - r * 0.2, y - r * 0.24, r * 0.2, 0, TAU); g.fill(); }
  arm(-1, 0); arm(1, 0);
}

/* ------------------------------------------------------------- the scene */

const KIND = { running: 'on', wasRunning: 'on', quiet: 'dim', waiting: 'dim', idle: 'dim', completed: 'open', failed: 'red' };

const people = new Map();
const get = (i, pose) => { const k = (i % 5) + pose; if (!people.has(k)) people.set(k, person(i, pose)); return people.get(k); };
/** A small picture of one person, or of the machine (i = -1). */
export function portrait(canvas, i, mark) {
  const kind = KIND[mark] || 'off';
  canvas.width = canvas.height = 152;
  const g = canvas.getContext('2d'); g.scale(2, 2);
  const f = g.createRadialGradient(34, 30, 3, 38, 38, 46); (i < 0 ? FLUID.on : FLUID[kind]).forEach((c, k) => f.addColorStop([0, 0.36, 0.76, 1][k], c)); g.fillStyle = f; g.fillRect(0, 0, 76, 76);
  if (i < 0) { g.translate(38, 38); g.scale(0.5, 0.5); g.drawImage(layer(300, 300, 1, (c) => { c.translate(150, 150); core(c); }), -78, -78, 156, 156); iris(g, 0, 0.62); return; }
  const pose = kind === 'open' ? 'awake' : kind === 'red' ? 'limp' : 'sleep';
  if (kind !== 'off') g.drawImage(get(i, pose), kind === 'open' ? -54 : -61, kind === 'open' ? -34 : -40, 188, 263);
}
export function podScene(canvas) {
  const g = canvas.getContext('2d');
  const still = layer(VW, VH, 1.5, (c) => { hall(c); rig(c); });
  const shellArt = layer(190, 250, 2, (c) => { c.translate(95, 125); shell(c); });
  const coreArt = layer(300, 300, 2, (c) => { c.translate(150, 150); core(c); });
  let crew = [], chosen = -1; // the place of the one you chose, or -2 for the machine in the middle
  let before = new Map(), queue = []; // who has just failed, and waits for the robot
  let out = null; // the one it takes now: who they are, since when it has hold of them, and how far up they are
  const bot = { x: 700, y: 556, reach: 0, grip: 0 };

  /** From the top of a pod, up over the beam and into the core. */
  const cable = (i, off) => {
    const [x, y] = SEATS[i], side = x < CORE[0] ? -1 : 1, low = y > VH / 2;
    const a = Math.atan2((low ? 96 : -34) + off * 5, side * 100);
    return [[x + off * 7, y - PH - 14], [x + off * 9, y - PH - (low ? 74 : 78) - off * 3], [CORE[0] + side * (low ? 250 : Math.min(230, Math.abs(x - CORE[0]) - 40)), CORE[1] + (low ? 124 : -150) + off * 9], [CORE[0] + Math.cos(a) * 128, CORE[1] + Math.sin(a) * 128]];
  };
  const on = ([a, b, c, d], k) => { const m = 1 - k; return [0, 1].map((q) => m * m * m * a[q] + 3 * m * m * k * b[q] + 3 * m * k * k * c[q] + k * k * k * d[q]); };

  function hoses(i, p, t) {
    const live = p.mark === 'running' || p.mark === 'wasRunning';
    for (const off of [-1, 0, 1]) {
      const c = cable(i, off);
      if (p.mark === 'completed' && off) continue; // two of them have let go
      const path = () => { g.beginPath(); g.moveTo(...c[0]); g.bezierCurveTo(...c[1], ...c[2], ...c[3]); };
      g.lineCap = 'round';
      for (const [w, col] of [[9, 'rgba(0,0,0,.75)'], [6, '#161b1e'], [1.6, live ? 'rgba(255,170,84,.55)' : 'rgba(120,140,150,.4)']]) { g.lineWidth = w; g.strokeStyle = col; path(); g.stroke(); }
      if (!live) continue;
      g.save(); g.globalCompositeOperation = 'lighter';
      for (let n = 0; n < 5; n++) { const k = (t * 0.16 + n / 5 + off * 0.07 + i * 0.13) % 1, [x, y] = on(c, k); glow(g, x, y, 15, '255,160,70', 0.8); g.fillStyle = '#fff0cf'; g.beginPath(); g.arc(x, y, 1.9, 0, TAU); g.fill(); }
      g.restore();
    }
  }
  /** What somebody is doing now, on its way out along the cable. */
  function words(i, p, t) {
    if (p.mark === 'running' && p.line) {
      const c = cable(i, 0); let long = 0; for (let n = 0, a = on(c, 0); n < 12; n++) { const b = on(c, (n + 1) / 12); long += Math.hypot(b[0] - a[0], b[1] - a[1]); a = b; }
      const step = 7.6 / long; if (long < 240) return;
      g.save(); g.font = '600 12px "JetBrains Mono", ui-monospace, monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
      const chars = [...p.line].slice(0, 30), head = ((t * 0.075 + i * 0.21) % 1) * (1 + chars.length * step), flip = SEATS[i][0] > CORE[0];
      chars.forEach((ch, n) => { const k = head - (flip ? n : chars.length - 1 - n) * step; if (k < 0.02 || k > 0.97) return; const [x, y] = on(c, k), [x2, y2] = on(c, k + 0.01); let a = Math.atan2(y2 - y, x2 - x); if (flip) a += Math.PI;
        g.save(); g.translate(x, y); g.rotate(a); g.fillStyle = `rgba(255,226,176,${Math.min(1, (0.97 - k) * 8, k * 12)})`; g.shadowColor = '#ff9a3c'; g.shadowBlur = 8; g.fillText(ch, 0, -12); g.restore(); });
      g.restore();
    }
  }
  function pod(i, p, t, held, gone) {
    const [x, y] = SEATS[i], kind = p ? KIND[p.mark] || 'off' : 'off', F = FLUID[kind];
    const beat = kind === 'on' ? 0.9 + Math.sin(t * 1.7 + i) * 0.1 : kind === 'red' ? 0.55 + Math.max(0, Math.sin(t * 4)) * 0.45 : 1;
    g.save(); g.translate(x, y); g.rotate((x < 700 ? -1 : 1) * 0.035);
    if (kind === 'on' || kind === 'red' || kind === 'open') { g.save(); g.globalCompositeOperation = 'lighter'; glow(g, 0, 10, 190, kind === 'on' ? '255,132,40' : kind === 'red' ? '255,50,30' : '110,200,185', (kind === 'open' ? 0.2 : 0.42) * beat); g.restore(); }
    g.drawImage(shellArt, -95, -125, 190, 250);
    egg(g); g.save(); g.clip();
    const f = g.createRadialGradient(-6, -14, 4, 0, 4, 108); F.forEach((c, k) => f.addColorStop([0, 0.36, 0.76, 1][k], c)); g.globalAlpha = kind === 'on' || kind === 'red' ? beat : 1; g.fillStyle = f; g.fillRect(-PW, -PH, PW * 2, PH * 2); g.globalAlpha = 1;
    const rnd = dice(i + 5);
    if (kind === 'open') { g.fillStyle = across(g, 0, 40, 0, PH, 'rgba(226,130,50,.0)', 'rgba(214,112,40,.75)'); g.fillRect(-PW, 52, PW * 2, 60); } // what is left of the fluid
    if (kind === 'off' || gone) { g.strokeStyle = '#2f373c'; g.lineWidth = 3; for (const k of [-16, 2, 20]) { g.beginPath(); g.moveTo(k * 0.5, -PH); g.bezierCurveTo(k, -30, k * 2 + 6, -10, k * 1.4, 34 + k * 0.6); g.stroke(); } }
    if (kind !== 'off' && !gone) {
      const flip = x < 700 ? 1 : -1, live = kind === 'on', sway = Math.sin(t * 0.7 + i * 1.9);
      g.save(); g.scale(flip, 1); g.translate(0, (kind === 'open' ? 6 : 0) + (live || kind === 'dim' ? sway * 2.4 : 0)); g.rotate((live ? sway * 0.03 : 0) + (rnd() - 0.5) * 0.12);
      if (kind !== 'open') { // hoses in the neck and down the back
        g.lineCap = 'round';
        for (const [n, [bx, by]] of [[-9, -40], [-23, -20], [-28, 0], [-26, 20]].entries()) for (const [w, c] of [[5.4, '#080605'], [3.2, '#2b2f32'], [0.9, live ? '#ffc27a' : '#7a6a58']]) { g.lineWidth = w; g.strokeStyle = c; g.beginPath(); g.moveTo(bx, by); g.bezierCurveTo(bx - 20, by - 5, -50 + n * 2, by - 30, -42 + n * 9, -PH - 4); g.stroke(); }
      }
      if (!held) g.drawImage(get(i, kind === 'open' ? 'awake' : kind === 'red' ? 'limp' : 'sleep'), -75, -105, 150, 210);
      if (kind !== 'open') for (const [bx, by] of [[-9, -40], [-23, -20], [-28, 0], [-26, 20]]) { g.fillStyle = '#0b0d0e'; g.beginPath(); g.arc(bx, by, 3.8, 0, TAU); g.fill(); g.fillStyle = live ? '#ffd79a' : kind === 'red' ? '#ff5a3c' : '#6e6252'; g.beginPath(); g.arc(bx, by, 1.8, 0, TAU); g.fill(); }
      g.restore();
    }
    if (kind === 'on' || kind === 'dim' || kind === 'red') { // the fluid in front of the body
      g.fillStyle = across(g, 0, -PH, 0, PH, kind === 'on' ? 'rgba(255,180,90,.10)' : 'rgba(60,40,30,.24)', kind === 'on' ? 'rgba(200,80,20,.10)' : 'rgba(30,20,16,.34)', kind === 'on' ? 'rgba(90,24,6,.55)' : 'rgba(14,8,6,.75)'); g.fillRect(-PW, -PH, PW * 2, PH * 2);
      if (kind === 'on') for (let n = 0; n < 12; n++) { const a = rnd(), s = rnd(), k = (t * (0.05 + s * 0.07) + a) % 1; g.strokeStyle = `rgba(255,236,200,${0.5 * Math.sin(k * Math.PI)})`; g.lineWidth = 0.9; g.beginPath(); g.arc((a * 2 - 1) * PW * 0.72 + Math.sin(k * 9 + n) * 3, PH - k * PH * 1.9, 1 + s * 2.4, 0, TAU); g.stroke(); }
    }
    g.restore();
    glass(g, kind === 'open');
    if (kind === 'red') { g.strokeStyle = 'rgba(255,214,200,.85)'; g.lineWidth = 1.3; g.beginPath(); g.moveTo(30, -58); g.lineTo(18, -34); g.lineTo(30, -16); g.lineTo(16, 4); g.moveTo(18, -34); g.lineTo(-2, -28); g.lineTo(-14, -38); g.moveTo(30, -16); g.lineTo(48, -10); g.stroke(); }
    if (kind === 'open') { // the lid stands open
      g.save(); g.translate((x < 700 ? 1 : -1) * 66, -30); g.scale(x < 700 ? 1 : -1, 1); g.rotate(0.5); g.scale(0.78, 0.78); g.fillStyle = 'rgba(160,220,214,.13)'; g.strokeStyle = 'rgba(205,240,232,.65)'; g.lineWidth = 1.6; g.beginPath(); g.ellipse(24, 0, 22, 62, 0.35, 0, TAU); g.fill(); g.stroke(); g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,.32)'; g.beginPath(); g.ellipse(24, 0, 15, 50, 0.35, 2.5, 4); g.stroke(); g.restore();
    }
    collar(g, -PH - 4, 34); collar(g, PH + 3, 27);
    // the lamp of the pod
    const lamp = { on: '#ffb347', dim: '#8a7a60', red: '#ff4a30', open: '#63cfae', off: '#2f363a' }[kind];
    g.fillStyle = '#060708'; g.beginPath(); g.arc(0, -PH - 4, 7, 0, TAU); g.fill(); g.fillStyle = lamp; g.globalAlpha = kind === 'red' ? beat : 1; g.beginPath(); g.arc(0, -PH - 4, 4.2, 0, TAU); g.fill(); g.globalAlpha = 1;
    if (kind !== 'off' && kind !== 'dim') { g.save(); g.globalCompositeOperation = 'lighter'; glow(g, 0, -PH - 4, 26, kind === 'on' ? '255,170,70' : kind === 'red' ? '255,60,40' : '99,207,174', 0.7 * beat); g.restore(); }
    if (i === chosen) { egg(g, 1.17); g.lineWidth = 2.6; g.strokeStyle = '#ffe6bf'; g.shadowColor = '#ffcf87'; g.shadowBlur = 16; g.stroke(); g.shadowBlur = 0; }
    g.restore();
  }
  /** Failed: out of the pod, hanging in the robot's claws. */
  function carry(who, x, y, t) {
    g.save(); g.translate(x, y); g.rotate(Math.sin(t * 2.4) * 0.05); g.scale(x < 700 ? 1 : -1, 1);
    g.shadowColor = 'rgba(0,0,0,.8)'; g.shadowBlur = 22; g.shadowOffsetY = 10; g.drawImage(get(who, 'limp'), -75, -105, 150, 210); g.restore();
  }
  /** Done, and chosen: the robot has them out of the pod, awake and in front of the glass. */
  function lift(i, t) {
    const [x, y] = SEATS[i], k = bot.reach;
    g.save(); g.translate(x, y + 6 + k * 12 + Math.sin(t * 1.1) * 2 * k); g.rotate(Math.sin(t * 0.9) * 0.05 * k); g.scale((x < 700 ? 1 : -1) * (1 + k * 0.26), 1 + k * 0.26);
    g.shadowColor = 'rgba(0,0,0,.8)'; g.shadowBlur = 26 * k; g.shadowOffsetY = 12 * k; g.drawImage(get(i, 'awake'), -75, -105, 150, 210); g.restore();
    g.fillStyle = 'rgba(214,150,80,.85)'; for (let n = 0; n < 4; n++) { const d = (t * 0.7 + n / 4) % 1; g.globalAlpha = (1 - d) * k; g.beginPath(); g.ellipse(x - 10 + n * 7, y + 118 + d * d * 60, 1.5, 3, 0, 0, TAU); g.fill(); } // still dripping
    g.globalAlpha = 1;
  }
  function heart(t, busy) {
    const [x, y] = CORE; g.save(); g.translate(x, y);
    // the shaft it hangs in
    g.fillStyle = across(g, -34, 0, 34, 0, '#050607', '#333c41', '#0d1012', '#050607'); g.fillRect(-32, -y, 64, y - 100); g.fillRect(-32, 100, 64, VH);
    for (let k = 128; k < VH; k += 22) { g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(-32, k, 64, 4); }
    const p = busy ? 0.8 + Math.sin(t * 1.3) * 0.12 : 0.22;
    g.save(); g.globalCompositeOperation = 'lighter'; glow(g, 0, 0, 330, '255,120,34', 0.42 * p); g.restore();
    g.save(); g.rotate(t * 0.04); g.drawImage(coreArt, -150, -150, 300, 300); g.restore();
    iris(g, t, p, busy);
    g.save(); g.globalCompositeOperation = 'lighter'; glow(g, 0, 0, 92, '255,190,100', 0.75 * p); g.restore();
    if (chosen === -2) { g.strokeStyle = '#ffe6bf'; g.lineWidth = 3; g.shadowColor = '#ffcf87'; g.shadowBlur = 16; g.beginPath(); g.arc(0, 0, 141, 0, TAU); g.stroke(); g.shadowBlur = 0; }
    g.restore();
  }
  return {
    /** Who is at a point of the picture: a place, -2 for the machine, or null. */
    at(x, y) { const i = SEATS.findIndex(([sx, sy]) => Math.hypot((x - sx) / 82, (y - sy) / 112) < 1); return i >= 0 ? i : Math.hypot(x - CORE[0], y - CORE[1]) < 135 ? -2 : null; },
    set(next) {
      crew = next.crew; chosen = next.chosen;
      // Somebody can fail before they are ever seen at work. A crew with nobody known is another session: its failed are long gone.
      if (crew.some((p) => before.has(p.id))) for (const p of crew) if (p.mark === 'failed' && before.get(p.id) !== 'failed') queue.push(p.id);
      before = new Map(crew.map((p) => [p.id, p.mark]));
    },
    /** `settled`: put the robot where it is going at once, for people who want no motion. */
    draw(t, scale, settled) {
      const w = Math.round(VW * scale), h = Math.round(VH * scale);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      g.setTransform(scale, 0, 0, scale, 0, 0); g.drawImage(still, 0, 0, VW, VH);
      const flash = Math.max(0, Math.sin(t * 0.37) - 0.985) * 40; if (flash > 0) { g.save(); g.globalCompositeOperation = 'lighter'; glow(g, 430 + (Math.floor(t / 17) % 3) * 270, 60, 460, '120,160,190', flash * 0.5); g.restore(); }
      const busy = crew.some((p) => p && KIND[p.mark] === 'on');
      crew.forEach((p, i) => { if (p && !/^(killed|noResult|pending)$/.test(p.mark)) hoses(i, p, t); });
      crew.forEach((p, i) => { if (p) words(i, p, t); });
      // the robot goes to whoever has just failed and takes them out of the picture, and otherwise to the one you chose
      if (settled) { queue = []; out = null; }
      if (!out && queue.length) out = { id: queue.shift(), since: 0, up: 0 };
      const at = out ? crew.findIndex((p) => p.id === out.id) : -1;
      if (out && (at < 0 || out.up > SEATS[at][1] + 130)) out = null;
      const to = out ? at : chosen;
      if (out && !out.since && bot.reach > 0.97) out.since = t;
      const hold = out && out.since ? t - out.since : 0;
      if (hold > 0.7) out.up = 150 * (hold - 0.7) ** 2;
      if (out && out.up) bot.y = SEATS[at][1] - PH - 14 - out.up;
      bot.grip += ((hold ? 1 : 0) - bot.grip) * (settled ? 1 : 0.25);
      const goal = out && out.up ? [SEATS[at][0], bot.y, 1] : SEATS[to] ? [SEATS[to][0], SEATS[to][1] - PH - 14, 1] : [700, 556, 0];
      const far = Math.hypot(goal[0] - bot.x, goal[1] - bot.y) > 30, ease = settled ? 1 : 0.075;
      bot.x += (goal[0] - bot.x) * ease; bot.y += (goal[1] - bot.y) * ease; bot.reach += ((far ? 0 : goal[2]) - bot.reach) * (settled ? 1 : 0.12);
      const bx = bot.x + Math.sin(t * 0.8) * mix(5, 1, bot.reach), by = bot.y + Math.sin(t * 1.1) * mix(6, 1.4, bot.reach);
      g.lineCap = 'round'; for (const [ww, c] of [[13, '#040506'], [9, '#20272b'], [2, '#6d7c84']]) { g.lineWidth = ww; g.strokeStyle = c; g.beginPath(); g.moveTo(mix(700, bx, 0.75), -10); g.bezierCurveTo(mix(700, bx, 0.75), by * 0.3, bx + (700 - bx) * 0.12, by - 150, bx, by - 38); g.stroke(); }
      heart(t, busy);
      const held = !out && SEATS[to] && crew[to] && KIND[crew[to].mark] === 'open' ? to : -1;
      SEATS.forEach((_, i) => pod(i, crew[i], t, i === held, Boolean(crew[i] && KIND[crew[i].mark] === 'red' && (i === at ? hold : !queue.includes(crew[i].id)))));
      if (hold) carry(at, bot.x, SEATS[at][1] - out.up + (hold < 0.7 ? Math.sin(hold * 18) * 3 : 0), t);
      if (held >= 0) lift(held, t);
      if (SEATS[to] && !hold) { const [px, py] = SEATS[to]; g.save(); g.globalCompositeOperation = 'lighter'; const f = g.createLinearGradient(bx, by, px, py); f.addColorStop(0, `rgba(255,226,170,${0.5 * bot.reach})`); f.addColorStop(1, 'rgba(255,200,120,0)'); g.fillStyle = f; g.beginPath(); g.moveTo(bx - 8, by + 8); g.lineTo(px - 56, py + 50); g.lineTo(px + 56, py + 50); g.lineTo(bx + 8, by + 8); g.closePath(); g.fill(); g.restore(); }
      g.save(); g.translate(bx, by); g.scale(0.92, 0.92); g.rotate((700 - goal[0]) / 9000 + Math.sin(t * 0.8) * 0.03); robot(g, t, bot.reach, '#ff9b3d', bot.grip); g.restore();
      g.save(); g.globalCompositeOperation = 'lighter'; glow(g, bx, by + 4, 46, '255,140,50', 0.45); g.restore();
    },
  };
}
