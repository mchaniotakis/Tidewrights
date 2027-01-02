'use strict';
// Tidewrights - rules engine. Pure game logic: no networking, no timers.
// The server owns one `state` object and feeds player actions through
// applyAction(); viewFor() produces what a given player is allowed to see.

const { generateBoard, shuffle } = require('./board');
const styles = require('../public/styles');
const { HERO_IDS, heroId, WRECKS, HEROES, TRAINING, TRAIN_IDS, trainList, DUEL } = require('../public/arena');
// Saves from before teams existed kept the style under "mode".
const rulesFor = (state) => styles.get(state.options.style || state.options.mode);

const PIECES = { walkway: 16, hut: 5, keep: 4 };
const STOREHOUSE = 8; // cards that survive a fog roll (+1 per keep)
const WAYFINDER_MIN = 5;
const FOGWARDEN_MIN = 3;
const TILES_BY_PLAYERS = { 2: 17, 3: 20, 4: 23, 5: 27, 6: 31 };
const LORE_TYPES = ['scout', 'bounty', 'surveyor', 'toll', 'heirloom', 'training'];
// Training cards are in the deck only where raids are fought live: so many of them, at a table of up to four and at a bigger one.
const TRAINING_CARDS = { few: 5, many: 7 };

class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };

const isInt = (x) => Number.isInteger(x);
const emptyHand = (rules) => Object.fromEntries(rules.resources.map((r) => [r, 0]));
const handSize = (h) => Object.values(h).reduce((s, count) => s + count, 0);
const canAfford = (hand, cost) => Object.keys(cost).every((r) => hand[r] >= cost[r]);
const pay = (hand, cost) => { for (const r of Object.keys(cost)) hand[r] -= cost[r]; };
const isRes = (state, r) => rulesFor(state).resources.includes(r);

function fmtCards(cards) {
  const parts = Object.keys(cards).filter((r) => cards[r] > 0).map((r) => cards[r] + ' ' + r);
  return parts.length ? parts.join(', ') : 'nothing';
}

function log(state, who, text, priv) {
  const entry = { n: ++state.logSeq, who, text };
  if (priv) entry.priv = priv;
  state.log.push(entry);
  if (state.log.length > 160) state.log.splice(0, state.log.length - 160);
}

const nm = (state, i) => state.players[i].name;

// ---------------------------------------------------------------- teams

// In a team game every player carries a team number; in a free-for-all nobody does.
const teamOf = (state, pi) => (state.players[pi] && isInt(state.players[pi].team) ? state.players[pi].team : null);
const teamsOn = (state) => teamOf(state, 0) !== null;
const allied = (state, a, b) => a === b || (teamOf(state, a) !== null && teamOf(state, a) === teamOf(state, b));
const mates = (state, pi) => state.players.map((_, i) => i).filter((i) => i !== pi && allied(state, pi, i));
const side = (state, pi) => state.players.map((_, i) => i).filter((i) => allied(state, pi, i));
const teamName = (state, pi) => styles.teams[teamOf(state, pi)].name;
// The renown a game is played to: each player's own, or a team's two scores together.
const goal = (state) => (teamsOn(state) ? state.options.teamTarget : state.options.target);

// ---------------------------------------------------------------- creation

function buildDeck(nPlayers, rng, live) {
  const big = nPlayers >= 5;
  const counts = big
    ? { scout: 17, heirloom: 5, bounty: 3, surveyor: 3, toll: 3 }
    : { scout: 12, heirloom: 4, bounty: 2, surveyor: 2, toll: 2 };
  if (live) counts.training = big ? TRAINING_CARDS.many : TRAINING_CARDS.few; // (they do nothing without a fight)
  const deck = [];
  for (const t of Object.keys(counts)) for (let i = 0; i < counts[t]; i++) deck.push(t);
  return shuffle(deck, rng);
}

function normalizeOptions(o = {}) {
  const target = isInt(o.target) ? Math.max(6, Math.min(15, o.target)) : 10;
  const teamTarget = isInt(o.teamTarget) ? Math.max(10, Math.min(24, o.teamTarget)) : 16;
  const mapSize = ['small', 'auto', 'large'].includes(o.mapSize) ? o.mapSize : 'auto';
  // Tables saved before teams existed kept the style under "mode".
  const style = styles.get(o.style !== undefined ? o.style : o.mode).id;
  // How a raid is settled: 'live' (fought in real time), 'duel' (secret picks)
  // or 'plain' (one random card). Tables from before live raids said only
  // whether raids were duels.
  const raids = RAIDS.includes(o.raids) ? o.raids : o.raidDuels === true ? 'duel' : o.raidDuels === false ? 'plain' : 'live';
  // How many seconds a live raid is fought for.
  const raidTime = RAID_TIMES.includes(o.raidTime) ? o.raidTime : 60;
  return { style, mode: styles.mode(o.mode).id, target, teamTarget, mapSize, fairWinds: o.fairWinds === true, raids, raidTime };
}

// A game keeps the raids it was started with: one from before they could be
// fought has no such option and keeps its one-card raids.
const RAIDS = ['plain', 'duel', 'live'];
const raidMode = (state) => (RAIDS.includes(state.options.raids) ? state.options.raids : state.options.raidDuels === true ? 'duel' : 'plain');
// And the length of its live raids: one from before that could be chosen keeps its half minute.
const RAID_TIMES = [30, 45, 60, 90];
const raidTime = (state) => (RAID_TIMES.includes(state.options.raidTime) ? state.options.raidTime : 30);

// Who sits where. A free-for-all is shuffled; in a team game the teams take
// turns, so nobody plays straight after their own teammate.
function seating(defs, mode, rng) {
  const all = defs.map((_, i) => i);
  if (!mode.teams) return { order: shuffle(all, rng), teamAt: () => null };
  if (defs.length !== mode.teams * 2) fail(mode.name + ' needs exactly ' + mode.teams * 2 + ' players.');
  const valid = (t) => isInt(t) && t >= 0 && t < mode.teams;
  const picked = defs.every((d) => valid(d.team));
  const teamAt = (i) => (picked ? defs[i].team : i % mode.teams);
  const groups = Array.from({ length: mode.teams }, () => []);
  for (const i of all) groups[teamAt(i)].push(i);
  if (groups.some((g) => g.length !== 2)) fail('Every team needs exactly 2 players.');
  const first = shuffle(groups.map((_, t) => t), rng);
  for (const g of groups) shuffle(g, rng);
  return { order: [0, 1].flatMap((k) => first.map((t) => groups[t][k])), teamAt };
}

function createGame(defs, options, rng = Math.random) {
  const n = defs.length;
  if (n < 2 || n > 6) fail('Tidewrights needs 2 to 6 players.');
  const opts = normalizeOptions(options);
  let tiles = TILES_BY_PLAYERS[n];
  if (opts.mapSize === 'small') tiles -= 3;
  if (opts.mapSize === 'large') tiles += 4;
  const { board, fog } = generateBoard(tiles, rng, opts.style);
  const { order, teamAt } = seating(defs, styles.mode(opts.mode), rng);
  const players = order.map((i) => ({
    id: defs[i].id,
    name: defs[i].name,
    color: defs[i].color,
    bot: !!defs[i].bot,
    team: teamAt(i),
    hero: heroId(defs[i].hero), // the character they fight live raids as
    hand: emptyHand(styles.get(opts.style)),
    lore: [],
    trained: [], // what their character has learned from Training cards, for every live raid after it
    scouts: 0,
    pieces: { ...PIECES },
  }));
  // Whoever did not choose gets a character nobody else has.
  players.forEach((p, i) => { if (!p.hero) p.hero = HERO_IDS.find((h) => !players.some((q) => q.hero === h)) || HERO_IDS[i % HERO_IDS.length]; });
  const queue = [];
  for (let i = 0; i < n; i++) queue.push(i);
  for (let i = n - 1; i >= 0; i--) queue.push(i);
  const state = {
    id: Date.now().toString(36) + Math.floor(rng() * 1e6).toString(36),
    phase: 'setup',
    options: opts,
    board,
    fog,
    players,
    buildings: {},
    walkways: {},
    setup: { queue, pos: 0, step: 'hut', lastHut: null },
    turn: null,
    trade: null,
    tradeSeq: 0,
    titles: { wayfinder: null, fogwarden: null },
    chains: players.map(() => 0),
    deck: buildDeck(n, rng, opts.raids === 'live'),
    duel: null, // the raid being fought right now (see "raid duels")
    duelSeq: 0, // raids fought so far, duels and live raids alike
    lastDuel: null, // how the last one went, for everyone to see
    skirmish: null, // the same for a raid fought in real time (see "live raids")
    lastSkirmish: null,
    log: [],
    logSeq: 0,
    winner: null,
  };
  log(state, null, 'A new archipelago rises from the tide. ' + players.map((p) => p.name).join(', ') + ' set sail.');
  if (teamsOn(state)) {
    const sides = [];
    players.forEach((p, i) => { if (!sides.some((x) => allied(state, x, i))) sides.push(i); });
    log(state, null, sides.map((i) => teamName(state, i) + ' (' + side(state, i).map((m) => nm(state, m)).join(' and ') + ')').join(' against ') +
      '. First team to ' + goal(state) + ' renown together wins.');
  }
  log(state, queue[0], nm(state, queue[0]) + ` places the first ${rulesFor(state).terms.hut}.`);
  return state;
}

// ---------------------------------------------------------------- queries

function currentPlayer(state) {
  if (state.phase === 'setup') return state.setup.queue[state.setup.pos];
  if (state.phase === 'play') return state.turn.player;
  return null;
}

// Everyone the game is currently waiting on.
function actors(state) {
  if (state.phase === 'setup') return [currentPlayer(state)];
  if (state.phase !== 'play') return [];
  if (state.turn.step === 'discard') return Object.keys(state.turn.discards).map(Number);
  if (state.turn.step === 'duel' && state.duel) {
    // Everyone who still has a strike or a guard to place.
    const out = [];
    for (const part of [state.duel.strike, state.duel.guard]) {
      part.who.forEach((p, k) => { if (part.picks[k] === null && !out.includes(p)) out.push(p); });
    }
    return out;
  }
  if (state.turn.step === 'skirmish' && state.skirmish) return sidesOf(state.skirmish).sides.flat().concat(state.skirmish.watch || []); // (whoever watches an attack has rocks to throw)
  return [state.turn.player];
}

function score(state, pi, includeHidden) {
  let s = 0;
  for (const v of Object.keys(state.buildings)) {
    const b = state.buildings[v];
    if (b.owner === pi) s += b.kind === 'keep' ? 2 : 1;
  }
  if (state.titles.wayfinder === pi) s += 2;
  if (state.titles.fogwarden === pi) s += 2;
  if (includeHidden) s += state.players[pi].lore.filter((c) => c.type === 'heirloom').length;
  return s;
}

// What counts towards winning: a player's own renown, or their whole team's.
function standing(state, pi, includeHidden) {
  return side(state, pi).reduce((sum, i) => sum + score(state, i, includeHidden), 0);
}

function storehouseCap(state, pi) {
  let keeps = 0;
  for (const v of Object.keys(state.buildings)) {
    const b = state.buildings[v];
    if (b.owner === pi && b.kind === 'keep') keeps++;
  }
  return STOREHOUSE + keeps;
}

function bankRate(state, pi, res) {
  let rate = 4;
  for (const v of Object.keys(state.buildings)) {
    if (state.buildings[v].owner !== pi) continue;
    const m = state.board.vertices[v].market;
    if (m === res) return 2;
    if (m === 'any') rate = 3;
  }
  return rate;
}

function canPlaceHut(state, pi, v, setup) {
  const vert = state.board.vertices[v];
  if (!vert || state.buildings[v]) return false;
  if (vert.adj.some((a) => state.buildings[a])) return false;
  if (setup) return true;
  return vert.edges.some((e) => state.walkways[e] === pi);
}

function canPlaceWalkway(state, pi, e) {
  const edge = state.board.edges[e];
  if (!edge || state.walkways[e] !== undefined) return false;
  for (const v of [edge.a, edge.b]) {
    const b = state.buildings[v];
    if (b && b.owner === pi) return true;
    if (b && !allied(state, pi, b.owner)) continue; // an opponent's building blocks passage through this corner
    if (state.board.vertices[v].edges.some((x) => x !== e && state.walkways[x] === pi)) return true;
  }
  return false;
}

function legalHuts(state, pi, setup) {
  const out = [];
  for (const v of state.board.vertices) if (canPlaceHut(state, pi, v.id, setup)) out.push(v.id);
  return out;
}

function legalWalkways(state, pi) {
  const out = [];
  for (const e of state.board.edges) if (canPlaceWalkway(state, pi, e.id)) out.push(e.id);
  return out;
}

function setupWalkways(state) {
  const v = state.setup.lastHut;
  if (v === null) return [];
  return state.board.vertices[v].edges.filter((e) => state.walkways[e] === undefined);
}

function ownHuts(state, pi) {
  return Object.keys(state.buildings)
    .filter((v) => state.buildings[v].owner === pi && state.buildings[v].kind === 'hut')
    .map(Number);
}

function hints(state, pi) {
  const h = { huts: [], walkways: [], keeps: [], fog: [], attack: [] };
  if (pi < 0) return h;
  if (state.phase === 'setup') {
    if (currentPlayer(state) !== pi) return h;
    if (state.setup.step === 'hut') h.huts = legalHuts(state, pi, true);
    else h.walkways = setupWalkways(state);
    return h;
  }
  if (state.phase !== 'play' || state.turn.player !== pi) return h;
  const p = state.players[pi];
  if (state.turn.step === 'fog') h.fog = state.board.hexes.filter((x) => x.id !== state.fog).map((x) => x.id);
  if (state.turn.step === 'main') {
    if (p.pieces.walkway > 0) h.walkways = legalWalkways(state, pi);
    if (p.pieces.hut > 0) h.huts = legalHuts(state, pi, false);
    if (p.pieces.keep > 0) h.keeps = ownHuts(state, pi);
    if (!state.turn.attacked) h.attack = attackTargets(state, pi); // the neighbours who could be attacked (see "attacks")
  }
  return h;
}

// Longest unbroken chain of one player's walkways. Opponent buildings cut it;
// a teammate's do not.
function longestChain(state, pi) {
  const { vertices, edges } = state.board;
  const mine = Object.keys(state.walkways).filter((e) => state.walkways[e] === pi).map(Number);
  if (!mine.length) return 0;
  const used = new Set();
  let best = 0;
  const walk = (v, len) => {
    if (len > best) best = len;
    const b = state.buildings[v];
    if (len > 0 && b && !allied(state, pi, b.owner)) return;
    for (const e of vertices[v].edges) {
      if (state.walkways[e] !== pi || used.has(e)) continue;
      used.add(e);
      walk(edges[e].a === v ? edges[e].b : edges[e].a, len + 1);
      used.delete(e);
    }
  };
  const starts = new Set();
  for (const e of mine) { starts.add(edges[e].a); starts.add(edges[e].b); }
  for (const v of starts) walk(v, 0);
  return best;
}

function updateWayfinder(state) {
  const lens = state.players.map((_, i) => longestChain(state, i));
  state.chains = lens;
  const max = Math.max(...lens);
  const cur = state.titles.wayfinder;
  let next = cur;
  if (max < WAYFINDER_MIN) next = null;
  else if (cur === null || lens[cur] !== max) {
    const leaders = lens.map((l, i) => (l === max ? i : -1)).filter((i) => i >= 0);
    next = leaders.length === 1 ? leaders[0] : null;
  }
  if (next !== cur) {
    state.titles.wayfinder = next;
    if (next !== null) log(state, next, nm(state, next) + ' becomes the Wayfinder (' + max + ` ${rulesFor(state).terms.walkways} in a row, +2 renown).`);
    else log(state, null, 'Nobody holds the Wayfinder title any more.');
  }
}

function updateFogwarden(state, pi) {
  const cur = state.titles.fogwarden;
  const mine = state.players[pi].scouts;
  if (mine < FOGWARDEN_MIN || cur === pi) return;
  if (cur === null || mine > state.players[cur].scouts) {
    state.titles.fogwarden = pi;
    log(state, pi, nm(state, pi) + ' becomes the Fogwarden (' + mine + ' scouts sent, +2 renown).');
  }
}

function checkWin(state) {
  if (state.phase !== 'play') return;
  const pi = state.turn.player;
  const total = standing(state, pi, true);
  if (total >= goal(state)) {
    state.phase = 'over';
    state.winner = pi;
    state.trade = null;
    if (teamsOn(state)) log(state, pi, teamName(state, pi) + ' (' + side(state, pi).map((i) => nm(state, i)).join(' and ') + ') reach ' + total + ' renown together and win the game!');
    else log(state, pi, nm(state, pi) + ' reaches ' + total + ' renown and wins the game!');
  }
}

// ---------------------------------------------------------------- helpers

function newTurn(state, pi) {
  const number = state.turn ? state.turn.number + 1 : 1;
  state.turn = { player: pi, number, step: 'roll', dice: null, lorePlayed: false, attacked: false, free: 0, discards: {}, raidTargets: [], resume: 'main' };
  state.trade = null;
}

function requireTurn(state, pi, steps) {
  if (state.phase !== 'play') fail('The game has not started yet.');
  if (state.turn.player !== pi) fail('It is not your turn.');
  if (steps && !steps.includes(state.turn.step)) fail('You cannot do that right now.');
}

function sanitizeCards(state, obj) {
  const out = emptyHand(rulesFor(state));
  if (!obj || typeof obj !== 'object') fail('Bad cards.');
  for (const k of Object.keys(obj)) {
    if (!isRes(state, k)) fail('Unknown resource.');
    const n = obj[k];
    if (!isInt(n) || n < 0 || n > 99) fail('Bad card count.');
    out[k] = n;
  }
  return out;
}

// One card drawn blind from a hand that is not empty.
function randomCard(state, hand, rng) {
  let t = Math.floor(rng() * handSize(hand));
  for (const r of rulesFor(state).resources) {
    if (t < hand[r]) return r;
    t -= hand[r];
  }
  return null;
}

function stealRandom(state, thief, victim, rng) {
  const hand = state.players[victim].hand;
  if (!handSize(hand)) {
    log(state, thief, nm(state, thief) + ' raids ' + nm(state, victim) + ', who has nothing to take.');
    return;
  }
  const got = randomCard(state, hand, rng);
  hand[got]--;
  state.players[thief].hand[got]++;
  log(state, thief, nm(state, thief) + ' raids ' + nm(state, victim) + ' and takes a card.', {
    [thief]: 'You raid ' + nm(state, victim) + ' and take 1 ' + got + '.',
    [victim]: nm(state, thief) + ' raids you and takes 1 ' + got + '.',
  });
}

function finishFog(state) {
  state.turn.raidTargets = [];
  state.turn.step = state.turn.resume;
  state.turn.resume = 'main';
}

// ---------------------------------------------------------------- raid duels
//
// With raid duels on, a raid is fought instead of drawn. The victim's five
// resources are five stores. The raiders place strikes on stores and the
// defenders place guards, all of them in secret and at the same time. A guard
// stops every strike on its store; each strike that gets through takes one
// card from that store, or any card when the store is empty. The raid leader's
// strike lands first and the loot is theirs. A hut on the fogged tile lets at
// most 1 card go in a raid, a keep at most 2.
//
// Each side places two picks: one by each teammate in a team game, both by the
// same player otherwise. There is no clock in here: the server calls
// settleDuel() when time is up.

const DUEL_PICKS = 2;

// Who places a side's picks: the player and their teammate, or the player twice.
function duelCrew(state, pi) {
  const crew = [pi, ...mates(state, pi)].slice(0, DUEL_PICKS);
  while (crew.length < DUEL_PICKS) crew.push(pi);
  return crew;
}

// How many cards the raid can take: it depends on what the victim has built on the fogged tile.
function raidCap(state, victim) {
  const keep = state.board.hexes[state.fog].verts.some((v) => {
    const b = state.buildings[v];
    return b && b.owner === victim && b.kind === 'keep';
  });
  return keep ? 2 : 1;
}

// A live raid begins (see "live raids" below): everybody who has built on the
// fogged tile has a village in it, whoever moved the fog included.
function startSkirmish(state, thief, rng) {
  state.duelSeq = (state.duelSeq || 0) + 1;
  state.turn.raidTargets = [];
  const sides = fightSides(state);
  // What the sea will bring during the fight: cards from the bank, for whoever brings them home.
  const resources = rulesFor(state).resources;
  const wreck = Array.from({ length: WRECKS.reduce((n, x) => n + x.cards, 0) }, () => resources[Math.floor(rng() * resources.length)]);
  const hosts = builtOnFog(state).map((pi) => ({ pi, cap: Math.min(raidCap(state, pi), handSize(state.players[pi].hand)) }));
  state.skirmish = { id: state.duelSeq, leader: thief, sides, lead: sides.findIndex((s) => s.includes(thief)), hosts, wreck };
  state.turn.step = 'skirmish';
  const prey = hosts.filter((h) => !allied(state, thief, h.pi)).map((h) => nm(state, h.pi));
  const own = hosts.some((h) => allied(state, thief, h.pi));
  log(state, thief, nm(state, thief) + ' raids ' + (prey.length === 1 ? prey[0] + "'s stores." : 'the stores of ' + listOf(prey) + '.')
    + (own ? ' ' + (hosts.some((h) => h.pi === thief) ? 'Their own village' : "Their teammate's village") + ' is on the island too.' : '')
    + (state.players.length > 2 ? ' The whole table lands on the island.' : ''));
}

// Who has built on the fogged tile, in the order they sit.
function builtOnFog(state) {
  const who = new Set();
  for (const v of state.board.hexes[state.fog].verts) { const b = state.buildings[v]; if (b) who.add(b.owner); }
  return [...who].sort((a, b) => a - b);
}

// 'Ann', 'Ann and Ben', 'Ann, Ben and Cy'.
const listOf = (names) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]);

function startRaid(state, thief, victim, rng) {
  const mode = raidMode(state);
  const held = handSize(state.players[victim].hand);
  if (mode === 'plain' || !held) {
    stealRandom(state, thief, victim, rng);
    return finishFog(state);
  }
  if (mode === 'live') return startSkirmish(state, thief, rng);
  state.duelSeq = (state.duelSeq || 0) + 1;
  state.turn.raidTargets = [];
  const part = (pi) => ({ who: duelCrew(state, pi), picks: Array(DUEL_PICKS).fill(null), auto: Array(DUEL_PICKS).fill(false) });
  const d = { id: state.duelSeq, leader: thief, victim, cap: raidCap(state, victim), strike: part(thief), guard: part(victim) };
  state.duel = d;
  state.turn.step = 'duel';
  const raiders = [...new Set(d.strike.who)];
  const guards = [...new Set(d.guard.who)];
  const names = (who) => who.map((i) => nm(state, i)).join(' and ');
  log(state, thief, names(raiders) + (raiders.length > 1 ? ' raid ' : ' raids ') + nm(state, victim) + "'s stores. " +
    names(guards) + (guards.length > 1 ? ' stand' : ' stands') + ' guard.');
}

// Tells the table how a fought raid ended. Which cards went is for the two
// sides to know; everyone else sees how many.
function raidLog(state, leader, victim, loot) {
  const L = nm(state, leader), V = nm(state, victim);
  const taken = handSize(loot);
  if (!taken) {
    log(state, victim, V + ' beats back ' + L + "'s raid. Nothing is taken.", {
      [leader]: V + ' beats back your raid. You take nothing.',
      [victim]: 'You beat back ' + L + "'s raid. Nothing is taken.",
    });
    return;
  }
  const what = fmtCards(loot);
  const priv = {};
  for (const i of [...side(state, leader), ...side(state, victim)]) priv[i] = L + ' raids ' + V + ' and takes ' + what + '.';
  priv[leader] = 'You raid ' + V + ' and take ' + what + '.';
  priv[victim] = L + ' raids you and takes ' + what + '.';
  log(state, leader, L + ' raids ' + V + ' and takes ' + taken + (taken > 1 ? ' cards.' : ' card.'), priv);
}

function resolveDuel(state, rng) {
  const d = state.duel;
  const thief = state.players[d.leader];
  const owner = state.players[d.victim];
  const loot = emptyHand(rulesFor(state));
  let taken = 0;
  // One entry per strike, in the order they land.
  const hits = d.strike.picks.map((res) => {
    if (d.guard.picks.includes(res)) return { res, result: 'blocked' };
    if (taken >= d.cap || !handSize(owner.hand)) return { res, result: 'spent' }; // nothing more can be carried off
    const got = owner.hand[res] > 0 ? res : randomCard(state, owner.hand, rng);
    owner.hand[got]--;
    thief.hand[got]++;
    loot[got]++;
    taken++;
    return { res, result: 'taken', took: got };
  });
  state.lastDuel = { id: d.id, turn: state.turn.number, leader: d.leader, victim: d.victim, cap: d.cap, strike: d.strike, guard: d.guard, hits, taken };
  state.duel = null;
  raidLog(state, d.leader, d.victim, loot);
  finishFog(state);
}

// Time is up: every pick still missing lands on a random store its side has
// not picked yet, and the raid is settled. Returns whether there was one.
function settleDuel(state, rng = Math.random) {
  if (!state || state.phase !== 'play' || !state.turn || state.turn.step !== 'duel') return false;
  const d = state.duel;
  if (!d) { finishFog(state); return true; } // a raid with nothing to fight over must never hold the game up
  for (const part of [d.strike, d.guard]) {
    part.picks.forEach((pick, k) => {
      if (pick !== null) return;
      const free = rulesFor(state).resources.filter((r) => !part.picks.includes(r));
      part.picks[k] = free[Math.floor(rng() * free.length)];
      part.auto[k] = true;
    });
  }
  resolveDuel(state, rng);
  return true;
}

// ---------------------------------------------------------------- live raids
//
// With live raids on, a raid is fought in real time: for a minute (or as long
// as the table chose) everybody at the table steers a character around the
// raided player's island (public/arena.js has the fight itself). The raided
// player defends the stores, with their teammate in a team game. Every other
// side raids for itself: a card belongs to whoever carries it home. The rules
// in here only open the raid and take its result.
//
// Everybody who has built on the fogged tile has a village on the island
// (`hosts`: the player, and how many cards may be carried off from it), whoever
// moved the fog included, and the stores of a village hold what its owner has
// in hand. Anybody may raid any village but their own side's. As in a duel, a
// hut on the fogged tile lets at most 1 card go and a keep at most 2: that is
// for each village, so nobody loses more than they would alone. During the
// fight the sea also brings cards from the bank, which are for whoever brings
// them home (`wreck` lists them).
//
// The game waits in the step 'skirmish' while the fight is on. There is no
// clock in here and no action for it: the server runs the fight and calls
// settleSkirmish() when it is over.

// The character a player fights as. In a game from before there were
// characters everybody has one by their seat.
const heroOf = (state, pi) => heroId(state.players[pi].hero) || HERO_IDS[pi % HERO_IDS.length];
// What a player's character has learned. (A game from before Training cards has nothing of the kind.)
const trainedOf = (state, pi) => trainList(state.players[pi].trained);

// Who fights together: the teams, or everybody for themselves.
function fightSides(state) {
  const sides = [];
  state.players.forEach((_, i) => { if (!sides.some((x) => allied(state, x[0], i))) sides.push(side(state, i)); });
  return sides;
}

// A raid as it is kept now, whatever it was saved as. One from before several
// villages has a `victim` and a `cap` in place of `hosts`; one from before the
// whole table took part has only its two sides in it, and its loot all went
// to the raid leader.
function sidesOf(k) {
  let out = k;
  if (!Array.isArray(k.sides)) {
    out = { ...k, sides: [k.raiders || [k.leader], k.guards || [k.victim]], lead: 0 };
    if (Array.isArray(k.cards)) out.loot = k.cards.map((res) => ({ pi: k.leader, res }));
  }
  if (!Array.isArray(out.hosts)) {
    out = { ...out, hosts: [{ pi: k.victim, cap: k.cap }] };
    if (Array.isArray(out.loot)) out.loot = out.loot.map((l) => ({ ...l, from: k.victim }));
  }
  return out;
}

// What the fight is about, in the form public/arena.js wants it.
function skirmishSetup(state) {
  const k = state.skirmish && sidesOf(state.skirmish);
  if (!k) return null;
  const all = k.sides.flat();
  return {
    id: k.id, sides: k.sides.map((x) => x.slice()), lead: k.lead,
    villages: k.hosts.map((o) => ({ pi: o.pi, cap: o.cap, hand: { ...state.players[o.pi].hand } })),
    time: raidTime(state), wreck: Array.isArray(k.wreck) ? k.wreck.slice() : [],
    heroes: Object.fromEntries(all.map((i) => [i, heroOf(state, i)])),
    trained: Object.fromEntries(all.map((i) => [i, trainedOf(state, i)])),
    resources: rulesFor(state).resources.slice(),
    auto: all.filter((i) => state.players[i].bot),
    ...attackSetup(state, k),
  };
}

// Tells the table how a live raid ended. Whoever was in it saw the cards;
// anybody else is told how many went.
function brawlLog(state, k, loot, haul) {
  const L = k.leader;
  const tally = (list, key) => {
    const per = new Map(); // who got what (and from whom)
    for (const l of list) {
      const id = key(l);
      if (!per.has(id)) per.set(id, { pi: l.pi, from: l.from, cards: emptyHand(rulesFor(state)) });
      per.get(id).cards[l.res]++;
    }
    return [...per.values()];
  };
  const sea = tally(haul, (l) => l.pi);
  // The sentence as player `v` reads it (or anybody else, for -1), with the cards named or only counted.
  const line = (v, named) => {
    const who = (i) => (i === v ? 'you' : nm(state, i));
    const Who = (i) => (i === v ? 'You' : nm(state, i));
    const cardsOf = (cards) => { const n = handSize(cards); return named ? fmtCards(cards) : n + (n > 1 ? ' cards' : ' card'); };
    // What the sea brought, and to whom.
    const wreck = sea.length ? ' From the wrecks: ' + sea.map((x, n) => (n ? who(x.pi) : Who(x.pi)) + (x.pi === v ? ' save ' : ' saves ') + cardsOf(x.cards)).join(' and ') + '.' : '';
    if (k.hosts.length === 1) {
      // One village: it was a raid on its owner.
      const V = k.hosts[0].pi;
      if (!loot.length) return (V === v ? 'You beat' : nm(state, V) + ' beats') + ' back ' + (L === v ? 'your' : nm(state, L) + "'s") + ' raid. Nothing is taken.' + wreck;
      const head = Who(L) + (L === v ? ' raid ' : ' raids ') + who(V);
      const takes = tally(loot, (l) => l.pi).map((x) => ({ i: x.pi, text: (x.pi === v ? ' take ' : ' takes ') + cardsOf(x.cards) }));
      if (takes.length === 1 && takes[0].i === L) return head + ' and' + takes[0].text + '.' + wreck;
      return head + '. ' + takes.map((t, n) => (n ? who(t.i) : Who(t.i)) + t.text).join(' and ') + '.' + wreck;
    }
    // Several: who took what from whom, and who lost nothing.
    const held = k.hosts.filter((o) => o.cap > 0), kept = held.filter((o) => !loot.some((l) => l.from === o.pi)).map((o) => o.pi);
    const names = (list, first) => listOf(list.map((i, n) => (n || !first ? who(i) : Who(i))));
    if (!loot.length) return 'The raid on ' + names(held.map((o) => o.pi), false) + ' is beaten back. Nothing is taken.' + wreck;
    return tally(loot, (l) => l.pi + '/' + l.from).map((x) => Who(x.pi) + (x.pi === v ? ' take ' : ' takes ') + cardsOf(x.cards) + ' from ' + who(x.from) + '.').join(' ')
      + (kept.length ? ' ' + names(kept, true) + (kept.length > 1 || kept[0] === v ? ' lose' : ' loses') + ' nothing.' : '') + wreck;
  };
  const priv = {};
  for (const i of k.sides.flat()) priv[i] = line(i, true);
  log(state, loot.length || k.hosts.length > 1 ? L : k.hosts[0].pi, line(-1, false), priv);
}

// The fight is over: `loot` lists the cards that were carried home, who
// carried each one and out of whose village it came ({ pi, res, from }). Only
// what the owner of that village really holds can go, only to somebody in the
// fight who is not on their side, and never more than that village allows.
// (With one village on the island, `from` may be left out.) `haul` lists the
// cards out of the wrecks that somebody brought home: only what the sea had in
// store for this raid, and only to somebody who was in it. Returns whether
// there was a raid to settle.
function settleSkirmish(state, loot, haul, hurt) {
  if (!state || state.phase !== 'play' || !state.turn || state.turn.step !== 'skirmish') return false;
  if (!state.skirmish) { finishFog(state); return true; } // a raid with nothing to fight over must never hold the game up
  const k = sidesOf(state.skirmish);
  const fighters = k.sides.flat();
  const took = [];
  for (const l of Array.isArray(loot) ? loot : []) {
    if (!l || !isInt(l.pi) || !fighters.includes(l.pi)) continue;
    const host = l.from === undefined && k.hosts.length === 1 ? k.hosts[0] : k.hosts.find((o) => o.pi === l.from);
    if (!host || allied(state, l.pi, host.pi) || took.filter((x) => x.from === host.pi).length >= host.cap) continue;
    const owner = state.players[host.pi];
    if (!isRes(state, l.res) || owner.hand[l.res] <= 0) continue;
    owner.hand[l.res]--;
    state.players[l.pi].hand[l.res]++;
    took.push({ pi: l.pi, res: l.res, from: host.pi });
  }
  const adrift = Array.isArray(k.wreck) ? k.wreck.slice() : [];
  const saved = [];
  for (const l of Array.isArray(haul) ? haul : []) {
    if (!l || !isInt(l.pi) || !fighters.includes(l.pi)) continue;
    const at = adrift.indexOf(l.res);
    if (at < 0) continue;
    adrift.splice(at, 1);
    state.players[l.pi].hand[l.res]++;
    saved.push({ pi: l.pi, res: l.res });
  }
  state.lastSkirmish = { id: k.id, turn: state.turn.number, leader: k.leader, sides: k.sides, lead: k.lead, hosts: k.hosts, loot: took, taken: took.length, haul: saved };
  state.skirmish = null;
  if (k.attack) settleAttack(state, k, took, hurt);
  else brawlLog(state, k, took, saved);
  finishFog(state);
  return true;
}

// ---------------------------------------------------------------- attacks
//
// Where raids are fought live, a player may attack a neighbour on their own
// turn: somebody who is not on their side and has a building on a tile where
// they have one too. It is a fight of half a minute between the two of them
// alone (public/arena.js has it). Everybody else looks on from a boat, with a
// rock or two to throw. The attacker says what they have come for: to plunder,
// which is a raid on the neighbour's stores for up to 2 cards (3 from somebody
// with a keep on a tile they share), or to break buildings: up to 2 of the
// neighbour's buildings on the tiles they share. A broken building gathers
// nothing for as many rolls as there are players (its `hurt` counts them
// down). It still stands, and is worth its renown.
//
// An attack has a price (costs.attack), which is paid whatever comes of it. A
// player attacks once in a turn at most, and whoever was attacked cannot be
// attacked again until they have ended a turn of their own (`truce`).
//
// The fight is kept like a live raid, and the game waits in the same step: a
// `skirmish` with two sides of one player each (the attacker's first) and the
// attacked player's village, and on top of that `attack` ({ aim: 'plunder' or
// 'sabotage', marks: the corners of the buildings that can be broken }) and
// `watch` (who looks on). settleSkirmish() takes its result too.

// How much an attack can take or break, and how many rocks each watcher has: at a table of up to four, and at a bigger one.
const ATTACK = { loot: 2, keep: 3, marks: 2, rocks: { few: 2, many: 1 } };
const canAttack = (state) => raidMode(state) === 'live';

// What an attack by `pi` on `t` could be about: how many cards could go, and which of the buildings on the
// tiles they share could be broken (keeps first). null when the two are no neighbours.
function attackOn(state, pi, t) {
  const owns = (h, who) => h.verts.some((v) => state.buildings[v] && state.buildings[v].owner === who);
  const shared = state.board.hexes.filter((h) => owns(h, pi) && owns(h, t));
  if (!shared.length) return null;
  const theirs = [...new Set(shared.flatMap((h) => h.verts))].filter((v) => state.buildings[v] && state.buildings[v].owner === t);
  const isKeep = (v) => (state.buildings[v].kind === 'keep' ? 1 : 0);
  const sound = theirs.filter((v) => !(state.buildings[v].hurt > 0)).sort((x, y) => isKeep(y) - isKeep(x) || x - y);
  return { loot: Math.min(theirs.some(isKeep) ? ATTACK.keep : ATTACK.loot, handSize(state.players[t].hand)), marks: sound.slice(0, ATTACK.marks) };
}

// Whom `pi` could attack: each neighbour, with what there is to take and to break, and whether they are left in peace for now.
function attackTargets(state, pi) {
  const out = [];
  if (!canAttack(state) || !isInt(pi) || !state.players[pi]) return out;
  state.players.forEach((_, t) => {
    const o = allied(state, pi, t) ? null : attackOn(state, pi, t);
    if (o) out.push({ pi: t, loot: o.loot, marks: o.marks.length, truce: !!state.players[t].truce });
  });
  return out;
}

function startAttack(state, pi, a) {
  if (!canAttack(state)) fail('There are no attacks at this table: its raids are not fought live.');
  if (state.turn.attacked) fail('You can attack only once in a turn.');
  const t = a.target;
  if (!isInt(t) || !state.players[t] || t === pi) fail('Pick whom to attack.');
  if (allied(state, pi, t)) fail('You cannot attack your own side.');
  if (a.aim !== 'plunder' && a.aim !== 'sabotage') fail('Plunder their stores, or break their buildings: pick one.');
  const o = attackOn(state, pi, t);
  if (!o) fail('You can only attack a neighbour: somebody with a building on a tile where you have one too.');
  if (state.players[t].truce) fail(nm(state, t) + ' was attacked not long ago, and is left in peace until after their next turn.');
  if (a.aim === 'plunder' && !o.loot) fail(nm(state, t) + ' has nothing to take.');
  if (a.aim === 'sabotage' && !o.marks.length) fail(nm(state, t) + ' has no building left to break there.');
  const p = state.players[pi], cost = rulesFor(state).costs.attack;
  if (!canAfford(p.hand, cost)) fail('You cannot afford an attack.');
  pay(p.hand, cost);
  state.turn.attacked = true;
  state.trade = null; // an offer that was open is off
  state.players[t].truce = true;
  state.duelSeq = (state.duelSeq || 0) + 1;
  const watch = state.players.map((_, i) => i).filter((i) => i !== pi && i !== t);
  state.skirmish = {
    id: state.duelSeq, leader: pi, sides: [[pi], [t]], lead: 0,
    hosts: [{ pi: t, cap: a.aim === 'plunder' ? o.loot : 0 }], wreck: [],
    attack: { aim: a.aim, marks: a.aim === 'sabotage' ? o.marks : [] }, watch,
  };
  state.turn.resume = 'main';
  state.turn.step = 'skirmish';
  log(state, pi, nm(state, pi) + ' attacks ' + nm(state, t) + (a.aim === 'plunder' ? ' to plunder their stores.' : ' to break their buildings.')
    + (watch.length ? ' Everybody else takes to the boats, with rocks to throw.' : ''));
}

// What the fight needs to know on top of a raid's setup, when it is an attack (see create() in public/arena.js).
function attackSetup(state, k) {
  if (!k.attack) return null;
  const watch = Array.isArray(k.watch) ? k.watch.filter((i) => state.players[i]) : [];
  const a = k.sides[0][0], d = k.sides[1][0];
  const rocks = state.players.length > 4 ? ATTACK.rocks.many : ATTACK.rocks.few;
  // Whom a boat the game steers throws at: the opponent of its teammate, and otherwise whoever of the two is ahead
  // (the attacker, when they are level).
  const at = (i) => (allied(state, i, a) ? d : allied(state, i, d) ? a : standing(state, a, false) >= standing(state, d, false) ? a : d);
  return {
    time: DUEL.time,
    attack: { aim: k.attack.aim, marks: (k.attack.marks || []).length },
    watch: watch.map((i) => ({ pi: i, rocks, at: at(i) })),
    auto: k.sides.flat().concat(watch).filter((i) => state.players[i].bot),
  };
}

// An attack is over: `took` lists the cards that went (they have been handed over), `hurt` which of the buildings
// at stake were broken (their places in `marks`). Only a building of the attacked player's that still stood
// can be broken.
function settleAttack(state, k, took, hurt) {
  const A = k.leader, D = k.hosts[0].pi, aim = k.attack.aim;
  const marks = Array.isArray(k.attack.marks) ? k.attack.marks : [];
  const broke = [];
  if (aim === 'sabotage') {
    for (const m of Array.isArray(hurt) ? hurt : []) {
      const v = isInt(m) ? marks[m] : undefined, b = v === undefined ? null : state.buildings[v];
      if (!b || b.owner !== D || b.hurt > 0 || broke.includes(v)) continue;
      b.hurt = state.players.length; // it sits out one roll for each player
      broke.push(v);
    }
  }
  state.lastSkirmish.attack = { aim, marks, hurt: broke };
  state.lastSkirmish.watch = Array.isArray(k.watch) ? k.watch : [];
  const { terms } = rulesFor(state);
  const L = nm(state, A), V = nm(state, D);
  const back = (what) => log(state, D, V + ' beats back ' + L + "'s attack. Nothing is " + what + '.', {
    [A]: V + ' beats back your attack. Nothing is ' + what + '.',
    [D]: 'You beat back ' + L + "'s attack. Nothing is " + what + '.',
  });
  if (aim === 'sabotage') {
    if (!broke.length) return back('broken');
    const kinds = broke.map((v) => state.buildings[v].kind);
    const what = kinds.length === 1 ? 'a ' + terms[kinds[0]] : kinds[0] === kinds[1] ? 'two ' + terms[kinds[0] + 's'] : 'a ' + terms[kinds[0]] + ' and a ' + terms[kinds[1]];
    const tail = ': ' + (broke.length > 1 ? 'they gather' : 'it gathers') + ' nothing for the next ' + state.players.length + ' rolls.';
    return log(state, A, L + ' breaks ' + what + ' of ' + V + "'s" + tail, {
      [A]: 'You break ' + what + ' of ' + V + "'s" + tail,
      [D]: L + ' breaks ' + what + ' of yours' + tail,
    });
  }
  if (!took.length) return back('taken');
  const loot = emptyHand(rulesFor(state));
  for (const l of took) loot[l.res]++;
  const what = fmtCards(loot), n = took.length;
  const priv = {};
  for (const i of [...side(state, A), ...side(state, D)]) priv[i] = L + ' plunders ' + V + ' and takes ' + what + '.';
  priv[A] = 'You plunder ' + V + ' and take ' + what + '.';
  priv[D] = L + ' plunders you and takes ' + what + '.';
  return log(state, A, L + ' plunders ' + V + ' and takes ' + n + (n > 1 ? ' cards.' : ' card.'), priv);
}

// A roll has been made: every broken building is one roll nearer to being mended.
function mend(state) {
  const done = new Set();
  for (const v of Object.keys(state.buildings)) {
    const b = state.buildings[v];
    if (!(b.hurt > 0)) continue;
    if (--b.hurt <= 0) { delete b.hurt; done.add(b.owner); }
  }
  if (done.size) log(state, null, listOf([...done].sort((a, b) => a - b).map((i) => nm(state, i))) + (done.size > 1 ? ' have' : ' has') + ' mended what was broken.');
}

function produce(state, sum) {
  const gains = state.players.map(() => emptyHand(rulesFor(state)));
  let any = false;
  const idle = new Set(); // whose broken buildings would have gathered something
  for (const h of state.board.hexes) {
    if (h.number !== sum || h.id === state.fog) continue;
    const res = rulesFor(state).terrain[h.terrain].res;
    if (!res) continue;
    for (const v of h.verts) {
      const b = state.buildings[v];
      if (!b) continue;
      if (b.hurt > 0) { idle.add(b.owner); continue; } // broken in an attack: it gathers nothing until it is mended
      gains[b.owner][res] += b.kind === 'keep' ? 2 : 1;
      any = true;
    }
  }
  const missed = idle.size ? ' ' + listOf([...idle].sort((a, b) => a - b).map((i) => nm(state, i))) + (idle.size > 1 ? ' have' : ' has') + ' a broken building that gathers nothing.' : '';
  if (!any) {
    const fogged = state.board.hexes.some((h) => h.number === sum && h.id === state.fog);
    log(state, null, (fogged ? 'The fog smothers the harvest. Nothing is gathered.' : 'Nothing is gathered.') + missed);
    return;
  }
  const parts = [];
  gains.forEach((g, i) => {
    if (!handSize(g)) return;
    for (const r of rulesFor(state).resources) state.players[i].hand[r] += g[r];
    parts.push(nm(state, i) + ' +' + fmtCards(g));
  });
  log(state, null, parts.join(' · ') + (missed ? '.' + missed : ''));
}

// ---------------------------------------------------------------- actions

const ACTIONS = {
  placeHut(state, pi, a) {
    const { terms } = rulesFor(state);
    if (state.phase !== 'setup') fail('Setup is over.');
    if (currentPlayer(state) !== pi) fail('It is not your turn.');
    if (state.setup.step !== 'hut') fail(`Place your ${terms.walkway} first.`);
    if (!isInt(a.v) || !canPlaceHut(state, pi, a.v, true)) fail(`You cannot place a ${terms.hut} there.`);
    const p = state.players[pi];
    state.buildings[a.v] = { owner: pi, kind: 'hut' };
    p.pieces.hut--;
    const second = state.setup.pos >= state.players.length;
    if (second) {
      const got = emptyHand(rulesFor(state));
      for (const h of state.board.vertices[a.v].hexes) {
        const res = rulesFor(state).terrain[state.board.hexes[h].terrain].res;
        if (res) { got[res]++; p.hand[res]++; }
      }
      log(state, pi, nm(state, pi) + ` places a second ${terms.hut} and gathers ` + fmtCards(got) + '.');
    } else {
      log(state, pi, nm(state, pi) + ` places a ${terms.hut}.`);
    }
    state.setup.lastHut = a.v;
    state.setup.step = 'walkway';
  },

  placeWalkway(state, pi, a) {
    const { terms } = rulesFor(state);
    if (state.phase !== 'setup') fail('Setup is over.');
    if (currentPlayer(state) !== pi) fail('It is not your turn.');
    if (state.setup.step !== 'walkway') fail(`Place your ${terms.hut} first.`);
    if (!isInt(a.e) || !setupWalkways(state).includes(a.e)) fail(`Your ${terms.walkway} must touch the ${terms.hut} you just placed.`);
    state.walkways[a.e] = pi;
    state.players[pi].pieces.walkway--;
    state.setup.pos++;
    state.setup.step = 'hut';
    state.setup.lastHut = null;
    if (state.setup.pos >= state.setup.queue.length) {
      state.phase = 'play';
      updateWayfinder(state);
      newTurn(state, 0);
      log(state, 0, 'Setup is done. ' + nm(state, 0) + ' takes the first turn.');
    }
  },

  roll(state, pi, a, rng) {
    requireTurn(state, pi, ['roll']);
    const t = state.turn;
    const d1 = 1 + Math.floor(rng() * 6);
    const d2 = 1 + Math.floor(rng() * 6);
    t.dice = [d1, d2];
    const sum = d1 + d2;
    log(state, pi, nm(state, pi) + ' rolls ' + sum + ' (' + d1 + ' + ' + d2 + ').');
    if (sum !== 7) produce(state, sum);
    mend(state); // (a broken building sits out so many rolls, whatever they are)
    if (sum === 7) {
      t.discards = {};
      state.players.forEach((p, i) => {
        const over = handSize(p.hand) - storehouseCap(state, i);
        if (over > 0) t.discards[i] = over;
      });
      t.resume = 'main';
      if (Object.keys(t.discards).length) {
        t.step = 'discard';
        log(state, null, 'The fog rolls in! Overfull storehouses spoil: ' +
          Object.keys(t.discards).map((i) => nm(state, i) + ' loses ' + t.discards[i]).join(', ') + '.');
      } else {
        t.step = 'fog';
        log(state, null, 'The fog rolls in! ' + nm(state, pi) + ' decides where it settles.');
      }
      return;
    }
    if (d1 === d2 && state.options.fairWinds) {
      t.step = 'boon';
      log(state, pi, 'Fair winds! ' + nm(state, pi) + ' rolled doubles and may take one resource of their choice.');
    } else {
      t.step = 'main';
    }
  },

  discard(state, pi, a) {
    if (state.phase !== 'play' || state.turn.step !== 'discard') fail('Nobody needs to discard right now.');
    const need = state.turn.discards[pi];
    if (!need) fail('You do not need to discard.');
    const cards = sanitizeCards(state, a.cards);
    if (handSize(cards) !== need) fail('You must discard exactly ' + need + ' cards.');
    const hand = state.players[pi].hand;
    if (!canAfford(hand, cards)) fail('You do not have those cards.');
    pay(hand, cards);
    delete state.turn.discards[pi];
    log(state, pi, nm(state, pi) + ' loses ' + fmtCards(cards) + ' to the fog.');
    if (!Object.keys(state.turn.discards).length) state.turn.step = 'fog';
  },

  moveFog(state, pi, a, rng) {
    requireTurn(state, pi, ['fog']);
    const hex = state.board.hexes[a.hex];
    if (!isInt(a.hex) || !hex) fail('Pick a tile for the fog.');
    if (hex.id === state.fog) fail('The fog must move to a different tile.');
    state.fog = hex.id;
    log(state, pi, nm(state, pi) + ' moves the fog onto a ' + hex.terrain + (hex.number ? ' (' + hex.number + ')' : '') + '.');
    const targets = [];
    for (const v of hex.verts) {
      const b = state.buildings[v];
      if (b && !allied(state, pi, b.owner) && !targets.includes(b.owner) && handSize(state.players[b.owner].hand) > 0) targets.push(b.owner);
    }
    if (targets.length === 0) return finishFog(state);
    // A live raid is on every village on the tile at once: there is nobody to choose.
    if (targets.length === 1 || raidMode(state) === 'live') return startRaid(state, pi, targets[0], rng);
    state.turn.raidTargets = targets;
    state.turn.step = 'raid';
  },

  raid(state, pi, a, rng) {
    requireTurn(state, pi, ['raid']);
    if (!state.turn.raidTargets.includes(a.target)) fail('You cannot raid that player.');
    startRaid(state, pi, a.target, rng);
  },

  // A raid duel: place (or move) one of your strikes or guards. Anyone in the
  // raid may do this, whoever's turn it is. The last pick settles the raid.
  duelPick(state, pi, a, rng) {
    const d = state.phase === 'play' && state.turn.step === 'duel' ? state.duel : null;
    if (!d) fail('There is no raid to fight right now.');
    const part = d.strike.who.includes(pi) ? d.strike : d.guard.who.includes(pi) ? d.guard : null;
    if (!part) fail('You are not part of this raid.');
    if (!isRes(state, a.res)) fail('Pick a store.');
    // Which of my picks this is: the one named, or else my first open one.
    let slot = a.slot;
    if (slot === undefined) {
      slot = part.who.findIndex((p, k) => p === pi && part.picks[k] === null);
      if (slot < 0) slot = part.who.indexOf(pi);
    }
    if (!isInt(slot) || part.who[slot] !== pi) fail('That pick is not yours to place.');
    part.picks[slot] = a.res;
    part.auto[slot] = false;
    if (!d.strike.picks.includes(null) && !d.guard.picks.includes(null)) resolveDuel(state, rng);
  },

  boon(state, pi, a) {
    requireTurn(state, pi, ['boon']);
    if (!isRes(state, a.res)) fail('Pick a resource.');
    state.players[pi].hand[a.res]++;
    state.turn.step = 'main';
    log(state, pi, nm(state, pi) + ' takes 1 ' + a.res + ' on the fair winds.');
  },

  build(state, pi, a) {
    const { costs, terms } = rulesFor(state);
    requireTurn(state, pi, ['main']);
    const p = state.players[pi];
    if (a.kind === 'walkway') {
      if (p.pieces.walkway <= 0) fail(`You have no ${terms.walkways} left.`);
      if (!isInt(a.e) || !canPlaceWalkway(state, pi, a.e)) fail(`A ${terms.walkway} must connect to your own network.`);
      if (state.turn.free > 0) state.turn.free--;
      else {
        if (!canAfford(p.hand, costs.walkway)) fail(`You cannot afford a ${terms.walkway}.`);
        pay(p.hand, costs.walkway);
      }
      state.walkways[a.e] = pi;
      p.pieces.walkway--;
      log(state, pi, nm(state, pi) + ` builds a ${terms.walkway}.`);
      updateWayfinder(state);
    } else if (a.kind === 'hut') {
      if (p.pieces.hut <= 0) fail(`You have no ${terms.huts} left. Upgrade one into a ${terms.keep} first.`);
      if (!isInt(a.v) || !canPlaceHut(state, pi, a.v, false)) fail(`A ${terms.hut} needs your ${terms.walkway} and a free corner on each side.`);
      if (!canAfford(p.hand, costs.hut)) fail(`You cannot afford a ${terms.hut}.`);
      pay(p.hand, costs.hut);
      state.buildings[a.v] = { owner: pi, kind: 'hut' };
      p.pieces.hut--;
      log(state, pi, nm(state, pi) + ` builds a ${terms.hut}.`);
      updateWayfinder(state); // a new hut can cut somebody's chain
    } else if (a.kind === 'keep') {
      const b = state.buildings[a.v];
      if (!isInt(a.v) || !b || b.owner !== pi || b.kind !== 'hut') fail(`Only your own ${terms.huts} can become ${terms.keeps}.`);
      if (p.pieces.keep <= 0) fail(`You have no ${terms.keeps} left.`);
      if (!canAfford(p.hand, costs.keep)) fail(`You cannot afford a ${terms.keep}.`);
      pay(p.hand, costs.keep);
      b.kind = 'keep';
      p.pieces.keep--;
      p.pieces.hut++;
      log(state, pi, nm(state, pi) + ` raises a ${terms.keep}.`);
    } else {
      fail('Unknown building.');
    }
  },

  buyLore(state, pi) {
    const { costs, terms } = rulesFor(state);
    requireTurn(state, pi, ['main']);
    const p = state.players[pi];
    if (!state.deck.length) fail(`The ${terms.lore} deck is empty.`);
    if (!canAfford(p.hand, costs.lore)) fail(`You cannot afford a ${terms.lore} card.`);
    pay(p.hand, costs.lore);
    const type = state.deck.pop();
    p.lore.push({ type, turn: state.turn.number });
    log(state, pi, nm(state, pi) + ` buys a ${terms.lore} card.`, { [pi]: `You buy a ${terms.lore} card: ` + type + '.' });
  },

  playLore(state, pi, a) {
    const { terms } = rulesFor(state);
    requireTurn(state, pi, ['roll', 'main']);
    const t = state.turn;
    const p = state.players[pi];
    if (!LORE_TYPES.includes(a.card) || a.card === 'heirloom') fail('That card cannot be played.');
    if (t.lorePlayed) fail(`You can play only one ${terms.lore} card per turn.`);
    if (t.step === 'roll' && a.card !== 'scout') fail('Roll the dice first. Only a scout can go out before the roll.');
    const idx = p.lore.findIndex((c) => c.type === a.card && c.turn < t.number);
    if (idx < 0) fail(p.lore.some((c) => c.type === a.card) ? 'You cannot play a card on the turn you bought it.' : 'You do not have that card.');

    if (a.card === 'scout') {
      p.lore.splice(idx, 1);
      t.lorePlayed = true;
      p.scouts++;
      log(state, pi, nm(state, pi) + ' sends out a scout.');
      updateFogwarden(state, pi);
      t.resume = t.step;
      t.step = 'fog';
    } else if (a.card === 'bounty') {
      if (!Array.isArray(a.res) || a.res.length !== 2 || !a.res.every((r) => isRes(state, r))) fail('Pick two resources.');
      p.lore.splice(idx, 1);
      t.lorePlayed = true;
      for (const r of a.res) p.hand[r]++;
      log(state, pi, nm(state, pi) + ' plays Bounty and takes ' + a.res.join(' and ') + '.');
    } else if (a.card === 'surveyor') {
      const free = Math.min(2, p.pieces.walkway);
      if (free <= 0 || !legalWalkways(state, pi).length) fail(`You have nowhere to build a ${terms.walkway}.`);
      p.lore.splice(idx, 1);
      t.lorePlayed = true;
      t.free = free;
      log(state, pi, nm(state, pi) + ' plays Surveyor and may build ' + free + ' free ' + (free > 1 ? terms.walkways : terms.walkway) + '.');
    } else if (a.card === 'toll') {
      if (!isRes(state, a.res)) fail('Pick a resource.');
      p.lore.splice(idx, 1);
      t.lorePlayed = true;
      let total = 0;
      state.players.forEach((o, i) => {
        if (allied(state, pi, i)) return; // a toll is never charged to your own side
        const n = Math.min(2, o.hand[a.res]);
        o.hand[a.res] -= n;
        p.hand[a.res] += n;
        total += n;
      });
      log(state, pi, nm(state, pi) + ' plays Toll on ' + a.res + ' and collects ' + total + '.');
    } else if (a.card === 'training') {
      // The character learns one of three things, each once, and has it in every live raid from now on.
      const done = trainedOf(state, pi);
      if (done.length >= TRAIN_IDS.length) fail('Your character has nothing left to learn.');
      if (!TRAIN_IDS.includes(a.skill)) fail('Pick what your character should learn.');
      if (done.includes(a.skill)) fail('Your character has learned that already.');
      p.lore.splice(idx, 1);
      t.lorePlayed = true;
      p.trained = done.concat(a.skill);
      const hero = HEROES[heroOf(state, pi)];
      log(state, pi, nm(state, pi) + ' trains the ' + hero.name + ': ' + TRAINING[a.skill][0] + (a.skill === 'trait' ? ' of the ' + hero.passive[0].toLowerCase() : '') + '.');
    }
  },

  bankTrade(state, pi, a) {
    requireTurn(state, pi, ['main']);
    if (!isRes(state, a.give) || !isRes(state, a.want) || a.give === a.want) fail('Pick two different resources.');
    const p = state.players[pi];
    const rate = bankRate(state, pi, a.give);
    if (p.hand[a.give] < rate) fail('You need ' + rate + ' ' + a.give + ' for that trade.');
    p.hand[a.give] -= rate;
    p.hand[a.want]++;
    log(state, pi, nm(state, pi) + ' trades ' + rate + ' ' + a.give + ' for 1 ' + a.want + ' at the market.');
  },

  offerTrade(state, pi, a) {
    requireTurn(state, pi, ['main']);
    const give = sanitizeCards(state, a.give);
    const want = sanitizeCards(state, a.want);
    if (!handSize(give) || !handSize(want)) fail('A trade needs something on both sides.');
    if (rulesFor(state).resources.some((r) => give[r] && want[r])) fail('You cannot ask for a resource you are also giving.');
    if (!canAfford(state.players[pi].hand, give)) fail('You do not have those cards.');
    state.trade = { id: ++state.tradeSeq, from: pi, give, want, responses: {}, counters: {} };
    log(state, pi, nm(state, pi) + ' offers ' + fmtCards(give) + ' for ' + fmtCards(want) + '.');
  },

  respondTrade(state, pi, a) {
    const tr = state.trade;
    if (state.phase !== 'play' || !tr) fail('That offer is gone.');
    if (a.id !== undefined && a.id !== tr.id) fail('That offer is gone.');
    if (pi === tr.from) fail('You cannot answer your own offer.');
    if (!tr.counters) tr.counters = {};
    if (a.clear) { // take an answer back and think again
      delete tr.responses[pi];
      delete tr.counters[pi];
      return;
    }
    if (a.accept && !canAfford(state.players[pi].hand, tr.want)) fail('You do not have the cards they are asking for.');
    delete tr.counters[pi];
    if (a.accept) {
      if (!canAfford(state.players[pi].hand, tr.want)) fail('You do not have the cards they are asking for.');
      tr.responses[pi] = 'accept';
    } else {
      tr.responses[pi] = 'decline';
    }
  },

  // Someone other than the player whose turn it is answers an offer with a different deal.
  counterTrade(state, pi, a) {
    const tr = state.trade;
    if (state.phase !== 'play' || !tr) fail('That offer is gone.');
    if (a.id !== undefined && a.id !== tr.id) fail('That offer is gone.');
    if (pi === tr.from) fail('You cannot counter your own offer.');
    const give = sanitizeCards(state, a.give);
    const want = sanitizeCards(state, a.want);
    if (!handSize(give) || !handSize(want)) fail('A trade needs something on both sides.');
    if (rulesFor(state).resources.some((r) => give[r] && want[r])) fail('You cannot ask for a resource you are also giving.');
    if (!canAfford(state.players[pi].hand, give)) fail('You do not have those cards.');
    if (!tr.counters) tr.counters = {};
    tr.responses[pi] = 'counter';
    tr.counters[pi] = { give, want };
    log(state, pi, nm(state, pi) + ' counters: ' + fmtCards(give) + ' for ' + fmtCards(want) + '.');
  },

  acceptCounter(state, pi, a) {
    requireTurn(state, pi, ['main']);
    const tr = state.trade;
    if (!tr || tr.from !== pi) fail('You have no open offer.');
    const c = isInt(a.with) && tr.responses[a.with] === 'counter' && tr.counters ? tr.counters[a.with] : null;
    if (!c) fail('That counter-offer is gone.');
    const me = state.players[pi];
    const them = state.players[a.with];
    if (!canAfford(me.hand, c.want)) fail('You do not have the cards they are asking for.');
    if (!canAfford(them.hand, c.give)) fail(them.name + ' no longer has those cards.');
    for (const r of rulesFor(state).resources) {
      me.hand[r] += c.give[r] - c.want[r];
      them.hand[r] += c.want[r] - c.give[r];
    }
    log(state, pi, nm(state, pi) + ' accepts ' + them.name + "'s counter: " + fmtCards(c.want) + ' for ' + fmtCards(c.give) + '.',
      { [a.with]: nm(state, pi) + ' accepted your counter-offer.' });
    state.trade = null;
  },

  confirmTrade(state, pi, a) {
    requireTurn(state, pi, ['main']);
    const tr = state.trade;
    if (!tr || tr.from !== pi) fail('You have no open offer.');
    if (!isInt(a.with) || tr.responses[a.with] !== 'accept') fail('That player has not accepted.');
    const me = state.players[pi];
    const them = state.players[a.with];
    if (!canAfford(me.hand, tr.give)) fail('You no longer have those cards.');
    if (!canAfford(them.hand, tr.want)) fail(them.name + ' no longer has those cards.');
    for (const r of rulesFor(state).resources) {
      me.hand[r] += tr.want[r] - tr.give[r];
      them.hand[r] += tr.give[r] - tr.want[r];
    }
    log(state, pi, nm(state, pi) + ' trades ' + fmtCards(tr.give) + ' to ' + them.name + ' for ' + fmtCards(tr.want) + '.');
    state.trade = null;
  },

  cancelTrade(state, pi) {
    const tr = state.trade;
    if (!tr || tr.from !== pi) fail('You have no open offer.');
    state.trade = null;
  },

  // Team games: hand cards straight to your teammate, nothing asked in return.
  give(state, pi, a) {
    requireTurn(state, pi, ['main']);
    if (!teamsOn(state)) fail('There are no teams in this game.');
    if (!isInt(a.to) || a.to === pi || !state.players[a.to] || !allied(state, pi, a.to)) fail('You can only give cards to your teammate.');
    const cards = sanitizeCards(state, a.cards);
    if (!handSize(cards)) fail('Pick at least one card to give.');
    const me = state.players[pi];
    const them = state.players[a.to];
    if (!canAfford(me.hand, cards)) fail('You do not have those cards.');
    for (const r of rulesFor(state).resources) {
      me.hand[r] -= cards[r];
      them.hand[r] += cards[r];
    }
    log(state, pi, nm(state, pi) + ' gives ' + fmtCards(cards) + ' to ' + them.name + '.');
  },

  // An attack on a neighbour (see "attacks"): `target` is whom, and `aim` is 'plunder' or 'sabotage'.
  attack(state, pi, a, rng) {
    requireTurn(state, pi, ['main']);
    startAttack(state, pi, a, rng);
  },

  endTurn(state, pi) {
    requireTurn(state, pi, ['main']);
    delete state.players[pi].truce; // whoever was attacked has had a turn in peace
    newTurn(state, (pi + 1) % state.players.length);
  },
};

function applyAction(state, pi, action, rng = Math.random) {
  if (state.phase === 'over') fail('The game is over.');
  if (!action || typeof action.type !== 'string') fail('Bad action.');
  if (!isInt(pi) || !state.players[pi]) fail('You are not in this game.');
  const handler = Object.prototype.hasOwnProperty.call(ACTIONS, action.type) ? ACTIONS[action.type] : null;
  if (!handler) fail('Unknown action.');
  handler(state, pi, action, rng);
  checkWin(state);
}

// ---------------------------------------------------------------- views

// A raid in progress, as one player may see it: who has picked is public, what
// they picked is shown to their own side only.
function duelView(state, pi, seated) {
  const d = state.duel;
  if (!d || state.phase !== 'play') return null;
  const mine = !seated ? null : allied(state, pi, d.leader) ? 'strike' : allied(state, pi, d.victim) ? 'guard' : null;
  const part = (name) => ({ who: d[name].who, in: d[name].picks.map((p) => p !== null), picks: mine === name ? d[name].picks : undefined });
  return { id: d.id, leader: d.leader, victim: d.victim, cap: d.cap, side: mine, strike: part('strike'), guard: part('guard') };
}

// The last raid that was fought. Every strike and guard is shown to the whole
// table; which cards were carried off is for the two sides to know.
function lastDuelView(state, pi, seated) {
  const d = state.lastDuel;
  if (!d) return null;
  const involved = state.phase === 'over' || (seated && (allied(state, pi, d.leader) || allied(state, pi, d.victim)));
  return { ...d, side: !seated ? null : allied(state, pi, d.leader) ? 'strike' : allied(state, pi, d.victim) ? 'guard' : null,
    hits: d.hits.map((h) => (involved ? h : { res: h.res, result: h.result })) };
}

// A live raid, being fought or just over: who is in it, whose villages are
// on the island (`hosts`: the player, their side, and how many cards may be
// carried off), on which side the viewer stands (`you`, or -1) and what they
// are there for: 'guard' when their side has a village, 'raid' when it has
// none. Who carried off how many cards, and from whom, is for all to see;
// which cards, for those who were in it.
function skirmishView(state, pi, seated, raw) {
  if (!raw || (raw === state.skirmish && state.phase !== 'play')) return null;
  const k = sidesOf(raw);
  const at = (i) => k.sides.findIndex((x) => x.includes(i));
  const you = seated ? at(pi) : -1;
  const hosts = k.hosts.map((o) => ({ pi: o.pi, side: at(o.pi), cap: o.cap }));
  const watch = Array.isArray(k.watch) ? k.watch : [];
  const out = {
    id: k.id, leader: k.leader, sides: k.sides, lead: k.lead, hosts,
    you, role: you < 0 ? (seated && watch.includes(pi) ? 'watch' : null) : hosts.some((o) => o.side === you) ? 'guard' : 'raid',
  };
  // An attack on a neighbour: what it is after, the buildings at stake (and, once it is over, the ones
  // that were broken), and who looks on from the boats.
  if (k.attack) {
    const marks = Array.isArray(k.attack.marks) ? k.attack.marks : [];
    out.attack = { aim: k.attack.aim, marks: marks.map((v) => ({ v, kind: state.buildings[v] ? state.buildings[v].kind : 'hut' })), ...(Array.isArray(k.attack.hurt) ? { hurt: k.attack.hurt } : null) };
    out.watch = watch;
  }
  if (k.loot) {
    const named = you >= 0 || state.phase === 'over';
    const shown = (list) => list.map((l) => ({ pi: l.pi, res: named ? l.res : null, ...(l.from === undefined ? {} : { from: l.from }) }));
    Object.assign(out, { turn: k.turn, taken: k.loot.length, loot: shown(k.loot), haul: shown(k.haul || []) });
  }
  return out;
}

// What player `pi` may see (-1 for a spectator). The static board is sent separately.
function viewFor(state, pi) {
  const over = state.phase === 'over';
  const teams = teamsOn(state);
  const seated = isInt(pi) && pi >= 0 && !!state.players[pi];
  // Teammates play with open hands: each sees the other's cards and secrets.
  const open = (i) => over || (seated && allied(state, pi, i));
  const rates = {};
  if (pi >= 0) for (const r of rulesFor(state).resources) rates[r] = bankRate(state, pi, r);
  return {
    id: state.id,
    phase: state.phase,
    options: { ...state.options, style: rulesFor(state).id, mode: teams ? state.options.mode : 'ffa', raids: raidMode(state) },
    goal: goal(state),
    teams: !teams ? null : styles.teams.slice(0, styles.mode(state.options.mode).teams).map((t, k) => {
      const members = state.players.map((_, i) => i).filter((i) => teamOf(state, i) === k);
      return { name: t.name, members, renown: members.reduce((sum, i) => sum + score(state, i, open(i)), 0) };
    }),
    you: pi,
    fog: state.fog,
    buildings: state.buildings,
    walkways: state.walkways,
    players: state.players.map((p, i) => {
      const mine = open(i);
      return {
        name: p.name,
        color: p.color,
        bot: p.bot,
        id: p.id,
        team: teamOf(state, i),
        hero: heroOf(state, i),
        trained: trainedOf(state, i), // what their character has learned: everybody saw the card played
        truce: !!p.truce, // they were attacked not long ago, and are left in peace until after their next turn
        cards: handSize(p.hand),
        loreCount: p.lore.length,
        scouts: p.scouts,
        pieces: p.pieces,
        chain: state.chains[i],
        renown: score(state, i, mine),
        cap: storehouseCap(state, i),
        hand: mine ? p.hand : undefined,
        lore: mine ? p.lore : undefined,
      };
    }),
    current: currentPlayer(state),
    waiting: actors(state),
    setup: state.phase === 'setup' ? { step: state.setup.step, round: state.setup.pos >= state.players.length ? 2 : 1, lastHut: state.setup.lastHut } : null,
    turn: state.turn,
    trade: state.trade,
    duel: duelView(state, pi, seated),
    lastDuel: lastDuelView(state, pi, seated),
    skirmish: skirmishView(state, pi, seated, state.skirmish),
    lastSkirmish: skirmishView(state, pi, seated, state.lastSkirmish),
    // While the raider chooses whom to raid: how many cards a raid on each of them could take.
    raidCaps: state.phase === 'play' && state.turn.step === 'raid' && raidMode(state) !== 'plain'
      ? Object.fromEntries(state.turn.raidTargets.map((i) => [i, raidCap(state, i)])) : null,
    titles: state.titles,
    deckCount: state.deck.length,
    log: state.log.map((e) => {
      const personal = !!(e.priv && e.priv[pi] !== undefined);
      return { n: e.n, who: e.who, text: personal ? e.priv[pi] : e.text, personal };
    }),
    winner: state.winner,
    winners: state.winner === null ? [] : side(state, state.winner),
    hints: hints(state, pi),
    rates,
    costs: rulesFor(state).costs,
  };
}

module.exports = {
  rulesFor, PIECES, LORE_TYPES, GameError,
  createGame, applyAction, viewFor, normalizeOptions, raidMode, raidTime, RAID_TIMES, settleDuel, skirmishSetup, settleSkirmish, heroOf, trainedOf, TRAINING_CARDS,
  ATTACK, attackTargets,
  teamOf, teamsOn, allied, mates, goal, standing,
  currentPlayer, actors, score, hints, handSize, canAfford, bankRate, storehouseCap,
  canPlaceHut, canPlaceWalkway, legalHuts, legalWalkways, setupWalkways, ownHuts, longestChain,
};
