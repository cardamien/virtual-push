// Virtual Push 3 face renderer. Everything is drawn in LAYOUT frame units through a
// small adapter `g` (face/web/face.js wraps a canvas 2D context in one):
//   save restore translate scale
//   begin moveTo lineTo curveTo close rect roundRect circle
//   fill(rgba) stroke(rgba, width) text(str, x, y, size, align, weight)
// Colours are [r, g, b, a] in 0..1.
//
// State (what Live sent, plus local presses):
//   leds: Map(key -> {idx, ch, t0})  key 'cc85' | 'note36', idx palette index,
//         ch MIDI channel (0 static, 1-5 one-shot, 6-10 pulse, 11-15 blink), t0 ms
//   pressed: Set(control id), touched: Set(control id)
//   bpm: animation tempo (from MIDI clock, default 120)
//   clockStart: ms of the last MIDI Start, for blink phase

const hex = (h, a = 1) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255, a];
const CHASSIS_TOP = hex('#383b43'), CHASSIS_BOT = hex('#24272f');
const PLATE_TOP = hex('#343740'), PLATE_BOT = hex('#2d3038'), PLATE_EDGE = [0, 0, 0, 0.42], SEAM = [0, 0, 0, 0.55];
const ENC_TOP = hex('#383b44'), ENC_BOT = hex('#22252d'), ENC_RIM = hex('#575b64');
const PAD_OFF_C = hex('#c1c0b9'), PAD_OFF_E = hex('#aaa9a4');   // unlit pad: warm silicone, no light behind it
const PAD_W_C = hex('#fafaff'), PAD_W_E = hex('#c8cede');       // lit white pad
const PRINT_OFF = [0.58, 0.59, 0.62, 1], SCREEN = [0, 0, 0, 1];
const fillLin = (g, x0, y0, x1, y1, stops) => g.linearFill ? g.linearFill(x0, y0, x1, y1, stops) : g.fill(stops[0][1]);
const fillRad = (g, cx, cy, r0, r1, stops) => g.radialFill ? g.radialFill(cx, cy, r0, r1, stops) : g.fill(stops[0][1]);
const strokeLin = (g, x0, y0, x1, y1, stops, w) => g.linearStroke ? g.linearStroke(x0, y0, x1, y1, stops, w) : g.stroke(stops[0][1], w);

function padColors(col, down) {
  if (!col) return down ? [hex('#dcdbd5'), hex('#c2c1bc')] : [PAD_OFF_C, PAD_OFF_E];
  const m = Math.max(col[0], col[1], col[2], 1e-3), I = Math.min(1, Math.sqrt(m * col[3]));
  const t = [col[0] / m, col[1] / m, col[2] / m];
  const sat = 1 - Math.min(t[0], t[1], t[2]);
  const mix = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, 1];
  if (sat < 0.15) return [mix(PAD_OFF_C, PAD_W_C, I), mix(PAD_OFF_E, PAD_W_E, I)];
  const core = mix(t, [1, 1, 1], 0.64);
  const edge = mix(t, PAD_OFF_E, 0.29);
  const edgeMix = Math.min(1, I * (0.72 + 0.28 * sat));
  return [mix(PAD_OFF_C, core, I), mix(PAD_OFF_E, edge, edgeMix)];
}

// --- SVG path data -> adapter calls (M L H V C S Q T A Z, absolute and relative)
function svgPath(g, d, ox, oy, s) {
  const tok = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e-?\d+)?/g) || [];
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0;
  const num = () => parseFloat(tok[i++]);
  const P = (px, py) => [ox + px * s, oy + py * s];
  const arc = (x1, y1, rx, ry, phi, fa, fs, x2, y2) => {   // endpoint arc -> cubic beziers
    if (rx === 0 || ry === 0) { g.lineTo(...P(x2, y2)); return; }
    const rad = phi * Math.PI / 180, cosp = Math.cos(rad), sinp = Math.sin(rad);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
    const x1p = cosp * dx + sinp * dy, y1p = -sinp * dx + cosp * dy;
    let rx2 = rx * rx, ry2 = ry * ry; const l = x1p * x1p / rx2 + y1p * y1p / ry2;
    if (l > 1) { rx *= Math.sqrt(l); ry *= Math.sqrt(l); rx2 = rx * rx; ry2 = ry * ry; }
    let sq = (rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p) / (rx2 * y1p * y1p + ry2 * x1p * x1p);
    sq = Math.sqrt(Math.max(0, sq)) * (fa === fs ? -1 : 1);
    const cxp = sq * rx * y1p / ry, cyp = -sq * ry * x1p / rx;
    const ccx = cosp * cxp - sinp * cyp + (x1 + x2) / 2, ccy = sinp * cxp + cosp * cyp + (y1 + y2) / 2;
    const ang = (ux, uy, vx, vy) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!fs && dt > 0) dt -= 2 * Math.PI; else if (fs && dt < 0) dt += 2 * Math.PI;
    const n = Math.ceil(Math.abs(dt) / (Math.PI / 2)), seg = dt / n;
    let t = t1;
    for (let k = 0; k < n; k++) {
      const t2 = t + seg, al = 4 / 3 * Math.tan(seg / 4);
      const e1x = Math.cos(t), e1y = Math.sin(t), e2x = Math.cos(t2), e2y = Math.sin(t2);
      const pt = (ex, ey) => [ccx + rx * cosp * ex - ry * sinp * ey, ccy + rx * sinp * ex + ry * cosp * ey];
      const [p1x, p1y] = pt(e1x, e1y), [p2x, p2y] = pt(e2x, e2y);
      const d1 = [-rx * cosp * e1y - ry * sinp * e1x, -rx * sinp * e1y + ry * cosp * e1x];
      const d2 = [-rx * cosp * e2y - ry * sinp * e2x, -rx * sinp * e2y + ry * cosp * e2x];
      g.curveTo(...P(p1x + al * d1[0], p1y + al * d1[1]), ...P(p2x - al * d2[0], p2y - al * d2[1]), ...P(p2x, p2y));
      t = t2;
    }
  };
  while (i < tok.length) {
    if (/[a-zA-Z]/.test(tok[i])) cmd = tok[i++];
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
    if (C === 'M') { const nx = num(), ny = num(); x = rel ? x + nx : nx; y = rel ? y + ny : ny; g.moveTo(...P(x, y)); sx = x; sy = y; cmd = rel ? 'l' : 'L'; }
    else if (C === 'L') { const nx = num(), ny = num(); x = rel ? x + nx : nx; y = rel ? y + ny : ny; g.lineTo(...P(x, y)); }
    else if (C === 'H') { const nx = num(); x = rel ? x + nx : nx; g.lineTo(...P(x, y)); }
    else if (C === 'V') { const ny = num(); y = rel ? y + ny : ny; g.lineTo(...P(x, y)); }
    else if (C === 'C') { let a = [num(), num(), num(), num(), num(), num()]; if (rel) a = [a[0] + x, a[1] + y, a[2] + x, a[3] + y, a[4] + x, a[5] + y]; g.curveTo(...P(a[0], a[1]), ...P(a[2], a[3]), ...P(a[4], a[5])); cx = a[2]; cy = a[3]; x = a[4]; y = a[5]; }
    else if (C === 'S') { let a = [num(), num(), num(), num()]; if (rel) a = [a[0] + x, a[1] + y, a[2] + x, a[3] + y]; const r1x = 2 * x - cx, r1y = 2 * y - cy; g.curveTo(...P(r1x, r1y), ...P(a[0], a[1]), ...P(a[2], a[3])); cx = a[0]; cy = a[1]; x = a[2]; y = a[3]; }
    else if (C === 'Q' || C === 'T') { let qx, qy, nx, ny; if (C === 'Q') { qx = num(); qy = num(); if (rel) { qx += x; qy += y; } } else { qx = 2 * x - cx; qy = 2 * y - cy; } nx = num(); ny = num(); if (rel) { nx += x; ny += y; } g.curveTo(...P(x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y)), ...P(nx + 2 / 3 * (qx - nx), ny + 2 / 3 * (qy - ny)), ...P(nx, ny)); cx = qx; cy = qy; x = nx; y = ny; }
    else if (C === 'A') { const rx = num(), ry = num(), phi = num(), fa = num(), fs = num(); let nx = num(), ny = num(); if (rel) { nx += x; ny += y; } arc(x, y, rx, ry, phi, fa, fs, nx, ny); x = nx; y = ny; }
    else if (C === 'Z') { g.close(); x = sx; y = sy; }
    else i++;
  }
}

function lucide(g, icon, cx, cy, size, color) {
  const s = size / 24, ox = cx - size / 2, oy = cy - size / 2;
  g.begin();
  for (const e of icon) {
    if (e.t === 'path') svgPath(g, e.d, ox, oy, s);
    else if (e.t === 'circle') g.circle(ox + e.cx * s, oy + e.cy * s, e.r * s);
    else if (e.t === 'rect') g.roundRect(ox + e.x * s, oy + e.y * s, e.w * s, e.h * s, e.rx * s);
    else if (e.t === 'line') { g.moveTo(ox + e.x1 * s, oy + e.y1 * s); g.lineTo(ox + e.x2 * s, oy + e.y2 * s); }
    else if (e.t === 'poly') { e.pts.forEach((v, k) => { if (k % 2) return; (k ? g.lineTo : g.moveTo).call(g, ox + v * s, oy + e.pts[k + 1] * s); }); if (e.close) g.close(); }
  }
  g.stroke(color, 2 * s);
}

// primitive prints that Lucide does not have
function primitive(g, name, cx, cy, size, color) {
  const h = size / 2, w = Math.max(2.2, size * 0.09);
  g.begin();
  switch (name) {
    case 'play': g.moveTo(cx - h * 0.7, cy - h); g.lineTo(cx + h * 0.9, cy); g.lineTo(cx - h * 0.7, cy + h); g.close(); g.stroke(color, w); return;
    case 'play-small': g.moveTo(cx - h * 0.6, cy - h * 0.8); g.lineTo(cx + h * 0.8, cy); g.lineTo(cx - h * 0.6, cy + h * 0.8); g.close(); g.stroke(color, w * 0.8); return;
    case 'record': g.circle(cx, cy, h * 0.85); g.stroke(color, w); return;
    case 'square': g.rect(cx - h * 0.7, cy - h * 0.7, h * 1.4, h * 1.4); g.stroke(color, w); return;
    case 'dash': g.moveTo(cx - h, cy); g.lineTo(cx + h, cy); g.stroke(color, w); return;
    case 'plus': g.moveTo(cx - h, cy); g.lineTo(cx + h, cy); g.moveTo(cx, cy - h); g.lineTo(cx, cy + h); g.stroke(color, w); return;
    case 'metronome': g.circle(cx - h * 0.6, cy, h * 0.5); g.stroke(color, w * 0.8); g.begin(); g.circle(cx + h * 0.6, cy, h * 0.5); g.fill(color); return;
    case 'capture': { const o = h, k = h * 0.45; for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { g.moveTo(cx + sx * o, cy + sy * (o - k)); g.lineTo(cx + sx * o, cy + sy * o); g.lineTo(cx + sx * (o - k), cy + sy * o); } g.stroke(color, w); return; }
    case 'bars': for (const [k, hh] of [[-0.6, 0.5], [0, 1], [0.6, 0.7]]) { g.moveTo(cx + k * h, cy + hh * h); g.lineTo(cx + k * h, cy - hh * h); } g.stroke(color, w); return;
    case 'bars3': for (const k of [-0.6, 0, 0.6]) { g.moveTo(cx + k * h, cy + h); g.lineTo(cx + k * h, cy - h); } g.stroke(color, w); return;
    case 'tri-up': g.moveTo(cx - h * 0.6, cy + h * 0.3); g.lineTo(cx, cy - h * 0.3); g.lineTo(cx + h * 0.6, cy + h * 0.3); g.stroke(color, w); return;
    case 'tri-down': g.moveTo(cx - h * 0.6, cy - h * 0.3); g.lineTo(cx, cy + h * 0.3); g.lineTo(cx + h * 0.6, cy - h * 0.3); g.stroke(color, w); return;
    case 'tri-left': g.moveTo(cx + h * 0.3, cy - h * 0.6); g.lineTo(cx - h * 0.3, cy); g.lineTo(cx + h * 0.3, cy + h * 0.6); g.stroke(color, w); return;
    case 'tri-right': g.moveTo(cx - h * 0.3, cy - h * 0.6); g.lineTo(cx + h * 0.3, cy); g.lineTo(cx - h * 0.3, cy + h * 0.6); g.stroke(color, w); return;
    case 'dot': g.circle(cx, cy, w); g.fill(color); return;
    case 'lock-open': lucide(g, ICONS.lock, cx, cy, size, color); return;
  }
}

function drawIcon(g, name, cx, cy, size, color) {
  if (ICONS[name]) lucide(g, ICONS[name], cx, cy, size, color); else primitive(g, name, cx, cy, size, color);
}

// --- LED colour from palette + animation -------------------------------------
const DUR = [1 / 6, 1 / 4, 1 / 2, 1, 2];      // 24th, 16th, 8th, quarter, half (beats)
function ledLevel(led, now, bpm, clockStart) {
  if (!led || led.ch === 0) return 1;
  const beat = 60000 / (bpm > 0 && Number.isFinite(bpm) ? bpm : 120), k = (led.ch - 1) % 5, d = DUR[k] * beat;
  if (led.ch <= 5) return Math.min(1, (now - led.t0) / d);                          // one-shot ramp in
  const ph = (((now - (clockStart ?? 0)) % d) + d) % d / d;                          // 0..1 even if the clock started "later" than now
  if (led.ch <= 10) return 0.25 + 0.75 * (0.5 + 0.5 * Math.cos(2 * Math.PI * ph));    // pulse
  return ph < 0.5 ? 1 : 0.08;                                                           // blink
}
// ledBright: Live's global LED brightness (sysex 06), 0..1; drawFace passes state.ledBright
function ledColor(control, led, palette, now, bpm, clockStart, ledBright = 1) {
  if (led?.rgb) { const [r, gr, b] = led.rgb; return r + gr + b > 0 && ledBright > 0.02 ? [r / 255, gr / 255, b / 255, ledBright] : null; }   // sysex 3B colour
  if (!led || led.idx === 0) return null;
  const e = palette[led.idx & 127] || [0, 0, 0, 0], lv = ledLevel(led, now, bpm, clockStart) * ledBright;
  if (lv <= 0.02) return null;
  if (control.led === 'white') { const w = e[3] / 255 * lv; return w > 0.02 ? [1, 1, 1, Math.min(1, 0.15 + w)] : null; }
  const m = Math.max(e[0], e[1], e[2]);
  if (m === 0) { const w = e[3] / 255 * lv; return w > 0.02 ? [1, 1, 1, w] : null; }
  return [e[0] / 255, e[1] / 255, e[2] / 255, Math.min(1, 0.2 + 0.8 * lv)];
}

// the fading arc of the last turn (arc: {dir, deg, t}): from the top, sweeping in the turn direction, with an arrowhead
function turnArc(g, cx, cy, rr, arc, n, width, arrow, now) {
  const f = Math.max(0, 1 - (now - arc.t) / 500);
  if (f <= 0) return;
  const sweep = Math.min(300, arc.deg) * Math.PI / 180 * arc.dir, a0 = -Math.PI / 2;
  g.begin(); for (let k = 0; k <= n; k++) { const a = a0 + sweep * k / n; (k ? g.lineTo : g.moveTo).call(g, cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); }
  g.stroke([1, 1, 1, 0.9 * f], width);
  arcArrow(g, cx, cy, rr, a0 + sweep, arc.dir, arrow, [1, 1, 1, f]);
}

// arrowhead at the end of a turn arc (angle ae on a circle of radius rr), pointing along the turn
function arcArrow(g, cx, cy, rr, ae, dir, size, color) {
  const tx = -Math.sin(ae) * dir, ty = Math.cos(ae) * dir;                 // tangent in the turn direction
  const px = Math.cos(ae) * rr, py = Math.sin(ae) * rr, tipx = cx + px + tx * size * 0.6, tipy = cy + py + ty * size * 0.6;
  const nx = Math.cos(ae), ny = Math.sin(ae);
  g.begin();
  g.moveTo(tipx - tx * size + nx * size * 0.6, tipy - ty * size + ny * size * 0.6); g.lineTo(tipx, tipy);
  g.lineTo(tipx - tx * size - nx * size * 0.6, tipy - ty * size - ny * size * 0.6);
  g.stroke(color, size * 0.35);
}

// --- a standalone matte rubber key (subtle inset edge, no harsh top stripe)
const PRESS = [1, 1, 1, 1];
function key(g, x, y, w, h, r) {
  g.begin(); g.roundRect(x, y, w, h, r); fillLin(g, x, y, x, y + h, [[0, PLATE_TOP], [1, PLATE_BOT]]);
  g.begin(); g.roundRect(x, y, w, h, r); g.stroke(PLATE_EDGE, 1.5);
  g.begin(); g.roundRect(x + 1, y + 1, w - 2, h - 2, Math.max(0, r - 1)); g.stroke([1, 1, 1, 0.045], 1);
}

// --- a dark satin rotary cap (encoders and jog wheel): soft cast shadow below, gradient body, fine top rim highlight
function rotaryCap(g, cx, cy, r, touched, down) {
  g.begin(); g.circle(cx, cy + r * 0.30, r * 1.30);
  fillRad(g, cx, cy + r * 0.30, r * 0.55, r * 1.30, [[0, [0, 0, 0, 0.8]], [0.55, [0, 0, 0, 0.38]], [1, [0, 0, 0, 0]]]);
  g.begin(); g.circle(cx, cy, r);
  if (down) fillLin(g, cx, cy - r, cx, cy + r, [[0, hex('#464a55')], [1, hex('#2b2f38')]]);
  else fillLin(g, cx, cy - r, cx, cy + r, [[0, ENC_TOP], [1, ENC_BOT]]);
  g.begin(); g.circle(cx, cy, r); g.stroke([0, 0, 0, 0.55], 1.5);
  if (down) {
    g.begin(); g.circle(cx, cy, r - 2.5); g.stroke([1, 1, 1, 0.92], 4);
  } else if (touched) {
    g.begin(); g.circle(cx, cy, r - 2.5); g.stroke([0.9, 0.92, 0.96, 0.85], 3);
  } else {
    g.begin(); g.circle(cx, cy, r - 1.2);
    strokeLin(g, cx, cy - r, cx, cy + r, [[0, ENC_RIM], [0.45, [ENC_RIM[0], ENC_RIM[1], ENC_RIM[2], 0.28]], [1, [0, 0, 0, 0]]], 1.4);
  }
}

// --- the face ---------------------------------------------------------------
function textLines(g, text, cx, cy, size, align, color, weight) {
  const lines = text.split('\n'), lh = size * 1.15, y0 = cy - lh * (lines.length - 1) / 2;
  lines.forEach((l, k) => g.text(l, cx, y0 + k * lh, size, align, weight ?? 'normal', color));
}

// Draw through an image cache: render `fn` once into an offscreen image per (key, signature), then paste it.
// `cache` = { map: Map, sc: pixels per layout unit, hits, misses, live }; `g` needs offscreen(w, h, sc) -> { g, done() } and blit(img, x, y, sc).
// Least recently used images leave first (a hit moves its entry to the end), so the chassis and the controls in view
// stay.
const CACHE_MAX = 900;
function drawCached(g, cache, key, sig, b, fn) {
  const k = `${key}|${sig}`; let img = cache.map.get(k);
  if (img) { cache.hits++; cache.map.delete(k); cache.map.set(k, img); }
  else {
    cache.misses++;
    const o = g.offscreen(b.w, b.h, cache.sc); o.g.translate(-b.x, -b.y); fn(o.g); img = o.done();
    cache.map.delete(k); cache.map.set(k, img);
    while (cache.map.size > CACHE_MAX) cache.map.delete(cache.map.keys().next().value);
  }
  g.blit(img, b.x, b.y, cache.sc);
}

function drawFace(g, L, state, palette, now, opts = {}) {
  const S = opts.scale ?? 1, cache = opts.cache ?? null;
  g.save(); g.scale(S);
  const { leds, pressed, touched, bpm = 120, clockStart = 0 } = state;
  const ledBright = Math.min(1, Math.max(0, state.ledBright ?? 1));
  const ledOf = (c, sub) => leds.get(c.midi.cc !== undefined ? `cc${c.midi.cc}` : c.midi.note !== undefined ? `note${c.midi.note}` : sub ?? '');
  const drawStatic = gg => {
    gg.begin(); gg.roundRect(0, 0, L.W, L.H, 15);
    fillLin(gg, 0, 0, 0, L.H, [[0, CHASSIS_TOP], [1, CHASSIS_BOT]]);
    gg.begin(); gg.roundRect(0.75, 0.75, L.W - 1.5, L.H - 1.5, 14.5); gg.stroke([1, 1, 1, 0.06], 1.5);
    // unified matte black rubber plates with subtle inset edge and thin dark seams
    for (const p of L.plates) {
      gg.begin(); gg.roundRect(p.x, p.y, p.w, p.h, 6);
      fillLin(gg, p.x, p.y, p.x, p.y + p.h, [[0, PLATE_TOP], [1, PLATE_BOT]]);
      gg.begin(); gg.roundRect(p.x, p.y, p.w, p.h, 6); gg.stroke(PLATE_EDGE, 1.5);
      gg.begin(); gg.roundRect(p.x + 1, p.y + 1, p.w - 2, p.h - 2, 5); gg.stroke([1, 1, 1, 0.04], 1);
      gg.begin();
      for (const vx of p.v ?? []) { gg.moveTo(vx, p.y + 6); gg.lineTo(vx, p.y + p.h - 6); }
      for (const hy of p.h2 ?? []) { gg.moveTo(p.x + 6, hy); gg.lineTo(p.x + p.w - 6, hy); }
      if (p.diagonal) {                                     // octave/page plate: X diagonal seams
        const m = 6;
        gg.moveTo(p.x + m, p.y + m); gg.lineTo(p.x + p.w - m, p.y + p.h - m);
        gg.moveTo(p.x + p.w - m, p.y + m); gg.lineTo(p.x + m, p.y + p.h - m);
      }
      gg.stroke(SEAM, 1.8);
    }
    // recessed screen bezel
    const sc = L.screen;
    gg.begin(); gg.roundRect(sc.x - 8, sc.y - 8, sc.w + 16, sc.h + 16, 8);
    fillLin(gg, sc.x, sc.y - 8, sc.x, sc.y + sc.h + 8, [[0, [0, 0, 0, 0.58]], [0.18, [0, 0, 0, 0.36]], [1, [0, 0, 0, 0.25]]]);
    gg.begin(); gg.roundRect(sc.x - 8, sc.y - 8, sc.w + 16, sc.h + 16, 8); gg.stroke([1, 1, 1, 0.05], 1.2);
  };
  if (cache) drawCached(g, cache, 'static', '', { x: 0, y: 0, w: L.W, h: L.H }, drawStatic); else drawStatic(g);
  g.begin(); g.rect(L.screen.x, L.screen.y, L.screen.w, L.screen.h); g.fill(SCREEN);
  if (opts.screen && !opts.skip?.has('screen')) opts.screen(g, L.screen);

  const overlays = [];                       // drawn after every control, so nothing paints over them
  const drawOne = (g, c, pre) => {                // pre: the LED colour when the caller already has it
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2, down = pressed.has(c.id), led = ledOf(c);
    const col = pre !== undefined ? pre : ledColor(c, led, palette, now, bpm, clockStart, ledBright);
    switch (c.kind) {
      case 'pad': {
        const r = 5;
        g.begin(); g.roundRect(c.x + 0.5, c.y + 1.5, c.w - 1, c.h, r + 1); g.fill([0, 0, 0, 0.45]);   // thin soft seam beneath pad
        if (col) {
          const hm = Math.max(col[0], col[1], col[2], 1e-3), hI = Math.min(1, Math.sqrt(hm * col[3]));
          g.begin(); g.roundRect(c.x - 3, c.y - 3, c.w + 6, c.h + 6, r + 3);
          g.fill([col[0] / hm, col[1] / hm, col[2] / hm, 0.24 * hI]);
        }
        const [pc0, pc1] = padColors(col, down);
        const rad = Math.hypot(c.w / 2, c.h / 2) * 1.02;
        g.begin(); g.roundRect(c.x, c.y, c.w, c.h, r);
        fillRad(g, cx, cy, 14, rad, [[0, pc0], [1, pc1]]);
        g.begin(); g.roundRect(c.x, c.y, c.w, c.h, r); g.stroke([0, 0, 0, 0.28], 1.2);
        if (down) overlays.push(() => {
          // MPE per note, drawn black on the lit pad: p pressure 0..1 (spot grows), y slide 0..1 (marker line), bend in pad widths (arrow toward the neighbour)
          const P = (state.padPress ?? {})[c.id] ?? { p: 0, y: 0.5, bend: 0 }, INK = [0, 0, 0, 0.85];
          g.begin(); g.circle(cx, cy, 12 + 34 * (P.p ?? 0)); g.fill([0, 0, 0, 0.3 + 0.5 * (P.p ?? 0)]);
          const sy = c.y + c.h - 8 - (P.y ?? 0.5) * (c.h - 16);
          g.begin(); g.moveTo(c.x + 12, sy); g.lineTo(c.x + c.w - 12, sy); g.stroke(INK, 3.5);
          g.begin(); g.roundRect(c.x, c.y, c.w, c.h, r); g.stroke([1, 1, 1, 0.9], 4);
          if (P.bend) {   // pitch bend: an arrow from the pad centre, extending in the bend direction, one pad width per pad step
            const bx = P.bend * 153.3, tip = cx + bx, d = Math.sign(bx), ah = 16;
            g.begin(); g.moveTo(cx, cy); g.lineTo(tip - d * ah, cy); g.stroke(INK, 7);
            g.begin(); g.moveTo(tip - d * ah, cy - ah * 0.8); g.lineTo(tip, cy); g.lineTo(tip - d * ah, cy + ah * 0.8); g.stroke(INK, 7);
          }
        });
        break;
      }
      case 'disp': {
        key(g, c.x, c.y, c.w, c.h, 5);
        const by = c.bar === 'bottom' ? c.y + c.h - 12 : c.y + 7;
        const bc = down ? PRESS : col;
        if (bc) { g.begin(); g.roundRect(c.x + 12, by - 3, c.w - 24, 11, 5); g.fill([bc[0], bc[1], bc[2], 0.22 * bc[3]]); }
        g.begin(); g.roundRect(c.x + 16, by, c.w - 32, 5, 2.5); g.fill(bc ? bc : [0.28, 0.30, 0.34, 1]);
        break;
      }
      case 'scene': {
        key(g, c.x, c.y, c.w, c.h, 5);
        const pc = down ? PRESS : col ?? PRINT_OFF;
        g.text(c.print.text, cx, c.y + 20, 17, 'center', 'normal', pc);
        drawIcon(g, 'play-small', cx, c.y + 48, 18, pc);
        break;
      }
      case 'btn': {
        if (!c.flat) key(g, c.x, c.y, c.w, c.h, 5);
        const pc = down ? PRESS : col ?? PRINT_OFF;
        if (down) { g.begin(); g.roundRect(c.x + 2, c.y + 2, c.w - 4, c.h - 4, 4); g.fill([pc[0], pc[1], pc[2], 0.1 * pc[3]]); }
        if (state.latched?.has(c.id)) { g.begin(); g.roundRect(c.x + 4, c.y + 4, c.w - 8, c.h - 8, 4); g.stroke(PRESS, 2); }
        const left = c.align === 'left', tx = left ? c.x + 16 : cx, al = left ? 'left' : 'center';
        if (c.print.icon && c.print.text) {        // icon above text (Scale, Layout, Octave, Page)
          if (c.print.icon.startsWith('tri-')) {
            const vert = c.print.icon === 'tri-up' || c.print.icon === 'tri-down';
            if (vert) { drawIcon(g, c.print.icon, cx, cy + (c.print.icon === 'tri-up' ? 14 : -14), 22, pc); g.text(c.print.text, cx, cy + (c.print.icon === 'tri-up' ? -14 : 14), 20, 'center', 'normal', pc); }
            else { const ix = c.print.icon === 'tri-left' ? c.x + 16 : c.x + c.w - 16; drawIcon(g, c.print.icon, ix, cy, 22, pc); g.text(c.print.text, c.print.icon === 'tri-left' ? c.x + 34 : c.x + c.w - 34, cy, 20, c.print.icon === 'tri-left' ? 'left' : 'right', 'normal', pc); }
          } else { drawIcon(g, c.print.icon, cx, c.y + 42, 34, pc); g.text(c.print.text, cx, c.y + c.h - 28, 20, 'center', 'normal', pc); }
        } else if (c.print.icon) {
          const big = c.print.icon === 'play' || c.print.icon === 'record' || c.print.icon === 'capture';
          drawIcon(g, c.print.icon, left ? c.x + 34 : cx, cy, big ? 40 : c.id === 'note' || c.id === 'sessionpad' ? 34 : 30, pc);
        } else if (c.print.text) textLines(g, c.print.text, tx, cy, c.id === 'mute' || c.id === 'solo' ? 24 : 20, al, pc, c.id === 'mute' || c.id === 'solo' ? 'bold' : 'normal');
        break;
      }
      case 'enc': {
        // state.enc[id] = { angle, arc: {dir, deg, t} }; pressed has `${id}:press` for Volume and Tempo
        const r = c.w * 0.47, t = touched.has(c.id), E = (state.enc ?? {})[c.id] ?? {}, pr = pressed.has(`${c.id}:press`);
        rotaryCap(g, cx, cy, r, t, pr);
        if (E.arc) turnArc(g, cx, cy, r - 2.5, E.arc, 16, pr ? 6 : 4, pr ? 18 : 12, now);
        if (c.id !== 'volume' && c.id !== 'tempo') break;
        drawIcon(g, 'tri-down', cx, c.y + c.h + 16, pr ? 22 : 18, pr ? [1, 1, 1, 1] : PRINT_OFF);      // the press print under Volume and Tempo
        break;
      }
      case 'jog': {
        // state.jog = { angle (rad, accumulated detents), arc: {dir, deg, t} last turn, press, nudge: 'left'|'right'|null, nudgeT }
        const r = c.w * 0.47, t = touched.has(c.id), J = state.jog ?? {}, pressedJ = pressed.has('jog:press');
        rotaryCap(g, cx, cy, r, t, pressedJ);
        if (pressedJ) { g.begin(); g.circle(cx, cy, r - 12); g.fill([1, 1, 1, 0.08]); }
        // arc while turning: from the top, sweeping in the direction of the turn, fading out
        if (J.arc) turnArc(g, cx, cy, r - 3, J.arc, 24, pressedJ ? 8 : 6, pressedJ ? 26 : 18, now);
        // printed arrows: nudge left / right beside the wheel, press below; they light while active
        const nf = J.nudge && now - (J.nudgeT ?? 0) < 250 ? 1 : 0;
        drawIcon(g, 'tri-left', c.x - 18, cy, J.nudge === 'left' && nf ? 24 : 16, J.nudge === 'left' && nf ? [1, 1, 1, 1] : PRINT_OFF);
        drawIcon(g, 'tri-right', c.x + c.w + 18, cy, J.nudge === 'right' && nf ? 24 : 16, J.nudge === 'right' && nf ? [1, 1, 1, 1] : PRINT_OFF);
        drawIcon(g, 'tri-down', cx, c.y + c.h + 16, pressedJ ? 22 : 16, pressedJ ? [1, 1, 1, 1] : PRINT_OFF);
        break;
      }
      case 'dpad': {
        const m = c.midi, dirs = { up: [cx, c.y + 32, 'tri-up', m.up], down: [cx, c.y + c.h - 32, 'tri-down', m.down], left: [c.x + 34, cy, 'tri-left', m.left], right: [c.x + c.w - 34, cy, 'tri-right', m.right] };
        for (const [k, [ix, iy, ic, cc]] of Object.entries(dirs)) {
          if (pressed.has(`dpad:${k}`)) { drawIcon(g, ic, ix, iy, 30, PRESS); continue; }
          const dcol = ledColor({ led: 'white' }, leds.get(`cc${cc}`), palette, now, bpm, clockStart, ledBright);
          drawIcon(g, ic, ix, iy, 24, dcol ?? PRINT_OFF);
        }
        g.begin(); g.roundRect(cx - 34, cy - 34, 68, 68, 6); g.stroke(pressed.has('dpad:center') ? PRESS : touched.has('dpad') ? [0.9, 0.9, 0.9, 0.9] : SEAM, pressed.has('dpad:center') ? 4 : 1.8);
        drawIcon(g, 'dot', cx, cy, 10, ledColor({ led: 'white' }, leds.get(`cc${m.center}`), palette, now, bpm, clockStart, ledBright) ?? PRINT_OFF);
        break;
      }
      case 'strip': {
        const t = touched.has('strip');
        g.begin(); g.roundRect(c.x, c.y, c.w, c.h, 8);
        fillLin(g, c.x, c.y, c.x, c.y + c.h, [[0, hex('#24272f')], [1, hex('#1d2027')]]);
        g.begin(); g.roundRect(c.x, c.y, c.w, c.h, 8); g.stroke(PLATE_EDGE, 1.5);
        const ledX = c.x + c.w - 22, ledW = 7;                                         // strip LEDs on the right side
        g.begin(); g.roundRect(ledX, c.y + 18, ledW, c.h - 36, 3); g.fill(SEAM);
        if (state.stripLeds) {                                                         // Live's own strip LEDs (sysex 19), index 0 at the bottom
          const n = 31, step = (c.h - 36) / n;
          state.stripLeds.forEach((lv, i) => {
            if (!lv) return;
            g.begin(); g.roundRect(ledX, c.y + c.h - 18 - (i + 1) * step + 3, ledW, step - 6, 3);
            g.fill([1, 1, 1, lv / 7 * ledBright]);
          });
        }
        const pos = state.strip ?? 0.5, py = c.y + c.h - 18 - pos * (c.h - 36);          // 0 bottom .. 1 top
        if (t) { g.begin(); g.roundRect(ledX, Math.min(py, cy), ledW, Math.abs(py - cy) + 1, 3); g.fill([1, 1, 1, 0.25]); }  // lit span from centre to the finger
        g.begin(); g.circle(ledX + ledW / 2, py, t ? 8 : 6); g.fill(t ? [1, 1, 1, 1] : [0.8, 0.82, 0.86, 0.65]);
        break;
      }
    }

  };
  // colour channels keep their 8 bits (LED colours are dim: at 24 steps different hues shared an image); the level, which animates, keeps 24 steps
  const q = k => k ? `${Math.round(k[0] * 255)},${Math.round(k[1] * 255)},${Math.round(k[2] * 255)},${Math.round(k[3] * 24)}` : '-';
  const DPAD = ['up', 'down', 'left', 'right', 'center'];             // the arrow pad's parts, its CCs in the layout
  // a control is cached as an image while nothing about it animates; the signature is everything its drawing depends on
  const sigOf = (c, down, col) => {
    switch (c.kind) {
      case 'pad': return down ? null : q(col);
      case 'disp': case 'scene': return `${down}|${q(col)}`;
      case 'btn': return `${down}|${q(col)}|${state.latched?.has(c.id) ? 1 : 0}`;
      case 'enc': { const E = (state.enc ?? {})[c.id] ?? {}; if (E.arc && now - E.arc.t < 500) return null;
        return `${touched.has(c.id) ? 1 : 0}|${pressed.has(`${c.id}:press`) ? 1 : 0}`; }
      case 'jog': { const J = state.jog ?? {}; if ((J.arc && now - J.arc.t < 500) || (J.nudge && now - (J.nudgeT ?? 0) < 250)) return null;
        return `${touched.has(c.id) ? 1 : 0}|${pressed.has('jog:press') ? 1 : 0}`; }
      case 'dpad': return DPAD.map(k => pressed.has(`dpad:${k}`) ? 1 : 0).join('') + (touched.has('dpad') ? 1 : 0) +
        DPAD.map(k => q(ledColor({ led: 'white' }, leds.get(`cc${c.midi[k]}`), palette, now, bpm, clockStart, ledBright))).join('|');
      default: return null;                                                // strip: drawn live
    }
  };
  const MARGIN = { enc: 60, jog: 60, dpad: 20 };
  for (const c of L.controls) {
    if (opts.skip?.has(c.kind)) continue;                       // profiling only: `skip <kinds>` message
    if (cache) {
      const down = pressed.has(c.id), col = ledColor(c, ledOf(c), palette, now, bpm, clockStart, ledBright), sig = sigOf(c, down, col);
      if (sig !== null) {
        // pads and display buttons draw the same picture wherever they sit (only size and bar side matter), so they
        // share images: 64 pads in one colour are one image, not 64
        const m = MARGIN[c.kind] ?? 16, shared = c.kind === 'pad' || c.kind === 'disp';
        const key = shared ? `${c.kind}:${c.w}x${c.h}:${c.bar ?? ''}` : c.id;
        drawCached(g, cache, key, sig, { x: c.x - m, y: c.y - m, w: c.w + 2 * m, h: c.h + 2 * m + (c.kind === 'pad' ? 6 : 0) }, gg => drawOne(gg, c, col)); continue;
      }
      cache.live++;
    }
    drawOne(g, c);
  }
  for (const f of overlays) f();
  g.restore();
}

// hit test in frame units; returns {control, sub} (sub: dpad direction, pad x/y 0..1)
function hitTest(L, fx, fy) {
  for (let i = L.controls.length - 1; i >= 0; i--) {
    const c = L.controls[i];
    if (c.kind === 'jog') {
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2, dx = fx - cx, dy = fy - cy, r = c.w / 2;
      if (Math.abs(dy) > r) continue;
      if (dx * dx + dy * dy <= r * r) return { control: c, u: (fx - c.x) / c.w, v: (fy - c.y) / c.h, sub: dx * dx + dy * dy < (r * 0.45) ** 2 ? 'press' : 'turn', angle: Math.atan2(dy, dx) };
      if (dx < -r && dx > -r - 40 && Math.abs(dy) < 30) return { control: c, u: 0, v: 0.5, sub: 'left' };
      if (dx > r && dx < r + 40 && Math.abs(dy) < 30) return { control: c, u: 1, v: 0.5, sub: 'right' };
      continue;
    }
    if (c.kind === 'enc') {                              // round hit area a little larger than the knob, so a drag can start on the rim
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2, dx = fx - cx, dy = fy - cy, d2 = dx * dx + dy * dy, r = c.w * 0.62;
      if (d2 > r * r) continue;
      const sub = c.midi.press !== undefined && d2 < (c.w * 0.2) ** 2 ? 'press' : 'turn';
      return { control: c, u: (fx - c.x) / c.w, v: (fy - c.y) / c.h, sub };
    }
    if (fx < c.x || fy < c.y || fx > c.x + c.w || fy > c.y + c.h) continue;
    const u = (fx - c.x) / c.w, v = (fy - c.y) / c.h;
    let sub = null;
    if (c.kind === 'dpad') { const dx = u - 0.5, dy = v - 0.5; sub = Math.abs(dx) < 0.17 && Math.abs(dy) < 0.17 ? 'center' : Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down'); }
    return { control: c, u, v, sub };
  }
  return null;
}

if (typeof exports !== 'undefined') Object.assign(exports, { drawFace, hitTest, ledColor, svgPath, drawIcon });
