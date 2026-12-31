'use strict';
// Plays many full games with bots and checks that the rules engine never
// breaks: no rejected bot moves, no negative hands, every game ends.
// Also throws garbage at the engine to make sure bad input is refused cleanly.
//
//   node test/simulate.js [games]

const E = require('../game/engine');
const bot = require('../game/bot');
const check = require('node:assert/strict');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assert(cond, msg) { if (!cond) throw new Error('ASSERT: ' + msg); }

function checkInvariants(state) {
  const pieces = state.players.map(() => ({ walkway: 0, hut: 0, keep: 0 }));
  for (const v of Object.keys(state.buildings)) {
    const b = state.buildings[v];
    pieces[b.owner][b.kind]++;
    for (const a of state.board.vertices[v].adj) assert(!state.buildings[a], 'two buildings on neighbouring corners');
  }
  for (const e of Object.keys(state.walkways)) pieces[state.walkways[e]].walkway++;
  state.players.forEach((p, i) => {
    for (const r of E.rulesFor(state).resources) assert(Number.isInteger(p.hand[r]) && p.hand[r] >= 0, 'bad hand for ' + p.name + ': ' + JSON.stringify(p.hand));
    for (const k of ['walkway', 'hut', 'keep']) {
      assert(p.pieces[k] >= 0, 'negative pieces');
      assert(p.pieces[k] + pieces[i][k] === E.PIECES[k], 'piece count drifted for ' + k);
    }
    assert(state.chains[i] === E.longestChain(state, i), 'stale chain length');
  });
  assert(state.board.hexes[state.fog], 'fog is off the map');
  // A view must never leak another player's hand.
  const view = E.viewFor(state, 0);
  if (state.phase !== 'over') view.players.forEach((p, i) => { if (i !== 0) assert(p.hand === undefined && p.lore === undefined, 'view leaks a hand'); });
  JSON.stringify(view);
}

function playGame(seed, nPlayers, options) {
  const rng = mulberry32(seed);
  const defs = [];
  for (let i = 0; i < nPlayers; i++) defs.push({ id: 's' + i, name: 'Bot' + (i + 1), color: 'c' + i, bot: true });
  const state = E.createGame(defs, options, rng);
  let steps = 0;
  while (state.phase !== 'over') {
    const next = bot.nextBotAction(state, rng);
    assert(next, 'no bot action available in step ' + (state.turn ? state.turn.step : state.setup.step));
    try {
      E.applyAction(state, next.pi, next.action, rng);
    } catch (err) {
      throw new Error('bot move rejected: ' + err.message + ' ' + JSON.stringify(next) + ' step=' + (state.turn && state.turn.step));
    }
    if (++steps % 25 === 0) checkInvariants(state);
    assert(steps < 60000, 'game did not finish (turn ' + (state.turn && state.turn.number) + ')');
  }
  checkInvariants(state);
  return { turns: state.turn.number, steps, state };
}

// Throw malformed and out-of-turn actions at a live game: every one must be
// refused with a GameError and leave the state untouched.
function fuzz(seed, mode) {
  const rng = mulberry32(seed);
  const defs = [0, 1, 2].map((i) => ({ id: 's' + i, name: 'P' + i, color: 'c' + i, bot: true }));
  const state = E.createGame(defs, { mode }, rng);
  const junk = [undefined, null, -1, 1.5, 9999, 'x', {}, [], { timber: -1 }, { timber: 1e9 }, { gold: 1 }, '__proto__', NaN];
  const types = ['placeHut', 'placeWalkway', 'roll', 'discard', 'moveFog', 'raid', 'boon', 'build', 'buyLore', 'playLore',
    'bankTrade', 'offerTrade', 'respondTrade', 'counterTrade', 'acceptCounter', 'confirmTrade', 'cancelTrade', 'endTurn', 'constructor', 'toString', '', 42];
  const pick = (a) => a[Math.floor(rng() * a.length)];
  let rejected = 0, accepted = 0;
  for (let i = 0; i < 20000 && state.phase !== 'over'; i++) {
    if (rng() < 0.5) {
      const before = JSON.stringify(state);
      const action = { type: pick(types), v: pick(junk), e: pick(junk), hex: pick(junk), target: pick(junk), res: pick(junk),
        kind: pick(['walkway', 'hut', 'keep', 'x']), card: pick(['scout', 'bounty', 'toll', 'surveyor', 'heirloom', 'x']),
        cards: pick(junk), give: pick(junk), want: pick(junk), with: pick(junk), accept: rng() < 0.5 };
      try {
        E.applyAction(state, pick([0, 1, 2, -1, 7, 'a']), action, rng);
        accepted++;
      } catch (err) {
        if (!(err instanceof E.GameError)) throw new Error('engine crashed on junk: ' + err.stack + '\n' + JSON.stringify(action));
        assert(JSON.stringify(state) === before, 'rejected action changed the state: ' + JSON.stringify(action));
        rejected++;
      }
    } else {
      const next = bot.nextBotAction(state, rng);
      if (next) E.applyAction(state, next.pi, next.action, rng);
    }
    if (i % 200 === 0) checkInvariants(state);
  }
  return { rejected, accepted };
}

// Scripted check of offers, answers and counter-offers.
function tradeScenario() {
  const rng = mulberry32(99);
  const defs = [0, 1, 2].map((i) => ({ id: 's' + i, name: 'P' + i, color: 'c' + i, bot: true }));
  const s = E.createGame(defs, {}, rng);
  while (s.phase === 'setup' || s.turn.step !== 'main') { const n = bot.nextBotAction(s, rng); E.applyAction(s, n.pi, n.action, rng); }
  const A = s.turn.player, B = (A + 1) % 3, C = (A + 2) % 3;
  const set = (i, h) => { s.players[i].hand = { timber: 0, stone: 0, reed: 0, fish: 0, pearl: 0, ...h }; };
  const refused = (fn, why) => { try { fn(); } catch (e) { if (e instanceof E.GameError) return; throw e; } throw new Error('ASSERT: should be refused: ' + why); };
  set(A, { timber: 3, fish: 1 }); set(B, { stone: 2, pearl: 1 }); set(C, { reed: 1 });
  E.applyAction(s, A, { type: 'offerTrade', give: { timber: 1 }, want: { stone: 1 } });
  refused(() => E.applyAction(s, C, { type: 'respondTrade', accept: true }), 'accept without the cards');
  refused(() => E.applyAction(s, A, { type: 'counterTrade', give: { timber: 1 }, want: { stone: 1 } }), 'countering your own offer');
  refused(() => E.applyAction(s, C, { type: 'counterTrade', give: { pearl: 1 }, want: { timber: 1 } }), 'counter with cards you lack');
  refused(() => E.applyAction(s, B, { type: 'counterTrade', give: { stone: 1 }, want: { stone: 1 } }), 'same resource on both sides');
  E.applyAction(s, B, { type: 'counterTrade', give: { stone: 1 }, want: { timber: 2 } });
  assert(s.trade.responses[B] === 'counter' && s.trade.counters[B].want.timber === 2, 'counter recorded');
  refused(() => E.applyAction(s, A, { type: 'confirmTrade', with: B }), 'confirming a counter as if it were an accept');
  refused(() => E.applyAction(s, B, { type: 'acceptCounter', with: B }), 'only the offering player accepts counters');
  E.applyAction(s, B, { type: 'respondTrade', clear: true });
  assert(!s.trade.responses[B] && !s.trade.counters[B], 'an answer can be taken back');
  refused(() => E.applyAction(s, A, { type: 'acceptCounter', with: B }), 'accepting a withdrawn counter');
  E.applyAction(s, B, { type: 'counterTrade', give: { stone: 1, pearl: 1 }, want: { timber: 2 } });
  E.applyAction(s, A, { type: 'acceptCounter', with: B });
  assert(s.trade === null, 'trade closes after a counter is accepted');
  assert(s.players[A].hand.timber === 1 && s.players[A].hand.stone === 1 && s.players[A].hand.pearl === 1, 'offering player got the countered deal');
  assert(s.players[B].hand.timber === 2 && s.players[B].hand.stone === 1 && s.players[B].hand.pearl === 0, 'countering player got the countered deal');
  E.applyAction(s, A, { type: 'offerTrade', give: { timber: 1 }, want: { stone: 1 } });
  E.applyAction(s, B, { type: 'counterTrade', give: { stone: 1 }, want: { fish: 1 } });
  E.applyAction(s, B, { type: 'respondTrade', accept: true });
  assert(s.trade.responses[B] === 'accept' && !s.trade.counters[B], 'accepting replaces an earlier counter');
  E.applyAction(s, A, { type: 'confirmTrade', with: B });
  assert(s.players[A].hand.stone === 2 && s.players[B].hand.timber === 3, 'plain accept still works');
  checkInvariants(s);
  console.log('Trade scenario: offers, answers and counter-offers behave.');
}
// Buy each piece first one card short, then with exactly its printed price.
function checkMode(mode, resources, costs) {
  const s = E.createGame([{ name: 'A' }, { name: 'B' }], { mode }, mulberry32(123));
  const p = s.players[0];
  const empty = { ...p.hand };
  check.deepEqual(Object.keys(empty), resources);
  check.deepEqual(E.viewFor(s, 0).costs, costs);
  check.deepEqual(Object.keys(E.viewFor(s, 0).rates), resources);
  check.deepEqual(new Set(s.board.markets.map((m) => m.type).filter((r) => r !== 'any')), new Set(resources));
  check.deepEqual(new Set(s.board.hexes.map((h) => E.rulesFor(s).terrain[h.terrain].res)), new Set([...resources, null]));
  if (mode === 'tidewrights') delete s.options.mode; // a game saved before modes existed

  // Start with one building and its first edge, then extend to a free corner.
  s.phase = 'play';
  s.turn = { player: 0, number: 1, step: 'main', free: 0 };
  const edge = s.board.edges[0];
  s.buildings[edge.a] = { owner: 0, kind: 'hut' };
  s.walkways[edge.id] = 0;
  p.pieces.hut--;
  p.pieces.walkway--;
  const next = s.board.vertices[edge.b].edges.find((id) => id !== edge.id);
  function buy(kind, action) {
    for (const r of Object.keys(costs[kind])) {
      p.hand = { ...empty, ...costs[kind] };
      p.hand[r]--;
      const before = JSON.stringify(s);
      check.throws(() => E.applyAction(s, 0, action), /cannot afford/);
      check.equal(JSON.stringify(s), before);
    }
    p.hand = { ...empty, ...costs[kind] };
    E.applyAction(s, 0, action);
    check.deepEqual(p.hand, empty);
  }
  buy('walkway', { type: 'build', kind: 'walkway', e: next });
  const v = E.legalHuts(s, 0, false)[0];
  buy('hut', { type: 'build', kind: 'hut', v });
  buy('keep', { type: 'build', kind: 'keep', v });
  check.equal(s.buildings[v].kind, 'keep');
  check.equal(p.pieces.hut, E.PIECES.hut - 1);
  buy('lore', { type: 'buyLore' });
  check.equal(p.lore.length, 1);
  const [give, want] = resources;
  const foreign = mode === 'classic' ? 'timber' : 'brick';
  p.hand[give] = 4;
  s.players[1].hand[want] = 1;
  check.throws(() => E.applyAction(s, 0, { type: 'bankTrade', give, want: foreign }), E.GameError);
  check.throws(() => E.applyAction(s, 0, { type: 'offerTrade', give: { [give]: 1 }, want: { [foreign]: 1 } }), E.GameError);
  E.applyAction(s, 0, { type: 'offerTrade', give: { [give]: 1 }, want: { [want]: 1 } });
  E.applyAction(s, 1, { type: 'respondTrade', accept: true });
  E.applyAction(s, 0, { type: 'confirmTrade', with: 1 });
  check.deepEqual(p.hand, { ...empty, [give]: 3, [want]: 1 });
  checkInvariants(s);
}
check.equal(E.normalizeOptions().mode, 'tidewrights');
check.equal(E.normalizeOptions({ mode: 'unknown' }).mode, 'tidewrights');
checkMode('classic', ['brick', 'lumber', 'ore', 'grain', 'wool'], {
  walkway: { brick: 1, lumber: 1 }, hut: { brick: 1, lumber: 1, wool: 1, grain: 1 },
  keep: { ore: 3, grain: 2 }, lore: { ore: 1, wool: 1, grain: 1 },
});
checkMode('tidewrights', ['timber', 'stone', 'reed', 'fish', 'pearl'], {
  walkway: { timber: 1, reed: 1 }, hut: { timber: 1, reed: 1, fish: 2 },
  keep: { stone: 2, pearl: 2, fish: 1 }, lore: { pearl: 1, stone: 1, reed: 1 },
});
tradeScenario();

const games = Number(process.argv[2]) || 300;
const stats = {};
let total = 0;
const started = Date.now();
for (let g = 0; g < games; g++) {
  const n = 2 + (g % 5);
  const options = { mode: g % 8 < 4 ? 'classic' : 'tidewrights', target: [10, 10, 8, 12][g % 4], mapSize: ['auto', 'small', 'large'][g % 3], fairWinds: g % 7 !== 0 };
  const res = playGame(1000 + g, n, options);
  if (options.target === 10) {
    (stats[n] = stats[n] || []).push(res.turns);
  }
  total++;
}
console.log(total + ' full games played without a rule violation (' + (Date.now() - started) + ' ms).');
for (const n of Object.keys(stats)) {
  const a = stats[n].sort((x, y) => x - y);
  const avg = a.reduce((x, y) => x + y, 0) / a.length;
  console.log('  ' + n + ' players, first to 10: ' + Math.round(avg / n) + ' rounds on average (' + Math.round(a[0] / n) + '-' + Math.round(a[a.length - 1] / n) + ')');
}
let rej = 0, acc = 0;
for (let s = 0; s < 6; s++) { const f = fuzz(50 + s, s % 2 ? 'classic' : 'tidewrights'); rej += f.rejected; acc += f.accepted; }
console.log('Fuzzing: ' + rej + ' bad actions refused cleanly, ' + acc + ' random actions happened to be legal.');
console.log('OK');
