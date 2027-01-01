// v8-check: off (browser script, served by pushbridge; never runs in Max)
// Virtual Push 3 face in the browser: draw.js, layout.js, icons.js and palette.js (loaded before this file) draw it on a
// <canvas>; this file turns gestures into MIDI and talks to pushbridge over a WebSocket:
//   from the bridge  {"in":[port, bytes...]}  {"bpm":x}  {"transport":"start"|"continue"|"stop"}  binary = screen frame
//   to the bridge    {"midi":[bytes...]}  {"resend":1}
// Screen frames are 960x160 BGR565 little-endian (307,200 bytes). The page repaints only when something changed,
// at most about 30 times a second while something animates.
(() => {
  'use strict';
  const L = LAYOUT;
  const palette = PALETTE.map(e => [...e]);
  const params = new URLSearchParams(location.search);

  // --- state shared with draw.js (the shape draw.js expects)
  const state = { leds: new Map(), pressed: new Set(), touched: new Set(), latched: new Set(), bpm: 120, clockStart: 0,
    strip: 0.5, jog: { angle: 0, arc: null, nudge: null, nudgeT: 0 }, enc: {}, padPress: {}, log: [] };
  let mpe = params.get('mpe') === '1' ? 1 : 0;
  const now = () => Date.now();
  const events = document.getElementById('events');
  const latest = document.getElementById('latest'), previous = document.getElementById('previous');
  const log = t => {
    state.log.push(t);
    if (state.log.length > 50) state.log.shift();
    latest.textContent = t;
    previous.textContent = state.log.slice(-5, -1).reverse().map(entry => '  ·  ' + entry).join('');
  };

  // --- connection to pushbridge
  const status = document.getElementById('status');
  let ws = null, wsOpen = false;
  const stats = { frames: 0, paints: 0, paintMs: 0, t0: now() };
  function connect() {
    ws = new WebSocket(`ws://${location.hostname || '127.0.0.1'}:7478`);
    ws.binaryType = 'arraybuffer';
    // a (re)started bridge resends every light it knows and sends its current screen: forget the old ones first
    ws.onopen = () => { wsOpen = true; state.leds.clear(); state.stripLeds = null; screenFrames = 0; ws.send(JSON.stringify({ resend: 1 })); redraw(); };
    ws.onclose = () => { wsOpen = false; forget(); redraw(); setTimeout(connect, 1000); };
    ws.onmessage = ev => {
      if (typeof ev.data !== 'string') { screenFrame(ev.data); return; }
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }      // a malformed message is ignored
      if (!m || typeof m !== 'object') return;
      if (Array.isArray(m.in)) { if (m.in.length >= 2) midiIn(m.in.slice(1)); }
      else if (m.bpm !== undefined) state.bpm = m.bpm || 120;
      else if (m.transport) { if (m.transport === 'start' || m.transport === 'continue') state.clockStart = now(); }
    };
  }
  // a lost connection drops what this page holds or latched: the bridge releases it in Live, and nothing is sent for it
  // later (a release, or a latch shown lit, that the next session never saw pressed)
  function forget() {
    state.pressed.clear(); state.touched.clear(); state.latched.clear(); state.padPress = {};
    held = null; heldPointer = null; hoverId = null; clearTimeout(dwell);
  }
  const send = (...b) => { if (wsOpen) ws.send(JSON.stringify({ midi: b })); };
  const cc = (n, v, ch = 0) => send(0xB0 | ch, n, v);
  const noteOn = (n, v, ch = 0) => send(0x90 | ch, n, v);
  const noteOff = (n, ch = 0) => send(0x80 | ch, n, 0);
  const bend = (v14, ch = 0) => send(0xE0 | ch, v14 & 127, (v14 >> 7) & 127);
  const padChannel = n => mpe ? 1 + (n % 15) : 0;      // MPE lower zone: members on channels 2..16
  const BEND_RANGE = 48;                                 // MPE default, semitones

  // --- canvas and the draw.js adapter
  const cv = document.getElementById('face'), ctx = cv.getContext('2d');
  let scale = 1;                                          // canvas pixels per layout unit
  class CanvasG {
    constructor(c) { this.c = c; }
    offscreen(w, h, sc) {                                  // an image to draw into (the image cache)
      const k = document.createElement('canvas'); k.width = Math.ceil(w * sc); k.height = Math.ceil(h * sc);
      const c = k.getContext('2d'); c.scale(sc, sc); return { g: new CanvasG(c), done: () => k };
    }
    blit(img, x, y, sc) { const c = this.c; c.save(); c.translate(x, y); c.scale(1 / sc, 1 / sc); c.drawImage(img, 0, 0); c.restore(); }
    save() { this.c.save(); } restore() { this.c.restore(); }
    translate(x, y) { this.c.translate(x, y); } scale(s) { this.c.scale(s, s); }
    begin() { this.c.beginPath(); } moveTo(x, y) { this.c.moveTo(x, y); } lineTo(x, y) { this.c.lineTo(x, y); }
    curveTo(a, b, c, d, e, f) { this.c.bezierCurveTo(a, b, c, d, e, f); } close() { this.c.closePath(); }
    rect(x, y, w, h) { this.c.rect(x, y, w, h); }
    roundRect(x, y, w, h, r) { this.c.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2))); }
    circle(cx, cy, r) { this.c.moveTo(cx + r, cy); this.c.arc(cx, cy, r, 0, Math.PI * 2); }
    css(k) { return `rgba(${Math.round(k[0] * 255)},${Math.round(k[1] * 255)},${Math.round(k[2] * 255)},${k[3]})`; }
    fill(k) { this.c.fillStyle = this.css(k); this.c.fill(); }
    linearFill(x0, y0, x1, y1, stops) {
      const c = this.c;
      const gr = c.createLinearGradient(x0, y0, x1, y1);
      for (const [off, k] of stops) gr.addColorStop(off, this.css(k));
      c.fillStyle = gr; c.fill();
    }
    radialFill(cx, cy, r0, r1, stops) {
      const c = this.c;
      const gr = c.createRadialGradient(cx, cy, r0, cx, cy, r1);
      for (const [off, k] of stops) gr.addColorStop(off, this.css(k));
      c.fillStyle = gr; c.fill();
    }
    stroke(k, w) { const c = this.c; c.strokeStyle = this.css(k); c.lineWidth = w; c.lineCap = 'round'; c.lineJoin = 'round'; c.stroke(); }
    linearStroke(x0, y0, x1, y1, stops, w) {
      const c = this.c;
      const gr = c.createLinearGradient(x0, y0, x1, y1);
      for (const [off, k] of stops) gr.addColorStop(off, this.css(k));
      c.strokeStyle = gr; c.lineWidth = w; c.lineCap = 'round'; c.lineJoin = 'round'; c.stroke();
    }
    text(s, x, y, size, align, weight, k) {
      const c = this.c; c.font = `${weight === 'bold' ? 'bold' : 'normal'} ${size}px 'Helvetica Neue', Helvetica, Arial, sans-serif`;
      c.textAlign = align; c.textBaseline = 'middle'; c.fillStyle = this.css(k); c.fillText(s, x, y);
    }
  }
  const g = new CanvasG(ctx);
  function fit() {                                        // the face fills the window, aspect kept, at the screen's pixel density
    const bar = document.getElementById('bar').offsetHeight;
    const aw = window.innerWidth, ah = Math.max(1, window.innerHeight - bar - events.offsetHeight), ar = L.W / L.H;
    const w = Math.min(aw, ah * ar), h = w / ar, dpr = window.devicePixelRatio || 1;
    cv.style.width = `${w}px`; cv.style.height = `${h}px`;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    scale = cv.width / L.W;
    imgCache.map.clear(); imgCache.sc = Math.max(0.25, Math.round(scale * 4) / 4);
    cvRect = null; redraw();
  }
  // the canvas rectangle, read once per layout change (fit, status text) instead of on every pointer move
  let cvRect = null;
  const toFrame = e => { const r = cvRect ??= cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * L.W, (e.clientY - r.top) / r.height * L.H]; };

  // --- the screen: frames from the bridge, BGR565 -> RGBA in a 960x160 canvas, drawn scaled into the slot
  const scr = document.createElement('canvas'); scr.width = 960; scr.height = 160;
  const sctx = scr.getContext('2d'), simg = sctx.createImageData(960, 160), s32 = new Uint32Array(simg.data.buffer);
  const LUT = new Uint32Array(65536);                     // BGR565 value -> RGBA as one little-endian word
  for (let p = 0; p < 65536; p++) {
    const r = (p & 0x1f) << 3, gg = ((p >> 5) & 0x3f) << 2, b = ((p >> 11) & 0x1f) << 3;
    LUT[p] = (255 << 24) | (b << 16) | (gg << 8) | r;
  }
  let screenFrames = 0;
  function screenFrame(buf) {
    if (buf.byteLength !== 960 * 160 * 2) return;
    const px = new Uint16Array(buf);
    for (let i = 0; i < px.length; i++) s32[i] = LUT[px[i]];
    sctx.putImageData(simg, 0, 0); screenFrames++; stats.frames++; redraw();
  }
  function drawScreen(gg, slot) {
    if (!screenFrames) return;
    gg.c.imageSmoothingQuality = 'high';
    gg.c.drawImage(scr, slot.x, slot.y, slot.w, slot.h);
    const dim = 1 - (state.dispBright ?? 1);            // Live's display brightness (sysex 08)
    if (dim > 0.01) { gg.begin(); gg.rect(slot.x, slot.y, slot.w, slot.h); gg.fill([0, 0, 0, dim]); }
  }

  // --- painting: on demand, at most one paint per animation frame; while something animates, about 30 per second
  const imgCache = { map: new Map(), sc: 1, hits: 0, misses: 0, live: 0 };
  let pending = false, lastPaint = 0;
  function redraw() { if (!pending) { pending = true; requestAnimationFrame(paint); } }
  function paint() {
    pending = false;
    const t0 = performance.now();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    try { drawFace(g, L, state, palette, now(), { scale, screen: drawScreen, cache: imgCache }); } catch (e) { console.error(e); }
    stats.paints++; stats.paintMs += performance.now() - t0; lastPaint = now();
    if (animating() && !animTimer) animTimer = setTimeout(() => { animTimer = null; redraw(); }, 33);
  }
  let animTimer = null;                                    // one pending animation tick at most
  function animating() {
    const t = now();
    // a lit LED on an animation channel, except a one-shot ramp (channels 1-5) that has reached full level (draw.js's ledLevel)
    for (const l of state.leds.values()) if (l.ch !== 0 && l.idx !== 0 && !(l.ch <= 5 && ledLevel(l, t, state.bpm, state.clockStart) >= 1)) return true;
    if (state.jog.arc && t - state.jog.arc.t < 600) return true;
    if (state.jog.nudge && t - state.jog.nudgeT < 300) return true;
    for (const e of Object.values(state.enc)) if (e.arc && t - e.arc.t < 600) return true;
    return false;
  }

  // --- what Live sends: LEDs, palette, brightness, strip
  const PUSH_SYSEX = [0xF0, 0x00, 0x21, 0x1D, 0x01, 0x01];
  const unit = v => Math.min(1, Math.max(0, v));
  function midiIn(b) {
    if (!b.length) return;
    const s = b[0] & 0xF0, ch = b[0] & 0x0F;
    if (b[0] === 0xF0) {
      if (b.length < 8 || PUSH_SYSEX.some((v, k) => b[k] !== v)) return;              // only the Push's own sysex
      if (b[6] === 0x03 && b.length >= 16 && b[7] >= 0 && b[7] <= 127) { const i = b[7]; palette[i] = [b[8] | (b[9] << 7), b[10] | (b[11] << 7), b[12] | (b[13] << 7), b[14] | (b[15] << 7)]; imgCache.map.clear(); }
      if (b[6] === 0x3B && b.length >= 16) {               // one LED in any RGB: 3B <0x00 note | 0x10 cc> <number> <r g b, 7L7M each>
        const rgb = [b[9] | (b[10] << 7), b[11] | (b[12] << 7), b[13] | (b[14] << 7)];
        state.leds.set(`${b[7] & 0x10 ? 'cc' : 'note'}${b[8]}`, { idx: 1, ch: 0, t0: now(), rgb });
      }
      if (b[6] === 0x19 && b.length >= 24) state.stripLeds = Array.from({ length: 31 }, (_, i) => (b[7 + (i >> 1)] >> (i & 1 ? 3 : 0)) & 7);
      if (b[6] === 0x06 && b.length >= 9) state.ledBright = unit(b[7] / 127);
      if (b[6] === 0x08 && b.length >= 10) state.dispBright = unit((b[7] | (b[8] << 7)) / 255);
      redraw(); return;
    }
    if (b.length < 3) return;
    if (s === 0x90 || s === 0x80) state.leds.set(`note${b[1]}`, { idx: s === 0x80 ? 0 : b[2], ch, t0: now() });
    else if (s === 0xB0) state.leds.set(`cc${b[1]}`, { idx: b[2], ch, t0: now() });
    redraw();
  }

  // --- gestures
  let held = null, heldSub = null, heldPointer = null, jogLast = 0, jogAcc = 0, encLast = 0, encAng = 0, encAccY = 0, encStartY = 0, encAround = false, padLogT = 0;
  const DETENT = Math.PI / 12, ENC_DETENT = 8;
  const LATCHES = new Set(['shift', 'select']);          // buttons a Shift-click latches, so one pointer can hold them and play
  const ACCEL_FROM = 14, ACCEL_PER = 14, ACCEL_MAX = 4;   // mouse acceleration, as the hardware's encoders
  let accelT = 0, accelV = 0, accelG = 1;
  function accel(detents) {
    const t = now(), dt = t - accelT; accelT = t;
    if (dt > 150 || dt <= 0) { accelV = 0; accelG = 1; return 1; }
    accelV = 0.85 * accelV + 0.15 * (Math.abs(detents) / Math.max(dt, 8) * 1000);
    const gn = Math.min(ACCEL_MAX, 1 + Math.max(0, accelV - ACCEL_FROM) / ACCEL_PER);
    accelG += 0.2 * (gn - accelG);
    return accelG;
  }
  function press(c, sub) {
    switch (c.kind) {
      case 'pad': { const vel = Math.round(1 + 126 * (1 - sub.v)), chn = padChannel(c.midi.note);
        noteOn(c.midi.note, vel, chn); state.padPress[c.id] = { p: 0, y: 1 - sub.v, bend: 0, ch: chn, slideV: -1, bendV: 0, mpe };
        log(`pad ${c.midi.note} vel ${vel} ch ${chn + 1}`); break; }
      case 'dpad': { if (sub === 'center') noteOn(c.midi.touch, 127); cc(c.midi[sub], 127); log(`dpad ${sub} pressed`); break; }
      case 'disp': case 'scene': case 'btn': cc(c.midi.cc, 127); log(`${c.id} pressed`); break;
    }
  }
  function release(c, sub) {
    switch (c.kind) {
      case 'pad': { const P = state.padPress[c.id]; noteOff(c.midi.note, P?.ch ?? 0); if (P?.mpe && P.bendV) bend(8192, P.ch); delete state.padPress[c.id]; log(`pad ${c.midi.note} off`); break; }
      case 'dpad': { cc(c.midi[sub], 0); if (sub === 'center') noteOn(c.midi.touch, 0); log(`dpad ${sub} released`); break; }
      case 'disp': case 'scene': case 'btn': cc(c.midi.cc, 0); log(`${c.id} released`); break;
    }
  }
  // an angle change taken the short way round (-PI..PI)
  function wrapAngle(d) { if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; return d; }
  // grow the last turn's arc while turns in the same direction keep coming within 500 ms, else start a new one
  function growArc(o, dir, deg, t) {
    if (o.arc && o.arc.dir === dir && t - o.arc.t < 500) o.arc.deg += deg; else o.arc = { dir, deg, t };
    o.arc.t = t;
  }
  function turn(c, steps) {
    steps = Math.max(-64, Math.min(63, steps));           // one message carries at most 63 steps right or 64 left: draw and log only those
    if (!steps) return;                                   // 0 would send 128, not a valid data byte
    const v = steps > 0 ? Math.min(63, steps) : 128 + Math.max(-64, steps);   // relative: 1..63 right, 127.. left
    cc(c.midi.cc, v);
    const dir = Math.sign(steps), t = now();
    if (c.kind === 'jog') { const J = state.jog; J.angle += steps * DETENT;
      growArc(J, dir, Math.abs(steps) * 15, t);
      log(`jog ${state.pressed.has('jog:press') ? 'press+turn ' : ''}${steps > 0 ? '+' : ''}${steps}`);
    } else { const E = state.enc[c.id] ??= { angle: 0, arc: null }; E.angle += steps * Math.PI / 8;
      growArc(E, dir, Math.abs(steps) * 22.5, t);
      log(`${c.id} ${state.pressed.has(`${c.id}:press`) ? 'press+turn ' : ''}${steps > 0 ? '+' : ''}${steps}`);
    }
  }
  function touch(c, on) {
    if (c.midi.touch === undefined) return;
    if (on) { if (state.touched.has(c.id)) return; state.touched.add(c.id); noteOn(c.midi.touch, 127); log(`${c.id} touched`); }
    else { if (!state.touched.has(c.id)) return; state.touched.delete(c.id); noteOn(c.midi.touch, 0); log(`${c.id} released`); }
  }
  function pointerDown(e) {
    if (held) return;                                     // one pointer at a time (step 1)
    accelV = 0; accelT = 0; accelG = 1;
    const [fx, fy] = toFrame(e);
    const h = hitTest(L, fx, fy); if (!h) return; const c = h.control; held = c; heldSub = h.sub; heldPointer = e.pointerId;
    try { cv.setPointerCapture(e.pointerId); } catch (err) { /* a synthetic pointer (tests) cannot be captured */ }
    if (c.kind === 'jog' || c.kind === 'enc') { hoverId = c.id; clearTimeout(dwell); }
    if (c.kind === 'jog') { touch(c, true); jogLast = h.angle; jogAcc = 0;
      if (h.sub === 'press') { state.pressed.add('jog:press'); cc(c.midi.press, 127); log('jog pressed'); }
      else if (h.sub === 'left' || h.sub === 'right') { const n = h.sub === 'left' ? c.midi.left : c.midi.right; cc(n, 127); state.jog.nudge = h.sub; state.jog.nudgeT = now(); log(`jog nudge ${h.sub}`); }
    } else if (c.kind === 'enc') { touch(c, true); encStartY = fy; encAccY = 0; encLast = Math.atan2(fy - (c.y + c.h / 2), fx - (c.x + c.w / 2)); encAng = 0;
      encAround = Math.hypot(fx - (c.x + c.w / 2), fy - (c.y + c.h / 2)) > c.w * 0.3 ? true : h.sub === 'press' ? null : false;
      if (h.sub === 'press') { state.pressed.add(`${c.id}:press`); cc(c.midi.press, 127); log(`${c.id} pressed`); }
    } else if (c.kind === 'strip') { state.touched.add('strip'); noteOn(c.midi.touch, 127); stripTo(c, fy); }
    else if (LATCHES.has(c.id) && (e.shiftKey || state.latched.has(c.id))) {     // Shift-click on Shift or Select latches it
      if (state.latched.has(c.id)) { state.latched.delete(c.id); state.pressed.delete(c.id); cc(c.midi.cc, 0); log(`${c.id} unlatched`); }
      else { state.latched.add(c.id); state.pressed.add(c.id); cc(c.midi.cc, 127); log(`${c.id} latched`); }
      try { cv.releasePointerCapture(e.pointerId); } catch (err) { /* not captured */ }
      held = null;
    } else { state.pressed.add(c.kind === 'dpad' ? `dpad:${h.sub}` : c.id); press(c, c.kind === 'pad' ? h : h.sub); }
    redraw();
  }
  function pointerMove(e) {
    if (!held) { idle(e); return; }
    if (e.pointerId !== heldPointer) return;
    const [fx, fy] = toFrame(e), c = held;
    if (c.kind === 'jog' && (heldSub === 'turn' || heldSub === 'press')) {
      const a = Math.atan2(fy - (c.y + c.h / 2), fx - (c.x + c.w / 2)); const d = wrapAngle(a - jogLast); jogLast = a; jogAcc += d * accel(d / DETENT);
      const st = Math.trunc(jogAcc / DETENT); if (st) { jogAcc -= st * DETENT; turn(c, st); }
    } else if (c.kind === 'enc') {
      const ecx = c.x + c.w / 2, ecy = c.y + c.h / 2;
      if (encAround ?? Math.hypot(fx - ecx, fy - ecy) > c.w * 0.3) { const a = Math.atan2(fy - ecy, fx - ecx); const d = wrapAngle(a - encLast); encLast = a; encAng += d * accel(d / (Math.PI / 8));
        const st = Math.trunc(encAng / (Math.PI / 8)); if (st) { encAng -= st * Math.PI / 8; turn(c, st); } }
      else { { const dy = encStartY - fy; encAccY += dy * accel(dy / ENC_DETENT); } const st = Math.trunc(encAccY / ENC_DETENT); if (st) { encAccY -= st * ENC_DETENT; turn(c, st); } }
      encStartY = fy;
    } else if (c.kind === 'strip') stripTo(c, fy);
    else if (c.kind === 'pad') padMove(c, fx, fy);
    redraw();
  }
  function pointerUp(e) {
    if (!held || e.pointerId !== heldPointer) return;
    const c = held;
    if (c.kind === 'jog') { if (heldSub === 'press') { state.pressed.delete('jog:press'); cc(c.midi.press, 0); log('jog released'); }
      else if (heldSub === 'left' || heldSub === 'right') cc(heldSub === 'left' ? c.midi.left : c.midi.right, 0); }
    else if (c.kind === 'enc') { if (state.pressed.has(`${c.id}:press`)) { state.pressed.delete(`${c.id}:press`); cc(c.midi.press, 0); log(`${c.id} released`); } }
    else if (c.kind === 'strip') { state.touched.delete('strip'); noteOn(c.midi.touch, 0); state.strip = 0.5; bend(8192); log('strip released'); }
    else if (LATCHES.has(c.id) && state.latched.has(c.id)) { /* stays latched */ }
    else { state.pressed.delete(c.kind === 'dpad' ? `dpad:${heldSub}` : c.id); release(c, heldSub); }
    held = null; heldPointer = null;
    if (e.blur) idleOut(); else idle(e);
    redraw();
  }
  function stripTo(c, fy) { state.strip = Math.min(1, Math.max(0, 1 - (fy - c.y) / c.h)); bend(Math.round(state.strip * 16383)); }
  function padMove(c, fx, fy) {
    const P = state.padPress[c.id]; if (!P) return;
    P.y = Math.min(1, Math.max(0, 1 - (fy - c.y) / c.h));
    // slide and per-pad bend exist only in MPE: without it channel 1 is the Push's control channel (CC 74 is encoder 4, bend is the strip)
    const sv = Math.round(P.y * 127); if (sv !== P.slideV) { P.slideV = sv; if (P.mpe) cc(74, sv, P.ch); }
    let b = (fx - (c.x + c.w / 2)) / 153.3; if (Math.abs(b) < 0.15) b = 0; P.bend = b;          // one semitone per pad step for now
    const bv = Math.round(8192 + Math.max(-1, Math.min(1, b / BEND_RANGE)) * 8191); if (bv !== P.bendV) { P.bendV = bv; if (P.mpe) bend(bv, P.ch); }
    if (now() - padLogT > 150) { padLogT = now(); log(`pad ${c.midi.note} slide ${sv}${b ? ' bend ' + (b > 0 ? '+' : '') + b.toFixed(2) + ' st' : ''} pressure ${Math.round(P.p * 127)}`); }
  }
  // pressure (MPE Z): arrow keys while a pad is held (keys auto-repeat)
  window.addEventListener('keydown', e => {
    if (held?.kind !== 'pad' || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const P = state.padPress[held.id]; if (!P) return; e.preventDefault();
    P.p = Math.min(1, Math.max(0, P.p + (e.key === 'ArrowUp' ? 0.06 : -0.06)));
    send(0xD0 | P.ch, Math.round(P.p * 127)); log(`pad ${held.midi.note} pressure ${Math.round(P.p * 127)}`); redraw();
  });
  // touch by dwell: the pointer resting over an encoder or the jog wheel for 150 ms
  let hoverId = null, dwell = null;
  const byId = id => L.byId[id];
  function idle(e) {
    if (held) return; const h = hitTest(L, ...toFrame(e));
    const id = h && (h.control.kind === 'enc' || h.control.kind === 'jog') ? h.control.id : null;
    if (id === hoverId) return;
    if (hoverId) { const c = byId(hoverId); if (c) touch(c, false); }
    clearTimeout(dwell); hoverId = id; if (id) dwell = setTimeout(() => { const c = byId(hoverId); if (c) { touch(c, true); redraw(); } }, 150);
    redraw();
  }
  function idleOut() { if (held) return; if (hoverId) { const c = byId(hoverId); if (c) touch(c, false); } clearTimeout(dwell); hoverId = null; redraw(); }
  cv.addEventListener('pointerdown', e => { e.preventDefault(); pointerDown(e); });
  cv.addEventListener('pointermove', pointerMove);
  cv.addEventListener('pointerup', pointerUp);
  cv.addEventListener('pointercancel', pointerUp);
  cv.addEventListener('pointerleave', idleOut);
  // the window losing focus (Cmd-Tab mid-drag) never sends pointerup: release what is held so nothing sticks
  window.addEventListener('blur', () => { if (held) pointerUp({ pointerId: heldPointer, blur: true }); else idleOut(); });
  cv.addEventListener('wheel', e => {
    const h = hitTest(L, ...toFrame(e)); if (!h) return;
    if (h.control.kind === 'jog') { e.preventDefault(); turn(h.control, Math.sign(e.deltaY || e.deltaX) * Math.round(accel(1))); }
    else if (h.control.kind === 'enc') { e.preventDefault(); turn(h.control, -Math.sign(e.deltaY || e.deltaX) * Math.round(accel(1))); }
    redraw();
  }, { passive: false });
  cv.addEventListener('contextmenu', e => e.preventDefault());

  // --- top bar: connection, MPE, screen and paint rates
  const mpeBox = document.getElementById('mpe');
  mpeBox.checked = !!mpe;
  mpeBox.addEventListener('change', () => { mpe = mpeBox.checked ? 1 : 0; log(`mpe ${mpe ? 'on' : 'off'}`); redraw(); });
  setInterval(() => {
    const dt = Math.max(0.001, (now() - stats.t0) / 1000);
    status.textContent = `${wsOpen ? 'connected' : 'connecting to pushbridge...'}  ·  screen ${(stats.frames / dt).toFixed(0)} fps  ·  paints ${(stats.paints / dt).toFixed(0)}/s, ${(stats.paintMs / Math.max(1, stats.paints)).toFixed(1)} ms`;
    status.className = wsOpen ? 'ok' : 'wait'; cvRect = null;            // the bar's text may have moved the canvas
    // every 5 ticks (about 10 s, all counted) the page tells the bridge its rates (logged there): what a measurement
    // needs when the page is not watched. Rates use the time that really passed: a background tab's timer runs late.
    totals.frames += stats.frames; totals.paints += stats.paints; totals.paintMs += stats.paintMs; totals.s += dt;
    if (++statTicks % 5 === 0) {
      if (wsOpen) ws.send(JSON.stringify({ stats: { fps: +(totals.frames / totals.s).toFixed(1), paints: +(totals.paints / totals.s).toFixed(1), paintMs: +(totals.paintMs / Math.max(1, totals.paints)).toFixed(2), visible: document.visibilityState } }));
      totals.frames = 0; totals.paints = 0; totals.paintMs = 0; totals.s = 0;
    }
    stats.frames = 0; stats.paints = 0; stats.paintMs = 0; stats.t0 = now();
  }, 2000);
  let statTicks = 0; const totals = { frames: 0, paints: 0, paintMs: 0, s: 0 };
  window.vpush = { state, stats, imgCache };            // for inspection from the console
  window.addEventListener('resize', fit);
  fit(); connect();
})();
