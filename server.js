'use strict';
// Tidewrights - game server. Run npm ci once for the raid WebSocket server.
//
//   node server.js            (then open the printed address)
//   PORT=9000 node server.js  (to use another port)
//
// The server holds any number of tables. Each table has a short code, and the
// invite link is simply  <address>/?t=CODE . Browsers keep a live stream open on
// /events and send their moves to /api.
//
// Nothing is lost when the server restarts:
//   - every table is written to data/save.json after every move, and
//   - every player's browser also keeps a sealed copy of its table, and hands
//     it back if the server has forgotten the table (free hosting wipes the
//     disk whenever the server sleeps or is redeployed).

const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFile } = require('child_process');
const E = require('./game/engine');
const bot = require('./game/bot');
const styles = require('./public/styles');
const arena = require('./public/arena');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC = path.join(__dirname, 'public');
const SAVE_DIR = process.env.TIDEWRIGHTS_DATA || path.join(__dirname, 'data');
const SAVE = path.join(SAVE_DIR, 'save.json');
// Set by the hosting service (Render) or by hand when the game has a public address.
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');

const COLORS = ['red', 'blue', 'orange', 'violet', 'white', 'black'];
const BOT_NAMES = ['Barnacle', 'Pebble', 'Gull', 'Kelp', 'Limpet', 'Marlin', 'Cockle', 'Osprey'];
const MAX_SEATS = 6;
const MAX_TABLES = 200;
const MAX_STREAMS = 600; // open live connections, all tables together
const MAX_STREAMS_PER_PLAYER = 4;
// A page says "still here" every 25 seconds. One that has been silent this long
// is treated as gone, so a phone that lost its signal shows as offline.
const STREAM_TIMEOUT = Number(process.env.TIDEWRIGHTS_STREAM_TIMEOUT) || 100000;
// A raid duel is fought against the clock: picks that were not made when it
// runs out are placed at random. A pick sent in the last moment still counts
// if it arrives within the grace period.
const DUEL_CLOCK = Number(process.env.TIDEWRIGHTS_DUEL_CLOCK) || 8000;
const DUEL_GRACE = Math.min(400, DUEL_CLOCK / 4);
// A live raid is fought for this long, after a short countdown. The fight
// moves on, and every screen is sent a new picture of it, every ARENA_TICK.
const ms = (raw, fallback) => (raw !== undefined && raw !== '' && Number.isFinite(Number(raw)) && Number(raw) >= 0 ? Number(raw) : fallback);
const SKIRMISH_TIME = ms(process.env.TIDEWRIGHTS_SKIRMISH_TIME, 0); // 0: as long as the table chose
const SKIRMISH_READY = ms(process.env.TIDEWRIGHTS_SKIRMISH_READY, 3000);
const ARENA_TICK = arena.TICK_MS;
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I to mix up
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
// A free host puts a quiet server to sleep (Render: after 15 minutes) and takes
// about a minute to wake it. With TIDEWRIGHTS_KEEP_AWAKE=1 the server visits
// its own public address often enough that it never looks quiet.
const KEEP_AWAKE = /^(1|true|yes|on|always)$/i.test(process.env.TIDEWRIGHTS_KEEP_AWAKE || '');
const KEEP_AWAKE_EVERY = Number(process.env.TIDEWRIGHTS_KEEP_AWAKE_EVERY) || 10 * MINUTE;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', // the table code never leaks through a link
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

// ------------------------------------------------------------------ tables

// A table ("room"):
//   saved:   code, seats, options, game, seq, rev, created, touched
//   runtime: conns, botTimer, duelTimer, duelFor, duelUntil, arena, backupTimer, sealed, lastNudge, replies
// seat: { id, token, name, color, bot }  (token is null for bots)
const rooms = new Map(); // code -> room
const streamsById = new Map(); // id -> conn, for the "still here" calls
let streams = 0;
let shareUrls = [];

function runtime(room) {
  room.conns = new Set(); // { id, res, token, boardId, seen }
  room.botTimer = null;
  room.duelTimer = null; // the clock of the raid duel being fought
  room.duelFor = null;   // which duel that clock is for
  room.duelUntil = 0;    // when it runs out
  room.arena = null;     // the live raid being fought (see "live raids")
  room.backupTimer = null;
  room.sealed = null; // { rev, blob }
  room.lastNudge = new Map(); // seat id -> time of the last nudge they received
  room.replies = new Map(); // token -> { rid, out }: lets a browser repeat a request safely
  return room;
}
const pack = (room) => ({
  code: room.code, seats: room.seats, options: room.options, game: room.game,
  seq: room.seq, rev: room.rev, created: room.created, touched: room.touched,
});

const normalizeCode = (raw) => (typeof raw === 'string' ? raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) : '');
function newCode() {
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)];
    if (!rooms.has(code)) return code;
  }
}

// Checks a table read from disk or handed back by a browser before trusting it.
function revive(data, fallbackCode) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.seats)) return null;
  const code = CODE_RE.test(data.code) ? data.code : fallbackCode;
  if (!code) return null;
  const seats = [];
  for (const s of data.seats.slice(0, MAX_SEATS)) {
    if (!s || typeof s.id !== 'string' || typeof s.name !== 'string') return null;
    const token = !s.bot && typeof s.token === 'string' && TOKEN_RE.test(s.token) ? s.token : null;
    seats.push({ id: s.id, token, name: s.name, color: COLORS.includes(s.color) ? s.color : COLORS[0], bot: !!s.bot, hero: arena.heroId(s.hero) });
  }
  for (const s of seats) if (!s.hero) s.hero = freeHero(seats); // a table from before there were characters
  const game = data.game && typeof data.game === 'object' && Array.isArray(data.game.players) && data.game.board ? data.game : null;
  const num = (v, d) => (Number.isFinite(v) && v >= 0 ? v : d);
  const now = Date.now();
  return {
    code, seats, options: E.normalizeOptions(data.options || {}), game,
    seq: num(data.seq, seats.length), rev: num(data.rev, 1), created: num(data.created, now), touched: num(data.touched, now),
  };
}

function createRoom() {
  const now = Date.now();
  const room = runtime({ code: newCode(), seats: [], options: E.normalizeOptions({}), game: null, seq: 0, rev: 1, created: now, touched: now });
  rooms.set(room.code, room);
  return room;
}

function dropRoom(room) {
  clearTimeout(room.botTimer);
  clearTimeout(room.duelTimer);
  stopArena(room);
  clearTimeout(room.backupTimer);
  for (const c of room.conns) { try { c.res.end(); } catch (e) { /* already closed */ } }
  rooms.delete(room.code);
}

// How long an untouched table is kept once nobody is connected to it.
function shelfLife(room) {
  if (!room.seats.some((s) => !s.bot)) return 10 * MINUTE; // created but never joined
  if (!room.game) return 12 * HOUR;
  return room.game.phase === 'over' ? 2 * DAY : 30 * DAY;
}
function sweep() {
  const now = Date.now();
  let removed = 0;
  for (const room of [...rooms.values()]) {
    if (!room.conns.size && now - room.touched > shelfLife(room)) { dropRoom(room); removed++; }
  }
  if (removed) save();
}
// Makes space for one more table; false when every table is in use right now.
function makeSpace() {
  if (rooms.size < MAX_TABLES) return true;
  sweep();
  if (rooms.size < MAX_TABLES) return true;
  const idle = [...rooms.values()].filter((r) => !r.conns.size).sort((a, b) => a.touched - b.touched)[0];
  if (!idle) return false;
  dropRoom(idle);
  save();
  return true;
}

// ------------------------------------------------------------------ saving to disk

function load() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(SAVE, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('  Could not read the save file, starting fresh:', err.message);
    return;
  }
  // Older saves held one table and no code.
  const list = data && Array.isArray(data.rooms) ? data.rooms : [data];
  for (const raw of list) {
    const room = revive(raw, raw && Array.isArray(raw.seats) && raw.seats.length ? newCode() : null);
    if (room && !rooms.has(room.code) && rooms.size < MAX_TABLES) rooms.set(room.code, runtime(room));
  }
  sweep();
  if (rooms.size) console.log('  Restored ' + rooms.size + (rooms.size === 1 ? ' saved table.' : ' saved tables.'));
}

let saveTimer = null;
function saveNow() {
  saveTimer = null;
  try {
    fs.mkdirSync(SAVE_DIR, { recursive: true });
    fs.writeFileSync(SAVE + '.tmp', JSON.stringify({ v: 2, rooms: [...rooms.values()].map(pack) }));
    fs.renameSync(SAVE + '.tmp', SAVE);
  } catch (err) {
    console.warn('Could not save the game:', err.message);
  }
}
function save() { if (!saveTimer) saveTimer = setTimeout(saveNow, 250); }

// ------------------------------------------------------------------ sealed copies kept by browsers

// The copy holds everything (hidden cards, seat keys), so it is encrypted with a
// key only the server knows: a browser can store it and return it, nothing more.
function loadKey() {
  if (process.env.TIDEWRIGHTS_SECRET) return crypto.createHash('sha256').update(process.env.TIDEWRIGHTS_SECRET).digest();
  const file = path.join(SAVE_DIR, 'secret.key');
  try {
    const hex = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
  } catch (e) { /* first start: made below */ }
  const key = crypto.randomBytes(32);
  try {
    fs.mkdirSync(SAVE_DIR, { recursive: true });
    fs.writeFileSync(file, key.toString('hex') + '\n', { mode: 0o600 });
  } catch (e) { /* read-only disk: copies then only last until the next restart */ }
  return key;
}
const KEY = loadKey();

function seal(room) {
  if (room.sealed && room.sealed.rev === room.rev) return room.sealed.blob;
  const plain = zlib.deflateRawSync(Buffer.from(JSON.stringify(pack(room))));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  const blob = Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  room.sealed = { rev: room.rev, blob };
  return blob;
}
function unseal(blob) {
  if (typeof blob !== 'string' || blob.length < 40 || blob.length > 600000) return null;
  try {
    const raw = Buffer.from(blob, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    return revive(JSON.parse(zlib.inflateRawSync(plain, { maxOutputLength: 4 * 1024 * 1024 }).toString()), null);
  } catch (e) {
    return null; // not ours, damaged, or sealed with another key
  }
}

function sendBackup(room, only) {
  if (!only) { clearTimeout(room.backupTimer); room.backupTimer = null; }
  let data = null;
  for (const c of only ? [only] : room.conns) {
    if (!seatByToken(room, c.token)) continue; // only the players keep a copy
    data = data || 'event: backup\ndata: ' + JSON.stringify({ rev: room.rev, blob: seal(room) }) + '\n\n';
    try { c.res.write(data); } catch (e) { /* their stream just closed */ }
  }
}
function scheduleBackup(room) {
  if (!room.backupTimer) room.backupTimer = setTimeout(() => sendBackup(room), 1500);
}

// ------------------------------------------------------------------ seats

const seatByToken = (room, token) => room.seats.find((s) => s.token && s.token === token) || null;
const isConnected = (room, seat) => { for (const c of room.conns) if (c.token === seat.token) return true; return false; };
const humans = (room) => room.seats.filter((s) => !s.bot);
function hostSeat(room) {
  const h = humans(room);
  return h.find((s) => isConnected(room, s)) || h[0] || null;
}
const playerIndex = (room, seat) => (room.game && seat ? room.game.players.findIndex((p) => p.id === seat.id) : -1);
// In a team game a seat's colour is its team, so only the colours of the teams
// in play can be worn and the table is full when every team has two players.
const modeOf = (room) => styles.mode(room.options.mode);
const teamsOf = (mode) => styles.teams.slice(0, mode.teams);
const seatLimit = (mode) => (mode.teams ? mode.teams * 2 : MAX_SEATS);
const palette = (mode) => (mode.teams ? teamsOf(mode).flatMap((t) => t.colors) : COLORS);
const fullText = (mode) => 'The table is full (' + seatLimit(mode) + ' players' + (mode.teams ? ' in ' + mode.name : '') + ').';
const freeColor = (room, wanted, exceptId) => {
  const mode = modeOf(room);
  const allowed = palette(mode);
  const taken = new Set(room.seats.filter((s) => s.id !== exceptId).map((s) => s.color));
  if (allowed.includes(wanted) && !taken.has(wanted)) return wanted;
  if (mode.teams) {
    // Seat newcomers on the emptiest team so the sides stay even.
    const open = teamsOf(mode).map((t) => t.colors.filter((c) => !taken.has(c))).sort((a, b) => b.length - a.length)[0];
    if (open.length) return open[0];
  }
  return allowed.find((c) => !taken.has(c)) || allowed[0];
};
// The character a newcomer fights live raids as until they choose: one nobody at the table has yet.
const freeHero = (seats) => arena.HERO_IDS.find((h) => !seats.some((s) => s.hero === h)) || arena.HERO_IDS[0];
// After a change of mode: anyone wearing a colour that is not in play gets one that is.
function fitColors(room) {
  const allowed = palette(modeOf(room));
  const seen = new Set();
  for (const s of room.seats) {
    if (!allowed.includes(s.color) || seen.has(s.color)) s.color = null;
    else seen.add(s.color);
  }
  for (const s of room.seats) if (s.color === null) s.color = freeColor(room, null, s.id);
}
function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 14);
}
function uniqueName(room, name, exceptId) {
  const used = new Set(room.seats.filter((s) => s.id !== exceptId).map((s) => s.name.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let i = 2; i < 20; i++) {
    const n = name.slice(0, 12) + ' ' + i;
    if (!used.has(n.toLowerCase())) return n;
  }
  return name;
}

// ------------------------------------------------------------------ pushing state

function payloadFor(room, conn) {
  const seat = seatByToken(room, conn.token);
  const host = hostSeat(room);
  const out = {
    code: room.code,
    rev: room.rev,
    seats: room.seats.map((s) => ({ id: s.id, name: s.name, color: s.color, bot: s.bot, hero: s.hero, connected: s.bot || isConnected(room, s) })),
    options: room.options,
    hostId: host ? host.id : null,
    you: seat ? seat.id : null,
    urls: shareUrls,
    duelTime: DUEL_CLOCK, // how long a raid duel runs here, for the rules the page shows
    skirmishTime: SKIRMISH_TIME, // and a live raid
    game: null,
  };
  if (room.game) {
    out.game = E.viewFor(room.game, playerIndex(room, seat));
    // How long the raid being fought has left, so every screen counts down alike.
    if (openDuel(room) && room.duelTimer) out.duelClock = { left: Math.max(0, room.duelUntil - Date.now()), total: DUEL_CLOCK };
    if (conn.boardId !== room.game.id) {
      out.board = room.game.board;
      conn.boardId = room.game.id;
    }
  } else {
    conn.boardId = null;
  }
  return out;
}

function push(room, conn) {
  try {
    conn.res.write('data: ' + JSON.stringify(payloadFor(room, conn)) + '\n\n');
  } catch (err) {
    room.conns.delete(conn);
  }
}
function broadcast(room) { for (const c of room.conns) push(room, c); }

// Something about the table changed: tell everyone, save it, let bots react.
function changed(room) {
  room.rev++;
  room.touched = Date.now();
  scheduleDuel(room); // first, so what is sent out carries the clock
  scheduleArena(room);
  broadcast(room);
  save();
  scheduleBackup(room);
  scheduleBots(room);
}

// ------------------------------------------------------------------ the raid duel clock

// The rules keep no time (see "raid duels" in game/engine.js): the clock is
// here. It is not saved, so a duel that was being fought when the server
// stopped gets a fresh clock when the table comes back.
function openDuel(room) {
  const g = room.game;
  return g && g.phase === 'play' && g.turn && g.turn.step === 'duel' ? g.duel || { id: 0 } : null;
}
function scheduleDuel(room) {
  const duel = openDuel(room);
  if (duel && room.duelTimer && room.duelFor === duel.id) return; // already running for this one
  clearTimeout(room.duelTimer);
  room.duelTimer = null;
  room.duelFor = null;
  if (!duel) return;
  room.duelFor = duel.id;
  room.duelUntil = Date.now() + DUEL_CLOCK;
  room.duelTimer = setTimeout(() => duelTick(room), DUEL_CLOCK + DUEL_GRACE);
}
function duelTick(room) {
  room.duelTimer = null;
  if (rooms.get(room.code) !== room || !openDuel(room)) return;
  const snapshot = JSON.stringify(room.game);
  try {
    E.settleDuel(room.game);
  } catch (err) {
    room.game = JSON.parse(snapshot); // never leave a half-settled raid behind
    console.error('Unexpected error while settling a raid duel', err);
    return;
  }
  changed(room);
}

// ------------------------------------------------------------------ live raids

// The rules only open a live raid and take its result (see "live raids" in
// game/engine.js); the fight is in public/arena.js. Here it is kept going: a
// step every ARENA_TICK, after which every screen is sent a picture of the
// field. /arena carries both directions over WebSocket, with the original
// stream and POSTs as fallback. None of it is saved, so a raid fought when the
// server stopped starts over when the table comes back.
function openSkirmish(room) {
  const g = room.game;
  return g && g.phase === 'play' && g.turn && g.turn.step === 'skirmish' ? g.skirmish || { id: 0 } : null;
}
function stopArena(room) {
  if (room.arena) clearInterval(room.arena.timer); // also stops the one-off timer of a fight among bots
  for (const c of room.conns) {
    if (c.ws) c.ws.close();
    c.ws = null;
    c.steered = 0;
    c.casts = undefined;
  }
  room.arena = null;
}
function scheduleArena(room) {
  const k = openSkirmish(room);
  if (k && room.arena && room.arena.id === k.id) return; // already being fought
  stopArena(room);
  if (!k) return;
  const setup = E.skirmishSetup(room.game);
  const a = { id: k.id, run: crypto.randomBytes(6).toString('hex'), sim: null, timer: null, last: Date.now(), gone: new Map() };
  if (!setup || setup.auto.length === setup.sides.flat().length + (setup.watch ? setup.watch.length : 0)) { // (whoever watches an attack from a boat counts too)
    // Only bots in it (or nothing to fight over): they have it out among
    // themselves, and the table hears how it went.
    room.arena = a;
    a.timer = setTimeout(() => {
      if (room.arena === a) settleArena(room, setup ? arena.outcome(arena.play(setup)) : {});
    }, 700);
    return;
  }
  if (!room.conns.size) return; // with nobody at the table the raid waits for the first page to come back
  room.arena = a;
  a.sim = arena.create({ ...setup, time: SKIRMISH_TIME ? SKIRMISH_TIME / 1000 : setup.time, ready: SKIRMISH_READY / 1000 });
  a.timer = setInterval(() => arenaTick(room, a), ARENA_TICK);
}
function arenaTick(room, a) {
  if (room.arena !== a || rooms.get(room.code) !== room) return clearInterval(a.timer);
  if (!openSkirmish(room)) return stopArena(room);
  const now = Date.now();
  const dt = Math.min(0.25, Math.max(0, (now - a.last) / 1000));
  a.last = now;
  // The game steers for a bot, and for a player whose page has been gone for a moment.
  for (const f of a.sim.figures.concat(a.sim.boats)) {
    const p = room.game.players[f.pi];
    const here = !p.bot && isConnected(room, room.seats.find((s) => s.id === p.id) || {});
    if (here) { a.gone.delete(f.pi); continue; }
    if (!a.gone.has(f.pi)) a.gone.set(f.pi, now);
    if (p.bot || now - a.gone.get(f.pi) > 1500) arena.away(a.sim, f.pi);
  }
  try {
    arena.step(a.sim, dt);
    arena.remember(a.sim);
  } catch (err) {
    console.error('Unexpected error in a live raid', err);
    return settleArena(room, {});
  }
  // The picture differs by side (-1 for somebody who only watches): see frame() in public/arena.js.
  const made = {};
  for (const c of room.conns) {
    // Keep the last frame ordered with the table result on the same stream.
    const ws = !a.sim.over && c.ws && c.ws.readyState === WebSocket.OPEN ? c.ws : null;
    if (!a.sim.over && (ws ? ws.bufferedAmount : c.res.writableLength) > 16384) continue;
    const pi = playerIndex(room, seatByToken(room, c.token));
    const fig = pi < 0 ? null : a.sim.figures.find((f) => f.pi === pi);
    const boat = pi < 0 || fig ? null : arena.boatOf(a.sim, pi); // (whoever watches an attack steers a boat)
    const view = fig ? fig.side : -1;
    if (!made[view]) made[view] = { ...arena.frame(a.sim, view), run: a.run };
    const frame = fig || boat ? { ...made[view], control: arena.controls(fig || boat, c.casts) } : made[view];
    if (c.steered) { frame.ack = c.steered; frame.elapsed = frame.t - c.steeredAt; }
    const data = JSON.stringify(frame);
    if (ws) ws.send(data);
    else c.res.write('event: arena\ndata: ' + data + '\n\n');
  }
  if (a.sim.over) settleArena(room, arena.outcome(a.sim));
}
// `how` is how the fight ended: { loot, haul }, and after an attack on a neighbour's buildings `hurt` (see outcome() in public/arena.js).
function settleArena(room, how) {
  stopArena(room);
  const snapshot = JSON.stringify(room.game);
  try {
    E.settleSkirmish(room.game, how.loot || [], how.haul || [], how.hurt || []);
  } catch (err) {
    room.game = JSON.parse(snapshot); // never leave a half-settled raid behind
    console.error('Unexpected error while settling a live raid', err);
    return;
  }
  changed(room);
}
// A player steers their figure: "go there" (x, y), "strike" (s) and "use an
// ability" (a: 1 for the small one, 2 for the big one). Whoever watches an
// attack steers a boat: "go there", "hold a rock back for this figure" (ra) and
// "throw it at this figure" (rt). The call names the stream of the page it
// comes from, which says who is steering.
function steer(conn, q) {
  const room = conn.room;
  const a = rooms.get(room.code) === room ? room.arena : null;
  if (!a || !a.sim || String(a.id) !== q.get('i') || !room.conns.has(conn)) return false;
  if (q.has('run') && q.get('run') !== a.run) return false;
  const pi = playerIndex(room, seatByToken(room, conn.token));
  if (pi < 0 || room.game.players[pi].bot) return false;
  conn.seen = Date.now();
  // Two calls can overtake each other on the way: an older "go there" must not undo a newer one.
  const n = Number(q.get('n')), x = Number(q.get('x')), y = Number(q.get('y'));
  const fresh = q.has('x') && q.has('y') && Number.isFinite(x) && Number.isFinite(y)
    && Number.isSafeInteger(n) && n > conn.steered;
  if (fresh) {
    conn.steered = n;
    conn.steeredAt = Math.round(a.sim.t * 1000);
  }
  const strike = q.get('s') === '1', small = q.get('a') === '1', big = q.get('a') === '2';
  const figure = (k) => (/^\d$/.test(q.get(k) || '') ? Number(q.get(k)) : undefined);
  const aim = figure('ra'), hurl = figure('rt');
  if (!fresh && !strike && !small && !big && aim === undefined && hurl === undefined) return true;
  if ((small || big) && Number.isSafeInteger(n) && n > 0) {
    const slot = big ? 1 : 0;
    conn.casts ||= [0, 0];
    if (n <= conn.casts[slot]) return true;
    conn.casts[slot] = n;
  }
  // The client names the instant it displayed, never a target or position.
  // Bound its age by measured round trip plus interpolation, and a hard cap.
  const t = Number(q.get('t')), age = Math.round(a.sim.t * 1000) - t;
  const budget = Math.min(arena.REWIND_MS, (conn.ws?.rtt ?? 80) + 90);
  const viewTime = strike && q.has('t') && Number.isSafeInteger(t) && t >= 0 && age >= 0 && age <= budget ? t : undefined;
  return arena.input(a.sim, pi, {
    x: fresh ? x : NaN, y: fresh ? y : NaN, strike, small, big, viewTime,
    heading: q.has('h') ? Number(q.get('h')) : undefined,
    aim, hurl,
  });
}

// ------------------------------------------------------------------ bots

function scheduleBots(room) {
  if (room.botTimer || !room.game) return;
  const next = bot.nextBotAction(room.game);
  if (!next) return;
  const quick = ['respondTrade', 'discard', 'duelPick'].includes(next.action.type);
  room.botTimer = setTimeout(() => botTick(room), quick ? 500 : 950);
}
function botTick(room) {
  room.botTimer = null;
  const game = room.game;
  if (!game || rooms.get(room.code) !== room) return;
  const next = bot.nextBotAction(game);
  if (!next) return;
  const snapshot = JSON.stringify(game);
  try {
    E.applyAction(game, next.pi, next.action);
  } catch (err) {
    console.warn('Bot move refused (' + err.message + '), using a fallback.', JSON.stringify(next.action));
    room.game = JSON.parse(snapshot);
    try {
      E.applyAction(room.game, next.pi, bot.fallbackAction(room.game, next.pi));
    } catch (err2) {
      console.warn('Bot fallback refused too:', err2.message);
      room.game = JSON.parse(snapshot);
      return; // leave it; the host can take the seat over from the menu
    }
  }
  changed(room);
}

// ------------------------------------------------------------------ requests from players

class Refuse extends Error {}
const refuse = (m) => { throw new Refuse(m); };

function requireHost(room, seat) {
  const host = hostSeat(room);
  if (!seat || !host || host.id !== seat.id) refuse('Only the host can do that.');
}

// Requests about one table. Each gets (room, seat, msg, token).
const HANDLERS = {
  join(room, seat, msg, token) {
    const name = cleanName(msg.name);
    if (!name) refuse('Please enter a name.');
    if (seat) {
      if (room.game) refuse('You are already in this game.');
      seat.name = uniqueName(room, name, seat.id);
      if (freeColor(room, msg.color, seat.id) === msg.color) seat.color = msg.color;
      return;
    }
    // A friend who lost their connection or switched device takes their seat back by name.
    const old = humans(room).find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (room.game) {
      if (!old) refuse('A game is being played. To rejoin, enter exactly the name you were playing with.');
      if (isConnected(room, old)) refuse(old.name + ' is still connected from another device.');
      old.token = token;
      const p = room.game.players.find((x) => x.id === old.id);
      if (p) p.bot = false; // they are back: stop the bot that was covering for them
      return;
    }
    if (old && !isConnected(room, old)) { old.token = token; return; }
    if (room.seats.length >= seatLimit(modeOf(room))) refuse(fullText(modeOf(room)));
    room.seats.push({ id: 's' + (++room.seq), token, name: uniqueName(room, name, null), color: freeColor(room, msg.color, null), bot: false, hero: freeHero(room.seats) });
  },

  // The character you fight live raids as. The host chooses for the bots.
  hero(room, seat, msg) {
    if (!seat) refuse('Join the table first.');
    if (room.game) refuse('Characters are locked once the game starts.');
    if (!arena.isHero(msg.hero)) refuse('Unknown character.');
    let target = seat;
    if (typeof msg.id === 'string' && msg.id !== seat.id) {
      requireHost(room, seat);
      target = room.seats.find((s) => s.id === msg.id && s.bot);
      if (!target) refuse('You can only choose for yourself and for bots.');
    }
    target.hero = msg.hero;
  },

  color(room, seat, msg) {
    if (!seat) refuse('Join the table first.');
    if (room.game) refuse('Colours are locked once the game starts.');
    const mode = modeOf(room);
    if (!COLORS.includes(msg.color)) refuse('Unknown colour.');
    if (!palette(mode).includes(msg.color)) refuse('That colour is not in play in a ' + mode.name + ' game.');
    const holder = room.seats.find((s) => s.id !== seat.id && s.color === msg.color);
    if (holder) {
      // Taking a bot's colour swaps with it. In a team game that is how you change
      // sides at a full table, and the host may swap with anyone.
      const host = hostSeat(room);
      if (!holder.bot && !(mode.teams && host && host.id === seat.id)) {
        refuse(mode.teams ? holder.name + ' has that place. The host can swap with anyone.' : 'Somebody already has that colour.');
      }
      holder.color = seat.color;
    }
    seat.color = msg.color;
  },

  // Host: deal everyone onto teams at random.
  shuffleTeams(room, seat) {
    requireHost(room, seat);
    if (room.game) refuse('The game has already started.');
    const mode = modeOf(room);
    if (!mode.teams) refuse('There are no teams in a free-for-all.');
    const teams = teamsOf(mode);
    const places = [0, 1].flatMap((k) => teams.map((t) => t.colors[k])); // one per team first, so sides stay even
    const order = room.seats.map((s) => [Math.random(), s]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    order.forEach((s, i) => { s.color = places[i]; });
  },

  leave(room, seat) {
    if (!seat) return;
    if (room.game) refuse('You cannot leave in the middle of a game. The host can hand your seat to a bot.');
    room.seats = room.seats.filter((s) => s.id !== seat.id);
  },

  addBot(room, seat) {
    requireHost(room, seat);
    if (room.game) refuse('The game has already started.');
    if (room.seats.length >= seatLimit(modeOf(room))) refuse(fullText(modeOf(room)));
    const used = new Set(room.seats.map((s) => s.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'Bot';
    room.seats.push({ id: 's' + (++room.seq), token: null, name, color: freeColor(room, null, null), bot: true, hero: freeHero(room.seats) });
  },

  removeSeat(room, seat, msg) {
    requireHost(room, seat);
    if (room.game) refuse('The game has already started.');
    if (msg.id === seat.id) refuse('Use Leave to leave the table yourself.');
    room.seats = room.seats.filter((s) => s.id !== msg.id);
  },

  options(room, seat, msg) {
    requireHost(room, seat);
    if (room.game) refuse('The game has already started.');
    const next = E.normalizeOptions({ ...room.options, ...(msg.options && typeof msg.options === 'object' ? msg.options : {}) });
    const mode = styles.mode(next.mode);
    const extra = room.seats.length - seatLimit(mode);
    if (extra > 0) refuse(mode.name + ' is for ' + seatLimit(mode) + ' players. Remove ' + extra + (extra > 1 ? ' players' : ' player') + ' first.');
    room.options = next;
    fitColors(room);
  },

  start(room, seat) {
    requireHost(room, seat);
    if (room.game) refuse('The game has already started.');
    if (room.seats.length < 2) refuse('You need at least 2 players. Add a friend or a bot.');
    const mode = modeOf(room);
    if (mode.teams) {
      if (room.seats.length !== seatLimit(mode)) refuse(mode.name + ' needs exactly ' + seatLimit(mode) + ' players. Add a friend or a bot.');
      fitColors(room);
    }
    try {
      room.game = E.createGame(room.seats.map((s) => ({
        id: s.id, name: s.name, color: s.color, bot: s.bot, hero: s.hero, team: mode.teams ? styles.teamOfColor(s.color) : undefined,
      })), room.options);
    } catch (err) {
      if (err instanceof E.GameError) refuse(err.message);
      throw err;
    }
  },

  action(room, seat, msg) {
    if (!room.game) refuse('There is no game in progress.');
    const pi = playerIndex(room, seat);
    if (pi < 0) refuse('You are watching this game, not playing it.');
    const snapshot = JSON.stringify(room.game);
    try {
      E.applyAction(room.game, pi, msg.action);
    } catch (err) {
      if (err instanceof E.GameError) refuse(err.message);
      room.game = JSON.parse(snapshot); // never leave a half-applied move behind
      console.error('Unexpected error while applying', JSON.stringify(msg.action), err);
      refuse('Something went wrong with that move. Nothing was changed.');
    }
  },

  // Host hands a human seat to a bot (friend dropped out) or gives it back.
  seatBot(room, seat, msg) {
    requireHost(room, seat);
    if (!room.game) refuse('There is no game in progress.');
    const target = room.seats.find((s) => s.id === msg.id);
    if (!target || target.bot) refuse('That seat cannot be changed.');
    const p = room.game.players.find((x) => x.id === target.id);
    if (!p) refuse('That seat is not in this game.');
    p.bot = !!msg.bot;
  },

  // Buzz the phone of whoever everyone is waiting for.
  nudge(room, seat, msg) {
    if (!room.game) refuse('There is no game in progress.');
    const pi = playerIndex(room, seat);
    if (pi < 0) refuse('Only players can nudge.');
    const target = room.seats.find((s) => s.id === msg.id);
    const ti = playerIndex(room, target);
    if (ti < 0 || ti === pi || !E.actors(room.game).includes(ti)) refuse('Nobody is waiting for them right now.');
    if (room.game.players[ti].bot) refuse('A bot is playing for them, no need to nudge.');
    if (!isConnected(room, target)) refuse(target.name + ' is offline. The host can let a bot cover for them (Menu, then Seats).');
    const now = Date.now();
    if (now - (room.lastNudge.get(target.id) || 0) < 8000) refuse('Give them a few seconds.');
    room.lastNudge.set(target.id, now);
    const data = 'event: nudge\ndata: ' + JSON.stringify({ from: seat.name }) + '\n\n';
    for (const c of room.conns) {
      if (c.token === target.token) { try { c.res.write(data); } catch (e) { /* their stream just closed */ } }
    }
    return { quiet: true };
  },

  // A player whose seat was handed to a bot takes it back.
  takeBack(room, seat) {
    if (!room.game) refuse('There is no game in progress.');
    const p = seat && !seat.bot ? room.game.players.find((x) => x.id === seat.id) : null;
    if (!p) refuse('You are not playing in this game.');
    p.bot = false;
  },

  endGame(room, seat) {
    requireHost(room, seat);
    if (!room.game) return { quiet: true };
    room.game = null;
  },
};

// Requests that are not about a table the browser is sitting at.
const createdBy = new Map(); // address -> [times]: keeps one visitor from filling the server with tables
const LOBBY = {
  create(msg, token, ip) {
    const now = Date.now();
    const mine = (createdBy.get(ip) || []).filter((t) => now - t < HOUR);
    if (mine.length >= 30) refuse('You have opened a lot of tables. Please try again later.');
    if (!makeSpace()) refuse('The server is full right now. Please try again later.');
    mine.push(now);
    createdBy.set(ip, mine);
    const room = createRoom();
    save();
    return { code: room.code };
  },

  // "Which tables am I sitting at?" for the start page. A browser can hold a
  // different seat key per table (see "Play on another device").
  mine(msg, token) {
    const keys = new Map();
    if (Array.isArray(msg.seats)) {
      for (const s of msg.seats.slice(0, 30)) {
        const code = s && normalizeCode(s.t);
        if (code && typeof s.token === 'string' && TOKEN_RE.test(s.token)) keys.set(code, s.token);
      }
    }
    const tables = [];
    for (const room of rooms.values()) {
      const seat = seatByToken(room, keys.get(room.code) || token);
      if (!seat) continue;
      tables.push({
        code: room.code, you: seat.name, names: room.seats.map((s) => s.name),
        state: !room.game ? 'lobby' : room.game.phase === 'over' ? 'over' : 'playing', touched: room.touched,
      });
    }
    tables.sort((a, b) => b.touched - a.touched);
    return { tables: tables.slice(0, 12) };
  },

  // A browser hands back its sealed copy of a table the server has lost (or
  // holds an older version of).
  restore(msg) {
    const data = unseal(msg.blob);
    if (!data) refuse('That saved copy could not be read by this server.');
    const have = rooms.get(data.code);
    if (have && have.rev >= data.rev) return { code: data.code, restored: false };
    if (!have && !makeSpace()) refuse('The server is full right now. Please try again later.');
    const room = have || runtime({});
    clearTimeout(room.botTimer);
    room.botTimer = null;
    clearTimeout(room.duelTimer);
    room.duelTimer = null;
    stopArena(room);
    Object.assign(room, data, { touched: Date.now() });
    room.sealed = null;
    room.replies.clear();
    rooms.set(room.code, room);
    console.log('  Table ' + room.code + ' was restored from a player\'s copy.');
    scheduleDuel(room);
    scheduleArena(room);
    broadcast(room);
    save();
    scheduleBots(room);
    return { code: room.code, restored: true };
  },
};

function handle(msg, ip) {
  if (!msg || typeof msg !== 'object') refuse('Bad request.');
  const token = msg.token;
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) refuse('Bad request.');
  if (typeof msg.type !== 'string') refuse('Bad request.');
  if (Object.prototype.hasOwnProperty.call(LOBBY, msg.type)) return { ok: true, ...LOBBY[msg.type](msg, token, ip) };
  if (!Object.prototype.hasOwnProperty.call(HANDLERS, msg.type)) refuse('Unknown request.');

  const room = rooms.get(normalizeCode(msg.t));
  if (!room) return { ok: false, gone: true, error: 'This table is not on the server any more.' };

  // A browser that never heard the answer (bad signal) sends the same request
  // again with the same id: answer again, but do not do it twice.
  const rid = typeof msg.rid === 'string' && /^[A-Za-z0-9]{6,32}$/.test(msg.rid) ? msg.rid : null;
  const last = rid && room.replies.get(token);
  if (last && last.rid === rid) return last.out;

  let out = { ok: true };
  let quiet = false;
  try {
    const extra = HANDLERS[msg.type](room, seatByToken(room, token), msg, token);
    quiet = !!(extra && extra.quiet);
  } catch (err) {
    if (!(err instanceof Refuse)) throw err;
    out = { ok: false, error: err.message };
  }
  if (rid) {
    room.replies.set(token, { rid, out });
    if (room.replies.size > 64) room.replies.delete(room.replies.keys().next().value);
  }
  if (out.ok && !quiet) changed(room);
  return out;
}

// ------------------------------------------------------------------ http

// Behind a hosting service the caller's address arrives in a header.
function addressOf(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim().slice(0, 64);
  return req.socket.remoteAddress || 'unknown';
}
const hits = new Map(); // address -> { n, since }
const steers = new Map(); // the same for steering in a live raid, which comes in many times a second
function tooFast(ip, seen = hits, most = 400) {
  const now = Date.now();
  let h = seen.get(ip);
  if (!h || now - h.since > 10000) { h = { n: 0, since: now }; seen.set(ip, h); }
  return ++h.n > most; // per 10 seconds; a whole table behind one address stays far below this
}

const VENDOR = path.join(PUBLIC, 'vendor');
const packed = new Map(); // vendor file -> its gzipped bytes

function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (e) { res.writeHead(400); return res.end(); }
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  // The libraries in /vendor are large and carry their version in their name:
  // they go out compressed, and a browser may keep them for good.
  const vendor = file.startsWith(VENDOR + path.sep);
  const zip = vendor && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  const send = (data, zipped) => {
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': vendor ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...(vendor ? { Vary: 'Accept-Encoding' } : null), ...(zipped ? { 'Content-Encoding': 'gzip' } : null), ...SECURITY_HEADERS,
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  };
  if (zip && packed.has(file)) return send(packed.get(file), true);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    if (!zip) return send(data, false);
    zlib.gzip(data, { level: 9 }, (failed, small) => {
      if (failed) return send(data, false);
      packed.set(file, small);
      send(small, true);
    });
  });
}

function openStream(req, res, url) {
  const token = url.searchParams.get('token') || '';
  if (!TOKEN_RE.test(token)) { res.writeHead(400); return res.end(); }
  if (streams >= MAX_STREAMS) { res.writeHead(503); return res.end(); }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 1500\n\n');
  const room = rooms.get(normalizeCode(url.searchParams.get('t')));
  if (!room) {
    // The browser answers this by handing back its sealed copy, if it has one.
    return res.end('event: gone\ndata: {}\n\n');
  }
  req.socket.setNoDelay(true);
  res.on('error', () => { /* a write to a stream that has gone must never stop the server */ });
  const conn = { id: crypto.randomBytes(12).toString('hex'), res, token, room, boardId: null, seen: Date.now(), steered: 0 };
  const same = [...room.conns].filter((c) => c.token === token);
  while (same.length >= MAX_STREAMS_PER_PLAYER) {
    // Out of the table at once: the broadcast below must not write to a stream that was just ended.
    const old = same.shift();
    room.conns.delete(old);
    try { old.res.end(); } catch (e) { /* closed */ }
  }
  room.conns.add(conn);
  streamsById.set(conn.id, conn);
  streams++;
  res.write('event: hello\ndata: ' + JSON.stringify({ cid: conn.id }) + '\n\n');
  req.on('close', () => {
    streams--;
    streamsById.delete(conn.id);
    room.conns.delete(conn);
    if (rooms.get(room.code) === room) broadcast(room);
  });
  // The browser says which version its copy holds: ask for it if it is newer
  // than ours, send ours if it is older.
  const theirs = Number(url.searchParams.get('rev')) || 0;
  if (theirs > room.rev) res.write('event: stale\ndata: ' + JSON.stringify({ rev: room.rev }) + '\n\n');
  scheduleDuel(room); // a raid that is being fought always has its clock running
  scheduleArena(room);
  broadcast(room); // everyone sees the newcomer as connected
  if (theirs < room.rev) sendBackup(room, conn);
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch (e) { res.writeHead(400); return res.end(); }

  // Also what a hosting service calls to see that the game is up, and what
  // open pages call now and then so a free host does not put it to sleep.
  if (url.pathname === '/healthz' || url.pathname === '/ping') {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    return res.end('ok');
  }

  if (req.method === 'GET' && url.pathname === '/events') return openStream(req, res, url);

  // "Still here" from an open page (see STREAM_TIMEOUT).
  if (url.pathname === '/beat') {
    const conn = streamsById.get(url.searchParams.get('c') || '');
    if (conn) conn.seen = Date.now();
    res.writeHead(conn ? 204 : 410, { 'Cache-Control': 'no-store' });
    return res.end();
  }

  // What a player steers in a live raid. Nothing comes back: the next picture
  // of the field shows what it did.
  if (req.method === 'POST' && url.pathname === '/arena') {
    const conn = streamsById.get(url.searchParams.get('c') || '');
    const code = tooFast(addressOf(req), steers, 4000) ? 429 : !conn ? 410 : steer(conn, url.searchParams) ? 204 : 409;
    res.writeHead(code, { 'Cache-Control': 'no-store' });
    req.resume();
    return res.end();
  }

  if (req.method === 'POST' && url.pathname === '/api') {
    const ip = addressOf(req);
    if (tooFast(ip)) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ ok: false, error: 'Too many requests. Slow down a little.' }));
    }
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 700000) { tooBig = true; req.destroy(); } else chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return;
      let out;
      try {
        out = handle(JSON.parse(Buffer.concat(chunks).toString('utf8')), ip);
      } catch (err) {
        if (err instanceof Refuse) out = { ok: false, error: err.message };
        else if (err instanceof SyntaxError) out = { ok: false, error: 'Bad request.' };
        else { console.error(err); out = { ok: false, error: 'Server error.' }; }
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out));
    });
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url.pathname);
  res.writeHead(405);
  res.end();
});

// One short-lived socket per authenticated page, only during its live raid.
// The existing stream owns the seat and stays open for normal table events.
const raidSockets = new WebSocketServer({ noServer: true, maxPayload: 512, perMessageDeflate: false });
server.on('upgrade', (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url, 'http://x');
    if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return socket.destroy();
  } catch { return socket.destroy(); }
  const c = streamsById.get(url.searchParams.get('c'));
  const a = c?.room.arena;
  if (url.pathname !== '/arena' || !a?.sim || !c.room.conns.has(c) || url.searchParams.get('run') !== a.run
      || c.ws || tooFast(addressOf(req))) return socket.destroy();
  raidSockets.handleUpgrade(req, socket, head, (ws) => {
    c.ws = ws;
    let pingAt = 0;
    const ping = () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (pingAt) return ws.terminate();
      pingAt = Date.now();
      ws.ping(String(pingAt));
    };
    ws.on('pong', (data) => {
      if (pingAt && String(data) === String(pingAt)) {
        ws.rtt = Math.max(0, Date.now() - pingAt);
        pingAt = 0;
      }
    });
    const timer = setInterval(ping, 2000);
    ping();
    const drop = () => ws.terminate();
    c.res.once('close', drop);
    ws.on('error', drop);
    ws.on('close', () => {
      clearInterval(timer);
      c.res.off('close', drop);
      if (c.ws === ws) c.ws = null;
    });
    ws.on('message', (data, binary) => {
      if (binary || c.ws !== ws || c.room.arena !== a || tooFast(addressOf(req), steers, 4000)) return drop();
      const q = new URLSearchParams(data.toString());
      q.set('i', String(a.id));
      steer(c, q);
    });
  });
});

// Heartbeat keeps phone connections alive and lets clients notice a dead stream.
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    for (const c of room.conns) {
      if (now - c.seen > STREAM_TIMEOUT) { c.res.destroy(); continue; } // its "close" handler tidies up
      try { c.res.write('event: hb\ndata: 1\n\n'); } catch (e) { room.conns.delete(c); }
    }
  }
}, Math.min(10000, Math.max(250, STREAM_TIMEOUT / 4))).unref();

setInterval(() => {
  sweep();
  const now = Date.now();
  for (const seen of [hits, steers]) for (const [ip, h] of seen) if (now - h.since > 60000) seen.delete(ip);
  for (const [ip, list] of createdBy) if (!list.some((t) => now - t < HOUR)) createdBy.delete(ip);
}, 10 * MINUTE).unref();

// ------------------------------------------------------------------ startup

function localAddresses() {
  const out = { tailscale: [], lan: [] };
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const a of ifs[name]) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [x, y] = a.address.split('.').map(Number);
      if (x === 100 && y >= 64 && y <= 127) out.tailscale.push(a.address);
      else out.lan.push(a.address);
    }
  }
  return out;
}

// Ask the Tailscale app for this machine's name and address (works even when the
// network interface list does not show them).
function tailscaleInfo(cb) {
  const bins = ['tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];
  const tryNext = (i) => {
    if (i >= bins.length) return cb(null);
    execFile(bins[i], ['status', '--json'], { timeout: 2500, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) return tryNext(i + 1);
      try {
        const j = JSON.parse(stdout);
        const self = j.Self || {};
        cb({
          running: j.BackendState === 'Running',
          name: (self.DNSName || '').replace(/\.$/, '') || null,
          ips: (self.TailscaleIPs || []).filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)),
        });
      } catch (e) { tryNext(i + 1); }
    });
  };
  tryNext(0);
}

// The visit has to come in from outside, through the public address: that is
// the traffic the host counts. Only the first failure of a run is reported.
function keepAwake() {
  if (!KEEP_AWAKE) return;
  if (!/^https?:\/\//.test(PUBLIC_URL)) return console.log('  Keep-awake is off: it needs a public address (PUBLIC_URL).\n');
  console.log('  Keep-awake is on: the server will not go to sleep.\n');
  let failing = false;
  setInterval(() => {
    fetch(PUBLIC_URL + '/healthz', { signal: AbortSignal.timeout(20000) }).then((r) => {
      if (!r.ok) throw new Error('answer ' + r.status);
      failing = false;
    }).catch((err) => {
      if (!failing) console.error('Keep-awake visit failed: ' + err.message);
      failing = true;
    });
  }, KEEP_AWAKE_EVERY);
}

load();
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error('\nPort ' + PORT + ' is already in use. Try: PORT=' + (PORT + 1) + ' node server.js\n');
  else console.error(err);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  for (const room of rooms.values()) { scheduleDuel(room); scheduleArena(room); scheduleBots(room); }
  if (PUBLIC_URL) {
    // Hosted: the page's own address is the one to share.
    console.log('\n  Tidewrights is running at ' + PUBLIC_URL + ' (port ' + PORT + ').\n');
    keepAwake();
    return;
  }
  const addr = localAddresses();
  const p = PORT === 80 ? '' : ':' + PORT;
  tailscaleInfo((ts) => {
    const tsIps = [...new Set(addr.tailscale.concat(ts ? ts.ips : []))];
    const urls = [];
    if (ts && ts.name) urls.push({ label: 'Tailscale', url: 'http://' + ts.name + p });
    for (const a of tsIps) urls.push({ label: 'Tailscale', url: 'http://' + a + p });
    for (const a of addr.lan) urls.push({ label: 'Same Wi-Fi', url: 'http://' + a + p });
    shareUrls = urls;
    console.log('\n  Tidewrights is running.\n');
    console.log('  On this computer:      http://localhost' + p);
    for (const u of urls) console.log('  ' + (u.label === 'Tailscale' ? 'Friends on Tailscale:  ' : 'Same Wi-Fi / network:  ') + u.url);
    if (!ts) console.log('\n  Tailscale was not found on this computer.');
    else if (!ts.running) console.log('\n  Tailscale is installed but NOT connected right now.\n  Turn it on, and friends can use the Tailscale address above.');
    console.log('\n  Open it, start a table, and send friends the invite link it shows.');
    console.log('  Press Ctrl+C to stop. Games are saved automatically.\n');
    for (const room of rooms.values()) broadcast(room);
  });
});

// Stopping (Ctrl+C, a redeploy, the host putting the server to sleep): write
// the save file and hand every connected player the latest sealed copy first.
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  if (saveTimer) { clearTimeout(saveTimer); saveNow(); }
  for (const room of rooms.values()) if (room.backupTimer) sendBackup(room);
  setTimeout(() => process.exit(0), 200);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
