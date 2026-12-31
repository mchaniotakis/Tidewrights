'use strict';
// Tidewrights - map generation and hex geometry.
// Flat-top hexes on axial coordinates (q, r). Corners live on an integer
// lattice so shared vertices and edges are matched exactly, with no float fuzz.

const RES = ['timber', 'stone', 'reed', 'fish', 'pearl'];
const TERRAIN_RES = { grove: 'timber', quarry: 'stone', marsh: 'reed', shoal: 'fish', reef: 'pearl', sandbar: null };
const RES_TERRAIN = { timber: 'grove', stone: 'quarry', reed: 'marsh', fish: 'shoal', pearl: 'reef' };

const S = 60; // hex size in board units (centre to corner)
const SQ3 = Math.sqrt(3);
// DIRS[i] is the neighbour across edge i (edge i joins corner i and corner i+1).
const DIRS = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];
// Corner offsets on the lattice: x in units of S/2, y in units of S*sqrt(3)/2.
const CORNERS = [[2, 0], [1, 1], [-1, 1], [-2, 0], [-1, -1], [1, -1]];

const key = (q, r) => q + ',' + r;
const hexDist = (q, r) => (Math.abs(q) + Math.abs(r) + Math.abs(q + r)) / 2;
const round2 = (n) => Math.round(n * 100) / 100;

function shuffle(a, rng) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Grow one organic blob of land outward from the centre.
function growOnce(count, rng) {
  const land = new Map([[key(0, 0), { q: 0, r: 0 }]]);
  const maxR = Math.ceil(Math.sqrt(count / 3)) + 1;
  while (land.size < count) {
    const cand = new Map();
    for (const h of land.values()) {
      for (const [dq, dr] of DIRS) {
        const q = h.q + dq, r = h.r + dr, k = key(q, r);
        if (land.has(k) || hexDist(q, r) > maxR) continue;
        const c = cand.get(k) || { q, r, n: 0 };
        c.n++;
        cand.set(k, c);
      }
    }
    const list = [...cand.values()];
    const weights = list.map((c) => Math.pow(c.n, 2.8));
    let t = rng() * weights.reduce((a, b) => a + b, 0);
    let pick = list[list.length - 1];
    for (let i = 0; i < list.length; i++) {
      t -= weights[i];
      if (t <= 0) { pick = list[i]; break; }
    }
    land.set(key(pick.q, pick.r), { q: pick.q, r: pick.r });
  }
  // Fill lagoons: any sea hex the open sea cannot reach becomes land.
  const R = maxR + 2;
  const open = new Set();
  const stack = [{ q: R, r: 0 }];
  open.add(key(R, 0));
  while (stack.length) {
    const h = stack.pop();
    for (const [dq, dr] of DIRS) {
      const q = h.q + dq, r = h.r + dr, k = key(q, r);
      if (hexDist(q, r) > R || land.has(k) || open.has(k)) continue;
      open.add(k);
      stack.push({ q, r });
    }
  }
  for (let q = -R; q <= R; q++) {
    for (let r = -R; r <= R; r++) {
      if (hexDist(q, r) > R) continue;
      const k = key(q, r);
      if (!land.has(k) && !open.has(k)) land.set(k, { q, r });
    }
  }
  return [...land.values()].sort((a, b) => a.r - b.r || a.q - b.q);
}

// How spread out a shape is (lower = rounder). Round islands fit phone screens far better.
function spread(cells) {
  const pts = cells.map((c) => ({ x: 1.5 * c.q, y: SQ3 * (c.r + c.q / 2) }));
  const cx = pts.reduce((t, p) => t + p.x, 0) / pts.length;
  const cy = pts.reduce((t, p) => t + p.y, 0) / pts.length;
  return pts.reduce((t, p) => t + (p.x - cx) ** 2 + (p.y - cy) ** 2, 0) / pts.length;
}

// Grow several candidate islands and keep one of the roundest, so every game
// gets a different map that is still compact.
function growLand(count, rng) {
  const tries = [];
  for (let i = 0; i < 14; i++) {
    const cells = growOnce(count, rng);
    tries.push({ cells, score: spread(cells) + Math.abs(cells.length - count) * 0.5 });
  }
  tries.sort((a, b) => a.score - b.score);
  return tries[Math.floor(rng() * 4)].cells;
}

// Split `total` tiles between the resources by weight (largest remainder).
function apportion(total, weights) {
  const sum = Object.values(weights).reduce((a, b) => a + b, 0);
  const out = {};
  const rema = [];
  let used = 0;
  for (const k of Object.keys(weights)) {
    const exact = (total * weights[k]) / sum;
    out[k] = Math.floor(exact);
    used += out[k];
    rema.push([k, exact - out[k]]);
  }
  rema.sort((a, b) => b[1] - a[1]);
  for (let i = 0; used < total; i++, used++) out[rema[i % rema.length][0]]++;
  return out;
}

const NUMBER_CYCLE = [6, 8, 5, 9, 4, 10, 3, 11, 5, 9, 6, 8, 4, 10, 3, 11, 2, 12];

function generateBoard(tileCount, rng = Math.random) {
  const cells = growLand(tileCount, rng);
  const hexes = cells.map((c, id) => ({ id, q: c.q, r: c.r }));
  const byKey = new Map(hexes.map((h) => [key(h.q, h.r), h.id]));

  // ---- geometry -----------------------------------------------------------
  const vertices = [];
  const edges = [];
  const vmap = new Map();
  const emap = new Map();
  const vid = (X, Y) => {
    const k = X + ',' + Y;
    let id = vmap.get(k);
    if (id === undefined) {
      id = vertices.length;
      vmap.set(k, id);
      vertices.push({ id, x: round2((X * S) / 2), y: round2((Y * S * SQ3) / 2), hexes: [], adj: [], edges: [], market: null });
    }
    return id;
  };
  for (const h of hexes) {
    const cX = 3 * h.q, cY = 2 * h.r + h.q;
    h.x = round2((cX * S) / 2);
    h.y = round2((cY * S * SQ3) / 2);
    h.adj = DIRS.map(([dq, dr]) => byKey.get(key(h.q + dq, h.r + dr))).filter((n) => n !== undefined);
    h.verts = CORNERS.map(([dx, dy]) => vid(cX + dx, cY + dy));
    h.verts.forEach((v) => vertices[v].hexes.push(h.id));
    h.edges = [];
    for (let i = 0; i < 6; i++) {
      const a = Math.min(h.verts[i], h.verts[(i + 1) % 6]);
      const b = Math.max(h.verts[i], h.verts[(i + 1) % 6]);
      const k = a + '-' + b;
      let id = emap.get(k);
      if (id === undefined) {
        id = edges.length;
        emap.set(k, id);
        edges.push({ id, a, b, hexes: [] });
        vertices[a].edges.push(id);
        vertices[b].edges.push(id);
        vertices[a].adj.push(b);
        vertices[b].adj.push(a);
      }
      edges[id].hexes.push(h.id);
      h.edges.push(id);
    }
  }

  // ---- terrain ------------------------------------------------------------
  const n = hexes.length;
  const barren = n >= 27 ? 2 : 1;
  const split = apportion(n - barren, { timber: 4, reed: 4, fish: 4, stone: 3, pearl: 3 });
  const pool = [];
  for (const res of RES) for (let i = 0; i < split[res]; i++) pool.push(RES_TERRAIN[res]);
  for (let i = 0; i < barren; i++) pool.push('sandbar');
  // Try a handful of shuffles and keep the one with the fewest same-terrain neighbours.
  let bestT = null, bestTScore = Infinity;
  for (let attempt = 0; attempt < 40; attempt++) {
    const t = shuffle(pool.slice(), rng);
    let clash = 0;
    for (const h of hexes) for (const a of h.adj) if (a > h.id && t[a] === t[h.id]) clash++;
    if (clash < bestTScore) { bestTScore = clash; bestT = t; }
    if (clash === 0) break;
  }
  hexes.forEach((h, i) => { h.terrain = bestT[i]; h.number = null; });

  // ---- number tokens ------------------------------------------------------
  const producing = hexes.filter((h) => h.terrain !== 'sandbar');
  const numbers = [];
  for (let i = 0; i < producing.length; i++) numbers.push(NUMBER_CYCLE[i % NUMBER_CYCLE.length]);
  const hot = (x) => x === 6 || x === 8;
  let bestN = null, bestNScore = Infinity;
  for (let attempt = 0; attempt < 400; attempt++) {
    const arr = shuffle(numbers.slice(), rng);
    const at = new Map(producing.map((h, i) => [h.id, arr[i]]));
    let bad = 0;
    for (const h of producing) {
      for (const a of h.adj) {
        if (a <= h.id || !at.has(a)) continue;
        const x = at.get(h.id), y = at.get(a);
        if (hot(x) && hot(y)) bad += 10;
        else if (x === y) bad += 1;
      }
    }
    if (bad < bestNScore) { bestNScore = bad; bestN = arr; }
    if (bad === 0) break;
  }
  producing.forEach((h, i) => { h.number = bestN[i]; });

  // ---- markets around the coast -------------------------------------------
  const coast = edges.filter((e) => e.hexes.length === 1);
  const coastAt = new Map();
  for (const e of coast) {
    for (const v of [e.a, e.b]) {
      if (!coastAt.has(v)) coastAt.set(v, []);
      coastAt.get(v).push(e.id);
    }
  }
  const loop = [];
  {
    let e = coast[0], v = e.b;
    const seen = new Set();
    while (e && !seen.has(e.id)) {
      seen.add(e.id);
      loop.push(e.id);
      const nextId = (coastAt.get(v) || []).find((id) => id !== e.id);
      e = nextId === undefined ? null : edges[nextId];
      if (e) v = e.a === v ? e.b : e.a;
    }
  }
  const L = loop.length;
  const K = Math.max(5, Math.min(12, Math.round(n * 0.42), Math.floor(L / 3)));
  const types = shuffle(RES.concat(Array(Math.max(0, K - 5)).fill('any')).slice(0, K), rng);
  const offset = Math.floor(rng() * L);
  const markets = [];
  for (let i = 0; i < K; i++) {
    const e = edges[loop[(offset + Math.floor((i * L) / K)) % L]];
    const h = hexes[e.hexes[0]];
    const mx = (vertices[e.a].x + vertices[e.b].x) / 2;
    const my = (vertices[e.a].y + vertices[e.b].y) / 2;
    const len = Math.hypot(mx - h.x, my - h.y) || 1;
    markets.push({ edge: e.id, type: types[i], x: round2(mx), y: round2(my), ox: round2((mx - h.x) / len), oy: round2((my - h.y) / len) });
    vertices[e.a].market = types[i];
    vertices[e.b].market = types[i];
  }

  const fog = hexes.find((h) => h.terrain === 'sandbar').id;
  return { board: { size: S, hexes, vertices, edges, markets }, fog };
}

module.exports = { RES, TERRAIN_RES, RES_TERRAIN, generateBoard, shuffle };
