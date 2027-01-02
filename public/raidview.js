'use strict';
// Draws a live raid, as pixel art, on one canvas.
//
// client.js knows the fight: it takes the pictures the server sends, works
// out where everybody is right now, and hands that to frame() many times a
// second. This file knows how it looks. It keeps what only the eye cares
// about: which way a figure faces, where it is in its stride, the swing of a
// weapon, dust, sparks and words that float up.
//
// The art is in pixels.js (our own) and in tiny-dungeon.png (Kenney's "Tiny
// Dungeon", CC0). Every pixel of the art is drawn as a square of whole screen
// pixels, and nothing is ever smoothed.
const TideRaidView = (() => {
  const X = TidePixels, A = TideArena;
  const U = X.UNIT, F = A.FLAG, P = X.PAL;
  const TAU = Math.PI * 2;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const hexOf = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');

  // ---- pictures

  function canvasOf(buf) {
    const c = document.createElement('canvas');
    c.width = buf.w;
    c.height = buf.h;
    c.getContext('2d').putImageData(new ImageData(buf.data, buf.w, buf.h), 0, 0);
    return c;
  }
  const pics = new Map();
  const keep = (key, make) => { let c = pics.get(key); if (!c) { c = make(); pics.set(key, c); } return c; };
  const pic = (name, team) => keep('a:' + name + '|' + (team || ''), () => canvasOf(X.art(name, team)));
  const cardPic = (res, sea) => keep('c:' + res + (sea ? '|sea' : ''), () => canvasOf(X.cardOf(res, sea))); // (sea: it is out of a wreck)
  const signPic = (res) => keep('s:' + res, () => canvasOf(X.signOf(res)));
  // A line of writing in the small font, or null where the font has no such letters (then the page's own font is used).
  const textPic = (s, ink, line) => (X.canWrite(s) ? keep('t:' + s + '|' + ink + '|' + (line || ''), () => canvasOf(X.label(s, X.rgb(ink), line ? X.rgb(line) : null))) : null);

  // The same picture with everything white, for the flash of a blow.
  function whiteOf(c) {
    const d = document.createElement('canvas');
    d.width = c.width;
    d.height = c.height;
    const g = d.getContext('2d');
    g.drawImage(c, 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = '#fff';
    g.fillRect(0, 0, d.width, d.height);
    return d;
  }
  const flashPic = (name, team) => keep('w:' + name + '|' + (team || ''), () => whiteOf(pic(name, team)));

  // The tiles of the pack: the picture itself, the same with everything white
  // (for the flash of a blow), and its pixels (for the buttons).
  let sheet = null, white = null, sheetData = null;
  const ready = new Promise((resolve) => {
    if (typeof Image === 'undefined') return resolve(false);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      try { sheetData = g.getImageData(0, 0, c.width, c.height); } catch (e) { sheetData = null; }
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      sheet = img;
      white = c;
      resolve(true);
    };
    img.onerror = () => resolve(false);
    img.src = 'tiny-dungeon.png';
  });
  // One tile as a buffer.
  function tileBuf(n) {
    const b = X.make(16, 16);
    if (!sheetData) return b;
    const tx = (n % 12) * 16, ty = Math.floor(n / 12) * 16;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const o = ((ty + y) * sheetData.width + tx + x) * 4;
      if (sheetData.data[o + 3]) X.put(b, x, y, [sheetData.data[o], sheetData.data[o + 1], sheetData.data[o + 2]], sheetData.data[o + 3]);
    }
    return b;
  }

  // The ring a figure stands in, in its player's colour.
  function ringBuf(color) {
    const b = X.make(20, 10);
    const c = X.rgb(color), dark = X.shade(c, -0.45);
    for (let y = 0; y < 10; y++) for (let x = 0; x < 20; x++) {
      const u = (x + 0.5 - 10) / 10, v = (y + 0.5 - 5) / 5, d = u * u + v * v;
      if (d > 1) continue;
      if (d > 0.6) X.put(b, x, y, v > 0.3 ? dark : c);
      else X.put(b, x, y, [20, 12, 24], 80);
    }
    return b;
  }

  // ---- a raid on screen

  // o: { plan, seed, sides: [colour of each side], mySide, me, watching,
  //      villages: [{ side, color, name }] (whose each village is), home (the village I live in, or -1),
  //      figs: [{ hero, color, name, side, home }], resources: [...], storeColors: [...],
  //      title, short, hero: { id, name, passive },
  //      and in an attack on a neighbour: attack (1: on the stores, 2: on the buildings), marks (how many
  //      buildings are at stake), boats: [{ color, ink, name, mine }] (whoever looks on, with rocks to throw) }
  function open(canvas, o) {
    const ctx = canvas.getContext('2d', { alpha: false });
    const w = o.plan;
    const vils = o.villages || [];
    const many = w.villages.length > 1;             // several villages: each is marked as its owner's
    const NS = w.stores.length;                     // (a store has a number below this, a wreck one from this on)
    const hub = w.mid || w.village;
    const isl = X.island(w, { seed: o.seed, sides: o.sides, stores: o.storeColors, villages: vils.map((v) => v.color), beach: A.BEACH });
    const ground = canvasOf(isl.ground), foam = isl.foam.map(canvasOf);
    const seaTiles = [0, 1, 2, 3].map((i) => canvasOf(X.seaTile(i)));
    const seaPats = new Map();
    const N = isl.size;
    let W = 1, H = 1, dpr = 1, K = 6, hk = 4, k = 6, camX = 0, camY = 0, camPX = 0, camPY = 0, shx = 0, shy = 0;
    let safe = { l: 0, t: 0, r: 0, b: 0 };
    let shake = 0, lastT = 0, calm = false;
    let kept = []; // what lies over the picture (see keepOut)

    // what only the eye cares about, for every figure
    const anim = o.figs.map((f, i) => ({
      ...f, i, x: null, y: null, face: f.home >= 0 ? 1 : -1, walk: i * 1.7, move: 0,
      swingAt: -9, hurtAt: -9, upAt: -9, castAt: -9, blockAt: -9, bornAt: -9, flashAt: -9, handsAt: -9, spinAt: -9,
      down: false, trail: [], trailAt: 0, dustAt: 0, carry: 0, gotAt: -9,
      ring: canvasOf(ringBuf(f.color)), tag: null,
    }));
    const parts = [];   // dust, sparks, leaves: { x, y, z, vx, vy, vz, t, life, ... }
    const pops = [];    // words that float up
    const waves = [];   // rings that spread over the ground
    const slashes = []; // the sweep of a weapon
    const beams = [];   // something that flies from one figure to another
    const things = { walls: new Map(), clouds: new Map(), cards: new Map() }; // when each was first seen, and the ones that just went
    const stores = w.stores.map(() => ({ shake: -9, open: -9 }));
    const stowed = w.lands.map(() => -9); // when a card last landed in each side's boat
    const gulls = [];                     // they cross the island now and then
    let gullIn = 1.5 + Math.random() * 3, hurt = 0, whole = true; // whole: all of the island is on the screen
    let countShown = '', countAt = 0, overAt = 0, cheered = 0, mapPic = null, mapKey = '', firstT = null;
    const gotShown = w.villages.map(() => 0), gotAt = w.villages.map(() => -9); // for each village: how many of its cards are gone, and when the last one went
    let haulShown = 0, haulAt = -9, heartsShown = 9, heartAt = -9;
    let underShown = 36; // how far down the screen what is written at the top reached when it was last drawn
    const confetti = [];                  // it falls over the screen when I have won
    const shouts = [];                    // what is called out across the screen: { s, ink, t }
    const wrecked = [];                   // for each wreck: when this screen first saw it ashore
    const fogPats = new Map();            // the fog, as patterns to fill the screen with
    let fogSince = null, shutSince = null; // when the fog began to roll in, and when the stores were shut, by this screen's clock
    const DRIFT = 8000;                   // a wreck is seen coming in for so long (ms)
    // An attack on a neighbour: which huts can be broken (and when each was), the boats of whoever looks on, and the rocks in the air.
    const marks = o.attack === 2 ? A.MARKS.slice(0, o.marks || 0) : [];
    const brokeAt = marks.map(() => -9), smokeAt = marks.map(() => 0);
    let brokeShown = 0, brokeLast = -9;
    const fleet = (o.boats || []).map((b, i) => ({ ...b, i, threwAt: -9, rocks: null, lostAt: -9 }));
    const flying = new Map();             // each rock in the air: when this screen first saw it, and how long it had left then
    const shout = (str, ink = P.W) => { if (!shouts.some((q) => q.s === str)) shouts.push({ s: str, ink, t: 0 }); };

    // ---- the size of things

    function resize(cssW, cssH, ratio, insets, closer = 1) {
      dpr = clamp(ratio || 1, 1, 3);
      if (cssW * cssH * dpr * dpr > 3.4e6) dpr = Math.max(1, Math.min(dpr, 2)); // a very big screen: fewer pixels to fill
      W = Math.max(2, Math.round(cssW * dpr));
      H = Math.max(2, Math.round(cssH * dpr));
      if (canvas.width !== W) canvas.width = W;
      if (canvas.height !== H) canvas.height = H;
      const short = Math.min(W, H);
      K = clamp(Math.round((short / (A.VIEW * U)) * closer), 2, 40);       // screen pixels to a pixel of the art, close up
      hk = Math.max(2, Math.round(dpr * (Math.min(cssW, cssH) >= 620 ? 3 : 2.4))); // and for what is written over it
      safe = insets ? { l: insets.l * dpr / hk, t: insets.t * dpr / hk, r: insets.r * dpr / hk, b: insets.b * dpr / hk } : { l: 0, t: 0, r: 0, b: 0 };
      ctx.imageSmoothingEnabled = false;
      mapPic = null;
    }
    // Where a point of the island is on the screen. The view's own place is rounded once, so that
    // everything that stands still keeps its place against the ground while the view moves.
    const sx = (ax) => Math.round(ax * k) - camPX + (W >> 1) + shx;
    const sy = (ay) => Math.round(ay * k) - camPY + (H >> 1) + shy;
    // And the other way: a point of the screen (in the page's own pixels), in paces of the island.
    const at = (px, py) => ({ x: (px * dpr - (W >> 1) + camPX) / k / U, y: (py * dpr - (H >> 1) + camPY) / k / U });
    const seen = (ax, ay, m) => { const x = sx(ax), y = sy(ay), r = m * k; return x > -r && y > -r && x < W + r && y < H + r; };
    // A whole picture, its middle bottom at (ax, ay).
    function stand(c, ax, ay, alpha) {
      if (alpha !== undefined) ctx.globalAlpha = alpha;
      ctx.drawImage(c, sx(ax) - Math.round((c.width * k) / 2), sy(ay) - c.height * k, c.width * k, c.height * k);
      if (alpha !== undefined) ctx.globalAlpha = 1;
    }
    // A whole picture with its middle at (ax, ay), at `m` times its size, turned and faded.
    function centre(c, ax, ay, m = 1, alpha = 1, rot = 0) {
      const ww = c.width * k * m, hh = c.height * k * m;
      if (alpha !== 1) ctx.globalAlpha = alpha;
      if (rot) {
        ctx.save();
        ctx.translate(sx(ax), sy(ay));
        ctx.rotate(rot);
        ctx.drawImage(c, -Math.round(ww / 2), -Math.round(hh / 2), Math.round(ww), Math.round(hh));
        ctx.restore();
      } else ctx.drawImage(c, sx(ax) - Math.round(ww / 2), sy(ay) - Math.round(hh / 2), Math.round(ww), Math.round(hh));
      if (alpha !== 1) ctx.globalAlpha = 1;
    }
    // A tile of the pack, turning about (px, py) of it, which is put at (ax, ay).
    function tile(n, ax, ay, px, py, rot, flip, alpha, blank) {
      if (!sheet) return;
      const tx = (n % 12) * 16, ty = Math.floor(n / 12) * 16;
      if (alpha !== undefined && alpha !== 1) ctx.globalAlpha = alpha;
      if (rot || flip) {
        ctx.save();
        ctx.translate(sx(ax), sy(ay));
        if (rot) ctx.rotate(rot);
        if (flip) ctx.scale(-1, 1);
        ctx.drawImage(blank ? white : sheet, tx, ty, 16, 16, -px * k, -py * k, 16 * k, 16 * k);
        ctx.restore();
      } else ctx.drawImage(blank ? white : sheet, tx, ty, 16, 16, sx(ax) - px * k, sy(ay) - py * k, 16 * k, 16 * k);
      if (alpha !== undefined && alpha !== 1) ctx.globalAlpha = 1;
    }
    const dot = (ax, ay, size, color, alpha) => {
      if (alpha !== undefined) ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.fillRect(sx(ax), sy(ay), Math.max(1, Math.round(size * k)), Math.max(1, Math.round(size * k)));
      if (alpha !== undefined) ctx.globalAlpha = 1;
    };
    // A ring on the ground, r pixels of the art across its half.
    function ringAt(ax, ay, r, color, alpha, gap, thick = 1) {
      ctx.fillStyle = color;
      ctx.globalAlpha = alpha;
      const cx = sx(ax), cy = sy(ay), s = Math.max(1, Math.round(k * thick));
      X.ring(r, (x, y) => ctx.fillRect(cx + x * k, cy + y * k, s, s), gap);
      ctx.globalAlpha = 1;
    }

    // ---- things that come and go

    const rnd = (a, b) => a + Math.random() * (b - a);
    function puffs(x, y, n, spread, o2 = {}) { // dust, at (x, y) in pixels of the art
      if (calm) n = Math.ceil(n / 2);
      for (let i = 0; i < n; i++) {
        const a = rnd(0, TAU), v = rnd(0.3, 1) * spread;
        parts.push({ kind: 'dust', x: x + Math.cos(a) * 2, y: y + Math.sin(a) * 1.2, z: 0, vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.6, vz: rnd(4, 12), g: 0, t: 0, life: rnd(0.3, 0.55), ...o2 });
      }
    }
    function sparks(x, y, n, colors, speed = 60, o2 = {}) { // bits that fly up and fall
      if (calm) n = Math.ceil(n / 2);
      for (let i = 0; i < n; i++) {
        const a = rnd(0, TAU), v = rnd(0.35, 1) * speed;
        parts.push({ kind: 'bit', x, y, z: rnd(4, 10), vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.6, vz: rnd(20, 70), g: 240, t: 0, life: rnd(0.35, 0.7), color: colors[i % colors.length], size: Math.random() < 0.3 ? 2 : 1, ...o2 });
      }
    }
    const word = (s, x, y, ink = P.W, o2 = {}) => pops.push({ s, x, y, ink, t: 0, life: 0.9, rise: 14, big: false, ...o2 });
    const wave = (x, y, r0, r1, color, life = 0.38, o2 = {}) => waves.push({ x, y, r0, r1, color, t: 0, life, ...o2 });

    const spot = (f, i) => (f.f[i] ? { x: f.f[i][0] * U, y: f.f[i][1] * U } : null);

    // Where the boat of a side rides.
    const boatAt = (side) => { const l = w.lands[side]; return l ? { x: Math.round((w.c.x + Math.cos(l.a) * (w.R + 1.75)) * U), y: Math.round((w.c.y + Math.sin(l.a) * (w.R + 1.75)) * U) } : null; };
    const flashAt = (kind, x, y, life) => parts.push({ kind, x, y, z: 0, vx: 0, vy: 0, vz: 0, g: 0, t: 0, life });

    // What happened in the fight (see step() in arena.js), to be seen.
    function event(e, f) {
      const t = lastT;
      const who = Number.isInteger(e[1]) ? anim[e[1]] : null, p = who ? spot(f, e[1]) : null;
      const other = Number.isInteger(e[2]) && e[0] !== 'grab' ? anim[e[2]] : null, q = other ? spot(f, e[2]) : null;
      const mine = (i) => i === o.me;
      const faceTo = (a, from, to) => { if (from && to && Math.abs(to.x - from.x) > 1) a.face = to.x > from.x ? 1 : -1; };
      const strike = (a, miss) => { if (t - a.swingAt > 0.35) { a.swingAt = t; slashes.push({ i: a.i, t: 0, miss }); } };
      // where a blow lands: between the two, nearer to whoever takes it
      const meet = () => ({ x: p ? q.x + (p.x - q.x) * 0.3 : q.x, y: (p ? q.y + (p.y - q.y) * 0.3 : q.y) - 5 });
      switch (e[0]) {
        case 'go': countShown = 'GO!'; countAt = t; break;
        case 'miss':
          if (who && p) strike(who, true);
          break;
        case 'hit': {
          if (!who || !other || !q) break;
          faceTo(who, p, q);
          faceTo(other, q, p); // it takes the blow from the front, and falls on its back
          strike(who, false);
          other.hurtAt = t;
          const m = meet();
          flashAt('pow', m.x, m.y, 0.24);
          sparks(m.x, m.y, 8, [P.W, P.Y, P.y], 85);
          puffs(q.x, q.y + 5, 3, 24);
          if (e[3]) word('DROPPED!', q.x, q.y - 26, P.Y);
          if (mine(e[2])) { shake = Math.max(shake, 5); hurt = 1; } else if (mine(e[1])) shake = Math.max(shake, 2.5);
          // a heart is gone: it floats up from whoever took the blow
          if (Number.isInteger(e[4])) parts.push({ kind: 'heart', x: q.x + rnd(-3, 3), y: q.y - 18, z: 0, vx: rnd(-5, 5), vy: -24, vz: 0, g: 0, t: 0, life: 0.75 });
          break;
        }
        case 'out':
          // no heart left: it is carried back to where it landed
          if (!who || !p) break;
          word(mine(e[1]) ? 'WASHED BACK!' : 'OUT!', p.x, p.y - 32, P.R, { big: mine(e[1]), life: 1.2, t: -0.12 });
          wave(p.x, p.y + 4, 4, 28, P.R, 0.45, { thick: 2 });
          sparks(p.x, p.y - 8, 12, [P.R, P.W, P.r], 80);
          if (mine(e[1])) { shake = Math.max(shake, 6); hurt = 1; }
          break;
        case 'in':
          if (!who || !p) break;
          who.upAt = t;
          who.flashAt = t;
          wave(p.x, p.y + 4, 3, 18, P.W, 0.35);
          sparks(p.x, p.y - 10, 8, [P.W, P.U, P.Y], 50);
          if (mine(e[1])) word('BACK IN!', p.x, p.y - 28, P.Y);
          break;
        case 'wreck': {
          const x = f.x && f.x[e[3]];
          if (!x) break;
          const px = x[0] * U, py = x[1] * U;
          wave(px, py + 4, 4, 44, P.U, 0.6, { thick: 2 });
          wave(px, py + 4, 2, 26, P.W, 0.45);
          sparks(px, py - 4, calm ? 8 : 20, [P.W, P.U, X.SEA.glint], 95);
          puffs(px, py + 6, 8, 44);
          if (seen(px, py, 80)) shake = Math.max(shake, 3);
          shout('A WRECK IS ASHORE!', P.U);
          break;
        }
        // a rock is thrown from a boat, lands, and may knock somebody down; a building gives way
        case 'throw': {
          const b = scene && scene.boats ? scene.boats[e[3]] : null;
          if (fleet[e[3]]) fleet[e[3]].threwAt = t;
          if (b) wave(b.x * U, b.y * U + 8, 3, 12, P.W, 0.35);
          break;
        }
        case 'rock': {
          const px = e[3] * U, py = e[4] * U;
          if (Math.hypot(e[3] - w.c.x, e[4] - w.c.y) > w.R) { // into the water
            wave(px, py, 2, 14, P.W, 0.45);
            sparks(px, py, 7, [P.W, P.U, X.SEA.glint], 55);
          } else {
            puffs(px, py + 2, 7, 36);
            sparks(px, py - 2, 7, [P.l, P.g, P.d], 65);
            wave(px, py + 2, 2, A.ROCK.r * U, P.l, 0.3);
          }
          if (seen(px, py, 40)) shake = Math.max(shake, 1.2);
          break;
        }
        case 'stoned':
          if (!who || !p) break;
          if (e[3]) { who.blockAt = t; flashAt('ting', p.x, p.y - 8, 0.2); word('BLOCK!', p.x, p.y - 26, P.U); break; }
          who.hurtAt = t;
          flashAt('pow', p.x, p.y - 8, 0.24);
          word(mine(e[1]) ? 'ROCKED!' : 'BONK!', p.x, p.y - 28, P.l, { big: mine(e[1]) });
          if (mine(e[1])) { shake = Math.max(shake, 4); hurt = 0.7; }
          break;
        case 'break': {
          const j = marks.indexOf(e[2] - A.MARK), m = j < 0 ? null : w.huts[marks[j]];
          if (!m) break;
          const px = m.x * U, py = m.y * U;
          brokeAt[j] = t;
          puffs(px, py, 16, 80, { life: 0.6 });
          sparks(px, py - 10, calm ? 8 : 18, [P.b, P.m, P.s, P.l], 90);
          wave(px, py + 4, 4, 34, P.R, 0.5, { thick: 2 });
          shake = Math.max(shake, 5);
          word('BROKEN!', px, py - 30, P.R, { big: true, life: 1.2 });
          shout('A BUILDING IS BROKEN', P.R);
          break;
        }
        case 'shut':
          shutSince = t;
          shout('THE STORES ARE SHUT', P.Y);
          for (const st of w.stores) puffs(st.x * U, st.y * U + 4, 2, 14);
          break;
        case 'fog':
          shout('THE FOG ROLLS IN', P.w);
          break;
        case 'block': {
          if (!who || !other || !q) break;
          faceTo(who, p, q);
          faceTo(other, q, p);
          strike(who, true);
          other.blockAt = t;
          const m = meet();
          flashAt('ting', m.x, m.y, 0.2);
          sparks(m.x, m.y, 6, [P.W, P.U, P.l], 80);
          word('BLOCK!', q.x, q.y - 26, P.U);
          if (mine(e[1]) || mine(e[2])) shake = Math.max(shake, 2);
          break;
        }
        case 'grab': {
          if (!who || !p) break;
          who.gotAt = t;
          if (stores[e[2]]) stores[e[2]].open = t;
          const wr = e[2] >= NS && f.x ? f.x[e[2] - NS] : null; // (after the stores come the wrecks)
          const st = wr ? { x: wr[0], y: wr[1] } : w.stores[e[2]];
          if (st) { beams.push({ x0: st.x * U, y0: st.y * U - 8, x1: p.x, y1: p.y - 22, t: 0, life: 0.18, kind: 'card', sea: !!wr, arc: 10, i: who.i }); who.handsAt = t + 0.18; }
          sparks(p.x, p.y - 18, 6, [P.Y, P.W], 40);
          break;
        }
        case 'pick':
          if (!who || !p) break;
          who.gotAt = t;
          sparks(p.x, p.y - 14, 6, [P.Y, P.W], 40);
          word('GOT IT!', p.x, p.y - 28, P.Y);
          break;
        case 'back':
          if (!p) break;
          sparks(p.x, p.y - 8, 10, [P.M, P.N, P.W], 55);
          wave(p.x, p.y + 4, 3, 16, P.M, 0.3);
          word('SAVED!', p.x, p.y - 24, P.M);
          break;
        case 'home': {
          if (!who || !p) break;
          // the card flies to the boat, which rocks when it lands (or to the middle of the village, for whoever lives in one)
          const bt = boatAt(who.side), sea = !!e[3];
          if (bt) {
            beams.push({ x0: p.x, y0: p.y - 20, x1: bt.x, y1: bt.y + 1, t: 0, life: 0.42, kind: 'card', sea, arc: 20, done: () => { sparks(bt.x, bt.y, 8, [P.Y, P.W], 45); wave(bt.x, bt.y + 8, 4, 14, P.W, 0.45); } });
            stowed[who.side] = t + 0.42;
          } else {
            const hv = w.villages[who.home] || w.village;
            const vx = hv.x * U, vy = hv.y * U;
            beams.push({ x0: p.x, y0: p.y - 20, x1: vx, y1: vy - 2, t: 0, life: 0.3, kind: 'card', sea, arc: 16, done: () => { sparks(vx, vy - 2, 10, [P.U, P.W], 50); wave(vx, vy + 2, 3, 20, P.U, 0.4); } });
          }
          sparks(p.x, p.y - 12, 26, [who.color, P.W, P.Y, P.y], 110, { life: 1 });
          word('+1', p.x, p.y - 26, sea ? P.U : P.Y, { big: true, life: 1.3, rise: 20 });
          wave(p.x, p.y + 4, 4, 34, who.color, 0.5, { thick: 2 });
          wave(p.x, p.y + 4, 2, 24, P.W, 0.4);
          break;
        }
        case 'charge':
          if (!who || !p) break;
          who.castAt = t;
          puffs(p.x, p.y + 6, 8, 44);
          word('CHARGE!', p.x, p.y - 24, P.R);
          break;
        case 'whirl':
          if (!who || !p) break;
          who.castAt = t; who.spinAt = t;
          wave(p.x, p.y + 4, 6, A.WHIRL.range * U, P.Y, 0.3, { thick: 2 });
          wave(p.x, p.y + 4, 2, A.WHIRL.range * U * 0.8, P.W, 0.34);
          for (let i = 0; i < 4; i++) slashes.push({ i: who.i, t: -i * 0.03, spin: i * (TAU / 4) });
          puffs(p.x, p.y + 5, 10, 60);
          word('WHIRL!', p.x, p.y - 26, P.Y);
          if (mine(e[1])) shake = Math.max(shake, 2.5);
          break;
        case 'sprint':
          if (!who || !p) break;
          who.castAt = t;
          puffs(p.x, p.y + 6, 7, 40);
          word('SPRINT!', p.x, p.y - 24, P.M);
          break;
        case 'slip':
          if (!who || !p) break;
          who.castAt = t;
          sparks(p.x, p.y - 6, 8, [P.U, P.W], 50);
          word('DODGE!', p.x, p.y - 24, P.U);
          break;
        case 'net':
          if (!who || !p || !q) break;
          faceTo(who, p, q);
          who.castAt = t;
          beams.push({ x0: p.x, y0: p.y - 12, x1: q.x, y1: q.y, t: 0, life: 0.16, kind: 'leaf', arc: 8 });
          parts.push({ kind: 'burst', x: q.x, y: q.y + 4, z: 0, vx: 0, vy: 0, vz: 0, g: 0, t: -0.15, life: 0.01, colors: [P.b, P.G, P.m], n: 8 });
          word('ROOTED!', q.x, q.y - 24, P.M, { t: -0.12 });
          break;
        case 'rip':
          if (!who || !p) break;
          who.castAt = t;
          wave(p.x, p.y + 4, A.RIP.range * U, 10, P.G, 0.42, { thick: 2, gap: 5 });
          wave(p.x, p.y + 4, A.RIP.range * U * 0.7, 6, P.M, 0.46, { gap: 3 });
          for (let i = 0; i < (calm ? 8 : 18); i++) {
            const a = rnd(0, TAU), r = rnd(0.5, 1) * A.RIP.range * U;
            parts.push({ kind: 'leaf', x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r, z: rnd(2, 8), vx: -Math.cos(a) * r * 2.2, vy: -Math.sin(a) * r * 2.2, vz: 0, g: 0, t: 0, life: 0.42, spin: rnd(0, TAU) });
          }
          word('VINES!', p.x, p.y - 26, P.M);
          break;
        case 'shove':
          if (!who || !p) break;
          who.castAt = t; who.blockAt = t;
          wave(p.x, p.y + 4, 5, A.SHOVE.range * U + 6, P.W, 0.26, { thick: 2 });
          wave(p.x, p.y + 4, 2, A.SHOVE.range * U, P.l, 0.3);
          puffs(p.x, p.y + 5, 9, 70);
          word('BASH!', p.x, p.y - 24, P.w);
          if (mine(e[1])) shake = Math.max(shake, 2.5);
          break;
        case 'wall':
          if (!who || !p) break;
          who.castAt = t;
          word('WALL!', p.x, p.y - 28, P.l);
          break;
        case 'step': {
          if (!who || !p) break;
          who.castAt = t; who.flashAt = t;
          const from = { x: e[2] * U, y: e[3] * U };
          flashAt('warp', from.x, from.y - 4, 0.27);
          flashAt('warp', p.x, p.y - 4, 0.27);
          sparks(from.x, from.y - 6, 8, [P.P, P.p, P.W], 50);
          sparks(p.x, p.y - 6, 8, [P.P, P.W, P.U], 60);
          const n = Math.max(2, Math.round(Math.hypot(p.x - from.x, p.y - from.y) / 6));
          for (let i = 1; i < n; i++) parts.push({ kind: 'bit', x: from.x + ((p.x - from.x) * i) / n, y: from.y + ((p.y - from.y) * i) / n, z: 7, vx: 0, vy: 0, vz: 8, g: 0, t: -i * 0.012, life: 0.3 + i * 0.02, color: i % 2 ? P.P : P.W, size: 1 });
          break;
        }
        case 'bank':
          if (!who || !p) break;
          who.castAt = t;
          word('MIST!', p.x, p.y - 26, P.w);
          break;
        case 'snatch':
          if (!who || !p || !q) break;
          faceTo(who, p, q);
          who.castAt = t; who.gotAt = t; who.handsAt = t + 0.18;
          beams.push({ x0: q.x, y0: q.y - 22, x1: p.x, y1: p.y - 22, t: 0, life: 0.18, kind: 'card', arc: 8 });
          sparks(q.x, q.y - 12, 6, [P.Y, P.W], 50);
          word('SNATCHED!', q.x, q.y - 26, P.Y);
          break;
        case 'sand':
          if (!who || !p) break;
          who.castAt = t;
          wave(p.x, p.y + 4, 4, A.SAND.range * U, P.g, 0.35, { thick: 2 });
          for (let i = 0; i < (calm ? 7 : 16); i++) {
            const a = rnd(0, TAU), r = Math.sqrt(Math.random()) * A.SAND.range * U;
            parts.push({ kind: 'smoke', x: p.x, y: p.y, z: 4, vx: (Math.cos(a) * r) / 0.35, vy: (Math.sin(a) * r) / 0.35, vz: rnd(2, 10), g: 0, t: 0, life: rnd(0.7, 1.2), drag: 0.35, pick: i % 3 });
          }
          word('SMOKE!', p.x, p.y - 26, P.l);
          break;
        default:
      }
    }
    // The player's own strike, shown the moment the button is pressed.
    function swing(i) {
      const a = anim[i];
      if (!a) return;
      a.swingAt = lastT;
      slashes.push({ i, t: 0, miss: true });
    }

    // ---- one picture

    let scene = null;

    function sea(t) {
      const size = 32 * k;
      let pats = seaPats.get(k);
      if (!pats) {
        pats = seaTiles.map((src) => {
          const c = document.createElement('canvas');
          c.width = size; c.height = size;
          const g = c.getContext('2d');
          g.imageSmoothingEnabled = false;
          g.drawImage(src, 0, 0, size, size);
          return ctx.createPattern(c, 'repeat');
        });
        if (seaPats.size > 6) seaPats.clear();
        seaPats.set(k, pats);
      }
      const ox = ((sx(0) % size) + size) % size, oy = ((sy(0) % size) + size) % size;
      ctx.save();
      ctx.translate(ox - size, oy - size);
      ctx.fillStyle = pats[Math.floor(t / 0.42) % 4];
      ctx.fillRect(0, 0, W + size * 2, H + size * 2);
      ctx.restore();
    }
    function land(t) {
      // only the part of the island that is on the screen
      const x0 = clamp(Math.floor(camX - (W / 2 + Math.abs(shx)) / k) - 1, 0, N), y0 = clamp(Math.floor(camY - (H / 2 + Math.abs(shy)) / k) - 1, 0, N);
      const x1 = clamp(Math.ceil(camX + (W / 2 + Math.abs(shx)) / k) + 1, 0, N), y1 = clamp(Math.ceil(camY + (H / 2 + Math.abs(shy)) / k) + 1, 0, N);
      if (x1 <= x0 || y1 <= y0) return;
      ctx.drawImage(ground, x0, y0, x1 - x0, y1 - y0, sx(x0), sy(y0), (x1 - x0) * k, (y1 - y0) * k);
      ctx.drawImage(foam[Math.floor(t / 0.55) % 2], x0, y0, x1 - x0, y1 - y0, sx(x0), sy(y0), (x1 - x0) * k, (y1 - y0) * k);
    }

    // Keeps track of things the server lists (walls, mist, cards on the ground): when each came, and which have just gone.
    function track(map, list, t, key) {
      const now = new Set();
      list.forEach((it) => { const id = key(it); now.add(id); if (!map.has(id)) map.set(id, { born: t, gone: 0, it }); else { const m = map.get(id); m.it = it; m.gone = 0; } });
      for (const [id, m] of map) {
        if (now.has(id)) continue;
        if (!m.gone) m.gone = t;
        else if (t - m.gone > 0.5) map.delete(id);
      }
    }

    function figure(a, fig, t, list) {
      const gx = fig.x * U, gy = fig.y * U;
      if (!seen(gx, gy, 40)) return;
      const gear = X.GEAR[a.hero], body = X.TILES[a.hero];
      const down = !!(fig.flags & F.down), rooted = !!(fig.flags & F.root);
      let alpha = 1;
      if (fig.flags & F.slip) alpha = 0.5;
      if (fig.flags & F.away) alpha = 0.55; // out of the fight for a moment
      if ((fig.flags & F.safe) && !down && Math.floor(t * 13) % 2) alpha *= 0.4;
      const since = t - a.hurtAt;
      const hop = down ? 0 : a.move * Math.abs(Math.sin(a.walk)) * (fig.carry ? 1.7 : 2.6);
      const tilt = down ? 0 : a.move * Math.sin(a.walk) * 0.11;
      let lift = 0, lie = 0;
      if (down) { const u = Math.min(1, since / 0.3); lift = Math.sin(u * Math.PI) * 8; lie = clamp(since / 0.16, 0, 1); }
      else if (t - a.upAt < 0.2) lift = Math.sin(((t - a.upAt) / 0.2) * Math.PI) * 4;
      const cast = t - a.castAt;
      if (cast < 0.22 && !down) lift += Math.sin((cast / 0.22) * Math.PI) * 3;
      const breathe = !down && a.move < 0.3 && Math.sin(t * 2.6 + a.i * 2) > 0.55 ? 1 : 0;
      const jit = rooted && !down ? Math.round(Math.sin(t * 38 + a.i)) * 0.6 : 0;
      const bx = gx + jit + (down ? -a.face * lie * 5 : 0), by = gy + 6 - hop - lift - (down ? lie * 2 : 0);
      const rot = down ? -a.face * lie * (Math.PI / 2) : tilt + (a.spinAt && t - a.spinAt < 0.3 ? ((t - a.spinAt) / 0.3) * TAU : 0);
      const flip = a.face < 0;
      const flash = since < 0.1 || t - a.blockAt < 0.08 || t - a.flashAt < 0.09;

      // where it has just been, when it is charging or sprinting
      if (fig.flags & (F.dash | F.fast | F.slip)) {
        if (t - a.trailAt > 0.035) { a.trailAt = t; a.trail.push({ x: bx, y: by, t }); }
      }
      while (a.trail.length && t - a.trail[0].t > 0.26) a.trail.shift();
      for (const g of a.trail) tile(body, g.x, g.y, 8, 15, rot, flip, (1 - (t - g.t) / 0.26) * 0.38 * alpha, !!(fig.flags & F.dash));

      // the ring it stands in
      stand(a.ring, gx, gy + 11, down && lie >= 1 ? 0.55 : alpha);

      list.push({ y: gy, z: 1, draw: () => {
        const sw = t - a.swingAt;
        if (!down) {
          // what it holds: at rest it leans a little forward, in a strike it sweeps over the head and down
          let ang = a.face * (gear.rest + a.move * Math.sin(a.walk + 1) * 0.1);
          let lunge = 0;
          if (sw < 0.3) {
            const u = sw / 0.3;
            ang = a.face * (u < 0.4 ? -1 + (u / 0.4) * 3.2 : 2.2 - ((u - 0.4) / 0.6) * (2.2 - gear.rest));
            lunge = u < 0.5 ? Math.sin((u / 0.5) * Math.PI) * 2 : 0;
          } else if (cast < 0.32) ang = a.face * (-0.7 + (cast / 0.32) * (0.7 + gear.rest)); // an ability: it is raised
          const hx = bx + a.face * (gear.hand[0] + lunge), hy = by - 8 + gear.hand[1] - breathe;
          tile(body, bx + a.face * lunge, by - breathe, 8, 15, rot, flip, alpha, flash);
          if (gear.shield) { // on the other arm; it is bright while it can stop a blow
            const up = !!(fig.flags & F.block), bump = t - a.blockAt < 0.14 ? 2 : 0;
            const c = t - a.blockAt < 0.09 ? flashPic('shield', a.color) : pic('shield', a.color);
            ctx.save();
            ctx.translate(sx(bx - a.face * (5 + bump)), sy(by - 5 - breathe + (up ? 0 : 1)));
            if (flip) ctx.scale(-1, 1);
            ctx.globalAlpha = alpha * (up ? 1 : 0.4);
            ctx.drawImage(c, -4 * k, -4 * k, c.width * k, c.height * k);
            ctx.restore();
          }
          tile(X.TILES[gear.weapon], hx, hy, 8, gear.long ? 10 : 13, ang, gear.mirror ? !flip : flip, alpha, flash);
        } else {
          tile(body, bx, by, 8, 15, rot, flip, alpha, flash);
        }
        if (rooted) stand(pic('roots'), gx, gy + 9, 1);
        // what it carries, held up over its head
        if (fig.carry && t >= a.handsAt) { // (not while it is still flying to its hands)
          const got = t - Math.max(a.gotAt, a.handsAt);
          const pop = got < 0.25 ? Math.sin((got / 0.25) * Math.PI) * 5 : 0;
          const c = cardPic(fig.carry === 9 ? '' : o.resources[fig.carry - 1], !!(fig.flags & F.sea));
          stand(c, bx, by - 17 - pop + (down ? 6 : 0) - (a.move ? Math.round(Math.sin(a.walk * 2) * 0.6) : 0), alpha);
          if (Math.floor(t * 3 + a.i) % 4 === 0) centre(pic('glint'), bx + 5, by - 27 - pop, 1, 0.9);
        }
        // stars go round the head of whoever is down
        if (down) for (let s2 = 0; s2 < 3; s2++) {
          const ph = t * 5 + (s2 * TAU) / 3;
          centre(pic('star'), bx + a.face * 5 + Math.cos(ph) * 7, by - 12 + Math.sin(ph) * 2.5, 1, 1);
        }
        if ((fig.flags & (F.blind | F.mute)) && !down) centre(pic('smoke' + (Math.floor(t * 3) % 3)), bx, by - 18 + Math.sin(t * 4) * 1, 0.6, 0.92);
        if ((fig.flags & F.slow) && !down && Math.floor(t * 6 + a.i) % 2) dot(bx - 6 + ((t * 20 + a.i * 3) % 12), by - 2 - ((t * 14) % 6), 1, P.U, 0.9);
      } });
    }

    function frame(s) {
      scene = s;
      const t = s.now / 1000, dt = clamp(s.dt, 0, 0.1);
      lastT = t;
      calm = !!s.calm;
      const me = o.me >= 0 ? s.figs[o.me] : null;
      const kFar = Math.max(1, Math.floor(Math.min(W / (w.size * U), H / (w.size * U))));
      // somebody watching sees more of the island than a player does, but not from so far that nothing can be made out
      k = o.watching ? Math.max(1, kFar, Math.round(K * 0.55)) : Math.max(1, Math.round(kFar + (Math.max(K, kFar) - kFar) * clamp(s.cam.z, 0, 1)));
      whole = k <= kFar;
      camX = s.cam.x * U;
      camY = s.cam.y * U;
      if (s.keep && !whole) {
        // something that is never off the screen (my own boat): clear of the clock above it and of the edge below
        const ax = Math.max(0, W / k / 2 - 4 * U), up = Math.max(0, H / k / 2 - underShown * hk / k - 1.5 * U), down = Math.max(0, H / k / 2 - 2.8 * U);
        camX = clamp(camX, s.keep.x * U - ax, s.keep.x * U + ax);
        camY = clamp(camY, s.keep.y * U - down, s.keep.y * U + up);
      }
      camPX = Math.round(camX * k);
      camPY = Math.round(camY * k);
      shake = calm ? 0 : Math.max(0, shake - dt * 22); // (no shaking with animations switched off)
      shx = shake > 0.1 ? Math.round(rnd(-1, 1) * shake * k * 0.5) : 0;
      shy = shake > 0.1 ? Math.round(rnd(-1, 1) * shake * k * 0.5) : 0;
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = 1;

      sea(t);
      land(t);

      // boats ride the swell off every beach
      w.lands.forEach((l, side) => {
        if (!l) return;
        const bx = (w.c.x + Math.cos(l.a) * (w.R + 1.75)) * U, by = (w.c.y + Math.sin(l.a) * (w.R + 1.75)) * U;
        const u = t - stowed[side], dip = u >= 0 && u < 0.5 ? Math.round(Math.sin((u / 0.5) * Math.PI) * 2) : 0; // a card has just landed in it
        if (seen(bx, by, 40)) stand(pic('boat', o.sides[side]), bx, by + 10 + dip + Math.round(Math.sin(t * 1.7 + side * 2) * 1.2));
      });

      // ---- where everybody is, and how they move
      anim.forEach((a, i) => {
        const fig = s.figs[i];
        if (!fig) { a.x = null; return; }
        if (a.x === null) { a.x = fig.x; a.y = fig.y; a.bornAt = t; a.face = fig.x <= hub.x ? 1 : -1; } // it looks to the middle
        const dx = fig.x - a.x, dy = fig.y - a.y, d = Math.hypot(dx, dy);
        const speed = dt > 0 ? d / dt : 0;
        const down = !!(fig.flags & F.down);
        const walking = !down && speed > 0.5 && d < 1.2;
        a.move += ((walking ? 1 : 0) - a.move) * (1 - Math.exp(-dt * 16));
        if (walking) {
          a.walk += d * (Math.PI / 0.62);
          if (Math.abs(dx) > 0.004 && Math.abs(dx) / dt > 0.7) a.face = dx > 0 ? 1 : -1;
          // dust from under the feet
          if (t - a.dustAt > (fig.flags & (F.fast | F.dash) ? 0.07 : 0.24)) {
            a.dustAt = t;
            if (seen(fig.x * U, fig.y * U, 30)) puffs(fig.x * U - (dx / (d || 1)) * 3, fig.y * U + 8, 1, 10, { life: 0.32 });
          }
        }
        if (down && !a.down) { if (t - a.hurtAt > 0.4) a.hurtAt = t; }
        if (!down && a.down) a.upAt = t;
        a.down = down;
        // out of hearts, it is gone from where it fell, and back where it landed
        if ((fig.flags & F.away) && d > 3) { puffs(a.x * U, a.y * U + 6, 8, 40); wave(fig.x * U, fig.y * U + 4, 3, 20, P.U, 0.45); a.hurtAt = t - 1; }
        a.x = fig.x; a.y = fig.y;
      });

      // ---- marks on the ground
      track(things.walls, s.walls, t, (o2) => o2[0] + ',' + o2[1]);
      track(things.clouds, s.clouds, t, (o2) => o2[0] + ',' + o2[1]);
      track(things.cards, s.cards, t, (o2) => o2[0] + ',' + o2[1]);
      // the mist lies on the ground as a ring, so that its edge is plain
      for (const m of things.clouds.values()) {
        if (m.gone) continue;
        ringAt(m.it[0] * U, m.it[1] * U, A.BANK.r * U, o.mySide >= 0 && m.it[2] !== o.mySide ? P.P : P.w, 0.55, 4);
      }
      // a store that is being emptied
      const busy = new Set();
      s.figs.forEach((fig) => { if (fig && fig.store >= 0 && fig.grab > 0) busy.add(fig.store); });
      w.stores.forEach((st, i) => {
        if (busy.has(i)) ringAt(st.x * U, st.y * U, A.STORE * U + 1 + Math.round(Math.sin(t * 10)), P.Y, 0.9, 3, 1);
      });
      // an attack on the buildings: a ring round each that still stands, which shakes while somebody is at it
      const done = (j) => !!(s.marks && s.marks[j]);
      const atWall = new Set();
      s.figs.forEach((fig) => { if (fig && fig.store >= A.MARK && fig.grab > 0) atWall.add(fig.store - A.MARK); });
      marks.forEach((hi, j) => {
        const hh = w.huts[hi];
        if (!hh || done(j) || s.over) return;
        const r = (hh.r + A.BODY + A.BREAK.near) * U;
        if (atWall.has(hi)) ringAt(hh.x * U, hh.y * U, r + Math.round(Math.sin(t * 12)), P.R, 0.95, 3, 2);
        else {
          // (bold enough to be found at a glance)
          ringAt(hh.x * U, hh.y * U, r, o.mySide >= 0 && o.mySide === o.lead ? P.Y : P.W, Math.floor(t * 2.5) % 2 ? 0.95 : 0.65, 3, 2);
        }
      });
      // how far a rock flies from my own boat
      (s.boats || []).forEach((b, i) => { if (fleet[i] && fleet[i].mine && b.rocks > 0 && !s.over) ringAt(b.x * U, b.y * U, A.ROCK.range * U, P.W, 0.22, 7, 1); });
      // a rock is held back for somebody: the ring round them is how far off it may land, and it closes in
      (s.boats || []).forEach((b, i) => {
        const fig = b.at >= 0 ? s.figs[b.at] : null;
        if (!fig || s.over) return;
        ringAt(fig.x * U, fig.y * U, Math.round(A.spreadOf((b.aim / 100) * A.ROCK.aim) * U), fleet[i] ? fleet[i].color : P.W, 0.9, 3, 1);
      });
      // and where one that is in the air comes down
      const aloft = new Set();
      for (const r of s.rocks || []) {
        const key = r[0] + ',' + r[1];
        aloft.add(key);
        if (!flying.has(key)) flying.set(key, { t0: t, left: r[4] / 1000, T: Math.max(0.05, r[5] / 1000), x: r[0] * U, y: r[1] * U, fx: r[2] * U, fy: r[3] * U });
        const m = flying.get(key), u = clamp(1 - (m.left - (t - m.t0)) / m.T, 0, 1);
        ringAt(m.x, m.y, A.ROCK.r * U, P.k, 0.35 + 0.4 * u, 2, 1);
        ctx.fillStyle = 'rgba(20,12,24,' + (0.18 + 0.3 * u).toFixed(2) + ')';
        const sw = Math.round(2 + 4 * u);
        ctx.fillRect(sx(m.x - sw), sy(m.y), sw * 2 * k, 2 * k);
      }
      for (const key of flying.keys()) if (!aloft.has(key)) flying.delete(key);
      // what the sea has brought: a ring where a wreck lies (or is about to), and what it is
      const shut = s.shutIn !== undefined && s.shutIn <= 0; // the stores are shut
      (s.wrecks || []).forEach((x, i) => {
        if (!x[2] && x[4] > DRIFT) return;
        const ax = x[0] * U, ay = x[1] * U;
        if (!seen(ax, ay, 70)) return;
        if (!x[2]) ringAt(ax, ay, A.STORE * U + 3, P.U, Math.floor(t * 4) % 2 ? 0.75 : 0.3, 4, 1); // here it will come ashore
        else if (busy.has(NS + i)) ringAt(ax, ay, A.STORE * U + 1 + Math.round(Math.sin(t * 10)), P.Y, 0.9, 3, 1);
        else if (x[3]) ringAt(ax, ay, A.STORE * U + 2 + Math.round(Math.sin(t * 4) * 1.5), P.U, 0.75, 3, 1);
        const c = textPic('WRECK', x[2] && !x[3] ? P.g : P.U, P.k);
        if (c) centre(c, ax, ay + 16, 1, x[2] && !x[3] ? 0.6 : 1);
      });
      // what is in each store is painted on its mat; whoever the village belongs to also sees how many cards are left
      const poolOf = (v) => (s.pools && s.pools[v]) || null;
      const spent = (v) => !!(s.vil && s.vil[v] && s.vil[v][3] >= s.vil[v][2]); // all that may go from this village has gone
      w.stores.forEach((st, i) => {
        const ax = Math.round(st.x * U), ay = Math.round(st.y * U);
        if (!seen(ax, ay, 40)) return;
        const pool = poolOf(st.v), r = i % 5;
        const empty = (pool && !pool[r]) || shut || (many && spent(st.v));
        const n = pool ? textPic(String(pool[r]), empty ? P.g : P.W, P.k) : null;
        const c = signPic(o.resources[r]);
        const x0 = ax - (n ? (c.width + 1 + n.width) / 2 : c.width / 2);
        ctx.globalAlpha = empty ? 0.45 : 1;
        ctx.drawImage(c, sx(x0), sy(ay + 3), c.width * k, c.height * k);
        if (n) ctx.drawImage(n, sx(x0 + c.width + 1), sy(ay + 5), n.width * k, n.height * k);
        ctx.globalAlpha = 1;
      });
      // how far my own strike reaches
      if (me && s.me && !s.over && !(me.flags & F.down)) ringAt(me.x * U, me.y * U, s.me.reach * U, s.me.ready ? P.Y : P.w, s.me.ready ? 0.75 : 0.28, 3);
      // waves that spread
      for (let i = waves.length - 1; i >= 0; i--) {
        const v = waves[i];
        v.t += dt;
        if (v.t >= v.life) { waves.splice(i, 1); continue; }
        const u = v.t / v.life, e = 1 - (1 - u) * (1 - u);
        ringAt(v.x, v.y, v.r0 + (v.r1 - v.r0) * e, v.color, 1 - u * u, v.gap || 0, v.thick || 1);
      }
      // the names of the beaches, written on the sand
      w.lands.forEach((l, side) => {
        if (!l) return;
        const c = textPic(side === o.mySide ? 'YOUR BEACH' : o.sideNames[side], side === o.mySide ? P.Y : P.W, P.k);
        if (c && seen(l.x * U, l.y * U, 60)) centre(c, l.x * U, l.y * U + 2, 1, side === o.mySide ? 1 : 0.8);
        // and when I carry a card, arrows that say: here
        if (side === o.mySide && me && me.carry && !s.over) {
          const bob = Math.round(Math.abs(Math.sin(t * 6)) * 3);
          centre(pic('mine'), l.x * U, l.y * U - 9 - bob, 2, 1);
        }
      });

      // whose each village is, written in the middle of it (where there are several)
      if (many) w.villages.forEach((v, i) => {
        const own = vils[i] || {}, home = i === o.home, ours = !home && o.mySide >= 0 && own.side === o.mySide;
        if (!seen(v.x * U, v.y * U, 60) || (home && me && me.carry && !s.over)) return;
        const c = textPic(home ? 'YOURS' : String(own.name || '').toUpperCase().slice(0, 10), home ? P.Y : P.W, P.k);
        if (c) centre(c, v.x * U, v.y * U + 2, 1, home || ours ? 1 : 0.85);
      });
      // whoever lives in a village brings a card to the middle of it
      if (me && o.home >= 0 && me.carry && !s.over) {
        const hv = w.villages[o.home] || w.village;
        const vx = hv.x * U, vy = hv.y * U, bob = Math.round(Math.abs(Math.sin(t * 6)) * 3);
        ringAt(vx, vy, A.DROP * U, P.Y, 0.85, 3, 1);
        centre(pic('mine'), vx, vy - 9 - bob, 2, 1);
      }

      // ---- everything that stands, from the back of the island to the front
      const list = [];
      for (const d of isl.decor) {
        const ax = Math.round(d.x * U), ay = Math.round(d.y * U);
        if (seen(ax, ay, 40)) list.push({ y: ay, z: 0, draw: () => stand(pic(d.kind), ax, ay + (d.kind === 'bush' || d.kind === 'rock' ? 4 : 2)) });
      }
      w.huts.forEach((hh, hi) => {
        const ax = Math.round(hh.x * U), ay = Math.round(hh.y * U);
        if (!seen(ax, ay, 50)) return;
        const c = pic('hut', (vils[hh.v || 0] || {}).color), base = ay + Math.round(hh.r * U * 0.62);
        const j = marks.indexOf(hi);
        if (j >= 0 && done(j)) {
          // broken: its walls stand, its roof lies about, and it smokes
          const cut = Math.round(c.height * 0.55), left = c.height - cut;
          if (!calm && t - smokeAt[j] > 0.28) { smokeAt[j] = t; parts.push({ kind: 'smoke', x: ax + rnd(-6, 6), y: base - left, z: 0, vx: rnd(-3, 3), vy: 0, vz: rnd(9, 16), g: 0, t: 0, life: rnd(0.8, 1.3), pick: Math.floor(rnd(0, 3)) }); }
          list.push({ y: ay + hh.r * U * 0.5, z: 0, draw: () => {
            ctx.drawImage(c, 0, cut, c.width, left, sx(ax) - Math.round((c.width * k) / 2), sy(base - left), c.width * k, left * k);
            centre(pic('plank'), ax - 7, base - left - 1, 1, 1, -0.35);
            centre(pic('plank'), ax + 6, base - left + 1, 1, 1, 0.5);
            stand(pic('plank'), ax + 13, base + 2);
          } });
          return;
        }
        const shakeX = atWall.has(hi) ? Math.round(Math.sin(t * 40)) : 0; // somebody is at its wall
        list.push({ y: ay + hh.r * U * 0.5, z: 0, draw: () => stand(c, ax + shakeX, base) });
        if (j >= 0 && !s.over) {
          // one that may be broken: a mark bobs above its roof
          const bob = calm ? 0 : Math.round(Math.abs(Math.sin(t * 3.4 + j)) * 2);
          list.push({ y: ay + hh.r * U * 0.5 + 0.5, z: 0, draw: () => centre(pic('mine'), ax, base - c.height - 4 - bob, 2, 1) });
        }
      });
      // the boats of whoever looks on
      (s.boats || []).forEach((b, i) => {
        const a = fleet[i];
        if (!a) return;
        const ax = b.x * U, ay = b.y * U;
        if (!seen(ax, ay, 50)) return;
        const kick = t - a.threwAt < 0.18 ? 2 : 0; // it rocks as the stone leaves it
        list.push({ y: ay + 10, z: 0, draw: () => stand(pic('boat', a.color), ax, ay + 10 + kick + Math.round(Math.sin(t * 1.7 + i * 2.3) * 1.2)) });
      });
      w.lands.forEach((l, side) => {
        if (!l) return;
        for (const e of [-1, 1]) {
          const a = l.a + e * (l.half - 0.07), r = w.R - A.BEACH + 0.35;
          const ax = Math.round((w.c.x + Math.cos(a) * r) * U), ay = Math.round((w.c.y + Math.sin(a) * r) * U);
          if (seen(ax, ay, 30)) list.push({ y: ay, z: 0, draw: () => stand(pic('flag' + (Math.floor(t * 3.2 + side + e) % 2), o.sides[side]), ax + 4, ay + 1) });
        }
      });
      w.stores.forEach((st, i) => {
        const ax = Math.round(st.x * U), ay = Math.round(st.y * U);
        if (!seen(ax, ay, 40)) return;
        const pool = poolOf(st.v), empty = !!pool && !pool[i % 5];
        const open = !shut && (busy.has(i) || t - stores[i].open < 0.7 || empty);
        const shakeX = busy.has(i) && !shut ? Math.round(Math.sin(t * 40)) : 0;
        list.push({ y: ay - 3, z: 0, draw: () => {
          tile(open ? (empty || t - stores[i].open < 0.7 ? X.TILES.chestOpen : X.TILES.chestAjar) : X.TILES.chest, ax + shakeX, ay + 1, 8, 15);
          if (shut) { // a lock on it, which drops into place
            const u = shutSince === null ? 1 : clamp((t - shutSince - (i % 5) * 0.05) / 0.18, 0, 1);
            if (u > 0) centre(pic('lock'), ax, ay - 6 - Math.round((1 - u) * 8), 1, 1);
          }
        } });
      });
      // a wreck drifts in, and then lies on the shore with a chest in it
      (s.wrecks || []).forEach((x, i) => {
        const ashore = !!x[2];
        if (!ashore && x[4] > DRIFT) return;
        if (ashore && wrecked[i] === undefined) wrecked[i] = t;
        const far = ashore ? 0 : (x[4] / DRIFT) * (A.RIM + 2.4);
        const ax = Math.round((x[0] + Math.cos(x[5]) * far) * U), ay = Math.round((x[1] + Math.sin(x[5]) * far) * U);
        if (!seen(ax, ay, 70)) return;
        const c = pic('wreck');
        if (!ashore) {
          // at sea it rides low in the water, and rocks
          const bob = Math.round(Math.sin(t * 2.2 + i) * 1.5), hh = c.height - 5;
          list.push({ y: ay, z: 0, draw: () => {
            ctx.drawImage(c, 0, 0, c.width, hh, sx(ax - c.width / 2), sy(ay + 5 + bob - hh), c.width * k, hh * k);
            tile(X.TILES.chest, ax, ay + 2 + bob, 8, 15);
            ctx.globalAlpha = 0.9;
            ctx.fillStyle = P.W;
            ctx.fillRect(sx(ax - 18 + (Math.floor(t * 3) % 2)), sy(ay + 4 + bob), 35 * k, k);
            ctx.fillStyle = X.SEA.glint;
            ctx.fillRect(sx(ax - 15 - (Math.floor(t * 3) % 2)), sy(ay + 5 + bob), 29 * k, k);
            ctx.globalAlpha = 1;
          } });
          return;
        }
        const taking = busy.has(NS + i), empty = !x[3];
        const thud = wrecked[i] !== undefined && t - wrecked[i] < 0.25 ? Math.round(Math.sin(((t - wrecked[i]) / 0.25) * Math.PI) * 3) : 0; // it is thrown up the sand
        list.push({ y: ay - 7, z: 0, draw: () => {
          stand(c, ax, ay + 5 - thud);
          stand(pic('plank'), ax - 21, ay + 9);
          centre(pic('plank'), ax + 22, ay + 5, 1, 1, 0.5);
        } });
        list.push({ y: ay - 3, z: 0, draw: () => {
          tile(empty ? X.TILES.chestOpen : taking ? X.TILES.chestAjar : X.TILES.chest, ax + (taking ? Math.round(Math.sin(t * 40)) : 0), ay + 1 - thud, 8, 15);
          if (!empty && Math.floor(t * 2.5 + i) % 3 === 0) centre(pic('glint'), ax + 5, ay - 13, 1, 0.9);
        } });
      });
      for (const m of things.walls.values()) {
        const ax = Math.round(m.it[0] * U), ay = Math.round(m.it[1] * U);
        if (!m.seen) { m.seen = true; if (t - m.born < 0.1) { puffs(ax, ay + 12, 12, 70); shake = Math.max(shake, 1.5); } }
        if (m.gone) { if (!m.fell) { m.fell = true; sparks(ax, ay - 6, 14, [P.l, P.g, P.e], 70); puffs(ax, ay + 8, 8, 50); } continue; }
        const rise = clamp((t - m.born) / 0.16, 0, 1), over = rise < 1 ? 0 : Math.max(0, 1 - (t - m.born - 0.16) / 0.1) * 2;
        const c = pic('tower');
        list.push({ y: ay + 12, z: 0, draw: () => {
          const hh = Math.round(c.height * k * rise), ww = c.width * k;
          ctx.drawImage(c, 0, 0, c.width, c.height * rise || 1, sx(ax) - Math.round(ww / 2), sy(ay + 16 - over) - hh, ww, hh);
        } });
      }
      for (const m of things.cards.values()) {
        if (m.gone) continue;
        const ax = m.it[0] * U, ay = m.it[1] * U;
        if (!seen(ax, ay, 30)) continue;
        const age = t - m.born, fall = age < 0.3 ? Math.sin((age / 0.3) * Math.PI) * 9 : 0, bob = Math.round(Math.sin(t * 3.4 + ax) * 1.2);
        const c = cardPic(m.it[2] === 9 ? '' : o.resources[m.it[2] - 1], !!m.it[3]);
        ctx.fillStyle = 'rgba(20,12,24,.3)';
        ctx.fillRect(sx(ax - 4), sy(ay + 5), 8 * k, 2 * k);
        list.push({ y: ay, z: 0, draw: () => {
          stand(c, ax, ay + 4 - 3 - fall - bob);
          if (Math.floor(t * 2.5 + ax) % 3 === 0) centre(pic('spark'), ax + 4, ay - 10 - bob, 1, 0.9);
        } });
      }
      anim.forEach((a, i) => { if (s.figs[i]) figure(a, s.figs[i], t, list); });
      list.sort((p, q) => p.y - q.y || p.z - q.z);
      for (const it of list) it.draw();

      // ---- what hangs in the air
      for (const m of things.clouds.values()) {
        const ax = m.it[0] * U, ay = m.it[1] * U;
        if (!m.seen) { m.seen = true; if (t - m.born < 0.1) puffs(ax, ay, 14, 90, { life: 0.5 }); }
        const inn = clamp((t - m.born) / 0.3, 0, 1), out = m.gone ? clamp(1 - (t - m.gone) / 0.45, 0, 1) : 1;
        const foe = o.mySide >= 0 && m.it[2] !== o.mySide;
        const n = calm ? 9 : 15, R = A.BANK.r * U - 9;
        for (let i = 0; i < n; i++) {
          const a = i * 2.4 + 0.5, r = Math.sqrt((i + 0.5) / n) * R * (0.6 + 0.4 * inn);
          const px = ax + Math.cos(a) * r + Math.sin(t * 0.8 + i * 1.7) * 3, py = ay + Math.sin(a) * r * 0.92 + Math.cos(t * 0.6 + i * 2.3) * 2;
          centre(pic('mist' + (i % 3)), px, py, 1, (foe ? 0.74 : 0.5) * inn * out);
        }
      }
      for (let i = slashes.length - 1; i >= 0; i--) {
        const v = slashes[i];
        v.t += dt;
        if (v.t >= 0.21) { slashes.splice(i, 1); continue; }
        if (v.t < 0) continue;
        const a = anim[v.i], fig = s.figs[v.i];
        if (!a || !fig) continue;
        const whirl = v.spin !== undefined;
        const c = pic('slash' + (whirl ? 1 : v.t < 0.06 ? 0 : v.t < 0.13 ? 1 : 2));
        ctx.save();
        ctx.translate(sx(fig.x * U), sy(fig.y * U - 3));
        if (whirl) ctx.rotate(v.spin + v.t * 15);
        else if (a.face < 0) ctx.scale(-1, 1);
        ctx.globalAlpha = whirl ? 1 - v.t / 0.21 : v.miss ? 0.8 : 1;
        // the middle of the sweep is the figure; a whirl reaches further out
        ctx.drawImage(c, Math.round((whirl ? 12 : 3) * k), Math.round(-14.5 * k), c.width * k, c.height * k);
        ctx.restore();
        ctx.globalAlpha = 1;
      }
      for (const m of flying.values()) {
        const u = clamp(1 - (m.left - (t - m.t0)) / m.T, 0, 1);
        const x = m.fx + (m.x - m.fx) * u, y = m.fy + (m.y - m.fy) * u - Math.sin(u * Math.PI) * (14 + m.T * 22);
        centre(pic('stone'), x, y - 6, 1, 1, u * 11);
      }
      for (let i = beams.length - 1; i >= 0; i--) {
        const v = beams[i];
        v.t += dt;
        if (v.t >= v.life) { beams.splice(i, 1); if (v.done) v.done(); continue; }
        if (v.i !== undefined && s.figs[v.i]) { v.x1 = s.figs[v.i].x * U; v.y1 = s.figs[v.i].y * U - 22; } // it follows whoever it flies to
        const u = v.t / v.life, x = v.x0 + (v.x1 - v.x0) * u, y = v.y0 + (v.y1 - v.y0) * u - Math.sin(u * Math.PI) * (v.arc || 8);
        if (v.kind === 'card') {
          centre(pic(v.sea ? 'cardSeaBack' : 'cardBack'), x, y, 1, 1, u * 7);
          if (!calm && Math.random() < 0.6) parts.push({ kind: 'bit', x, y: y + 2, z: 0, vx: rnd(-6, 6), vy: rnd(-6, 6), vz: 0, g: 0, t: 0, life: 0.28, color: Math.random() < 0.5 ? P.Y : P.W, size: 1 });
        } else {
          centre(pic('leaf'), x, y, 1, 1, u * 10);
          dot(x - (v.x1 - v.x0) * 0.08, y + 1, 1, P.M, 0.8);
          dot(x - (v.x1 - v.x0) * 0.16, y + 2, 1, P.G, 0.6);
        }
      }
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.t += dt;
        if (p.t >= p.life) {
          parts.splice(i, 1);
          if (p.kind === 'burst') sparks(p.x, p.y, p.n, p.colors, 55); // (something that lands a moment after it is thrown)
          continue;
        }
        if (p.t < 0) continue;
        if (p.drag) { const f = Math.exp(-dt / p.drag * 3); p.vx *= f; p.vy *= f; }
        p.x += p.vx * dt; p.y += p.vy * dt; p.vz -= p.g * dt; p.z += p.vz * dt;
        if (p.z < 0 && p.g) { p.z = 0; p.vz *= -0.45; p.vx *= 0.6; p.vy *= 0.6; }
        const u = p.t / p.life;
        if (p.kind === 'dust') centre(pic(u < 0.35 ? 'dust0' : u < 0.7 ? 'dust1' : 'dust2'), p.x, p.y - p.z, 1, 0.85 * (1 - u * 0.5));
        else if (p.kind === 'bit') dot(p.x, p.y - p.z, p.size, p.color, u > 0.7 ? 1 - (u - 0.7) / 0.3 : 1);
        else if (p.kind === 'pow') centre(pic('pow'), p.x, p.y, u < 0.45 ? 1 : 2, u < 0.45 ? 1 : 0.4 * (1 - (u - 0.45) / 0.55) + 0.1);
        else if (p.kind === 'ting') centre(pic('ting'), p.x, p.y, u < 0.5 ? 2 : 1, u > 0.6 ? 0.6 : 1);
        else if (p.kind === 'warp') centre(pic(u < 0.34 ? 'warp0' : u < 0.67 ? 'warp1' : 'warp2'), p.x, p.y, 1, 1);
        else if (p.kind === 'leaf') centre(pic('leaf'), p.x, p.y - p.z, 1, 1 - u * u, p.spin + p.t * 9);
        else if (p.kind === 'smoke') centre(pic('smoke' + p.pick), p.x, p.y - p.z, 1, 0.62 * (1 - u));
        else if (p.kind === 'heart') centre(pic(u < 0.25 ? 'pip' : 'pipOff'), p.x, p.y, u < 0.25 ? 2 : 1, 1 - u * u);
      }
      // gulls cross the island now and then, and their shadows with them
      if (!calm) {
        gullIn -= dt;
        if (gullIn <= 0 && !gulls.length) {
          gullIn = rnd(6, 12);
          const dir = Math.random() < 0.5 ? 1 : -1, y0 = camY + rnd(-0.32, 0.2) * (H / k);
          for (let j = Math.random() < 0.4 ? 2 : 1; j > 0; j--) gulls.push({ x: camX - dir * (W / k / 2 + 14 + j * 13), y: y0 + j * 8, vx: dir * rnd(40, 52), vy: rnd(-5, 5), ph: rnd(0, 6) });
        }
      }
      for (let i = gulls.length - 1; i >= 0; i--) {
        const g = gulls[i];
        g.x += g.vx * dt; g.y += g.vy * dt;
        if (Math.abs(g.x - camX) > W / k / 2 + 70) { gulls.splice(i, 1); continue; }
        ctx.fillStyle = 'rgba(20,12,24,.16)';
        ctx.fillRect(sx(g.x - 3), sy(g.y + 24), 6 * k, 2 * k);
        centre(pic('gull' + (Math.floor(t * 5 + g.ph) % 2)), g.x, g.y + Math.round(Math.sin(t * 2 + g.ph) * 1.5), 1, 1);
      }
      if (parts.length > 400) parts.splice(0, parts.length - 400);

      // ---- what is written over the island
      const lk = Math.max(k, hk); // names are never smaller than the rest of the writing
      const plateAt = (c, ax, ay, fill, alpha = 1, edge = P.k) => { // a line of writing on a little plate, its middle top at (ax, ay)
        const ww = (c.width + 2) * lk, hh = (c.height + 2) * lk, x = sx(ax) - Math.round(ww / 2), y = sy(ay);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = edge;
        ctx.fillRect(x - lk, y, ww + 2 * lk, hh);
        ctx.fillRect(x, y - lk, ww, hh + 2 * lk);
        ctx.fillStyle = fill;
        ctx.fillRect(x, y, ww, hh);
        ctx.drawImage(c, x + lk, y + lk, c.width * lk, c.height * lk);
        ctx.globalAlpha = 1;
      };
      anim.forEach((a, i) => {
        const fig = s.figs[i];
        if (!fig) return;
        const ax = fig.x * U, ay = fig.y * U;
        if (!seen(ax, ay, 40)) return;
        const isMe = i === o.me;
        const name = isMe ? 'YOU' : a.name;
        const ink = isMe ? P.k : a.ink;
        const c = textPic(name, ink, null);
        // the hits it can still take, under its name (and, while it is out of the fight, for how long)
        if (fig.hearts !== undefined) {
          const y0 = sy(ay + 13) + ((c ? c.height : 6) + 4) * lk;
          if (fig.flags & F.away) {
            const n = textPic(String(Math.max(1, Math.ceil((fig.away || 0) / 10))), P.W, P.k);
            const m = isMe ? 2 : 1;
            if (n) ctx.drawImage(n, sx(ax) - Math.round((n.width * lk * m) / 2), sy(ay - 14) - n.height * lk * m, n.width * lk * m, n.height * lk * m);
          } else {
            // (a trained figure may have a heart more; and after the hearts, a star for each thing it has learned)
            const n = a.maxHearts || s.hearts || fig.hearts, stars = a.stars || 0, hp = pic('pip'), ho = pic('pipOff'), st = pic('starPip'), ww = hp.width * lk;
            const all = n + stars, gap = stars ? 2 * lk : 0;
            const x0 = sx(ax) - Math.round((all * ww + (all - 1) * lk + gap) / 2);
            for (let j = 0; j < n; j++) ctx.drawImage(j < fig.hearts ? hp : ho, x0 + j * (ww + lk), y0, ww, hp.height * lk);
            for (let j = 0; j < stars; j++) ctx.drawImage(st, x0 + (n + j) * (ww + lk) + gap, y0, ww, st.height * lk);
          }
        }
        if (c) plateAt(c, ax, ay + 13, isMe ? P.Y : a.color, fig.flags & F.slip ? 0.5 : 1, a.ally ? P.M : P.k);
        else {
          ctx.font = '700 ' + Math.round(6.5 * lk) + 'px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.lineWidth = lk * 1.6;
          ctx.strokeStyle = P.k;
          ctx.strokeText(name, sx(ax), sy(ay + 13));
          ctx.fillStyle = a.color;
          ctx.fillText(name, sx(ax), sy(ay + 13));
        }
        // taking a card out of a store: how far along
        if (fig.grab > 0 && !(fig.flags & F.down)) {
          const x = sx(ax - 8), y = sy(ay - 16 - (fig.carry ? 14 : 0));
          ctx.fillStyle = P.k; ctx.fillRect(x, y, 16 * k, 4 * k);
          ctx.fillStyle = P.n; ctx.fillRect(x + k, y + k, 14 * k, 2 * k);
          ctx.fillStyle = P.Y; ctx.fillRect(x + k, y + k, Math.round((14 * fig.grab) / 100) * k, 2 * k);
        }
        if (isMe && !s.over && !fig.carry) {
          const bob = Math.round(Math.abs(Math.sin(t * 4.2)) * 2);
          centre(pic('mine'), ax, ay - 14 - bob - (fig.grab > 0 ? 6 : 0), 1, 1);
        }
      });
      (s.boats || []).forEach((b, i) => {
        const a = fleet[i];
        if (!a) return;
        const ax = b.x * U, ay = b.y * U;
        if (!seen(ax, ay, 40)) return;
        const c = textPic(a.mine ? 'YOU' : a.name, a.mine ? P.k : a.ink, null);
        if (c) plateAt(c, ax, ay + 13, a.mine ? P.Y : a.color);
        // the rocks it has left, under its name
        if (a.rocks !== null && b.rocks < a.rocks) a.lostAt = t;
        a.rocks = b.rocks;
        const n = Math.max(b.rocks, a.most = Math.max(a.most || 0, b.rocks)), on = pic('stonePip'), off = pic('stoneOff'), ww = on.width * lk;
        const x0 = sx(ax) - Math.round((n * ww + (n - 1) * lk) / 2), y0 = sy(ay + 13) + ((c ? c.height : 6) + 4) * lk;
        for (let q = 0; q < n; q++) ctx.drawImage(q < b.rocks ? on : off, x0 + q * (ww + lk), y0, ww, on.height * lk);
        if (a.mine && !s.over) centre(pic('mine'), ax, ay - 22 - Math.round(Math.abs(Math.sin(t * 4.2)) * 2), 1, 1);
      });
      for (let i = pops.length - 1; i >= 0; i--) {
        const p = pops[i];
        p.t += dt;
        if (p.t >= p.life) { pops.splice(i, 1); continue; }
        if (p.t < 0) continue;
        const c = textPic(p.s, p.ink, null), d = textPic(p.s, P.k, null);
        if (!c) continue;
        const u = p.t / p.life, e = 1 - (1 - u) * (1 - u);
        const m = (p.big ? 2 : 1) * (p.t < 0.08 ? 2 : 1); // it pops, then rises
        const ww = c.width * lk * m, hh = c.height * lk * m;
        ctx.globalAlpha = u > 0.72 ? 1 - (u - 0.72) / 0.28 : 1;
        edged(c, d, sx(p.x) - Math.round(ww / 2), sy(p.y - p.rise * e) - Math.round(hh / 2), ww, hh, lk);
        ctx.globalAlpha = 1;
      }

      fog(s, t);
      hud(s, t, dt);
    }

    // The fog: it lies over everything but what is near me and mine. It is drawn row by row, each
    // with a gap where somebody of my side stands, so that its edge keeps to the island's pixels.
    function fog(s, t) {
      if (s.fogIn === undefined || s.fogIn > 0) { fogSince = null; return; }
      if (fogSince === null) fogSince = s.fogIn < -1500 ? t - 9 : t; // (a screen that comes to it late finds it there already)
      const age = t - fogSince;
      const roll = calm ? 1 : clamp(age / 1.6, 0, 1), closed = 1 - (1 - roll) * (1 - roll);
      let pats = fogPats.get(k);
      if (!pats) {
        pats = [false, true].map((thin) => {
          const src = canvasOf(X.fogTile(thin)), c = document.createElement('canvas');
          c.width = src.width * k; c.height = src.height * k;
          const g = c.getContext('2d');
          g.imageSmoothingEnabled = false;
          g.drawImage(src, 0, 0, c.width, c.height);
          return ctx.createPattern(c, 'repeat');
        });
        if (fogPats.size > 6) fogPats.clear();
        fogPats.set(k, pats);
      }
      const size = 64 * k, drift = calm ? 0 : Math.round(t * 2.5) * k; // it drifts slowly over the island
      const ox = (((sx(0) + drift) % size) + size) % size, oy = ((sy(0) % size) + size) % size;
      const X0 = size - ox, Y0 = size - oy; // the corner of the screen, once the pattern has been put in its place
      // Who sees: everybody of my side. Whoever only watches sees through all of it, dimly.
      const eyes = o.watching ? [] : s.figs.map((fig, i) => (fig && anim[i].side === o.mySide ? { x: sx(fig.x * U), y: sy(fig.y * U - 4) } : null)).filter(Boolean);
      const near = A.FOG.see * U * k, r = near + (Math.hypot(W, H) - near) * (1 - closed), step = 2 * k, band = 12 * k;
      const clear = (y, rad) => { // the stretches of this row that are clear, from left to right
        const out = [];
        for (const e of eyes) {
          const dy = Math.abs(y + step / 2 - e.y);
          if (dy >= rad) continue;
          const half = Math.floor(Math.sqrt(rad * rad - dy * dy) / step) * step;
          out.push([e.x - half, e.x + half]);
        }
        return out.sort((a, b) => a[0] - b[0]);
      };
      const fill = (y, gaps) => {
        let x = 0;
        for (const [a, b] of gaps) {
          if (a > x) ctx.fillRect(X0 + x, Y0 + y, Math.min(a, W) - x, step);
          x = Math.max(x, b);
          if (x >= W) return;
        }
        ctx.fillRect(X0 + x, Y0 + y, W - x, step);
      };
      ctx.save();
      ctx.translate(ox - size, oy - size);
      ctx.globalAlpha = (o.watching ? 0.32 : 0.9) * clamp(age / 0.5, 0, 1);
      for (let y = 0; y < H; y += step) {
        ctx.fillStyle = pats[1]; // thin where it begins
        fill(y, clear(y, r - band));
        ctx.fillStyle = pats[0];
        fill(y, clear(y, r));
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    // ---- over it all: the clock, the loot, the small map and what to do

    const hx = (v) => Math.round(v * hk);
    function panel(x, y, ww, hh, alpha = 0.86) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = P.n;
      ctx.fillRect(hx(x), hx(y), hx(ww), hx(hh));
      ctx.globalAlpha = 1;
      ctx.fillStyle = P.k;
      ctx.fillRect(hx(x), hx(y) - hk, hx(ww), hk);
      ctx.fillRect(hx(x), hx(y + hh), hx(ww), hk);
      ctx.fillRect(hx(x) - hk, hx(y), hk, hx(hh));
      ctx.fillRect(hx(x + ww), hx(y), hk, hx(hh));
      ctx.fillStyle = P.e;
      ctx.fillRect(hx(x), hx(y), hx(ww), hk);
    }
    // Writing at (x, y) in the units of the HUD, `m` times the size of the font. Returns how wide it is.
    function write(str, x, y, ink, m = 1, line = P.k, alpha = 1) {
      const c = textPic(str, ink, line);
      if (!c) {
        ctx.font = '700 ' + Math.round(6.5 * hk * m) + 'px system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.globalAlpha = alpha;
        ctx.fillStyle = ink;
        ctx.fillText(str, hx(x), hx(y));
        ctx.globalAlpha = 1;
        return ctx.measureText(str).width / hk;
      }
      const off = line ? 1 : 0;
      if (alpha !== 1) ctx.globalAlpha = alpha;
      ctx.drawImage(c, hx(x - off * m), hx(y - off * m), c.width * hk * m, c.height * hk * m);
      if (alpha !== 1) ctx.globalAlpha = 1;
      return (c.width - off * 2) * m;
    }
    // Big writing: the letters `m` times their size, but with an edge that stays thin, and a shadow under it.
    const EDGE = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1], [-1, 2], [0, 2], [1, 2]];
    function edged(c, d, px, py, ww, hh, unit) {
      for (const [ox, oy] of EDGE) ctx.drawImage(d, px + ox * unit, py + oy * unit, ww, hh);
      ctx.drawImage(c, px, py, ww, hh);
    }
    function big(str, x, y, ink, m, alpha = 1) {
      const c = textPic(str, ink, null), d = textPic(str, P.k, null);
      if (!c) return write(str, x, y, ink, m, P.k, alpha);
      ctx.globalAlpha = alpha;
      edged(c, d, hx(x), hx(y), c.width * hk * m, c.height * hk * m, hk);
      ctx.globalAlpha = 1;
      return c.width * m;
    }
    const widthOf = (str, m = 1) => {
      if (X.canWrite(str)) return X.textWidth(str) * m;
      ctx.font = '700 ' + Math.round(6.5 * hk * m) + 'px system-ui, sans-serif';
      return ctx.measureText(str).width / hk;
    };
    // Breaks a sentence into lines no wider than `max`.
    function wrap(str, max, m = 1) {
      const lines = [];
      let line = '';
      for (const wd of String(str).split(' ')) {
        const next = line ? line + ' ' + wd : wd;
        if (line && widthOf(next, m) > max) { lines.push(line); line = wd; } else line = next;
      }
      if (line) lines.push(line);
      return lines;
    }

    function hud(s, t, dt) {
      const SW = W / hk, SH = H / hk;
      const L = safe.l + 3, T = safe.t + 3, R = SW - safe.r - 3, B = SH - safe.b - 3;
      const mid = Math.round(SW / 2);

      // the clock
      const secs = String(Math.ceil(s.left / 1000));
      const low = s.left <= 8000 && !s.over, tick = low && Math.floor(t * 4) % 2 === 0;
      const cw = 34;
      panel(mid - cw / 2, T, cw, 19);
      big(secs, mid - widthOf(secs, 2) / 2, T + 2, low ? (tick ? P.R : P.Y) : P.W, 2);
      ctx.fillStyle = P.k; ctx.fillRect(hx(mid - 14), hx(T + 14), hx(28), hx(3));
      ctx.fillStyle = low ? P.r : P.Y; ctx.fillRect(hx(mid - 13), hx(T + 15), hx(Math.round(26 * clamp(s.left / (s.total || 1), 0, 1))), hx(1));

      // whose raid it is
      const room = mid - cw / 2 - L - 8;
      const title = widthOf(o.title) <= room ? o.title : widthOf(o.short) <= room ? o.short : '';
      if (title) { const tw = widthOf(title); panel(L, T, tw + 6, 9); write(title, L + 3, T + 2, P.w); }

      // my own hearts, under it; while I am out of the fight, how long for
      const mine = o.me >= 0 ? s.figs[o.me] : null;
      if (mine && s.hearts && !s.over) {
        const hy = title ? T + 12 : T;
        const my = o.figs[o.me] || {}, hearts = my.maxHearts || s.hearts, stars = my.stars || 0; // (with training: a heart more, and a star for each thing learned)
        if (mine.hearts < heartsShown) heartAt = t;
        heartsShown = mine.hearts;
        const gone = !!(mine.flags & F.away);
        for (let j = 0; j < hearts; j++) {
          const on = j < mine.hearts && !gone, lost = j === mine.hearts && t - heartAt < 0.3; // the one just lost flashes
          const c = lost && Math.floor(t * 20) % 2 ? flashPic('heart') : pic(on ? 'heart' : 'heartOff');
          ctx.drawImage(c, hx(L + j * 10), hx(hy), c.width * hk, c.height * hk);
        }
        if (gone) write('BACK IN ' + Math.max(1, Math.ceil((mine.away || 0) / 10)), L + hearts * 10 + 2, hy + 2, P.R);
        else for (let j = 0; j < stars; j++) { const c = pic('starBig'); ctx.drawImage(c, hx(L + hearts * 10 + 3 + j * 10), hx(hy), c.width * hk, c.height * hk); }
      }

      // what has been carried off: out of the stores (of what the raid may take), and of what the sea brings
      // (one group of slots for each village, with a line under it in its owner's colour where there are several)
      const groups = s.vil && s.vil.length ? s.vil.map((v, i) => ({ cap: v[2], got: v[3], color: many && vils[i] ? vils[i].color : null })) : [{ cap: s.cap, got: s.got, color: null }];
      groups.forEach((g, i) => { if (g.got !== gotShown[i]) { if (g.got > gotShown[i]) gotAt[i] = t; gotShown[i] = g.got; } });
      const shownGroups = groups.filter((g) => g.cap > 0), GAP = 4;
      const storeCols = shownGroups.reduce((n, g) => n + g.cap, 0), storeW = storeCols * 12 + Math.max(0, shownGroups.length - 1) * GAP;
      if ((s.hauled || 0) !== haulShown) { if (s.hauled > haulShown) haulAt = t; haulShown = s.hauled || 0; }
      const showMap = o.watching ? !whole : s.cam.z > 0.8;
      const mapSize = 38;
      const wrecks = s.wrecks || [], seaCards = wrecks.reduce((n, x) => n + (x[6] || 1), 0);
      // (In an attack on a neighbour nothing is shut and nothing comes from the sea: it lists the cards, or the buildings.)
      const LW = o.attack ? 2 : 25; // in front of each row: what it is, and how long until it changes
      const pw = o.attack === 2 ? marks.length * 13 + 3 : Math.max(storeW, seaCards * 12) + LW + 2, ph = o.attack === 2 ? 14 : seaCards ? 31 : 16;
      let lx = R - (showMap ? mapSize + 4 : 0) - pw, ly = T;
      // on a narrow screen it would lie on the clock: then it goes under the small map
      const crowded = showMap && lx - 2 < mid + cw / 2 + 3;
      if (crowded) { lx = R - pw; ly = T + mapSize + 3; }
      panel(lx, ly, pw, ph);
      const slots = (n, got, y, at, full, slot, x0 = 0) => {
        for (let i = 0; i < n; i++) {
          const on = i < got, pop = on && i === got - 1 && t - at < 0.25 ? 2 : 1;
          const c = pic(on ? full : slot);
          const ww = c.width * hk * pop, hh = c.height * hk * pop;
          ctx.globalAlpha = on ? 1 : 0.55;
          ctx.drawImage(c, hx(lx + LW + x0 + i * 12 + 6) - Math.round(ww / 2), hx(y + 8) - Math.round(hh / 2), ww, hh);
          ctx.globalAlpha = 1;
        }
      };
      // in front of each row: a lock for the stores (with the seconds until they are shut), a wreck for the sea (with the seconds until the next)
      const lead = (y, what, alpha, secs, ink) => {
        const c = pic(what);
        ctx.globalAlpha = alpha;
        ctx.drawImage(c, hx(lx + 8) - Math.round((c.width * hk) / 2), hx(y + 8) - Math.round((c.height * hk) / 2), c.width * hk, c.height * hk);
        ctx.globalAlpha = 1;
        if (secs) { const str = String(secs); write(str, lx + 19.5 - widthOf(str) / 2, y + 5, ink); }
      };
      const shutIn = s.shutIn === undefined ? null : s.shutIn, open = shutIn !== null && shutIn > 0 && !s.over;
      if (!o.attack) lead(ly, 'lock', open ? 0.5 : 1, open ? Math.ceil(shutIn / 1000) : 0, shutIn <= 5000 && Math.floor(t * 4) % 2 ? P.R : P.Y);
      if (o.attack === 2) {
        const n = marks.filter((hi, j) => s.marks && s.marks[j]).length;
        if (n !== brokeShown) { if (n > brokeShown) brokeLast = t; brokeShown = n; }
        marks.forEach((hi, j) => {
          const c = pic(j < n ? 'houseOff' : 'house'), pop = j === n - 1 && t - brokeLast < 0.25 ? 2 : 1; // (as many broken ones as there are, from the left)
          const ww = c.width * hk * pop, hh = c.height * hk * pop;
          ctx.drawImage(c, hx(lx + 2 + j * 13 + 6) - Math.round(ww / 2), hx(ly + 7) - Math.round(hh / 2), ww, hh);
        });
      }
      let gx0 = 0;
      if (o.attack !== 2) groups.forEach((g, i) => {
        if (!g.cap) return;
        slots(g.cap, g.got, ly, gotAt[i], 'cardBack', 'cardSlot', gx0);
        if (g.color) { // whose village these are out of
          ctx.fillStyle = P.k; ctx.fillRect(hx(lx + LW + gx0), hx(ly + 13), hx(g.cap * 12), hx(3));
          ctx.fillStyle = g.color; ctx.fillRect(hx(lx + LW + gx0 + 1), hx(ly + 14), hx(g.cap * 12 - 2), hx(1));
        }
        gx0 += g.cap * 12 + GAP;
      });
      if (seaCards) {
        const ashore = wrecks.some((x) => x[2] && x[3]), next = s.over ? null : wrecks.find((x) => !x[2]);
        lead(ly + 15, 'wreckIcon', ashore ? (Math.floor(t * 4) % 2 ? 1 : 0.55) : 0.5, next ? Math.ceil(next[4] / 1000) : 0, P.U); // (it blinks while there is a card to be had)
        slots(seaCards, s.hauled || 0, ly + 15, haulAt, 'cardSeaBack', 'cardSeaSlot');
      }

      // the whole island, small
      if (showMap) {
        const mx = R - mapSize, my = T, px = hx(mapSize);
        if (!mapPic || mapKey !== px + '') {
          mapPic = document.createElement('canvas');
          mapPic.width = px; mapPic.height = px;
          const g = mapPic.getContext('2d');
          g.fillStyle = X.SEA.deep;
          g.fillRect(0, 0, px, px);
          g.imageSmoothingEnabled = true;
          g.drawImage(ground, 0, 0, N, N, 0, 0, px, px);
          mapKey = px + '';
        }
        ctx.fillStyle = P.k;
        ctx.fillRect(hx(mx) - hk, hx(my) - hk, px + 2 * hk, px + 2 * hk);
        ctx.drawImage(mapPic, hx(mx), hx(my));
        const m = (v) => (v / w.size) * mapSize;
        for (const c of s.cards) { ctx.fillStyle = P.k; ctx.fillRect(hx(mx + m(c[0]) - 1.5), hx(my + m(c[1]) - 1.5), hx(3), hx(3)); ctx.fillStyle = c[3] ? P.U : P.Y; ctx.fillRect(hx(mx + m(c[0]) - 1), hx(my + m(c[1]) - 1), hx(2), hx(2)); }
        // a wreck with a card in it, or one that is about to come ashore
        for (const x of wrecks) {
          if (!(x[2] ? x[3] : x[4] <= DRIFT)) continue;
          const px = mx + m(x[0]), py = my + m(x[1]), on = Math.floor(t * 4) % 2 === 0;
          ctx.fillStyle = P.k; ctx.fillRect(hx(px - 2.5), hx(py - 2.5), hx(5), hx(5));
          ctx.fillStyle = on ? P.U : x[2] ? P.W : P.e; ctx.fillRect(hx(px - 1.5), hx(py - 1.5), hx(3), hx(3));
        }
        anim.forEach((a, i) => {
          const fig = s.figs[i];
          if (!fig) return;
          const isMe = i === o.me, x = mx + m(fig.x), y = my + m(fig.y);
          ctx.fillStyle = isMe && Math.floor(t * 3) % 2 ? P.W : P.k;
          ctx.fillRect(hx(x - 2), hx(y - 2), hx(4), hx(4));
          ctx.fillStyle = a.color;
          ctx.fillRect(hx(x - 1), hx(y - 1), hx(2), hx(2));
          if (fig.carry) { ctx.fillStyle = P.Y; ctx.fillRect(hx(x - 1), hx(y - 4), hx(2), hx(2)); }
        });
        (s.boats || []).forEach((b, i) => {
          const a = fleet[i];
          if (!a) return;
          const x = mx + clamp(m(b.x), 1, mapSize - 1), y = my + clamp(m(b.y), 1, mapSize - 1);
          ctx.fillStyle = a.mine && Math.floor(t * 3) % 2 ? P.W : P.k;
          ctx.fillRect(hx(x - 2), hx(y - 1.5), hx(4), hx(3));
          ctx.fillStyle = a.color;
          ctx.fillRect(hx(x - 1), hx(y - 0.5), hx(2), hx(1));
        });
        // the part of it that the screen shows
        const vx = m(camX / U - W / 2 / k / U), vy = m(camY / U - H / 2 / k / U), vw = m(W / k / U), vh = m(H / k / U);
        ctx.fillStyle = 'rgba(255,255,255,.75)';
        const x0 = hx(mx + clamp(vx, 0, mapSize)), y0 = hx(my + clamp(vy, 0, mapSize)), x1 = hx(mx + clamp(vx + vw, 0, mapSize)), y1 = hx(my + clamp(vy + vh, 0, mapSize));
        ctx.fillRect(x0, y0, x1 - x0, hk); ctx.fillRect(x0, y1 - hk, x1 - x0, hk); ctx.fillRect(x0, y0, hk, y1 - y0); ctx.fillRect(x1 - hk, y0, hk, y1 - y0);
      }

      // what to do right now
      let under = T + 33; // where that ends: what is called out goes below it
      if (s.goal && !s.over) {
        // under the clock, and clear of the small map: beside it where the screen is narrow
        const right = crowded ? (showMap ? R - mapSize - 5 : R - 1) : lx - 3, half = Math.min(105, right - mid, mid - L - 1);
        let gm = mid, max = half * 2 - 8;
        if (half < 62) { gm = Math.round((L + right) / 2); max = right - L - 10; }
        const lines = wrap(s.goal, max);
        const gw = Math.max(...lines.map((l) => widthOf(l))) + 8, gy = T + 23;
        panel(gm - gw / 2, gy, gw, lines.length * 7 + 3, 0.78);
        lines.forEach((l, i) => write(l, gm - widthOf(l) / 2, gy + 2 + i * 7, P.w));
        under = gy + lines.length * 7 + 3;
      }
      underShown = under;

      // the countdown
      if (s.count !== undefined && s.count !== countShown && !s.over) { countShown = s.count; countAt = t; }
      if (countShown && !s.over) {
        const age = t - countAt, m = countShown === 'GO!' ? 6 : 8, pop = age < 0.1 ? 1.25 : 1;
        if (countShown !== 'GO!' || age < 0.8) {
          const cwd = widthOf(countShown, m * pop), a = countShown === 'GO!' ? clamp(1 - (age - 0.45) / 0.35, 0, 1) : clamp(1.15 - age, 0.25, 1);
          big(countShown, mid - cwd / 2, SH * 0.4 - 2.5 * m * pop, countShown === 'GO!' ? P.Y : P.W, m * pop, a);
        }
      }

      // what is called out: the stores are shut, a wreck is ashore, the fog rolls in
      if (s.over) shouts.length = 0;
      if (shouts.length) { // one at a time: the next waits its turn
        const q = shouts[0];
        q.t += dt;
        if (q.t >= (shouts.length > 1 ? 1.3 : 1.9)) shouts.shift();
        else {
          const m = clamp(Math.floor((SW - 16) / widthOf(q.s)), 1, 2), pop = q.t < 0.1 && !calm ? 1.5 : 1;
          const a = q.t > 1.5 ? clamp(1 - (q.t - 1.5) / 0.4, 0, 1) : 1;
          big(q.s, mid - widthOf(q.s, m * pop) / 2, under + 5 + 5 * m - 2.5 * m * pop, q.ink, m * pop, a);
        }
      }

      // how to steer, until it has been done
      const counting = /^\d+$/.test(s.count || '');
      if (s.how && !s.over && !counting) {
        const lines = wrap(s.how, Math.min(SW - 24, s.howWidth || 230));
        const hy = B - 30 - lines.length * 7;
        lines.forEach((l, i) => write(l, mid - widthOf(l) / 2, hy + i * 7, P.W));
      }

      // who I am, between the thumbs
      if (o.hero && !s.over && SW > 260 && (counting || s.total - s.left < 6000)) { // (at the start: after that it is in the way)
        const label = o.hero.name + ' \u00B7 ' + o.hero.passive;
        const tw = widthOf(o.hero.name) + 4 + widthOf(o.hero.passive);
        const x0 = mid - (tw + 22) / 2, y0 = B - 12;
        panel(x0, y0, tw + 22, 12, 0.8);
        if (sheet) { const n = X.TILES[o.hero.id]; ctx.drawImage(sheet, (n % 12) * 16, Math.floor(n / 12) * 16, 16, 16, hx(x0 + 1), hx(y0 - 3), 16 * hk, 16 * hk); }
        const nw = write(o.hero.name, x0 + 18, y0 + 4, P.Y);
        write(o.hero.passive, x0 + 18 + nw + 4, y0 + 4, P.l);
        void label;
        // and, while everybody waits for the start, what that is good for
        if (counting && o.hero.text) {
          const lines = wrap(o.hero.text, Math.min(SW - 150, 170));
          lines.forEach((l, i) => write(l, mid - widthOf(l) / 2, y0 - 4 - (lines.length - i) * 7, P.W));
        }
      }

      // arrows at the edge of the screen, to what I am after and to the villages of the others (each in its
      // owner's colour): one points one of eight ways, so that it stays crisp
      const arrows = s.over || s.cam.z <= 0.8 ? [] : (s.targets || (s.target ? [s.target] : []));
      const placed = []; // where the ones before it are: two that point the same way move apart
      for (const g of arrows) {
        const dx = g.x * U * k - camPX, dy = g.y * U * k - camPY;
        const x0 = hx(safe.l + 20), x1 = W - hx(safe.r + 20), y0 = hx(T + 44), y1 = hx(B - 22);
        const px0 = W / 2 + dx, py0 = H / 2 + dy;
        if (!(px0 < hx(4) || px0 > W - hx(4) || py0 < hx(4) || py0 > H - hx(4))) continue; // only when it is off the screen
        // where the line from the middle of the screen to it leaves the part of the screen that is clear
        const f = Math.min(dx > 0 ? (x1 - W / 2) / dx : dx < 0 ? (x0 - W / 2) / dx : 9, dy > 0 ? (y1 - H / 2) / dy : dy < 0 ? (y0 - H / 2) / dy : 9);
        let px = W / 2 + dx * f, py = H / 2 + dy * f;
        const onSide = Math.abs(px - x0) < 1 || Math.abs(px - x1) < 1; // (it is on the left or right edge: then it moves up or down)
        for (const q of placed) {
          if (Math.abs(q.x - px) < hx(34) && Math.abs(q.y - py) < hx(20)) { if (onSide) py = clamp(q.y + hx(20), y0, y1); else px = clamp(q.x + hx(40), x0, x1); }
        }
        // not under a thumb: out of the stick or the buttons, sideways where it points up or down, and up otherwise
        for (const r of kept) {
          const rx0 = r.x * dpr - hx(8), rx1 = (r.x + r.w) * dpr + hx(8), ry0 = r.y * dpr - hx(10);
          if (px < rx0 || px > rx1 || py < ry0) continue;
          if (Math.abs(dy) > Math.abs(dx)) px = clamp(rx0 + rx1 < W ? rx1 : rx0, x0, x1); else py = clamp(ry0, y0, y1);
        }
        placed.push({ x: px, y: py });
        const dir = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
        const c = g.color ? pic(dir % 2 ? 'pointerTD' : 'pointerT', g.color) : pic(dir % 2 ? 'pointerD' : 'pointer');
        const bob = g.still ? 0 : Math.round(Math.abs(Math.sin(t * 6)) * 2) * hk;
        ctx.save();
        ctx.translate(Math.round(px), Math.round(py));
        ctx.rotate((dir - (dir % 2)) * (Math.PI / 4));
        ctx.drawImage(c, -Math.round((c.width * hk) / 2) + (dir % 2 ? Math.round(bob * 0.7) : bob), -Math.round((c.height * hk) / 2) + (dir % 2 ? Math.round(bob * 0.7) : 0), c.width * hk, c.height * hk);
        ctx.restore();
        const tw = widthOf(g.text);
        write(g.text, clamp(px / hk - tw / 2, L, R - tw), clamp(py / hk + (dy < 0 ? 8 : -13), T + 40, B - 8), g.color ? P.W : P.Y);
      }

      // I have been hit: the edge of the screen says so
      if (hurt > 0.02) {
        hurt = Math.max(0, hurt - dt * 2.6);
        const b1 = hx(3), b2 = hx(6);
        ctx.fillStyle = P.R;
        ctx.globalAlpha = hurt * 0.55;
        ctx.fillRect(0, 0, W, b1); ctx.fillRect(0, H - b1, W, b1); ctx.fillRect(0, b1, b1, H - 2 * b1); ctx.fillRect(W - b1, b1, b1, H - 2 * b1);
        ctx.globalAlpha = hurt * 0.28;
        ctx.fillRect(b1, b1, W - 2 * b1, b2 - b1); ctx.fillRect(b1, H - b2, W - 2 * b1, b2 - b1); ctx.fillRect(b1, b2, b2 - b1, H - 2 * b2); ctx.fillRect(W - b2, b2, b2 - b1, H - 2 * b2);
        ctx.globalAlpha = 1;
      }

      // how it ended
      if (s.over) {
        if (!overAt) overAt = t;
        const age = t - overAt;
        const m = 2, head = wrap(s.over.text, Math.min(SW - 30, 200) / m, 1);
        const rows = s.over.rows || [];
        const bw = Math.min(SW - 12, Math.max(90, ...head.map((l) => widthOf(l, m) + 14), ...rows.map((r) => widthOf(r.name) + 22 + r.cards.length * 12)));
        const bh = head.length * 13 + 6 + rows.length * 15 + (rows.length ? 3 : 0);
        // it drops in from above, and settles with a small bounce
        const u = clamp(age / 0.26, 0, 1), back = 1 + 2.2 * Math.pow(u - 1, 3) + 1.2 * Math.pow(u - 1, 2);
        const x0 = mid - bw / 2, rest = Math.round(SH * 0.4 - bh / 2), y0 = calm ? rest : Math.round(rest - (1 - back) * (rest + bh + 4));
        ctx.globalAlpha = clamp(age / 0.2, 0, 1) * 0.5;
        ctx.fillStyle = P.n;
        ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = 1;
        // confetti for a raid I have won, in three throws
        if (s.over.won === true && !calm && cheered < 3 && age > 0.15 + cheered * 0.5) {
          cheered++;
          for (let i = 0; i < 26; i++) confetti.push({ x: rnd(0, SW), y: rnd(-30, -2), vx: rnd(-8, 8), vy: rnd(34, 70), ph: rnd(0, 6), color: [P.Y, P.W, P.R, P.M, P.U, P.P][i % 6] });
        }
        for (let i = confetti.length - 1; i >= 0; i--) {
          const c = confetti[i];
          c.y += c.vy * dt;
          c.x += (c.vx + Math.sin(t * 5 + c.ph) * 14) * dt;
          if (c.y > SH + 4) { confetti.splice(i, 1); continue; }
          const wide = Math.floor(t * 7 + c.ph) % 2 === 0; // it turns as it falls
          ctx.fillStyle = c.color;
          ctx.fillRect(hx(c.x), hx(c.y), hx(wide ? 2 : 1), hx(wide ? 1 : 2));
        }
        panel(x0, y0, bw, bh, 0.95);
        ctx.fillStyle = s.over.won === true ? P.Y : s.over.won === false ? P.r : P.g;
        ctx.fillRect(hx(x0), hx(y0), hx(bw), hx(2));
        head.forEach((l, i) => big(l, mid - widthOf(l, m) / 2, y0 + 6 + i * 13, s.over.won === false ? P.R : s.over.won === true ? P.Y : P.W, m));
        // then who took what, one after the other, the cards popping in
        rows.forEach((r, i) => {
          const at0 = 0.34 + i * 0.16;
          if (age < at0 && !calm) return;
          const y = y0 + head.length * 13 + 7 + i * 15, rw = widthOf(r.name) + 10 + r.cards.length * 12, x = mid - rw / 2;
          ctx.fillStyle = P.k; ctx.fillRect(hx(x - 1), hx(y + 2), hx(7), hx(7));
          ctx.fillStyle = r.color; ctx.fillRect(hx(x), hx(y + 3), hx(5), hx(5));
          const nw = write(r.name, x + 9, y + 3, P.w);
          r.cards.forEach((res, j) => {
            const since = age - at0 - 0.1 - j * 0.09;
            if (since < 0 && !calm) return;
            const c = typeof res === 'object' && res ? cardPic(res.res || '', res.sea) : cardPic(res || '');
            ctx.drawImage(c, hx(x + 12 + nw + j * 12), hx(y - (since < 0.07 && !calm ? 3 : 0)), c.width * hk, c.height * hk);
          });
        });
      }

      // the raid opens out of the dark, and closes into it
      if (firstT === null) firstT = t;
      if (!calm) {
        if (s.leave !== undefined) iris(1 - clamp(s.leave, 0, 1));
        else if (t - firstT < 0.45) iris((t - firstT) / 0.45);
      }
    }
    // Everything is dark but a round hole in the middle of the screen.
    function iris(open) { // 0 shut … 1 open
      const cx = W >> 1, cy = Math.round(H * 0.45), step = hk * 3;
      const r = Math.floor((Math.hypot(cx, Math.max(cy, H - cy)) + step * 2) * open / step) * step;
      ctx.fillStyle = P.n;
      for (let y = 0; y < H; y += step) {
        const dy = Math.abs(y + step / 2 - cy);
        if (dy >= r) { ctx.fillRect(0, y, W, step); continue; }
        const half = Math.floor(Math.sqrt(r * r - dy * dy) / step) * step;
        ctx.fillRect(0, y, cx - half, step);
        ctx.fillRect(cx + half, y, W - cx - half, step);
      }
    }

    function cast(i) {
      if (anim[i]) anim[i].castAt = lastT;
    }

    // Where the thumbs are (the stick, the buttons), in the page's own pixels from the corner of the picture: an arrow keeps out of there.
    function keepOut(rects) { kept = (rects || []).filter((r) => r && r.w > 0 && r.h > 0); }
    return { resize, frame, event, swing, cast, at, ready, keepOut };
  }

  // ---- the buttons and the stick: small pictures of their own

  // Paints a round button. o: { size, tone: 'strike' | 'small' | 'big', icon: { tile } | { art }, label, state: 'ready' | 'cool' | 'off', p: share of the wait left, secs }
  function button(canvas, o) {
    const D = o.size, label = X.plain(o.label || ''), lw = X.textWidth(label);
    const Wc = Math.max(D, lw + 4, o.width || 0), Hc = D + 7, cx = Wc / 2, cy = D / 2;
    const b = X.make(Wc, Hc);
    const c = X.RGB;
    const on = o.state === 'ready' || o.state === 'cool';
    const face = !on ? c.e : o.tone === 'strike' ? c.Y : o.tone === 'big' ? c.S : c.w;
    const rim = !on ? c.d : o.tone === 'strike' ? c.y : o.tone === 'big' ? c.b : c.h;
    const light = !on ? c.g : o.tone === 'strike' ? c.W : o.tone === 'big' ? c.T : c.W;
    for (let y = 0; y < D + 2; y++) for (let x = 0; x < Wc; x++) {       // its shadow, a little lower
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy - 2) <= D / 2) X.put(b, x, y, c.k);
    }
    for (let y = 0; y < D; y++) for (let x = 0; x < Wc; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy, d = Math.hypot(dx, dy);
      if (d > D / 2) continue;
      let col = d > D / 2 - 1 ? c.k : d > D / 2 - 3 ? (dy > dx * -0.6 ? rim : light) : face;
      if (d <= D / 2 - 1 && d > D / 2 - 3 && dy < 0 && dx < 0 && d > D / 2 - 2) col = light;
      X.put(b, x, y, col);
    }
    // what it does
    const ic = o.icon && o.icon.tile !== undefined ? tileBuf(o.icon.tile) : o.icon && o.icon.art ? X.art(o.icon.art) : null;
    if (ic) {
      const ox = Math.round(cx - ic.w / 2), oy = Math.round(cy - ic.h / 2) - 1;
      for (let y = 0; y < ic.h; y++) for (let x = 0; x < ic.w; x++) {
        const q = (y * ic.w + x) * 4;
        if (!ic.data[q + 3]) continue;
        const px = [ic.data[q], ic.data[q + 1], ic.data[q + 2]];
        X.put(b, ox + x, oy + y, on ? px : X.mix(px, c.e, 0.6));
      }
    }
    // still waiting: the part of the clock that is left is dark
    if (o.p > 0) {
      for (let y = 0; y < D; y++) for (let x = 0; x < Wc; x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        if (Math.hypot(dx, dy) > D / 2 - 1) continue;
        let a = Math.atan2(dx, -dy);
        if (a < 0) a += TAU;
        if (a < (1 - o.p) * TAU) continue; // the share that is over shows through
        const q = (y * Wc + x) * 4;
        X.put(b, x, y, X.mix([b.data[q], b.data[q + 1], b.data[q + 2]], c.n, 0.72));
      }
    }
    if (o.secs) {
      const sw = X.textWidth(o.secs) * 2, ox = Math.round(cx - sw / 2), oy = Math.round(cy - 5);
      const glyph = X.make(sw, 10);
      X.write(o.secs, (x, y) => X.rect(glyph, x * 2, y * 2, 2, 2, c.W));
      X.stamp(b, X.outlined(glyph, c.k, true), ox - 1, oy - 1);
    }
    // which key does the same, for those who have keys
    if (o.key) {
      const kw = X.textWidth(o.key), x0 = Wc - kw - 4;
      X.rect(b, x0, 0, kw + 4, 9, c.k);
      X.rect(b, x0 + 1, 1, kw + 2, 7, c.w);
      X.write(o.key, (x, y) => X.put(b, x0 + 2 + x, 2 + y, c.n));
    }
    // its name, on a plate across the foot of it
    if (label) {
      const x0 = Math.round(cx - lw / 2) - 2, y0 = D - 2;
      X.rect(b, x0, y0, lw + 4, 9, c.k);
      X.rect(b, x0 + 1, y0 + 1, lw + 2, 7, on ? c.n : c.d);
      X.write(label, (x, y) => X.put(b, x0 + 2 + x, y0 + 2 + y, o.state === 'ready' ? (o.tone === 'strike' ? c.Y : c.w) : c.h));
    }
    canvas.width = Wc;
    canvas.height = Hc;
    canvas.getContext('2d').putImageData(new ImageData(b.data, Wc, Hc), 0, 0);
    return { w: Wc, h: Hc };
  }

  // The thumb stick: its bed and its knob, as pictures for the page to use.
  function stickArt() {
    const bed = X.make(44, 44), knob = X.make(22, 24), c = X.RGB;
    for (let y = 0; y < 44; y++) for (let x = 0; x < 44; x++) {
      const dx = x + 0.5 - 22, dy = y + 0.5 - 22, d = Math.hypot(dx, dy);
      if (d > 22) continue;
      if (d > 21) X.put(bed, x, y, c.k, 200);
      else if (d > 19) X.put(bed, x, y, c.w, 190);
      else X.put(bed, x, y, c.n, (x + y) % 2 ? 120 : 96);
    }
    for (const [ax, ay] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {            // four small arrows
      for (let i = 0; i < 3; i++) for (let j = -i; j <= i; j++) X.put(bed, Math.round(21.5 + ax * (16 - i) + ay * j), Math.round(21.5 + ay * (16 - i) + ax * j), c.w, 200);
    }
    for (let y = 0; y < 24; y++) for (let x = 0; x < 22; x++) {
      if (Math.hypot(x + 0.5 - 11, y + 0.5 - 13) <= 11) X.put(knob, x, y, c.k);
    }
    for (let y = 0; y < 22; y++) for (let x = 0; x < 22; x++) {
      const dx = x + 0.5 - 11, dy = y + 0.5 - 11, d = Math.hypot(dx, dy);
      if (d > 11) continue;
      X.put(knob, x, y, d > 10 ? c.k : d > 8 ? (dy > -dx * 0.6 ? c.h : c.W) : d < 3 ? c.l : c.w);
    }
    return { bed: canvasOf(bed).toDataURL(), knob: canvasOf(knob).toDataURL() };
  }

  // A picture of the art as an address, for the page to use as an image.
  const urls = new Map();
  function url(name, team) {
    const key = name + '|' + (team || '');
    if (!urls.has(key)) urls.set(key, canvasOf(X.art(name, team)).toDataURL());
    return urls.get(key);
  }

  return { open, button, stickArt, url, ready, loaded: () => !!sheet, hexOf };
})();
