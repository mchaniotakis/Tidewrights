'use strict';
/* Tidewrights - browser client. Draws the table the server describes and sends
   the player's choices back. All rules live on the server. */
(() => {

// ------------------------------------------------------------------ constants

let rules = TideStyles.get();
const capitalize = (word) => word[0].toUpperCase() + word.slice(1);
const buildName = (kind) => capitalize(rules.terms[kind]) + (kind === 'lore' ? ' card' : '');
const costText = (cost) => Object.entries(cost).map(([res, count]) => count + ' ' + res).join(' + ');
const COLORS = { red: '#e23b3b', blue: '#2f74e6', orange: '#f5821f', violet: '#9156ea', white: '#f6f2e6', black: '#2a2f38' };
const COLOR_ORDER = ['red', 'blue', 'orange', 'violet', 'white', 'black'];
const LORE = {
  scout: { name: 'Scout', icon: 'scout', text: 'Move the fog to any tile and raid one neighbour there. You may play it before you roll. Send out 3 scouts to become the Fogwarden.' },
  bounty: { name: 'Bounty', icon: 'bounty', text: 'Take any 2 resources from the supply.' },
  surveyor: { name: 'Surveyor', icon: 'surveyor', get text() { return `Build 2 ${rules.terms.walkways} for free this turn.`; } },
  toll: { name: 'Toll', icon: 'toll', get text() { return 'Name a resource. Every ' + (teamPlay() ? 'opponent' : 'other player') + ' hands you up to 2 of it.'; } },
  heirloom: { name: 'Heirloom', icon: 'heirloom', text: 'Worth 1 renown. It stays secret until the game ends and never needs to be played.' },
  training: { name: 'Training', icon: 'training', text: 'Your character learns one thing for the rest of the game, and is stronger for it in every raid: a third heart, abilities that are ready sooner, or mastery of its own trait. Each can be learned once.' },
};
// The cards a game has: Training only where raids are fought live.
const loreTypes = (live) => Object.keys(LORE).filter((t) => t !== 'training' || live);
const BUILD = ['walkway', 'hut', 'keep', 'lore'];
const ATTACK_LOOT = { hut: 2, keep: 3 }; // how many cards an attack on a neighbour can take (see "attacks" in game/engine.js)
// How many seconds a live raid is fought for at this table. (A game from before that could be chosen has half a minute.)
const raidSecsOf = (secs) => (S.skirmishTime > 0 ? Math.round(S.skirmishTime / 1000) : secs); // (an attack on a neighbour has a length of its own)
const raidSecs = () => (S.skirmishTime > 0 ? Math.round(S.skirmishTime / 1000) : S.game ? S.game.options.raidTime || 30 : S.options.raidTime || 60);
// How a raid is settled: the host chooses in the lobby.
const RAID_HINTS = {
  live: 'Fought live: everybody lands on the island with their character',
  duel: 'Fought with picks: strike a store, guard a store',
  plain: 'A raid takes one random card',
};
const SVGNS = 'http://www.w3.org/2000/svg';
const ODDS = { 1: 'about 1 roll in 36', 2: 'about 1 roll in 18', 3: 'about 1 roll in 12', 4: 'about 1 roll in 9', 5: 'about 1 roll in 7, the most often of all' };
const NUDGE_AFTER = 20000; // a Nudge button appears once someone has kept the table waiting this long
let quietTimer = null;

// ------------------------------------------------------------------ tiny DOM helpers

const $ = (sel, root = document) => root.querySelector(sel);

function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
}
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const k of Object.keys(props)) {
      const v = props[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, kids);
  return el;
}
function sv(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
  }
  append(el, kids);
  return el;
}
// A resource is always shown on the colour of the tile it comes from, and a
// hut or keep on the same pale disc it stands on when it is on the board.
const TILE_OF = {};
for (const style of TideStyles.all) for (const t of Object.values(style.terrain)) if (t.res) TILE_OF[t.res] = t;
function ic(name, cls, color) {
  const tile = TILE_OF[name];
  const token = cls === 'piece' && (name === 'hut' || name === 'keep');
  const use = sv('use', { href: '#i-' + name });
  const s = sv('svg', { class: 'ic i-' + name + (tile ? ' chip' : '') + (cls ? ' ' + cls : '') }, use);
  if (tile || token) {
    const r = tile ? 17 : 15.5;
    s.setAttribute('viewBox', '-20 -20 40 40');
    for (const [k, v] of [['x', -r], ['y', -r], ['width', r * 2], ['height', r * 2]]) use.setAttribute(k, v);
  }
  if (tile) s.style.background = 'linear-gradient(160deg,' + tile.a + ',' + tile.b + ')';
  if (color) s.style.color = color;
  return s;
}
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const sumCards = (c) => rules.resources.reduce((s, r) => s + (c[r] || 0), 0);
function listText(parts) {
  if (parts.length <= 1) return parts.join('');
  return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}
// Opening the page with ?p=2, ?p=3 ... makes this tab a separate player, so one
// person can try a whole table alone in several tabs (see play.sh).
const PARAMS = new URLSearchParams(location.search);
const TEST_PLAYER = (() => {
  const p = PARAMS.get('p');
  return p && /^[A-Za-z0-9]{1,8}$/.test(p) ? p : '';
})();
// The table this page is showing comes from the address: /?t=KELP42
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;
const cleanCode = (raw) => String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const CODE = CODE_RE.test(cleanCode(PARAMS.get('t'))) ? cleanCode(PARAMS.get('t')) : '';
const BAD_CODE = !CODE && !!PARAMS.get('t');
const LOCAL_HOST = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
function go(code) {
  const q = [];
  if (code) q.push('t=' + code);
  if (TEST_PLAYER) q.push('p=' + TEST_PLAYER);
  location.href = '/' + (q.length ? '?' + q.join('&') : '');
}
function store(key, value) {
  const k = 'tidewrights.' + (TEST_PLAYER ? TEST_PLAYER + '.' : '') + key;
  try {
    if (value === undefined) return localStorage.getItem(k);
    localStorage.setItem(k, value);
  } catch (e) { /* private mode: carry on without saving */ }
  return null;
}
function unstore(key) {
  try { localStorage.removeItem('tidewrights.' + (TEST_PLAYER ? TEST_PLAYER + '.' : '') + key); } catch (e) { /* ignore */ }
}
function storeJson(key, value) {
  if (value !== undefined) { store(key, JSON.stringify(value)); return null; }
  try { return JSON.parse(store(key) || 'null'); } catch (e) { return null; }
}

// What this browser remembers about the tables it has sat at: a line for the
// start page, and the sealed copy the server hands out after every move. If the
// server ever forgets the table, the copy is sent back and play carries on.
function knownTables() {
  const t = storeJson('tables');
  return t && typeof t === 'object' && !Array.isArray(t) ? t : {};
}
function forgetTable(code) {
  const t = knownTables();
  delete t[code];
  storeJson('tables', t);
  unstore('backup.' + code);
}
function rememberTable(code, info) {
  const t = knownTables();
  const old = t[code];
  if (old && old.you === info.you && old.state === info.state && String(old.names) === String(info.names) && Date.now() - old.t < 60000) return;
  t[code] = Object.assign(info, { t: Date.now() });
  const codes = Object.keys(t).sort((a, b) => t[b].t - t[a].t);
  for (const c of codes.slice(8)) { delete t[c]; unstore('backup.' + c); unstore('seat.' + c); }
  storeJson('tables', t);
}
function readBackup(code) {
  const b = storeJson('backup.' + code);
  return b && typeof b.blob === 'string' && b.rev > 0 ? b : null;
}

// Animations are on unless the player switches them off in the menu.
function calm() { return store('motion') === 'off'; }
function applyMotion() { document.documentElement.classList.toggle('calm', calm()); }

// ------------------------------------------------------------------ state

const S = {
  token: null,
  seats: [], options: {}, hostId: null, you: null, urls: [],
  game: null, board: null, boardId: null, builtBoardId: null,
  duelEnds: 0, duelTotal: 0, // the clock of the raid being fought: when it runs out (on this page's clock) and how long it is
  duelTime: 8000, // how long the server gives a raid
  skirmishTime: 0, // and a live raid, where the server overrides what the table chose (0: it does not)
  sound: store('sound') !== 'off',
  ui: null,
  online: false,
  loaded: false, // the table has arrived at least once
  gone: false,   // the server does not have this table and we hold no copy of it
  mine: null,    // start page: the tables the server says we sit at
};
function freshUi() {
  return {
    color: null, picked: false, spectate: false,
    mode: null, sel: null, freeOff: null,
    modal: null, modalKey: null,
    tradeTab: 'bank', bankGive: null, bankWant: null, give: {}, want: {}, gift: {},
    discard: {}, pick: [],
    hideOver: false,
    lastLogN: 0, diceKey: '', lastDice: null, freshRoll: false,
    prevHand: null, handDelta: {}, known: null, fresh: new Set(),
    info: null, recent: new Map(),
    counterFor: null, cGive: {}, cWant: {}, quietKey: '', quietSince: Date.now(),
    duelMine: null, // { id, picks }: my picks in the raid being fought, shown before the server has answered
    reveal: null,   // the raid whose outcome is on show
  };
}
S.ui = freshUi();

// ------------------------------------------------------------------ networking

let es = null;
let lastBeat = 0;
let busy = false;
let retryTimer = null;
let fails = 0;
let downSince = 0;
let restoring = false;
let streamId = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setOnline(on) {
  S.online = on;
  if (on) downSince = 0;
  else if (!downSince) downSince = Date.now();
  renderBanner();
}
function renderBanner() {
  const el = $('#offline');
  const waitScreen = CODE && !S.loaded && !S.gone;
  el.hidden = !CODE || S.gone || (S.online && !restoring) || (waitScreen && !restoring);
  const slow = downSince && Date.now() - downSince > 7000;
  el.textContent = restoring ? 'Bringing your table back\u2026' : slow ? 'Still trying\u2026 the server may be waking up (up to a minute)' : 'Reconnecting\u2026';
  if (waitScreen) $('#wait-text').textContent = restoring ? 'Bringing your table back\u2026' : slow ? 'Waking the server up. This can take up to a minute\u2026' : 'Opening the table\u2026';
}
setInterval(() => { if (CODE && (!S.online || !S.loaded)) renderBanner(); }, 2000);

function connect() {
  if (!CODE || S.gone) return;
  clearTimeout(retryTimer);
  if (es) es.close();
  streamId = null;
  const b = readBackup(CODE);
  const mine = new EventSource('/events?t=' + CODE + '&token=' + encodeURIComponent(S.token) + '&rev=' + (b ? b.rev : 0));
  es = mine;
  lastBeat = Date.now();
  mine.onopen = () => { lastBeat = Date.now(); fails = 0; };
  mine.onmessage = (ev) => {
    lastBeat = Date.now();
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    msg.at = performance.now(); // a raid's clock counts from here, even if the state has to wait behind the dice
    setOnline(true);
    onState(msg);
  };
  mine.addEventListener('hb', () => { lastBeat = Date.now(); });
  mine.addEventListener('hello', (ev) => {
    try { if (mine === es) streamId = JSON.parse(ev.data).cid || null; } catch (e) { /* ignore */ }
  });
  // A live raid: a picture of the field, many times a second.
  mine.addEventListener('arena', (ev) => {
    lastBeat = Date.now();
    let f = null;
    try { f = JSON.parse(ev.data); } catch (e) { return; }
    if (mine === es) onArena(f, performance.now());
  });
  mine.addEventListener('nudge', (ev) => {
    lastBeat = Date.now();
    let d = {};
    try { d = JSON.parse(ev.data) || {}; } catch (e) { /* ignore */ }
    onNudge(d);
  });
  // The server hands out a sealed copy of the table after every move...
  mine.addEventListener('backup', (ev) => {
    lastBeat = Date.now();
    try {
      const d = JSON.parse(ev.data);
      if (d && typeof d.blob === 'string' && d.rev > 0) storeJson('backup.' + CODE, { rev: d.rev, blob: d.blob });
    } catch (e) { /* ignore */ }
  });
  // ...and asks for it back when it has lost the table, or holds an older one.
  mine.addEventListener('gone', () => { mine.close(); tableGone(); });
  mine.addEventListener('stale', () => { giveBackup(); });
  mine.onerror = () => {
    if (mine !== es) return;
    setOnline(false);
    // The browser retries by itself after a network blip. When it gives up
    // (the server answered with an error, as a sleeping host does) we retry,
    // a little slower each time.
    if (mine.readyState === 2) {
      fails++;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, Math.min(8000, 700 * 2 ** Math.min(fails, 4)) + Math.random() * 400);
    }
  };
}
function reconnectIfStale(limit) {
  if (!CODE || S.gone || !es || document.hidden) return;
  if (es.readyState === 2 || Date.now() - lastBeat > limit) connect();
}
setInterval(() => reconnectIfStale(25000), 5000);
// Coming back to the page (phone unlocked, tab switched, signal back): check at once.
document.addEventListener('visibilitychange', () => reconnectIfStale(12000));
// Leaving the page (closing it, following a link) says goodbye at once, so the
// others see it straight away; coming back to it reconnects.
window.addEventListener('pagehide', () => { if (es) es.close(); });
window.addEventListener('pageshow', () => reconnectIfStale(12000));
window.addEventListener('online', () => reconnectIfStale(0));
window.addEventListener('offline', () => { if (CODE && S.loaded) setOnline(false); });
// Every so often the page tells the server it is still there. That is how
// the others see who has really dropped out (a phone that lost its signal
// cannot say goodbye), and it keeps a free host from putting the server to sleep.
async function beat() {
  const mine = es;
  if (!CODE || S.gone || !mine || mine.readyState !== 1 || !streamId) return;
  try {
    const r = await fetch('/beat?c=' + encodeURIComponent(streamId), { cache: 'no-store' });
    if (r.status === 410 && mine === es) connect(); // the server had given up on this stream
  } catch (e) { /* the stream watchdog deals with a dead connection */ }
}
setInterval(beat, 25000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) beat(); });

// One request to the server. Tries again when the answer never arrives; the
// request id lets the server see that it is the same request, so a move is
// never made twice.
async function post(body, tries) {
  for (let i = 0; ; i++) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl && setTimeout(() => ctl.abort(), 9000);
    try {
      const r = await fetch('/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctl ? ctl.signal : undefined,
      });
      if (r.status >= 500) throw new Error('server');
      return await r.json();
    } catch (e) {
      if (i + 1 >= (tries || 1)) return null;
      await sleep(600 * (i + 1) * (i + 1));
    } finally {
      clearTimeout(timer);
    }
  }
}
function requestId() {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
async function send(type, data) {
  const j = await post({ token: S.token, t: CODE, rid: requestId(), type, ...(data || {}) }, 3);
  if (!j) { toast('Connection problem. Please try again.', 'err'); return false; }
  if (j.gone) { tableGone(); return false; }
  if (!j.ok) toast(j.error || 'That did not work.', 'err');
  return !!j.ok;
}
// Game moves go one at a time so a double tap can never send a move twice.
async function act(action) {
  if (busy || rollHold) return false;
  busy = true;
  try { return await send('action', { action }); } finally { busy = false; }
}

// The server no longer has this table (it restarted on a host that keeps no
// files). Hand back our sealed copy; without one, the table is gone.
async function tableGone() {
  if (restoring || S.gone) return;
  const b = readBackup(CODE);
  if (b) {
    restoring = true;
    renderBanner();
    const r = await post({ token: S.token, type: 'restore', blob: b.blob }, 3);
    restoring = false;
    renderBanner();
    if (r && r.ok) { connect(); return; }
    if (!r) { clearTimeout(retryTimer); retryTimer = setTimeout(connect, 2500); return; }
  }
  forgetTable(CODE);
  S.gone = true;
  if (es) es.close();
  render();
}
async function giveBackup() {
  const b = readBackup(CODE);
  if (b) await post({ token: S.token, type: 'restore', blob: b.blob }, 2);
}

// Someone at the table is waiting for me.
function onNudge(d) {
  toast((typeof d.from === 'string' && d.from ? d.from : 'Someone') + ' is waiting for you!');
  tone([784, 659, 784], 0.12, 0.14);
  if (navigator.vibrate) { try { navigator.vibrate([220, 110, 220]); } catch (e) { /* ignore */ } }
  for (const el of [$('#turn-pill'), $('#panel .hud-msg')]) {
    if (!el) continue;
    el.classList.remove('buzz');
    void el.offsetWidth;
    el.classList.add('buzz');
  }
}
// The human players everyone is waiting for (not me, not bots, not offline).
function nudgeTargets(g) {
  if (!g || g.you < 0 || g.phase === 'over') return [];
  return g.waiting.filter((i) => {
    const seat = seatOf(g.players[i]);
    return i !== g.you && !g.players[i].bot && seat && seat.connected;
  });
}
async function nudge(list) {
  const g = S.game;
  if (!g) return;
  S.ui.quietSince = Date.now();
  armQuietTimer();
  const done = [];
  for (const i of list) if (await send('nudge', { id: g.players[i].id })) done.push(g.players[i].name);
  if (done.length) toast('Nudged ' + listText(done) + '.');
  if (S.game) renderPanel();
}
function armQuietTimer() {
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => {
    if (!S.game || $('#screen-game').hidden) return;
    S.ui.handDelta = {};
    renderPanel();
  }, NUDGE_AFTER + 60);
}

// ------------------------------------------------------------------ sound + notifications

let actx = null;
function tone(freqs, gap = 0.13, vol = 0.11) {
  if (!S.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    let t = actx.currentTime + 0.01;
    for (const f of freqs) {
      const o = actx.createOscillator();
      const g = actx.createGain();
      o.type = 'triangle';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
      o.connect(g);
      g.connect(actx.destination);
      o.start(t);
      o.stop(t + 0.28);
      t += gap;
    }
  } catch (e) { /* no audio available */ }
}
// A die knocking on the table: a very short burst of filtered noise.
let knock = null;
function clack(strength) {
  if (!S.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state !== 'running') return;
    if (!knock) {
      knock = actx.createBuffer(1, Math.round(actx.sampleRate * 0.045), actx.sampleRate);
      const d = knock.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
    }
    const src = actx.createBufferSource();
    src.buffer = knock;
    src.playbackRate.value = 0.8 + Math.random() * 0.45;
    const band = actx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1500 + Math.random() * 1000;
    band.Q.value = 0.8;
    const gain = actx.createGain();
    gain.gain.value = Math.min(0.26, 0.03 + strength * 0.011);
    src.connect(band);
    band.connect(gain);
    gain.connect(actx.destination);
    src.start();
  } catch (e) { /* no audio available */ }
}
window.addEventListener('pointerdown', () => {
  if (!S.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
  } catch (e) { /* ignore */ }
}, { passive: true });

function toast(text, kind) {
  const box = $('#toasts');
  const el = h('div', { class: 'toast' + (kind ? ' ' + kind : ''), text });
  box.append(el);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => el.remove(), 3500);
}

// ------------------------------------------------------------------ incoming state

// A roll is not shown the moment it arrives. The dice are thrown first, and the
// table (hand, log, payouts) catches up when they come to rest. Whatever else
// the server sends in the meantime waits its turn behind the roll.
let rollHold = null;   // { msg, rest, timer } while the dice are in the air
let landed3d = false;  // the state being applied was just shown by the 3D dice
let rollAsked = false; // I pressed Roll and the answer is still on its way

function rolledIn(msg) {
  const g = msg.game, old = S.game;
  if (!g || !old || g.id !== old.id || !g.turn || !g.turn.dice) return null;
  return g.turn.number + ':' + g.turn.dice.join('+') !== S.ui.diceKey ? g.turn.dice : null;
}
// Where the dice fly to once they have been read: their slots in the corner.
function diceSlots() {
  const els = document.querySelectorAll('#dice .die');
  if (els.length < 2 || $('#dice').hidden) return null;
  return [...els].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, size: r.width }; });
}
function throwDice(dice, msg) {
  if (calm() || document.hidden || $('#screen-game').hidden || !window.Dice3D || !Dice3D.ready()) return false;
  const res = Dice3D.roll(dice, {
    canvas: $('#dice3d'), mine: msg.game.turn.player === msg.game.you, onHit: clack, target: diceSlots,
    onDone: () => { diceAt = null; $('#dice3d').style.transform = ''; },
  });
  if (!res) return false;
  diceAt = { cx: V.cx, cy: V.cy, scale: V.scale, off: V.off, offX: V.offX, W: V.W, H: V.H }; // they stay on this spot of the map
  rollHold = { msg, rest: [], timer: setTimeout(landDice, res.ms) };
  $('#dice').classList.add('waiting');
  renderPanel();
  return true;
}
function landDice() {
  const hold = rollHold;
  if (!hold) return;
  clearTimeout(hold.timer);
  rollHold = null;
  rollAsked = false;
  if (S.gone) return;
  landed3d = true;
  try { applyState(hold.msg); } finally { landed3d = false; }
  for (const m of hold.rest) onState(m);
}
// A page that goes out of sight stops drawing: show the result straight away.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && rollHold) { Dice3D.stop(); landDice(); }
});
function onState(msg) {
  if (rollHold) { rollHold.rest.push(msg); return; }
  const dice = rolledIn(msg);
  if (dice && throwDice(dice, msg)) return;
  rollAsked = false;
  applyState(msg);
}

function applyState(msg) {
  const prev = S.game;
  S.seats = msg.seats || [];
  S.options = msg.options || {};
  S.hostId = msg.hostId;
  S.you = msg.you;
  S.urls = msg.urls || [];
  S.loaded = true;
  if (msg.board && msg.game) { S.board = msg.board; S.boardId = msg.game.id; }
  S.game = msg.game;
  S.duelEnds = msg.duelClock ? (msg.at || performance.now()) + msg.duelClock.left : 0;
  S.duelTotal = msg.duelClock ? msg.duelClock.total : 0;
  if (msg.duelTime > 0) S.duelTime = msg.duelTime;
  S.skirmishTime = msg.skirmishTime > 0 ? msg.skirmishTime : 0;
  rules = TideStyles.get((S.game ? S.game.options : S.options).style);
  // A live raid on screen that the table no longer knows (the game was ended,
  // or the raid was over before this page heard of it) is put away.
  const fresh = !S.game || !prev || prev.id !== S.game.id;
  if (ar && ar.practice) { // a practice raid goes on while the table waits in the lobby: until the game begins, or my seat is gone
    if (S.game || !S.seats.some((x) => x.id === S.you)) { closeArena(); if (S.game) toast('The game has begun.'); }
  } else if (fresh || (ar && !ar.over && !(S.game.skirmish && S.game.skirmish.id === ar.id))) closeArena();
  if (fresh) arSeen = 0;
  const mySeat = S.seats.find((x) => x.id === S.you);
  if (mySeat) rememberTable(CODE, { you: mySeat.name, names: S.seats.map((x) => x.name), state: !S.game ? 'lobby' : S.game.phase === 'over' ? 'over' : 'playing' });

  if (!S.game) {
    const keep = { color: S.ui.color, picked: S.ui.picked };
    S.ui = Object.assign(freshUi(), keep);
    S.builtBoardId = null;
  } else {
    const same = prev && prev.id === S.game.id;
    if (!same) {
      const keep = { color: S.ui.color, spectate: S.ui.spectate };
      S.ui = Object.assign(freshUi(), keep);
    }
    noticeChanges(same ? prev : null, S.game);
  }
  tidyUi();
  render();
  arenaBanner(); // which cards a raid took arrives with the table, after the fight's last picture
  if (S.game && S.ui.freshRoll) playRollFx();
}

function pieceKeys(g) {
  const out = new Set();
  for (const e of Object.keys(g.walkways)) out.add('w' + e);
  for (const v of Object.keys(g.buildings)) out.add(g.buildings[v].kind[0] + v);
  out.add('f' + g.fog);
  return out;
}

// Compare the new state with the last one to drive sounds, toasts and animations.
function noticeChanges(prev, g) {
  const ui = S.ui;
  const me = g.you;

  const topN = g.log.length ? g.log[g.log.length - 1].n : 0;
  if (prev) {
    // (how a raid went is not said over the raid's own screen, which is telling it: the line is in the log afterwards)
    for (const e of g.log) if (e.n > ui.lastLogN && e.personal && !(ar && /\braids?\b/.test(e.text))) toast(e.text);
  }
  ui.lastLogN = topN;

  const waitingNow = me >= 0 && g.phase !== 'over' && g.waiting.includes(me);
  const waitingBefore = prev && prev.phase !== 'over' && prev.waiting.includes(prev.you);
  // A raid has begun and I am in it: it gets a call of its own, as there are only seconds to answer.
  const raided = !!(prev && ((g.duel && g.duel.side && (!prev.duel || prev.duel.id !== g.duel.id))
    || (g.skirmish && g.skirmish.role && (!prev.skirmish || prev.skirmish.id !== g.skirmish.id))));
  if (raided) {
    tone([659, 523, 659, 784], 0.09, 0.13);
    if (navigator.vibrate) { try { navigator.vibrate([70, 50, 180]); } catch (e) { /* ignore */ } }
  } else if (prev && waitingNow && !waitingBefore) {
    tone([523, 784]);
    if (navigator.vibrate) { try { navigator.vibrate(120); } catch (e) { /* ignore */ } }
  }
  document.title = waitingNow ? '\u25B6 ' + (g.skirmish && g.skirmish.attack ? 'Attack!' : g.duel || g.skirmish ? 'Raid!' : 'Your turn') + ' \u00B7 Tidewrights' : 'Tidewrights';

  // How long the table has been quiet (drives the Nudge button).
  const quietKey = g.id + '|' + topN + '|' + g.waiting.join(',') + '|' + (g.trade ? g.trade.id + JSON.stringify(g.trade.responses) : '');
  if (quietKey !== ui.quietKey) { ui.quietKey = quietKey; ui.quietSince = Date.now(); armQuietTimer(); }

  // A heads-up one turn before mine.
  const seats = g.players.length;
  if (prev && me >= 0 && seats > 2 && g.phase === 'play' && prev.phase === 'play'
    && g.turn.player !== prev.turn.player && (g.turn.player + 1) % seats === me) toast('You are up next.');

  const dice = g.turn && g.turn.dice;
  const key = dice ? g.turn.number + ':' + dice.join('+') : ui.diceKey;
  ui.freshRoll = !!(prev && dice && key !== ui.diceKey);
  ui.diceKey = key;
  if (dice) ui.lastDice = dice.slice();
  if (ui.freshRoll) tone([330, 392], 0.07, 0.06);

  if (g.trade && g.trade.from === me) {
    const before = prev && prev.trade && prev.trade.id === g.trade.id ? prev.trade.responses : {};
    for (const k of Object.keys(g.trade.responses)) {
      if (g.trade.responses[k] === 'accept' && before[k] !== 'accept') {
        toast(g.players[k].name + ' accepts your offer.');
        ui.modal = { type: 'trade' };
        ui.tradeTab = 'players';
      }
    }
    const nowC = g.trade.counters || {};
    const oldC = prev && prev.trade && prev.trade.id === g.trade.id ? prev.trade.counters || {} : {};
    for (const k of Object.keys(nowC)) {
      if (JSON.stringify(nowC[k]) !== JSON.stringify(oldC[k])) {
        toast(g.players[k].name + ' sends a counter-offer.');
        ui.modal = { type: 'trade' };
        ui.tradeTab = 'players';
      }
    }
  }
  if (prev && prev.phase !== 'over' && g.phase === 'over') {
    ui.hideOver = false;
    tone([523, 659, 784, 1047], 0.15);
  }

  ui.handDelta = {};
  const hand = me >= 0 ? g.players[me].hand : null;
  if (hand && ui.prevHand) for (const r of rules.resources) ui.handDelta[r] = hand[r] - ui.prevHand[r];
  ui.prevHand = hand ? { ...hand } : null;

  const keys = pieceKeys(g);
  ui.fresh = new Set();
  if (ui.known) for (const k of keys) if (!ui.known.has(k)) ui.fresh.add(k);
  ui.known = keys;
  const now = Date.now();
  for (const k of ui.fresh) if (k[0] !== 'f') ui.recent.set(k, now);

  if (ui.freshRoll) announceRoll(g);

  // A raid was just settled: show the whole table how it went. (One from an
  // earlier turn, met on coming back to the page, is old news.)
  const raid = g.lastDuel;
  if (prev && raid && g.turn && raid.turn === g.turn.number && (!prev.lastDuel || prev.lastDuel.id !== raid.id)) showReveal(raid);
}

// Drop any selection or dialog that no longer makes sense.
function tidyUi() {
  const g = S.game;
  const ui = S.ui;
  if (!g) return;
  const me = g.you;
  const myMain = g.phase === 'play' && g.turn.player === me && g.turn.step === 'main';
  if (!myMain) ui.mode = null;
  if (g.turn && ui.freeOff !== null && ui.freeOff !== g.turn.number) ui.freeOff = null;
  const pl = placement();
  if (!pl) ui.sel = null;
  else if (ui.sel && (ui.sel.kind !== pl.kind || !pl.ids.includes(ui.sel.id))) ui.sel = null;
  if (pl && !pl.ids.length && ui.mode) ui.mode = null;
  if (pl && pl.kind === 'fog') ui.info = null;
  if (ui.modal && ui.modal.type === 'trade' && !myMain) ui.modal = null;
  if (ui.modal && ui.modal.type === 'seats' && !isHost()) ui.modal = null;
  if (ui.modal && ui.modal.type === 'counter' && !(g.phase === 'play' && g.trade && me >= 0 && g.trade.from !== me)) ui.modal = null;
  if (!(g.phase === 'play' && g.turn.step === 'discard' && g.turn.discards[me])) ui.discard = {};
  if (ui.duelMine && !(g.duel && g.duel.id === ui.duelMine.id)) ui.duelMine = null;
  if (me >= 0) {
    const hand = g.players[me].hand;
    for (const r of rules.resources) if ((ui.give[r] || 0) > hand[r]) ui.give[r] = hand[r];
    for (const r of rules.resources) if ((ui.gift[r] || 0) > hand[r]) ui.gift[r] = hand[r];
    if (ui.tradeTab === 'mate' && mateOf(g) < 0) ui.tradeTab = 'bank';
    if (ui.bankGive && hand[ui.bankGive] < g.rates[ui.bankGive]) ui.bankGive = null;
  }
}

const isHost = () => !!S.you && S.you === S.hostId;
const colorOf = (p) => COLORS[p.color] || '#888';
const seatOf = (p) => S.seats.find((s) => s.id === p.id);

// ------------------------------------------------------------------ teams

// The mode the table is set to (lobby), and whether the game on screen has teams.
const lobbyMode = () => TideStyles.mode(S.options.mode);
const teamPlay = () => (S.game ? !!S.game.teams : lobbyMode().teams > 0);
const allyOf = (g, i) => !!g.teams && g.you >= 0 && i !== g.you && g.players[i].team === g.players[g.you].team;
const mateOf = (g) => g.players.findIndex((_, i) => allyOf(g, i));
const iWon = (g) => g.you >= 0 && (g.winners || [g.winner]).includes(g.you);
// A team is shown as its two colours side by side.
function teamDot(t) {
  const [a, b] = TideStyles.teams[t].colors.map((c) => COLORS[c]);
  return h('span', { class: 'dot duo', style: 'background:linear-gradient(115deg,' + a + ' 50%,' + b + ' 50%)' });
}
function winText(g, long) {
  const mine = iWon(g);
  if (g.teams) {
    const team = g.teams[g.players[g.winner].team];
    if (!long) return (mine && g.you >= 0 ? 'Your team wins' : team.name + ' win') + '!';
    return mine ? 'Your team won the game!' : team.name + ' won the game.';
  }
  if (!long) return (mine ? 'You win' : g.players[g.winner].name + ' wins') + '!';
  return mine ? 'You won the game!' : g.players[g.winner].name + ' won the game.';
}

// What, if anything, the player should be tapping on the board right now.
function placement() {
  const g = S.game;
  if (!g || g.phase === 'over') return null;
  const me = g.you;
  if (me < 0) return null;
  const hn = g.hints;
  if (g.phase === 'setup') {
    if (g.current !== me) return null;
    return g.setup.step === 'hut' ? { kind: 'hut', ids: hn.huts, setup: true } : { kind: 'walkway', ids: hn.walkways, setup: true };
  }
  const t = g.turn;
  if (t.player !== me) return null;
  if (t.step === 'fog') return { kind: 'fog', ids: hn.fog };
  if (t.step !== 'main') return null;
  let mode = S.ui.mode;
  if (!mode && t.free > 0 && hn.walkways.length && S.ui.freeOff !== t.number) mode = 'walkway';
  if (mode === 'walkway') return { kind: 'walkway', ids: hn.walkways, free: t.free };
  if (mode === 'hut') return { kind: 'hut', ids: hn.huts };
  if (mode === 'keep') return { kind: 'keep', ids: hn.keeps };
  return null;
}
function placementAction(pl, id) {
  if (pl.setup) return pl.kind === 'hut' ? { type: 'placeHut', v: id } : { type: 'placeWalkway', e: id };
  if (pl.kind === 'fog') return { type: 'moveFog', hex: id };
  if (pl.kind === 'walkway') return { type: 'build', kind: 'walkway', e: id };
  return { type: 'build', kind: pl.kind, v: id };
}
function tapSpot(kind, id) {
  const pl = placement();
  if (!pl || pl.kind !== kind || !pl.ids.includes(id)) return;
  const sel = S.ui.sel;
  if (sel && sel.kind === kind && sel.id === id) return confirmSpot();
  S.ui.sel = { kind, id };
  tone([660], 0.1, 0.04);
  renderPieces();
  renderPanel();
}
async function confirmSpot() {
  const pl = placement();
  const sel = S.ui.sel;
  if (!pl || !sel) return;
  const ok = await act(placementAction(pl, sel.id));
  if (ok) {
    S.ui.sel = null;
    S.ui.mode = null;
    tone([440, 587], 0.09, 0.07);
  }
}
function cancelPlacement() {
  const g = S.game;
  if (S.ui.sel) S.ui.sel = null;
  else {
    if (!S.ui.mode && g.turn && g.turn.free > 0) S.ui.freeOff = g.turn.number;
    S.ui.mode = null;
  }
  renderPieces();
  renderPanel();
}

// ------------------------------------------------------------------ roll payouts and tap-for-info

// Who gets what from the roll that just happened (the same sum the server did).
function rollGains(g) {
  const out = [];
  if (!S.board || !g.turn || !g.turn.dice) return out;
  const sum = g.turn.dice[0] + g.turn.dice[1];
  for (const hex of S.board.hexes) {
    const res = rules.terrain[hex.terrain].res;
    if (!res || hex.number !== sum || hex.id === g.fog) continue;
    for (const v of hex.verts) {
      const bd = g.buildings[v];
      if (bd) out.push({ hex, owner: bd.owner, res, n: bd.kind === 'keep' ? 2 : 1 });
    }
  }
  return out;
}
function announceRoll(g) {
  const sum = g.turn.dice[0] + g.turn.dice[1];
  if (sum === 7) return toast('A 7! The fog rolls in.');
  if (g.you < 0) return;
  const mine = {};
  for (const x of rollGains(g)) if (x.owner === g.you) mine[x.res] = (mine[x.res] || 0) + x.n;
  const parts = rules.resources.filter((r) => mine[r]).map((r) => mine[r] + ' ' + r);
  if (parts.length) toast('You gathered ' + listText(parts) + '.');
}
function boardToClient(x, y) {
  measureView();
  return { x: V.px + V.W / 2 + V.offX + (x - V.cx) * V.scale, y: V.py + V.H / 2 + V.off + (y - V.cy) * V.scale };
}
// Resource icons fly from the tiles that paid to whoever gathered them.
function playRollFx() {
  const g = S.game;
  if (calm() || document.hidden || !g || $('#screen-game').hidden) return;
  const layer = $('#fx');
  let delay = 0, count = 0;
  // The tiles that pay give a little hop (their glow hops with them).
  const sum = g.turn.dice[0] + g.turn.dice[1];
  const hop = [{ transform: 'translateY(0)' }, { transform: 'translateY(-10px)', offset: 0.28 }, { transform: 'translateY(0)', offset: 0.6 }, { transform: 'translateY(-3px)', offset: 0.78 }, { transform: 'translateY(0)' }];
  try {
    for (const hex of S.board.hexes) {
      if (hex.number === sum && hex.id !== g.fog && tileNodes[hex.id]) tileNodes[hex.id].animate(hop, { duration: 640, easing: 'ease-out' });
    }
    if (layers) for (const node of layers.flash.children) node.animate(hop, { duration: 640, easing: 'ease-out' });
  } catch (e) { /* older browser: no hop */ }
  for (const gain of rollGains(g)) {
    for (let k = 0; k < gain.n && count < 16; k++) {
      const target = gain.owner === g.you
        ? document.querySelector('#panel .hand .res[data-res="' + gain.res + '"]')
        : document.querySelectorAll('#players .pcard')[gain.owner];
      if (!target || !target.getClientRects().length) continue;
      const from = boardToClient(gain.hex.x + (k ? 14 : 0), gain.hex.y - 24);
      const tr = target.getBoundingClientRect();
      const to = { x: clamp(tr.left + tr.width / 2, 0, window.innerWidth), y: tr.top + tr.height / 2 };
      const el = h('div', { class: 'fly' }, ic(gain.res));
      layer.append(el);
      count++;
      const frames = [
        { transform: 'translate(' + from.x + 'px,' + from.y + 'px) scale(.5)', opacity: 0 },
        { transform: 'translate(' + from.x + 'px,' + (from.y - 16) + 'px) scale(1.3)', opacity: 1, offset: 0.2 },
        { transform: 'translate(' + to.x + 'px,' + to.y + 'px) scale(.75)', opacity: 0.95 },
      ];
      try {
        el.animate(frames, { duration: 900, delay, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'both' }).onfinish = () => el.remove();
      } catch (e) { el.remove(); }
      setTimeout(() => el.remove(), 2600);
      delay += 70;
    }
  }
}

function tapInfo(type, id) {
  const pl = placement();
  if (pl && pl.kind === 'fog') return;
  const cur = S.ui.info;
  S.ui.info = cur && cur.type === type && cur.id === id ? null : { type, id };
  renderInfo();
  renderPieces();
}
function closeInfo() {
  S.ui.info = null;
  renderInfo();
  renderPieces();
}
function infoContent(g, inf) {
  const b = S.board;
  const head = (iconName, title, color) => h('div', { class: 'info-head' }, iconName && ic(iconName, null, color), h('span', { text: title }),
    h('button', { class: 'x-btn', 'aria-label': 'Close', text: '\u00D7', onclick: closeInfo }));
  const names = (owners) => listText([...new Set(owners)].map((o) => (o === g.you ? 'you' : g.players[o].name)));
  if (inf.type === 'hex') {
    const hex = b.hexes[inf.id];
    const t = rules.terrain[hex.terrain];
    if (!t.res) return [head('starfish', 'Sandbar'), h('div', { class: 'info-lines' }, h('div', { text: 'Gives nothing. The fog starts the game here.' }))];
    const amounts = {};
    for (const v of hex.verts) { const bd = g.buildings[v]; if (bd) amounts[bd.owner] = (amounts[bd.owner] || 0) + (bd.kind === 'keep' ? 2 : 1); }
    const who = Object.keys(amounts).map((o) => (Number(o) === g.you ? 'you' : g.players[o].name) + ' (' + amounts[o] + ')');
    return [head(t.res, t.name + ': gives ' + t.res), h('div', { class: 'info-lines' },
      h('div', { text: 'Pays when a ' + hex.number + ' is rolled, ' + ODDS[6 - Math.abs(7 - hex.number)] + '.' }),
      h('div', { text: who.length ? 'Gathering here each time: ' + listText(who) + '.' : 'Nobody has built on its corners yet.' }),
      hex.id === g.fog && h('div', { class: 'warn', text: 'The fog is sitting here, so it pays nothing for now.' }))];
  }
  if (inf.type === 'market') {
    const m = b.markets[inf.id];
    const e = b.edges[m.edge];
    const users = [e.a, e.b].map((v) => g.buildings[v]).filter(Boolean).map((bd) => bd.owner);
    return [head(m.type === 'any' ? 'trade' : m.type, 'Market'), h('div', { class: 'info-lines' },
      h('div', { text: m.type === 'any' ? 'Swap 3 of any one resource for 1 of your choice.' : 'Swap 2 ' + m.type + ' for 1 resource of your choice.' }),
      h('div', { text: users.length ? 'Used by ' + names(users) + '.' : `To use it, build a ${rules.terms.hut} on one of the two corners its pier touches.` }))];
  }
  const bd = g.buildings[inf.id];
  if (!bd) return null;
  const owner = g.players[bd.owner];
  const market = b.vertices[inf.id].market;
  return [head(bd.kind, (bd.owner === g.you ? 'Your ' : owner.name + "'s ") + rules.terms[bd.kind], colorOf(owner)), h('div', { class: 'info-lines' },
    allyOf(g, bd.owner) && h('div', { text: owner.name + ` is your teammate: this ${rules.terms[bd.kind]} does not block your ${rules.terms.walkways}.` }),
    bd.hurt > 0 && h('div', { text: 'Broken in an attack: it gathers nothing for the next ' + bd.hurt + (bd.hurt === 1 ? ' roll.' : ' rolls.') }),
    h('div', { text: bd.kind === 'keep' ? 'Worth 2 renown. Gathers 2 from each tile around it and stores 1 extra card through the fog.' : 'Worth 1 renown. Gathers 1 from each tile around it.' }),
    market && h('div', { text: 'Sits on a market corner: ' + (market === 'any' ? '3 of a kind for 1.' : '2 ' + market + ' for 1.') }))];
}
// The small card at the bottom of the map: info about something tapped.
function renderInfo() {
  const box = $('#info');
  const g = S.game;
  let content = null;
  if (g && $('#offer').hidden) {
    if (S.ui.info) content = infoContent(g, S.ui.info);
  }
  box.textContent = '';
  box.hidden = !content;
  if (content) append(box, content);
}

// ------------------------------------------------------------------ played sideways
//
// On a phone the game is played in landscape: the map has the whole screen and
// a raid has a thumb at either end. Somebody at a table who holds the phone
// upright is asked to turn it. Where the browser can do the turning itself
// (full screen on Android) a button offers that; whoever would rather stay
// upright can say so, and is not asked again until the page is opened anew.
const UPRIGHT = window.matchMedia('(orientation: portrait)');
const TOUCH = window.matchMedia('(pointer: coarse)');
let stayUpright = false;
try { stayUpright = sessionStorage.getItem('tidewrights.upright') === '1'; } catch (e) { /* no storage */ }
const isPhone = () => TOUCH.matches && Math.min(window.screen.width, window.screen.height) <= 540;
const canLock = () => !!(document.documentElement.requestFullscreen && window.screen.orientation && window.screen.orientation.lock);
function syncRotate() {
  const atTable = !$('#screen-game').hidden || !$('#screen-lobby').hidden;
  const ask = atTable && !stayUpright && isPhone() && UPRIGHT.matches;
  $('#rotate').hidden = !ask;
  if (ask) $('#rotate-lock').hidden = !canLock();
}
// Full screen, then held in landscape whichever way the phone is turned.
async function lockSideways() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    await window.screen.orientation.lock('landscape');
  } catch (e) {
    toast('Your browser cannot turn the screen by itself: turn the phone instead.', 'err');
  }
  syncRotate();
}
function initRotate() {
  UPRIGHT.addEventListener('change', syncRotate);
  window.addEventListener('resize', syncRotate);
  $('#rotate-lock').addEventListener('click', lockSideways);
  $('#rotate-skip').addEventListener('click', () => {
    stayUpright = true;
    try { sessionStorage.setItem('tidewrights.upright', '1'); } catch (e) { /* no storage */ }
    syncRotate();
  });
}

// ------------------------------------------------------------------ the whole screen
//
// Browser bars take a good part of a phone's screen. Where a page may go full
// screen (Android, iPad) a button does it. An iPhone does not allow that, but a
// page added to the home screen opens without any bars, so there the button
// explains how. Opened from its icon the game has no bars, and no such button.
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const CAN_FILL = !!document.documentElement.requestFullscreen;
const fromIcon = () => navigator.standalone === true || ['standalone', 'fullscreen'].some((m) => window.matchMedia('(display-mode: ' + m + ')').matches);
function fullScreenButton() {
  const on = !!document.fullscreenElement;
  if (!on && (!TOUCH.matches || fromIcon() || !(CAN_FILL || IOS))) return null;
  return h('button', { class: 'btn', text: on ? 'Leave full screen' : 'Full screen', onclick: CAN_FILL ? toggleFullScreen : () => openModal({ type: 'icon' }) });
}
async function toggleFullScreen() {
  try {
    if (document.fullscreenElement) { await document.exitFullscreen(); return; }
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
  } catch (e) {
    toast('Your browser did not allow full screen.', 'err');
    return;
  }
  // A phone is held in landscape too, where the browser can do that.
  if (isPhone() && canLock() && !stayUpright) window.screen.orientation.lock('landscape').catch(() => { /* it turns by hand */ });
}
// An icon opens the address the page had when it was added, and keeps its own
// storage, apart from Safari's. So while the steps are on screen the address
// carries the seat (as in "Play on another device"), and at no other time:
// otherwise sharing the page would give the seat away.
function syncIconAddress(showing) {
  const hash = showing && CODE && S.you ? '#k=' + S.token : '';
  if (location.hash === hash) return;
  try { history.replaceState(null, '', location.pathname + location.search + hash); } catch (e) { /* ignore */ }
}
function modalIcon() {
  return sheet('Full screen', 'menu', [
    h('p', { text: 'An iPhone only hides the browser bars for games on the home screen. It takes a moment:' }),
    h('ol', { class: 'steps' },
      h('li', { text: 'Keep this open and tap the Share button of Safari. It may be behind the \u22EF button.' }),
      h('li', { text: 'Choose \u201CAdd to Home Screen\u201D, then Add.' }),
      h('li', { text: 'Open Tidewrights from its new icon.' })),
    S.you && h('p', { text: 'The icon brings you straight back to your seat at this table.' }),
    S.you && h('p', { class: 'note', text: 'While this is open, the address of the page is your seat. Do not send it to anyone: use the invite link for that.' }),
  ]);
}

// ------------------------------------------------------------------ top-level render

function render() {
  const inGame = !!S.game;
  const seated = !!S.you;
  let screen = 'lobby';
  if (!CODE) screen = BAD_CODE ? 'gone' : 'home';
  else if (S.gone) screen = 'gone';
  else if (!S.loaded) screen = 'wait';
  else if (inGame && (seated || S.ui.spectate)) screen = 'game';
  else if (!seated) screen = 'join';
  for (const n of ['home', 'wait', 'gone', 'join', 'lobby', 'game']) $('#screen-' + n).hidden = n !== screen;
  syncRotate();
  renderBanner();
  if (screen === 'home') renderHome();
  if (screen === 'gone') renderGone();
  if (screen === 'join') renderJoin();
  if (screen === 'lobby') renderLobby();
  if (screen === 'game') renderGame();
  renderModal();
}

// ------------------------------------------------------------------ join + lobby

function takenColors(exceptId) {
  return new Set(S.seats.filter((s) => s.id !== exceptId).map((s) => s.color));
}
// The places still free on the team with the most room (the server seats newcomers the same way).
function openPlace(taken, mode) {
  return TideStyles.teams.slice(0, mode.teams).map((t) => t.colors.filter((c) => !taken.has(c))).sort((a, b) => b.length - a.length)[0][0] || null;
}
function swatches(selected, taken, onPick, list) {
  return (list || COLOR_ORDER).map((c) => h('button', {
    class: 'swatch' + (c === selected ? ' sel' : '') + (taken.has(c) ? ' taken' : ''),
    style: 'background:' + COLORS[c], 'aria-label': c, title: c,
    onclick: () => onPick(c),
  }));
}
function renderJoin() {
  const inGame = !!S.game;
  const note = $('#join-note');
  // Seats whose player has dropped out: one tap takes a seat back.
  const away = S.seats.filter((x) => !x.bot && !x.connected);
  note.hidden = !inGame;
  note.textContent = !inGame ? '' : away.length
    ? 'A game is being played. Were you in it? Tap your name to take your seat back. Otherwise you can watch.'
    : 'A game is being played and everyone in it is connected. You can watch. If you were playing and lost your connection, your name shows up here within a minute or two.';
  $('#join-table').textContent = 'Table ' + CODE;
  const seatsBox = $('#join-seats');
  seatsBox.hidden = !away.length;
  seatsBox.textContent = '';
  append(seatsBox, away.map((x) => h('button', { class: 'btn', onclick: () => send('join', { name: x.name, color: S.ui.color }) },
    h('span', { class: 'dot', style: 'background:' + COLORS[x.color] }), 'I am ' + x.name)));
  $('#join-name').parentElement.hidden = inGame;
  $('#join-btn').hidden = inGame;
  $('#watch-btn').hidden = !inGame;
  const taken = takenColors(null);
  const mode = lobbyMode();
  const teams = TideStyles.teams.slice(0, mode.teams);
  const full = !inGame && S.seats.length >= (mode.teams ? mode.teams * 2 : 6);
  if (mode.teams) {
    // A colour is a place on a team. Unless the player chose one, offer the team with the most room.
    if (!S.ui.picked || taken.has(S.ui.color) || !teams.some((t) => t.colors.includes(S.ui.color))) S.ui.color = openPlace(taken, mode);
  } else if (!S.ui.color || taken.has(S.ui.color)) {
    S.ui.color = COLOR_ORDER.find((c) => !taken.has(c)) || COLOR_ORDER[0];
  }
  $('#join-btn').disabled = full;
  $('#join-btn').textContent = full ? 'The table is full' : 'Join the table';
  const box = $('#join-colors');
  const pick = (c) => { S.ui.color = c; S.ui.picked = true; store('color', c); renderJoin(); };
  box.parentElement.hidden = inGame;
  box.previousElementSibling.textContent = mode.teams ? 'Your team' : 'Your colour';
  box.className = 'swatches' + (mode.teams ? ' by-team' : '');
  box.textContent = '';
  append(box, mode.teams
    ? teams.map((t, k) => h('div', { class: 'team-pick' }, h('small', null, teamDot(k), t.name), swatches(S.ui.color, taken, pick, t.colors)))
    : swatches(S.ui.color, taken, pick));
}
async function doJoin() {
  const input = $('#join-name');
  const name = input.value.trim();
  if (!name) { toast('Please enter a name.', 'err'); input.focus(); return; }
  store('name', name);
  input.blur();
  await send('join', { name, color: S.ui.color });
}

// Where friends can reach this table. On the host's own computer "localhost"
// is useless to them, so the server's Tailscale / Wi-Fi addresses are used.
function inviteLinks() {
  const q = '/?t=' + CODE;
  if (LOCAL_HOST && S.urls.length) return S.urls.slice(0, 2).map((u) => ({ label: u.label, url: u.url + q }));
  return [{ label: 'Invite link', url: location.origin + q }];
}
let qrFor = null; // the link whose QR code is showing
function qrBox(url, caption) {
  const QR = window.TidewrightsQR;
  const m = QR && QR.encode(url);
  if (!m) return h('p', { class: 'muted small-text', text: 'This link is too long for a QR code. Use Copy instead.' });
  const size = m.length + 8;
  return h('div', { class: 'qr' },
    sv('svg', { viewBox: '0 0 ' + size + ' ' + size, role: 'img', 'aria-label': 'QR code', 'shape-rendering': 'crispEdges' },
      sv('rect', { width: size, height: size, fill: '#fff' }), sv('path', { d: QR.path(m, 4), fill: '#000' })),
    h('small', { text: caption }));
}
let linkIndex = 0; // which of the server's addresses the invite box shows
function shareBox(redraw) {
  const links = inviteLinks();
  const link = links[linkIndex % links.length];
  const canShare = typeof navigator.share === 'function';
  const open = qrFor === link.url;
  return h('div', { class: 'share' },
    h('div', { class: 'share-top' }, h('span', { class: 'tag', text: link.label }), h('code', { text: link.url.replace(/^https?:\/\//, '') }),
      links.length > 1 && h('button', { class: 'btn small ghost', text: 'Other', title: 'Show another address for this table', onclick: () => { linkIndex++; qrFor = null; redraw(); } })),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', text: 'Copy link', onclick: () => copyText(link.url) }),
      canShare && h('button', { class: 'btn small', text: 'Share', onclick: () => { navigator.share({ title: 'Tidewrights', text: 'Join my Tidewrights table (code ' + CODE + ')', url: link.url }).catch(() => {}); } }),
      h('button', { class: 'btn small' + (open ? ' primary' : ''), text: open ? 'Hide QR' : 'QR code', onclick: () => { qrFor = open ? null : link.url; redraw(); } })),
    open && qrBox(link.url, 'Point a phone camera here to join'));
}
function copyText(text, message) {
  const done = (ok) => toast(ok ? (message || 'Link copied. Send it to your friends.') : 'Could not copy. Long-press the link instead.', ok ? '' : 'err');
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
    return;
  }
  const ta = h('textarea', { style: 'position:fixed;opacity:0;left:0;top:0' });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  done(ok);
}

// ------------------------------------------------------------------ start page

// The tables this browser sits at: what the server reports, plus any it has
// lost but that this browser still holds a sealed copy of.
function renderHome() {
  const known = knownTables();
  const rows = [];
  const listed = new Set();
  const row = (code, info, saved) => h('button', { class: 'table-row' + (info.state === 'playing' ? ' live' : ''), onclick: () => go(code) },
    h('span', { class: 'code', text: code }),
    h('span', { class: 'who' }, h('b', { text: info.you ? 'You are ' + info.you : 'Your table' }), h('small', { text: (info.names || []).join(', ') })),
    h('span', { class: 'tag' + (info.state === 'playing' ? ' gold' : ''), text: saved ? 'Saved here' : info.state === 'playing' ? 'Playing' : info.state === 'over' ? 'Finished' : 'Lobby' }));
  for (const t of S.mine || []) { rows.push(row(t.code, t, false)); listed.add(t.code); }
  for (const code of Object.keys(known).sort((a, b) => known[b].t - known[a].t)) {
    if (listed.has(code)) continue;
    if (readBackup(code)) rows.push(row(code, known[code], !!S.mine));
    else if (!S.mine) rows.push(row(code, known[code], false));
  }
  const box = $('#home-tables');
  box.hidden = !rows.length;
  box.textContent = '';
  if (rows.length) append(box, [h('span', { text: rows.length > 1 ? 'Your tables' : 'Your table' }), rows]);
  $('#home-new').className = 'btn big' + (rows.length ? '' : ' primary');
}
async function loadMine() {
  const known = knownTables();
  const seats = Object.keys(known).map((c) => ({ t: c, token: store('seat.' + c) })).filter((x) => x.token);
  const r = await post({ type: 'mine', token: S.token, seats }, 2);
  if (!r || !r.ok) return;
  S.mine = r.tables || [];
  const live = new Set(S.mine.map((t) => t.code));
  for (const c of Object.keys(known)) if (!live.has(c) && !readBackup(c)) forgetTable(c);
  render();
}
async function createTable() {
  const btn = $('#home-new');
  if (btn.disabled) return;
  btn.disabled = true;
  const r = await post({ type: 'create', token: S.token }, 2);
  btn.disabled = false;
  if (!r) { toast('Connection problem. Please try again.', 'err'); return; }
  if (!r.ok) { toast(r.error || 'That did not work.', 'err'); return; }
  go(r.code);
}
function joinByCode() {
  const raw = $('#home-code').value;
  const link = /[?&]t=([A-Za-z0-9]+)/.exec(raw); // a whole invite link pasted in works too
  const code = cleanCode(link ? link[1] : raw);
  if (!CODE_RE.test(code)) { toast('Codes have 6 letters and digits, like KELP42.', 'err'); $('#home-code').focus(); return; }
  go(code);
}
function renderGone() {
  $('#gone-title').textContent = BAD_CODE ? 'That code does not look right' : 'This table is not here any more';
  $('#gone-text').textContent = BAD_CODE
    ? 'Table codes have 6 letters and digits, like KELP42. Check the link you were sent.'
    : 'Table ' + CODE + ' has ended, or the code is not quite right. Tables are cleared away when nobody has used them for a while.';
}

// A character for live raids: the six to choose from, and what one of them can do.
function heroPicker(selected, onPick) {
  return h('div', { class: 'heroes' }, A.HERO_IDS.map((id) => h('button', {
    class: 'hero' + (id === selected ? ' sel' : ''), 'aria-pressed': String(id === selected), onclick: () => onPick(id),
  }, heroIcon(id, 2), h('span', { text: A.HEROES[id].name }))));
}
// The picture of one of the three things a character can learn.
function trainIcon(hero, k) {
  return k === 'heart' ? pixIcon('heart') : k === 'drill' ? pixIcon('hourglass') : heroIcon(TidePixels.GEAR[hero].weapon, 2);
}
// The three things a character can learn, each with what it does for this character. What it has learned
// is marked. With `onPick` the others are buttons (and `picked` is the one chosen).
function trainRows(hero, done, picked, onPick) {
  return h('div', { class: 'train-list' + (onPick ? ' pick' : '') }, A.TRAIN_IDS.map((k) => {
    const has = done.includes(k);
    const inside = [h('span', { class: 'ability-pic plain' }, trainIcon(hero, k)),
      h('div', null, h('b', { text: A.TRAINING[k][0] }), has && h('small', { text: ' \u00B7 learned' }), h('div', { class: 'hint', text: A.trainText(hero, k) }))];
    return onPick && !has
      ? h('button', { class: 'train ability' + (picked === k ? ' sel' : ''), 'aria-pressed': String(picked === k), onclick: () => onPick(k) }, inside)
      : h('div', { class: 'train ability' + (has ? ' has' : ' not') }, inside);
  }));
}
// `trained`: what this character has learned in the game so far (in a game: without it the card says nothing of training).
function heroCard(id, trained) {
  const x = A.HEROES[id], wait = A.WAIT[id], kit = A.KIT[id], gear = TidePixels.GEAR[id];
  const quick = trained && trained.includes('drill') ? A.DRILL : 1, secs = (n) => Math.round(n * quick * 10) / 10;
  const mastered = trained && trained.includes('trait');
  // Each line has the picture its button has in a raid: the weapon for what is always so, then the two abilities.
  const row = (pic, tag, what, secs) => h('div', { class: 'ability' },
    h('span', { class: 'ability-pic' + (secs ? '' : ' plain') }, pic),
    h('div', null, h('b', { text: what[0] }), h('small', { text: ' \u00B7 ' + (secs ? tag + ', every ' + secs + ' seconds' : tag) }), h('div', { class: 'hint', text: what[1] })));
  return h('div', { class: 'hero-card' },
    h('div', { class: 'hero-line' }, heroIcon(id, 3), h('div', null, h('b', { text: x.name }), h('span', { text: x.line }))),
    row(heroIcon(gear.weapon, 2), mastered ? 'always, mastered' : 'always', mastered ? [x.passive[0], x.master] : x.passive),
    row(pixIcon(TidePixels.ABILITY_ICON[kit[0]]), 'small', x.small, secs(wait.small)),
    row(pixIcon(TidePixels.ABILITY_ICON[kit[1]]), 'big', x.big, secs(wait.big)),
    trained && h('div', { class: 'trained' }, h('b', { text: 'Training ' }),
      A.TRAIN_IDS.map((k, i) => h('span', { class: 'train-star' + (i < trained.length ? ' on' : '') }, '\u2605')), // a star for each thing learned, of three
      h('span', { class: 'hint', text: trained.length ? ' ' + listText(trained.map((k) => A.TRAINING[k][0])) : ' nothing learned yet' })));
}

function renderLobby() {
  const card = $('#lobby-card');
  const me = S.seats.find((s) => s.id === S.you);
  const host = isHost();
  const hostSeat = S.seats.find((s) => s.id === S.hostId);
  const o = S.options;
  const mode = lobbyMode();
  const limit = mode.teams ? mode.teams * 2 : 6;
  const setOpt = (patch) => send('options', { options: patch });
  const place = (c) => { store('color', c); send('color', { color: c }); };
  const live = o.raids === 'live';
  // The host chooses for a bot: a tap moves it on to the next character.
  const nextHero = (s) => send('hero', { id: s.id, hero: A.HERO_IDS[(A.HERO_IDS.indexOf(s.hero) + 1) % A.HERO_IDS.length] });
  const seatRow = (s, extra) => h('div', { class: 'seat' },
    h('span', { class: 'dot', style: 'background:' + COLORS[s.color] }),
    // The name and the character go together: side by side where there is
    // room, the character under the name on a narrow phone.
    h('span', { class: 'who' },
      h('span', { class: 'name', text: s.name }),
      live && A.isHero(s.hero) && (host && s.bot
        ? h('button', { class: 'tag hero', title: 'Change the character of ' + s.name, onclick: () => nextHero(s) }, heroIcon(s.hero), A.HEROES[s.hero].name)
        : h('span', { class: 'tag hero', title: A.HEROES[s.hero].line }, heroIcon(s.hero), A.HEROES[s.hero].name))),
    // What is said about them and what can be done with them stay together:
    // on the same line where there is room, else all on the next one.
    h('span', { class: 'ctl' },
      s.id === S.you && h('span', { class: 'tag gold', text: 'You' }),
      s.id === S.hostId && h('span', { class: 'tag', text: 'Host' }),
      s.bot && h('span', { class: 'tag', text: 'Bot' }),
      !s.connected && h('span', { class: 'tag red', text: 'Offline' }),
      extra,
      host && s.id !== S.you && h('button', { class: 'x-btn', 'aria-label': 'Remove ' + s.name, text: '\u00D7', onclick: () => send('removeSeat', { id: s.id }) })));
  let rows;
  if (mode.teams) {
    // One box per team, one line per place. A place is a colour: sitting down
    // on it, or swapping with whoever holds it, is how you choose your side.
    rows = TideStyles.teams.slice(0, mode.teams).map((t, k) => {
      const members = t.colors.map((c) => S.seats.find((x) => x.color === c));
      return h('div', { class: 'team-box' },
        h('div', { class: 'team-head' }, teamDot(k), h('span', { text: t.name }), h('span', { class: 'count', text: members.filter(Boolean).length + ' / 2' })),
        t.colors.map((c, j) => {
          const x = members[j];
          if (!x) {
            return h('div', { class: 'seat empty slot' }, h('span', { class: 'dot', style: 'background:' + COLORS[c] }), h('span', { class: 'name', text: 'Empty seat' }),
              me && h('button', { class: 'btn small', text: 'Sit here', onclick: () => place(c) }));
          }
          const swap = me && x.id !== me.id && (x.bot || host);
          return seatRow(x, swap && h('button', { class: 'btn small', text: 'Swap', title: 'Change places with ' + x.name, onclick: () => place(c) }));
        }));
    });
  } else {
    rows = S.seats.map((s) => seatRow(s));
    for (let i = S.seats.length; i < 2; i++) rows.push(h('div', { class: 'seat empty', text: 'Waiting for a player\u2026' }));
  }
  const need = mode.teams ? limit : 2;
  const short = S.seats.length < need;

  const seg = (value, items, onPick) => h('div', { class: 'seg' }, items.map(([v, label]) =>
    h('button', { class: v === value ? 'on' : '', 'aria-pressed': String(v === value), text: label, onclick: host ? () => onPick(v) : null, disabled: !host && v !== value })));

  card.textContent = '';
  append(card, [
    h('div', { class: 'logo' }, h('h2', null, 'Table ', h('span', { class: 'code-big', text: CODE })), h('span', { class: 'tag', style: 'margin-left:auto', text: S.seats.length + ' / ' + limit })),
    h('div', { class: 'field' }, h('span', { text: 'Invite your friends' }), shareBox(renderLobby)),
    h('div', { class: 'seat-list' }, rows),
    me && !mode.teams && h('div', { class: 'field' }, h('span', { text: 'Your colour' }),
      h('div', { class: 'swatches' }, swatches(me.color, takenColors(me.id), place))),
    me && live && A.isHero(me.hero) && h('div', { class: 'field' }, h('span', { text: 'Your character in a raid' }),
      heroPicker(me.hero, (id) => send('hero', { hero: id })), heroCard(me.hero),
      h('button', { class: 'btn practice', onclick: () => openModal({ type: 'practice' }) }, heroIcon(me.hero), 'Practice raid'),
      h('div', { class: 'practice-hint', text: 'Try your character and the controls against bots, while the table fills up.' })),
    h('div', { class: 'opts' },
      h('div', { class: 'opt mode-option' }, h('div', null, 'Mode',
        h('div', { class: 'hint', text: !mode.teams ? 'Everyone for themselves, 2 to 6 players' : (mode.teams === 2 ? 'Two' : 'Three') + ' teams of two, ' + limit + ' players' })),
        seg(mode.id, TideStyles.modes.map((m) => [m.id, m.name]), (v) => setOpt({ mode: v }))),
      h('div', { class: 'opt mode-option' }, h('div', null, 'Style',
        h('div', { class: 'hint mode-resources' }, rules.resources.map((r) => h('span', { title: capitalize(r) }, ic(r))))),
        seg(rules.id, TideStyles.all.map((m) => [m.id, m.name]), (style) => setOpt({ style }))),
      mode.teams
        ? h('div', { class: 'opt' }, h('div', null, 'Team renown to win', h('div', { class: 'hint', text: 'Both teammates added together' })),
          h('div', { class: 'stepper' },
            h('button', { text: '\u2212', disabled: !host, onclick: () => setOpt({ teamTarget: o.teamTarget - 1 }) }),
            h('b', { text: o.teamTarget }),
            h('button', { text: '+', disabled: !host, onclick: () => setOpt({ teamTarget: o.teamTarget + 1 }) })))
        : h('div', { class: 'opt' }, h('div', null, 'Renown to win', h('div', { class: 'hint', text: 'Higher means a longer game' })),
          h('div', { class: 'stepper' },
            h('button', { text: '\u2212', disabled: !host, onclick: () => setOpt({ target: o.target - 1 }) }),
            h('b', { text: o.target }),
            h('button', { text: '+', disabled: !host, onclick: () => setOpt({ target: o.target + 1 }) }))),
      h('div', { class: 'opt' }, h('div', null, 'Map size', h('div', { class: 'hint', text: 'Auto fits the number of players' })),
        seg(o.mapSize, [['small', 'Small'], ['auto', 'Auto'], ['large', 'Large']], (v) => setOpt({ mapSize: v }))),
      h('div', { class: 'opt' }, h('div', null, 'Fair winds', h('div', { class: 'hint', text: 'Rolling doubles earns a free resource' })),
        seg(o.fairWinds ? 'on' : 'off', [['on', 'On'], ['off', 'Off']], (v) => setOpt({ fairWinds: v === 'on' }))),
      h('div', { class: 'opt' }, h('div', null, 'Raids', h('div', { class: 'hint', text: RAID_HINTS[o.raids] || RAID_HINTS.plain })),
        seg(o.raids, [['live', 'Live'], ['duel', 'Duel'], ['plain', 'Plain']], (v) => setOpt({ raids: v }))),
      live && h('div', { class: 'opt' }, h('div', null, 'Raid length', h('div', { class: 'hint', text: 'How long a live raid is fought for' })),
        seg(String(o.raidTime || 60), [['30', '30s'], ['45', '45s'], ['60', '60s'], ['90', '90s']], (v) => setOpt({ raidTime: Number(v) })))),
    host
      ? [h('div', { class: 'row wrap' },
          h('button', { class: 'btn', text: '+ Add a bot', disabled: S.seats.length >= limit, onclick: () => send('addBot') }),
          mode.teams > 0 && h('button', { class: 'btn', text: 'Shuffle teams', disabled: S.seats.length < 2, onclick: () => send('shuffleTeams') }),
          h('button', { class: 'btn ghost', text: 'How to play', onclick: () => openModal({ type: 'rules' }) })),
        fullScreenButton(),
        h('button', { class: 'btn primary big', text: !short ? 'Start the game' : mode.teams ? mode.name + ' needs ' + need + ' players' : 'Need 2 players to start', disabled: short, onclick: () => send('start') })]
      : [h('p', { class: 'muted', text: 'Waiting for ' + (hostSeat ? hostSeat.name : 'the host') + ' to start the game\u2026' }),
        fullScreenButton(),
        h('button', { class: 'btn ghost', text: 'How to play', onclick: () => openModal({ type: 'rules' }) })],
    h('button', { class: 'btn ghost small', text: 'Leave the table', onclick: async () => { if (await send('leave')) forgetTable(CODE); } }),
  ]);
}

// ------------------------------------------------------------------ board: static art

// The view of the map: what is in the middle (cx, cy, in board units), how far it
// is zoomed (z) and so how many screen pixels a board unit takes (scale). W, H,
// px and py are the part of the screen the map lives in; box is the piece of the
// board that is painted and R the scale it was last painted at.
// top, bot and right are the room the floating parts take at those edges, and off and offX how far that moves the middle.
const V = { base: null, box: null, cx: 0, cy: 0, z: 1, scale: 1, top: 0, bot: 0, right: 0, off: 0, offX: 0, W: 0, H: 0, px: 0, py: 0, R: 0, seaR: 0, seaW: 0, seaH: 0 };
// A phone: the map fills the screen and everything else floats over it (same test as in style.css).
const PHONE = window.matchMedia('(max-width: 899.98px) and (orientation: portrait), (max-width: 619.98px), (orientation: landscape) and (max-height: 520px)');
// A phone held sideways: the floating parts are at the two short edges.
const SIDEWAYS = window.matchMedia('(orientation: landscape) and (max-height: 520px)');
let layers = null;

function hexPoints(b, hex, shrink) {
  return hex.verts.map((v) => {
    const p = b.vertices[v];
    if (!shrink) return p.x + ',' + p.y;
    return (hex.x + (p.x - hex.x) * shrink).toFixed(1) + ',' + (hex.y + (p.y - hex.y) * shrink).toFixed(1);
  }).join(' ');
}

// The board is drawn as if lit from the upper left: the island is a thick slab
// standing in the water and every tile is a bevelled block set into it.
const LIGHT = { x: -0.55, y: -0.835 };
const DEPTH = 12;
let tileNodes = [];

function buildBoard() {
  const b = S.board;
  const svg = $('#board');
  svg.textContent = '';
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of b.vertices) {
    minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
    minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
  }
  const pad = 64;
  V.base = { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
  V.cx = V.base.x + V.base.w / 2;
  V.cy = V.base.y + V.base.h / 2;
  V.z = 1;
  V.R = 0; // a new map: paint it
  // The whole map is always in the picture, with a margin for the shadows that
  // reach past its edge; moving about is done by sliding the picture (see applyView).
  const margin = 28;
  V.box = { x: V.base.x - margin, y: V.base.y - margin, w: V.base.w + margin * 2, h: V.base.h + margin * 2 };
  const whole = V.box.x + ' ' + V.box.y + ' ' + V.box.w + ' ' + V.box.h;
  svg.setAttribute('viewBox', whole);
  const glow = $('#glow'), fogBox = $('#fogbox');
  glow.setAttribute('viewBox', whole);
  glow.textContent = '';
  fogBox.firstElementChild.textContent = '';
  fogBox.firstElementChild.append(...fogCloud());
  fogBox.hidden = true;
  fogSeen = null;

  const defs = sv('defs');
  for (const t of Object.keys(rules.terrain)) {
    defs.append(sv('radialGradient', { id: 'g-' + t, cx: '34%', cy: '24%', r: '88%' },
      sv('stop', { offset: '0', 'stop-color': rules.terrain[t].a }),
      sv('stop', { offset: '1', 'stop-color': rules.terrain[t].b })));
  }
  svg.append(defs);

  // The island: shallows, a shadow on the water, the cliff, and the sandy top.
  const slab = (color, width, more) => sv('g', { fill: color, stroke: color, 'stroke-width': width, 'stroke-linejoin': 'round', ...more });
  const parts = [
    slab('#2f9db3', 46, { opacity: 0.3, transform: 'translate(0,' + DEPTH * 0.5 + ')' }),
    slab('#86d6e2', 22, { opacity: 0.2, transform: 'translate(0,' + DEPTH + ')' }),
    slab('#04141b', 15, { opacity: 0.4, transform: 'translate(8,' + (DEPTH + 9) + ')' }),
    slab('#6f5d38', 13, { transform: 'translate(0,' + DEPTH + ')' }),
    slab('#a58d57', 13, { transform: 'translate(0,' + DEPTH * 0.45 + ')' }),
    slab('#ecdcab', 13),
  ];
  for (const hex of b.hexes) {
    const pts = hexPoints(b, hex);
    for (const part of parts) part.append(sv('polygon', { points: pts }));
  }
  const gBase = sv('g', null, parts);
  svg.append(gBase);

  // Markets sit on the coast; their little piers show which two corners they serve.
  const gMarkets = sv('g');
  for (const m of b.markets) {
    const mi = b.markets.indexOf(m);
    const mg = sv('g', { onclick: (ev) => { ev.stopPropagation(); tapInfo('market', mi); } });
    gMarkets.append(mg);
    const e = b.edges[m.edge];
    const a = b.vertices[e.a], c = b.vertices[e.b];
    const cx = m.x + m.ox * 41, cy = m.y + m.oy * 41;
    for (const p of [a, c]) {
      mg.append(sv('line', { x1: cx + 4, y1: cy + 7, x2: p.x + 4, y2: p.y + 7, stroke: 'rgba(4,20,27,.28)', 'stroke-width': 7.5, 'stroke-linecap': 'round' }));
      mg.append(sv('line', { x1: cx, y1: cy, x2: p.x, y2: p.y, stroke: '#3f2510', 'stroke-width': 7.5, 'stroke-linecap': 'round' }));
      mg.append(sv('line', { x1: cx, y1: cy, x2: p.x, y2: p.y, stroke: '#b9834a', 'stroke-width': 4.5, 'stroke-linecap': 'round' }));
      mg.append(sv('line', { x1: cx, y1: cy, x2: p.x, y2: p.y, stroke: '#e6bd85', 'stroke-width': 4.5, 'stroke-dasharray': '1.5 6' }));
    }
    mg.append(sv('ellipse', { cx: cx + 5, cy: cy + 9, rx: 19, ry: 16, fill: 'rgba(4,20,27,.3)' }));
    mg.append(sv('circle', { cx, cy: cy + 4, r: 18, fill: '#061a22', stroke: '#b8ad92', 'stroke-width': 2 }));
    const tile = TILE_OF[m.type];
    mg.append(sv('circle', { cx, cy, r: 18, fill: tile ? tile.a : '#0d2731', stroke: '#f3ead2', 'stroke-width': 2 }));
    if (m.type === 'any') {
      mg.append(sv('text', { x: cx, y: cy + 5, 'text-anchor': 'middle', 'font-size': 14, 'font-weight': 800, fill: '#f3ead2', text: '3:1' }));
    } else {
      mg.append(sv('use', { href: '#i-' + m.type, x: cx - 11.5, y: cy - 17, width: 23, height: 23 }));
      mg.append(sv('text', { x: cx, y: cy + 14, 'text-anchor': 'middle', 'font-size': 10.5, 'font-weight': 800, fill: '#0a1a21', text: '2:1' }));
    }
  }

  // Tiles further down the board are drawn later, so one that lifts overlaps the row above it.
  const gTiles = sv('g');
  tileNodes = [];
  for (const hex of b.hexes.slice().sort((p, q) => p.y - q.y || p.x - q.x)) {
    const tg = sv('g', { class: 'tile', onclick: (ev) => { ev.stopPropagation(); tapInfo('hex', hex.id); } });
    tileNodes[hex.id] = tg;
    gTiles.append(tg);
    const t = rules.terrain[hex.terrain];
    const out = hex.verts.map((v) => b.vertices[v]);
    const top = out.map((p) => ({ x: hex.x + (p.x - hex.x) * 0.875, y: hex.y + (p.y - hex.y) * 0.875 }));
    const xy = (p) => p.x.toFixed(1) + ',' + p.y.toFixed(1);
    tg.append(sv('polygon', { points: out.map(xy).join(' '), fill: t.b, stroke: 'rgba(4,20,27,.7)', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    // Six sloping edges: the ones facing the light are bright, the others in shade.
    for (let i = 0; i < out.length; i++) {
      const j = (i + 1) % out.length;
      const nx = (out[i].x + out[j].x) / 2 - hex.x, ny = (out[i].y + out[j].y) / 2 - hex.y;
      const lit = (nx * LIGHT.x + ny * LIGHT.y) / Math.hypot(nx, ny);
      tg.append(sv('polygon', {
        points: [out[i], out[j], top[j], top[i]].map(xy).join(' '),
        fill: lit > 0 ? 'rgba(255,255,255,' + (0.06 + lit * 0.4).toFixed(3) + ')' : 'rgba(4,20,27,' + (0.06 - lit * 0.42).toFixed(3) + ')',
      }));
    }
    tg.append(sv('polygon', { points: top.map(xy).join(' '), fill: 'url(#g-' + hex.terrain + ')', stroke: 'rgba(255,255,255,.3)', 'stroke-width': 1.4, 'stroke-linejoin': 'round' }));
    if (t.res) {
      tg.append(sv('ellipse', { cx: hex.x + 4, cy: hex.y - 5, rx: 17, ry: 4.5, fill: 'rgba(4,20,27,.24)' }));
      tg.append(sv('use', { href: '#i-' + t.res, x: hex.x - 22, y: hex.y - 49, width: 44, height: 44 }));
      const hot = hex.number === 6 || hex.number === 8;
      const ink = hot ? '#ff9a70' : '#f3ead2';
      const pips = 6 - Math.abs(7 - hex.number);
      const g = sv('g', { transform: 'translate(' + hex.x + ',' + (hex.y + 20) + ')' });
      g.append(sv('rect', { x: -17, y: -8, width: 40, height: 32, rx: 11, fill: 'rgba(4,20,27,.3)' }));
      g.append(sv('rect', { x: -20, y: -12, width: 40, height: 32, rx: 11, fill: '#04141b', stroke: hot ? '#a85a3c' : '#8f886f', 'stroke-width': hot ? 2.6 : 2 }));
      g.append(sv('rect', { x: -20, y: -16, width: 40, height: 32, rx: 11, fill: '#0d2731', stroke: ink, 'stroke-width': hot ? 2.6 : 2 }));
      g.append(sv('text', { x: 0, y: 4.5, 'text-anchor': 'middle', 'font-size': 20, 'font-weight': 800, fill: ink, text: hex.number }));
      g.append(sv('rect', { x: -pips * 2.6, y: 9, width: pips * 5.2, height: 3, rx: 1.5, fill: ink, opacity: 0.85 }));
      tg.append(g);
    } else {
      tg.append(sv('path', { d: 'M-30,14 q10,-9 20,0 t20,0 t20,0 M-22,26 q8,-7 16,0 t16,0 t16,0', transform: 'translate(' + hex.x + ',' + hex.y + ')', fill: 'none', stroke: '#c7b178', 'stroke-width': 2.5, 'stroke-linecap': 'round' }));
      tg.append(sv('ellipse', { cx: hex.x + 3, cy: hex.y - 8, rx: 13, ry: 4, fill: 'rgba(4,20,27,.2)' }));
      tg.append(sv('use', { href: '#i-starfish', x: hex.x - 17, y: hex.y - 40, width: 34, height: 34 }));
    }
  }
  svg.append(gTiles, gMarkets);

  layers = { flash: sv('g'), mark: sv('g'), walk: sv('g'), build: sv('g'), ring: sv('g'), fog: sv('g'), hot: sv('g') };
  const gPieces = sv('g', null, Object.values(layers));
  svg.append(gPieces);
  S.builtBoardId = S.boardId;
  applyView();

  // A new game: the island comes up out of the water and the tiles are laid on it, centre first.
  const g = S.game;
  if (g && g.phase === 'setup' && !Object.keys(g.buildings).length && !calm() && !document.hidden) {
    try {
      const mx = (minX + maxX) / 2, my = (minY + maxY) / 2;
      const rise = { duration: 520, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'backwards' };
      gBase.animate([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], rise);
      let last = 0;
      for (const hex of b.hexes) {
        const delay = 180 + Math.hypot(hex.x - mx, hex.y - my) * 1.9 + Math.random() * 60;
        last = Math.max(last, delay);
        tileNodes[hex.id].animate([
          { opacity: 0, transform: 'translateY(-34px) scale(.9)' },
          { opacity: 1, transform: 'translateY(3px) scale(1)', offset: 0.72 },
          { opacity: 1, transform: 'none' }], { duration: 430, delay, easing: 'cubic-bezier(.3,.7,.4,1)', fill: 'backwards' });
      }
      const late = { duration: 380, delay: last + 260, easing: 'ease-out', fill: 'backwards' };
      for (const node of [gMarkets, gPieces, glow, fogBox]) node.animate([{ opacity: 0 }, { opacity: 1 }], late);
    } catch (e) { /* older browser: the board simply appears */ }
  }
}

// ------------------------------------------------------------------ board: pieces, fog and tappable spots

function edgeLine(b, e, t0, t1) {
  const edge = b.edges[e];
  const a = b.vertices[edge.a], c = b.vertices[edge.b];
  return {
    x1: a.x + (c.x - a.x) * t0, y1: a.y + (c.y - a.y) * t0,
    x2: a.x + (c.x - a.x) * t1, y2: a.y + (c.y - a.y) * t1,
    mx: (a.x + c.x) / 2, my: (a.y + c.y) / 2,
  };
}
function walkwayShape(b, e, color, cls) {
  const l = edgeLine(b, e, 0.17, 0.83);
  const rel = { x1: l.x1 - l.mx, y1: l.y1 - l.my, x2: l.x2 - l.mx, y2: l.y2 - l.my, 'stroke-linecap': 'round' };
  return sv('g', { transform: 'translate(' + l.mx + ',' + l.my + ')' },
    sv('g', { class: cls || null },
      sv('line', { ...rel, stroke: 'rgba(4,20,27,.3)', 'stroke-width': 13, transform: 'translate(4,6)' }),
      sv('line', { ...rel, stroke: '#0a1a21', 'stroke-width': 13 }),
      sv('line', { ...rel, stroke: color, 'stroke-width': 8.5 }),
      sv('line', { ...rel, stroke: 'rgba(10,26,33,.36)', 'stroke-width': 8.5, 'stroke-dasharray': '1.6 6.2', 'stroke-dashoffset': -3, 'stroke-linecap': 'butt' }),
      sv('line', { ...rel, stroke: 'rgba(255,255,255,.28)', 'stroke-width': 2, transform: 'translate(0,-2)' })));
}
function buildingShape(v, kind, color, cls) {
  return sv('g', { transform: 'translate(' + v.x + ',' + v.y + ')' },
    sv('g', { class: cls || null },
      sv('ellipse', { cx: 5, cy: 14, rx: 17, ry: 7, fill: 'rgba(4,20,27,.38)' }),
      sv('circle', { cx: 0, cy: 4.5, r: kind === 'keep' ? 17.5 : 15.5, fill: '#a99c7c', stroke: '#0a1a21', 'stroke-width': 1.8 }),
      sv('circle', { cx: 0, cy: 0, r: kind === 'keep' ? 17.5 : 15.5, fill: '#f3ead2', stroke: '#0a1a21', 'stroke-width': 1.8 }),
      sv('use', { href: '#i-' + kind, x: -14.5, y: -15, width: 29, height: 29, style: 'color:' + color })));
}
// The fog cloud, drawn around its own middle.
function fogCloud() {
  return [
    sv('ellipse', { cx: -17, cy: 4, rx: 25, ry: 15, fill: '#eef3f5', stroke: '#7d949f', 'stroke-width': 2 }),
    sv('ellipse', { cx: 15, cy: -7, rx: 26, ry: 17, fill: '#eef3f5', stroke: '#7d949f', 'stroke-width': 2 }),
    sv('ellipse', { cx: 6, cy: 10, rx: 33, ry: 13, fill: '#eef3f5', stroke: '#7d949f', 'stroke-width': 2 }),
    sv('ellipse', { cx: 2, cy: 2, rx: 29, ry: 13, fill: '#eef3f5' }),
    sv('path', { d: 'M-18,2 h20 M-4,9 h24', stroke: '#b9c8cf', 'stroke-width': 2.5, 'stroke-linecap': 'round' }),
  ];
}
const fogShadow = (hex) => sv('ellipse', { cx: hex.x + 7, cy: hex.y + 41, rx: 34, ry: 7, fill: 'rgba(4,20,27,.22)', 'pointer-events': 'none' });
// A cloud drawn into the map itself: the ghost shown while choosing where the fog goes.
function fogShape(hex, cls) {
  return sv('g', { 'pointer-events': 'none' }, fogShadow(hex),
    sv('g', { transform: 'translate(' + hex.x + ',' + (hex.y + 14) + ')' }, sv('g', { class: cls }, fogCloud())));
}
// The fog itself drifts for ever, so it is a small layer of its own lying on
// the map: it can move without the map under it being painted again.
const FOG_BOX = { x: -48, y: -30, w: 96, h: 60 }; // the same box as the cloud's viewBox in index.html
let fogSeen = null; // { game, hex }: the tile the cloud was last put on
function placeFog(b, g) {
  const box = $('#fogbox'), hex = b.hexes[g.fog];
  const pct = (v, of) => (v / of * 100).toFixed(3) + '%';
  box.style.left = pct(hex.x + FOG_BOX.x - V.box.x, V.box.w);
  box.style.top = pct(hex.y + 14 + FOG_BOX.y - V.box.y, V.box.h);
  box.style.width = pct(FOG_BOX.w, V.box.w);
  box.style.height = pct(FOG_BOX.h, V.box.h);
  box.hidden = false;
  const from = fogSeen && fogSeen.game === g.id && fogSeen.hex !== g.fog ? b.hexes[fogSeen.hex] : null;
  fogSeen = { game: g.id, hex: g.fog };
  // It glides to its new tile instead of jumping.
  if (!from || calm() || document.hidden) return;
  try {
    box.animate([
      { transform: 'translate(' + pct(from.x - hex.x, FOG_BOX.w) + ',' + pct(from.y - hex.y, FOG_BOX.h) + ')' },
      { transform: 'translate(0,0)' }], { duration: 700, easing: 'ease-out' });
  } catch (e) { /* older browser: it simply appears */ }
}

function renderPieces() {
  const g = S.game, b = S.board;
  if (!g || !b || !layers || S.builtBoardId !== g.id) return;
  const ui = S.ui;
  for (const k of Object.keys(layers)) layers[k].textContent = '';
  // Everything that pulses (the spots that can be tapped, the piece being placed)
  // is drawn on a sheet of its own over the map, and the sheet as a whole pulses.
  const glow = $('#glow');
  glow.textContent = '';
  glow.setAttribute('hidden', '');

  // Tiles that just paid out glow for a moment.
  if (ui.freshRoll && g.turn && g.turn.dice) {
    const sum = g.turn.dice[0] + g.turn.dice[1];
    for (const hex of b.hexes) {
      if (hex.number === sum && hex.id !== g.fog) {
        layers.flash.append(sv('polygon', { points: hexPoints(b, hex), fill: 'rgba(255,240,170,.55)', stroke: '#fff2b0', 'stroke-width': 5, class: 'flash', 'pointer-events': 'none' }));
      }
    }
  }

  for (const e of Object.keys(g.walkways)) {
    layers.walk.append(walkwayShape(b, e, colorOf(g.players[g.walkways[e]]), ui.fresh.has('w' + e) ? 'pop' : null));
  }
  for (const v of Object.keys(g.buildings)) {
    const bd = g.buildings[v];
    const node = buildingShape(b.vertices[v], bd.kind, colorOf(g.players[bd.owner]), ui.fresh.has(bd.kind[0] + v) ? 'pop' : null);
    node.addEventListener('click', (ev) => { ev.stopPropagation(); tapInfo('building', Number(v)); });
    if (bd.hurt > 0) { // broken in an attack: it is grey, and says for how many rolls it still gathers nothing
      node.classList.add('hurt');
      const n = sv('text', { class: 'hurt-n', x: 13, y: -9, 'text-anchor': 'middle' });
      n.textContent = String(bd.hurt);
      node.append(sv('circle', { class: 'hurt-dot', cx: 13, cy: -13, r: 8.5 }), n);
    }
    layers.build.append(node);
  }
  layers.fog.append(fogShadow(b.hexes[g.fog]));
  placeFog(b, g);
  const nowT = Date.now();

  // A fading ring marks what other players just built.
  for (const [k, at] of ui.recent) {
    const age = nowT - at;
    if (age > 2600) { ui.recent.delete(k); continue; }
    const id = k.slice(1);
    let x, y, owner;
    if (k[0] === 'w') {
      if (g.walkways[id] === undefined) continue;
      const l = edgeLine(b, id, 0, 1);
      x = l.mx; y = l.my; owner = g.walkways[id];
    } else {
      const bd = g.buildings[id];
      if (!bd) continue;
      x = b.vertices[id].x; y = b.vertices[id].y; owner = bd.owner;
    }
    if (owner === g.you) continue;
    layers.ring.append(sv('circle', { class: 'newring', cx: x, cy: y, r: 27, style: 'animation-delay:-' + age + 'ms', 'pointer-events': 'none' }));
  }

  // Outline whatever the info card is describing.
  if (ui.info) {
    const inf = ui.info;
    if (inf.type === 'hex') layers.mark.append(sv('polygon', { class: 'tilemark', points: hexPoints(b, b.hexes[inf.id], 0.95) }));
    else if (inf.type === 'market') { const m = b.markets[inf.id]; layers.mark.append(sv('circle', { class: 'tilemark', cx: m.x + m.ox * 41, cy: m.y + m.oy * 41, r: 23 })); }
    else layers.ring.append(sv('circle', { class: 'tilemark', cx: b.vertices[inf.id].x, cy: b.vertices[inf.id].y, r: 22 }));
  }

  const pl = placement();
  if (!pl) return;
  const mine = colorOf(g.players[g.you]);
  const sel = ui.sel;
  for (const id of pl.ids) {
    const chosen = sel && sel.id === id;
    // The spot to tap goes on the map; the ring that shows it goes on the glowing sheet.
    let spot, ring;
    if (pl.kind === 'walkway') {
      const l = edgeLine(b, id, 0.2, 0.8);
      spot = sv('line', { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, stroke: 'transparent', 'stroke-width': 30, 'stroke-linecap': 'round', 'pointer-events': 'all' });
      ring = sv('line', { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, stroke: '#ffc857', 'stroke-width': 9, 'stroke-linecap': 'round', opacity: 0.9 });
    } else if (pl.kind === 'fog') {
      const hex = b.hexes[id];
      spot = sv('polygon', { points: hexPoints(b, hex), fill: 'transparent', 'pointer-events': 'all' });
      ring = sv('circle', { cx: hex.x, cy: hex.y - 25, r: 21, fill: 'rgba(238,243,245,.16)', stroke: '#eef3f5', 'stroke-width': 2.5, 'stroke-dasharray': '6 5' });
    } else {
      const v = b.vertices[id];
      const keep = pl.kind === 'keep';
      spot = sv('circle', { cx: v.x, cy: v.y, r: 28, fill: 'transparent', 'pointer-events': 'all' });
      ring = sv('circle', { cx: v.x, cy: v.y, r: keep ? 22 : 13, fill: keep ? 'none' : 'rgba(255,200,87,.4)', stroke: '#ffc857', 'stroke-width': keep ? 4.5 : 3.5 });
    }
    const node = sv('g', { class: 'hot' }, spot);
    node.addEventListener('click', () => tapSpot(pl.kind, id));
    layers.hot.append(node);
    if (!chosen) glow.append(ring);
  }
  if (sel) {
    let ghost;
    if (sel.kind === 'walkway') ghost = walkwayShape(b, sel.id, mine, 'preview');
    else if (sel.kind === 'fog') ghost = fogShape(b.hexes[sel.id], 'preview');
    else ghost = buildingShape(b.vertices[sel.id], sel.kind, mine, 'preview');
    ghost.setAttribute('pointer-events', 'none');
    glow.append(ghost);
  }
  if (glow.childNodes.length) glow.removeAttribute('hidden');
}

// ------------------------------------------------------------------ board: pan and zoom
//
// The map is painted once, at the size it is shown. A drag or a pinch then only
// slides and stretches that finished picture, which the phone can do at full
// speed; once the zoom has settled the map is painted afresh so it is sharp.

const MAX_PAINT = 12e6; // device pixels the painted map may take; zoomed in past that, it is stretched a little
const SEA_SLACK = 0.8;  // the sea is laid out larger than the screen, so it still covers it when shrunk this far
let viewRaf = 0, sharpTimer = 0, fingers = 0;

function measureView() {
  const r = $('#board-wrap').getBoundingClientRect();
  V.W = r.width; V.H = r.height; V.px = r.left; V.py = r.top;
}
// Works out the view (numbers only) from the pan and zoom asked for.
function frameView() {
  const W = V.W, H = V.H;
  if (!W || !H || !V.base) return false;
  // Room kept clear of the map: on a phone syncHud measures what floats over it.
  if (!PHONE.matches) { V.top = W < 700 ? 54 : 0; V.bot = 0; V.right = 0; }
  const room = Math.max(H - V.top - V.bot, Math.min(H, 140));
  V.off = (H - room) / 2 * (V.top + V.bot ? (V.top - V.bot) / (V.top + V.bot) : 0);
  const wide = Math.max(W - V.right, Math.min(W, 140));
  V.offX = -(W - wide) / 2;
  const fit = Math.min(wide / V.base.w, room / V.base.h);
  V.z = clamp(V.z, 0.85, 5);
  V.scale = fit * V.z;
  V.cx = clamp(V.cx, V.base.x, V.base.x + V.base.w);
  V.cy = clamp(V.cy, V.base.y, V.base.y + V.base.h);
  return true;
}
// The scale the map should be painted at for the zoom it is shown at.
function paintScale() {
  const most = Math.sqrt(MAX_PAINT / (V.box.w * V.box.h)) / (window.devicePixelRatio || 1);
  return Math.min(V.scale, most);
}
function paintMap() {
  V.R = paintScale();
  const st = $('#world').style;
  st.width = (V.box.w * V.R).toFixed(2) + 'px';
  st.height = (V.box.h * V.R).toFixed(2) + 'px';
}
function paintSea() {
  V.seaR = V.scale; V.seaW = V.W; V.seaH = V.H;
  const sea = $('#sea'), tile = 64 * V.scale, row = 34 * V.scale;
  sea.style.width = Math.ceil(V.W / SEA_SLACK + tile) + 'px';
  sea.style.height = Math.ceil(V.H / SEA_SLACK + row) + 'px';
  sea.style.setProperty('--tile', tile.toFixed(2) + 'px');
  sea.firstElementChild.style.backgroundSize = tile.toFixed(2) + 'px ' + row.toFixed(2) + 'px';
}
// Puts the painted map, the sea and (while they are out) the dice where the view says.
// sharp: paint the map afresh now if its zoom changed, instead of a moment later.
function placeView(sharp) {
  if (viewRaf) { cancelAnimationFrame(viewRaf); viewRaf = 0; }
  if (!V.base || !V.W || !V.H) return;
  const s = V.scale, dpr = window.devicePixelRatio || 1;
  const stale = () => Math.abs(paintScale() / V.R - 1) > 0.002;
  if (!V.R || (sharp && !fingers && stale())) paintMap();
  const k = s / V.R;
  let tx = V.W / 2 + V.offX + (V.box.x - V.cx) * s, ty = V.H / 2 + V.off + (V.box.y - V.cy) * s;
  if (Math.abs(k - 1) < 0.001) { tx = Math.round(tx * dpr) / dpr; ty = Math.round(ty * dpr) / dpr; } // on whole pixels, so it stays crisp
  $('#world').style.transform = 'translate3d(' + tx.toFixed(2) + 'px,' + ty.toFixed(2) + 'px,0) scale(' + k.toFixed(5) + ')';

  // The waves are a layer of their own behind the map, kept in step with it.
  const fits = V.seaR && s / V.seaR >= SEA_SLACK && s / V.seaR <= 1.7 && V.W <= V.seaW && V.H <= V.seaH;
  if (!fits || (sharp && !fingers && Math.abs(s / V.seaR - 1) > 0.002)) paintSea();
  const tile = 64 * s, row = 34 * s;
  const wrapTo = (v, n) => ((v % n) + n) % n - n;
  const sx = wrapTo(V.W / 2 + V.offX - V.cx * s, tile), sy = wrapTo(V.H / 2 + V.off - V.cy * s, row);
  $('#sea').style.transform = 'translate3d(' + sx.toFixed(2) + 'px,' + sy.toFixed(2) + 'px,0) scale(' + (s / V.seaR).toFixed(5) + ')';

  placeDice();
  if (stale() || Math.abs(s / V.seaR - 1) > 0.002) sharpenSoon(170);
}
// Once nothing has moved for a moment (and no finger is down), paint the map sharp at its new zoom.
function sharpenSoon(ms) {
  clearTimeout(sharpTimer);
  sharpTimer = setTimeout(() => { if (!fingers) placeView(true); }, ms);
}
// Measure, work out and show: for everything except a drag in progress.
function applyView() {
  measureView();
  if (frameView()) placeView(true);
}
// While a finger is moving the view is shown once per screen refresh, however many moves came in.
function moveView() {
  frameView();
  if (!viewRaf) viewRaf = requestAnimationFrame(() => { viewRaf = 0; placeView(false); });
}
function clientToBoard(x, y) {
  return { x: V.cx + (x - V.px - V.W / 2 - V.offX) / V.scale, y: V.cy + (y - V.py - V.H / 2 - V.off) / V.scale };
}
function zoomAt(x, y, factor) {
  const before = clientToBoard(x, y);
  V.z = clamp(V.z * factor, 0.85, 5);
  frameView();
  const after = clientToBoard(x, y);
  V.cx += before.x - after.x;
  V.cy += before.y - after.y;
  frameView();
}
// The 3D dice lie on the map: while they are out, their canvas follows the
// spot of the map they were thrown on, however the map is moved or zoomed.
let diceAt = null; // the view at the moment of the throw
function placeDice() {
  if (!diceAt) return;
  const a = diceAt, k = V.scale / a.scale;
  const tx = V.W / 2 + V.offX + (a.cx - V.cx) * V.scale - (a.W / 2 + a.offX) * k;
  const ty = V.H / 2 + V.off + (a.cy - V.cy) * V.scale - (a.H / 2 + a.off) * k;
  const still = Math.abs(k - 1) < 1e-4 && Math.abs(tx) < 0.05 && Math.abs(ty) < 0.05;
  $('#dice3d').style.transform = still ? '' : 'translate3d(' + tx.toFixed(2) + 'px,' + ty.toFixed(2) + 'px,0) scale(' + k.toFixed(5) + ')';
}
function initPanZoom() {
  const wrap = $('#board-wrap');
  const pts = new Map();
  let moved = false;
  let start = null;
  const spread = () => {
    const [a, c] = [...pts.values()];
    return { d: Math.hypot(a.x - c.x, a.y - c.y) || 1, mx: (a.x + c.x) / 2, my: (a.y + c.y) / 2 };
  };
  // The cards and buttons lying over the map are not the map.
  const onMap = (e) => !e.target.closest('#zoom, #offer, #info, #reveal, #banner');
  wrap.addEventListener('pointerdown', (e) => {
    if (!pts.size) moved = false;
    if ((e.pointerType === 'mouse' && e.button !== 0) || !onMap(e)) return;
    if (!pts.size) { measureView(); start = { x: e.clientX, y: e.clientY }; }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    fingers = pts.size;
  });
  window.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    if (pts.size === 1) {
      if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 9) return;
      if (!moved) wrap.classList.add('dragging');
      moved = true;
      V.cx -= (e.clientX - p.x) / V.scale;
      V.cy -= (e.clientY - p.y) / V.scale;
      p.x = e.clientX; p.y = e.clientY;
      moveView();
    } else if (pts.size === 2) {
      const before = spread();
      p.x = e.clientX; p.y = e.clientY;
      const after = spread();
      moved = true;
      V.cx -= (after.mx - before.mx) / V.scale;
      V.cy -= (after.my - before.my) / V.scale;
      zoomAt(after.mx, after.my, after.d / before.d);
      moveView();
    }
  });
  const up = (e) => {
    if (!pts.delete(e.pointerId)) return;
    fingers = pts.size;
    if (fingers) return;
    wrap.classList.remove('dragging');
    sharpenSoon(60);
  };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  // A drag must not count as a tap on whatever was under the finger.
  wrap.addEventListener('click', (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
  wrap.addEventListener('wheel', (e) => {
    if (!onMap(e)) return;
    e.preventDefault();
    measureView();
    zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)));
    moveView();
  }, { passive: false });
  // Tapping open water closes the info card.
  wrap.addEventListener('click', (e) => { if (S.ui.info && onMap(e)) { S.ui.info = null; renderInfo(); renderPieces(); } });
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault());
  $('#zoom').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    measureView();
    if (b.dataset.zoom === 'fit') { V.z = 1; V.cx = V.base.x + V.base.w / 2; V.cy = V.base.y + V.base.h / 2; }
    else zoomAt(V.px + V.W / 2 + V.offX, V.py + V.H / 2 + V.off, b.dataset.zoom === 'in' ? 1.4 : 1 / 1.4);
    applyView();
  });
  // Older browsers cut the map off with a box that can still be scrolled by the page itself: keep it at rest.
  wrap.addEventListener('scroll', () => { if (wrap.scrollTop || wrap.scrollLeft) wrap.scrollTo(0, 0); });
  new ResizeObserver(() => { syncHud(); applyView(); }).observe(wrap);
  for (const q of [PHONE, SIDEWAYS]) q.addEventListener('change', () => { syncHud(); applyView(); });
}

// ------------------------------------------------------------------ a frame meter, for chasing slowness
//
// Add &perf=1 to the address. It shows how many frames a second the device is
// really drawing, and lets two effects be switched off to see what they cost.
function initMeter() {
  if (!PARAMS.has('perf')) return;
  const out = h('b', { text: '-- fps' });
  const flip = (cls, label) => h('button', { text: label, onclick: (e) => e.currentTarget.classList.toggle('off', document.documentElement.classList.toggle(cls)) });
  document.body.append(h('div', { id: 'meter' }, out, flip('noblur', 'Blur'), flip('nowaves', 'Waves')));
  let n = 0, worst = 0, last = performance.now(), since = last;
  const tick = (t) => {
    n++; worst = Math.max(worst, t - last); last = t;
    if (t - since >= 1000) {
      out.textContent = Math.round(n * 1000 / (t - since)) + ' fps \u00B7 slowest ' + Math.round(worst) + ' ms';
      n = 0; worst = 0; since = t;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ------------------------------------------------------------------ game screen

// On a phone the players, the hand and the buttons float over the map. This
// tells the map how much room they take (so nothing covers it until you zoom
// in) and tells the dice and the info card where the floating parts are.
function syncHud() {
  const wrap = $('#board-wrap');
  const css = wrap.style;
  if (!PHONE.matches) {
    for (const k of ['--fit-b', '--fit-r', '--band-top', '--bar-b']) css.removeProperty(k);
    return false;
  }
  if (!S.game || $('#screen-game').hidden) return false;
  const box = wrap.getBoundingClientRect();
  if (!box.height) return false;
  const rect = (sel) => { const el = document.querySelector(sel); return el && el.getClientRects().length ? el.getBoundingClientRect() : null; };
  const players = rect('#players'), mid = rect('#panel .hud-mid'), bar = rect('#panel .hud-bar');
  const top = players ? Math.round(players.bottom - box.top) + 6 : 0;
  let bot = 0, right = 0;
  if (SIDEWAYS.matches) {
    // Held sideways: the build list, the hand and the buttons stand in a column at the right edge.
    const col = rect('#panel .build-list') || rect('#panel .hand') || rect('#panel .actions');
    right = col ? Math.round(box.right - col.left) + 6 : 0;
    css.setProperty('--fit-b', '0px');
    css.setProperty('--fit-r', right + 'px');
    css.setProperty('--band-top', top + 'px');
    css.setProperty('--bar-b', '0px');
  } else {
    // The build list is as tall on every turn, so the map does not move when the text beside it grows.
    const edge = rect('#panel .build-list') || mid || bar;
    bot = edge ? Math.round(box.bottom - edge.top) + 6 : 0;
    css.setProperty('--fit-b', bot + 'px');
    css.removeProperty('--fit-r');
    css.setProperty('--band-top', (mid ? Math.round(mid.top - box.top) : 60) + 'px');
    css.setProperty('--bar-b', (bar ? Math.round(box.bottom - bar.top) : 0) + 'px');
  }
  if (top === V.top && bot === V.bot && right === V.right) return false;
  V.top = top; V.bot = bot; V.right = right;
  return true;
}

let dicePrepared = false;
function renderGame() {
  if (window.Dice3D && !calm()) {
    const loading = Dice3D.warm();
    // Get the dice ready ahead of the first throw, so that throw does not stutter.
    if (loading && !dicePrepared) { dicePrepared = true; loading.then(() => setTimeout(() => Dice3D.prepare($('#dice3d')), 500)); }
  }
  if (S.board && S.builtBoardId !== S.game.id && S.boardId === S.game.id) buildBoard();
  renderTop();
  renderPlayers();
  renderPieces();
  renderDice();
  renderOffer();
  renderInfo();
  renderReveal();
  renderPanel();
  renderLog();
  applyView();
}

function renderTop() {
  const g = S.game;
  const pill = $('#turn-pill');
  pill.textContent = '';
  let el;
  if (g.phase === 'over') {
    el = h('div', { class: 'pill' }, ic('star'), h('span', { text: winText(g) }));
  } else if (g.you >= 0 && g.waiting.includes(g.you)) {
    el = h('div', { class: 'pill me' }, h('span', { text: g.phase === 'setup' ? 'Your move' : (g.turn.step === 'discard' ? 'Discard cards' : g.turn.step === 'skirmish' && g.skirmish && g.skirmish.attack ? 'Attack!' : g.turn.step === 'duel' || g.turn.step === 'skirmish' ? 'Raid!' : 'Your turn') }));
  } else {
    const p = g.players[g.current];
    el = h('div', { class: 'pill' }, h('span', { class: 'dot', style: 'background:' + colorOf(p) }),
      h('span', { text: p.name + (g.phase === 'setup' ? ' \u00B7 setup' : "'s turn") }));
  }
  pill.append(el);
}

function renderPlayers() {
  const g = S.game;
  const box = $('#players');
  box.textContent = '';
  const count = g.players.length;
  // On a phone: one row for up to four players, two rows for five or six.
  box.style.setProperty('--cols', count > 4 ? Math.ceil(count / 2) : count);
  box.style.setProperty('--n', count); // held sideways they are always in one row
  g.players.forEach((p, i) => {
    const seat = seatOf(p);
    const offline = seat && !seat.connected && !p.bot;
    const discarding = g.phase === 'play' && g.turn.step === 'discard' && g.waiting.includes(i);
    // In a raid: still to place a strike or a guard.
    const dueling = g.phase === 'play' && g.turn.step === 'duel' && g.duel && g.waiting.includes(i);
    const raiding = g.phase === 'play' && g.turn.step === 'skirmish' && g.skirmish && g.waiting.includes(i);
    const wayfinder = g.titles.wayfinder === i, fogwarden = g.titles.fogwarden === i;
    const titles = [];
    if (g.teams) {
      const team = g.teams[p.team];
      titles.push(h('span', { class: 'tag team' + (allyOf(g, i) || i === g.you ? ' mine' : ''), title: team.name + ': ' + team.renown + ' of ' + g.goal + ' renown together' },
        teamDot(p.team), team.name + ' ' + team.renown + '/' + g.goal));
    }
    if (wayfinder) titles.push(h('span', { class: 'tag gold', text: 'Wayfinder +2' }));
    if (fogwarden) titles.push(h('span', { class: 'tag gold', text: 'Fogwarden +2' }));
    if (p.truce) titles.push(h('span', { class: 'tag', title: 'Was attacked not long ago: nobody can attack them again until after their next turn', text: 'In peace' }));
    box.append(h('div', {
      class: 'pcard' + (g.current === i && g.phase !== 'over' ? ' turn' : '') + (offline ? ' off' : '') + (i === g.you ? ' me' : '') + (allyOf(g, i) ? ' ally' : ''),
      onclick: () => openModal({ type: 'player', i }),
    },
      (discarding || dueling || raiding || offline) && h('span', { class: 'wait', text: discarding ? 'Discarding' : dueling ? (g.duel.strike.who.includes(i) ? 'Striking' : 'Guarding')
        : raiding ? ((g.skirmish.watch || []).includes(i) ? 'In a boat' : g.skirmish.hosts.some((o) => g.skirmish.sides[o.side].includes(i)) ? 'Defending' : g.skirmish.attack ? 'Attacking' : 'Raiding') : 'Offline' }),
      h('div', { class: 'head' },
        h('span', { class: 'dot', style: 'background:' + colorOf(p) }),
        h('span', { class: 'pname' }, p.name, i === g.you && h('small', { text: ' (you)' }), allyOf(g, i) && h('small', { text: ' (ally)' }), p.bot && h('small', { text: ' \u00B7 bot' })),
        h('span', { class: 'renown', title: 'Renown' }, ic('star'), p.renown)),
      // Scouts and chain turn gold for whoever holds the title; a narrow phone card shows them only then.
      h('div', { class: 'stats' },
        h('span', { class: 'rn', title: 'Renown' }, ic('star'), p.renown), // a narrow phone card keeps the top line for the name
        h('span', { title: 'Resource cards in hand' }, ic('cards'), p.cards),
        h('span', { title: `${capitalize(rules.terms.lore)} cards` }, ic('lore'), p.loreCount),
        h('span', { class: 'x' + (fogwarden ? ' held' : ''), title: 'Scouts sent' + (fogwarden ? ' \u00B7 Fogwarden +2' : '') }, ic('scout'), p.scouts),
        h('span', { class: 'x' + (wayfinder ? ' held' : ''), title: `Longest ${rules.terms.walkway} chain` + (wayfinder ? ' \u00B7 Wayfinder +2' : '') }, ic('chain'), p.chain),
        // (attacked not long ago: a white flag, on every size of card)
        p.truce && h('span', { class: 'peace', title: 'Was attacked not long ago: nobody can attack them again until after their next turn', text: '\u2691' })),
      h('div', { class: 'titles' }, titles)));
  });
  if (g.current !== null && g.current !== undefined) {
    const cur = box.children[g.current];
    if (cur && box.scrollWidth > box.clientWidth + 4) {
      box.scrollTo({ left: cur.offsetLeft - (box.clientWidth - cur.offsetWidth) / 2, behavior: 'smooth' });
    }
  }
  // Phone only: the team totals on one line under the player cards.
  if (g.teams) {
    const mine = g.you >= 0 ? g.players[g.you].team : -1;
    box.append(h('div', { class: 'team-line' },
      g.teams.map((team, ti) => h('span', { class: ti === mine ? 'mine' : null }, teamDot(ti), team.name + ' ', h('b', { text: team.renown }))),
      h('span', { class: 'to', text: 'first to ' + g.goal })));
  }
}

function die(n, cls) {
  const on = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] }[n] || [];
  const el = h('div', { class: 'die' + (cls ? ' ' + cls : '') });
  for (let i = 0; i < 9; i++) el.append(h('i', { class: on.includes(i) ? 'on' : '' }));
  return el;
}
function renderDice() {
  const g = S.game;
  const box = $('#dice');
  const live = g.turn && g.turn.dice;
  const dice = live || S.ui.lastDice;
  if (!dice || g.phase === 'setup') { box.hidden = true; return; }
  box.hidden = false;
  box.style.opacity = live ? '1' : '.45';
  box.textContent = '';
  const sum = dice[0] + dice[1];
  append(box, [die(dice[0]), die(dice[1], 'b'), h('span', { class: 'sum' + (sum === 7 ? ' seven' : ''), text: sum })]);
  box.classList.remove('rolled', 'landed', 'waiting');
  if (S.ui.freshRoll) { void box.offsetWidth; box.classList.add(landed3d ? 'landed' : 'rolled'); }
}

// What the player should tap, in words.
function placementText(g, pl) {
  const sel = S.ui.sel;
  if (sel) return { hut: `Build the ${rules.terms.hut} here?`, walkway: `Build the ${rules.terms.walkway} here?`, keep: `Raise a ${rules.terms.keep} here?`, fog: 'Move the fog here?' }[sel.kind];
  if (pl.setup) {
    if (pl.kind === 'walkway') return `Now tap a glowing edge for its ${rules.terms.walkway}.`;
    return g.setup.round === 2 ? `Tap a corner for your second ${rules.terms.hut}. It gathers from the tiles around it.` : `Tap a glowing corner to place your first ${rules.terms.hut}.`;
  }
  if (pl.kind === 'fog') return 'Move the fog: tap any tile.';
  if (pl.kind === 'walkway') return pl.free ? `Free ${rules.terms.walkway} (` + pl.free + ' left): tap a glowing edge.' : `Tap a glowing edge to build the ${rules.terms.walkway}.`;
  if (pl.kind === 'hut') return `Tap a glowing corner to build the ${rules.terms.hut}.`;
  return `Tap one of your ${rules.terms.huts} to raise a ${rules.terms.keep}.`;
}

function bundle(cards) {
  return h('span', { class: 'bundle' }, rules.resources.filter((r) => cards[r] > 0).map((r) => h('span', { class: 'qty', title: capitalize(r) }, ic(r), cards[r])));
}
function swapView(leftLabel, left, rightLabel, right) {
  return h('div', { class: 'swap' },
    h('div', { class: 'side' }, h('small', { text: leftLabel }), bundle(left)),
    ic('trade', 'arrow'),
    h('div', { class: 'side' }, h('small', { text: rightLabel }), bundle(right)));
}

// A trade offer from the player whose turn it is, shown to everyone else.
function renderOffer() {
  const g = S.game;
  const box = $('#offer');
  const tr = g.trade;
  const me = g.you;
  if (!tr || me < 0 || tr.from === me || g.phase !== 'play' || tr.responses[me] === 'decline') { box.hidden = true; return; }
  const from = g.players[tr.from];
  const hand = g.players[me].hand;
  const can = rules.resources.every((r) => hand[r] >= tr.want[r]);
  const counter = tr.responses[me] === 'counter' && tr.counters ? tr.counters[me] : null;
  const key = tr.id + ':' + (tr.responses[me] || '') + ':' + can + ':' + (counter ? JSON.stringify(counter) : '');
  if (!box.hidden && box.dataset.key === key) return;
  box.dataset.key = key;
  box.hidden = false;
  box.textContent = '';
  const respond = (accept) => act({ type: 'respondTrade', id: tr.id, accept });
  if (counter) {
    append(box, [
      h('div', { class: 'status' }, h('span', { class: 'dot', style: 'background:' + colorOf(from) }), 'Your counter-offer to ' + from.name),
      swapView('You give', counter.give, 'You get', counter.want),
      h('div', { class: 'muted small-text', text: 'Waiting for ' + from.name + ' to answer\u2026' }),
      h('button', { class: 'btn small', text: 'Take it back', onclick: () => act({ type: 'respondTrade', id: tr.id, clear: true }) }),
    ]);
    return;
  }
  append(box, [
    h('div', { class: 'status' }, h('span', { class: 'dot', style: 'background:' + colorOf(from) }), from.name + (allyOf(g, tr.from) ? ', your teammate,' : '') + ' offers a trade'),
    swapView('You get', tr.give, 'You give', tr.want),
    tr.responses[me] === 'accept'
      ? [h('div', { class: 'muted small-text', text: 'You said yes. Waiting for ' + from.name + ' to pick a partner\u2026' }),
        h('button', { class: 'btn small', text: 'Change my mind', onclick: () => respond(false) })]
      : [!can && h('div', { class: 'muted small-text', text: 'You do not have the cards they are asking for.' }),
        h('div', { class: 'row' },
          h('button', { class: 'btn', text: 'No thanks', onclick: () => respond(false) }),
          h('button', { class: 'btn', text: 'Counter', onclick: () => openModal({ type: 'counter' }) }),
          h('button', { class: 'btn primary', text: 'Accept', disabled: !can, onclick: () => respond(true) }))],
  ]);
}

function statusOf(g) {
  const me = g.you;
  const pl = placement();
  if (pl) return { text: placementText(g, pl) };
  const name = (i) => g.players[i].name;
  if (g.phase === 'over') return { text: winText(g, true) };
  if (g.phase === 'setup') {
    if (g.current === me) {
      if (g.setup.step === 'walkway') return { text: `Now place a ${rules.terms.walkway} next to that ${rules.terms.hut}.` };
      return { text: g.setup.round === 2 ? `Place your second ${rules.terms.hut}. It gathers from the tiles around it.` : `Place your first ${rules.terms.hut} on a corner.` };
    }
    return { text: name(g.current) + ' is placing a ' + rules.terms[g.setup.step], wait: true };
  }
  const t = g.turn;
  if (t.step === 'discard') {
    return { text: 'Waiting for ' + listText(g.waiting.map((i) => (i === me ? 'you' : name(i)))) + ' to discard', wait: true };
  }
  if (t.step === 'duel' && g.duel) {
    const d = g.duel;
    if (d.side && g.waiting.includes(me)) return { text: d.side === 'strike' ? 'Raid! Pick a store to strike.' : 'Raid! Pick a store to guard.' };
    return { text: (d.leader === me ? 'You raid ' : name(d.leader) + ' raids ') + (d.victim === me ? 'you' : name(d.victim)), wait: true };
  }
  if (t.step === 'skirmish' && g.skirmish && g.skirmish.attack) {
    const k = g.skirmish, d = k.hosts[0].pi;
    return { text: (k.leader === me ? 'You attack ' : name(k.leader) + ' attacks ') + (d === me ? 'you' : name(d)) + ': the fight is on', wait: !k.role };
  }
  if (t.step === 'skirmish' && g.skirmish) {
    const k = g.skirmish;
    const prey = k.hosts.filter((o) => o.side !== k.lead).map((o) => (o.pi === me ? 'you' : name(o.pi)));
    return { text: (k.leader === me ? 'You raid ' : name(k.leader) + ' raids ') + listOf(prey) + ': the fight is on', wait: !k.role };
  }
  if (g.current === me) {
    if (t.step === 'roll') return { text: 'Your turn. Roll the dice!' };
    if (t.step === 'fog') return { text: 'Move the fog: tap any tile on the map.' };
    if (t.step === 'raid') return { text: 'Choose who to raid.' };
    if (t.step === 'boon') return { text: 'Fair winds! Pick a resource.' };
    if (g.trade && g.trade.from === me) return { text: 'Your trade offer is open.' };
    if (t.free > 0) return { text: 'You have ' + t.free + ' free ' + (t.free > 1 ? rules.terms.walkways : rules.terms.walkway) + ' to place.' };
    return { text: 'Build, trade, or end your turn.' };
  }
  const n = name(g.current);
  const doing = { roll: ' is about to roll', fog: ' is moving the fog', raid: ' is choosing who to raid', boon: ' is picking a resource', main: ' is building and trading' }[t.step] || ' is playing';
  return { text: n + doing, wait: true, next: me >= 0 && g.players.length > 2 && (g.current + 1) % g.players.length === me };
}

function missingText(hand, cost) {
  const parts = [];
  for (const r of rules.resources) {
    const d = (cost[r] || 0) - hand[r];
    if (d > 0) parts.push(d + ' more ' + r);
  }
  return parts.length ? 'You need ' + listText(parts) + '.' : null;
}
// Why a build button cannot be used right now (null when it can).
function buildBlock(g, kind) {
  const p = g.players[g.you];
  const hn = g.hints;
  const cost = g.costs[kind];
  if (kind === 'walkway') {
    if (p.pieces.walkway <= 0) return `You have used all your ${rules.terms.walkways}.`;
    if (!hn.walkways.length) return 'There is no free edge next to your network.';
    if (g.turn.free > 0) return null;
  } else if (kind === 'hut') {
    if (p.pieces.hut <= 0) return `All your ${rules.terms.huts} are on the map. Raise a ${rules.terms.keep} to get one back.`;
    if (!hn.huts.length) return `No spot yet. Extend a ${rules.terms.walkway} to a corner with no building next to it.`;
  } else if (kind === 'keep') {
    if (p.pieces.keep <= 0) return `You have built all your ${rules.terms.keeps}.`;
    if (!hn.keeps.length) return `You have no ${rules.terms.hut} to upgrade.`;
  } else if (kind === 'lore') {
    if (!g.deckCount) return `The ${rules.terms.lore} deck is empty.`;
  }
  return missingText(p.hand, cost);
}
// Why I cannot attack a neighbour right now (null when I can).
function attackBlock(g) {
  if (g.turn.attacked) return 'You can attack only once in a turn.';
  const list = g.hints.attack || [];
  if (!list.length) return 'You have no neighbour to attack: nobody ' + (g.teams ? 'of the other side ' : 'else ') + 'has a building on a tile where you have one.';
  if (list.every((o) => o.truce)) return (list.length > 1 ? 'Your neighbours were' : g.players[list[0].pi].name + ' was') + ' attacked not long ago, and ' + (list.length > 1 ? 'are' : 'is') + ' left in peace until after their next turn.';
  if (!list.some((o) => !o.truce && (o.loot > 0 || o.marks > 0))) return 'There is nothing to take and nothing left to break.';
  return missingText(g.players[g.you].hand, g.costs.attack);
}
function loreBlock(g, card) {
  const me = g.you;
  if (card === 'heirloom') return 'Heirlooms count automatically. Keep it secret!';
  if (g.phase !== 'play' || g.turn.player !== me) return `You can only play ${rules.terms.lore} cards on your own turn.`;
  const t = g.turn;
  if (t.lorePlayed) return `You already played a ${rules.terms.lore} card this turn.`;
  if (t.step === 'roll' && card !== 'scout') return 'Roll the dice first.';
  if (t.step !== 'roll' && t.step !== 'main') return 'Finish what you are doing first.';
  const lore = g.players[me].lore || [];
  if (!lore.some((c) => c.type === card && c.turn < t.number)) return 'You bought this card this turn. You can play it from your next turn.';
  if (card === 'surveyor' && !g.hints.walkways.length) return `There is nowhere to build a ${rules.terms.walkway} right now.`;
  if (card === 'training' && (g.players[me].trained || []).length >= A.TRAIN_IDS.length) return 'Your character has nothing left to learn.';
  return null;
}

function renderPanel() {
  const g = S.game;
  const panel = $('#panel');
  const me = g.you;
  panel.textContent = '';
  const done = () => { if (syncHud()) applyView(); };
  const last = g.log[g.log.length - 1];
  const ticker = last && h('div', { class: 'ticker', onclick: () => openModal({ type: 'log' }) },
    last.who !== null && last.who !== undefined && h('span', { class: 'dot', style: 'background:' + colorOf(g.players[last.who]) }),
    h('span', { class: 'what', text: last.text }));
  const st = statusOf(g);
  const quiet = Date.now() - S.ui.quietSince >= NUDGE_AFTER;
  const slow = st.wait && quiet ? nudgeTargets(g) : [];
  // Whoever the table is waiting for has dropped out: say so, and let the host hand the seat to a bot.
  const away = st.wait && g.phase !== 'over' ? g.waiting.filter((i) => {
    const seat = seatOf(g.players[i]);
    return i !== me && !g.players[i].bot && seat && !seat.connected;
  }) : [];
  const status = h('div', { class: 'status' }, h('span', null, st.text, st.wait && h('span', { class: 'dots' })),
    away.length > 0 && h('span', { class: 'tag red', text: 'Offline' }),
    st.next && h('span', { class: 'tag gold', text: 'You are next' }),
    slow.length > 0 && h('button', { class: 'btn small nudge', text: 'Nudge', onclick: () => nudge(slow) }),
    away.length > 0 && quiet && isHost() && h('button', { class: 'btn small nudge', text: 'Let a bot play', onclick: () => send('seatBot', { id: g.players[away[0]].id, bot: true }) }));

  // The parts of the panel. On a wide screen they simply stack in the side
  // column; on a phone they float over the map: the message and the build list
  // side by side, and under them a bar with the hand and the buttons.
  const myMove = me >= 0 && g.phase !== 'over' && g.waiting.includes(me);
  const msg = h('div', { class: 'hud-msg' + (myMove ? ' me' : '') }, ticker, status);
  const mid = h('div', { class: 'hud-mid' }, h('div', { class: 'hud-left' }, msg));

  if (me < 0) {
    msg.append(h('div', { class: 'muted small-text', text: 'You are watching this game.' }));
    panel.append(mid);
    return done();
  }
  const p = g.players[me];
  const hand = p.hand;
  const myColor = colorOf(p);
  if (p.bot) {
    panel.append(h('div', { class: 'note', style: 'display:flex;align-items:center;gap:10px' },
      h('span', { style: 'flex:1', text: 'A bot is playing your turns for now.' }),
      h('button', { class: 'btn primary small', text: 'I am back', onclick: () => send('takeBack') })));
  }

  const lore = p.lore || [];
  if (lore.length) {
    const counts = {};
    for (const c of lore) counts[c.type] = (counts[c.type] || 0) + 1;
    panel.append(h('div', { class: 'lore-row' }, Object.keys(LORE).filter((t) => counts[t]).map((t) =>
      h('button', { class: 'lore-chip' + (t !== 'heirloom' && !loreBlock(g, t) ? ' ready' : ''), onclick: () => { S.ui.pick = []; openModal({ type: 'lore', card: t }); } },
        ic(LORE[t].icon), LORE[t].name + (counts[t] > 1 ? ' \u00D7' + counts[t] : '')))));
  }
  const pl = placement();
  if (pl) status.classList.add('placing');
  panel.append(mid);

  // What can be built and what it costs: always in view, and live on my own building step.
  const myMain = g.phase === 'play' && g.turn.player === me && g.turn.step === 'main';
  if (g.phase !== 'over') {
    const active = myMain && pl ? pl.kind : null;
    mid.append(h('div', { class: 'build-list' + (myMain ? '' : ' idle') }, BUILD.map((kind) => {
      const block = myMain ? buildBlock(g, kind) : null;
      const left = kind === 'lore' ? g.deckCount : p.pieces[kind];
      const free = myMain && kind === 'walkway' && g.turn.free > 0;
      const cost = g.costs[kind];
      const label = buildName(kind) + ' \u00B7 ' + (free ? 'Free' : costText(cost));
      return h('button', {
        title: label, 'aria-label': label + ' \u00B7 ' + left + ' left', disabled: !myMain,
        class: 'bbtn' + (block ? ' off' : '') + (active === kind ? ' on' : ''),
        onclick: () => {
          if (block) return toast(block, 'err');
          if (kind === 'lore') return act({ type: 'buyLore' });
          S.ui.sel = null;
          S.ui.mode = S.ui.mode === kind ? null : kind;
          if (S.ui.mode) S.ui.freeOff = null;
          renderPieces(); renderPanel();
        },
      },
        ic(kind, 'piece', myColor),
        h('span', { class: 't', text: kind === 'lore' ? rules.terms.cardLabel : buildName(kind) }),
        h('span', { class: 'cost' }, free ? h('span', { class: 'free', text: 'FREE' }) : rules.resources.flatMap((r) => Array.from({ length: cost[r] || 0 }, (_, n) => h('span', { class: n < hand[r] ? null : 'need' }, ic(r))))),
        h('span', { class: 'left' }, String(left), h('small', { text: ' left' })));
    }), g.options.raids === 'live' && g.costs.attack && (() => {
      // an attack on a neighbour: once in a turn, where raids are fought live
      const block = myMain ? attackBlock(g) : null, cost = g.costs.attack;
      const label = 'Attack a neighbour \u00B7 ' + costText(cost);
      return h('button', {
        title: label, 'aria-label': label, disabled: !myMain, class: 'bbtn attack' + (block ? ' off' : ''),
        onclick: () => (block ? toast(block, 'err') : openModal({ type: 'attack' })),
      },
        ic('strike', 'piece'),
        h('span', { class: 't', text: 'Attack' }),
        h('span', { class: 'cost' }, rules.resources.flatMap((r) => Array.from({ length: cost[r] || 0 }, (_, n) => h('span', { class: n < hand[r] ? null : 'need' }, ic(r))))),
        h('span', { class: 'left' }, myMain && g.turn.attacked ? '0' : '1', h('small', { text: ' a turn' })));
    })()));
  }

  const cards = h('div', { class: 'hand' }, rules.resources.map((r) => {
    const d = S.ui.handDelta[r] || 0;
    return h('div', { class: 'res' + (hand[r] ? '' : ' zero') + (d > 0 ? ' up' : d < 0 ? ' down' : ''), title: capitalize(r), 'data-res': r },
      ic(r), h('b', { text: hand[r] }), h('small', { text: capitalize(r) }),
      d !== 0 && h('span', { class: 'delta ' + (d > 0 ? 'plus' : 'minus'), text: (d > 0 ? '+' : '') + d }));
  }));
  S.ui.handDelta = {};

  const actions = h('div', { class: 'actions' });
  const confirmRow = () => h('div', { class: 'act-row' },
    h('button', { class: 'btn', text: 'Back', onclick: cancelPlacement }),
    h('button', { class: 'btn primary', text: 'Confirm', onclick: confirmSpot }));
  // Shown before anything is picked, so the buttons do not jump in under the finger.
  const idleRow = () => h('div', { class: 'act-row' },
    h('button', { class: 'btn', text: 'Back', disabled: true }),
    h('button', { class: 'btn primary', text: 'Confirm', disabled: true }));
  if (g.phase === 'over') {
    actions.append(h('div', { class: 'act-row' },
      h('button', { class: 'btn', text: 'Results', onclick: () => { S.ui.hideOver = false; renderModal(); } }),
      isHost() ? h('button', { class: 'btn primary', text: 'Back to the lobby', onclick: () => send('endGame') }) : h('div', { class: 'muted small-text', style: 'align-self:center', text: 'The host can start a new game.' })));
  } else if (g.phase === 'play' && g.turn.player === me) {
    const t = g.turn;
    if (t.step === 'roll') {
      const rolling = rollAsked || !!rollHold;
      actions.append(h('button', {
        class: 'btn primary big', text: rolling ? 'Rolling\u2026' : 'Roll the dice', disabled: rolling,
        onclick: async () => {
          if (rollAsked || rollHold) return;
          rollAsked = true;
          renderPanel();
          if (!await act({ type: 'roll' })) { rollAsked = false; if (S.game) renderPanel(); }
        },
      }));
    } else if (t.step === 'main') {
      const idle = !pl && t.free === 0 && !(g.trade && g.trade.from === me) && BUILD.every((k) => buildBlock(g, k));
      if (pl && S.ui.sel) actions.append(confirmRow());
      else actions.append(h('div', { class: 'act-row' },
        pl ? h('button', { class: 'btn', text: 'Cancel', onclick: cancelPlacement })
          : h('button', { class: 'btn', onclick: () => openModal({ type: 'trade' }) }, ic('trade'), g.trade && g.trade.from === me ? 'Offer open' : 'Trade'),
        h('button', { class: 'btn primary' + (idle ? ' pulse' : ''), text: 'End turn', onclick: () => act({ type: 'endTurn' }) })));
    } else if (S.ui.sel) {
      actions.append(confirmRow());
    } else if (pl) {
      actions.append(idleRow());
    }
  } else if (S.ui.sel) {
    actions.append(confirmRow());
  } else if (pl) {
    actions.append(idleRow());
  }
  panel.append(h('div', { class: 'hud-bar' + (g.phase === 'over' ? ' wrap' : '') }, cards, actions.children.length > 0 && actions));
  done();
}

function logLine(g, e) {
  return h('div', { class: 'logline' + (e.personal ? ' personal' : '') },
    e.who !== null && e.who !== undefined ? h('span', { class: 'dot', style: 'background:' + colorOf(g.players[e.who]) }) : h('span', { class: 'dot', style: 'background:transparent;border-color:transparent' }),
    h('span', { text: e.text }));
}
function renderLog() {
  const g = S.game;
  const box = $('#log');
  if (getComputedStyle(box).display === 'none') return;
  const top = g.log.length ? g.log[g.log.length - 1].n : 0;
  if (box.dataset.key === g.id + ':' + top) return;
  box.dataset.key = g.id + ':' + top;
  box.textContent = '';
  append(box, [h('div', { class: 'label', text: 'What happened' }), g.log.slice(-70).map((e) => logLine(g, e))]);
  box.scrollTop = box.scrollHeight;
}

// ------------------------------------------------------------------ dialogs

function openModal(m) { S.ui.modal = m; renderModal(); }
function closeModal() { S.ui.modal = null; renderModal(); }

function sheet(title, iconName, body, opts = {}) {
  return h('div', { class: 'sheet', role: 'dialog' },
    h('h2', null, iconName && ic(iconName), h('span', { text: title }),
      !opts.forced && h('button', { class: 'x-btn close', 'aria-label': 'Close', text: '\u00D7', onclick: opts.onClose || closeModal })),
    body);
}

// A grid of the five resources. `opts.count(r)` shows a badge, `opts.sub(r)` a caption,
// `opts.mark(r)` anything else to pin on a corner.
function resGrid(opts) {
  return h('div', { class: 'pick' }, rules.resources.map((r) => {
    const n = opts.count ? opts.count(r) : 0;
    const dis = opts.disabled && opts.disabled(r);
    return h('div', { class: 'res' + (opts.selected && opts.selected(r) ? ' sel' : '') + (dis ? ' dis' : ''), onclick: () => opts.onPick(r) },
      ic(r), h('b', { text: opts.big ? opts.big(r) : capitalize(r), style: opts.big ? null : 'font-size:.8rem' }),
      opts.sub && h('small', { text: opts.sub(r) }),
      n > 0 && h('span', { class: 'n', text: n }),
      opts.mark && opts.mark(r),
      opts.onMinus && h('button', { class: 'minus', text: '\u2212', disabled: n <= 0, onclick: (e) => { e.stopPropagation(); opts.onMinus(r); } }));
  }));
}

function modalDiscard(g) {
  const me = g.you;
  const need = g.turn.discards[me];
  const hand = g.players[me].hand;
  const d = S.ui.discard;
  const total = sumCards(d);
  return sheet('The fog spoils your stores', 'fog', [
    h('p', { text: 'You hold ' + g.players[me].cards + ' cards but your storehouse keeps only ' + g.players[me].cap + '. Choose ' + need + ' to lose.' }),
    resGrid({
      big: (r) => hand[r] - (d[r] || 0),
      count: (r) => d[r] || 0,
      disabled: (r) => hand[r] - (d[r] || 0) <= 0 && !(d[r] > 0),
      onPick: (r) => { if (total < need && hand[r] - (d[r] || 0) > 0) { d[r] = (d[r] || 0) + 1; renderModal(); } },
      onMinus: (r) => { if (d[r] > 0) { d[r]--; renderModal(); } },
    }),
    h('button', { class: 'btn primary big', text: total === need ? 'Discard ' + need + ' cards' : 'Pick ' + (need - total) + ' more', disabled: total !== need,
      onclick: async () => { if (await act({ type: 'discard', cards: d })) S.ui.discard = {}; } }),
  ], { forced: true });
}

// Whom to attack, and what for.
function modalAttack(g) {
  const list = g.hints.attack || [];
  const block = attackBlock(g);
  const go = async (target, aim) => { if (await act({ type: 'attack', target, aim })) closeModal(); };
  const n = g.players.length;
  return sheet('Attack a neighbour', 'strike', [
    h('p', { text: 'A fight of ' + raidSecsOf(A.DUEL.time) + ' seconds between the two of you' + (n > 2 ? ', while everybody else looks on from a boat with rocks to throw' : '') + '. It costs ' + costText(g.costs.attack) + ', whatever comes of it, and if you lose every heart it is over.' }),
    block && h('p', { class: 'note', text: block }),
    h('div', { class: 'choice foes' }, list.map((o) => {
      const p = g.players[o.pi], off = !!block || o.truce;
      return h('div', { class: 'foe' + (o.truce ? ' peace' : '') },
        h('div', { class: 'foe-name' }, h('span', { class: 'dot', style: 'background:' + colorOf(p) }), h('b', { text: p.name }),
          h('span', { class: 'muted', text: o.truce ? 'left in peace until after their next turn' : p.cards + (p.cards === 1 ? ' card' : ' cards') })),
        h('div', { class: 'act-row' },
          h('button', { class: 'btn', disabled: off || !o.loot, onclick: () => go(o.pi, 'plunder') }, ic('cards'),
            h('span', null, 'Plunder', h('small', { text: o.loot ? 'up to ' + o.loot + (o.loot === 1 ? ' card' : ' cards') : 'nothing to take' }))),
          h('button', { class: 'btn', disabled: off || !o.marks, onclick: () => go(o.pi, 'sabotage') }, ic('hut'),
            h('span', null, 'Break', h('small', { text: o.marks ? 'up to ' + o.marks + (o.marks === 1 ? ' building' : ' buildings') : 'nothing to break' })))));
    })),
    h('p', { class: 'hint', text: 'A broken building still stands and keeps its renown, but gathers nothing for the next ' + n + ' rolls.' }),
  ]);
}

function modalRaid(g) {
  return sheet('Who do you raid?', 'fog', [
    // (a live raid is on every village of the tile and asks nobody: this is only seen in a game that was saved while it asked)
    h('p', { text: g.options.raids === 'live' ? 'The raid lasts ' + raidSecs() + ' seconds, and everybody with a building on that tile has a village in it, whoever you pick.'
      : g.options.raids === 'duel' ? 'You raid their stores: you strike, they guard.' : 'You take one random card from them.' }),
    h('div', { class: 'choice' }, g.turn.raidTargets.map((i) => {
      const p = g.players[i];
      const cards = p.cards + (p.cards === 1 ? ' card' : ' cards');
      // A raid that is fought takes 1 card from a hut and up to 2 from a keep.
      const most = g.raidCaps ? Math.min(g.raidCaps[i] || 1, p.cards) : 0;
      return h('button', { class: 'btn', onclick: () => act({ type: 'raid', target: i }) },
        h('span', { class: 'dot', style: 'background:' + colorOf(p) }), p.name,
        h('span', { class: 'muted', style: 'margin-left:auto', text: most ? 'up to ' + most + ' of ' + cards : cards }));
    })),
  ], { forced: true });
}

// ------------------------------------------------------------------ raid duels
//
// A raid is fought over the five stores of whoever is raided: the raiders place
// strikes, the defenders place guards, all at once and in secret, against the
// clock. The server decides how it goes; this shows the picking and, when it is
// over, lays every strike and guard open for the whole table.

// A pick shows at once and is sent in the background. Picks queue up behind
// each other, so two quick taps (a player on their own places two) both get
// through, in order. One that arrives after the clock ran out is simply lost.
let duelQueue = Promise.resolve();
function duelPick(slot, res) {
  const g = S.game;
  if (!g || !g.duel) return;
  const id = g.duel.id;
  const mine = S.ui.duelMine && S.ui.duelMine.id === id ? S.ui.duelMine : { id, picks: {} };
  mine.picks[slot] = res;
  S.ui.duelMine = mine;
  tone([660], 0.1, 0.04);
  renderModal();
  duelQueue = duelQueue.then(async () => {
    if (!S.game || !S.game.duel || S.game.duel.id !== id) return;
    const j = await post({ token: S.token, t: CODE, rid: requestId(), type: 'action', action: { type: 'duelPick', slot, res } }, 2);
    if (j && j.gone) tableGone();
  }).catch(() => { /* the next pick still goes out */ });
}

// The clock: the server says how long is left with every state it sends, and
// the bar runs down from there.
const duelLeft = () => Math.max(0, S.duelEnds - performance.now());
const duelShare = (left) => (S.duelTotal ? clamp(left / S.duelTotal, 0, 1) : 0).toFixed(3);
function duelClock() {
  const left = duelLeft();
  return h('div', { id: 'duel-clock', class: 'duel-clock' + (left < 3000 ? ' low' : '') },
    h('div', { class: 'track' }, h('i', { style: 'transform:scaleX(' + duelShare(left) + ')' })),
    h('b', { text: Math.ceil(left / 1000) }));
}
let duelTicker = null;
function tickDuel() {
  const box = $('#duel-clock');
  if (!box) { clearInterval(duelTicker); duelTicker = null; return; }
  const left = duelLeft();
  box.classList.toggle('low', left < 3000);
  box.querySelector('i').style.transform = 'scaleX(' + duelShare(left) + ')';
  box.querySelector('b').textContent = Math.ceil(left / 1000);
}

function modalDuel(g) {
  const d = g.duel, me = g.you;
  const striking = d.side === 'strike';
  const mine = striking ? d.strike : d.guard;
  const leader = g.players[d.leader], victim = g.players[d.victim];
  const echo = S.ui.duelMine && S.ui.duelMine.id === d.id ? S.ui.duelMine.picks : {};
  const slots = mine.who.map((p, k) => k).filter((k) => mine.who[k] === me);
  const mateSlot = mine.who.findIndex((p) => p !== me);
  const mate = mateSlot >= 0 ? g.players[mine.who[mateSlot]] : null;
  const matePick = mate ? mine.picks[mateSlot] : null;
  const held = striking ? null : victim.hand; // the defenders see what is in the stores
  const verb = striking ? 'strike' : 'guard';
  const most = 'At most ' + d.cap + (d.cap > 1 ? ' cards' : ' card') + ' can be taken in this raid.';
  const body = [
    duelClock(),
    h('p', { text: striking
      ? 'Strike a store nobody guards and you take a card from it, or any card if it is empty. ' + most
      : 'A guard stops every strike on its store. ' + most + (held ? ' The numbers are what ' + (d.victim === me ? 'you hold' : victim.name + ' holds') + '.' : '') }),
  ];
  for (const k of slots) {
    body.push(h('h3', { text: (slots.length > 1 ? (k === slots[0] ? 'Your first ' : 'Your second ') : 'Your ') + verb }));
    body.push(resGrid({
      selected: (r) => (echo[k] || mine.picks[k]) === r,
      big: held ? (r) => held[r] : null,
      mark: (r) => matePick === r && h('span', { class: 'mark', title: mate.name + "'s " + verb }, h('span', { class: 'dot', style: 'background:' + colorOf(mate) })),
      onPick: (r) => duelPick(k, r),
    }));
  }
  if (mate) body.push(h('p', { class: 'muted small-text', text: matePick ? mate.name + ' ' + verb + 's ' + matePick + '.' : mate.name + ' is still choosing\u2026' }));
  // Who is in the raid, and who has picked.
  const ready = (part, i) => part.who.every((p, k) => p !== i || part.in[k]);
  const crew = (part) => [...new Set(part.who)].map((i) => h('span', { class: 'who' + (ready(part, i) ? ' in' : '') },
    h('span', { class: 'dot', style: 'background:' + colorOf(g.players[i]) }), i === me ? 'You' : g.players[i].name, h('b', { text: ready(part, i) ? '\u2713' : '\u2026' })));
  body.push(h('div', { class: 'duel-crew' }, crew(d.strike), h('span', { class: 'vs', text: 'against' }), crew(d.guard)));
  return sheet(striking ? 'Raid on ' + victim.name : leader.name + ' raids ' + (d.victim === me ? 'you' : victim.name) + '!', verb, body, { forced: true });
}

// How a raid went: the five stores with every strike and guard on them. It
// lies over the map for a few seconds; a tap puts it away.
let revealTimer = null;
const revealWon = (d) => (d.side === 'strike' ? d.taken > 0 : d.side === 'guard' ? d.taken === 0 : null);
function showReveal(d) {
  S.ui.reveal = d;
  clearTimeout(revealTimer);
  revealTimer = setTimeout(hideReveal, 5500);
  const won = revealWon(d);
  if (won === true) tone([523, 659, 784], 0.1);
  else if (won === null) tone([440, 523], 0.1, 0.06);
  else {
    tone([392, 311], 0.16);
    if (d.side === 'guard' && navigator.vibrate) { try { navigator.vibrate(200); } catch (e) { /* ignore */ } }
  }
}
function hideReveal() {
  clearTimeout(revealTimer);
  if (!S.ui.reveal) return;
  S.ui.reveal = null;
  renderReveal();
}
function revealText(g, d) {
  const me = g.you;
  const raider = g.players[d.leader].name, raided = g.players[d.victim].name;
  if (!d.taken) {
    if (d.side === 'guard') return 'Nothing gets through. The raid is beaten back!';
    if (d.side === 'strike') return 'Every strike is stopped. Nothing is taken.';
    return raided + ' beats back the raid. Nothing is taken.';
  }
  // Which cards went is only sent to the two sides of the raid.
  const got = {};
  let known = true;
  for (const hit of d.hits) {
    if (hit.result !== 'taken') continue;
    if (hit.took) got[hit.took] = (got[hit.took] || 0) + 1;
    else known = false;
  }
  const what = known ? listText(rules.resources.filter((r) => got[r]).map((r) => got[r] + ' ' + r)) : d.taken + (d.taken > 1 ? ' cards' : ' card');
  if (me === d.leader) return 'You take ' + what + '.';
  if (me === d.victim) return 'You lose ' + what + '.';
  return raider + ' takes ' + what + ' from ' + raided + '.';
}
function renderReveal() {
  const box = $('#reveal');
  const g = S.game;
  const d = g ? S.ui.reveal : null;
  if (!d) { box.hidden = true; box.textContent = ''; box.dataset.key = ''; return; }
  const key = g.id + ':' + d.id;
  if (!box.hidden && box.dataset.key === key) return; // already on show: leave it to play out
  box.dataset.key = key;
  box.hidden = false;
  box.textContent = '';
  const won = revealWon(d);
  box.className = won === true ? 'won' : won === false ? 'lost' : '';
  const me = g.you;
  const raider = g.players[d.leader], raided = g.players[d.victim];
  const mark = (kind, part, k) => {
    const who = g.players[part.who[k]];
    const node = ic(kind, 'piece-mark' + (part.auto[k] ? ' auto' : ''), colorOf(who));
    node.append(sv('title', { text: who.name + (kind === 'strike' ? ' strikes' : ' guards') + (part.auto[k] ? ' (placed by the clock)' : '') }));
    return node;
  };
  const at = (part, r) => part.picks.map((p, k) => (p === r ? k : -1)).filter((k) => k >= 0);
  const stores = rules.resources.map((r) => {
    const strikes = at(d.strike, r), guards = at(d.guard, r);
    const results = strikes.map((k) => d.hits[k].result);
    const hit = results.includes('taken'), stopped = results.includes('blocked');
    return h('div', { class: 'store' + (hit ? ' hit' : stopped ? ' held' : ''), title: capitalize(r) },
      h('div', { class: 'marks strikes' }, strikes.map((k) => mark('strike', d.strike, k))),
      ic(r),
      h('div', { class: 'marks guards' }, guards.map((k) => mark('guard', d.guard, k))),
      h('small', { text: hit ? 'Hit' : stopped ? 'Stopped' : results.includes('spent') ? 'Spared' : '' }));
  });
  append(box, [
    h('div', { class: 'reveal-head' }, ic('fog'),
      h('span', { text: me === d.leader ? 'Your raid on ' + raided.name : raider.name + ' raids ' + (me === d.victim ? 'you' : raided.name) }),
      h('button', { class: 'x-btn', 'aria-label': 'Close', text: '\u00D7' })),
    h('div', { class: 'stores' }, stores),
    h('div', { class: 'reveal-foot', text: revealText(g, d) }),
  ]);
}

// ------------------------------------------------------------------ live raids
//
// A raid fought in real time, by everybody at the table. The fight itself is
// in arena.js and runs on the server, which sends a picture of the island
// many times a second; this works out where everybody is right now and sends
// back what the player steers. How it looks is in raidview.js, which draws it
// as pixel art on one canvas. The island is bigger than the screen: the view
// follows the player's own figure, and a small map in the corner shows all of
// it. Everybody else's figure is shown a moment in the past, gliding between
// the last two pictures. The player's own figure cannot wait that long: it
// walks the moment the thumb says so, by the same rule the server walks it,
// and is pulled back only when the server disagrees.

const A = TideArena;
const INPUT_BUFFER = 100; // accept a press this many ms before cooldown or stun ends
let ar = null;        // the raid on screen
let arSeen = 0;       // the raid that was last put away: its late pictures must not bring it back
let steerN = 0;       // numbers the "go there" calls, so the server can tell which is the newest
let stickPics = null; // the thumb stick's two pictures, made when first needed

// A picture of the island has arrived (see frame() in arena.js).
function onArena(f, at) {
  if (!f || !Number.isInteger(f.id) || !Array.isArray(f.f) || !Array.isArray(f.who) || !Array.isArray(f.c)) return;
  if (ar && (ar.id !== f.id || ar.run !== f.run)) closeArena();
  if (!ar) {
    if (!S.game || (f.run || f.id) === arSeen || f.ph === 2 || $('#screen-game').hidden) return;
    if (rollHold) { Dice3D.stop(); landDice(); } // a raid does not wait for the dice to come to rest
    const g = S.game;
    if (!g || $('#screen-game').hidden || f.who.some((x) => !g.players[x[0]])) return;
    openArena(g, f);
  }
  if (!ar.over && (ar.me >= 0 || ar.boat >= 0) && streamId && ar.link?.cid !== streamId) {
    const mine = ar;
    mine.link?.close();
    const resend = () => {
      if (ar !== mine || mine.over || !mine.inputs.length) return;
      mine.dirty = true;
      arenaSend();
    };
    mine.link = TideRaidNet.connect(streamId, f.run, f.id, (frame, time) => {
      if (ar === mine && mine.link.cid === streamId) arenaFrame(frame, time);
    }, resend);
    resend();
  }
  arenaFrame(f, at);
}
// The newest picture of the raid on screen: from the server, or from the practice raid this page runs itself.
function arenaFrame(f, at) {
  if (!ar || ar.id !== f.id || ar.over) return;
  const last = ar.frames[ar.frames.length - 1];
  if (last && f.t <= last.f.t && f.ph !== 2) return; // the socket overtook the stream
  ar.frames.push({ f, at });
  if (ar.frames.length > 12) ar.frames.shift();
  ar.lags.push(at - f.t);
  if (ar.lags.length > 24) ar.lags.shift();
  ar.delay = TideRaidNet.delay(ar.lags);
  const sf = ar.me >= 0 ? f.f[ar.me] : null;
  const previewed = new Set();
  if (sf) {
    // When I may strike again: the server knows best, but its word on a strike I just made is still on its way.
    const cd = sf[6] * 10;
    if (cd > 0) ar.cdEnds = at + cd;
    else if (at - ar.struckAt > 500) ar.cdEnds = 0;
    arenaConfirm(f, sf, at, previewed);
  }
  if (f.ev?.length) {
    const mine = ar, immediate = [], later = [];
    for (const e of f.ev) {
      if (e[1] === ar.me && previewed.has(e[0])) continue;
      const local = sf && (e[1] === ar.me || (['hit', 'block', 'out', 'net', 'snatch'].includes(e[0]) && e[2] === ar.me));
      (local || f.ph === 2 ? immediate : later).push(e);
    }
    if (immediate.length) arenaEvents(f, immediate);
    if (later.length) setTimeout(() => {
      if (ar === mine && !mine.over) arenaEvents(f, later);
    }, Math.max(0, ar.delay + Math.min(...ar.lags) + f.t - at));
  }
  if (f.ph === 2) return arenaOver(f);
}

// A character's picture: its tile of the sprite sheet, enlarged by whole pixels.
function heroIcon(id, size = 1) {
  const n = TidePixels.TILES[id] || 0, x = (n % 12) * 16, y = Math.floor(n / 12) * 16;
  return h('span', {
    class: 'spr', 'aria-hidden': 'true',
    style: 'width:' + 16 * size + 'px;height:' + 16 * size + 'px;background-size:' + 192 * size + 'px ' + 176 * size + 'px;background-position:' + -x * size + 'px ' + -y * size + 'px',
  });
}
// One of our own small pictures (an ability's icon, say), enlarged by whole pixels.
function pixIcon(name, size = 2, team) { // (`team`: a side's colour, for a picture that has one)
  const b = TidePixels.art(name, team);
  return h('img', { class: 'px', alt: '', src: TideRaidView.url(name, team), width: b.w * size, height: b.h * size });
}
const inkOn = (p) => (p.color === 'white' || p.color === 'orange' ? '#2a2f38' : '#f6f2e6');
// 'Ann', 'Ann and Ben', 'Ann, Ben and Cy'.
const listOf = (names) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]);

function openArena(g, f) {
  const box = $('#arena');
  const w = A.planOf(f);
  const me = g.you >= 0 ? f.who.findIndex((x) => x[0] === g.you) : -1;
  const side = me < 0 ? -1 : f.who[me][1];
  // An attack on a neighbour (1: on their stores, 2: on their buildings): whoever is not in it looks on from a boat.
  const atk = f.atk || 0;
  const boat = g.you >= 0 && me < 0 && Array.isArray(f.b) ? f.b.findIndex((b) => b[0] === g.you) : -1;
  const first = (s) => (f.who.find((x) => x[1] === s) || f.who[0])[0];
  // The villages on the island: whose each is, and on which side. Whoever lives in one carries what they take to the middle of it.
  const vil = Array.isArray(f.vil) && f.vil.length ? f.vil : [[first(f.guard), f.guard, f.cap, f.got]];
  const many = vil.length > 1;
  const homeOf = (x) => (Number.isInteger(x[4]) ? x[4] : x[1] === f.guard ? 0 : -1);
  const home = me < 0 ? -1 : homeOf(f.who[me]);
  const guard = home >= 0;
  const heroOf = (i) => A.HERO_IDS[f.who[i][2]] || A.HERO_IDS[0];
  const hero = me < 0 ? null : heroOf(me);
  const kit = hero ? A.HEROES[hero] : null;
  const sk = g.skirmish && g.skirmish.id === f.id ? g.skirmish : null;
  const leader = g.players[sk ? sk.leader : first(f.lead)], victim = g.players[vil[0][0]];
  const you = g.players[g.you];
  // Whom the raid is on: every village that is not on the side of whoever moved the fog.
  const prey = vil.filter((v) => v[1] !== f.lead).map((v) => g.players[v[0]]);
  const preyNames = listOf(prey.map((p) => (p === you ? 'you' : p.name))), onMe = prey.includes(you);
  const drill = g.practice || null; // a practice raid, run on this page (see startPractice)
  const title = atk ? (drill ? (boat >= 0 ? 'Practice: rocks from a boat' : 'Practice attack on ' + victim.name) : leader === you ? 'Your attack on ' + victim.name : victim === you ? leader.name + ' attacks you!' : leader.name + ' attacks ' + victim.name)
    : drill ? (many ? 'Practice: two villages' : leader === you ? 'Practice raid on ' + victim.name : 'Practice: ' + leader.name + ' raids you!')
    : leader === you ? 'Your raid on ' + preyNames : leader.name + ' raids ' + preyNames + (onMe ? '!' : '');
  const short = drill ? 'Practice' : atk ? (leader === you ? 'Your attack' : victim === you ? 'Attack on you!' : 'Attack')
    : leader === you ? 'Your raid' : onMe ? 'Raid on you!' : prey.length === 1 ? 'Raid on ' + prey[0].name : 'Raid';
  const nameOf = (x) => (x[0] === g.you ? 'You' : g.players[x[0]].name);
  const touch = !(window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches); // thumbs, not keys

  // The island is one picture. Over it are only the things a thumb presses: a stick to walk with
  // on the left, the strike and the two abilities on the right.
  const view = h('canvas', { class: 'ar-view' });
  const button = (cls, label) => h('button', { class: 'ar-btn ' + cls, 'aria-label': label }, h('canvas'));
  // (From a boat: the stick steers it, and there is a button for each of the two to throw a rock at.)
  const btn = me >= 0 ? { small: button('small', kit.small[0]), big: button('big', kit.big[0]), strike: button('strike', 'Strike') }
    : boat >= 0 ? { rock0: button('rock0', 'Throw a rock at ' + nameOf(f.who[0])), rock1: button('rock1', 'Throw a rock at ' + nameOf(f.who[1])) } : null;
  const stick = btn ? h('div', { class: 'ar-stick' }, h('i')) : null;
  const pad = btn ? h('div', { class: 'ar-pad' }, Object.values(btn)) : null;
  const probe = h('i', { class: 'ar-probe' });
  if (stick) {
    stickPics = stickPics || TideRaidView.stickArt();
    stick.style.backgroundImage = 'url(' + stickPics.bed + ')';
    stick.firstChild.style.backgroundImage = 'url(' + stickPics.knob + ')';
  }
  box.textContent = '';
  box.className = me < 0 ? (boat >= 0 ? 'watching afloat' : 'watching') : guard ? 'guarding' : 'raiding';
  append(box, [view, probe, stick, pad,
    (me < 0 || drill) && h('button', { class: 'x-btn ar-close', 'aria-label': drill ? 'End the practice' : 'Back to the map', text: '\u00D7', onclick: closeArena })]);
  box.hidden = false;
  box.oncontextmenu = (e) => e.preventDefault();
  box.onpointerdown = null;
  const pix = TideRaidView.open(view, {
    plan: w, seed: f.id, mySide: side, me, watching: me < 0, home,
    villages: vil.map((v) => ({ side: v[1], color: colorOf(g.players[v[0]]), name: g.players[v[0]].name })),
    sides: w.lands.map((l, s) => colorOf(g.players[first(s)])),
    sideNames: w.lands.map((l, s) => f.who.filter((x) => x[1] === s).map(nameOf).join(' & ')),
    figs: f.who.map((x, i) => {
      const p = g.players[x[0]];
      const up = A.trainOf(x[3] || 0); // what this figure has learned: a heart more, and a star for each
      const more = atk ? A.DUEL.both + (homeOf(x) >= 0 ? A.DUEL.home : 0) : 0; // (in an attack both take more hits, and whoever is at home more still)
      return { hero: heroOf(i), color: colorOf(p), ink: inkOn(p), name: p.name, side: x[1], home: homeOf(x), ally: side >= 0 && x[1] === side && i !== me, maxHearts: A.HEARTS + (up.includes('heart') ? 1 : 0) + more, stars: up.length };
    }),
    attack: atk, marks: (f.mk || []).length, lead: f.lead,
    boats: (f.b || []).map((b, i) => { const p = g.players[b[0]] || {}; return { color: colorOf(p), ink: inkOn(p), name: p.name || '', mine: i === boat }; }),
    resources: rules.resources, storeColors: rules.resources.map((r) => rules.terrain[rules.terrainByResource[r]].a),
    title, short, hero: hero && { id: hero, name: kit.name, passive: kit.passive[0], text: A.trainOf((f.who[me] || [])[3] || 0).includes('trait') ? kit.master : kit.passive[1] },
  });
  const mine = me >= 0 ? f.f[me] || [w.c.x, w.c.y] : boat >= 0 ? [f.b[boat][1], f.b[boat][2]] : null;
  ar = {
    atk, boat, rock: { at: -1, since: 0 }, heroes: f.who.map((x, i) => heroOf(i)), // (an attack: my boat if I look on, and whom I hold a rock back for)
    id: f.id, box, view, probe, pix, w, me, side, guard, home, many, hero, kit, who: f.who, first, players: g.players, names: f.who.map(nameOf), touch, btn, px: 3,
    practice: drill, run: f.run, link: null, delay: A.TICK_MS + 10, shown: f.t,
    stick: { el: stick, id: null, ox: 0, oy: 0, dx: 0, dy: 0, rest: null }, // the thumb stick: which finger holds it, where it was put down, which way it leans
    vw: 0, vh: 0, left: 0, top: 0, cam: { x: w.c.x, y: w.c.y }, zoomed: true, frames: [], lags: [],
    fig: me >= 0 ? { i: me, x: mine[0], y: mine[1], tx: mine[0], ty: mine[1], dx: 0, dy: 1, carry: null, side, home, hero, w, haste: 0, slow: 0, root: 0,
      up: Object.fromEntries(A.trainOf(f.who[me][3] || 0).map((k) => [k, true])) } // (what I have learned: it changes how far I reach and how fast I am)
      : boat >= 0 ? { boat: true, i: -1, side: -1, x: mine[0], y: mine[1], tx: mine[0], ty: mine[1], dx: 0, dy: 1, w, hold: -1 } : null, // (my boat is steered like a figure)
    mine: false,    // I have steered my figure (until then, and when I am away, the server's word is shown as it is)
    inputs: [], corrected: null, queued: [0, 0, 0], // strike, small, big
    charge: null, casts: [null, null], stunEnds: 0,
    keys: new Set(), ptr: null, ptrAt: null, ptrSince: 0, dirty: false, sentAt: 0, timer: null, lastInput: 0,
    cdEnds: 0, struckAt: 0, wait: [0, 0], over: null, result: null, closeTimer: null, raf: 0, last: performance.now(),
  };
  if (me >= 0 || boat >= 0) {
    if (me >= 0) { ar.cam.x = mine[0]; ar.cam.y = mine[1]; }
    const to = (e) => { ar.ptrAt = { x: e.clientX, y: e.clientY }; };
    view.addEventListener('pointerdown', (e) => {
      if (!ar || ar.over || e.button > 0) return;
      e.preventDefault();
      try { view.setPointerCapture(e.pointerId); } catch (err) { /* not every browser can */ }
      if (e.pointerType !== 'mouse') { // a thumb on the left half takes the stick
        if (ar.stick.id === null && e.clientX < ar.left + ar.vw * 0.55) stickDown(e);
        return;
      }
      ar.ptr = e.pointerId;
      ar.ptrSince = performance.now();
      to(e);
      arenaPoint(true);
    });
    view.addEventListener('pointermove', (e) => {
      if (!ar) return;
      if (ar.stick.id === e.pointerId) stickLean(e);
      else if (ar.ptr === e.pointerId) to(e);
    });
    const up = (e) => {
      if (!ar) return;
      if (ar.stick.id === e.pointerId) return stickUp();
      if (ar.ptr !== e.pointerId) return;
      to(e);
      if (e.type === 'pointerup') arenaPoint(true); // it walks on to where the pointer was, and stops there
      ar.ptr = null;
    };
    view.addEventListener('pointerup', up);
    view.addEventListener('pointercancel', up);
    if (me >= 0) {
      btn.strike.addEventListener('pointerdown', (e) => { e.preventDefault(); arenaStrike(); });
      btn.small.addEventListener('pointerdown', (e) => { e.preventDefault(); arenaCast(0); });
      btn.big.addEventListener('pointerdown', (e) => { e.preventDefault(); arenaCast(1); });
    } else [btn.rock0, btn.rock1].forEach((el, k) => {
      // held down, the aim steadies; let go, the rock flies
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (err) { /* not every browser can */ } rockDown(k); });
      for (const type of ['pointerup', 'pointercancel']) el.addEventListener(type, () => rockUp(k));
    });
    pix.ready.then(() => { if (ar && ar.pix === pix) arenaRepaint(); }); // the weapon on the strike button comes with the pictures
  }
  arenaFit();
  ar.raf = requestAnimationFrame(arenaDraw);
}

// The picture is as big as the screen, in the screen's own pixels.
function arenaFit() {
  const r = ar.view.getBoundingClientRect();
  ar.vw = r.width;
  ar.vh = r.height;
  ar.left = r.left;
  ar.top = r.top;
  const dpr = window.devicePixelRatio || 1;
  const cs = getComputedStyle(ar.probe), px = (v) => parseFloat(v) || 0;
  // what is written along the edges keeps clear of a notch, and of the button that puts the raid away
  ar.pix.resize(r.width, r.height, dpr, { l: px(cs.paddingLeft), t: px(cs.paddingTop), r: px(cs.paddingRight) + (ar.me < 0 || ar.practice ? 44 : 0), b: px(cs.paddingBottom) });
  ar.px = Math.max(2, Math.round(3 * dpr)) / dpr; // a pixel of a button's picture, in pixels of the page
  arenaRepaint();
  // where the stick and the buttons lie over the picture: the arrows at its edge keep out of there
  ar.pix.keepOut([...ar.box.querySelectorAll('.ar-pad, .ar-stick')].map((el) => { const q = el.getBoundingClientRect(); return { x: q.left - r.left, y: q.top - r.top, w: q.width, h: q.height }; }));
}
const arenaRepaint = () => { if (ar.btn) for (const el of Object.values(ar.btn)) el.dataset.k = ''; };

function closeArena() {
  if (!ar) return;
  cancelAnimationFrame(ar.raf);
  clearTimeout(ar.closeTimer);
  clearTimeout(ar.timer);
  ar.link?.close();
  if (ar.practice) clearInterval(ar.practice.timer);
  arSeen = ar.run || ar.id;
  ar.box.hidden = true;
  ar.box.textContent = '';
  ar = null;
}

// ---- steering

const arenaLive = () => ar && (ar.me >= 0 || ar.boat >= 0) && !ar.over && ar.frames.length > 0;

// "Go there": my figure turns at once, and the server is told.
function arenaAim(x, y, exact = true) {
  if (!arenaLive() || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const me = ar.fig;
  if (!ar.mine) { ar.mine = true; me.tx = me.x; me.ty = me.y; }
  if (me.dash) {
    // Keep the latest turn or stop. A release must stop at the landing
    // point, never walk back to a position partway through the charge.
    ar.charge.next = x === me.x && y === me.y ? { stop: true } : { x, y };
    return;
  }
  const turn = !ar.aim || Math.hypot(x - ar.aim.x, y - ar.aim.y) > 0.6;
  ar.aim = { x, y };
  A.aim(me, x, y);
  A.face(me, 0.01);
  ar.lastInput = performance.now();
  ar.dirty = true;
  arenaSend('', exact || turn);
}
// Where the pointer is, on the island. A pointer that stays down leads the
// figure on: it keeps walking that way.
function arenaPoint(exact) {
  if (!arenaLive() || !ar.ptrAt) return;
  let { x, y } = ar.pix.at(ar.ptrAt.x - ar.left, ar.ptrAt.y - ar.top);
  if (!exact) {
    const dx = x - ar.fig.x, dy = y - ar.fig.y, d = Math.hypot(dx, dy);
    if (d < 0.4) return; // on the figure itself
    if (d < 3) { x = ar.fig.x + (dx / d) * 3; y = ar.fig.y + (dy / d) * 3; }
  }
  arenaAim(x, y, exact);
}
// The thumb stick. It is put down wherever the thumb lands on the left half of
// the screen, and leads the figure for as long as it leans.
const STICK_REACH = 46; // how far the knob travels, in pixels
function stickDown(e) {
  const st = ar.stick;
  st.id = e.pointerId;
  st.ox = clamp(e.clientX, ar.left + 70, ar.left + ar.vw - 70);
  st.oy = clamp(e.clientY, ar.top + 70, ar.top + ar.vh - 70);
  st.el.classList.add('on');
  stickLean(e);
}
function stickLean(e) {
  const st = ar.stick;
  let dx = e.clientX - st.ox, dy = e.clientY - st.oy;
  const d = Math.hypot(dx, dy);
  const lean = d > STICK_REACH * 0.24;
  const wasLeaning = st.dx || st.dy;
  st.dx = lean ? dx / d : 0;
  st.dy = lean ? dy / d : 0;
  if (lean || wasLeaning) arenaLead(!lean || !wasLeaning);
  if (d > STICK_REACH) { dx *= STICK_REACH / d; dy *= STICK_REACH / d; }
  if (!st.rest) { const r = st.el.getBoundingClientRect(); st.rest = { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
  // on whole pixels of its picture, like everything else here
  const snap = (v) => Math.round(v / ar.px) * ar.px;
  st.el.style.transform = 'translate(' + snap(st.ox - st.rest.x).toFixed(2) + 'px,' + snap(st.oy - st.rest.y).toFixed(2) + 'px)';
  st.el.firstChild.style.transform = 'translate(' + snap(dx).toFixed(2) + 'px,' + snap(dy).toFixed(2) + 'px)';
}
function stickUp() {
  const st = ar.stick;
  const led = st.dx || st.dy;
  st.id = null;
  st.dx = 0;
  st.dy = 0;
  st.rest = null;
  if (st.el) {
    st.el.classList.remove('on');
    st.el.style.transform = '';
    st.el.firstChild.style.transform = '';
  }
  if (led) arenaLead(true);
}
// Coalesce continuous movement. Turns, releases and attacks go immediately,
// carrying the latest destination so an attack cannot overtake a turn.
function arenaSend(action = '', urgent = false) {
  const mine = ar;
  if (!mine || (!mine.dirty && !action) || mine.over) return;
  const again = (ms) => { if (!mine.timer) mine.timer = setTimeout(() => { mine.timer = null; if (ar === mine) arenaSend(); }, ms); };
  const at = performance.now(), wait = A.TICK_MS - (at - mine.sentAt);
  if (!urgent && !action && wait > 0) return again(wait);
  const x = Number(mine.fig.tx.toFixed(2)), y = Number(mine.fig.ty.toFixed(2));
  const n = ++steerN;
  const query = '&n=' + n + '&x=' + x + '&y=' + y + action;
  if (mine.practice) practiceSteer(mine.practice, query);
  else {
    if (!mine.link?.send(query, urgent || !!action)) return again(A.TICK_MS);
    mine.inputs.push({ n, x, y, at });
    if (mine.inputs.length > 48) mine.inputs.shift();
  }
  mine.dirty = false;
  mine.sentAt = at;
  return n;
}
// A charge can finish locally before the next snapshot, or the server may
// find a collision we couldn't see. Deliver the buffered turn only once.
function arenaLandCharge() {
  const charge = ar.charge, me = ar.fig;
  if (!charge || charge.landed) return;
  charge.landed = true;
  me.dash = null;
  if (charge.next) {
    if (charge.next.stop) arenaAim(me.x, me.y);
    else arenaAim(charge.next.x, charge.next.y);
  }
}

// A frame older than the cast must neither undo the prediction nor play
// its effects again. A refusal restores the actual position and cooldown.
function arenaConfirm(f, sf, at, previewed) {
  const me = ar.fig, control = f.control;
  ar.stunEnds = at + (control?.stun || 0);
  if (!ar.mine && control) {
    me.dx = Math.cos(control.angle);
    me.dy = Math.sin(control.angle);
  }
  for (let slot = 0; slot < 2; slot++) {
    const ms = control ? control.wait[slot] : sf[7 + slot] * 100;
    const cast = ar.casts[slot];
    if (cast) {
      const confirmed = control ? control.casts[slot] >= cast.n : ms > 0;
      if (!confirmed && at - cast.at < 1200 && f.ph === 1) continue;
      ar.casts[slot] = null;
      if (cast.event) previewed.add(cast.event);
      if (!ms) {
        arenaNo(slot ? ar.btn.big : ar.btn.small);
        if (cast.event === 'step') ar.queued[0] = 0;
        if (cast.moves) {
          me.x = sf[0]; me.y = sf[1];
          me.dash = ar.charge = null;
          if (!ar.inputs.some((input) => input.n > cast.n)) {
            [me.tx, me.ty] = control?.target || sf;
          }
        }
      } else if (cast.moves && !ar.charge && control && !ar.inputs.some((input) => input.n > cast.n)) {
        [me.tx, me.ty] = control.target;
      }
    }
    ar.wait[slot] = ms > 0 ? at + ms : 0;
  }
  if (ar.charge && !ar.casts[0] && !(sf[2] & A.FLAG.dash)) {
    if (!ar.charge.landed) {
      me.x = sf[0]; me.y = sf[1];
      if (control) [me.tx, me.ty] = control.target;
      arenaLandCharge();
    }
    ar.charge = null;
  }
}

function arenaNo(el) {
  el.classList.remove('no');
  void el.offsetWidth;
  el.classList.add('no');
}
// What keeps me from striking or from using an ability right now, if anything.
function arenaHeld(f, ability) {
  const sf = f.f[ar.me];
  if (f.ph !== 1 || !sf) return 'wait';
  if (sf[2] & A.FLAG.away) return 'out';
  if (sf[2] & A.FLAG.down) return 'down';
  if (A.atHome(ar.fig)) return 'beach';
  if (sf[2] & (ability ? A.FLAG.mute : A.FLAG.blind)) return 'blind';
  return null;
}
// One press per button can wait through the end of a stun or a cooldown.
// Never store input through a countdown, respawn, blind or safe beach.
function arenaReady(f, index, now) {
  const held = arenaHeld(f, index !== 0);
  const end = index ? ar.wait[index - 1] : ar.cdEnds;
  const wait = Math.max(end, held === 'down' ? ar.stunEnds : 0) - now;
  if ((held && held !== 'down') || wait > INPUT_BUFFER) return 'blocked';
  // HTTP requests can overtake each other. Keep a follow-up strike behind
  // the teleport until it arrives. On the socket both can go out at once.
  if (!index && ar.casts[0]?.holdStrike) return 'wait';
  return held || wait > 0 ? 'wait' : 'ready';
}
function arenaPress(index, now, f, el) {
  const state = arenaReady(f, index, now);
  if (state === 'blocked') { arenaNo(el); return false; }
  if (state === 'wait') {
    ar.queued[index] = now + (!index && ar.casts[0]?.holdStrike ? 350 : INPUT_BUFFER + A.TICK_MS);
    return false;
  }
  ar.queued[index] = 0;
  if (!ar.mine) { ar.mine = true; ar.fig.tx = ar.fig.x; ar.fig.ty = ar.fig.y; }
  ar.lastInput = now;
  return true;
}
function arenaFlush(now, f) {
  for (const i of [1, 2, 0]) {
    if (!ar.queued[i]) continue;
    const state = arenaReady(f, i, now);
    if (now > ar.queued[i] || state === 'blocked') ar.queued[i] = 0;
    else if (state === 'ready') {
      if (i === 0) arenaStrike(); else arenaCast(i - 1);
    }
  }
}
function arenaStrike() {
  if (!arenaLive()) return;
  const now = performance.now();
  const f = ar.frames[ar.frames.length - 1].f;
  if (!arenaPress(0, now, f, ar.btn.strike)) return;
  ar.cdEnds = now + A.COOLDOWN * 1000;
  ar.struckAt = now;
  ar.pix.swing(ar.me);
  tone([294], 0.05, 0.06);
  arenaSend('&s=1&t=' + Math.round(ar.shown));
}
function arenaCast(slot) {
  if (!arenaLive() || ar.casts[slot]) return;
  const now = performance.now(), me = ar.fig;
  const f = ar.frames[ar.frames.length - 1].f;
  const el = slot ? ar.btn.big : ar.btn.small;
  if (!arenaPress(slot + 1, now, f, el)) return;
  const ability = A.KIT[me.hero][slot];
  const moves = ['charge', 'step', 'barricade'].includes(ability);
  if ((ability === 'step' || ability === 'charge') && (f.f[ar.me][2] & A.FLAG.root)) return arenaNo(el);
  // Send the original destination and facing before moving the local figure.
  const n = arenaSend('&a=' + (slot + 1) + '&h=' + Math.atan2(me.dy, me.dx).toFixed(6));
  if (!n) return arenaNo(el);
  const event = A.previewCast(me, slot, f);
  const cast = ar.casts[slot] = { n, at: now, event: event?.[0], moves };
  if (event) {
    if (ability === 'step') cast.holdStrike = !ar.practice && !ar.link.ordered;
    if (ability === 'charge') ar.charge = { next: null, landed: false };
    if (ability === 'barricade') cast.wall = [me.w.walls.at(-1).x, me.w.walls.at(-1).y];
    if (ability === 'bank') cast.cloud = [me.x, me.y, me.side];
    const figures = f.f.slice();
    figures[ar.me] = [me.x, me.y];
    arenaEvents({ ...f, f: figures }, [event]);
    ar.wait[slot] = now + A.waitOf(me, slot) * 1000;
  } else {
    // Targeted casts show the wind-up only. The server chooses the victim.
    ar.pix.cast(ar.me);
  }
  el.classList.remove('hit');
  void el.offsetWidth;
  el.classList.add('hit');
}
// A rock, for whoever looks on from a boat. The button (or the key) is held down to steady the aim, and the
// rock flies when it is let go. `k` is which of the two it is for.
// (A rock flies only so far: whoever is farther off than that cannot be thrown at.)
const rockFar = (f, k) => !f.f[k] || Math.hypot(f.f[k][0] - ar.fig.x, f.f[k][1] - ar.fig.y) > A.ROCK.range;
function rockDown(k) {
  if (!arenaLive() || ar.boat < 0 || ar.rock.at >= 0) return;
  const f = ar.frames[ar.frames.length - 1].f, b = f.b && f.b[ar.boat];
  if (!b || f.ph !== 1 || b[3] <= 0 || rockFar(f, k)) return arenaNo(ar.btn['rock' + k]);
  const now = performance.now();
  if (!ar.mine) { ar.mine = true; ar.fig.tx = ar.fig.x; ar.fig.ty = ar.fig.y; }
  if (!arenaSend('&ra=' + k)) return arenaNo(ar.btn['rock' + k]);
  ar.rock = { at: k, since: now };
  ar.fig.hold = 0; // (the boat is slow from now on)
  ar.lastInput = now;
  tone([392], 0.04, 0.05);
}
function rockUp(k) {
  if (!ar || ar.boat < 0 || ar.rock.at !== k) return;
  ar.rock = { at: -1, since: 0 };
  ar.fig.hold = -1;
  if (!arenaLive()) return;
  ar.lastInput = performance.now();
  arenaSend('&rt=' + k);
}
// Keys, for a computer: arrows or WASD to walk, space to strike, Q and E (or 1 and 2) for the abilities.
// (In a boat: the same keys steer it, and Q and E are held and let go to throw at the one or the other.)
const AR_KEYS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0] };
function arenaKey(e, down) {
  if (!ar) return false;
  if (e.key === 'Escape') { if (down && (ar.me < 0 || ar.practice)) closeArena(); return true; }
  if ((ar.me < 0 && ar.boat < 0) || e.ctrlKey || e.metaKey || e.altKey) return false;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (ar.boat >= 0) {
    const k = key === 'q' || key === '1' ? 0 : key === 'e' || key === '2' ? 1 : -1;
    if (k >= 0) { if (!down) rockUp(k); else if (!e.repeat) rockDown(k); return true; }
    if (key === ' ' || key === 'Enter') return true;
  }
  if (key === ' ' || key === 'Enter') { if (down && !e.repeat) arenaStrike(); return true; }
  if (key === 'q' || key === '1') { if (down && !e.repeat) arenaCast(0); return true; }
  if (key === 'e' || key === '2') { if (down && !e.repeat) arenaCast(1); return true; }
  if (!AR_KEYS[key]) return false;
  if (ar.keys.has(key) !== down) {
    if (down) ar.keys.add(key);
    else ar.keys.delete(key);
    arenaLead(true);
  }
  return true;
}

// Direction changes don't wait for a draw. While held, keep leading the
// figure a few paces ahead, and stop if opposite keys cancel each other.
function arenaLead(changed) {
  if (!arenaLive()) return;
  const me = ar.fig;
  let dx = ar.stick.dx, dy = ar.stick.dy;
  if (!dx && !dy) for (const k of ar.keys) { dx += AR_KEYS[k][0]; dy += AR_KEYS[k][1]; }
  const d = Math.hypot(dx, dy);
  if (me.boat && d > 0) {
    // A boat is steered like a compass: it sails round to the side of the island that is pointed at.
    const c = ar.w.c, r = ar.w.R + (A.BOAT.in + A.BOAT.out) / 2;
    arenaAim(c.x + (dx / d) * r, c.y + (dy / d) * r, changed);
  } else if (d > 0) arenaAim(me.x + (dx / d) * 3, me.y + (dy / d) * 3, changed);
  else if (changed) arenaAim(me.x, me.y);
}

// ---- where everybody is, many times a second

// Apply only the local parts of casts still in flight. Never change the
// snapshot, including other players' positions, shields or health.
function arenaFlags(flags) {
  const F = A.FLAG;
  if (flags & (F.down | F.away)) return flags;
  if (ar.casts[0]?.event === 'sprint') flags |= F.fast;
  if (ar.casts[1]?.event === 'slip') flags = (flags | F.slip) & ~(F.slow | F.root);
  if (ar.charge) flags = ar.fig.dash ? flags | F.dash : flags & ~F.dash;
  return flags;
}
function arenaWalls(f) {
  const wall = ar.casts[1]?.wall;
  return wall ? [...f.w, wall] : f.w;
}

// My own figure, one screen frame on.
function arenaMine(now, dt, f) {
  const me = ar.fig;
  const sf = f.f[ar.me];
  if (!sf) return;
  const F = A.FLAG;
  me.carry = sf[3] ? 1 : null;
  const flags = arenaFlags(sf[2]);
  me.haste = flags & F.fast ? 1 : 0;
  me.slow = flags & F.slow ? 1 : 0;
  me.root = flags & F.root ? 1 : 0;
  me.w.walls = arenaWalls(f).map((o) => ({ x: o[0], y: o[1], r: A.WALL.r }));
  arenaLead(false);
  if (me.dash && !(flags & F.down)) {
    A.previewCharge(me, f, dt);
    if (!me.dash) arenaLandCharge();
    return;
  }
  // The game is steering it (I have been away, or have not touched it yet).
  if ((sf[2] & F.auto) && now - ar.lastInput > 1000) ar.mine = false;
  const held = f.ph !== 1 || (flags & (F.down | F.dash));
  if ((sf[2] & F.away) && Math.hypot(sf[0] - me.x, sf[1] - me.y) > 3) { // out of hearts: back where I landed, and staying there
    me.x = sf[0]; me.y = sf[1];
    me.tx = me.x; me.ty = me.y;
  }
  if (!ar.mine || held) {
    const k = 1 - Math.exp(-dt * (held ? 18 : 12));
    me.x += (sf[0] - me.x) * k;
    me.y += (sf[1] - me.y) * k;
    ar.corrected = f;
    return;
  }
  for (let left = dt; left > 1e-4; left -= 0.05) A.move(me, Math.min(left, 0.05)); // in short steps, however rarely the screen is drawn
  if (ar.corrected === f || ar.charge || ar.casts.some((cast) => cast?.moves)) return;
  ar.corrected = f;
  const pos = TideRaidNet.replay(me, sf, f, ar.inputs, now);
  if (!pos) return;
  const off = Math.hypot(pos.x - me.x, pos.y - me.y);
  if (off < 0.12) return;
  const k = off > 2.2 ? 1 : 0.25;
  me.x += (pos.x - me.x) * k;
  me.y += (pos.y - me.y) * k;
}

// My own boat, one screen frame on: it sails the moment I say so, by the rule the server sails it by.
function arenaShip(now, dt, f) {
  const me = ar.fig, sb = f.b && f.b[ar.boat];
  if (!sb) return;
  arenaLead(false);
  // (a rock that is held back for too long is thrown for me, and so is the last one)
  if (ar.rock.at >= 0 && (now - ar.rock.since > (A.ROCK.aim + 2.5) * 1000 + 400 || sb[3] <= 0 || f.ph !== 1)) ar.rock = { at: -1, since: 0 };
  me.hold = ar.rock.at >= 0 ? (now - ar.rock.since) / 1000 : -1;
  if (sb[6] && now - ar.lastInput > 1000) ar.mine = false; // the game is steering it
  if (!ar.mine || f.ph !== 1) {
    const k = 1 - Math.exp(-dt * 12);
    me.x += (sb[1] - me.x) * k;
    me.y += (sb[2] - me.y) * k;
    ar.corrected = f;
    return;
  }
  for (let left = dt; left > 1e-4; left -= 0.05) A.move(me, Math.min(left, 0.05));
  if (ar.corrected === f) return;
  ar.corrected = f;
  const pos = TideRaidNet.replay(me, [sb[1], sb[2]], f, ar.inputs, now);
  if (!pos) return;
  const off = Math.hypot(pos.x - me.x, pos.y - me.y);
  if (off < 0.12) return;
  const k = off > 2.2 ? 1 : 0.25;
  me.x += (pos.x - me.x) * k;
  me.y += (pos.y - me.y) * k;
}

// What whoever looks on from a boat should be doing.
function boatGoal(f) {
  const b = f.b && f.b[ar.boat];
  if (!b) return '';
  const rocks = b[3] + (b[3] === 1 ? ' rock' : ' rocks');
  // (short, all of it: whatever is written up there is in the way of the sea that the boat is on)
  if (f.ph === 0) return 'Get ready: ' + rocks + ' to throw from your boat.';
  if (b[6] && !ar.mine) return 'The game is steering your boat. Steer to take over.';
  if (!b[3]) return 'No rocks left. Watch how it ends.';
  if (ar.rock.at >= 0) return 'Steady... let go to throw!';
  if (rockFar(f, 0) && rockFar(f, 1)) return 'Too far for a rock: sail closer.';
  return rocks + ': hold ' + (ar.touch ? 'a face' : 'Q or E') + ' to aim, let go to throw.';
}
// And the two who are in an attack on a neighbour.
function attackGoal(f, sf) {
  const F = A.FLAG, other = f.who.findIndex((x, i) => i !== ar.me), foe = ar.names[other], of = f.f[other];
  const breaking = f.atk === 2;
  if (f.ph === 0) {
    if (ar.guard) return foe + (breaking ? ' has come to break your buildings. Get ready!' : ' has come for your stores. Get ready!');
    return (breaking ? 'Get ready: stand at a ringed building until it breaks.' : 'Get ready: take a card, and carry it to your beach.') + ' Lose every heart and your attack is over.';
  }
  if ((sf[2] & F.auto) && !ar.mine) return 'The game is steering your figure. Walk to take over.';
  if (sf[2] & F.away) return ar.guard ? 'No hearts left: you are back in your village for a moment.' : 'No hearts left: your attack is over.';
  if (sf[2] & F.down) return 'Knocked down!';
  if (sf[2] & F.root) return 'Held fast by roots!';
  if (breaking) {
    if (ar.guard) return of && of[4] >= A.MARK && of[5] > 0 ? foe + ' is breaking a building: hit them!' : 'Keep ' + foe + ' away from the ringed buildings: a hit stops the breaking.';
    return sf[4] >= A.MARK && sf[5] > 0 ? 'Stay where you are: it is giving way!' : 'Stand at a ringed building until it breaks.';
  }
  if (ar.guard) {
    if (f.c.length) return 'A card is on the ground: touch it to put it back.';
    if (of && of[3]) return 'Stop ' + foe + ': a hit knocks the card out of their hands.';
    return 'Defend your stores: strike ' + foe + ' when they come for a card.';
  }
  if (sf[3]) return 'You have a card: run to your beach!';
  if (f.c.length) return 'A card is on the ground: grab it!';
  return f.got < f.cap ? 'Stand at a chest to take a card.' : 'There is nothing more to take.';
}

// What I should be doing right now, in a line.
function arenaGoal(f, sf) {
  if (ar.boat >= 0) return boatGoal(f);
  if (ar.me < 0) return f.atk ? 'You are watching this attack.' : 'You are watching this raid.';
  if (!sf) return '';
  if (f.atk) return attackGoal(f, sf);
  const F = A.FLAG;
  const name = (i) => ar.names[i];
  const many = ar.many, vil = f.vil || [];
  if (f.ph === 0) {
    if (many) return ar.guard ? 'Guard your stores, or raid a neighbour. What you take goes to the middle of your village.' : 'Get ready: take a card from any village, and carry it to your beach.';
    return ar.guard ? 'They are coming for your stores. Get ready!' : 'Get ready: take a card, and carry it to your beach.';
  }
  if ((sf[2] & F.auto) && !ar.mine) return 'The game is steering your figure. Walk to take over.';
  if (sf[2] & F.away) return 'No hearts left: you are back ' + (ar.guard ? 'in your village' : 'on your beach') + ' for a moment.';
  if (sf[2] & F.down) return 'Knocked down!';
  if (sf[2] & F.root) return 'Held fast by roots!';
  const carriers = f.f.map((x, i) => (x && x[3] ? i : -1)).filter((i) => i >= 0);
  const foe = carriers.find((i) => f.who[i][1] !== ar.side), mate = carriers.find((i) => f.who[i][1] === ar.side && i !== ar.me);
  const shut = f.t >= f.shut;                              // the stores are shut
  const wreck = (f.x || []).some((x) => x[2] && x[3]);     // a wreck lies ashore with a card in it
  const coming = (f.x || []).find((x) => !x[2]);           // the next one to come
  const sea = () => {                                      // what to do about what the sea brings, if anything
    if (f.c.length) return 'A card is on the ground: grab it!';
    if (wreck) return 'A wreck is ashore: stand at its chest to take the card.';
    if (foe !== undefined) return name(foe) + ' has a card: knock it out of their hands.';
    if (mate !== undefined) return name(mate) + ' has a card: keep the others away.';
    if (coming) return coming[4] <= 8000 ? 'A wreck is coming in. Be there first!' : ((f.x || []).some((x) => x[2]) ? 'Another wreck' : 'A wreck') + ' will come ashore soon.';
    return '';
  };
  if (many) {
    // Several villages: whoever has one guards it or raids a neighbour, and anybody else raids whom they like.
    const ours = (v) => v > 0 && vil[v - 1] && vil[v - 1][1] === ar.side; // (a card out of a village of my side: they are counted from 1)
    if (sf[3]) return (sf[2] & F.sea ? 'You have a card from the wreck' : 'You have a card') + (ar.guard ? ': carry it to the middle of your village!' : ': run to your beach!');
    if (f.c.some((c) => ours(c[4]))) return 'A card of yours is on the ground: touch it to put it back.';
    const thief = carriers.find((i) => f.who[i][1] !== ar.side && ours(f.f[i][13]));
    if (thief !== undefined) return 'Stop ' + name(thief) + ': a hit knocks your card out of their hands.';
    if (f.c.length) return 'A card is on the ground: grab it!';
    const open = !shut && vil.some((v) => v[1] !== ar.side && v[3] < v[2]);   // a village I can still take from
    const atRisk = !shut && vil.some((v) => v[1] === ar.side && v[3] < v[2]); // mine can still lose a card
    if (open && ar.guard) return atRisk ? 'Guard your stores, or raid a neighbour: stand at one of their chests.' : 'Your village has nothing more to lose. Raid a neighbour: stand at one of their chests.';
    if (open) return 'Stand at a chest to take a card.';
    if (atRisk) return 'Defend your stores until they are shut: strike whoever comes for a card.';
    return sea() || (shut ? 'The stores are shut.' : '');
  }
  if (ar.guard) {
    if (sf[3]) return 'You have a card from the wreck: carry it to the middle of your village!';
    if (f.c.some((c) => !c[3])) return 'A card is on the ground: touch it to put it back.';
    const thief = carriers.find((i) => f.who[i][1] !== ar.side && !(f.f[i][2] & F.sea));
    if (thief !== undefined) return 'Stop ' + name(thief) + ': a hit knocks the card out of their hands.';
    if (!shut) return 'Defend your stores until they are shut: strike whoever comes for a card.';
    return sea() || 'Your stores are shut.';
  }
  if (sf[3]) return (sf[2] & F.sea ? 'You have a card from the wreck' : 'You have a card') + ': run to your beach!';
  if (!shut && f.got < f.cap && !f.c.length && foe === undefined && mate === undefined) return 'Stand at a chest to take a card.';
  return sea() || (shut ? 'The stores are shut.' : '');
}
// Where the arrow at the edge of the screen should point: the thing I am after, when it is out of sight.
function arenaTarget(f, sf) {
  if (ar.me < 0 || !sf || f.ph === 2) return null;
  const me = ar.fig;
  const near = (list) => list.reduce((best, o) => (!best || Math.hypot(o.x - me.x, o.y - me.y) < Math.hypot(best.x - me.x, best.y - me.y) ? o : best), null);
  if (f.atk === 2) { // an attack on the buildings: to the nearest one that still stands
    const open = ar.guard ? null : near(A.MARKS.slice(0, (f.mk || []).length).filter((hi, j) => !f.mk[j]).map((hi) => ({ x: ar.w.huts[hi].x, y: ar.w.huts[hi].y })));
    return open ? { ...open, text: 'Break' } : null;
  }
  if (sf[3]) { const v = ar.w.villages[ar.home]; return v ? { x: v.x, y: v.y, text: 'Your village' } : { ...A.homePoint(me), text: 'Your beach' }; }
  const loose = near(f.c.map((c) => ({ x: c[0], y: c[1] })));
  if (loose) return { ...loose, text: 'Card' };
  const carrier = near(f.f.map((x, i) => (x && x[3] && f.who[i][1] !== ar.side ? { x: x[0], y: x[1] } : null)).filter(Boolean));
  if (carrier) return { ...carrier, text: 'Card' };
  if (f.f.some((x, i) => x && x[3] && i !== ar.me)) return null; // my teammate has it
  const shut = f.t >= f.shut;
  if (!shut && f.got < f.cap) return ar.guard || ar.many ? null : { x: ar.w.village.x, y: ar.w.village.y, text: 'Chests' }; // (several villages have arrows of their own)
  // nothing (more) to be had from the stores: to the wreck, or to where the next one comes ashore
  const wreck = near((f.x || []).filter((x) => (x[2] ? x[3] : x[4] <= 8000)).map((x) => ({ x: x[0], y: x[1] })));
  return wreck ? { ...wreck, text: 'Wreck' } : null;
}
// All the arrows: that one, and with several villages on the island one to each village that can still
// lose a card, in its owner's colour, so that everybody finds the others' stores (and the way back to their own).
function arenaTargets(f, sf) {
  const main = arenaTarget(f, sf), out = main ? [main] : [];
  if (ar.me < 0 || !sf || f.ph === 2 || !ar.many || sf[3] || f.t >= f.shut) return out;
  (f.vil || []).forEach((v, i) => {
    const at = ar.w.villages[i], p = ar.players[v[0]];
    if (!at || !p || v[3] >= v[2]) return;
    out.push({ x: at.x, y: at.y, text: i === ar.home ? 'Your village' : p.name, color: colorOf(p), still: true });
  });
  return out;
}

// Paints one of the three buttons anew, when what it shows has changed.
function arenaPaint(el, o) {
  const key = JSON.stringify(o) + ar.px;
  if (el.dataset.k === key) return;
  el.dataset.k = key;
  // An ability that can be used again says so with a blink.
  if (el.dataset.s === 'cool' && o.state === 'ready' && o.tone !== 'strike') {
    el.classList.remove('up');
    void el.offsetWidth;
    el.classList.add('up');
  }
  el.dataset.s = o.state;
  const c = el.firstChild, size = TideRaidView.button(c, o);
  c.style.width = (size.w * ar.px).toFixed(2) + 'px';
  c.style.height = (size.h * ar.px).toFixed(2) + 'px';
}

function arenaDraw() {
  if (!ar) return;
  ar.raf = requestAnimationFrame(arenaDraw);
  const now = performance.now(); // the clock the pictures are stamped with when they arrive
  const dt = clamp((now - ar.last) / 1000, 0, 1);
  ar.last = now;
  const fr = ar.frames;
  if (!fr.length) return;
  const f = fr[fr.length - 1].f; // the newest picture
  const clock = ar.over ? f.t : now - Math.min(...ar.lags); // the fight's own clock, as well as this page can tell
  const st = ar.shown = ar.over ? f.t : clamp(clock - ar.delay, ar.shown, f.t);
  let a = fr[0].f, b = fr[0].f;
  for (let i = fr.length - 1; i >= 0; i--) {
    if (fr[i].f.t <= st) { a = fr[i].f; b = (fr[i + 1] || fr[i]).f; break; }
  }
  const k = b.t > a.t ? clamp((st - a.t) / (b.t - a.t), 0, 1) : 0;
  if (ar.me >= 0 && !ar.over) {
    arenaMine(now, dt, f);
    arenaFlush(now, f);
    if (ar.ptr !== null && now - ar.ptrSince > 140) arenaPoint(false);
  } else if (ar.boat >= 0 && !ar.over) {
    arenaShip(now, dt, f);
    if (ar.ptr !== null && now - ar.ptrSince > 140) arenaPoint(false);
  }

  // Where everybody is right now: my own figure where I steered it, the others between two pictures.
  const figs = f.who.map((x, i) => {
    const p = a.f[i], q = b.f[i];
    const own = i === ar.me;
    const cur = own || ar.over ? f.f[i] : (k >= 0.5 ? q : p) || q || p;
    if (!cur) return null; // out of sight
    const glide = p && q && Math.hypot(q[0] - p[0], q[1] - p[1]) < 5; // (not when it was carried across the island in one go)
    return {
      x: own ? ar.fig.x : glide ? p[0] + (q[0] - p[0]) * k : cur[0],
      y: own ? ar.fig.y : glide ? p[1] + (q[1] - p[1]) * k : cur[1],
      flags: own ? arenaFlags(cur[2]) : cur[2], carry: cur[3], store: cur[4], grab: cur[5], hearts: cur[10], away: cur[12],
    };
  });

  // The boats of whoever looks on at an attack, the same way. (For my own: whom I hold a rock back for, and how steady my aim is, as this page knows it.)
  const boats = (f.b || []).map((x, i) => {
    const p = a.b && a.b[i], q = b.b && b.b[i], own = i === ar.boat && !ar.over;
    const cur = ar.over ? x : (k >= 0.5 ? q : p) || q || p || x;
    const glide = p && q && !ar.over;
    return {
      x: own ? ar.fig.x : glide ? p[1] + (q[1] - p[1]) * k : cur[1], y: own ? ar.fig.y : glide ? p[2] + (q[2] - p[2]) * k : cur[2], rocks: x[3],
      at: own ? ar.rock.at : cur[4], aim: own ? (ar.rock.at >= 0 ? clamp((now - ar.rock.since) / (A.ROCK.aim * 1000), 0, 1) * 100 : 0) : cur[5],
    };
  });

  // The view: all of the island while the countdown runs, then in on my own figure.
  const cam = { x: ar.w.c.x, y: ar.w.c.y, z: 1 };
  if (ar.me >= 0) {
    const t = clamp((clock + 900) / 700, 0, 1);
    const e = t * t * (3 - 2 * t);
    const kc = 1 - Math.exp(-dt * 12);
    ar.cam.x += (ar.fig.x - ar.cam.x) * kc;
    ar.cam.y += (ar.fig.y - ar.cam.y) * kc;
    cam.z = e;
    cam.x += (ar.cam.x - cam.x) * e;
    cam.y += (ar.cam.y - cam.y) * e;
  } else { // somebody watching is shown the middle of wherever the fight is
    const seen = figs.filter(Boolean);
    const mx = seen.length ? seen.reduce((s, o) => s + o.x, 0) / seen.length : cam.x, my = seen.length ? seen.reduce((s, o) => s + o.y, 0) / seen.length : cam.y;
    const kc = 1 - Math.exp(-dt * 2.5);
    // (from a boat: whoever the rock in hand is meant for, and the boat itself is kept on the screen where this is drawn)
    const held = ar.boat >= 0 && ar.rock.at >= 0 ? figs[ar.rock.at] : null;
    const fx = held ? held.x : mx, fy = held ? held.y : my, lean = ar.boat >= 0 ? 0.65 : 0.5;
    ar.cam.x += (cam.x * (1 - lean) + fx * lean - ar.cam.x) * kc;
    ar.cam.y += (cam.y * (1 - lean) + fy * lean - ar.cam.y) * kc;
    cam.x = ar.cam.x;
    cam.y = ar.cam.y;
  }
  ar.zoomed = cam.z < 0.8;

  const sf = ar.me >= 0 ? f.f[ar.me] : null;
  const held = sf ? arenaHeld(f, false) : 'wait', mute = sf ? arenaHeld(f, true) : 'wait';
  ar.pix.frame({
    now, dt, calm: calm(), figs, cards: f.c, walls: arenaWalls(f),
    clouds: ar.casts[1]?.cloud ? [...f.k, ar.casts[1].cloud] : f.k, pools: f.pools || null, vil: f.vil || null,
    got: f.got, cap: f.cap, left: clamp(f.n - Math.max(0, clock), 0, f.n), total: f.n, cam,
    // the stores are shut after so long, the fog comes after so long, and what the sea brings
    hearts: A.HEARTS, wrecks: f.x || [], hauled: f.hauled || 0,
    boats, rocks: f.r || [], marks: f.mk || null, // an attack on a neighbour: who looks on, what is in the air, and which buildings are broken
    shutIn: Number.isFinite(f.shut) ? f.shut - Math.max(0, clock) : undefined, fogIn: Number.isFinite(f.fog) ? f.fog - clock : undefined,
    me: sf ? { reach: A.reach(ar.fig), ready: !held && now >= ar.cdEnds } : null,
    goal: ar.over ? '' : arenaGoal(f, sf),
    how: sf && !ar.over && !ar.mine && clock > -2200 && clock < 6000
      ? (ar.touch ? 'Left thumb walks \u00B7 right thumb strikes' : 'Arrow keys or WASD walk \u00B7 Space strikes \u00B7 Q and E are your abilities')
      : ar.boat >= 0 && !ar.over && !ar.mine && clock > -2200 && clock < 8000
        ? (ar.touch ? 'Left thumb sails round the island' : 'Arrow keys or WASD sail round the island') : '',
    howWidth: ar.boat >= 0 || ar.touch ? 150 : 0, // (the words stay clear of the buttons)
    keep: ar.boat >= 0 && !ar.over ? { x: ar.fig.x, y: ar.fig.y } : null, // (my own boat is never off the screen)
    count: ar.over ? '' : clock < 0 ? String(Math.ceil(-clock / 1000)) : clock < 700 ? 'GO!' : '',
    targets: ar.over || ar.zoomed || !sf ? [] : arenaTargets(f, sf),
    over: ar.result,
    leave: ar.leaving ? (now - ar.leaving) / 280 : undefined,
  });
  const X = TidePixels;
  if (ar.boat >= 0) {
    // From a boat: a button for each of the two. While one is held down, its clock runs out as the aim steadies.
    const sb = f.b[ar.boat], live = f.ph === 1 && sb && sb[3] > 0 && !ar.over;
    [0, 1].forEach((j) => {
      const aiming = ar.rock.at === j, far = !aiming && live && rockFar(f, j);
      arenaPaint(ar.btn['rock' + j], {
        tone: aiming ? 'strike' : 'small', size: 30, icon: { tile: X.TILES[ar.heroes[j]] }, key: ar.touch ? '' : j ? 'E' : 'Q', got: TideRaidView.loaded(),
        label: far ? 'Too far' : String(ar.names[j]).slice(0, 9), state: live && !far && (aiming || ar.rock.at < 0) ? 'ready' : 'off',
        p: aiming ? Math.ceil((1 - clamp((now - ar.rock.since) / (A.ROCK.aim * 1000), 0, 1)) * 16) / 16 : 0,
      });
    });
    return;
  }
  if (!sf) return;

  // The three buttons.
  const state = held || (now < ar.cdEnds ? 'cool' : 'ready');
  arenaPaint(ar.btn.strike, {
    tone: 'strike', size: 30, icon: { tile: X.TILES[X.GEAR[ar.hero].weapon] }, key: ar.touch ? '' : 'Space', got: TideRaidView.loaded(),
    label: { wait: f.ph === 2 ? 'Over' : 'Ready?', out: 'Out!', down: 'Down!', beach: 'Safe', blind: 'Blind', cool: 'Strike', ready: 'Strike' }[state],
    state: state === 'ready' || state === 'cool' ? state : 'off',
    p: state === 'cool' ? Math.ceil(clamp((ar.cdEnds - now) / (A.COOLDOWN * 1000), 0, 1) * 16) / 16 : 0,
  });
  [ar.btn.small, ar.btn.big].forEach((el, slot) => {
    const total = A.waitOf(ar.fig, slot) * 1000;
    const wait = Math.max(0, ar.wait[slot] - now);
    arenaPaint(el, {
      tone: slot ? 'big' : 'small', size: 22, width: 28, icon: { art: X.ABILITY_ICON[A.KIT[ar.hero][slot]] }, key: ar.touch ? '' : slot ? 'E' : 'Q',
      label: ar.kit[slot ? 'big' : 'small'][0], state: mute ? 'off' : wait > 0 ? 'cool' : 'ready',
      p: wait > 0 ? Math.ceil(clamp(wait / total, 0, 1) * 24) / 24 : 0, secs: wait > 0 ? String(Math.ceil(wait / 1000)) : '',
    });
  });
}

// ---- what happens in the fight: it is shown, and heard

function buzz(ms) { if (navigator.vibrate) { try { navigator.vibrate(ms); } catch (e) { /* ignore */ } } }

function arenaEvents(f, events) {
  const me = ar.me;
  const mine = (i) => ar.side >= 0 && f.who[i] && f.who[i][1] === ar.side;
  for (const e of events) {
    ar.pix.event(e, f);
    const who = Number.isInteger(e[1]) ? f.f[e[1]] : null;
    const other = Number.isInteger(e[2]) && e[0] !== 'grab' ? f.f[e[2]] : null;
    if (e[0] === 'go') { tone([523, 784], 0.1); continue; }
    if (e[0] === 'wreck') { tone([131, 196, 262], 0.12, 0.1); buzz(60); continue; } // a horn
    if (e[0] === 'shut') { tone([330, 247], 0.08, 0.09); continue; }
    if (e[0] === 'fog') { tone([110, 98], 0.24, 0.08); continue; }
    if (e[0] === 'throw') { tone(ar.boat === e[3] ? [262, 196] : [196, 165], 0.05, 0.07); continue; } // a rock leaves a boat
    if (e[0] === 'rock') { tone([98], 0.06, 0.08); continue; }                                       // and comes down
    if (!who) continue;
    switch (e[0]) {
      case 'hit':
        if (!other) break;
        if (e[2] === me) { tone([196, 147], 0.09, 0.15); buzz(160); }
        else if (e[1] === me) tone([880, 1175], 0.06, 0.11);
        else tone([247], 0.05, 0.05);
        break;
      case 'out':
        if (e[1] === me) { tone([196, 147, 98], 0.12, 0.16); buzz(260); } else tone([147, 110], 0.07, 0.06);
        break;
      case 'in': if (e[1] === me) tone([392, 523], 0.07, 0.09); break;
      case 'block': tone([330, 330], 0.04, 0.06); break;
      case 'grab':
        if (ar.side >= 0) tone(mine(e[1]) ? [660, 880] : [440, 370], 0.06, 0.07);
        { const st = ar.w.stores[e[2]], v = st && f.vil ? f.vil[st.v] : null; if (ar.guard && (v ? v[1] === ar.side : !ar.many)) buzz(40); } // (one of my own stores)
        break;
      case 'pick': if (e[1] === me) tone([660, 880], 0.06, 0.09); break;
      case 'back': tone(ar.guard ? [523, 659] : [392, 330], 0.07, 0.08); break;
      case 'home': tone(mine(e[1]) ? [784, 988, 1175] : [392, 330], 0.07); break;
      case 'charge': if (e[1] === me) tone([220, 330], 0.05, 0.1); break;
      case 'whirl': tone([196, 262, 196], 0.05, 0.1); break;
      case 'sprint': if (e[1] === me) tone([523, 659, 784], 0.04, 0.08); break;
      case 'slip': if (e[1] === me) tone([784, 1047], 0.05, 0.08); break;
      case 'net': if (e[2] === me) { tone([233, 175], 0.08, 0.13); buzz(90); } else tone([311], 0.05, 0.06); break;
      case 'rip': tone([147, 131, 117], 0.07, 0.1); break;
      case 'shove': tone([175, 233], 0.05, 0.1); break;
      case 'wall': tone([131, 131], 0.06, 0.1); break;
      case 'step': if (e[1] === me) tone([622, 932], 0.05, 0.08); break;
      case 'bank': tone([156, 185], 0.1, 0.08); break;
      case 'snatch': if (e[2] === me) { tone([196, 147], 0.09, 0.13); buzz(120); } else tone([740, 988], 0.05, 0.09); break;
      case 'sand': tone([415, 311], 0.05, 0.08); break;
      case 'stoned': if (e[1] === me) { tone([147, 110], 0.1, 0.14); buzz(140); } else tone([185, 139], 0.06, 0.08); break;
      case 'break': tone([131, 98, 73], 0.12, 0.14); if (ar.guard) buzz(220); break;
      default:
    }
  }
}

// The closing picture: the island stands still and says how it went. Which
// cards went comes with the table's own news, a moment later.
function arenaOver(f) {
  ar.over = f;
  ar.link?.close();
  ar.keys.clear();
  ar.ptr = null;
  stickUp();
  const mine = ar.me >= 0 && f.f[ar.me] ? f.f.reduce((n, x, i) => n + (x && f.who[i][1] === ar.side ? x[9] + (x[11] || 0) : 0), 0) : 0; // out of the stores, and out of the wrecks
  const lost = (f.vil || []).reduce((n, v) => n + (v[1] === ar.side ? v[3] : 0), 0); // out of my side's own stores
  const broke = (f.mk || []).filter(Boolean).length; // (an attack on the buildings)
  ar.rock = { at: -1, since: 0 };
  const won = ar.me < 0 ? null : f.atk === 2 ? (ar.guard ? !broke : broke > 0)
    : ar.many && ar.guard ? (!lost || mine > lost ? true : mine < lost ? false : null) : ar.guard ? f.got === 0 : mine > 0;
  if (won === true) tone([523, 659, 784], 0.1);
  else if (won === false) { tone([392, 311], 0.16); if (ar.guard) buzz(200); }
  else tone([440, 523], 0.1, 0.06);
  ar.box.classList.add('over');
  arenaBanner();
  ar.closeTimer = setTimeout(arenaLeave, 3800);
  // A tap puts it away, but not one that was still meant for the fight.
  const since = performance.now();
  ar.box.onpointerdown = () => { if (ar && ar.over && performance.now() - since > 700) arenaLeave(); };
}
// The picture closes to the dark, and then the board is back.
function arenaLeave() {
  if (!ar || ar.leaving) return;
  if (calm()) return closeArena();
  ar.leaving = performance.now();
  clearTimeout(ar.closeTimer);
  ar.closeTimer = setTimeout(closeArena, 300);
}
function arenaBanner() {
  const g = ar && ar.practice ? ar.practice.g : S.game;
  if (!ar || !ar.over || !g) return;
  const f = ar.over, n = f.got;
  const cards = (k) => k + (k === 1 ? ' card' : ' cards');
  // Who carried off how many, and which cards once the table's news is in.
  const last = g.lastSkirmish && g.lastSkirmish.id === ar.id ? g.lastSkirmish : null;
  // (`n` out of the stores, `sea` out of the wrecks)
  const took = f.who.map((x, i) => ({ pi: x[0], side: x[1], n: f.f[i] ? f.f[i][9] : 0, sea: f.f[i] ? f.f[i][11] || 0 : 0 })).filter((x) => x.n + x.sea > 0);
  const mine = took.filter((x) => x.side === ar.side).reduce((s, x) => s + x.n + x.sea, 0);
  const mineOnly = took.filter((x) => x.pi === g.you).reduce((s, x) => s + x.n + x.sea, 0);
  const name = (pi) => (pi === g.you ? 'You' : g.players[pi] ? g.players[pi].name : 'Somebody');
  const victim = g.players[f.vil && f.vil[0] ? f.vil[0][0] : ar.first(f.guard)];
  const lost = (f.vil || []).reduce((k, v) => k + (v[1] === ar.side ? v[3] : 0), 0); // out of my side's own stores
  let text, won = null;
  const broke = (f.mk || []).filter(Boolean).length, buildings = (k) => k + (k === 1 ? ' building' : ' buildings');
  if (f.atk) {
    // An attack on a neighbour: what was broken, or what was taken.
    const lead = name(ar.first(f.lead));
    if (f.atk === 2) {
      if (ar.me < 0) text = broke ? lead + ' breaks ' + buildings(broke) + ' of ' + victim.name + "'s." : victim.name + ' beats back the attack.';
      else if (ar.guard) { won = !broke; text = broke ? (broke === 1 ? 'One of your buildings is broken.' : broke + ' of your buildings are broken.') : 'Attack beaten back!'; }
      else { won = broke > 0; text = broke ? 'You break ' + buildings(broke) + '!' : 'Your attack is beaten back.'; }
    } else if (ar.me < 0) text = n ? lead + ' takes ' + cards(n) + ' from ' + victim.name + '.' : victim.name + ' beats back the attack.';
    else if (ar.guard) { won = n === 0; text = n ? 'They get away with ' + cards(n) + '.' : 'Attack beaten back!'; }
    else { won = mine > 0; text = mine ? 'You get away with ' + cards(mine) + '!' : 'Your attack is beaten back.'; }
  } else if (ar.me < 0) text = ar.many ? (n ? cards(n) + ' carried off.' : 'Every village beats back the raid.') : n ? cards(n) + ' taken from ' + victim.name + '.' : victim.name + ' beats back the raid.';
  else if (ar.many && ar.guard) {
    // With a village of my own among several: what I kept, and what I took.
    if (!lost) { won = true; text = mine ? 'Your stores are safe, and you take ' + cards(mine) + '!' : 'Your stores are safe!'; }
    else if (mine) { won = mine > lost ? true : mine < lost ? false : null; text = 'You lose ' + cards(lost) + ' and take ' + cards(mine) + '.'; }
    else { won = false; text = 'They get away with ' + cards(lost) + '.'; }
  } else if (ar.guard) { won = n === 0; text = n ? 'They get away with ' + cards(n) + '.' : 'Raid beaten back!'; }
  else if (mine > 0) { won = true; text = mineOnly ? 'You get away with ' + cards(mineOnly) + '!' : 'Your team gets away with ' + cards(mine) + '!'; }
  else { won = false; text = took.length ? 'The loot goes to somebody else.' : 'Nobody gets away with a card.'; }
  const shown = (list, count, sea) => (last && last.loot ? (list || []).filter((l) => l.pi === count.pi).map((l) => ({ res: l.res || '', sea })) : Array.from({ length: sea ? count.sea : count.n }, () => ({ res: '', sea })));
  ar.result = {
    text, won,
    rows: took.map((x) => ({
      name: name(x.pi), color: colorOf(g.players[x.pi]),
      cards: shown(last && last.loot, x, false).concat(shown(last && last.haul, x, true)), // each { res, sea }: sea for one out of a wreck
    })),
  };
}

// ---- a practice raid: the same fight, run on this page against the game's own figures, with nothing at stake
//
// From the lobby, to try a character and the controls before the game. The
// fight is arena.js as the server runs it, stepped here as often as the server
// steps it, and shown by everything above as if its pictures had come in from
// the server. What the player steers goes straight into it.

const PRACTICE_NAMES = ['Pebble', 'Gull', 'Kelp']; // three, so that two are left whatever the player is called

// `role`: 'raid' (take a card and carry it home), 'guard' (keep the others away from the stores),
// 'both' (two villages: guard your own, or raid the neighbour's), 'attack' (an attack on a neighbour's
// buildings, with a boat throwing rocks) or 'rocks' (two others fight: the player has the boat).
function startPractice(role) {
  const seat = S.seats.find((s) => s.id === S.you);
  if (ar || S.game || !seat) return;
  closeModal();
  const setup = A.practice(seat.hero, role, { resources: rules.resources, time: Number(S.options.raidTime) });
  const sim = A.create(setup);
  const names = PRACTICE_NAMES.filter((n) => n.toLowerCase() !== String(seat.name).trim().toLowerCase());
  const colors = COLOR_ORDER.filter((c) => c !== seat.color);
  // The table as the raid's screen wants it: me, and the two the game steers.
  const g = {
    you: 0, skirmish: null, lastSkirmish: null,
    players: [{ name: seat.name, color: seat.color }, { name: names[0], color: colors[0] }, { name: names[1], color: colors[1] }],
  };
  const drill = { g, sim, timer: null, last: performance.now(), casts: [0, 0] };
  g.practice = drill;
  const own = sim.figures.find((o) => o.pi === 0) || A.boatOf(sim, 0); // my figure, or my boat
  const picture = () => JSON.parse(JSON.stringify({ ...A.frame(sim, own.boat ? -1 : own.side), control: A.controls(own, drill.casts) }));
  const first = picture();
  openArena(g, first);
  arenaFrame(first, drill.last);
  drill.timer = setInterval(() => {
    if (!ar || ar.practice !== drill) return clearInterval(drill.timer);
    const now = performance.now();
    A.step(sim, clamp((now - drill.last) / 1000, 0, 0.25));
    drill.last = now;
    if (sim.over) { // how it went, as the table would hear it: the banner shows which cards
      clearInterval(drill.timer);
      g.lastSkirmish = { id: sim.id, ...A.outcome(sim) };
    }
    arenaFrame(picture(), now);
  }, A.TICK_MS);
}
// The same commands as a live raid, delivered locally.
function practiceSteer(drill, query) {
  const q = new URLSearchParams(query);
  const go = q.has('x') && q.has('y');
  if (q.has('a')) drill.casts[Number(q.get('a')) - 1] = Number(q.get('n'));
  A.input(drill.sim, 0, {
    x: go ? Number(q.get('x')) : NaN, y: go ? Number(q.get('y')) : NaN,
    strike: q.get('s') === '1', small: q.get('a') === '1', big: q.get('a') === '2',
    heading: q.has('h') ? Number(q.get('h')) : undefined,
    aim: q.has('ra') ? Number(q.get('ra')) : undefined, hurl: q.has('rt') ? Number(q.get('rt')) : undefined, // (from a boat)
  });
}
function modalPractice() {
  const seat = S.seats.find((s) => s.id === S.you);
  if (!seat || S.game || S.options.raids !== 'live' || !A.isHero(seat.hero)) return null;
  const role = (id, pic, name, text, wide) => h('button', { class: 'train ability' + (wide ? ' wide' : ''), onclick: () => startPractice(id) },
    h('span', { class: 'ability-pic plain' }, pic), h('div', null, h('b', { text: name }), h('div', { class: 'hint', text })));
  return sheet('Practice raid', null, [
    h('p', { text: 'Try the ' + A.HEROES[seat.hero].name + ' against two bots, with nothing at stake. It lasts as long as a raid at this table: ' + (S.options.raidTime || 60) + ' seconds.' }),
    h('div', { class: 'train-list roles' },
      role('raid', heroIcon('chest', 2), 'Raid', 'Take a card from a chest and carry it to your beach.'),
      role('guard', pixIcon('lock', 3), 'Defend', 'Keep the raiders away from your stores.'),
      role('both', pixIcon('hut', 1, colorOf(seat)), 'Two villages', 'You and a neighbour each have one: guard yours, or raid theirs.', true),
      role('attack', pixIcon('house', 3), 'Attack', 'Break two buildings of a neighbour, while a boat throws rocks at you. ' + A.DUEL.time + ' seconds.'),
      role('rocks', pixIcon('stone', 4), 'Rocks', 'Two others fight: you are in a boat with three rocks to throw. ' + A.DUEL.time + ' seconds.')),
  ]);
}

function modalBoon() {
  return sheet('Fair winds!', 'star', [
    h('p', { text: 'You rolled doubles. Take one resource of your choice.' }),
    resGrid({ onPick: (r) => act({ type: 'boon', res: r }) }),
  ], { forced: true });
}

function modalLore(g, card) {
  const info = LORE[card];
  const block = loreBlock(g, card);
  const pick = S.ui.pick;
  // (Training, when it can be played: the choices say it all, and a phone held sideways has no room for more)
  const body = card === 'training' && !block ? [] : [h('p', { text: info.text })];
  const play = async (extra) => {
    if (await act({ type: 'playLore', card, ...extra })) { S.ui.pick = []; closeModal(); }
  };
  if (block) {
    body.push(h('p', { class: 'note', text: block }));
  } else if (card === 'bounty') {
    body.push(h('h3', { text: 'Pick two (tap twice for two of the same)' }));
    body.push(resGrid({
      count: (r) => pick.filter((x) => x === r).length,
      onPick: (r) => { if (pick.length < 2) { pick.push(r); renderModal(); } },
      onMinus: (r) => { const i = pick.indexOf(r); if (i >= 0) { pick.splice(i, 1); renderModal(); } },
    }));
    body.push(h('button', { class: 'btn primary big', text: 'Take them', disabled: pick.length !== 2, onclick: () => play({ res: pick.slice() }) }));
  } else if (card === 'toll') {
    body.push(h('h3', { text: 'Which resource?' }));
    body.push(resGrid({ selected: (r) => pick[0] === r, onPick: (r) => { S.ui.pick = [r]; renderModal(); } }));
    body.push(h('button', { class: 'btn primary big', text: pick[0] ? 'Collect ' + pick[0] : 'Pick a resource', disabled: !pick[0], onclick: () => play({ res: pick[0] }) }));
  } else if (card === 'training') {
    const p = g.players[g.you], done = p.trained || [];
    body.push(h('h3', { text: 'Your ' + A.HEROES[p.hero].name + ' learns one thing, for every raid in this game' }));
    body.push(trainRows(p.hero, done, pick[0], (k) => { S.ui.pick = [k]; renderModal(); }));
    body.push(h('button', { class: 'btn primary big', text: pick[0] ? 'Learn ' + A.TRAINING[pick[0]][0] : 'Pick one', disabled: !pick[0], onclick: () => play({ skill: pick[0] }) }));
  } else {
    body.push(h('button', { class: 'btn primary big', text: 'Play ' + info.name, onclick: () => play({}) }));
  }
  return sheet(info.name, info.icon, body);
}

function modalTrade(g) {
  const me = g.you;
  const ui = S.ui;
  const hand = g.players[me].hand;
  const mi = mateOf(g);
  const tab = (id, text) => h('button', { class: ui.tradeTab === id ? 'on' : '', text, onclick: () => { ui.tradeTab = id; renderModal(); } });
  const body = [h('div', { class: 'tabs' }, tab('bank', 'Market'), tab('players', mi >= 0 ? 'Players' : 'Other players'), mi >= 0 && tab('mate', 'Teammate'))];

  if (ui.tradeTab === 'mate' && mi >= 0) {
    const mate = g.players[mi];
    const gift = ui.gift;
    const n = sumCards(gift);
    body.push(h('p', { class: 'muted small-text', text: 'Hand cards to ' + mate.name + ' for nothing in return. It happens at once.' }));
    body.push(h('h3', { text: mate.name + ' holds' }));
    body.push(mate.cards && mate.hand ? bundle(mate.hand) : h('p', { class: 'muted small-text', text: 'No cards.' }));
    body.push(h('h3', { text: 'You give (tap to add)' }));
    body.push(resGrid({
      big: (r) => hand[r], count: (r) => gift[r] || 0, disabled: (r) => hand[r] <= 0,
      onPick: (r) => { if ((gift[r] || 0) < hand[r]) { gift[r] = (gift[r] || 0) + 1; renderModal(); } },
      onMinus: (r) => { if (gift[r] > 0) { gift[r]--; renderModal(); } },
    }));
    body.push(h('button', { class: 'btn primary big', disabled: !n, text: n ? 'Give ' + n + (n > 1 ? ' cards' : ' card') + ' to ' + mate.name : 'Pick cards to give',
      onclick: async () => {
        const cards = Object.fromEntries(rules.resources.filter((r) => gift[r] > 0).map((r) => [r, gift[r]]));
        if (await act({ type: 'give', to: mi, cards })) ui.gift = {};
      } }));
  } else if (ui.tradeTab === 'bank') {
    const give = ui.bankGive, want = ui.bankWant;
    body.push(h('h3', { text: 'You give' }));
    body.push(resGrid({
      big: (r) => hand[r], sub: (r) => g.rates[r] + ' for 1',
      selected: (r) => give === r, disabled: (r) => hand[r] < g.rates[r],
      onPick: (r) => { ui.bankGive = r; if (ui.bankWant === r) ui.bankWant = null; renderModal(); },
    }));
    body.push(h('h3', { text: 'You get' }));
    body.push(resGrid({ selected: (r) => want === r, disabled: (r) => r === give, onPick: (r) => { ui.bankWant = r; renderModal(); } }));
    body.push(h('button', { class: 'btn primary big', disabled: !give || !want,
      text: give && want ? 'Trade ' + g.rates[give] + ' ' + give + ' for 1 ' + want : 'Pick what to give and get',
      onclick: () => act({ type: 'bankTrade', give, want }) }));
    body.push(h('p', { class: 'muted small-text', text: `The market takes 4 of a kind for 1. A ${rules.terms.hut} or ${rules.terms.keep} on a market corner improves that to 3 for 1, or 2 for 1 for the pictured resource.` }));
  } else if (g.trade && g.trade.from === me) {
    const tr = g.trade;
    body.push(swapView('You give', tr.give, 'You get', tr.want));
    body.push(h('h3', { text: 'Answers' }));
    g.players.forEach((p, i) => {
      if (i === me) return;
      const r = tr.responses[i];
      const c = r === 'counter' && tr.counters ? tr.counters[i] : null;
      if (c) {
        const can = rules.resources.every((x) => hand[x] >= c.want[x]);
        body.push(h('div', { class: 'resp counter' },
          h('div', { class: 'resp-head' }, h('span', { class: 'dot', style: 'background:' + colorOf(p) }), h('span', { class: 'name', text: p.name }), h('span', { class: 'tag gold', text: 'Counter-offer' })),
          swapView('You give', c.want, 'You get', c.give),
          !can && h('div', { class: 'muted small-text', text: 'You do not have the cards they are asking for.' }),
          h('button', { class: 'btn primary small', disabled: !can, text: 'Accept ' + p.name + "'s deal", onclick: () => act({ type: 'acceptCounter', with: i }) })));
        return;
      }
      body.push(h('div', { class: 'resp' },
        h('span', { class: 'dot', style: 'background:' + colorOf(p) }), h('span', { class: 'name', text: p.name }),
        r === 'accept' ? h('button', { class: 'btn primary small', text: 'Trade with ' + p.name, onclick: () => act({ type: 'confirmTrade', with: i }) })
          : r === 'decline' ? h('span', { class: 'no', text: 'No thanks' })
            : h('span', { class: 'muted', text: 'Thinking\u2026' })));
    });
    body.push(h('button', { class: 'btn', text: 'Withdraw the offer', onclick: () => act({ type: 'cancelTrade' }) }));
  } else {
    const give = ui.give, want = ui.want;
    body.push(h('h3', { text: 'You give (tap to add)' }));
    body.push(resGrid({
      big: (r) => hand[r], count: (r) => give[r] || 0, disabled: (r) => hand[r] <= 0,
      onPick: (r) => { if ((give[r] || 0) < hand[r]) { give[r] = (give[r] || 0) + 1; want[r] = 0; renderModal(); } },
      onMinus: (r) => { if (give[r] > 0) { give[r]--; renderModal(); } },
    }));
    body.push(h('h3', { text: 'You want (tap to add)' }));
    body.push(resGrid({
      count: (r) => want[r] || 0,
      onPick: (r) => { if ((want[r] || 0) < 9) { want[r] = (want[r] || 0) + 1; give[r] = 0; renderModal(); } },
      onMinus: (r) => { if (want[r] > 0) { want[r]--; renderModal(); } },
    }));
    const ready = sumCards(give) > 0 && sumCards(want) > 0;
    body.push(h('button', { class: 'btn primary big', disabled: !ready, text: ready ? 'Offer to everyone' : 'Pick cards on both sides',
      onclick: async () => {
        const clean = (o) => Object.fromEntries(rules.resources.filter((r) => o[r] > 0).map((r) => [r, o[r]]));
        if (await act({ type: 'offerTrade', give: clean(give), want: clean(want) })) { ui.give = {}; ui.want = {}; }
      } }));
  }
  return sheet('Trade', 'trade', body);
}

// Answering someone's offer with a different deal.
function modalCounter(g) {
  const tr = g.trade;
  const me = g.you;
  const ui = S.ui;
  if (!tr || me < 0 || tr.from === me) return null;
  const from = g.players[tr.from];
  const hand = g.players[me].hand;
  if (ui.counterFor !== tr.id) {
    ui.counterFor = tr.id;
    ui.cGive = {}; ui.cWant = {};
    for (const r of rules.resources) { ui.cGive[r] = Math.min(tr.want[r] || 0, hand[r]); ui.cWant[r] = tr.give[r] || 0; }
  }
  const give = ui.cGive, want = ui.cWant;
  for (const r of rules.resources) if ((give[r] || 0) > hand[r]) give[r] = hand[r];
  const ready = sumCards(give) > 0 && sumCards(want) > 0;
  const same = rules.resources.every((r) => (give[r] || 0) === (tr.want[r] || 0) && (want[r] || 0) === (tr.give[r] || 0));
  return sheet('Counter-offer', 'trade', [
    h('p', { class: 'muted small-text', text: 'Change the deal and send it back to ' + from.name + '.' }),
    h('h3', { text: 'You give (tap to add)' }),
    resGrid({
      big: (r) => hand[r], count: (r) => give[r] || 0, disabled: (r) => hand[r] <= 0,
      onPick: (r) => { if ((give[r] || 0) < hand[r]) { give[r] = (give[r] || 0) + 1; want[r] = 0; renderModal(); } },
      onMinus: (r) => { if (give[r] > 0) { give[r]--; renderModal(); } },
    }),
    h('h3', { text: 'You want (tap to add)' }),
    resGrid({
      count: (r) => want[r] || 0,
      onPick: (r) => { if ((want[r] || 0) < 9) { want[r] = (want[r] || 0) + 1; give[r] = 0; renderModal(); } },
      onMinus: (r) => { if (want[r] > 0) { want[r]--; renderModal(); } },
    }),
    h('button', { class: 'btn primary big', disabled: !ready || same,
      text: !ready ? 'Pick cards on both sides' : same ? 'Same as their offer: change something' : 'Send to ' + from.name,
      onclick: async () => {
        const clean = (o) => Object.fromEntries(rules.resources.filter((r) => o[r] > 0).map((r) => [r, o[r]]));
        if (await act({ type: 'counterTrade', id: tr.id, give: clean(give), want: clean(want) })) { ui.counterFor = null; closeModal(); }
      } }),
  ]);
}

function modalRules() {
  const g = S.game;
  const teams = teamPlay();
  const target = g ? g.goal : (teams ? S.options.teamTarget : S.options.target) || 10;
  const costs = g ? g.costs : rules.costs;
  // How raids are settled here (a game from before raids could be fought has plain ones;
  // with no table open, the rules are those a new table starts with).
  const raids = (g ? g.options.raids : S.options.raids) || (g ? 'plain' : 'live');
  const duels = raids === 'duel', live = raids === 'live';
  const costRow = (kind, text) => [ic(kind, 'piece', '#ffc857'), h('div', null, h('b', { text: buildName(kind) }), h('div', { class: 'muted small-text', text })), bundle(costs[kind])];
  const li = (...kids) => h('li', null, ...kids);
  return sheet('How to play', 'lore', h('div', { class: 'rules', style: 'display:flex;flex-direction:column;gap:10px' },
    h('p', { text: teams
      ? 'You play in teams of two. Your renown and your teammate\'s are added together: the first team to reach ' + target + ' on one of its own turns wins.'
      : 'Be the first to reach ' + target + ' renown on your own turn.' }),
    teams && [h('h3', { text: 'Playing as a team' }),
      h('ul', null,
        li('The teams take turns, so you never play straight after your teammate.'),
        li('You see your teammate\'s cards, and they see yours.'),
        li('On your turn you can hand your teammate cards for nothing: tap Trade, then Teammate.'),
        li('The fog never raids your teammate, and a Toll is never charged to them. A tile under the fog still pays nobody.'),
        li(`Your teammate's ${rules.terms.huts} and ${rules.terms.keeps} do not block your ${rules.terms.walkways} or cut your chain. You still build only from your own network.`),
        li('Titles belong to one player and count for the team.'))],
    h('h3', { text: rules.name + ' costs' }),
    h('div', { class: 'costs' },
      costRow('walkway', 'Extends your network along an edge.'),
      costRow('hut', '1 renown. Gathers 1 from each tile around it.'),
      costRow('keep', `2 renown. Replaces a ${rules.terms.hut} and gathers 2.`),
      costRow('lore', 'A secret card with a special power.')),
    h('h3', { text: 'Your turn' }),
    h('ul', null,
      li(`Roll the dice. Every tile showing that number pays its resource to the ${rules.terms.huts} and ${rules.terms.keeps} on its corners.`),
      li(`Then build, trade with the market or with other players, and play at most one ${rules.terms.lore} card.`),
      li('End your turn when you are done.'),
      li('Not sure what something is? Tap any tile, market, building or player to find out.')),
    h('h3', { text: 'Trading with players' }),
    h('p', { text: 'On your turn, offer a trade to everyone. The others can accept, say no, or send back a counter-offer, and you choose which deal to take.' }),
    h('h3', { text: 'The tiles' }),
    h('div', { class: 'bundle', style: 'justify-content:flex-start' }, Object.keys(rules.terrain).filter((t) => rules.terrain[t].res).map((t) =>
      h('span', { class: 'qty' }, ic(rules.terrain[t].res), rules.terrain[t].name + ' \u2192 ' + rules.terrain[t].res))),
    h('p', { class: 'muted small-text', text: 'The bar under each number shows how often it is rolled. The sandbar gives nothing.' }),
    h('h3', { text: 'Building rules' }),
    h('ul', null,
      li(`${capitalize(rules.terms.walkways)} must touch your own ${rules.terms.walkway}, ${rules.terms.hut} or ${rules.terms.keep}.`),
      li(`A ${rules.terms.hut} needs one of your ${rules.terms.walkways}, and no building on any neighbouring corner.`),
      li(`You have 16 ${rules.terms.walkways}, 5 ${rules.terms.huts} and 4 ${rules.terms.keeps}. Raising a ${rules.terms.keep} gives the ${rules.terms.hut} piece back.`)),
    h('h3', { text: 'The fog (rolling a 7)' }),
    h('ul', null,
      li(`No tile pays out. Anyone holding more than 8 cards discards down to 8 (each ${rules.terms.keep} stores 1 more).`),
      li('The roller moves the fog to any tile. That tile pays nothing while the fog sits on it.'),
      li(live ? 'Then there is a raid on everybody with a building on that tile: see Raids.'
        : 'The roller then raids one ' + (teams ? 'opponent' : 'player') + ' with a building on that tile' + (duels ? ': see Raids.' : ' and takes a random card.'))),
    live && [h('h3', { text: 'Raids' }),
      h('ul', null,
        li('A raid is fought live for ' + raidSecs() + ' seconds on one island. Everybody at the table is in it, each steering their own character.'),
        li('Everybody with a building on the fogged tile has a village on the island, in their own colour, with five stores that hold their cards: one store for each resource. That goes for whoever moved the fog as well. One village lies in the middle; two or three lie spread out, on a bigger island.'),
        li((teams ? 'Whoever has a village starts in it, together with their teammate. ' : 'Whoever has a village starts in it. ') + 'Everybody else lands on a beach of their own, and whoever moved the fog lands nearest the middle.'),
        li('Everybody can raid every village that is not ' + (teams ? 'their own side\'s' : 'their own') + ': those from the beaches, and those with a village, who can leave it to raid a neighbour. Stand in a store for a moment to take a card from it (any card, if that store is empty), then carry it home: to your own beach, or to the middle of your village if you have one. There it is yours.'),
        li('Arrows at the edge of the screen show the way to each village that can still lose a card, in its owner\'s colour.'),
        li('Anybody can strike anybody who is not on their side. A hit knocks a figure down for a moment, and whoever is hit drops the card they carry. It lies where it fell: anybody else who walks over it has it, and whoever it was taken from puts it back in its store by touching it.'),
        li('Everybody has ' + A.HEARTS + ' hearts, and a hit costs one. Whoever has none left is carried back to where they started, is out of the fight for a few seconds, and comes back with all of them.'),
        li('Your own beach is out of the fight: nobody else can step on it, and nobody there strikes or is struck.'),
        li(`A ${rules.terms.hut} on the fogged tile lets at most 1 of its owner's cards go in a raid, a ${rules.terms.keep} at most 2, however many villages are on the island. The stores are shut when the first part of the raid is over: if no card has left a village by then, the raid on it is beaten back. A card that is still on its way when time is up stays with its owner.`),
        li('Then the sea brings more: twice a wreck comes ashore with a card from the bank in its chest, the first as the stores are shut. That card is for anybody, and it has a blue edge. It is carried home like any other card.'),
        li('Towards the end the fog rolls in. From then on you see only who and what is near you or your teammate.'),
        li('On a phone your left thumb walks with the stick, and the three buttons under your right thumb are your strike and your two abilities. On a computer the arrow keys or W, A, S and D walk (or click where to go), and the space bar, Q and E do the rest. The game steers for a bot, and for a player who is away.')),
      h('h3', { text: 'Attacking a neighbour' }),
      h('ul', null,
        li('On your own turn you can attack a neighbour: somebody ' + (teams ? 'of the other side ' : '') + 'with a building on a tile where you have one too. It costs ' + costText((g ? g.costs : rules.costs).attack) + ', whatever comes of it, and you can do it once in a turn.'),
        li('It is a fight of ' + raidSecsOf(A.DUEL.time) + ' seconds between the two of you alone, in their village on a small island. You say what you have come for: to plunder their stores (up to ' + ATTACK_LOOT.hut + ` cards, or ${ATTACK_LOOT.keep} from somebody with a ${rules.terms.keep} there), or to break up to 2 of their buildings on the tiles you share.`),
        li('To break a building, stand at its wall until it gives way. A hit stops you, and you start again. A broken building still stands and keeps its renown, but it gathers nothing for as many rolls as there are players at the table.'),
        li('Both of you have a heart more than in a raid, and whoever is attacked has another one on top. An attacker with no heart left is carried off, and the attack is over.'),
        li('Everybody else looks on from a boat that sails round the island, with rocks to throw at either of them: 2 each at a table of up to four, 1 each at five or six. Point to the side of the island you want to be on, and sail close: a rock does not fly far. Hold the button of the one you mean to steady your aim, and let go to throw: the ring shows how far off the rock may land, and your boat is slow while you hold it. A rock knocks a figure down for a moment, and it can be dodged.'),
        li('Whoever was attacked is left in peace until they have ended a turn of their own.')),
      h('h3', { text: 'Characters' }),
      h('p', { text: 'Everybody chooses a character before the game starts. Each has a trait that is always on, a small ability and a big one that takes longer to be ready again. While the table waits in the lobby, Practice raid lets you try yours against two bots, with nothing at stake.' }),
      A.HERO_IDS.map((id) => heroCard(id)),
      h('h3', { text: 'Training' }),
      h('p', { text: `A Training card from the ${rules.terms.lore} deck makes your character stronger in every raid for the rest of the game. Each time you play one, your character learns one of three things, and each can be learned once. Everybody sees who has trained: a star under the name for each.` }),
      h('ul', null,
        li(h('b', { text: A.TRAINING.heart[0] + ': ' }), A.TRAINING.heart[1]),
        li(h('b', { text: A.TRAINING.drill[0] + ': ' }), A.TRAINING.drill[1]),
        li(h('b', { text: A.TRAINING.trait[0] + ': ' }), 'your character\'s own trait grows stronger.',
          h('ul', null, A.HERO_IDS.map((id) => li(h('b', { text: A.HEROES[id].name + ': ' }), A.HEROES[id].master)))))],
    duels && [h('h3', { text: 'Raids' }),
      h('ul', null,
        li('A raid is fought over the five stores of whoever is raided, one store for each resource.'),
        li(teams
          ? 'The raider and their teammate each place a strike on a store. The player who is raided and their teammate each place a guard. Teammates see each other\'s picks, and the other side sees nothing.'
          : 'The raider places two strikes, and the player who is raided places two guards. Neither sees what the other picks.'),
        li('A guard stops every strike on its store. Each strike that gets through takes 1 card from that store, or any card if the store is empty.'),
        li('The cards go to the raider, whose ' + (teams ? 'own strike lands before their teammate\'s.' : 'first strike lands first.')),
        li(`A ${rules.terms.hut} on the fogged tile lets at most 1 card go in a raid, a ${rules.terms.keep} at most 2.`),
        li('Everyone picks at once and has ' + Math.round(S.duelTime / 1000) + ' seconds. A pick that is not made in time lands on a random store.'))],
    h('h3', { text: 'Fair winds' }),
    h('p', { text: 'Roll doubles and you take one resource of your choice (if the host switched this on).' }),
    h('h3', { text: 'Markets' }),
    h('p', { text: 'Anyone can swap 4 of one resource for 1 of another. Build on a market corner for 3 for 1, or 2 for 1 for the resource on its sign.' }),
    h('h3', { text: 'Titles (2 renown each, and they can be taken from you)' }),
    h('ul', null,
      li(h('b', { text: 'Wayfinder: ' }), `the longest unbroken chain of ${rules.terms.walkways}, at least 5 long. An opponent building on a corner cuts the chain.`),
      li(h('b', { text: 'Fogwarden: ' }), 'the most scouts sent out, at least 3.')),
    h('h3', { text: `${capitalize(rules.terms.lore)} cards` }),
    h('ul', null, loreTypes(live).map((t) => li(h('b', { text: LORE[t].name + ': ' }), LORE[t].text))),
    h('p', { class: 'muted small-text', text: `You cannot play a ${rules.terms.lore} card on the turn you buy it.` })));
}

function modalLog(g) {
  return sheet('What happened', 'lore', h('div', { class: 'logbox' }, g.log.map((e) => logLine(g, e))));
}

function modalMenu() {
  const g = S.game;
  const playing = g && g.you >= 0;
  return sheet('Menu', 'menu', h('div', { class: 'choice' },
    fullScreenButton(),
    h('button', { class: 'btn', text: 'How to play', onclick: () => openModal({ type: 'rules' }) }),
    g && h('button', { class: 'btn', text: 'What happened (game log)', onclick: () => openModal({ type: 'log' }) }),
    h('button', { class: 'btn', text: 'Sound: ' + (S.sound ? 'on' : 'off'), onclick: () => { S.sound = !S.sound; store('sound', S.sound ? 'on' : 'off'); if (S.sound) tone([523, 784]); renderModal(); } }),
    h('button', { class: 'btn', text: 'Animations: ' + (calm() ? 'off' : 'on'), onclick: () => { store('motion', calm() ? 'on' : 'off'); applyMotion(); renderModal(); } }),
    h('button', { class: 'btn', text: 'Invite or share this table', onclick: () => openModal({ type: 'share' }) }),
    S.you && h('button', { class: 'btn', text: 'Play on another device', onclick: () => openModal({ type: 'device' }) }),
    g && isHost() && h('button', { class: 'btn', text: 'Seats: let a bot cover for someone', onclick: () => openModal({ type: 'seats' }) }),
    g && isHost() && h('button', { class: 'btn danger', text: 'End this game for everyone', onclick: () => openModal({ type: 'confirmEnd' }) }),
    g && !playing && h('button', { class: 'btn', text: 'Stop watching', onclick: () => { S.ui.spectate = false; S.ui.modal = null; render(); } }),
    h('button', { class: 'btn ghost', text: 'Start page (your game stays here)', onclick: () => go('') })));
}

function modalShare() {
  return sheet('Table ' + CODE, 'menu', [
    h('p', { text: 'Anyone with this link can watch. A friend who dropped out opens it and taps their name to get back in.' }),
    shareBox(renderModal),
  ]);
}

// A personal link that carries this seat to another phone or computer.
function modalDevice() {
  const me = S.seats.find((x) => x.id === S.you);
  if (!me) return null;
  const links = inviteLinks();
  const url = links[linkIndex % links.length].url + '#k=' + S.token;
  return sheet('Play on another device', 'menu', [
    h('p', { text: 'Scan this with your other phone, or copy the link and open it there, to carry on as ' + me.name + '. You can use both at once.' }),
    qrBox(url, 'Your personal link'),
    h('button', { class: 'btn', text: 'Copy my personal link', onclick: () => copyText(url, 'Copied. Open it on your other device.') }),
    h('p', { class: 'note', text: 'This link is your seat: whoever opens it plays as you. Keep it to yourself.' }),
  ]);
}

function modalSeats(g) {
  return sheet('Seats', 'menu', [
    h('p', { text: 'If a friend drops out, a bot can play their turns until they are back. They rejoin by opening the invite link and tapping their name.' }),
    g.players.map((p) => {
      const seat = seatOf(p);
      const realBot = seat && seat.bot;
      return h('div', { class: 'resp' },
        h('span', { class: 'dot', style: 'background:' + colorOf(p) }),
        h('span', { class: 'name' }, p.name, ' ', seat && !seat.connected && h('span', { class: 'tag red', text: 'Offline' })),
        realBot ? h('span', { class: 'muted', text: 'Bot' })
          : h('button', { class: 'btn small' + (p.bot ? ' primary' : ''), text: p.bot ? 'Bot is playing: give back' : 'Let a bot play', onclick: () => send('seatBot', { id: p.id, bot: !p.bot }) }));
    }),
  ]);
}

function modalConfirmEnd() {
  return sheet('End this game?', null, [
    h('p', { text: 'Everyone goes back to the lobby and this game is lost.' }),
    h('div', { class: 'row' },
      h('button', { class: 'btn', text: 'Keep playing', onclick: closeModal }),
      h('button', { class: 'btn danger', text: 'End the game', onclick: async () => { if (await send('endGame')) closeModal(); } })),
  ]);
}

function modalOver(g) {
  const count = (i, kind) => Object.values(g.buildings).filter((b) => b.owner === i && b.kind === kind).length;
  const byRenown = (a, b) => g.players[b].renown - g.players[a].renown || (a === g.winner ? -1 : 1);
  const winner = g.players[g.winner];
  const won = (i) => (g.winners || [g.winner]).includes(i);
  const line = (i) => {
    const p = g.players[i];
    const titles = (g.titles.wayfinder === i ? 1 : 0) + (g.titles.fogwarden === i ? 1 : 0);
    const heir = (p.lore || []).filter((c) => c.type === 'heirloom').length;
    return h('tr', { class: won(i) ? 'win' : '' },
      h('td', null, h('span', { class: 'who' }, h('span', { class: 'dot', style: 'background:' + colorOf(p) }), p.name)),
      h('td', { text: count(i, 'hut') }), h('td', { text: count(i, 'keep') }), h('td', { text: titles }), h('td', { text: heir }), h('td', null, h('b', { text: p.renown })));
  };
  let lines, story;
  if (g.teams) {
    // Each team's total, then its two players.
    const wt = winner.team;
    const order = g.teams.map((t, k) => k).sort((a, b) => (b === wt) - (a === wt) || g.teams[b].renown - g.teams[a].renown);
    lines = order.map((k) => [
      h('tr', { class: 'team' + (k === wt ? ' win' : '') },
        h('td', { colspan: 5 }, h('span', { class: 'who' }, teamDot(k), g.teams[k].name)), h('td', null, h('b', { text: g.teams[k].renown }))),
      g.teams[k].members.slice().sort(byRenown).map(line)]);
    story = g.teams[wt].name + ' (' + listText(g.teams[wt].members.map((i) => g.players[i].name)) + ') reached ' + g.teams[wt].renown + ' renown together after ' + g.turn.number + ' turns.';
  } else {
    lines = g.players.map((p, i) => i).sort(byRenown).map(line);
    story = winner.name + ' reached ' + winner.renown + ' renown after ' + g.turn.number + ' turns.';
  }
  return sheet(winText(g), 'star', [
    h('p', { text: story }),
    h('table', { class: 'scores' },
      h('tr', null, ['Player', capitalize(rules.terms.huts), capitalize(rules.terms.keeps), 'Titles', 'Secret', 'Total'].map((t) => h('th', { text: t }))),
      lines),
    h('div', { class: 'row' },
      h('button', { class: 'btn', text: 'Look at the map', onclick: () => { S.ui.hideOver = true; renderModal(); } }),
      isHost() && h('button', { class: 'btn primary', text: 'Back to the lobby', onclick: () => send('endGame') })),
    !isHost() && h('p', { class: 'muted small-text', text: 'The host can take everyone back to the lobby for another game.' }),
  ], { onClose: () => { S.ui.hideOver = true; renderModal(); } });
}

function modalPlayer(g, i) {
  const p = g.players[i];
  if (!p) return null;
  const mine = i === g.you;
  const ally = allyOf(g, i);
  const team = g.teams ? g.teams[p.team] : null;
  const myGo = g.phase === 'play' && g.turn.player === g.you && g.turn.step === 'main';
  const count = (kind) => Object.values(g.buildings).filter((b) => b.owner === i && b.kind === kind).length;
  const huts = count('hut'), keeps = count('keep');
  const heir = (p.lore || []).filter((c) => c.type === 'heirloom').length; // only sent for you and your teammate
  const row = (label, n, pts) => h('tr', null, h('td', { text: label }), h('td', { text: n }), h('td', null, h('b', { text: pts })));
  return sheet(p.name + (mine ? ' (you)' : ally ? ' (your teammate)' : ''), 'star', [
    team && h('div', { class: 'bundle', style: 'justify-content:flex-start' },
      h('span', { class: 'qty' }, teamDot(p.team), team.name + ': ' + team.renown + ' of ' + g.goal + ' renown together')),
    h('table', { class: 'scores' },
      h('tr', null, ['Renown from', 'Count', 'Renown'].map((t) => h('th', { text: t }))),
      row(capitalize(rules.terms.huts), huts, huts),
      row(capitalize(rules.terms.keeps), keeps, keeps * 2),
      g.titles.wayfinder === i && row('Wayfinder title', '', 2),
      g.titles.fogwarden === i && row('Fogwarden title', '', 2),
      heir > 0 && row('Heirloom cards (secret)', heir, heir),
      h('tr', { class: 'win' }, h('td', { text: 'Total' }), h('td'), h('td', { text: team ? p.renown : p.renown + ' of ' + g.goal }))),
    !p.lore && h('p', { class: 'muted small-text', text: 'Secret heirloom cards could add more.' }),
    p.truce && h('p', { class: 'note', text: (mine ? 'You were' : p.name + ' was') + ' attacked not long ago: nobody can attack ' + (mine ? 'you' : 'them') + ' again until after ' + (mine ? 'your' : 'their') + ' next turn.' }),
    ally && p.hand && [h('h3', { text: p.name + ' holds' }),
      p.cards ? bundle(p.hand) : h('p', { class: 'muted small-text', text: 'No cards.' }),
      myGo && h('button', { class: 'btn', text: 'Give ' + p.name + ' cards', onclick: () => { S.ui.tradeTab = 'mate'; openModal({ type: 'trade' }); } })],
    h('div', { class: 'bundle', style: 'justify-content:flex-start' },
      h('span', { class: 'qty' }, ic('cards'), p.cards + ' cards'),
      h('span', { class: 'qty' }, ic('lore'), p.loreCount + ' ' + rules.terms.lore + (p.loreCount === 1 ? ' card' : ' cards')),
      h('span', { class: 'qty' }, ic('scout'), p.scouts + ' scouts (3 for Fogwarden)'),
      h('span', { class: 'qty' }, ic('chain'), 'chain of ' + p.chain + ' (5 for Wayfinder)')),
    g.options.raids === 'live' && A.isHero(p.hero) && [h('h3', { text: (mine ? 'You fight' : p.name + ' fights') + ' raids as' }), heroCard(p.hero, p.trained || [])],
    nudgeTargets(g).includes(i) && h('button', { class: 'btn', text: 'Nudge ' + p.name + ' (buzzes their phone)', onclick: () => { closeModal(); nudge([i]); } }),
    h('p', { class: 'muted small-text', text: 'Pieces left: ' + p.pieces.walkway + ` ${rules.terms.walkways}, ` + p.pieces.hut + ` ${rules.terms.huts}, ` + p.pieces.keep + ` ${rules.terms.keeps}. Your storehouse protects ` + p.cap + ' cards when the fog rolls in.' }),
  ]);
}

function renderModal() {
  const root = $('#modal-root');
  const g = S.game;
  const ui = S.ui;
  const inGame = g && !$('#screen-game').hidden;
  let key = null, content = null, dismiss = null;

  if (inGame && g.you >= 0 && g.phase === 'play') {
    const t = g.turn;
    if (t.step === 'discard' && t.discards[g.you]) { key = 'discard'; content = modalDiscard(g); }
    else if (t.player === g.you && t.step === 'raid') { key = 'raid'; content = modalRaid(g); }
    else if (t.step === 'duel' && g.duel && g.duel.side) { key = 'duel'; content = modalDuel(g); }
    else if (t.player === g.you && t.step === 'boon') { key = 'boon'; content = modalBoon(g); }
  }
  if (!content && ui.modal) {
    const m = ui.modal;
    dismiss = closeModal;
    if (m.type === 'rules') content = modalRules();
    else if (m.type === 'menu') content = modalMenu();
    else if (m.type === 'share') content = modalShare();
    else if (m.type === 'device') content = modalDevice();
    else if (m.type === 'icon') content = modalIcon();
    else if (m.type === 'practice') content = modalPractice();
    else if (inGame && m.type === 'log') content = modalLog(g);
    else if (inGame && m.type === 'player') content = modalPlayer(g, m.i);
    else if (inGame && m.type === 'trade') content = modalTrade(g);
    else if (inGame && m.type === 'counter') content = modalCounter(g);
    else if (inGame && m.type === 'lore' && g.you >= 0) content = modalLore(g, m.card);
    else if (inGame && m.type === 'attack' && g.you >= 0 && g.phase === 'play' && g.turn.player === g.you && g.turn.step === 'main') content = modalAttack(g);
    else if (inGame && m.type === 'seats') content = modalSeats(g);
    else if (inGame && m.type === 'confirmEnd') content = modalConfirmEnd();
    if (content) key = m.type + (m.card || '') + (m.i === undefined ? '' : m.i);
    else ui.modal = null;
  }
  if (!content && inGame && g.phase === 'over' && !ui.hideOver) {
    key = 'over';
    content = modalOver(g);
    dismiss = () => { ui.hideOver = true; renderModal(); };
  }

  syncIconAddress(key === 'icon');
  if (!content) { root.textContent = ''; ui.modalKey = null; return; }
  const old = root.firstChild;
  const same = old && ui.modalKey === key;
  const scroll = same ? old.firstChild.scrollTop : 0;
  const scrim = h('div', { class: 'scrim' }, content);
  if (same) { scrim.style.animation = 'none'; content.style.animation = 'none'; }
  if (dismiss) scrim.addEventListener('click', (e) => { if (e.target === scrim) dismiss(); });
  root.textContent = '';
  root.append(scrim);
  if (same) content.scrollTop = scroll;
  else if (key === 'log') content.scrollTop = content.scrollHeight;
  if (key === 'duel' && !duelTicker) duelTicker = setInterval(tickDuel, 200);
  ui.modalKey = key;
}

// ------------------------------------------------------------------ start

function init() {
  let token = store('token');
  if (!token || !/^[A-Za-z0-9_-]{8,64}$/.test(token)) {
    const bytes = new Uint8Array(16);
    (window.crypto || window.msCrypto).getRandomValues(bytes);
    token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    store('token', token);
  }
  S.token = token;
  if (CODE) {
    // A personal link from "Play on another device" carries the seat after the
    // # in the address, the part that is never sent to any server.
    const k = /^#k=([A-Za-z0-9_-]{8,64})$/.exec(location.hash);
    if (k) {
      const known = store('seat.' + CODE) || token;
      store('seat.' + CODE, k[1]);
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
      if (known !== k[1]) toast('This device now plays your seat.');
      // An icon always opens the table it was made at. Whoever has sat down at
      // another one since is taken there instead.
      if (fromIcon()) {
        const tables = knownTables();
        const last = Object.keys(tables).sort((a, b) => tables[b].t - tables[a].t)[0];
        if (last && last !== CODE) { go(last); return; }
      }
    }
    const own = store('seat.' + CODE);
    if (own && TOKEN_RE.test(own)) S.token = own;
  }
  applyMotion();
  S.ui.color = store('color');

  const input = $('#join-name');
  input.value = store('name') || (TEST_PLAYER ? 'Player ' + TEST_PLAYER : '');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
  $('#join-btn').addEventListener('click', doJoin);
  $('#watch-btn').addEventListener('click', () => { S.ui.spectate = true; render(); });
  $('#menu-btn').addEventListener('click', () => openModal({ type: 'menu' }));
  $('#reveal').addEventListener('click', hideReveal);
  document.addEventListener('keydown', (e) => {
    if (arenaKey(e, true)) { e.preventDefault(); return; }
    if (e.key === 'Escape') {
      if (S.ui.modal) closeModal();
      else if (S.game && placement() && (S.ui.sel || S.ui.mode)) cancelPlacement();
    }
  });
  document.addEventListener('keyup', (e) => { arenaKey(e, false); });
  window.addEventListener('blur', () => {
    if (!ar) return;
    ar.queued.fill(0);
    if (ar.stick.id !== null) stickUp();
    if (ar.keys.size) { ar.keys.clear(); if (arenaLive()) arenaAim(ar.fig.x, ar.fig.y); }
  });
  window.addEventListener('resize', () => { if (ar) { ar.stick.rest = null; arenaFit(); } });
  $('#home-new').addEventListener('click', createTable);
  $('#home-join').addEventListener('click', joinByCode);
  $('#home-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinByCode(); });
  $('#home-rules').addEventListener('click', () => openModal({ type: 'rules' }));
  for (const b of document.querySelectorAll('[data-home]')) b.addEventListener('click', () => go(''));
  initPanZoom();
  initMeter();
  initRotate();
  document.addEventListener('fullscreenchange', () => { render(); renderModal(); });
  // With a manifest an icon would open the start page; without one it opens
  // this table.
  if (IOS && CODE) { const m = document.querySelector('link[rel="manifest"]'); if (m) m.remove(); }
  render();
  if (CODE) connect();
  else if (!BAD_CODE) loadMine();
}
init();

})();
