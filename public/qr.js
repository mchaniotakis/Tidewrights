'use strict';
/* Tidewrights - a small QR code maker for the invite link, so a friend in the
   same room can join by pointing their phone camera at the screen.
   Text up to 134 bytes (versions 1 to 6, error correction level L). */
(function (root) {

// version -> [data bytes per block, error correction bytes per block, blocks]
const VERSIONS = { 1: [19, 7, 1], 2: [34, 10, 1], 3: [55, 15, 1], 4: [80, 20, 1], 5: [108, 26, 1], 6: [68, 18, 2] };

// Arithmetic in the field the error correction works in.
const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function correction(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= mul(gen[j], EXP[i]);
    }
    gen = next;
  }
  const rem = new Array(n).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    for (let j = 0; j < n; j++) rem[j] ^= mul(gen[j + 1], factor);
  }
  return rem;
}

function utf8(text) {
  return Array.from(new TextEncoder().encode(text));
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

// How hard a pattern is for a camera to read (lower is better).
function penalty(m) {
  const n = m.length;
  let score = 0, dark = 0;
  const line = (get) => {
    let run = 1, bits = get(0) ? 1 : 0;
    for (let i = 1; i < n; i++) {
      if (get(i) === get(i - 1)) run++;
      else { if (run >= 5) score += run - 2; run = 1; }
      bits = ((bits << 1) | (get(i) ? 1 : 0)) & 0x7ff;
      if (i >= 10 && (bits === 0x5d0 || bits === 0x05d)) score += 40;
    }
    if (run >= 5) score += run - 2;
  };
  for (let i = 0; i < n; i++) {
    line((j) => m[i][j]);
    line((j) => m[j][i]);
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (m[y][x]) dark++;
      if (x + 1 < n && y + 1 < n && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
}

// Returns the code as rows of true (dark) / false, or null if the text is too long.
function encode(text) {
  const bytes = utf8(String(text));
  let version = 0;
  for (let v = 1; v <= 6; v++) {
    if (bytes.length <= VERSIONS[v][0] * VERSIONS[v][2] - 2) { version = v; break; }
  }
  if (!version) return null;
  const [perBlock, ecLen, blocks] = VERSIONS[version];
  const capacity = perBlock * blocks;

  // The message: "these are bytes", how many, the bytes, then padding.
  const bits = [];
  const put = (value, len) => { for (let i = len - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  put(4, 4);
  put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  // Split into blocks, add error correction, weave the blocks together.
  const parts = [], checks = [];
  for (let b = 0; b < blocks; b++) {
    parts.push(data.slice(b * perBlock, (b + 1) * perBlock));
    checks.push(correction(parts[b], ecLen));
  }
  const stream = [];
  for (let i = 0; i < perBlock; i++) for (let b = 0; b < blocks; b++) stream.push(parts[b][i]);
  for (let i = 0; i < ecLen; i++) for (let b = 0; b < blocks; b++) stream.push(checks[b][i]);

  // The fixed parts of the picture.
  const n = 17 + 4 * version;
  const m = [], fixed = [];
  for (let y = 0; y < n; y++) { m.push(new Array(n).fill(false)); fixed.push(new Array(n).fill(false)); }
  const set = (x, y, on) => { if (x >= 0 && y >= 0 && x < n && y < n) { m[y][x] = !!on; fixed[y][x] = true; } };
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  };
  finder(3, 3); finder(n - 4, 3); finder(3, n - 4);
  if (version > 1) {
    const c = n - 7;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(c + dx, c + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  const format = (mask) => {
    const info = (1 << 3) | mask; // level L
    let rem = info;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const word = ((info << 10) | rem) ^ 0x5412;
    const bit = (i) => ((word >> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
    set(8, n - 8, true);
  };
  format(0); // reserves the space; the real values are written once a mask is chosen

  // The message snakes up and down in two-module-wide columns from the bottom right.
  let k = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? n - 1 - vert : vert;
        if (!fixed[y][x] && k < stream.length * 8) {
          m[y][x] = ((stream[k >> 3] >> (7 - (k & 7))) & 1) === 1;
          k++;
        }
      }
    }
  }

  // Try each of the eight masks and keep the easiest one to read.
  const flip = (mask) => {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y][x] && MASKS[mask](x, y)) m[y][x] = !m[y][x];
  };
  let best = 0, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask);
    format(mask);
    const s = penalty(m);
    if (s < bestScore) { bestScore = s; best = mask; }
    flip(mask);
  }
  flip(best);
  format(best);
  return m;
}

// The code as the "d" of an SVG path, one unit per module, with a quiet border.
function path(matrix, border) {
  let d = '';
  for (let y = 0; y < matrix.length; y++) {
    for (let x = 0; x < matrix.length; x++) {
      if (!matrix[y][x]) continue;
      let w = 1;
      while (x + w < matrix.length && matrix[y][x + w]) w++;
      d += 'M' + (x + border) + ' ' + (y + border) + 'h' + w + 'v1h-' + w + 'z';
      x += w - 1;
    }
  }
  return d;
}

const api = { encode, path };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.TidewrightsQR = api;

})(typeof window !== 'undefined' ? window : this);
