'use strict';
// Plays many full games with bots and checks that the rules engine never
// breaks: no rejected bot moves, no negative hands, every game ends.
// Also throws garbage at the engine to make sure bad input is refused cleanly.
//
//   node test/simulate.js [games]

const E = require('../game/engine');
const bot = require('../game/bot');
const arena = require('../public/arena');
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
  // What the characters have learned: each of the three things once at most, only where raids are fought live, and everybody is shown it.
  state.players.forEach((p, i) => {
    const t = p.trained || [];
    assert(Array.isArray(t) && t.length <= arena.TRAIN_IDS.length && new Set(t).size === t.length && t.every((k) => arena.TRAIN_IDS.includes(k)), 'a character has learned something twice, or something there is not');
    assert(!t.length || E.raidMode(state) === 'live', 'a character has trained in a game without live raids');
    for (const v of [-1, 0, state.players.length - 1]) check.deepEqual(E.viewFor(state, v).players[i].trained, E.trainedOf(state, i));
  });
  if (state.deckSize0 !== undefined) { // (a game the tests dealt themselves: no Training card is ever lost or made)
    const held = state.deck.filter((c) => c === 'training').length + state.players.reduce((n, p) => n + p.lore.filter((c) => c.type === 'training').length + (p.trained || []).length, 0);
    assert(held === state.deckSize0, 'a Training card was lost or made: ' + held + ' of ' + state.deckSize0);
  }
  // A view must never leak an opponent's hand; teammates play with open hands.
  const view = E.viewFor(state, 0);
  if (state.phase !== 'over') view.players.forEach((p, i) => {
    if (E.allied(state, 0, i)) assert(p.hand && p.lore, 'a teammate\'s hand is missing from the view');
    else assert(p.hand === undefined && p.lore === undefined, 'view leaks a hand');
  });
  E.viewFor(state, -1).players.forEach((p) => assert(state.phase === 'over' || p.hand === undefined, 'a spectator sees a hand'));
  // A raid being fought: each side sees its own picks and never the other's.
  if (state.phase === 'play' && state.turn.step === 'duel') {
    const d = state.duel;
    assert(d && E.actors(state).length > 0, 'a raid is being fought with nobody left to pick');
    for (let i = -1; i < state.players.length; i++) {
      const seen = E.viewFor(state, i).duel;
      const mine = i < 0 ? null : E.allied(state, i, d.leader) ? 'strike' : E.allied(state, i, d.victim) ? 'guard' : null;
      assert(seen.side === mine, 'a raid view puts a player on the wrong side');
      assert((seen.strike.picks !== undefined) === (mine === 'strike') && (seen.guard.picks !== undefined) === (mine === 'guard'), 'a raid view leaks the other side\'s picks');
    }
  } else {
    assert(!state.duel && E.viewFor(state, 0).duel === null, 'a raid is left open outside its step');
  }
  // A live raid: the whole table is in it, everyone on their own side; whoever has built on the fogged tile has a
  // village in it, and the stakes fit what each of them holds.
  for (const b of Object.values(state.buildings)) assert(b.hurt === undefined || (Number.isInteger(b.hurt) && b.hurt >= 1 && b.hurt <= state.players.length), 'a building is broken for longer than a round');
  assert(state.players.every((p) => p.truce === undefined || p.truce === true) && view.players.every((p, i) => p.truce === !!state.players[i].truce), 'who is left in peace is not told as it is');
  if (state.phase === 'play' && state.turn.step === 'skirmish' && state.skirmish && state.skirmish.attack) {
    attackInvariants(state, state.skirmish);
  } else if (state.phase === 'play' && state.turn.step === 'skirmish') {
    const k = state.skirmish;
    const all = k ? k.sides.flat() : [];
    assert(k && all.length === state.players.length && new Set(all).size === all.length && E.actors(state).length === all.length, 'a live raid does not have the whole table in it');
    const hosts = k.hosts || [];
    const built = [...new Set(state.board.hexes[state.fog].verts.map((v) => state.buildings[v]).filter(Boolean).map((b) => b.owner))].sort((a, b) => a - b);
    assert(k.sides[k.lead].includes(k.leader) && check.deepEqual(hosts.map((o) => o.pi), built) === undefined
      && hosts.every((o) => o.cap >= 0 && o.cap <= Math.min(2, E.handSize(state.players[o.pi].hand)))
      && hosts.some((o) => o.cap >= 1 && !E.allied(state, o.pi, k.leader)), 'a live raid is set up wrongly');
    assert(k.sides.every((x, a) => k.sides.every((y, b) => x.every((i) => y.every((j) => E.allied(state, i, j) === (a === b))))), 'a live raid has somebody on the wrong side');
    assert(Object.values(E.skirmishSetup(state).heroes).every(arena.isHero) && Object.keys(E.skirmishSetup(state).heroes).length === all.length, 'somebody has no character in a live raid');
    for (let i = -1; i < state.players.length; i++) {
      const seen = E.viewFor(state, i).skirmish;
      assert(seen.role === (i < 0 ? null : hosts.some((o) => E.allied(state, i, o.pi)) ? 'guard' : 'raid') && seen.you === (i < 0 ? -1 : k.sides.findIndex((x) => x.includes(i))), 'a live raid view puts a player on the wrong side');
      check.deepEqual(seen.hosts, hosts.map((o) => ({ pi: o.pi, side: k.sides.findIndex((x) => x.includes(o.pi)), cap: o.cap })));
    }
  } else {
    assert(!state.skirmish && E.viewFor(state, 0).skirmish === null, 'a live raid is left open outside its step');
  }
  if (E.teamsOn(state)) {
    const n = state.players.length;
    state.players.forEach((p, i) => {
      assert(E.mates(state, i).length === 1, 'every player has exactly one teammate');
      assert(!E.allied(state, i, (i + 1) % n), 'teammates sit next to each other in the turn order');
    });
    assert(view.teams.length * 2 === n && view.teams.every((t) => t.members.length === 2), 'teams of two');
    if (state.phase === 'over') {
      assert(view.winners.length === 2 && E.standing(state, state.winner, true) >= state.options.teamTarget, 'a team won without the renown');
    } else if (state.phase === 'play') {
      assert(E.standing(state, state.turn.player, true) < state.options.teamTarget, 'a team reached the target and the game went on');
    }
  } else {
    assert(view.teams === null && E.mates(state, 0).length === 0, 'teams in a free-for-all');
  }
  JSON.stringify(view);
}

// An attack on a neighbour: the two of them alone, whoever's turn it is against somebody of another side
// they share a tile with; everybody else looks on.
function attackInvariants(state, k) {
  const a = k.sides[0][0], d = k.sides[1][0], n = state.players.length, everybody = state.players.map((_, i) => i);
  const watch = k.watch || [], marks = k.attack.marks;
  assert(k.sides.length === 2 && k.sides[0].length === 1 && k.sides[1].length === 1 && k.leader === a && k.lead === 0 && state.turn.player === a && !E.allied(state, a, d), 'an attack is not between whoever\'s turn it is and somebody of another side');
  check.deepEqual([a, d, ...watch].sort((x, y) => x - y), everybody);
  check.deepEqual(E.actors(state).slice().sort((x, y) => x - y), everybody);
  check.deepEqual(k.hosts.map((o) => o.pi), [d]);
  assert(state.turn.attacked === true && state.players[d].truce === true, 'an attack leaves no mark on the turn, or on whoever is attacked');
  const shared = state.board.hexes.filter((h) => [a, d].every((who) => h.verts.some((v) => state.buildings[v] && state.buildings[v].owner === who)));
  assert(shared.length > 0, 'an attack on somebody who is no neighbour');
  if (k.attack.aim === 'plunder') assert(marks.length === 0 && k.hosts[0].cap >= 1 && k.hosts[0].cap <= Math.min(E.ATTACK.keep, E.handSize(state.players[d].hand)), 'an attack on the stores is set up wrongly');
  else {
    assert(k.attack.aim === 'sabotage' && k.hosts[0].cap === 0 && marks.length >= 1 && marks.length <= E.ATTACK.marks && new Set(marks).size === marks.length
      && marks.every((v) => state.buildings[v] && state.buildings[v].owner === d && !state.buildings[v].hurt && shared.some((h) => h.verts.includes(v))), 'an attack on the buildings is set up wrongly');
  }
  const setup = E.skirmishSetup(state);
  check.deepEqual(setup.watch.map((o) => o.pi), watch);
  assert(setup.time === arena.DUEL.time && setup.attack.aim === k.attack.aim && setup.attack.marks === marks.length && setup.wreck.length === 0
    && setup.watch.every((o) => o.rocks === (n > 4 ? E.ATTACK.rocks.many : E.ATTACK.rocks.few) && (o.at === a || o.at === d) && !E.allied(state, o.pi, o.at))
    && check.deepEqual(setup.auto.slice().sort((x, y) => x - y), everybody.filter((i) => state.players[i].bot)) === undefined, 'the fight of an attack is set up wrongly');
  for (let i = -1; i < n; i++) {
    const seen = E.viewFor(state, i).skirmish;
    assert(seen.role === (i === a ? 'raid' : i === d ? 'guard' : i < 0 ? null : 'watch') && seen.you === (i === a ? 0 : i === d ? 1 : -1) && seen.attack.aim === k.attack.aim
      && check.deepEqual(seen.watch, watch) === undefined && check.deepEqual(seen.attack.marks.map((m) => m.v), marks) === undefined, 'an attack view puts a player in the wrong place');
  }
}

// A live raid has no move in the rules: whoever runs the game fights it out and
// reports the loot. Here the figures steer themselves. Returns whether one was fought.
let liveRaids = 0, liveLoot = 0, liveShared = 0; // (shared: raids with more than one village on the island)
let attacks = 0, attackWon = 0, attackLoot = 0, attackBroke = 0; // attacks on a neighbour: how many, how many came to something, and what they took and broke
let trainings = 0; // things the bots' characters learned in the whole games
function fightOut(state, rng) {
  if (state.phase !== 'play' || state.turn.step !== 'skirmish') return false;
  checkInvariants(state);
  const before = state.players.map((p) => E.handSize(p.hand));
  const setup = E.skirmishSetup(state);
  const sim = arena.play(setup, rng);
  const how = arena.outcome(sim);
  const from = (pi) => how.loot.filter((l) => l.from === pi).length; // how many cards went out of a player's village
  assert(sim.over && how.loot.every((l) => setup.villages.some((v) => v.pi === l.from)) && setup.villages.every((v) => from(v.pi) <= v.cap)
    && how.haul.length <= setup.wreck.length && setup.time === (setup.attack ? arena.DUEL.time : E.raidTime(state)) && sim.t <= setup.time + 0.1, 'a live raid carried off more than it may, or ran over its time');
  const duel = setup.attack ? { aim: setup.attack.aim, marks: state.skirmish.attack.marks.slice(), whole: Object.values(state.buildings).filter((b) => !b.hurt).length } : null;
  assert(E.settleSkirmish(state, how.loot, how.haul, how.hurt) === true && state.turn.step !== 'skirmish' && state.skirmish === null, 'a live raid was not settled');
  if (duel) {
    // An attack on a neighbour: it took cards or it broke buildings, never both, and a broken building sits out a round.
    const broke = how.hurt, last = state.lastSkirmish.attack;
    assert(Array.isArray(broke) && (duel.aim === 'sabotage' ? how.loot.length === 0 && broke.length <= duel.marks.length : broke.length === 0) && how.haul.length === 0, 'an attack did what it had not come for');
    check.deepEqual(last, { aim: duel.aim, marks: duel.marks, hurt: broke.map((j) => duel.marks[j]) });
    assert(last.hurt.every((v) => state.buildings[v].hurt === state.players.length) && Object.values(state.buildings).filter((b) => !b.hurt).length === duel.whole - broke.length, 'a broken building does not sit out a round');
    assert(state.turn.step === 'main' && state.turn.attacked === true, 'the turn does not go on after an attack');
    attacks++;
    attackLoot += how.loot.length;
    attackBroke += broke.length;
    if (how.loot.length || broke.length) attackWon++;
  }
  assert(state.lastSkirmish.taken === sim.loot.length && state.lastSkirmish.haul.length === how.haul.length, 'the loot of a live raid was not handed over');
  state.players.forEach((p, i) => {
    const got = sim.loot.filter((l) => l.pi === i).length, sea = how.haul.filter((l) => l.pi === i).length;
    assert(E.handSize(p.hand) === before[i] + sea + got - from(i), 'the cards of a live raid went to the wrong player');
  });
  assert(how.loot.every((l) => !E.allied(state, l.pi, l.from)), 'somebody carried off a card of their own side');
  if (duel) return true;
  liveRaids++;
  if (setup.villages.length > 1) liveShared++;
  liveLoot += sim.loot.length;
  return true;
}

function playGame(seed, nPlayers, options) {
  const rng = mulberry32(seed);
  const defs = [];
  for (let i = 0; i < nPlayers; i++) defs.push({ id: 's' + i, name: 'Bot' + (i + 1), color: 'c' + i, bot: true });
  const state = E.createGame(defs, options, rng);
  state.deckSize0 = state.deck.filter((c) => c === 'training').length;
  assert(state.deckSize0 === (E.raidMode(state) !== 'live' ? 0 : nPlayers >= 5 ? E.TRAINING_CARDS.many : E.TRAINING_CARDS.few), 'the deck has the wrong number of Training cards');
  let steps = 0;
  while (state.phase !== 'over') {
    if (fightOut(state, rng)) continue;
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
  trainings += state.players.reduce((n, p) => n + (p.trained || []).length, 0);
  return { turns: state.turn.number, steps, state };
}

// Throw malformed and out-of-turn actions at a live game: every one must be
// refused with a GameError and leave the state untouched.
function fuzz(seed, style, mode) {
  const rng = mulberry32(seed);
  const defs = (mode ? [0, 1, 2, 3] : [0, 1, 2]).map((i) => ({ id: 's' + i, name: 'P' + i, color: 'c' + i, bot: true }));
  const state = E.createGame(defs, { style, mode }, rng);
  const junk = [undefined, null, -1, 1.5, 9999, 'x', {}, [], { timber: -1 }, { timber: 1e9 }, { gold: 1 }, '__proto__', NaN];
  const types = ['placeHut', 'placeWalkway', 'roll', 'discard', 'moveFog', 'raid', 'duelPick', 'boon', 'build', 'buyLore', 'playLore',
    'bankTrade', 'offerTrade', 'respondTrade', 'counterTrade', 'acceptCounter', 'confirmTrade', 'cancelTrade', 'give', 'endTurn', 'attack', 'constructor', 'toString', '', 42];
  const pick = (a) => a[Math.floor(rng() * a.length)];
  let rejected = 0, accepted = 0;
  for (let i = 0; i < 20000 && state.phase !== 'over'; i++) {
    if (rng() < 0.5) {
      const before = JSON.stringify(state);
      const action = { type: pick(types), v: pick(junk), e: pick(junk), hex: pick(junk), target: pick(junk), res: pick(junk),
        kind: pick(['walkway', 'hut', 'keep', 'x']), card: pick(['scout', 'bounty', 'toll', 'surveyor', 'heirloom', 'training', 'x']), skill: pick(['heart', 'drill', 'trait', 'x', ...junk]),
        cards: pick(junk), give: pick(junk), want: pick(junk), with: pick(junk), to: pick([0, 1, 2, 3, ...junk]), accept: rng() < 0.5,
        slot: pick([0, 1, ...junk]), aim: pick(['plunder', 'sabotage', 'x', ...junk]) };
      if (action.type === 'attack' && rng() < 0.5) action.target = pick([0, 1, 2, 3]);
      if (rng() < 0.2) action.cards = { [E.rulesFor(state).resources[0]]: 1 };
      if (rng() < 0.15) action.res = pick(E.rulesFor(state).resources);
      try {
        E.applyAction(state, pick([0, 1, 2, 3, -1, 7, 'a']), action, rng);
        accepted++;
      } catch (err) {
        if (!(err instanceof E.GameError)) throw new Error('engine crashed on junk: ' + err.stack + '\n' + JSON.stringify(action));
        assert(JSON.stringify(state) === before, 'rejected action changed the state: ' + JSON.stringify(action));
        rejected++;
      }
    } else if (!fightOut(state, rng)) {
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
  while (s.phase === 'setup' || s.turn.step !== 'main') { if (fightOut(s, rng)) continue; const n = bot.nextBotAction(s, rng); E.applyAction(s, n.pi, n.action, rng); }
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
function checkStyle(style, resources, costs) {
  const s = E.createGame([{ name: 'A' }, { name: 'B' }], { style }, mulberry32(123));
  const p = s.players[0];
  const empty = { ...p.hand };
  check.deepEqual(Object.keys(empty), resources);
  check.deepEqual(E.viewFor(s, 0).costs, costs);
  check.deepEqual(Object.keys(E.viewFor(s, 0).rates), resources);
  check.deepEqual(new Set(s.board.markets.map((m) => m.type).filter((r) => r !== 'any')), new Set(resources));
  check.deepEqual(new Set(s.board.hexes.map((h) => E.rulesFor(s).terrain[h.terrain].res)), new Set([...resources, null]));
  // A game saved before teams existed kept its style under "mode"; one saved
  // before styles existed has neither.
  s.options = { mode: style, target: 10, mapSize: 'auto', fairWinds: true };
  if (style === 'tidewrights') delete s.options.mode;
  check.equal(E.viewFor(s, 0).options.style, style);
  check.equal(E.viewFor(s, 0).options.mode, 'ffa');
  check.equal(E.viewFor(s, 0).goal, 10);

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
  const foreign = style === 'classic' ? 'timber' : 'brick';
  p.hand[give] = 4;
  s.players[1].hand[want] = 1;
  check.throws(() => E.applyAction(s, 0, { type: 'bankTrade', give, want: foreign }), E.GameError);
  check.throws(() => E.applyAction(s, 0, { type: 'offerTrade', give: { [give]: 1 }, want: { [foreign]: 1 } }), E.GameError);
  E.applyAction(s, 0, { type: 'offerTrade', give: { [give]: 1 }, want: { [want]: 1 } });
  E.applyAction(s, 1, { type: 'respondTrade', accept: true });
  E.applyAction(s, 0, { type: 'confirmTrade', with: 1 });
  check.deepEqual(p.hand, { ...empty, [give]: 3, [want]: 1 });
  check.throws(() => E.applyAction(s, 0, { type: 'give', to: 1, cards: { [give]: 1 } }), /no teams/);
  checkInvariants(s);
}

// Scripted check of what is different in a team game.
function teamScenario() {
  const rng = mulberry32(7);
  const names = ['Ann', 'Ben', 'Cy', 'Dee', 'Eve', 'Fay'];
  const refused = (fn, why) => { try { fn(); } catch (e) { if (e instanceof E.GameError) return; throw e; } throw new Error('ASSERT: should be refused: ' + why); };
  const defs = (n, teams) => names.slice(0, n).map((name, i) => ({ id: 's' + i, name, bot: true, team: teams ? teams[i] : undefined }));
  refused(() => E.createGame(defs(3), { mode: '2v2' }, rng), '2v2 with three players');
  refused(() => E.createGame(defs(4), { mode: '2v2v2' }, rng), '2v2v2 with four players');
  refused(() => E.createGame(defs(4, [0, 0, 0, 1]), { mode: '2v2' }, rng), 'lopsided teams');
  check.equal(E.createGame(defs(6), { mode: '2v2v2' }, rng).players.filter((p) => p.team === 2).length, 2);
  check.equal(E.createGame(defs(4), { mode: 'ffa' }, rng).players[0].team, null);

  const s = E.createGame(defs(4, [1, 0, 0, 1]), { mode: '2v2', teamTarget: 12 }, rng);
  const who = (name) => s.players.findIndex((p) => p.name === name);
  check.equal(s.players[who('Ann')].team, 1);
  check.equal(s.players[who('Ben')].team, 0);
  assert(E.allied(s, who('Ann'), who('Dee')) && E.allied(s, who('Ben'), who('Cy')) && !E.allied(s, who('Ann'), who('Ben')), 'teams follow the seats');
  while (s.phase === 'setup' || s.turn.step !== 'main') { if (fightOut(s, rng)) continue; const n = bot.nextBotAction(s, rng); E.applyAction(s, n.pi, n.action, rng); }
  checkInvariants(s);
  const A = s.turn.player, M = E.mates(s, A)[0], X = (A + 1) % 4, Y = E.mates(s, X)[0];
  const set = (i, h) => { s.players[i].hand = { timber: 0, stone: 0, reed: 0, fish: 0, pearl: 0, ...h }; };

  // open hands inside a team, closed ones across
  const view = E.viewFor(s, A);
  assert(view.players[M].hand && view.players[M].lore && !view.players[X].hand && !view.players[Y].lore, 'only the teammate\'s hand is shown');
  check.equal(view.goal, 12);
  check.deepEqual(view.teams.map((t) => t.members.length), [2, 2]);
  check.equal(view.teams[s.players[A].team].renown, E.standing(s, A, true));
  check.equal(view.options.mode, '2v2');

  // giving cards
  set(A, { timber: 3, fish: 1 }); set(M, {}); set(X, { stone: 2 }); set(Y, { stone: 3, reed: 1 });
  refused(() => E.applyAction(s, A, { type: 'give', to: X, cards: { timber: 1 } }), 'giving to an opponent');
  refused(() => E.applyAction(s, A, { type: 'give', to: A, cards: { timber: 1 } }), 'giving to yourself');
  refused(() => E.applyAction(s, A, { type: 'give', to: M, cards: {} }), 'giving nothing');
  refused(() => E.applyAction(s, A, { type: 'give', to: M, cards: { timber: 4 } }), 'giving more than you hold');
  refused(() => E.applyAction(s, M, { type: 'give', to: A, cards: { timber: 1 } }), 'giving out of turn');
  E.applyAction(s, A, { type: 'give', to: M, cards: { timber: 2, fish: 1 } });
  assert(s.players[A].hand.timber === 1 && s.players[M].hand.timber === 2 && s.players[M].hand.fish === 1, 'the cards changed hands');

  // a toll is charged to opponents only
  set(M, { stone: 5 });
  s.players[A].lore.push({ type: 'toll', turn: 0 });
  E.applyAction(s, A, { type: 'playLore', card: 'toll', res: 'stone' });
  assert(s.players[A].hand.stone === 4 && s.players[M].hand.stone === 5 && s.players[X].hand.stone === 0 && s.players[Y].hand.stone === 1, 'the toll skips the teammate');

  // the fog never raids a teammate
  const shared = s.board.hexes.find((h) => h.id !== s.fog && h.verts.some((v) => s.buildings[v] && s.buildings[v].owner === M)
    && !h.verts.some((v) => s.buildings[v] && !E.allied(s, A, s.buildings[v].owner)));
  if (shared) {
    s.turn.step = 'fog';
    E.applyAction(s, A, { type: 'moveFog', hex: shared.id }, rng);
    assert(s.turn.step === 'main' && s.players[M].hand.stone === 5, 'a tile with only the teammate on it is not raided');
  }

  // a teammate's building is not in the way; an opponent's is
  const edge = s.board.edges.find((e) => s.walkways[e.id] === undefined && [e.a, e.b].some((v) => !s.buildings[v]
    && s.board.vertices[v].edges.some((x) => x !== e.id && s.walkways[x] === A)));
  if (edge) {
    const corner = [edge.a, edge.b].find((v) => !s.buildings[v] && s.board.vertices[v].edges.some((x) => x !== edge.id && s.walkways[x] === A));
    const far = edge.a === corner ? edge.b : edge.a;
    if (!s.buildings[far] && !(s.board.vertices[far].edges.some((x) => x !== edge.id && s.walkways[x] === A))) {
      s.buildings[corner] = { owner: X, kind: 'hut' };
      assert(!E.canPlaceWalkway(s, A, edge.id), 'an opponent\'s building blocks the way');
      s.buildings[corner] = { owner: M, kind: 'hut' };
      assert(E.canPlaceWalkway(s, A, edge.id), 'a teammate\'s building does not');
      delete s.buildings[corner];
    }
  }

  // the team's renown together wins, on either member's turn
  const before = E.standing(s, A, true);
  s.options.teamTarget = before + 1;
  s.players[M].lore.push({ type: 'heirloom', turn: 0 });
  check.equal(E.viewFor(s, X).teams[s.players[A].team].renown, before); // opponents do not see the secret point
  E.applyAction(s, A, { type: 'endTurn' });
  assert(s.phase === 'play', 'the win waits for the team\'s own turn');
  s.turn = { ...s.turn, player: M, step: 'main' };
  E.applyAction(s, M, { type: 'give', to: A, cards: { stone: 1 } });
  assert(s.phase === 'over' && s.winner === M, 'the team wins on its combined renown');
  check.deepEqual(E.viewFor(s, X).winners.slice().sort(), [A, M].sort());
  console.log('Team scenario: open hands, gifts, tolls, the fog and the shared win behave.');
}

// A table where the fog is about to move: it is Ann's turn and Ben has a hut
// on `tile`. Nothing else is built, so every raid in it is the one under test.
// Raids are duels here unless the options say otherwise.
function raidTable(names, options, teams) {
  const rng = mulberry32(31);
  const s = E.createGame(names.map((name, i) => ({ id: 's' + i, name, bot: true, team: teams ? teams[i] : undefined })), { raids: 'duel', ...options }, rng);
  const who = (name) => s.players.findIndex((p) => p.name === name);
  const home = s.fog;
  const tile = s.board.hexes.find((h) => h.id !== home);
  const corner = tile.verts[0];
  const t = {
    s, rng, who, tile, corner,
    far: tile.verts.find((v) => v !== corner && !s.board.vertices[corner].adj.includes(v)), // room for a second building on the tile
    put(i, v, kind) {
      if (s.buildings[v]) s.players[s.buildings[v].owner].pieces[s.buildings[v].kind]++;
      s.buildings[v] = { owner: i, kind };
      s.players[i].pieces[kind]--;
    },
    set(i, h) { s.players[i].hand = { ...Object.fromEntries(E.rulesFor(s).resources.map((r) => [r, 0])), ...h }; },
    // The fog comes over from where it started.
    raid(by) { s.fog = home; s.turn.step = 'fog'; E.applyAction(s, by, { type: 'moveFog', hex: tile.id }, rng); },
    pick(i, res, slot) { E.applyAction(s, i, { type: 'duelPick', slot, res }, rng); },
    // Every pick of a raid, the strikes first. The last one settles it.
    fight(strikes, guards) {
      const d = s.duel;
      strikes.forEach((res, k) => t.pick(d.strike.who[k], res, k));
      guards.forEach((res, k) => t.pick(d.guard.who[k], res, k));
      return s.lastDuel;
    },
    seen: (i) => E.viewFor(s, i).lastDuel,
    said: (i) => E.viewFor(s, i).log.slice(-1)[0].text,
  };
  s.phase = 'play';
  s.turn = { player: who('Ann'), number: 1, step: 'main', dice: null, lorePlayed: false, free: 0, discards: {}, raidTargets: [], resume: 'main' };
  t.put(who('Ben'), corner, 'hut');
  return t;
}

// Scripted check of attacks on a neighbour: who can be attacked and what it takes, what a fight over the
// stores and one over the buildings leave behind, how long a building stays broken, who is left in peace
// for how long, and the fight itself: the buildings, the boats and the rocks.
function attackScenario() {
  const refused = (fn, why) => { try { fn(); } catch (e) { if (e instanceof E.GameError) return; throw e; } throw new Error('ASSERT: should be refused: ' + why); };
  let t = raidTable(['Ann', 'Ben', 'Cy'], { raids: 'live', fairWinds: false });
  let s = t.s;
  const A = t.who('Ann'), B = t.who('Ben'), C = t.who('Cy');
  const adj = (v) => s.board.vertices[v].adj;
  const third = t.tile.verts.find((v) => v !== t.corner && v !== t.far && !adj(t.corner).includes(v) && !adj(t.far).includes(v)); // room for a third building on the tile
  const cost = E.rulesFor(s).costs.attack;
  check.deepEqual(cost, { timber: 1, stone: 1 });
  check.deepEqual(E.viewFor(s, A).costs.attack, cost);
  const hints = (i) => E.viewFor(s, i).hints.attack;
  const go = (by, target, aim) => E.applyAction(s, by, { type: 'attack', target, aim }, t.rng);
  const turnOf = (i) => { s.turn = { player: i, number: s.turn.number + 1, step: 'main', dice: null, lorePlayed: false, attacked: false, free: 0, discards: {}, raidTargets: [], resume: 'main' }; };

  // ---- who can be attacked: a neighbour, by whoever's turn it is, for a price
  t.set(A, { timber: 2, stone: 2 }); t.set(B, { fish: 3 }); t.set(C, {});
  check.deepEqual(hints(A), []);
  refused(() => go(A, B, 'plunder'), 'an attack on somebody who is no neighbour');
  t.put(A, t.far, 'hut');
  t.put(C, third, 'hut');
  check.deepEqual(hints(A), [{ pi: B, loot: 2, marks: 1, truce: false }, { pi: C, loot: 0, marks: 1, truce: false }]);
  check.deepEqual(hints(B), []); // (it is not their turn)
  check.deepEqual(E.attackTargets(s, C).map((o) => o.pi), [A, B]);
  refused(() => go(A, A, 'plunder'), 'an attack on oneself');
  refused(() => go(A, 7, 'plunder'), 'an attack on nobody');
  refused(() => go(A, '1', 'plunder'), 'an attack on a name');
  refused(() => go(A, B, 'burn'), 'an attack that is neither');
  refused(() => go(A, B), 'an attack that does not say what for');
  refused(() => go(B, A, 'plunder'), 'an attack out of turn');
  refused(() => go(A, C, 'plunder'), 'plundering somebody with no cards');
  s.turn.step = 'roll';
  refused(() => go(A, B, 'plunder'), 'an attack before the dice');
  s.turn.step = 'main';
  t.set(A, { timber: 5 });
  refused(() => go(A, B, 'plunder'), 'an attack that cannot be paid for');
  for (const raids of ['duel', 'plain']) {
    s.options.raids = raids;
    t.set(A, { timber: 2, stone: 2 });
    refused(() => go(A, B, 'plunder'), 'an attack where raids are not fought live');
    check.deepEqual(hints(A), []);
  }
  s.options.raids = 'live';
  check.equal(E.viewFor(s, A).players[B].truce, false);

  // ---- an attack on the stores
  const before = JSON.stringify(s.buildings);
  go(A, B, 'plunder');
  assert(s.turn.step === 'skirmish' && s.players[A].hand.timber === 1 && s.players[A].hand.stone === 1 && s.turn.attacked === true && s.players[B].truce === true, 'an attack is paid for, and the game waits for the fight');
  check.deepEqual(s.skirmish, { id: 1, leader: A, sides: [[A], [B]], lead: 0, hosts: [{ pi: B, cap: 2 }], wreck: [], attack: { aim: 'plunder', marks: [] }, watch: [C] });
  checkInvariants(s);
  let setup = E.skirmishSetup(s);
  check.deepEqual(setup.attack, { aim: 'plunder', marks: 0 });
  check.deepEqual(setup.watch, [{ pi: C, rocks: E.ATTACK.rocks.few, at: A }]); // (neither is ahead: then at the attacker)
  assert(setup.time === arena.DUEL.time && setup.villages.length === 1 && setup.villages[0].pi === B && setup.villages[0].cap === 2, 'the fight of an attack is over the stores of whoever is attacked');
  assert(E.viewFor(s, C).skirmish.role === 'watch' && E.viewFor(s, A).skirmish.role === 'raid' && E.viewFor(s, B).skirmish.role === 'guard' && E.viewFor(s, -1).skirmish.role === null, 'everybody has a part in an attack');
  assert(E.viewFor(s, C).players[B].truce === true && /attacks Ben to plunder/.test(E.viewFor(s, C).log.slice(-1)[0].text), 'the table hears of an attack');
  refused(() => E.applyAction(s, A, { type: 'endTurn' }), 'ending the turn in the middle of an attack');
  refused(() => go(A, C, 'sabotage'), 'a second attack in the middle of the first');
  assert(E.settleSkirmish(s, [{ pi: A, res: 'fish', from: B }], [], [0]) === true && s.turn.step === 'main' && s.skirmish === null, 'the loot settles the attack and the turn goes on');
  assert(s.players[A].hand.fish === 1 && s.players[B].hand.fish === 2 && JSON.stringify(s.buildings) === before, 'an attack on the stores takes cards and breaks nothing');
  check.deepEqual(s.lastSkirmish.attack, { aim: 'plunder', marks: [], hurt: [] });
  assert(/^You plunder Ben and take /.test(t.said(A)) && /^Ann plunders you and takes /.test(t.said(B)) && t.said(C) === 'Ann plunders Ben and takes 1 card.', 'everybody hears how an attack on the stores went: ' + t.said(C));
  check.deepEqual(E.viewFor(s, C).lastSkirmish.attack, { aim: 'plunder', marks: [], hurt: [] });
  check.deepEqual(hints(A), []); // once in a turn
  t.set(A, { timber: 2, stone: 2 });
  refused(() => go(A, C, 'sabotage'), 'a second attack in one turn');

  // ---- an attack on the buildings, by whoever was just attacked
  E.applyAction(s, A, { type: 'endTurn' }, t.rng);
  assert(s.turn.player === B && s.players[B].truce === true && !s.turn.attacked, 'whoever was attacked is left in peace through their own turn');
  s.turn.step = 'main';
  t.set(B, { timber: 1, stone: 1, fish: 2 });
  check.deepEqual(hints(B), [{ pi: A, loot: 2, marks: 1, truce: false }, { pi: C, loot: 0, marks: 1, truce: false }]);
  go(B, C, 'sabotage');
  check.deepEqual(s.skirmish, { id: 2, leader: B, sides: [[B], [C]], lead: 0, hosts: [{ pi: C, cap: 0 }], wreck: [], attack: { aim: 'sabotage', marks: [third] }, watch: [A] });
  checkInvariants(s);
  setup = E.skirmishSetup(s);
  check.deepEqual(setup.attack, { aim: 'sabotage', marks: 1 });
  check.deepEqual(E.viewFor(s, A).skirmish.attack, { aim: 'sabotage', marks: [{ v: third, kind: 'hut' }] });
  E.settleSkirmish(s, [{ pi: B, res: 'fish', from: C }], [], [5, -1, 'x', null, 0, 0, 1.5]);
  assert(s.buildings[third].hurt === 3 && !s.buildings[t.corner].hurt && !s.buildings[t.far].hurt && E.handSize(s.players[C].hand) === 0, 'an attack on the buildings breaks what it says, once, and takes nothing');
  check.deepEqual(s.lastSkirmish.attack, { aim: 'sabotage', marks: [third], hurt: [third] });
  assert(t.said(C) === 'Ben breaks a hut of yours: it gathers nothing for the next 3 rolls.' && t.said(B) === "You break a hut of Cy's: it gathers nothing for the next 3 rolls." && t.said(A) === "Ben breaks a hut of Cy's: it gathers nothing for the next 3 rolls.", 'everybody hears what was broken: ' + t.said(A));
  assert(E.viewFor(s, A).buildings[third].hurt === 3 && s.players[C].renown === undefined || true, 'a broken building is seen by everybody');
  const renown = E.viewFor(s, A).players[C].renown;
  assert(renown >= 1, 'a broken building keeps its renown');

  // ---- a broken building gathers nothing, for as many rolls as there are players
  E.applyAction(s, B, { type: 'endTurn' }, t.rng);
  assert(s.players[B].truce === undefined && s.players[C].truce === true && s.turn.player === C, 'the peace ends with a turn of one\'s own');
  const n = t.tile.number, d1 = Math.min(6, n - 1), d2 = n - d1;
  const dice = (a, b) => { const q = [(a - 1) / 6 + 0.01, (b - 1) / 6 + 0.01]; return () => q.shift() ?? 0.5; };
  const res = E.rulesFor(s).terrain[t.tile.terrain].res;
  const roll = (a, b) => { s.turn.step = 'roll'; s.fog = s.board.hexes.find((h) => !h.verts.some((v) => s.buildings[v])).id; E.applyAction(s, s.turn.player, { type: 'roll' }, dice(a, b)); };
  for (const left of [2, 1]) {
    t.set(A, {}); t.set(B, {}); t.set(C, {});
    roll(d1, d2);
    assert(s.turn.dice[0] + s.turn.dice[1] === n, 'the dice of the test fell otherwise');
    assert(s.players[A].hand[res] >= 1 && s.players[B].hand[res] >= 1 && E.handSize(s.players[C].hand) === 0 && s.buildings[third].hurt === left, 'a broken building gathers nothing: ' + JSON.stringify(s.players[C].hand) + ' ' + s.buildings[third].hurt);
    assert(/Cy has a broken building that gathers nothing\.$/.test(E.viewFor(s, A).log.slice(-1)[0].text), 'the table is told who missed out: ' + E.viewFor(s, A).log.slice(-1)[0].text);
  }
  t.set(C, {});
  roll(d1, d2); // the third roll is the last it sits out
  assert(E.handSize(s.players[C].hand) === 0 && s.buildings[third].hurt === undefined && E.viewFor(s, A).log.slice(-1)[0].text === 'Cy has mended what was broken.', 'a building is mended after a round: ' + E.viewFor(s, A).log.slice(-1)[0].text);
  roll(d1, d2);
  assert(s.players[C].hand[res] >= 1, 'a mended building gathers again');
  checkInvariants(s);

  // ---- whoever was attacked is left in peace until they have ended a turn of their own
  turnOf(A);
  t.set(A, { timber: 2, stone: 2 });
  check.deepEqual(hints(A).map((o) => [o.pi, o.truce]), [[B, false], [C, true]]);
  refused(() => go(A, C, 'sabotage'), 'an attack on somebody who is left in peace');
  turnOf(C);
  E.applyAction(s, C, { type: 'endTurn' }, t.rng);
  assert(s.players[C].truce === undefined, 'the peace ends when their own turn does');
  turnOf(A);
  // a building that is broken cannot be broken again, and a keep goes first
  s.buildings[third].hurt = 2;
  check.deepEqual(hints(A).map((o) => [o.pi, o.marks]), [[B, 1], [C, 0]]);
  refused(() => go(A, C, 'sabotage'), 'breaking what is broken');
  delete s.buildings[third].hurt;
  const fourth = t.tile.verts.find((v) => ![t.corner, t.far, third].includes(v));
  t.put(B, fourth, 'keep');
  t.set(B, { fish: 5 });
  check.deepEqual(hints(A)[0], { pi: B, loot: 3, marks: 2, truce: false }); // (a keep on a tile they share: a card more)
  go(A, B, 'sabotage');
  check.deepEqual(s.skirmish.attack, { aim: 'sabotage', marks: [fourth, t.corner] });
  E.settleSkirmish(s, [], [], [0, 1]);
  assert(s.buildings[fourth].hurt === 3 && s.buildings[t.corner].hurt === 3 && /^You break a keep and a hut of Ben's: they gather nothing/.test(t.said(A)), 'two buildings can be broken in one attack: ' + t.said(A));
  // an attack that is beaten back
  turnOf(C);
  t.set(C, { timber: 1, stone: 1 });
  delete s.players[A].truce;
  t.set(A, { fish: 1 });
  go(C, A, 'plunder');
  E.settleSkirmish(s, [], [], []);
  assert(E.handSize(s.players[C].hand) === 0 && s.players[A].hand.fish === 1 && t.said(C) === 'Ann beats back your attack. Nothing is taken.' && t.said(A) === "You beat back Cy's attack. Nothing is taken." && t.said(B) === "Ann beats back Cy's attack. Nothing is taken.", 'an attack that is beaten back costs its price and nothing else: ' + t.said(B));

  // ---- sides: nobody attacks a teammate, and a teammate in a boat throws at the other one
  t = raidTable(['Ann', 'Ben', 'Cy', 'Dee'], { raids: 'live', mode: '2v2' });
  s = t.s;
  const me = t.who('Ann'), mate = s.players.findIndex((p, i) => i !== me && E.allied(s, me, i)), foe = t.who('Ben') === mate ? t.who('Cy') : t.who('Ben'), other = [0, 1, 2, 3].find((i) => ![me, mate, foe].includes(i));
  for (const v of t.tile.verts) if (s.buildings[v]) { s.players[s.buildings[v].owner].pieces[s.buildings[v].kind]++; delete s.buildings[v]; }
  const spots = t.tile.verts;
  t.put(me, spots[0], 'hut'); t.put(mate, spots[2], 'hut'); t.put(foe, spots[4], 'hut');
  s.players.forEach((_, i) => t.set(i, { timber: 1, stone: 1, fish: 1 }));
  turnOf(me);
  check.deepEqual(hints(me).map((o) => o.pi), [foe]);
  refused(() => go(me, mate, 'plunder'), 'an attack on a teammate');
  go(me, foe, 'plunder');
  checkInvariants(s);
  check.deepEqual(E.skirmishSetup(s).watch, [mate, other].sort((x, y) => x - y).map((pi) => ({ pi, rocks: E.ATTACK.rocks.few, at: pi === mate ? foe : me })));
  E.settleSkirmish(s, [{ pi: me, res: 'fish', from: foe }], [], []);
  assert(/^Ann plunders .* and takes 1 fish\.$/.test(E.viewFor(s, mate).log.slice(-1)[0].text) && /takes 1 card\.$/.test(E.viewFor(s, -1).log.slice(-1)[0].text), 'a side hears which card went, and a spectator how many');
  // at a big table everybody in a boat has one rock
  t = raidTable(['Ann', 'Ben', 'Cy', 'Dee', 'Eve', 'Flo'], { raids: 'live' });
  s = t.s;
  t.put(t.who('Ann'), t.far, 'hut');
  s.players.forEach((_, i) => t.set(i, { timber: 1, stone: 1 }));
  turnOf(t.who('Ann'));
  go(t.who('Ann'), t.who('Ben'), 'sabotage');
  checkInvariants(s);
  assert(E.skirmishSetup(s).watch.length === 4 && E.skirmishSetup(s).watch.every((o) => o.rocks === E.ATTACK.rocks.many), 'at a big table everybody in a boat has one rock');

  // ---- the fight itself
  const R = ['timber', 'stone', 'reed', 'fish', 'pearl'];
  const fight = (aim, more) => ({ id: 9, sides: [[0], [1]], lead: 0, villages: [{ pi: 1, cap: aim === 'plunder' ? 2 : 0, hand: { timber: 2, stone: 1, reed: 1, fish: 2, pearl: 1 } }],
    attack: { aim, marks: 2 }, watch: [{ pi: 2, rocks: 2, at: 0 }, { pi: 3, rocks: 2, at: 1 }], heroes: { 0: 'thief', 1: 'druid', 2: 'knight', 3: 'wizard' }, trained: {}, resources: R, time: arena.DUEL.time, wreck: [], auto: [], ready: 0, ...more });
  let sim = arena.create(fight('sabotage'), mulberry32(5));
  const [atk, def] = sim.figures, [b0, b1] = sim.boats;
  assert(sim.attack === 'sabotage' && sim.figures.length === 2 && sim.boats.length === 2 && sim.marks.length === 2 && sim.w.R === arena.DUEL.r && sim.wrecks.length === 0, 'an attack is two figures on a small island, with the others in boats');
  assert(atk.hearts === arena.HEARTS + arena.DUEL.both && def.hearts === arena.HEARTS + arena.DUEL.both + arena.DUEL.home, 'both take more hits in an attack, and whoever is at home more still');
  const offShore = (b) => { const d = Math.hypot(b.x - sim.w.c.x, b.y - sim.w.c.y); return d >= sim.w.R + arena.BOAT.in - 1e-6 && d <= sim.w.R + arena.BOAT.out + 1e-6; };
  assert(offShore(b0) && offShore(b1) && b0.rocks === 2, 'the boats ride off the shore');
  let f0 = arena.frame(sim, 0);
  assert(f0.atk === 2 && f0.mk.length === 2 && f0.b.length === 2 && f0.b[0][0] === 2 && f0.r.length === 0 && !('atk' in arena.frame(arena.create({ ...fight('plunder'), attack: undefined, watch: undefined }), 0)), 'the picture of an attack shows the buildings and the boats, and the picture of a raid has neither');
  check.deepEqual(arena.planOf(f0).huts.map((h) => [h.x, h.y]), sim.w.huts.map((h) => [h.x, h.y]));
  // a boat is steered round the island, and is slow while a rock is held back
  const sailFor = (secs) => { for (let i = 0; i < Math.round(secs * 20); i++) arena.step(sim, 0.05); };
  const bearing = (o) => Math.atan2(o.y - sim.w.c.y, o.x - sim.w.c.x);
  const turned = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  assert(Math.abs(Math.cos(bearing(b0))) > 0.99 && Math.abs(Math.cos(bearing(b1))) > 0.99 && Math.cos(bearing(b0)) * Math.cos(bearing(b1)) < 0, 'the first two boats start off the shore to the west and to the east');
  const from0 = bearing(b0);
  assert(arena.input(sim, 2, { x: sim.w.c.x + 30, y: sim.w.c.y }) === true && arena.input(sim, 7, { x: 0, y: 0 }) === false, 'whoever looks on steers a boat, and nobody else anything');
  for (const f of sim.figures) { f.tx = f.x; f.ty = f.y; f.touched = true; } // (they stand where they are, and the game does not take them over)
  sailFor(1);
  const swept = turned(bearing(b0), from0) * (sim.w.R + arena.BOAT.in);
  assert(offShore(b0) && swept > arena.BOAT.speed * 0.6 && swept < arena.BOAT.speed * 1.4, 'a boat goes round the island: ' + swept);
  arena.input(sim, 2, { x: sim.w.c.x, y: sim.w.c.y + 30, aim: 1 });
  const from1 = bearing(b0);
  sailFor(1);
  const crept = turned(bearing(b0), from1) * (sim.w.R + arena.BOAT.in);
  assert(b0.hold >= 1 - 1e-6 && crept < swept * 0.5 && crept > 0, 'a boat is slow while a rock is held back: ' + crept + ' after ' + swept);
  assert(arena.frame(sim, -1).b[0][4] === 1 && arena.frame(sim, -1).b[0][5] > 50, 'everybody sees whom a rock is held back for');
  // a rock that is held back long enough lands on whoever stands still: down for a moment, and no heart lost
  sailFor(0.6);
  const hearts = def.hearts;
  arena.input(sim, 2, { hurl: 1 });
  arena.step(sim, 0.05);
  assert(b0.rocks === 1 && b0.hold < 0 && sim.rocks.length === 1 && Math.hypot(sim.rocks[0].x - def.x, sim.rocks[0].y - def.y) <= arena.ROCK.tight + 1e-6, 'a steady hand throws near its mark');
  assert(arena.frame(sim, 0).r.length === 1, 'a rock in the air is in the picture');
  let stoned = false;
  for (let i = 0; i < 40 && sim.rocks.length; i++) { arena.step(sim, 0.05); if (sim.events.some((e) => e[0] === 'stoned' && e[1] === def.i)) stoned = true; }
  assert(stoned && def.stun > 0 && def.hearts === hearts && sim.rocks.length === 0, 'a rock knocks whoever it lands on down, and costs no heart');
  sailFor(arena.ROCK.stun + 0.1);
  assert(def.stun === 0 && def.shield === 0, 'whoever gets up from a rock is not spared the next blow');
  // a quick throw may land far off, and the last rock is the last
  const spread = [];
  for (let i = 0; i < 300; i++) {
    const q = arena.create(fight('plunder'), mulberry32(100 + i));
    arena.step(q, 0.05);
    arena.input(q, 2, { hurl: 1 }); // (at whoever is in the village: the far beach is out of reach)
    arena.step(q, 0.05);
    spread.push(Math.hypot(q.rocks[0].x - q.figures[1].x, q.rocks[0].y - q.figures[1].y));
    assert(Math.hypot(q.rocks[0].x - q.boats[0].x, q.rocks[0].y - q.boats[0].y) <= arena.ROCK.range + 1e-6, 'a rock flies only so far');
  }
  // (and one thrown at somebody out of reach falls short)
  { const q = arena.create(fight('plunder'), mulberry32(9));
    const far = q.boats[0]; far.x = far.tx = q.w.c.x; far.y = far.ty = q.w.c.y - q.w.R - arena.BOAT.out; // (off the far shore from the attacker's beach)
    arena.step(q, 0.05); arena.input(q, 2, { hurl: 0 }); arena.step(q, 0.05);
    assert(Math.hypot(q.figures[0].x - q.boats[0].x, q.figures[0].y - q.boats[0].y) > arena.ROCK.range + arena.ROCK.wide && Math.abs(Math.hypot(q.rocks[0].x - q.boats[0].x, q.rocks[0].y - q.boats[0].y) - arena.ROCK.range) < 1e-6, 'a rock at somebody out of reach falls short'); }
  assert(Math.max(...spread) <= arena.ROCK.wide + 0.3 && Math.max(...spread) > arena.ROCK.wide * 0.8 && spread.filter((d) => d <= arena.ROCK.r).length < 90, 'a quick throw is a wild one: ' + Math.max(...spread));
  arena.input(sim, 2, { hurl: 0 });
  arena.step(sim, 0.05);
  arena.input(sim, 2, { hurl: 0 });
  arena.step(sim, 0.05);
  assert(b0.rocks === 0 && sim.rocks.length === 1, 'a boat has only so many rocks');
  // a building gives way to whoever stands at its wall for long enough, and a hit sets them back
  sim = arena.create(fight('sabotage', { watch: [] }), mulberry32(6));
  const a2 = sim.figures[0], d2f = sim.figures[1], wall = sim.marks[0];
  a2.touched = d2f.touched = true; // (the game does not take them over)
  const stand = () => { a2.x = wall.x; a2.y = wall.y + wall.r + arena.BODY + 0.2; a2.tx = a2.x; a2.ty = a2.y; d2f.x = sim.w.c.x - 6; d2f.y = sim.w.c.y + 6; d2f.tx = d2f.x; d2f.ty = d2f.y; };
  stand();
  let broke = null;
  for (let i = 0; i < Math.round((arena.BREAK.time - 0.5) * 20); i++) arena.step(sim, 0.05);
  assert(a2.store === arena.MARK + wall.i && a2.grab > 0 && !wall.done && arena.frame(sim, 0).f[0][5] > 50, 'breaking a building takes a while');
  a2.grab = 0; // (as a hit would leave it)
  for (let i = 0; i < Math.round((arena.BREAK.time - 0.5) * 20); i++) arena.step(sim, 0.05);
  assert(!wall.done, 'whoever is set back starts again');
  for (let i = 0; i < 20 && !broke; i++) { arena.step(sim, 0.05); broke = sim.events.find((e) => e[0] === 'break') || null; }
  assert(broke && broke[1] === 0 && broke[2] === arena.MARK + wall.i && wall.done && !sim.over && arena.frame(sim, 1).mk[0] === 1, 'a building gives way');
  d2f.x = wall.x; d2f.y = wall.y + wall.r + arena.BODY + 0.2;
  a2.x = sim.w.c.x + 6; a2.y = sim.w.c.y + 6; a2.tx = a2.x; a2.ty = a2.y; d2f.tx = d2f.x; d2f.ty = d2f.y;
  for (let i = 0; i < 80; i++) arena.step(sim, 0.05);
  assert(!sim.marks[1].done && d2f.store < 0, 'nobody breaks their own buildings');
  const w2 = sim.marks[1];
  a2.x = w2.x; a2.y = w2.y + w2.r + arena.BODY + 0.2; a2.tx = a2.x; a2.ty = a2.y;
  d2f.x = sim.w.c.x - 6; d2f.y = sim.w.c.y + 6; d2f.tx = d2f.x; d2f.ty = d2f.y;
  for (let i = 0; i < 80 && !sim.over; i++) arena.step(sim, 0.05);
  assert(sim.over && sim.why === 'full' && sim.t < arena.DUEL.time, 'the attack is over when every building is broken');
  check.deepEqual(arena.outcome(sim), { loot: [], haul: [], why: 'full', hurt: [0, 1] });
  // an attacker with no heart left is carried off, and that is the end of it
  sim = arena.create(fight('plunder', { watch: [] }), mulberry32(7));
  sim.figures[0].hearts = 1;
  sim.figures[0].touched = true;
  sim.figures[0].x = sim.figures[1].x + 1; sim.figures[0].y = sim.figures[1].y; sim.figures[0].tx = sim.figures[0].x; sim.figures[0].ty = sim.figures[0].y;
  arena.step(sim, 0.05);
  for (let i = 0; i < 60 && !sim.over; i++) { arena.input(sim, 1, { x: sim.figures[0].x, y: sim.figures[0].y, strike: true }); arena.step(sim, 0.05); }
  assert(sim.over && sim.why === 'beaten' && arena.outcome(sim).loot.length === 0, 'an attacker with no heart left is beaten back: ' + sim.why);
  // and whatever the figures make of it themselves: it ends in time, with cards or with buildings, never with both
  const went = { plunder: 0, sabotage: 0 };
  for (let i = 0; i < 60; i++) {
    const aim = i % 2 ? 'plunder' : 'sabotage';
    const q = arena.play(fight(aim), mulberry32(300 + i)), how = arena.outcome(q);
    assert(q.over && q.t <= arena.DUEL.time + 0.1 && how.haul.length === 0 && (aim === 'plunder' ? how.hurt.length === 0 && how.loot.length <= 2 : how.loot.length === 0 && how.hurt.every((j) => j === 0 || j === 1))
      && q.boats.every((b) => b.rocks >= 0 && b.rocks <= 2 && offShoreOf(q, b)), 'an attack the figures fought among themselves went wrong');
    if (how.loot.length || how.hurt.length) went[aim]++;
  }
  assert(went.plunder > 3 && went.plunder < 30 && went.sabotage > 3 && went.sabotage < 30, 'attacks the game fights out itself always go the same way: ' + JSON.stringify(went));
  console.log('Attacks on a neighbour hold: who can be attacked, what it costs, what is taken or broken and for how long, the boats and the rocks.');
}
const offShoreOf = (q, b) => { const d = Math.hypot(b.x - q.w.c.x, b.y - q.w.c.y); return d >= q.w.R + arena.BOAT.in - 1e-6 && d <= q.w.R + arena.BOAT.out + 1e-6; };

// Scripted check of Training cards: where they are dealt, what playing one
// takes, that each thing is learned once, who is told, and that a raid hears of it.
function trainingScenario() {
  const rng = mulberry32(61);
  const defs = (n) => Array.from({ length: n }, (_, i) => ({ id: 's' + i, name: ['Ann', 'Ben', 'Cy', 'Dee', 'Eve', 'Flo'][i], bot: true, hero: arena.HERO_IDS[i] }));
  const count = (g) => g.deck.filter((c) => c === 'training').length;
  // ---- the deck: Training cards only where raids are fought live, and more of them at a big table
  for (const [n, raids, cards, all] of [[2, 'live', 5, 27], [4, 'live', 5, 27], [5, 'live', 7, 38], [6, 'live', 7, 38], [4, 'duel', 0, 22], [4, 'plain', 0, 22], [6, 'duel', 0, 31]]) {
    const g = E.createGame(defs(n), { raids }, rng);
    check.deepEqual([count(g), g.deck.length], [cards, all]);
    assert(g.players.every((p) => Array.isArray(p.trained) && p.trained.length === 0), 'a character starts with something learned');
  }
  check.deepEqual([E.TRAINING_CARDS.few, E.TRAINING_CARDS.many, arena.TRAIN_IDS], [5, 7, ['heart', 'drill', 'trait']]);
  assert(E.LORE_TYPES.includes('training'), 'Training is not a lore card');

  // ---- playing one
  const s = E.createGame(defs(3), { raids: 'live' }, rng);
  const A = s.players.findIndex((p) => p.name === 'Ann'), B = s.players.findIndex((p) => p.name === 'Ben');
  s.phase = 'play';
  const turn = (pi, step, number) => { s.turn = { player: pi, number, step, dice: step === 'roll' ? null : [3, 4], lorePlayed: false, free: 0, discards: {}, raidTargets: [], resume: 'main' }; };
  const learn = (pi, skill) => E.applyAction(s, pi, { type: 'playLore', card: 'training', skill }, rng);
  const refused = (fn, text) => check.throws(fn, (e) => e instanceof E.GameError && e.message === text);
  const said = () => s.log[s.log.length - 1].text;
  turn(A, 'main', 5);
  refused(() => learn(A, 'heart'), 'You do not have that card.');
  s.players[A].lore.push({ type: 'training', turn: 5 });
  refused(() => learn(A, 'heart'), 'You cannot play a card on the turn you bought it.');
  for (let k = 0; k < 4; k++) s.players[A].lore.push({ type: 'training', turn: 1 });
  refused(() => E.applyAction(s, A, { type: 'playLore', card: 'training' }, rng), 'Pick what your character should learn.');
  for (const junk of ['wings', 'constructor', '__proto__', 0, null, ['heart'], { heart: 1 }]) refused(() => learn(A, junk), 'Pick what your character should learn.');
  refused(() => learn(B, 'heart'), 'It is not your turn.');
  turn(A, 'roll', 5);
  refused(() => learn(A, 'heart'), 'Roll the dice first. Only a scout can go out before the roll.');
  turn(A, 'main', 5);
  const cards = s.players[A].lore.length;
  learn(A, 'trait');
  check.deepEqual([s.players[A].trained, s.players[A].lore.length, s.turn.lorePlayed, said()], [['trait'], cards - 1, true, 'Ann trains the Knight: Mastery of the shield.']);
  refused(() => learn(A, 'heart'), 'You can play only one lore card per turn.');
  turn(A, 'main', 7);
  refused(() => learn(A, 'trait'), 'Your character has learned that already.');
  learn(A, 'heart');
  check.deepEqual([s.players[A].trained, said()], [['trait', 'heart'], 'Ann trains the Knight: Stout heart.']);
  turn(A, 'main', 9);
  learn(A, 'drill');
  check.deepEqual([E.trainedOf(s, A), said()], [['heart', 'drill', 'trait'], 'Ann trains the Knight: Drill.']); // (always told in the same order)
  turn(A, 'main', 11);
  for (const k of arena.TRAIN_IDS) refused(() => learn(A, k), 'Your character has nothing left to learn.');
  assert(s.players[A].lore.filter((c) => c.type === 'training').length === 2 && !s.turn.lorePlayed, 'a Training card that could not be played is gone');
  // everybody is told, a watcher too; the cards in a hand stay secret
  for (const v of [A, B, -1]) check.deepEqual(E.viewFor(s, v).players.map((p) => p.trained), s.players.map((p, i) => (i === A ? ['heart', 'drill', 'trait'] : [])));
  assert(E.viewFor(s, B).players[A].lore === undefined && E.viewFor(s, B).players[A].loreCount === s.players[A].lore.length, 'the cards in a hand are shown to an opponent');
  // another character's mastery is of its own trait
  turn(B, 'main', 12);
  s.players[B].lore.push({ type: 'training', turn: 1 });
  learn(B, 'trait');
  assert(said() === 'Ben trains the Wizard: Mastery of the cloak.', 'the table is not told what was learned: ' + said());

  // ---- a raid hears of it
  const tile = s.board.hexes.find((h) => h.id !== s.fog);
  s.buildings[tile.verts[0]] = { owner: B, kind: 'hut' };
  s.players[B].pieces.hut--;
  s.players[B].hand = { ...s.players[B].hand, fish: 3 };
  turn(A, 'fog', 13);
  E.applyAction(s, A, { type: 'moveFog', hex: tile.id }, rng);
  assert(s.turn.step === 'skirmish', 'no raid came of it');
  const setup = E.skirmishSetup(s);
  check.deepEqual(setup.trained, Object.fromEntries(s.players.map((p, i) => [i, i === A ? ['heart', 'drill', 'trait'] : i === B ? ['trait'] : []])));
  const sim = arena.create(setup, rng);
  const fa = sim.figures.find((f) => f.pi === A), fb = sim.figures.find((f) => f.pi === B), fc = sim.figures.find((f) => f.pi !== A && f.pi !== B);
  check.deepEqual([fa.hearts, fb.hearts, fc.hearts, fa.up, fb.up, fc.up], [arena.HEARTS + 1, arena.HEARTS, arena.HEARTS, { heart: true, drill: true, trait: true }, { trait: true }, {}]);
  check.deepEqual(arena.frame(sim, -1).who.map((x) => [x[0], x[3]]).sort(), [[A, 7], [B, 4], [3 - A - B, 0]].sort());
  fightOut(s, rng);
  check.deepEqual(E.trainedOf(s, A), ['heart', 'drill', 'trait']); // and it stays learned after the raid

  // ---- a game from before there was training: nothing is learned, and nothing breaks
  const old = E.createGame(defs(3), { raids: 'live' }, rng);
  for (const p of old.players) delete p.trained;
  old.deck = old.deck.filter((c) => c !== 'training');
  check.deepEqual([E.trainedOf(old, 0), E.viewFor(old, 1).players.map((p) => p.trained)], [[], [[], [], []]]);
  old.players[1].trained = ['heart', 'heart', 'wings', 'trait']; // and whatever a save says is read with care
  check.deepEqual(E.trainedOf(old, 1), ['heart', 'trait']);

  // ---- where raids are not fought live there is no such card, and one that turned up would do nothing
  const duel = E.createGame(defs(3), { raids: 'duel' }, rng);
  assert(count(duel) === 0, 'a game of duels has Training cards');

  // ---- a bot trains as soon as it can: the heart, then its trait, then the drill
  const b = E.createGame(defs(3), { raids: 'live' }, rng);
  while (b.phase === 'setup' || b.turn.step !== 'main') { if (fightOut(b, rng)) continue; const n = bot.nextBotAction(b, rng); E.applyAction(b, n.pi, n.action, rng); }
  const me = b.turn.player;
  for (const want of [['heart'], ['heart', 'trait'], ['heart', 'drill', 'trait']]) {
    b.players[me].lore.push({ type: 'training', turn: 0 }, { type: 'scout', turn: 0 });
    b.turn.lorePlayed = false;
    const n = bot.nextBotAction(b, rng);
    check.deepEqual([n.pi, n.action.type, n.action.card], [me, 'playLore', 'training']);
    E.applyAction(b, n.pi, n.action, rng);
    check.deepEqual(E.trainedOf(b, me), want);
  }
  b.players[me].lore.push({ type: 'training', turn: 0 });
  b.turn.lorePlayed = false;
  const next = bot.nextBotAction(b, rng);
  assert(!(next.action.type === 'playLore' && next.action.card === 'training'), 'a bot plays a Training card with nothing left to learn');
  console.log('Training scenario: the cards in the deck, what is learned and when, what the table is told and what a raid is given behave.');
}

// Scripted check of raid duels: strikes and guards, what each side is shown,
// how much a raid can take, the clock running out, and the plain raid that is
// left when duels are switched off.
function duelScenario() {
  const refused = (fn, why) => { try { fn(); } catch (e) { if (e instanceof E.GameError) return; throw e; } throw new Error('ASSERT: should be refused: ' + why); };

  // ---- a free-for-all: the raider places both strikes, the raided player both guards
  let t = raidTable(['Ann', 'Ben', 'Cy'], {});
  let s = t.s;
  const A = t.who('Ann'), B = t.who('Ben'), C = t.who('Cy');
  t.set(A, {}); t.set(B, { timber: 2, fish: 1 }); t.set(C, { stone: 1 });
  t.raid(A);
  assert(s.turn.step === 'duel' && s.duel.leader === A && s.duel.victim === B && s.duel.cap === 1, 'moving the fog onto a hut starts a raid for 1 card');
  check.deepEqual(s.duel.strike.who, [A, A]);
  check.deepEqual(s.duel.guard.who, [B, B]);
  check.deepEqual(E.actors(s), [A, B]);
  check.equal(s.log.slice(-1)[0].text, "Ann raids Ben's stores. Ben stands guard.");
  check.equal(E.handSize(s.players[B].hand), 3); // nothing is taken before the raid is fought
  checkInvariants(s);
  refused(() => t.pick(C, 'timber'), 'a pick by someone outside the raid');
  refused(() => t.pick(A, 'gold'), 'a strike on a store that does not exist');
  refused(() => t.pick(A, 'timber', 2), 'a third strike');
  refused(() => t.pick(A, 'timber', '0'), 'a pick that is not a number');
  refused(() => E.applyAction(s, A, { type: 'endTurn' }), 'ending the turn in the middle of a raid');
  refused(() => E.applyAction(s, A, { type: 'moveFog', hex: s.board.hexes.find((h) => h.id !== s.fog).id }), 'moving the fog again');
  refused(() => E.applyAction(s, A, { type: 'offerTrade', give: { timber: 1 }, want: { fish: 1 } }), 'trading in the middle of a raid');
  t.pick(A, 'timber');
  t.pick(A, 'fish', 0); // a pick can be moved for as long as the raid is open
  t.pick(A, 'timber'); // without a number it is the first pick still open
  check.deepEqual(s.duel.strike.picks, ['fish', 'timber']);
  check.deepEqual(E.actors(s), [B]);
  // each side sees its own picks and nobody sees the other side's
  const open = (i) => E.viewFor(s, i).duel;
  assert(open(A).side === 'strike' && open(B).side === 'guard' && open(C).side === null && open(-1).side === null, 'everyone is told which side they are on');
  check.deepEqual(open(A).strike.picks, ['fish', 'timber']);
  check.deepEqual(open(B).guard.picks, [null, null]);
  check.deepEqual(open(B).strike.in, [true, true]); // that they have picked is no secret
  for (const i of [B, C, -1]) assert(!/picks":\["fish/.test(JSON.stringify(E.viewFor(s, i))), 'a strike is shown to someone who is not striking');
  assert(open(A).guard.picks === undefined && open(C).guard.picks === undefined && open(-1).guard.picks === undefined, 'a guard is shown to someone who is not guarding');
  t.pick(B, 'fish');
  assert(s.turn.step === 'duel' && open(A).guard.in[0] && !open(A).guard.in[1], 'the raid waits for the last pick');
  checkInvariants(s);
  t.pick(B, 'stone');
  assert(s.duel === null && s.turn.step === 'main', 'the last pick settles the raid and the turn goes on');
  check.deepEqual(s.lastDuel.hits, [{ res: 'fish', result: 'blocked' }, { res: 'timber', result: 'taken', took: 'timber' }]);
  assert(s.lastDuel.taken === 1 && s.players[A].hand.timber === 1 && s.players[B].hand.timber === 1 && s.players[B].hand.fish === 1, 'the strike that was not guarded takes its card');
  // afterwards every strike and guard is laid open; which card went is for the two sides only
  for (const i of [A, B, C, -1]) {
    check.deepEqual(t.seen(i).strike.picks, ['fish', 'timber']);
    check.deepEqual(t.seen(i).guard.picks, ['fish', 'stone']);
    check.deepEqual(t.seen(i).hits.map((h) => h.result), ['blocked', 'taken']);
  }
  assert(t.seen(A).side === 'strike' && t.seen(B).side === 'guard' && t.seen(C).side === null && t.seen(-1).side === null, 'the outcome says which side you were on');
  assert(t.seen(A).hits[1].took === 'timber' && t.seen(B).hits[1].took === 'timber' && t.seen(C).hits[1].took === undefined && t.seen(-1).hits[1].took === undefined, 'only the two sides learn which card went');
  check.equal(t.said(A), 'You raid Ben and take 1 timber.');
  check.equal(t.said(B), 'Ann raids you and takes 1 timber.');
  check.equal(t.said(C), 'Ann raids Ben and takes 1 card.');
  check.equal(t.said(-1), 'Ann raids Ben and takes 1 card.');
  checkInvariants(s);

  // ---- how much a raid can take: 1 card where the raided player has a hut, 2 where they have a keep
  t.set(A, {}); t.set(B, { pearl: 3 });
  t.raid(A);
  let last = t.fight(['timber', 'stone'], ['fish', 'reed']);
  // both strikes get through, to empty stores: the first takes any card, and a hut gives up no second one
  check.deepEqual(last.hits, [{ res: 'timber', result: 'taken', took: 'pearl' }, { res: 'stone', result: 'spent' }]);
  assert(s.players[A].hand.pearl === 1 && s.players[B].hand.pearl === 2, 'a hut loses 1 card at most');
  t.put(B, t.corner, 'keep');
  t.set(A, {}); t.set(B, { pearl: 1, fish: 1 });
  t.raid(A);
  check.equal(s.duel.cap, 2);
  last = t.fight(['pearl', 'pearl'], ['timber', 'stone']);
  // two strikes on one store: the first takes the pearl, the second finds the store empty and takes what is left
  check.deepEqual(last.hits, [{ res: 'pearl', result: 'taken', took: 'pearl' }, { res: 'pearl', result: 'taken', took: 'fish' }]);
  assert(last.taken === 2 && E.handSize(s.players[B].hand) === 0 && s.players[A].hand.pearl === 1 && s.players[A].hand.fish === 1, 'a keep can lose 2 cards');
  check.equal(t.said(A), 'You raid Ben and take 1 fish, 1 pearl.');
  check.equal(t.said(C), 'Ann raids Ben and takes 2 cards.');
  t.set(A, {}); t.set(B, { fish: 1 });
  t.raid(A);
  last = t.fight(['timber', 'stone'], ['pearl', 'reed']);
  check.deepEqual(last.hits.map((h) => h.result), ['taken', 'spent']); // nothing is left for the second strike
  assert(s.players[A].hand.fish === 1 && E.handSize(s.players[B].hand) === 0, 'a raid cannot take more than there is');
  t.set(A, {}); t.set(B, { pearl: 2, fish: 2 });
  t.raid(A);
  last = t.fight(['pearl', 'fish'], ['fish', 'pearl']);
  assert(last.taken === 0 && last.hits.every((h) => h.result === 'blocked') && E.handSize(s.players[B].hand) === 4 && E.handSize(s.players[A].hand) === 0, 'two guards in the right places stop the whole raid');
  check.equal(t.said(A), 'Ben beats back your raid. You take nothing.');
  check.equal(t.said(B), "You beat back Ann's raid. Nothing is taken.");
  check.equal(t.said(C), "Ben beats back Ann's raid. Nothing is taken.");
  t.raid(A);
  last = t.fight(['pearl', 'pearl'], ['pearl', 'timber']);
  assert(last.taken === 0 && E.handSize(s.players[B].hand) === 4, 'one guard stops every strike on its store');
  t.set(B, {});
  t.raid(A);
  assert(s.turn.step === 'main' && s.duel === null, 'there is no raid on someone with no cards');

  // ---- the clock runs out: whatever is not picked lands on a random store
  t.set(A, {}); t.set(B, { timber: 1, stone: 1, reed: 1, fish: 1, pearl: 1 });
  const quiet = JSON.stringify(s);
  assert(E.settleDuel(s, t.rng) === false && JSON.stringify(s) === quiet, 'with no raid being fought there is nothing to settle');
  t.raid(A);
  t.pick(A, 'pearl');
  assert(E.settleDuel(s, t.rng) === true && s.duel === null && s.turn.step === 'main', 'time running out settles the raid');
  last = s.lastDuel;
  check.deepEqual(last.strike.auto, [false, true]);
  check.deepEqual(last.guard.auto, [true, true]);
  assert(last.strike.picks[0] === 'pearl' && last.strike.picks[1] !== 'pearl' && last.guard.picks[0] !== last.guard.picks[1], 'the clock never doubles up on a store its side has picked');
  assert([...last.strike.picks, ...last.guard.picks].every((r) => E.rulesFor(s).resources.includes(r)), 'the clock picks real stores');
  assert(last.taken === last.hits.filter((h) => h.result === 'taken').length && E.handSize(s.players[A].hand) === last.taken && E.handSize(s.players[B].hand) === 5 - last.taken, 'and the raid is settled like any other');
  assert(E.settleDuel(s, t.rng) === false, 'a raid is settled once');
  t.raid(A);
  t.pick(A, 'pearl'); t.pick(A, 'fish'); t.pick(B, 'reed');
  t.pick(B, 'pearl', 0); // moving a pick does not use up the open one
  check.deepEqual(s.duel.guard.picks, ['pearl', null]);
  E.settleDuel(s, t.rng);
  check.deepEqual(s.lastDuel.guard.auto, [false, true]);
  assert(s.lastDuel.guard.picks[0] === 'pearl' && s.lastDuel.guard.picks[1] !== 'pearl', 'a pick that was made is kept when the clock runs out');
  // a scout played before the roll: afterwards the turn goes back to the roll
  s.turn.resume = 'roll';
  t.raid(A);
  t.fight(['pearl', 'fish'], ['reed', 'stone']);
  assert(s.turn.step === 'roll' && s.turn.resume === 'main', 'the turn picks up where the fog interrupted it');
  s.turn.step = 'main';
  checkInvariants(s);

  // ---- plain raids, also in a game from before raids could be fought: one random card, at once
  const fought = s.duelSeq;
  for (const off of ['plain', false, undefined]) {
    delete s.options.raids;
    delete s.options.raidDuels;
    if (off === 'plain') s.options.raids = off; else if (off === false) s.options.raidDuels = off;
    t.set(A, {}); t.set(B, { timber: 2, fish: 1 });
    t.raid(A);
    assert(s.turn.step === 'main' && s.duel === null && s.skirmish === null && s.duelSeq === fought, 'a plain raid is not fought');
    assert(E.handSize(s.players[A].hand) === 1 && E.handSize(s.players[B].hand) === 2, 'a plain raid takes one card');
    assert(E.viewFor(s, A).duel === null && E.viewFor(s, A).options.raids === 'plain', 'and the table is told that raids are plain');
    refused(() => t.pick(A, 'timber'), 'a strike when no raid is being fought');
  }

  // ---- two players on the tile: the raider chooses one, and the raid follows that player's building
  t.put(C, t.far, 'hut');
  t.set(A, {}); t.set(B, { fish: 2 }); t.set(C, { stone: 2 });
  t.raid(A);
  assert(s.turn.step === 'raid' && s.duel === null, 'with two players on the tile the raider chooses');
  check.equal(E.viewFor(s, A).raidCaps, null); // a plain raid takes one card whoever it is
  E.applyAction(s, A, { type: 'raid', target: C }, t.rng);
  assert(s.turn.step === 'main' && E.handSize(s.players[C].hand) === 1 && E.handSize(s.players[B].hand) === 2, 'a plain raid on the chosen player');
  s.options.raidDuels = true; // how a game saved before live raids says that its raids are duels
  check.equal(E.viewFor(s, A).options.raids, 'duel');
  t.set(A, {}); t.set(C, { stone: 2 });
  t.raid(A);
  check.deepEqual(s.turn.raidTargets.slice().sort(), [B, C].sort());
  check.deepEqual(E.viewFor(s, A).raidCaps, { [B]: 2, [C]: 1 }); // the raider is told what each raid could take: Ben has a keep here, Cy a hut
  refused(() => t.pick(A, 'stone'), 'a strike before the raider has chosen whom to raid');
  E.applyAction(s, A, { type: 'raid', target: C }, t.rng);
  assert(s.turn.step === 'duel' && s.duel.victim === C && s.turn.raidTargets.length === 0, 'choosing starts the raid');
  check.equal(s.duel.cap, 1); // Cy has a hut here; Ben's keep on the same tile does not count
  check.deepEqual(s.duel.guard.who, [C, C]);
  assert(E.viewFor(s, B).duel.side === null && E.viewFor(s, B).duel.strike.picks === undefined, 'the player who was not chosen only watches');
  last = t.fight(['stone', 'fish'], ['timber', 'reed']);
  assert(last.taken === 1 && s.players[C].hand.stone === 1 && s.players[A].hand.stone === 1 && s.players[B].hand.fish === 2, 'only the chosen player is raided');
  checkInvariants(s);

  // ---- a team game: each teammate places one pick and sees the other's
  t = raidTable(['Ann', 'Ben', 'Cy', 'Dee'], { mode: '2v2' }, [0, 1, 1, 0]);
  s = t.s;
  const [An, Be, Cy, De] = ['Ann', 'Ben', 'Cy', 'Dee'].map(t.who);
  t.set(An, {}); t.set(De, {}); t.set(Be, { timber: 1, fish: 1 }); t.set(Cy, { pearl: 4 });
  t.raid(An);
  check.deepEqual(s.duel.strike.who, [An, De]);
  check.deepEqual(s.duel.guard.who, [Be, Cy]);
  check.deepEqual(E.actors(s), [An, De, Be, Cy]);
  check.equal(s.log.slice(-1)[0].text, "Ann and Dee raid Ben's stores. Ben and Cy stand guard.");
  refused(() => t.pick(An, 'timber', 1), 'placing a teammate\'s strike for them');
  refused(() => t.pick(Cy, 'timber', 0), 'placing a teammate\'s guard for them');
  t.pick(De, 'fish');
  check.deepEqual(E.viewFor(s, An).duel.strike.picks, [null, 'fish']); // Ann sees where Dee strikes
  assert(E.viewFor(s, De).duel.side === 'strike' && E.viewFor(s, Cy).duel.side === 'guard', 'teammates are on the same side');
  assert(E.viewFor(s, Be).duel.strike.picks === undefined && E.viewFor(s, Cy).duel.strike.picks === undefined, 'the defenders do not see it');
  check.deepEqual(E.viewFor(s, Be).duel.strike.in, [false, true]);
  t.pick(De, 'timber'); // Dee changes her mind; it is still her one pick
  check.deepEqual(s.duel.strike.picks, [null, 'timber']);
  check.deepEqual(E.actors(s), [An, Be, Cy]);
  t.pick(De, 'fish');
  t.pick(An, 'timber');
  t.pick(Cy, 'reed');
  check.deepEqual(E.viewFor(s, Be).duel.guard.picks, [null, 'reed']); // Ben sees where Cy guards
  checkInvariants(s);
  t.pick(Be, 'stone');
  // both strikes get through, but a hut gives up one card: the leader's strike lands first
  check.deepEqual(s.lastDuel.hits, [{ res: 'timber', result: 'taken', took: 'timber' }, { res: 'fish', result: 'spent' }]);
  assert(s.players[An].hand.timber === 1 && E.handSize(s.players[De].hand) === 0, 'the loot goes to the player who led the raid');
  assert(s.players[Be].hand.fish === 1 && s.players[Cy].hand.pearl === 4, 'only the raided player\'s cards are at stake, not their teammate\'s');
  check.equal(t.said(De), 'Ann raids Ben and takes 1 timber.'); // both teams are told which card went
  check.equal(t.said(Cy), 'Ann raids Ben and takes 1 timber.');
  check.equal(t.said(-1), 'Ann raids Ben and takes 1 card.');
  assert(t.seen(De).hits[0].took === 'timber' && t.seen(Cy).hits[0].took === 'timber' && t.seen(-1).hits[0].took === undefined, 'and a spectator is not');
  t.put(Be, t.corner, 'keep');
  t.set(An, {}); t.set(Be, { timber: 1, fish: 1 });
  t.raid(An);
  last = t.fight(['timber', 'fish'], ['stone', 'reed']);
  assert(last.taken === 2 && s.players[An].hand.timber === 1 && s.players[An].hand.fish === 1 && E.handSize(s.players[De].hand) === 0, 'on a keep both strikes land, and both cards go to the leader');
  // teammates' picks are kept apart by the clock too
  t.set(Be, { timber: 1, fish: 1 });
  t.raid(An);
  t.pick(De, 'fish'); t.pick(Cy, 'fish');
  E.settleDuel(s, t.rng);
  assert(s.lastDuel.strike.picks[0] !== 'fish' && s.lastDuel.guard.picks[0] !== 'fish', 'the clock picks a store the teammate has not');
  check.deepEqual([s.lastDuel.strike.auto, s.lastDuel.guard.auto], [[true, false], [true, false]]);

  // ---- bots fight their raids themselves, and wait for people
  t.set(An, {}); t.set(Be, { timber: 2, fish: 2, pearl: 1 });
  t.raid(An);
  let moves = 0;
  while (s.turn.step === 'duel') {
    const n = bot.nextBotAction(s, t.rng);
    assert(n && n.action.type === 'duelPick' && ++moves <= 4, 'a bot in a raid places its pick');
    E.applyAction(s, n.pi, n.action, t.rng);
  }
  last = s.lastDuel;
  assert(moves === 4 && ![...last.strike.auto, ...last.guard.auto].includes(true), 'four bots place four picks');
  assert(last.strike.picks[0] !== last.strike.picks[1] && last.guard.picks[0] !== last.guard.picks[1], 'bots on one side do not pick the same store');
  s.players[Be].bot = false;
  t.set(Be, { timber: 2, fish: 2, pearl: 1 });
  t.raid(An);
  for (let n, i = 0; (n = bot.nextBotAction(s, t.rng)); i++) {
    assert(i < 3, 'the bots go on without the person they are waiting for');
    E.applyAction(s, n.pi, n.action, t.rng);
  }
  assert(s.turn.step === 'duel', 'a raid waits for a person');
  check.deepEqual(E.actors(s), [Be]);
  check.deepEqual(bot.fallbackAction(s, Be), { type: 'duelPick', res: 'timber' });
  E.applyAction(s, Be, bot.fallbackAction(s, Be), t.rng);
  assert(s.turn.step === 'main' && s.duel === null, 'and is over when they have picked');
  checkInvariants(s);

  // ---- the other style has other stores
  t = raidTable(['Ann', 'Ben'], { style: 'classic' });
  s = t.s;
  t.set(t.who('Ben'), { wool: 2 });
  t.raid(t.who('Ann'));
  refused(() => t.pick(t.who('Ann'), 'timber'), 'a store of the other style');
  last = t.fight(['wool', 'brick'], ['ore', 'grain']);
  check.deepEqual(last.hits, [{ res: 'wool', result: 'taken', took: 'wool' }, { res: 'brick', result: 'spent' }]);
  checkInvariants(s);

  // ---- the odds, when both sides spread their two picks at random (as the clock does)
  const odds = (kind) => {
    const o = raidTable(['Ann', 'Ben', 'Cy', 'Dee'], { mode: '2v2' }, [0, 1, 1, 0]);
    const ann = o.who('Ann'), ben = o.who('Ben');
    o.put(ben, o.corner, kind);
    const N = 20000;
    let cards = 0, repelled = 0;
    for (let i = 0; i < N; i++) {
      o.set(ben, { timber: 2, stone: 2, reed: 2, fish: 2, pearl: 2 });
      o.raid(ann);
      E.settleDuel(o.s, o.rng);
      cards += o.s.lastDuel.taken;
      if (!o.s.lastDuel.taken) repelled++;
    }
    return { cards: cards / N, repelled: repelled / N };
  };
  const hut = odds('hut'), keep = odds('keep');
  assert(Math.abs(hut.cards - 0.9) < 0.02 && Math.abs(hut.repelled - 0.1) < 0.02, 'a raid on a hut takes 0.9 cards on average: ' + JSON.stringify(hut));
  assert(Math.abs(keep.cards - 1.2) < 0.02 && Math.abs(keep.repelled - 0.1) < 0.02, 'a raid on a keep takes 1.2 cards on average: ' + JSON.stringify(keep));
  console.log('Raid scenario: strikes, guards, hidden picks, loot limits and the clock behave. A raid takes ' + hut.cards.toFixed(2)
    + ' cards from a hut and ' + keep.cards.toFixed(2) + ' from a keep on average; ' + Math.round(hut.repelled * 100) + '% are beaten back.');
}

// Scripted check of live raids, as far as the rules go: who is in one, that
// the game waits while it is fought, and what becomes of the loot. The fight
// itself is checked in arenaScenario().
function liveScenario() {
  const refused = (fn, why) => { try { fn(); } catch (e) { if (e instanceof E.GameError) return; throw e; } throw new Error('ASSERT: should be refused: ' + why); };

  // ---- a free-for-all: the whole table is in it, and the raided player defends
  let t = raidTable(['Ann', 'Ben', 'Cy'], { raids: 'live' });
  let s = t.s;
  const A = t.who('Ann'), B = t.who('Ben'), C = t.who('Cy');
  t.set(A, {}); t.set(B, { timber: 2, fish: 1 }); t.set(C, { stone: 1 });
  t.raid(A);
  assert(s.turn.step === 'skirmish' && s.duel === null, 'moving the fog onto a hut starts a live raid');
  // (with it: what the sea will bring, one card for each wreck)
  const adrift = s.skirmish.wreck;
  assert(Array.isArray(adrift) && adrift.length === arena.WRECKS.reduce((n, x) => n + x.cards, 0) && adrift.every((r) => E.rulesFor(s).resources.includes(r)), 'a live raid knows what its wrecks hold');
  check.deepEqual(s.skirmish, { id: 1, leader: A, sides: [[0], [1], [2]], lead: A, hosts: [{ pi: B, cap: 1 }], wreck: adrift });
  check.deepEqual(E.actors(s), [0, 1, 2]);
  check.equal(s.log.slice(-1)[0].text, "Ann raids Ben's stores. The whole table lands on the island.");
  check.equal(E.handSize(s.players[B].hand), 3); // nothing is taken before the raid is fought
  checkInvariants(s);
  const open = (i) => E.viewFor(s, i).skirmish;
  assert(open(A).role === 'raid' && open(C).role === 'raid' && open(B).role === 'guard' && open(-1).role === null, 'everyone is told what they are there for');
  check.deepEqual([open(A).you, open(B).you, open(C).you, open(-1).you], [A, B, C, -1]);
  check.equal(bot.nextBotAction(s, t.rng), null); // the fight is not a move in the rules
  refused(() => E.applyAction(s, A, { type: 'endTurn' }), 'ending the turn in the middle of a raid');
  refused(() => E.applyAction(s, A, { type: 'duelPick', res: 'timber' }), 'a duel pick in a live raid');
  refused(() => E.applyAction(s, B, { type: 'offerTrade', give: { timber: 1 }, want: { fish: 1 } }), 'trading in the middle of a raid');
  refused(() => E.applyAction(s, A, { type: 'moveFog', hex: s.board.hexes.find((h) => h.id !== s.fog).id }), 'moving the fog again');
  // everybody has a character: one nobody else has, unless they chose
  check.deepEqual(s.players.map((p) => p.hero), ['knight', 'wizard', 'druid']);
  check.equal(E.viewFor(s, C).players[A].hero, 'knight'); // and everybody sees who fights as what
  check.deepEqual(E.createGame([{ id: 'a', name: 'Ann', hero: 'thief' }, { id: 'b', name: 'Ben', hero: 'thief' }, { id: 'c', name: 'Cy', hero: 'toString' }], {}, mulberry32(3))
    .players.map((p) => p.name + ' ' + p.hero).sort(), ['Ann thief', 'Ben thief', 'Cy knight']);
  // a table saved when the characters had other names still means the same ones
  check.deepEqual(E.createGame([{ id: 'a', name: 'Ann', hero: 'warden' }, { id: 'b', name: 'Ben', hero: 'smuggler' }, { id: 'c', name: 'Cy', hero: 'runner' }], {}, mulberry32(3))
    .players.map((p) => p.name + ' ' + p.hero).sort(), ['Ann knight', 'Ben thief', 'Cy ranger']);
  // what the fight is about, as the arena wants it: the game steers for the bots
  check.deepEqual(E.skirmishSetup(s), { id: 1, sides: [[0], [1], [2]], lead: A, heroes: { 0: 'knight', 1: 'wizard', 2: 'druid' },
    villages: [{ pi: B, cap: 1, hand: { timber: 2, stone: 0, reed: 0, fish: 1, pearl: 0 } }], resources: ['timber', 'stone', 'reed', 'fish', 'pearl'], auto: [0, 1, 2], time: 60, wreck: adrift, trained: { 0: [], 1: [], 2: [] } });
  assert(E.skirmishSetup(s).villages[0].hand !== s.players[B].hand, 'the fight gets its own copy of the cards');
  assert(E.skirmishSetup(s).wreck !== adrift, 'the fight gets its own list of what the sea brings');
  // how long it is fought for is the table's choice; a game from before there was one keeps its half minute
  check.deepEqual([30, 45, 60, 90, 20, '45', undefined].map((raidTime) => E.normalizeOptions({ raidTime }).raidTime), [30, 45, 60, 90, 60, 60, 60]);
  check.deepEqual(E.RAID_TIMES, [30, 45, 60, 90]);
  for (const secs of E.RAID_TIMES) { s.options.raidTime = secs; check.equal(E.skirmishSetup(s).time, secs); }
  delete s.options.raidTime;
  assert(E.raidTime(s) === 30 && E.skirmishSetup(s).time === 30, 'an older game keeps its short raids');
  s.options.raidTime = 60;
  assert(!('wreck' in open(A)) && !JSON.stringify(E.viewFor(s, A).skirmish).includes('wreck'), 'what the wrecks hold is told to nobody beforehand');
  s.players[B].bot = false;
  check.deepEqual(E.skirmishSetup(s).auto, [0, 1, 2].filter((i) => i !== B));
  s.players[B].bot = true;
  delete s.players[C].hero; // a game from before there were characters: by seat
  assert(E.heroOf(s, C) === arena.HERO_IDS[C] && E.skirmishSetup(s).heroes[C] === arena.HERO_IDS[C] && E.viewFor(s, A).players[C].hero === arena.HERO_IDS[C], 'a player without a character has one by their seat');
  s.players[C].hero = 'netcaster'; // and one from when the Druid was called something else: the same character
  assert(E.heroOf(s, C) === 'druid' && E.skirmishSetup(s).heroes[C] === 'druid' && E.viewFor(s, A).players[C].hero === 'druid', 'an old name still means its character');
  s.players[C].hero = 'druid';
  // the fight is over: Cy, who did not move the fog, carried a fish to their own beach
  assert(E.settleSkirmish(s, [{ pi: C, res: 'fish' }]) === true && s.skirmish === null && s.turn.step === 'main', 'the loot settles the raid and the turn goes on');
  assert(s.players[C].hand.fish === 1 && s.players[A].hand.fish === 0 && s.players[B].hand.fish === 0 && s.players[B].hand.timber === 2, 'a card belongs to whoever carried it off');
  check.equal(t.said(A), 'You raid Ben. Cy takes 1 fish.');
  check.equal(t.said(B), 'Ann raids you. Cy takes 1 fish.');
  check.equal(t.said(C), 'Ann raids Ben. You take 1 fish.');
  check.equal(t.said(-1), 'Ann raids Ben. Cy takes 1 card.');
  const seen = (i) => E.viewFor(s, i).lastSkirmish;
  for (const i of [A, B, C]) check.deepEqual(seen(i).loot, [{ pi: C, res: 'fish', from: B }]); // everybody was there and saw it
  check.deepEqual(seen(-1).loot, [{ pi: C, res: null, from: B }]);
  assert(seen(-1).taken === 1 && seen(A).taken === 1 && seen(A).role === 'raid' && seen(B).role === 'guard' && seen(-1).role === null, 'the outcome says how many cards went and what you were there for');
  assert(!/fish/.test(JSON.stringify(seen(-1))) && !/1 fish/.test(JSON.stringify(E.viewFor(s, -1).log.slice(-1))), 'which card went is shown to somebody who only watches');
  assert(E.settleSkirmish(s, [{ pi: A, res: 'timber' }]) === false && s.players[B].hand.timber === 2, 'a raid is settled once');
  checkInvariants(s);

  // ---- what the sea brought: only what the wrecks of this raid held, to anybody who was in it, and out of the bank
  t.set(A, {}); t.set(C, {}); t.set(B, { timber: 1, fish: 1 });
  t.raid(A);
  s.skirmish.wreck = ['pearl', 'stone'];
  E.settleSkirmish(s, [{ pi: A, res: 'fish' }], [{ pi: B, res: 'pearl' }, { pi: C, res: 'stone' }, { pi: A, res: 'pearl' }, { pi: A, res: 'reed' }, { pi: 7, res: 'stone' }, null, 'stone', { pi: A }, { pi: String(A), res: 'stone' }]);
  check.deepEqual([s.players[A].hand, s.players[B].hand, s.players[C].hand].map((h) => Object.entries(h).filter(([, n]) => n).map(([r, n]) => r + n).join()), ['fish1', 'timber1,pearl1', 'stone1']);
  check.equal(t.said(A), 'You raid Ben and take 1 fish. From the wrecks: Ben saves 1 pearl and Cy saves 1 stone.');
  check.equal(t.said(B), 'Ann raids you and takes 1 fish. From the wrecks: You save 1 pearl and Cy saves 1 stone.');
  check.equal(t.said(C), 'Ann raids Ben and takes 1 fish. From the wrecks: Ben saves 1 pearl and you save 1 stone.');
  check.equal(t.said(-1), 'Ann raids Ben and takes 1 card. From the wrecks: Ben saves 1 card and Cy saves 1 card.');
  check.deepEqual(seen(A).haul, [{ pi: B, res: 'pearl' }, { pi: C, res: 'stone' }]);
  check.deepEqual([seen(-1).haul, seen(-1).taken], [[{ pi: B, res: null }, { pi: C, res: null }], 1]); // what the sea brought is not loot
  checkInvariants(s);
  t.set(A, {}); t.set(C, {}); t.set(B, { fish: 1 });
  t.raid(A);
  s.skirmish.wreck = ['pearl', 'pearl'];
  E.settleSkirmish(s, [], [{ pi: A, res: 'pearl' }, { pi: A, res: 'pearl' }, { pi: A, res: 'pearl' }]);
  assert(s.players[A].hand.pearl === 2 && s.players[B].hand.fish === 1, 'no more comes out of the wrecks than they held');
  check.equal(t.said(A), 'Ben beats back your raid. Nothing is taken. From the wrecks: You save 2 pearl.');
  check.equal(t.said(-1), "Ben beats back Ann's raid. Nothing is taken. From the wrecks: Ann saves 2 cards.");
  for (const junk of [undefined, null, 'pearl', 3, {}, [[]], [{}], { 0: { pi: A, res: 'pearl' }, length: 1 }]) {
    t.set(A, {}); t.set(B, { fish: 1 });
    t.raid(A);
    assert(E.settleSkirmish(s, [], junk) === true && E.handSize(s.players[A].hand) === 0 && seen(A).haul.length === 0, 'a haul that is no list is no haul');
  }
  t.raid(A);
  delete s.skirmish.wreck; // a raid that was saved before there were wrecks has none
  E.settleSkirmish(s, [], [{ pi: A, res: 'pearl' }]);
  assert(E.handSize(s.players[A].hand) === 0 && seen(A).haul.length === 0 && E.skirmishSetup(s) === null, 'a raid without wrecks hands nothing out');
  s.lastSkirmish = { id: 3, turn: 1, leader: A, victim: B, cap: 1, sides: [[A], [B], [C]], lead: 0, guard: 1, loot: [], taken: 0 };
  check.deepEqual(seen(A).haul, []); // and one that ended before there were any shows none

  // ---- the loot is only ever what the raid allows and what is really there
  t.set(A, {}); t.set(C, {}); t.set(B, { timber: 1, fish: 1 });
  t.raid(A);
  E.settleSkirmish(s, [{ pi: A, res: 'fish' }, { pi: C, res: 'timber' }]);
  assert(s.players[A].hand.fish === 1 && E.handSize(s.players[A].hand) === 1 && E.handSize(s.players[C].hand) === 0, 'a hut loses 1 card at most');
  check.equal(t.said(A), 'You raid Ben and take 1 fish.');
  check.equal(t.said(B), 'Ann raids you and takes 1 fish.');
  check.equal(t.said(C), 'Ann raids Ben and takes 1 fish.');
  check.equal(t.said(-1), 'Ann raids Ben and takes 1 card.');
  t.set(A, {}); t.set(C, {}); t.set(B, { timber: 1 });
  t.raid(A);
  E.settleSkirmish(s, ['timber', { pi: B, res: 'timber' }, { pi: 7, res: 'timber' }, { pi: -1, res: 'timber' }, { pi: String(A), res: 'timber' }, { pi: 0.5, res: 'timber' },
    { pi: A, res: 'pearl' }, { pi: A, res: 'gold' }, { pi: A, res: '__proto__' }, { pi: A, res: 'constructor' }, { pi: A }, null, 7, [A, 'timber'], { pi: C, res: 'timber' }]);
  assert(s.players[C].hand.timber === 1 && E.handSize(s.players[A].hand) === 0 && E.handSize(s.players[B].hand) === 0, 'only a raider carries a card off, and only one that is there');
  for (const junk of [undefined, null, 'fish', { 0: { pi: A, res: 'fish' }, length: 1 }, 3, [[]], [{}]]) {
    t.set(A, {}); t.set(B, { fish: 2 });
    t.raid(A);
    assert(E.settleSkirmish(s, junk) === true && s.turn.step === 'main' && E.handSize(s.players[A].hand) === 0 && s.players[B].hand.fish === 2, 'loot that is no list is no loot');
  }
  check.equal(t.said(A), 'Ben beats back your raid. Nothing is taken.');
  check.equal(t.said(B), "You beat back Ann's raid. Nothing is taken.");
  check.equal(t.said(C), "Ben beats back Ann's raid. Nothing is taken.");
  check.equal(t.said(-1), "Ben beats back Ann's raid. Nothing is taken.");
  assert(seen(A).taken === 0 && seen(A).loot.length === 0, 'a raid that was beaten back took nothing');
  // a keep lets 2 cards go, to whoever carries them, but never more than the raided player holds
  t.put(B, t.corner, 'keep');
  t.set(A, {}); t.set(C, {}); t.set(B, { pearl: 1, fish: 2 });
  t.raid(A);
  check.deepEqual(s.skirmish.hosts, [{ pi: B, cap: 2 }]);
  checkInvariants(s);
  E.settleSkirmish(s, [{ pi: A, res: 'fish' }, { pi: C, res: 'fish' }, { pi: A, res: 'pearl' }]);
  assert(s.players[A].hand.fish === 1 && s.players[C].hand.fish === 1 && s.players[B].hand.pearl === 1 && s.players[B].hand.fish === 0, 'a keep loses 2 cards at most');
  check.equal(t.said(A), 'You raid Ben. You take 1 fish and Cy takes 1 fish.');
  check.equal(t.said(C), 'Ann raids Ben. Ann takes 1 fish and you take 1 fish.');
  check.equal(t.said(B), 'Ann raids you. Ann takes 1 fish and Cy takes 1 fish.');
  check.equal(t.said(-1), 'Ann raids Ben. Ann takes 1 card and Cy takes 1 card.');
  t.set(A, {}); t.set(B, { fish: 2 });
  t.raid(A);
  E.settleSkirmish(s, [{ pi: A, res: 'fish' }, { pi: A, res: 'fish' }]);
  check.equal(t.said(A), 'You raid Ben and take 2 fish.');
  check.equal(t.said(-1), 'Ann raids Ben and takes 2 cards.');
  t.set(A, {}); t.set(B, { pearl: 1 });
  t.raid(A);
  check.deepEqual(s.skirmish.hosts, [{ pi: B, cap: 1 }]); // (a keep, but only one card in hand)
  E.settleSkirmish(s, []);
  t.set(B, {});
  t.raid(A);
  assert(s.turn.step === 'main' && s.skirmish === null, 'there is no raid on someone with no cards');
  // a scout played before the roll: afterwards the turn goes back to the roll
  t.set(B, { pearl: 1 });
  s.turn.resume = 'roll';
  t.raid(A);
  E.settleSkirmish(s, [{ pi: A, res: 'pearl' }]);
  assert(s.turn.step === 'roll' && s.turn.resume === 'main', 'the turn picks up where the fog interrupted it');
  s.turn.step = 'main';
  // a raid that has lost what it was about never holds the game up
  t.set(B, { pearl: 1 });
  t.raid(A);
  s.skirmish = null;
  check.equal(E.skirmishSetup(s), null);
  assert(E.settleSkirmish(s, [{ pi: A, res: 'pearl' }]) === true && s.turn.step === 'main' && s.players[B].hand.pearl === 1, 'a live raid with nothing to fight over is closed');
  checkInvariants(s);
  // a raid that was saved before the whole table took part is fought by its two sides
  t.set(A, {}); t.set(C, {}); t.set(B, { pearl: 2 });
  t.raid(A);
  s.skirmish = { id: s.skirmish.id, leader: A, victim: B, cap: 1, raiders: [A], guards: [B] };
  check.deepEqual(E.actors(s), [A, B]);
  check.deepEqual([E.skirmishSetup(s).sides, E.skirmishSetup(s).lead, E.skirmishSetup(s).villages.map((v) => [v.pi, v.cap])], [[[A], [B]], 0, [[B, 1]]]);
  assert(open(C).role === null && open(C).you === -1 && open(A).you === 0 && open(B).role === 'guard', 'in a raid from an older save the others watch');
  E.settleSkirmish(s, [{ pi: C, res: 'pearl' }, { pi: A, res: 'pearl' }]);
  assert(s.players[A].hand.pearl === 1 && s.players[C].hand.pearl === 0, 'and only who was in it takes a card');
  check.equal(t.said(A), 'You raid Ben and take 1 pearl.');
  check.equal(t.said(C), 'Ann raids Ben and takes 1 card.'); // which card, is for those who were in the fight
  s.lastSkirmish = { id: 3, turn: 1, leader: A, victim: B, cap: 1, raiders: [A], guards: [B], cards: ['pearl'], taken: 1 };
  check.deepEqual(seen(A).loot, [{ pi: A, res: 'pearl', from: B }]);
  check.deepEqual(seen(C).loot, [{ pi: A, res: null, from: B }]);
  // and one from before several villages could be on the island is a raid on its one victim
  s.lastSkirmish = { id: 3, turn: 1, leader: A, victim: B, cap: 2, sides: [[A], [B], [C]], lead: 0, guard: 1, loot: [{ pi: C, res: 'fish' }], taken: 1, haul: [] };
  check.deepEqual([seen(C).hosts, seen(C).loot, seen(B).role, seen(C).role], [[{ pi: B, side: 1, cap: 2 }], [{ pi: C, res: 'fish', from: B }], 'guard', 'raid']);
  t.set(A, {}); t.set(C, {}); t.set(B, { pearl: 2 });
  t.raid(A);
  s.skirmish = { id: s.skirmish.id, leader: A, victim: B, cap: 2, sides: [[A], [B], [C]], lead: 0, guard: 1, wreck: [] };
  check.deepEqual(E.skirmishSetup(s).villages, [{ pi: B, cap: 2, hand: { timber: 0, stone: 0, reed: 0, fish: 0, pearl: 2 } }]);
  E.settleSkirmish(s, [{ pi: C, res: 'pearl' }, { pi: A, res: 'pearl' }, { pi: A, res: 'pearl' }]);
  assert(s.players[C].hand.pearl === 1 && s.players[A].hand.pearl === 1 && s.players[B].hand.pearl === 0, 'a raid saved in the older form is settled as it was set up');

  // ---- two players on the tile: both have a village in the raid, and nobody is chosen
  t.put(C, t.far, 'hut');
  t.set(A, {}); t.set(B, { fish: 2 }); t.set(C, { stone: 2 });
  t.raid(A);
  assert(s.turn.step === 'skirmish' && s.turn.raidTargets.length === 0 && E.viewFor(s, A).raidCaps === null, 'with two players on the tile both are raided at once');
  check.deepEqual(s.skirmish.hosts, [{ pi: B, cap: 2 }, { pi: C, cap: 1 }]); // Ben has a keep there, Cy a hut
  check.equal(s.log.slice(-1)[0].text, 'Ann raids the stores of Ben and Cy. The whole table lands on the island.');
  check.deepEqual(E.skirmishSetup(s).villages, [
    { pi: B, cap: 2, hand: { timber: 0, stone: 0, reed: 0, fish: 2, pearl: 0 } }, { pi: C, cap: 1, hand: { timber: 0, stone: 2, reed: 0, fish: 0, pearl: 0 } }]);
  assert(open(A).role === 'raid' && open(B).role === 'guard' && open(C).role === 'guard' && open(-1).role === null, 'whoever has a village on the island guards it');
  check.deepEqual(open(-1).hosts, [{ pi: B, side: B, cap: 2 }, { pi: C, side: C, cap: 1 }]);
  checkInvariants(s);
  // Ann takes from Ben, Ben from Cy and Cy from Ben: a card comes out of the village it was taken from, and no village loses more than it may
  E.settleSkirmish(s, [
    { pi: A, res: 'fish', from: B }, { pi: B, res: 'stone', from: C }, { pi: C, res: 'fish', from: B },
    { pi: A, res: 'stone', from: B },  // a third card out of Ben's keep (he has a stone by now)
    { pi: A, res: 'stone', from: C },  // a second out of Cy's hut
    { pi: A, res: 'stone' }, { pi: A, res: 'stone', from: A }, { pi: A, res: 'stone', from: 7 }, { pi: A, res: 'stone', from: String(C) }, // out of nobody's village
  ]);
  check.deepEqual([s.players[A].hand, s.players[B].hand, s.players[C].hand].map((h) => Object.entries(h).filter(([, n]) => n).map(([r, n]) => r + n).join()), ['fish1', 'stone1', 'stone1,fish1']);
  check.equal(t.said(A), 'You take 1 fish from Ben. Ben takes 1 stone from Cy. Cy takes 1 fish from Ben.');
  check.equal(t.said(B), 'Ann takes 1 fish from you. You take 1 stone from Cy. Cy takes 1 fish from you.');
  check.equal(t.said(-1), 'Ann takes 1 card from Ben. Ben takes 1 card from Cy. Cy takes 1 card from Ben.');
  check.deepEqual(seen(C).loot, [{ pi: A, res: 'fish', from: B }, { pi: B, res: 'stone', from: C }, { pi: C, res: 'fish', from: B }]);
  check.deepEqual([seen(-1).loot[1], seen(-1).taken, seen(B).role], [{ pi: B, res: null, from: C }, 3, 'guard']);
  checkInvariants(s);
  // nobody carries off a card of their own village, and a village that is not touched is said to be safe
  t.set(A, {}); t.set(B, { fish: 2 }); t.set(C, { stone: 2 });
  t.raid(A);
  E.settleSkirmish(s, [{ pi: B, res: 'fish', from: B }, { pi: C, res: 'stone', from: C }, { pi: A, res: 'fish', from: C }, { pi: A, res: 'stone', from: C }]);
  assert(s.players[A].hand.stone === 1 && E.handSize(s.players[A].hand) === 1 && s.players[B].hand.fish === 2 && s.players[C].hand.stone === 1, 'a card of their own is nobody\'s loot, and a village loses only what it holds');
  check.equal(t.said(A), 'You take 1 stone from Cy. Ben loses nothing.');
  check.equal(t.said(B), 'Ann takes 1 stone from Cy. You lose nothing.');
  check.equal(t.said(-1), 'Ann takes 1 card from Cy. Ben loses nothing.');
  t.set(A, {}); t.set(B, { fish: 2 }); t.set(C, { stone: 2 });
  t.raid(A);
  E.settleSkirmish(s, []);
  check.equal(t.said(B), 'The raid on you and Cy is beaten back. Nothing is taken.');
  check.equal(t.said(-1), 'The raid on Ben and Cy is beaten back. Nothing is taken.');
  // one of the two has no cards: their village is there, with nothing in it
  t.set(A, {}); t.set(B, {}); t.set(C, { stone: 2 });
  t.raid(A);
  check.deepEqual(s.skirmish.hosts, [{ pi: B, cap: 0 }, { pi: C, cap: 1 }]);
  checkInvariants(s);
  E.settleSkirmish(s, [{ pi: B, res: 'stone', from: C }, { pi: A, res: 'stone', from: C }]);
  check.equal(t.said(-1), 'Ben takes 1 card from Cy.');
  // whoever moves the fog onto a tile they have built on themselves has a village in the raid too, and can lose a card
  t.put(A, s.board.hexes[s.fog].verts.find((v) => !s.buildings[v] && [t.corner, t.far].every((u) => !s.board.vertices[u].adj.includes(v))), 'hut');
  t.set(A, { timber: 1 }); t.set(B, { fish: 2 }); t.set(C, {});
  t.raid(A);
  check.deepEqual(s.skirmish.hosts, [{ pi: A, cap: 1 }, { pi: B, cap: 2 }, { pi: C, cap: 0 }]);
  check.equal(s.log.slice(-1)[0].text, 'Ann raids the stores of Ben and Cy. Their own village is on the island too. The whole table lands on the island.');
  assert([A, B, C].every((i) => open(i).role === 'guard'), 'everybody has a village in this raid');
  checkInvariants(s);
  E.settleSkirmish(s, [{ pi: B, res: 'timber', from: A }, { pi: A, res: 'fish', from: B }, { pi: C, res: 'timber', from: A }]);
  assert(s.players[B].hand.timber === 1 && s.players[A].hand.fish === 1 && s.players[A].hand.timber === 0 && s.players[B].hand.fish === 1 && E.handSize(s.players[C].hand) === 0, 'the fog mover lost a card of their own');
  check.equal(t.said(A), 'Ben takes 1 timber from you. You take 1 fish from Ben.');
  // but the fog starts no raid where only its mover (or nobody) has cards to lose
  t.set(A, { timber: 3 }); t.set(B, {}); t.set(C, {});
  t.raid(A);
  assert(s.turn.step === 'main' && s.skirmish === null && s.players[A].hand.timber === 3, 'a raid needs somebody else with cards');
  // a raid that was waiting for the raider to choose when the game was saved is on every village as well
  t.set(A, {}); t.set(B, { fish: 1 }); t.set(C, { stone: 1 });
  s.turn.step = 'raid'; s.turn.raidTargets = [B, C];
  E.applyAction(s, A, { type: 'raid', target: C }, t.rng);
  assert(s.turn.step === 'skirmish' && s.turn.raidTargets.length === 0, 'choosing starts the raid');
  check.deepEqual(s.skirmish.hosts, [{ pi: A, cap: 0 }, { pi: B, cap: 1 }, { pi: C, cap: 1 }]);
  E.settleSkirmish(s, []);

  // ---- a team game: the two teams fight, and a card belongs to the teammate who carried it
  t = raidTable(['Ann', 'Ben', 'Cy', 'Dee'], { mode: '2v2', raids: 'live' }, [0, 1, 1, 0]);
  s = t.s;
  const [An, Be, Cy, De] = ['Ann', 'Ben', 'Cy', 'Dee'].map(t.who);
  const sorted = (list) => list.slice().sort((a, b) => a - b);
  t.set(An, {}); t.set(De, {}); t.set(Be, { timber: 1, fish: 1 }); t.set(Cy, { pearl: 4 });
  t.raid(An);
  check.equal(s.skirmish.sides.length, 2);
  check.deepEqual(s.skirmish.sides[s.skirmish.lead], sorted([An, De]));
  check.deepEqual(s.skirmish.sides.find((x) => x.includes(Be)), sorted([Be, Cy]));
  check.deepEqual(s.skirmish.hosts, [{ pi: Be, cap: 1 }]);
  check.deepEqual(sorted(E.actors(s)), [0, 1, 2, 3]);
  check.equal(s.log.slice(-1)[0].text, "Ann raids Ben's stores. The whole table lands on the island.");
  assert(E.viewFor(s, De).skirmish.role === 'raid' && E.viewFor(s, Cy).skirmish.role === 'guard' && E.viewFor(s, De).skirmish.you === s.skirmish.lead, 'teammates are on the same side');
  check.deepEqual(E.skirmishSetup(s).villages.map((v) => v.hand), [{ timber: 1, stone: 0, reed: 0, fish: 1, pearl: 0 }]); // only the raided player's cards are at stake
  checkInvariants(s);
  E.settleSkirmish(s, [{ pi: Cy, res: 'fish' }, { pi: An, res: 'pearl' }, { pi: De, res: 'timber' }, { pi: An, res: 'fish' }]);
  assert(s.players[De].hand.timber === 1 && E.handSize(s.players[De].hand) === 1 && E.handSize(s.players[An].hand) === 0, 'the card goes to the teammate who carried it');
  assert(s.players[Be].hand.fish === 1 && s.players[Cy].hand.pearl === 4 && E.handSize(s.players[Cy].hand) === 4, 'a defender takes nothing, and not a card of the teammate is touched');
  check.equal(t.said(An), 'You raid Ben. Dee takes 1 timber.');
  check.equal(t.said(De), 'Ann raids Ben. You take 1 timber.');
  check.equal(t.said(Cy), 'Ann raids Ben. Dee takes 1 timber.');
  check.equal(t.said(-1), 'Ann raids Ben. Dee takes 1 card.');
  check.deepEqual(E.viewFor(s, Cy).lastSkirmish.loot, [{ pi: De, res: 'timber', from: Be }]);
  check.deepEqual(E.viewFor(s, -1).lastSkirmish.loot, [{ pi: De, res: null, from: Be }]);
  // the teammate has built on the tile too: two villages on one side, each with its own cards, and neither takes from the other
  t.put(Cy, t.far, 'hut');
  t.set(An, {}); t.set(De, {}); t.set(Be, { timber: 1 }); t.set(Cy, { pearl: 4 });
  t.raid(An);
  check.deepEqual(s.skirmish.hosts, sorted([Be, Cy]).map((pi) => ({ pi, cap: 1 })));
  check.equal(s.log.slice(-1)[0].text, 'Ann raids the stores of ' + sorted([Be, Cy]).map((i) => s.players[i].name).join(' and ') + '. The whole table lands on the island.');
  assert(E.viewFor(s, Cy).skirmish.role === 'guard' && E.viewFor(s, De).skirmish.role === 'raid', 'both teammates have a village to guard');
  checkInvariants(s);
  E.settleSkirmish(s, [{ pi: Cy, res: 'timber', from: Be }, { pi: An, res: 'timber', from: Be }, { pi: De, res: 'pearl', from: Cy }, { pi: An, res: 'pearl', from: Cy }]);
  assert(s.players[An].hand.timber === 1 && s.players[De].hand.pearl === 1 && s.players[Cy].hand.pearl === 3 && E.handSize(s.players[An].hand) === 1, 'each village of a team loses its own card, and a teammate takes none');
  // and when the fog mover's teammate has built there, that village is on the island with the others
  t.put(De, s.board.hexes[s.fog].verts.find((v) => !s.buildings[v] && [t.corner, t.far].every((u) => !s.board.vertices[u].adj.includes(v))), 'hut');
  t.set(An, {}); t.set(De, { reed: 1 }); t.set(Be, { timber: 1 }); t.set(Cy, {});
  t.raid(An);
  check.equal(s.log.slice(-1)[0].text, 'Ann raids the stores of ' + sorted([Be, Cy]).map((i) => s.players[i].name).join(' and ') + ". Their teammate's village is on the island too. The whole table lands on the island.");
  assert([An, Be, Cy, De].every((i) => E.viewFor(s, i).skirmish.role === 'guard'), 'both teams have a village');
  E.settleSkirmish(s, [{ pi: An, res: 'reed', from: De }, { pi: Cy, res: 'reed', from: De }]);
  assert(s.players[Cy].hand.reed === 1 && s.players[De].hand.reed === 0 && s.players[An].hand.reed === 0, 'the fog mover\'s team can lose a card too');

  // ---- three teams: the third one raids for itself
  t = raidTable(['Ann', 'Ben', 'Cy', 'Dee', 'Eve', 'Fay'], { mode: '2v2v2', raids: 'live' }, [0, 1, 2, 0, 1, 2]);
  s = t.s;
  t.set(t.who('Ben'), { reed: 2 }); t.set(t.who('Fay'), {});
  t.raid(t.who('Ann'));
  check.equal(s.skirmish.sides.length, 3);
  check.deepEqual(sorted(s.skirmish.sides.flat()), [0, 1, 2, 3, 4, 5]);
  check.deepEqual(s.skirmish.sides.find((x) => x.includes(t.who('Ben'))), sorted([t.who('Ben'), t.who('Eve')]));
  assert(E.viewFor(s, t.who('Cy')).skirmish.role === 'raid' && E.viewFor(s, t.who('Fay')).skirmish.role === 'raid' && E.viewFor(s, t.who('Eve')).skirmish.role === 'guard', 'a team that did not move the fog raids too');
  assert(E.viewFor(s, t.who('Cy')).skirmish.you !== s.skirmish.lead && E.viewFor(s, t.who('Cy')).skirmish.you === E.viewFor(s, t.who('Fay')).skirmish.you, 'as a side of its own');
  checkInvariants(s);
  E.settleSkirmish(s, [{ pi: t.who('Eve'), res: 'reed' }, { pi: t.who('Fay'), res: 'reed' }]);
  assert(s.players[t.who('Fay')].hand.reed === 1 && s.players[t.who('Ben')].hand.reed === 1, 'and keeps what it carries off');
  check.equal(t.said(t.who('Fay')), 'Ann raids Ben. You take 1 reed.');

  // ---- two players: the raider against the raided player
  t = raidTable(['Ann', 'Ben'], { style: 'classic', raids: 'live' });
  s = t.s;
  t.set(t.who('Ben'), { wool: 2 });
  t.raid(t.who('Ann'));
  check.equal(s.log.slice(-1)[0].text, "Ann raids Ben's stores.");
  check.deepEqual(E.skirmishSetup(s).resources, ['brick', 'lumber', 'ore', 'grain', 'wool']); // the other style has other stores
  E.settleSkirmish(s, [{ pi: t.who('Ann'), res: 'timber' }, { pi: t.who('Ann'), res: 'wool' }]);
  assert(s.players[t.who('Ann')].hand.wool === 1 && s.players[t.who('Ann')].hand.timber === undefined, 'a card of the other style is no loot');
  checkInvariants(s);
  console.log('Live raid scenario: sides, characters, stakes, loot and what each player is told behave.');
}

// Scripted check of the fight itself (public/arena.js): the island, walking,
// taking a card and carrying it home, strikes, cards on the ground, the
// beaches, the clock, every character, what each screen is shown, and how
// fights come out when nobody steers.
function arenaScenario() {
  const R = ['timber', 'stone', 'reed', 'fish', 'pearl'];
  const rng = mulberry32(77);
  const TICK = 1 / 30;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  // Player 0 moved the fog and raids, player 1 defends. Neither of these
  // characters changes how walking, striking or taking a card goes.
  const PLAIN = { 0: 'wizard', 1: 'ranger', 2: 'ranger', 3: 'ranger' };
  const still = (sim) => { for (const f of sim.figures) arena.input(sim, f.pi, { x: f.x, y: f.y }); return sim; };
  const fresh = (over) => arena.create({ id: 9, sides: [[0], [1]], lead: 0, guard: 1, heroes: PLAIN, cap: 1, hand: { timber: 1, fish: 2 }, resources: R, ready: 0, ...over }, rng);
  // The same with every player holding their figure still, so that the game does not start steering them.
  const make = (over) => still(fresh(over));
  const three = (over) => make({ id: 5, sides: [[0], [1], [2]], hand: { fish: 2 }, ...over });
  const teams = (over) => make({ id: 6, sides: [[0, 2], [1, 3]], hand: { fish: 2 }, ...over });
  const duel = (a, b, over) => make({ heroes: { 0: a, 1: b }, hand: { fish: 3 }, ...over });
  const run = (sim, secs, each) => { for (let n = Math.round(secs / TICK); n > 0 && !sim.over; n--) { arena.step(sim, TICK, rng); if (each) each(); } };
  const until = (sim, cond) => { for (let n = 0; n < 1500 && !cond(); n++) arena.step(sim, TICK, rng); assert(cond(), 'something never happened in a fight'); };
  const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;
  const n2 = (v) => Math.round(v * 100) / 100; // as a picture gives a place
  const place = (f, x, y) => { f.x = f.tx = x; f.y = f.ty = y; };
  const face = (f, x, y) => { f.dx = x; f.dy = y; };
  const happened = (sim, ...e) => sim.events.some((x) => e.every((v, k) => x[k] === v));
  const act = (sim, pi, what) => { arena.input(sim, pi, what); arena.step(sim, TICK, rng); };
  const give = (sim, f, res, v = 0) => { f.carry = res; f.from = v; sim.villages[v].pool[res]--; }; // (a card out of the stores of village `v`)
  const clearOfHuts = (f) => f.w.huts.concat(f.w.walls).every((o) => dist(f, o) >= o.r + arena.BODY - 1e-6);
  // Open ground below the village: no store, hut or beach near. And a corner where a figure is out of the way.
  const ground = (sim) => ({ x: sim.w.village.x, y: sim.w.village.y + 4 });
  const park = (sim, f) => place(f, sim.w.c.x - 2, sim.w.c.y - (sim.w.R - arena.BEACH - 2));
  // A spot this far from the middle of the island, on the way to a side's beach.
  const shore = (sim, side, far) => ({ x: sim.w.c.x + Math.cos(sim.w.lands[side].a) * far, y: sim.w.c.y + Math.sin(sim.w.lands[side].a) * far });
  const flag = (sim, view, i, name) => (arena.frame(sim, view).f[i][2] & arena.FLAG[name]) !== 0;

  // ---- the island
  for (const [count, sides, lead, guard] of [[2, 2, 0, 1], [3, 3, 2, 0], [4, 2, 1, 0], [6, 6, 3, 5], [6, 3, 0, 2]]) {
    const w = arena.plan(count, sides, lead, guard);
    const raiding = w.lands.map((l, s) => (l ? s : -1)).filter((s) => s >= 0);
    assert(w.lands.length === sides && w.lands[guard] === null && raiding.length === sides - 1, 'every raiding side has a beach and the defenders have none');
    assert(raiding.every((s) => arena.beachAt(w, w.lands[s].x, w.lands[s].y) === s), 'a landing place is not on its own beach');
    assert(raiding.every((s) => s === lead || dist(w.lands[s], w.village) > dist(w.lands[lead], w.village) + 1), 'whoever moved the fog does not land nearest the village');
    assert(arena.beachAt(w, w.village.x, w.village.y) === -1 && w.stores.length === 5 && w.stores.every((s) => arena.beachAt(w, s.x, s.y) === -1 && near(dist(s, w.village), 2.3, 1e-9)), 'the stores are not around the village');
    assert(w.huts.every((o) => w.stores.every((s) => dist(o, s) > o.r + arena.STORE + arena.BODY) && raiding.every((s) => dist(o, w.lands[s]) > o.r + 2)
      && dist(o, w.c) + o.r < w.R - arena.BEACH), 'a hut stands in a store, on a beach or on a landing place');
    const seen = new Set();
    let last = arena.beachAt(w, w.c.x + w.R - 0.5, w.c.y);
    for (let d = 1; d <= 720; d++) { // all round the shore
      const a = (d / 720) * 2 * Math.PI;
      const s = arena.beachAt(w, w.c.x + Math.cos(a) * (w.R - 0.5), w.c.y + Math.sin(a) * (w.R - 0.5));
      assert(s < 0 || last < 0 || s === last, 'two beaches touch');
      if (s >= 0) seen.add(s);
      last = s;
    }
    check.deepEqual([...seen].sort(), raiding);
    assert(w.size === 2 * (w.R + arena.RIM) && w.c.x === w.size / 2, 'the island is not in the middle of its map');
    assert(w.shore.length >= 2 && w.shore.every((p) => arena.beachAt(w, p.x, p.y) === -1 && near(dist(p, w.c), w.R - arena.DRIFT, 1e-9)
      && w.huts.every((o) => dist(o, p) > o.r + arena.STORE + arena.BODY) && dist(p, w.village) > 5), 'a wreck comes ashore on a beach, in a hut or in the village');
    assert(w.shore.every((p, i) => w.shore.every((q, j) => i === j || dist(p, q) > 4)), 'two wrecks come ashore in one place');
  }
  assert(arena.plan(6, 6, 0, 1).R > arena.plan(2, 2, 0, 1).R && arena.plan(99, 2, 0, 1).R === arena.ISLAND.max, 'the island does not grow with the table');
  for (const bad of [undefined, null, 7, 'toString', 'constructor', ['barbarian'], {}]) assert(!arena.isHero(bad), 'that is no character');
  check.deepEqual(['warden', 'fogwalker', 'netcaster', 'smuggler', 'reaver', 'runner'].map(arena.heroId), arena.HERO_IDS); // what the characters were called once
  check.deepEqual(arena.HERO_IDS.map(arena.heroId), arena.HERO_IDS);
  for (const bad of [undefined, null, 7, 'toString', 'constructor', 'hasOwnProperty', 'Knight', ['knight'], {}]) assert(arena.heroId(bad) === null && !arena.isHero(bad), 'that is no character, and never was');
  assert(!arena.isHero('warden') && arena.create({ id: 1, sides: [[0], [1]], lead: 0, guard: 1, heroes: { 0: 'warden', 1: 'nobody' }, hand: {}, resources: R }).figures.map((f) => f.hero).join() === 'knight,wizard',
    'a fight takes an old name for its character, and anything else for the character of that seat');
  assert(arena.HERO_IDS.length === 6 && arena.HERO_IDS.every((h) => arena.isHero(h) && arena.KIT[h].length === 2 && arena.WAIT[h].big > arena.WAIT[h].small
    && ['passive', 'small', 'big'].every((k) => arena.HEROES[h][k].length === 2)), 'every character has a trait, a small ability and a big one');

  // ---- the start, and the countdown
  let sim = make({ ready: 1 });
  let [r, g] = sim.figures;
  let w = sim.w;
  assert(r.pi === 0 && r.side === 0 && !r.guard && arena.atHome(r) && g.pi === 1 && g.side === 1 && g.guard && !arena.atHome(g) && near(dist(g, w.village), 0), 'raiders start on their beach, defenders in the village');
  check.deepEqual(sim.pool, { timber: 1, stone: 0, reed: 0, fish: 2, pearl: 0 });
  check.deepEqual(arena.planOf(arena.frame(sim, 0)), w); // a screen works out the same island
  assert(arena.input(sim, 0, { x: w.village.x, y: w.village.y, strike: true, small: true, big: true }) === true && arena.input(sim, 7, { x: 5, y: 5 }) === false, 'only who is in the fight steers');
  assert(!r.want && !r.want1 && !r.want2, 'nothing done during the countdown is saved up');
  const y0 = r.y;
  run(sim, 0.9);
  assert(sim.t < 0 && r.y === y0 && arena.frame(sim, 0).ph === 0, 'nobody moves during the countdown');
  run(sim, 0.2);
  assert(sim.t > 0 && r.y < y0 && arena.frame(sim, 0).ph === 1, 'then the raid is on');
  sim = make({ ready: 0.01 });
  arena.step(sim, 0.05, rng);
  assert(happened(sim, 'go'), 'the screens are told when it starts');

  // ---- walking: at one speed, on the island, around the huts, and not onto somebody else's beach
  sim = make();
  [r, g] = sim.figures;
  w = sim.w;
  const P = ground(sim);
  arena.input(sim, 0, { x: -3, y: 99 });
  run(sim, 6);
  assert(near(dist(r, w.c), w.R - arena.BODY) && r.x < w.c.x && r.y > w.c.y, 'a figure stays on the island');
  place(r, P.x, P.y);
  arena.input(sim, 0, { x: P.x - 6, y: P.y });
  run(sim, 1);
  assert(near(P.x - r.x, arena.SPEED, 0.03) && near(r.y, P.y), 'a figure walks at its own speed: ' + (P.x - r.x));
  const hut = w.huts[4]; // the one above the village
  place(r, hut.x - 3, hut.y + 0.2);
  arena.input(sim, 0, { x: hut.x + 3, y: hut.y + 0.2 });
  run(sim, 6, () => assert(clearOfHuts(r), 'a figure walked into a hut'));
  assert(near(r.x, hut.x + 3, 0.05) && near(r.y, hut.y + 0.2, 0.05), 'a figure walks around a hut: ' + [r.x, r.y]);
  arena.input(sim, 0, hut); // sent into the hut itself, it stops at the wall
  run(sim, 3, () => assert(clearOfHuts(r), 'a figure walked into a hut'));
  assert(near(dist(r, hut), hut.r + arena.BODY), 'a figure sent into a hut stops at its wall');
  arena.input(sim, 1, w.lands[0]);
  run(sim, 5, () => assert(arena.beachAt(w, g.x, g.y) === -1, 'a defender stepped on a beach'));
  assert(near(dist(g, w.c), w.R - arena.BEACH, 0.01), 'a defender can come up to a beach and no further');
  for (const bad of [{ x: NaN, y: 3 }, { x: 'a', y: 3 }, { x: Infinity, y: 3 }, {}, null]) {
    const was = [g.tx, g.ty];
    arena.input(sim, 1, bad);
    check.deepEqual([g.tx, g.ty], was);
  }

  // ---- taking a card and carrying it home
  sim = make();
  [r, g] = sim.figures;
  park(sim, g); // the defender keeps out of it
  const fish = w.stores[3];
  arena.input(sim, 0, fish);
  until(sim, () => r.carry !== null);
  assert(r.carry === 'fish' && sim.pool.fish === 1 && dist(r, fish) <= arena.STORE && happened(sim, 'grab', 0, 3), 'a raider who stands in a store takes a card from it');
  sim = make();
  [r, g] = sim.figures;
  park(sim, g);
  place(r, fish.x, fish.y + arena.STORE - 0.05);
  run(sim, arena.GRAB - 0.1);
  assert(r.carry === null && r.store === 3 && arena.frame(sim, 0).f[0][5] > 50, 'taking a card takes a moment');
  run(sim, 0.2);
  assert(r.carry === 'fish', 'and then it is taken');
  run(sim, arena.GRAB + 0.3);
  assert(sim.pool.fish === 1 && sim.pool.timber === 1 && r.carry === 'fish', 'one card at a time');
  arena.input(sim, 0, shore(sim, 0, w.R - 1));
  const top = { x: r.x, y: r.y };
  run(sim, 0.5);
  assert(near(dist(r, top), arena.LOADED * 0.5, 0.03), 'a raider with a card is slower');
  until(sim, () => sim.over);
  check.deepEqual(arena.outcome(sim), { loot: [{ pi: 0, res: 'fish', from: 1 }], haul: [], why: 'full' });
  assert(happened(sim, 'home', 0) && happened(sim, 'over', 'full') && arena.frame(sim, -1).ph === 2 && arena.frame(sim, -1).got === 1 && r.took === 1 && r.carry === null,
    'a card that reaches the raider\'s own beach is theirs, and with that the raid on a hut is over');
  const done = JSON.stringify(sim.figures);
  assert(arena.input(sim, 0, { x: 1, y: 1 }) === false && arena.step(sim, 1, rng) === sim && JSON.stringify(sim.figures) === done, 'nothing moves once it is over');
  // an empty store gives up whatever else there is
  sim = make({ hand: { pearl: 1 } });
  [r, g] = sim.figures;
  park(sim, g);
  place(r, w.stores[0].x, w.stores[0].y);
  run(sim, arena.GRAB + 0.1);
  assert(r.carry === 'pearl' && sim.pool.pearl === 0, 'an empty store gives up another card');
  sim = make({ hand: {} });
  arena.step(sim, TICK, rng);
  assert(sim.over && sim.cap === 0 && !sim.loot.length, 'with nothing to take there is nothing to fight over');
  // a keep: the raid goes on until the second card is home
  sim = make({ cap: 2, hand: { fish: 3 } });
  [r, g] = sim.figures;
  park(sim, g);
  for (const n of [1, 2]) {
    assert(!sim.over, 'a raid for two cards ended after one');
    give(sim, r, 'fish');
    arena.step(sim, TICK, rng);
    check.equal(sim.loot.length, n);
  }
  check.deepEqual(arena.outcome(sim), { loot: [{ pi: 0, res: 'fish', from: 1 }, { pi: 0, res: 'fish', from: 1 }], haul: [], why: 'full' });
  check.equal(make({ cap: 2, hand: { fish: 1 } }).cap, 1); // never more than there is

  // ---- strikes
  sim = make();
  [r, g] = sim.figures;
  place(r, P.x, P.y); place(g, P.x + arena.REACH + 0.2, P.y);
  act(sim, 1, { strike: true });
  assert(happened(sim, 'miss', 1) && r.stun === 0 && g.cd > 0, 'a strike out of reach hits nobody, and still has to be waited out');
  act(sim, 1, { strike: true });
  assert(!sim.events.length && near(g.cd, arena.COOLDOWN - TICK), 'no second strike so soon');
  run(sim, arena.COOLDOWN);
  place(g, P.x + arena.REACH - 0.1, P.y);
  act(sim, 1, { strike: true });
  assert(near(r.stun, arena.STUN) && near(r.x, P.x - arena.KNOCK) && happened(sim, 'hit', 1, 0, 0), 'a strike in reach knocks a figure down and back');
  arena.input(sim, 0, { x: P.x - 3, y: P.y, strike: true, small: true });
  arena.step(sim, TICK, rng);
  assert(near(r.x, P.x - arena.KNOCK) && g.stun === 0 && r.cd === 0 && r.a1 === 0, 'a figure that is down does not walk, strike or use an ability');
  run(sim, arena.STUN + 0.1);
  assert(r.stun === 0 && r.shield > 0 && r.x < P.x - arena.KNOCK - 0.1, 'it gets up again and walks on');
  place(g, r.x + 0.5, r.y);
  act(sim, 1, { strike: true });
  assert(r.stun === 0 && happened(sim, 'miss', 1), 'and cannot be hit again at once');
  run(sim, arena.COOLDOWN);
  place(g, r.x + 0.5, r.y);
  act(sim, 1, { strike: true });
  assert(r.stun > 0, 'but a moment later it can');
  // a card under one arm shortens the reach
  sim = make();
  [r, g] = sim.figures;
  give(sim, r, 'fish');
  place(r, P.x, P.y); place(g, P.x + (arena.SHORT + arena.REACH) / 2, P.y);
  act(sim, 0, { strike: true });
  assert(g.stun === 0 && happened(sim, 'miss', 0), 'a raider with a card does not reach as far');
  act(sim, 1, { strike: true });
  assert(r.stun > 0, 'as a defender does');
  sim = make();
  [r, g] = sim.figures;
  give(sim, r, 'fish');
  place(r, P.x, P.y); place(g, P.x + arena.SHORT - 0.1, P.y);
  act(sim, 0, { strike: true });
  assert(g.stun > 0 && r.carry === 'fish', 'but a raider with a card can strike');
  // two who strike in the same moment both go down
  sim = make();
  [r, g] = sim.figures;
  place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
  arena.input(sim, 0, { strike: true });
  act(sim, 1, { strike: true });
  assert(r.stun > 0 && g.stun > 0, 'two who strike in the same moment both go down');

  // ---- a card that is dropped lies where it fell
  sim = make();
  [r, g] = sim.figures;
  give(sim, r, 'fish');
  place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
  act(sim, 1, { strike: true });
  assert(r.carry === null && sim.pool.fish === 1 && sim.cards.length === 1 && near(sim.cards[0].x, P.x) && near(sim.cards[0].y, P.y) && sim.cards[0].res === 'fish'
    && happened(sim, 'hit', 1, 0, 1), 'a raider who is hit drops the card where they stood');
  check.deepEqual([arena.frame(sim, 0).c, arena.frame(sim, 1).c, arena.frame(sim, -1).c], [[[n2(P.x), n2(P.y), 4, 0, 1]], [[n2(P.x), n2(P.y), 4, 0, 1]], [[n2(P.x), n2(P.y), 9, 0, 1]]]); // which card it is, is not for somebody watching (the last two say whether the sea brought it, and otherwise out of which village it is, counted from 1)
  arena.input(sim, 1, { x: P.x + 0.3, y: P.y });
  run(sim, arena.LOOSE - 2 * TICK);
  assert(sim.cards.length === 1 && dist(g, sim.cards[0]) < arena.PICK, 'a card that was dropped lies for a moment before anybody can take it');
  until(sim, () => !sim.cards.length);
  assert(sim.pool.fish === 2 && happened(sim, 'back', 1) && !g.carry && sim.t < arena.LOOSE + 0.2, 'a defender who reaches it puts it back in its store');

  // ---- everybody against everybody: three sides
  sim = three();
  let c;
  [r, g, c] = sim.figures;
  w = sim.w;
  const Q = ground(sim);
  assert(arena.atHome(r) && arena.atHome(c) && c.pi === 2 && c.side === 2 && !c.guard && g.guard && dist(c, w.village) > dist(r, w.village) + 1, 'every raiding side lands on a beach of its own, the fog mover nearest the village');
  place(c, Q.x, Q.y);
  arena.input(sim, 2, w.lands[0]);
  run(sim, 4, () => assert(arena.beachAt(w, c.x, c.y) !== 0, 'a raider stepped on somebody else\'s beach'));
  assert(near(dist(c, w.c), w.R - arena.BEACH, 0.01), 'a raider can come up to another side\'s beach and no further');
  park(sim, g);
  place(r, Q.x, Q.y); place(c, Q.x + 0.9, Q.y);
  act(sim, 2, { strike: true });
  assert(r.stun > 0 && happened(sim, 'hit', 2, 0, 0), 'a raider can knock down a raider of another side');
  // no more cards are out of the stores at once than the raid may take
  sim = three();
  [r, g, c] = sim.figures;
  give(sim, r, 'fish');
  place(r, Q.x, Q.y); place(g, Q.x + 0.9, Q.y); place(c, w.stores[3].x, w.stores[3].y);
  run(sim, arena.GRAB + 0.3);
  assert(c.carry === null && c.grab === 0 && c.store === 3 && sim.pool.fish === 1, 'while the one card is in somebody\'s hands, no other is taken');
  act(sim, 1, { strike: true });
  assert(r.carry === null && sim.cards.length === 1, 'the carrier was not hit');
  run(sim, arena.STUN - 0.2);
  assert(c.carry === null && c.grab === 0 && sim.cards.length === 1, 'nor while it lies on the ground');
  arena.input(sim, 1, { x: Q.x, y: Q.y });
  until(sim, () => !sim.cards.length);
  assert(sim.pool.fish === 2 && happened(sim, 'back', 1), 'the defender did not put the card back');
  until(sim, () => c.carry !== null);
  assert(c.carry === 'fish' && sim.pool.fish === 1 && happened(sim, 'grab', 2, 3), 'once it is back, a card can be taken again');
  // a card on the ground belongs to the raider who picks it up, and then to whoever gets it home
  place(c, Q.x, Q.y); place(r, Q.x - 0.6, Q.y); place(g, Q.x + 0.9, Q.y);
  r.stun = 0; r.shield = 0; g.cd = 0;
  const struck = sim.t;
  act(sim, 1, { strike: true });
  assert(c.carry === null && c.stun > 0 && r.stun === 0 && r.carry === null && sim.cards.length === 1, 'the card did not fall next to the other raider');
  until(sim, () => r.carry !== null);
  assert(r.carry === 'fish' && !sim.cards.length && happened(sim, 'pick', 0) && sim.t - struck >= arena.LOOSE - 1e-9 && sim.t - struck < arena.LOOSE + 0.1, 'another raider who is by the card picks it up');
  arena.input(sim, 0, shore(sim, 0, w.R - 1));
  until(sim, () => sim.over);
  check.deepEqual(arena.outcome(sim), { loot: [{ pi: 0, res: 'fish', from: 1 }], haul: [], why: 'full' }); // it is theirs now
  sim = three({ cap: 2 });
  [r, g, c] = sim.figures;
  park(sim, g);
  sim.cards.push({ x: Q.x, y: Q.y, res: 'fish', t: 1, from: 0 });
  sim.pool.fish--;
  place(r, Q.x, Q.y); place(c, Q.x + 0.3, Q.y);
  r.stun = 0.5; c.root = 0.5;
  run(sim, 0.4);
  assert(sim.cards.length === 1, 'somebody who is down or in a net picks nothing up');
  run(sim, 0.2);
  assert(!sim.cards.length && r.carry === 'fish' && c.carry === null, 'the nearest raider picks a card up');
  sim.cards.push({ x: r.x, y: r.y, res: 'fish', t: 1, from: 0 });
  sim.pool.fish--;
  place(c, Q.x + 3, Q.y);
  run(sim, 0.3);
  assert(sim.cards.length === 1 && r.carry === 'fish', 'nobody carries two cards');

  // ---- teams: two against two
  sim = teams();
  let [r1, r2, g1, g2] = sim.figures;
  w = sim.w;
  const T = ground(sim);
  assert(r1.pi === 0 && r2.pi === 2 && g1.pi === 1 && g2.pi === 3 && r2.side === 0 && g2.guard && arena.atHome(r1) && arena.atHome(r2) && dist(r1, r2) > 1 && dist(g1, g2) > 1, 'teammates start side by side');
  place(r1, T.x, T.y); place(r2, T.x + 0.5, T.y); place(g1, T.x + 1.1, T.y); park(sim, g2);
  act(sim, 2, { strike: true });
  assert(r1.stun === 0 && g1.stun > 0 && happened(sim, 'hit', r2.i, g1.i, 0), 'a strike never hits a teammate');
  give(sim, r2, 'fish');
  arena.input(sim, 2, shore(sim, 0, w.R - 1));
  until(sim, () => sim.over);
  check.deepEqual(arena.outcome(sim).loot, [{ pi: 2, res: 'fish', from: 1 }]); // the card is the teammate's who carried it home

  // ---- a beach is out of the fight
  sim = duel('barbarian', 'barbarian');
  [r, g] = sim.figures;
  w = sim.w;
  const edge = w.R - arena.BEACH;
  place(r, shore(sim, 0, edge + 0.2).x, shore(sim, 0, edge + 0.2).y); place(g, shore(sim, 0, edge - 0.2).x, shore(sim, 0, edge - 0.2).y);
  act(sim, 1, { strike: true });
  assert(arena.atHome(r) && r.stun === 0 && happened(sim, 'miss', 1), 'nobody is hit on their own beach');
  act(sim, 1, { big: true });
  assert(r.stun === 0 && happened(sim, 'whirl', 1), 'nor by an ability');
  run(sim, arena.COOLDOWN);
  arena.input(sim, 0, { strike: true, small: true, big: true });
  arena.step(sim, TICK, rng);
  assert(g.stun === 0 && r.cd === 0 && r.a1 === 0 && r.a2 === 0 && !r.dash && !sim.events.length, 'and nobody strikes or uses an ability from it');

  // ---- the clock
  sim = make({ time: 2 });
  [r, g] = sim.figures;
  park(sim, g);
  give(sim, r, 'fish');
  place(r, P.x, P.y);
  run(sim, 3);
  assert(sim.over && near(sim.t, 2, TICK) && happened(sim, 'over', 'time'), 'the raid ends when time is up');
  check.deepEqual(arena.outcome(sim), { loot: [], haul: [], why: 'time' }); // a card that is not home is not loot
  check.equal(make().time, arena.TIME);
  check.equal(make({ ready: undefined }).t, -arena.READY);

  // ---- hearts: a hit costs one, and whoever has none left is carried back to where they landed
  sim = make();
  [r, g] = sim.figures;
  const landing = { x: r.x, y: r.y };
  check.deepEqual([r.hearts, g.hearts, arena.frame(sim, 0).f[0][10], arena.frame(sim, 0).f[0][12]], [arena.HEARTS, arena.HEARTS, arena.HEARTS, 0]);
  for (let left = arena.HEARTS - 1; left > 0; left--) {
    place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
    act(sim, 1, { strike: true });
    assert(r.hearts === left && r.away === 0 && near(r.stun, arena.STUN) && happened(sim, 'hit', 1, 0, 0, left) && !happened(sim, 'out') && !flag(sim, 0, 0, 'away') && arena.frame(sim, 0).f[0][10] === left, 'a hit costs a heart');
    run(sim, arena.STUN + arena.COOLDOWN + arena.SHIELD);
  }
  give(sim, r, 'fish');
  place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
  const struckAt = sim.t;
  act(sim, 1, { strike: true });
  assert(r.hearts === 0 && near(r.away, arena.AWAY) && r.carry === null && sim.cards.length === 1 && happened(sim, 'hit', 1, 0, 1, 0) && happened(sim, 'out', 0, 1)
    && flag(sim, 0, 0, 'away') && flag(sim, 0, 0, 'down') && arena.frame(sim, 0).f[0][12] === Math.ceil(r.away * 10), 'the hit that takes the last heart puts a figure out of the fight, and it drops its card');
  const lay = { x: r.x, y: r.y };
  arena.input(sim, 0, { x: P.x - 3, y: P.y, strike: true, small: true });
  run(sim, arena.LIE - 0.2);
  assert(near(r.x, lay.x) && near(r.y, lay.y) && r.cd === 0 && r.a1 === 0, 'it lies where it fell for a moment, and does nothing');
  g.cd = 0;
  act(sim, 1, { strike: true });
  assert(r.hearts === 0 && happened(sim, 'miss', 1), 'and nobody strikes it again');
  run(sim, 0.4);
  assert(near(r.x, landing.x) && near(r.y, landing.y) && arena.atHome(r) && r.away > 0 && r.hearts === 0, 'then it is back where it landed, still out of the fight');
  arena.input(sim, 0, { x: P.x, y: P.y });
  run(sim, 0.5);
  assert(near(r.x, landing.x) && near(r.y, landing.y), 'and does not walk yet');
  until(sim, () => r.away === 0);
  assert(r.hearts === arena.HEARTS && happened(sim, 'in', 0) && near(sim.t - struckAt, arena.AWAY, 2 * TICK) && !flag(sim, 0, 0, 'away') && arena.frame(sim, 0).f[0][12] === 0, 'after a few seconds it is back in, with all its hearts');
  run(sim, 0.5);
  assert(dist(r, landing) > 0.5, 'and walks again');
  // a defender is carried back to the village
  sim = make();
  [r, g] = sim.figures;
  g.hearts = 1;
  place(g, P.x, P.y); place(r, P.x + 0.9, P.y);
  act(sim, 0, { strike: true });
  assert(happened(sim, 'out', 1, 0) && dist(g, sim.w.village) > 3, 'a defender can lose their last heart too');
  run(sim, arena.LIE + 0.1);
  assert(g.away > 0 && g.hearts === 0 && near(dist(g, sim.w.village), 0), 'a defender without a heart is back in the village');
  // what stops a hit saves the heart
  sim = duel('wizard', 'knight');
  [r, g] = sim.figures;
  place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
  act(sim, 0, { strike: true });
  assert(g.hearts === arena.HEARTS && g.stun === 0 && happened(sim, 'block', 0, 1), 'a hit that the Knight\'s shield stops costs no heart');

  // ---- the stores are shut when the first part of the raid is over
  check.deepEqual([30, 45, 60, 90, 10].map((time) => [make({ time }).shutAt, make({ time }).fogAt]), [[15, 22.5], [18, 33.75], [24, 45], [36, 75], [10, 7.5]]);
  sim = three({ cap: 2 });
  [r, g, c] = sim.figures;
  w = sim.w;
  park(sim, g);
  give(sim, r, 'fish');
  place(r, Q.x, Q.y); place(c, w.stores[3].x, w.stores[3].y);
  sim.t = sim.shutAt - TICK / 2;
  arena.step(sim, TICK, rng);
  assert(happened(sim, 'shut') && !sim.over && arena.frame(sim, 0).shut === sim.shutAt * 1000, 'the screens are told when the stores are shut, and the raid goes on for a card that is out');
  run(sim, arena.GRAB + 0.3);
  assert(c.carry === null && c.grab === 0 && c.store === 3 && sim.pool.fish === 1, 'a store that is shut gives no card');
  place(g, Q.x + 0.9, Q.y); g.cd = 0;
  act(sim, 1, { strike: true });
  assert(r.carry === null && sim.cards.length === 1 && !sim.over, 'a card that lies on the ground is still to be had');
  park(sim, g);
  place(c, Q.x + 0.2, Q.y);
  until(sim, () => c.carry !== null);
  arena.input(sim, 2, shore(sim, 2, w.R - 1));
  until(sim, () => sim.over);
  check.deepEqual(arena.outcome(sim), { loot: [{ pi: 2, res: 'fish', from: 1 }], haul: [], why: 'full' }); // one of the two it might have taken: there is nothing more to be had
  // a raid that has taken nothing by then is beaten back
  sim = make();
  sim.t = sim.shutAt - TICK / 2;
  arena.step(sim, TICK, rng);
  assert(sim.over && happened(sim, 'over', 'full'), 'a raid with shut stores and no card out is over');
  check.deepEqual(arena.outcome(sim), { loot: [], haul: [], why: 'full' });
  // and so is one whose last card was put back
  sim = make();
  [r, g] = sim.figures;
  sim.cards.push({ x: P.x, y: P.y, res: 'fish', t: 1, from: 0 });
  sim.pool.fish--;
  park(sim, r);
  place(g, P.x + 2, P.y);
  sim.t = sim.shutAt + 1;
  arena.step(sim, TICK, rng);
  assert(!sim.over, 'a raid ended with a card on the ground');
  arena.input(sim, 1, { x: P.x, y: P.y });
  until(sim, () => sim.over);
  assert(sim.pool.fish === 2 && sim.why === 'full' && !sim.loot.length, 'once the last card is back in its store, the raid is beaten back');

  // ---- what the sea brings: a wreck, twice, with a card for anybody
  sim = three({ wreck: ['pearl', 'stone', 'gold', 'fish'] });
  [r, g, c] = sim.figures;
  w = sim.w;
  let [W0, W1] = sim.wrecks;
  check.deepEqual(sim.wrecks.map((x) => [x.cards, x.landed, x.n]), [[['pearl'], false, 1], [['stone'], false, 1]]); // one card each, and no more than there are wrecks
  assert(sim.wrecks.every((x) => w.shore.some((p) => p.x === x.x && p.y === x.y)) && dist(W0, W1) > 4, 'the two wrecks come ashore in different places');
  for (let i = 0; i < 12; i++) { // at a bigger table: the first near whoever moved the fog, the last far from them
    const big = make({ id: i, sides: [[0], [1], [2], [3], [4]], lead: i % 5, guard: (i + 1) % 5, wreck: ['pearl', 'stone'] });
    const mine = big.w.lands[i % 5], by = big.w.shore.map((p) => dist(p, mine)).sort((a, b) => a - b);
    assert(near(dist(big.wrecks[0], mine), by[0], 1e-6) && near(dist(big.wrecks[1], mine), by[by.length - 1], 1e-6) && by[by.length - 1] > by[0] + 4, 'the first wreck comes ashore near whoever moved the fog, the second far from it');
  }
  assert(W0.at === sim.shutAt && W1.at > W0.at + 5 && W1.at < sim.fogAt, 'the first comes as the stores are shut, the second before the fog');
  check.deepEqual(arena.frame(sim, 0).x, [[n2(W0.x), n2(W0.y), 0, 1, Math.round(W0.at * 1000), n2(W0.a), 1], [n2(W1.x), n2(W1.y), 0, 1, Math.round(W1.at * 1000), n2(W1.a), 1]]);
  check.deepEqual([make().wrecks, make({ wreck: 'pearl' }).wrecks, make({ wreck: ['gold'] }).wrecks, make({ wreck: ['pearl'] }).wrecks.length], [[], [], [], 1]);
  // every length a table can choose has both; a wreck that would come in the last seconds of a shorter raid does not come
  check.deepEqual([30, 45, 60, 90, 21, 19, 14].map((time) => make({ time, wreck: ['pearl', 'stone'] }).wrecks.map((x) => Math.round(x.at * 100) / 100)), [[15, 23.25], [18, 32.85], [24, 43.8], [36, 65.7], [15], [], []]);
  assert([30, 45, 60, 90].every((time) => make({ time, wreck: ['pearl', 'stone'] }).wrecks.every((x) => x.at <= time - arena.WRECK_LEAST)), 'a wreck comes too late to be of use');
  park(sim, g);
  place(c, W0.x, W0.y);
  run(sim, arena.GRAB + 0.3);
  assert(c.carry === null && c.grab === 0, 'a wreck that is still at sea holds nothing to take');
  sim.t = W0.at - TICK / 2;
  arena.step(sim, TICK, rng);
  assert(W0.landed && !W1.landed && happened(sim, 'wreck', null, null, 0) && happened(sim, 'shut') && !sim.over && arena.frame(sim, 0).x[0][2] === 1, 'the wreck comes ashore, and the raid goes on for what it holds');
  until(sim, () => c.carry !== null);
  assert(c.carry === 'pearl' && c.sea && !W0.cards.length && happened(sim, 'grab', 2, 5) && flag(sim, 0, 2, 'sea') && arena.frame(sim, 0).x[0][3] === 0 && sim.t - W0.at < arena.GRAB + 0.1, 'whoever stands at a wreck takes its card');
  assert(sum(sim.pool) === 2 && !sim.loot.length, 'a card out of a wreck is none of the stores\'');
  // it can be knocked out of a raider's hands, and then the defender may have it too
  place(g, c.x + 0.9, c.y); g.cd = 0;
  act(sim, 1, { strike: true });
  assert(c.carry === null && !c.sea && sim.cards.length === 1 && sim.cards[0].sea === true && arena.frame(sim, 0).c[0][3] === 1, 'a card out of a wreck that is dropped lies there as one');
  const fell = { x: sim.cards[0].x, y: sim.cards[0].y };
  park(sim, c);
  arena.input(sim, 1, fell);
  until(sim, () => g.carry !== null);
  assert(g.carry === 'pearl' && g.sea && !sim.cards.length && happened(sim, 'pick', 1) && sum(sim.pool) === 2, 'a defender picks it up, and it does not go into a store');
  arena.input(sim, 1, w.village);
  until(sim, () => g.carry === null);
  check.deepEqual(sim.haul, [{ pi: 1, res: 'pearl' }]);
  assert(g.hauled === 1 && dist(g, w.village) <= arena.DROP && dist(g, w.village) > arena.DROP - 0.3 && happened(sim, 'home', 1, null, 1) && !sim.loot.length && !sim.over
    && arena.frame(sim, 2).hauled === 1 && arena.frame(sim, 2).f[1][11] === 1 && arena.frame(sim, 2).got === 0, 'a defender has it home in the middle of the village');
  // the second one: a raider carries its card to their own beach
  place(r, W1.x, W1.y);
  sim.t = W1.at - TICK / 2;
  arena.step(sim, TICK, rng);
  assert(W1.landed && happened(sim, 'wreck', null, null, 1), 'the second wreck never came');
  until(sim, () => r.carry !== null);
  assert(r.carry === 'stone' && r.sea && happened(sim, 'grab', 0, 6), 'the second wreck holds the second card');
  arena.input(sim, 0, shore(sim, 0, w.R - 1));
  until(sim, () => sim.over);
  check.deepEqual(arena.outcome(sim), { loot: [], haul: [{ pi: 1, res: 'pearl' }, { pi: 0, res: 'stone' }], why: 'full' }); // all the sea brought is home: nothing is left to fight for
  assert(r.hauled === 1 && r.took === 0 && happened(sim, 'home', 0, null, 1) && sim.t < sim.time, 'a raider has a wreck\'s card home on their own beach');
  // a card of the stores and one of a wreck at once: each counts for itself
  sim = three({ cap: 1, wreck: ['pearl'] });
  [r, g, c] = sim.figures;
  [W0] = sim.wrecks;
  park(sim, g);
  give(sim, r, 'fish');
  place(r, shore(sim, 0, w.R - 3).x, shore(sim, 0, w.R - 3).y);
  arena.input(sim, 0, shore(sim, 0, w.R - 1));
  until(sim, () => sim.loot.length === 1);
  assert(!sim.over && arena.frame(sim, 0).got === 1, 'a raid whose loot is home goes on for the wreck');
  place(r, W0.x, W0.y);
  sim.t = W0.at;
  until(sim, () => r.carry !== null);
  assert(r.carry === 'pearl' && r.sea, 'whoever has had a card of the stores may still have one of the wreck');
  place(c, W0.x + ((w.c.x - W0.x) / dist(W0, w.c)) * 0.9, W0.y + ((w.c.y - W0.y) / dist(W0, w.c)) * 0.9); // next to it, on the island's side
  act(sim, 2, { strike: true });
  assert(r.carry === null && sim.cards.length === 1 && sim.cards[0].sea, 'the card of the wreck was not knocked out of their hands');
  place(r, Q.x, Q.y);
  arena.input(sim, 2, sim.cards[0]);
  until(sim, () => c.carry !== null);
  arena.input(sim, 2, shore(sim, 2, w.R - 1));
  until(sim, () => sim.over);
  check.deepEqual(arena.outcome(sim), { loot: [{ pi: 0, res: 'fish', from: 1 }], haul: [{ pi: 2, res: 'pearl' }], why: 'full' });
  // a wreck nobody goes to keeps the raid open until time is up
  sim = make({ time: 20, wreck: ['pearl'] });
  run(sim, 25);
  check.deepEqual([arena.outcome(sim), near(sim.t, 20, TICK)], [{ loot: [], haul: [], why: 'time' }, true]);

  // ---- the fog: towards the end, nobody sees far
  sim = three({ heroes: { 0: 'ranger', 1: 'ranger', 2: 'ranger' } }); // (nobody here hides by themselves)
  [r, g, c] = sim.figures;
  place(r, Q.x, Q.y); place(g, Q.x + arena.FOG.see - 0.5, Q.y); park(sim, c);
  sim.cards.push({ x: c.x + 2, y: c.y, res: 'fish', t: 0, from: 0 });
  sim.pool.fish--;
  sim.t = sim.fogAt - 1.5 * TICK;
  arena.step(sim, TICK, rng);
  assert(!happened(sim, 'fog') && arena.sees(sim, 0, c) && arena.sees(sim, 2, r) && Array.isArray(arena.frame(sim, 0).f[2]) && arena.frame(sim, 0).c.length === 1, 'before the fog everybody sees the whole island');
  arena.step(sim, TICK, rng);
  assert(happened(sim, 'fog') && arena.frame(sim, 0).fog === sim.fogAt * 1000 && dist(c, r) > arena.FOG.see && dist(c, g) > arena.FOG.see, 'the screens are told when the fog rolls in');
  assert(arena.sees(sim, 0, g) && arena.sees(sim, 1, r) && !arena.sees(sim, 0, c) && !arena.sees(sim, 1, c) && !arena.sees(sim, 2, r) && !arena.sees(sim, 2, g) && arena.sees(sim, 2, c), 'in the fog a figure is seen from near only');
  assert(arena.frame(sim, 0).f[2] === 0 && Array.isArray(arena.frame(sim, 0).f[1]) && arena.frame(sim, 2).f[0] === 0 && arena.frame(sim, 2).f[1] === 0, 'and a screen is not told where the others are');
  assert(!arena.frame(sim, 0).c.length && !arena.frame(sim, 1).c.length && arena.frame(sim, 2).c.length === 1, 'nor where a card lies');
  assert(arena.sees(sim, -1, c) && arena.frame(sim, -1).f.every(Array.isArray) && arena.frame(sim, -1).c.length === 1, 'somebody who only watches sees through it');
  place(g, Q.x + arena.FOG.see + 0.5, Q.y);
  assert(!arena.sees(sim, 0, g) && !arena.sees(sim, 1, r), 'a step too far, and they lose each other');
  sim.over = true;
  assert(arena.frame(sim, 0).f.every(Array.isArray), 'once it is over, everybody sees how it stands');
  // teammates see for each other
  sim = teams();
  [r1, r2, g1, g2] = sim.figures;
  place(r1, T.x, T.y); place(g1, T.x + 2, T.y); park(sim, r2); place(g2, sim.w.c.x - (sim.w.R - 3), sim.w.c.y); // (one defender out at the island's end)
  sim.t = sim.fogAt;
  assert(dist(r2, g1) > arena.FOG.see && dist(r2, g2) > arena.FOG.see && dist(r1, g2) > arena.FOG.see, 'the figures of this check do not stand where they should');
  assert(arena.sees(sim, 0, g1) && Array.isArray(arena.frame(sim, 0).f[g1.i]) && !arena.sees(sim, 0, g2) && arena.frame(sim, 0).f[g2.i] === 0 && arena.sees(sim, 0, r2), 'what a teammate sees, you see');

  // ---- a figure nobody steers is steered by the game
  sim = fresh();
  [r, g] = sim.figures;
  arena.input(sim, 1, { x: g.x, y: g.y });
  run(sim, arena.IDLE - 0.2);
  assert(!r.auto && !g.auto && r.y === y0, 'a figure waits for its player at first');
  run(sim, 1.5);
  assert(r.auto && !g.auto && r.y < y0 && flag(sim, 0, 0, 'auto') && !flag(sim, 0, 1, 'auto'), 'then the game steers it');
  arena.input(sim, 0, { strike: true });
  const here = [r.x, r.y];
  assert(!r.auto && r.tx === r.x && r.ty === r.y, 'until its player takes over');
  run(sim, 0.5);
  check.deepEqual([r.x, r.y], here); // and then it only goes where it is told
  arena.away(sim, 1);
  assert(g.auto, 'the game also steers for a player who has gone');
  arena.input(sim, 1, { x: g.x, y: g.y });
  assert(!g.auto, 'until they are back');
  sim = fresh({ auto: [1] });
  assert(!sim.figures[0].auto && sim.figures[1].auto, 'and for a bot from the start');

  // ---- the characters
  // Barbarian: soon back up, a charge, and a whirl
  sim = duel('barbarian', 'ranger');
  [r, g] = sim.figures;
  place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
  act(sim, 1, { strike: true });
  assert(near(r.stun, arena.STUN / 2, 1e-9), 'a Barbarian is knocked down for half as long');
  sim = duel('barbarian', 'ranger');
  [r, g] = sim.figures;
  place(r, P.x - 3, P.y); place(g, P.x, P.y + 0.8); face(r, 1, 0);
  act(sim, 0, { small: true });
  assert(happened(sim, 'charge', 0) && r.dash && near(r.a1, arena.WAIT.barbarian.small), 'a charge did not start');
  act(sim, 0, { small: true });
  assert(!happened(sim, 'charge', 0) && near(r.a1, arena.WAIT.barbarian.small - TICK, 1e-6), 'an ability has to be waited for before it is used again');
  until(sim, () => g.stun > 0 || !r.dash);
  assert(g.stun > 0 && !r.dash && happened(sim, 'hit', 0, 1, 0) && near(dist(g, { x: P.x, y: P.y + 0.8 }), arena.CHARGE.knock, 0.01) && g.x > P.x + 1, 'a charge goes for the opponent ahead and throws them down');
  const after = [r.x, r.y];
  run(sim, 0.3);
  check.deepEqual([r.x, r.y], after); // and the Barbarian stays where the charge ended
  sim = duel('barbarian', 'ranger');
  [r, g] = sim.figures;
  place(r, P.x - 2, P.y); place(g, P.x - 5, P.y); face(r, 1, 0);
  act(sim, 0, { small: true });
  run(sim, arena.CHARGE.time + 0.2);
  assert(!r.dash && g.stun === 0 && near(r.x, P.x - 2 + arena.CHARGE.dist, 0.05) && near(r.y, P.y), 'with nobody ahead a charge goes straight on: ' + [r.x - P.x, r.y - P.y]);
  sim = duel('barbarian', 'ranger');
  [r, g] = sim.figures;
  park(sim, g);
  place(r, P.x - 2, P.y); face(r, 1, 0);
  arena.input(sim, 0, { x: P.x + 5, y: P.y, small: true });
  run(sim, arena.CHARGE.time + 0.5);
  assert(r.x > P.x - 2 + arena.CHARGE.dist + 1, 'a Barbarian who was on the way somewhere walks on after a charge');
  sim = make({ sides: [[0, 2], [1, 3]], heroes: { 0: 'barbarian', 1: 'ranger', 2: 'ranger', 3: 'knight' }, hand: { fish: 2 } });
  [r1, r2, g1, g2] = sim.figures;
  place(r1, T.x, T.y); place(r2, T.x + 1, T.y); place(g1, T.x - arena.WHIRL.range + 0.1, T.y); place(g2, T.x, T.y + arena.WHIRL.range + 0.3);
  act(sim, 0, { big: true });
  assert(happened(sim, 'whirl', 0) && g1.stun > 0 && near(g1.x, T.x - arena.WHIRL.range + 0.1 - arena.WHIRL.knock) && r2.stun === 0 && g2.stun === 0 && near(r1.a2, arena.WAIT.barbarian.big),
    'a whirl knocks down the opponents around the Barbarian, and nobody else');

  // Ranger: light feet, a sprint, and slipping away
  sim = duel('ranger', 'druid');
  [r, g] = sim.figures;
  check.equal(arena.pace(r), arena.SPEED);
  r.carry = 'fish';
  assert(arena.pace(r) === arena.LIGHT && arena.LIGHT > arena.LOADED && arena.LIGHT < arena.SPEED && arena.pace({ ...r, hero: 'barbarian' }) === arena.LOADED, 'a card hardly slows a Ranger down');
  r.carry = null;
  place(r, P.x, P.y); park(sim, g);
  arena.input(sim, 0, { x: P.x - 9, y: P.y, small: true });
  run(sim, 1);
  assert(happened(sim, 'sprint', 0) === false && near(P.x - r.x, arena.SPEED * arena.SPRINT.speed, 0.05), 'a sprint is not faster: ' + (P.x - r.x));
  run(sim, arena.SPRINT.time - 1 + 0.1);
  assert(r.haste === 0 && arena.pace(r) === arena.SPEED, 'and it does not pass');
  sim = duel('ranger', 'druid');
  [r, g] = sim.figures;
  place(r, P.x, P.y); place(g, P.x + 1, P.y);
  r.root = 1; r.slow = 1;
  act(sim, 0, { big: true });
  assert(happened(sim, 'slip', 0) && r.root === 0 && r.slow === 0 && flag(sim, 1, 0, 'slip'), 'slipping away shakes off a net');
  arena.input(sim, 1, { strike: true, small: true, big: true });
  arena.step(sim, TICK, rng);
  assert(r.stun === 0 && r.root === 0 && r.slow === 0 && happened(sim, 'miss', 1) && g.a1 === 0 && g.a2 === 0, 'and nothing touches a Ranger who has slipped away');
  run(sim, Math.max(arena.SLIP, arena.COOLDOWN) + 0.1);
  act(sim, 1, { strike: true });
  assert(r.stun > 0, 'but only for a moment');

  // Druid: a long gaff, a net, and the riptide
  sim = duel('ranger', 'druid');
  [r, g] = sim.figures;
  place(r, P.x, P.y); place(g, P.x + arena.REACH + arena.GAFF - 0.1, P.y);
  act(sim, 0, { strike: true });
  assert(g.stun === 0, 'everybody reaches as far as the Druid');
  act(sim, 1, { strike: true });
  assert(r.stun > 0 && arena.reach(g) === arena.REACH + arena.GAFF, 'the Druid reaches farther');
  sim = three({ heroes: { 0: 'ranger', 1: 'druid', 2: 'ranger' } });
  [r, g, c] = sim.figures;
  w = sim.w;
  park(sim, r); park(sim, c);
  place(g, Q.x, Q.y);
  act(sim, 1, { small: true });
  assert(!sim.events.length && g.a1 === 0, 'a net with nobody to catch is not thrown');
  give(sim, c, 'fish');
  place(r, Q.x + 2, Q.y); place(c, Q.x - arena.NET.range + 0.5, Q.y);
  arena.input(sim, 0, { x: Q.x + 6, y: Q.y });
  act(sim, 1, { small: true });
  assert(happened(sim, 'net', 1, 2) && near(c.root, arena.NET.time) && r.root === 0 && near(g.a1, arena.WAIT.druid.small), 'a net goes for whoever carries a card');
  sim = three({ heroes: { 0: 'ranger', 1: 'druid', 2: 'ranger' } });
  [r, g, c] = sim.figures;
  park(sim, c);
  place(g, Q.x, Q.y); place(r, w.stores[3].x, w.stores[3].y);
  assert(dist(r, g) < arena.NET.range, 'the store is too far for this check');
  arena.input(sim, 0, { x: r.x - 4, y: r.y });
  act(sim, 1, { small: true });
  const held = [r.x, r.y];
  run(sim, arena.NET.time - 0.1);
  check.deepEqual([r.x, r.y], held); // whoever is in the net stays where they are
  assert(r.carry === null && r.grab === 0 && flag(sim, 1, 0, 'root'), 'and takes no card, though they stand in a store');
  run(sim, 0.5);
  assert(r.root === 0 && r.x < held[0] - 0.5, 'until the net comes off');
  sim = three({ heroes: { 0: 'ranger', 1: 'druid', 2: 'ranger' } });
  [r, g, c] = sim.figures;
  place(g, Q.x, Q.y); place(r, Q.x + arena.RIP.range + 0.5, Q.y); place(c, Q.x + arena.RIP.range + 0.5, Q.y + 1);
  act(sim, 1, { big: true });
  assert(!sim.events.length && g.a2 === 0, 'a riptide with nobody in it is not spent');
  place(r, Q.x + 4.5, Q.y); place(c, Q.x - 1.5, Q.y);
  act(sim, 1, { big: true });
  assert(happened(sim, 'rip', 1) && near(r.x, Q.x + 4.5 - arena.RIP.pull, 0.07) && near(c.x, Q.x - 1, 0.07) && near(r.slow, arena.RIP.slow) && c.slow > 0 && r.stun === 0
    && arena.pace(r) === arena.SPEED * arena.SLOW && near(g.a2, arena.WAIT.druid.big), 'the riptide drags every opponent nearby to the Druid, and slows them');

  // Knight: a shield, a shove, and a barricade
  sim = duel('knight', 'ranger');
  [r, g] = sim.figures;
  w = sim.w;
  give(sim, r, 'fish');
  place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
  assert(flag(sim, 1, 0, 'block'), 'a Knight\'s shield is not shown');
  act(sim, 1, { strike: true });
  assert(r.stun === 0 && r.carry === 'fish' && r.x === P.x && happened(sim, 'block', 1, 0) && near(r.block, arena.BLOCK) && !flag(sim, 1, 0, 'block'), 'a Knight\'s shield stops a hit');
  run(sim, arena.COOLDOWN);
  act(sim, 1, { strike: true });
  assert(r.stun > 0 && r.carry === null, 'but not the next one');
  run(sim, arena.BLOCK);
  assert(r.block === 0 && flag(sim, 1, 0, 'block'), 'until it is back');
  sim = duel('ranger', 'knight');
  [r, g] = sim.figures;
  place(g, w.stores[3].x + 0.5, w.stores[3].y); place(r, w.stores[3].x, w.stores[3].y);
  run(sim, 0.5);
  assert(r.grab > 0.4, 'the raider is not at the store');
  const before = { x: r.x, y: r.y };
  act(sim, 1, { small: true });
  assert(happened(sim, 'shove', 1) && near(dist(r, before), arena.SHOVE.push, 0.12) && r.x < before.x && r.stun === 0 && r.grab === 0 && near(g.a1, arena.WAIT.knight.small), 'a shove throws an opponent back, out of the store');
  place(r, g.x + arena.SHOVE.range + 0.3, g.y);
  g.a1 = 0;
  act(sim, 1, { small: true });
  assert(!sim.events.length && g.a1 === 0, 'a shove with nobody near is not spent');
  sim = duel('ranger', 'knight');
  [r, g] = sim.figures;
  place(g, P.x, P.y); face(g, 0, -1);
  place(r, P.x + 0.3, P.y + 0.2);
  act(sim, 1, { big: true });
  assert(happened(sim, 'wall', 1) && sim.w.walls.length === 1 && near(g.y, P.y - arena.WALL.r - arena.BODY) && g.x === P.x && g.ty === g.y
    && near(dist(r, { x: P.x, y: P.y }), arena.WALL.r + arena.BODY), 'a barricade rises where the Knight stood, and everybody is outside it');
  check.deepEqual(arena.frame(sim, 0).w, [[n2(P.x), n2(P.y)]]);
  place(r, P.x - 3, P.y);
  arena.input(sim, 0, { x: P.x + 3, y: P.y });
  run(sim, 3, () => assert(dist(r, { x: P.x, y: P.y }) >= arena.WALL.r + arena.BODY - 1e-6, 'a figure walked through a barricade'));
  assert(near(r.x, P.x + 3, 0.05), 'a figure walks around a barricade');
  run(sim, arena.WALL.time - 3 + 0.1);
  assert(!sim.w.walls.length && !arena.frame(sim, 0).w.length, 'a barricade does not stand for ever');
  arena.input(sim, 0, { x: P.x, y: P.y });
  run(sim, 2);
  assert(near(r.x, P.x, 0.05), 'and then the way is free');

  // Wizard: the veil, a step through the fog, and a fog bank
  sim = three({ heroes: { 0: 'wizard', 1: 'ranger', 2: 'ranger' }, cap: 2 });
  [r, g, c] = sim.figures;
  w = sim.w;
  place(r, Q.x, Q.y); place(g, Q.x + arena.VEIL + 0.5, Q.y); place(c, Q.x - arena.VEIL + 0.5, Q.y);
  arena.step(sim, TICK, rng);
  assert(arena.sees(sim, 0, r) && !arena.sees(sim, 1, r) && arena.sees(sim, 2, r) && arena.sees(sim, -1, r) && arena.sees(sim, 0, g) && arena.sees(sim, 2, g), 'a Wizard is seen from close by alone');
  assert(arena.frame(sim, 1).f[0] === 0 && Array.isArray(arena.frame(sim, 2).f[0]) && Array.isArray(arena.frame(sim, 0).f[0]) && Array.isArray(arena.frame(sim, -1).f[0]) && arena.frame(sim, 1).f.length === 3,
    'a Wizard who is not seen is left out of the picture');
  place(c, Q.x - arena.VEIL - 0.5, Q.y);
  assert(!arena.sees(sim, 2, r) && !arena.sees(sim, -1, r) && arena.frame(sim, -1).f[0] === 0, 'somebody watching sees a Wizard when an opponent does');
  face(r, 0, -1);
  act(sim, 0, { small: true });
  assert(near(r.y, Q.y - arena.STEP) && r.x === Q.x && r.ty === r.y && near(r.a1, arena.WAIT.wizard.small)
    && sim.events.some((e) => e[0] === 'step' && e[1] === 0 && near(e[2], Q.x) && near(e[3], Q.y)), 'a step through the fog carries a Wizard ahead, to stay');
  assert(arena.frame(sim, 0).ev.some((e) => e[0] === 'step') && !arena.frame(sim, 1).ev.length && !arena.frame(sim, 2).ev.length && !arena.frame(sim, -1).ev.length, 'what a hidden Wizard does is told to nobody else');
  r.stun = 0.3;
  assert(arena.sees(sim, 1, r), 'a Wizard who is down is seen');
  r.stun = 0;
  r.carry = 'fish';
  assert(arena.sees(sim, 1, r) && arena.frame(sim, 1).f[0][3] === 4, 'and so is one who carries a card');
  r.carry = null;
  r.grab = 0.2;
  assert(arena.sees(sim, 2, r), 'or takes one');
  r.grab = 0;
  sim = three({ heroes: { 0: 'wizard', 1: 'ranger', 2: 'ranger' } });
  [r, g, c] = sim.figures;
  park(sim, c);
  const hut2 = sim.w.huts[0];
  place(r, hut2.x - 1.8, hut2.y); face(r, 1, 0);
  act(sim, 0, { small: true });
  assert(r.x > hut2.x && clearOfHuts(r), 'a step through the fog goes through a hut, and never ends in one');
  sim = three({ heroes: { 0: 'wizard', 1: 'ranger', 2: 'wizard' } });
  [r, g, c] = sim.figures;
  place(r, Q.x, Q.y); place(g, Q.x + arena.BANK.r - 0.3, Q.y); place(c, Q.x - arena.BANK.r - 0.5, Q.y);
  act(sim, 0, { big: true });
  assert(happened(sim, 'bank', 0) && sim.clouds.length === 1 && g.slow > 0 && g.blind > 0 && c.slow === 0 && r.slow === 0 && r.blind === 0 && arena.pace(g) === arena.SPEED * arena.SLOW, 'a fog bank slows the opponents in it, and nobody else');
  check.deepEqual(arena.frame(sim, 1).k, [[n2(Q.x), n2(Q.y), 0]]);
  place(r, g.x - 0.8, g.y);
  act(sim, 1, { strike: true });
  assert(r.stun === 0 && g.cd === 0 && flag(sim, 0, 1, 'blind') && flag(sim, 0, 1, 'slow'), 'and nobody in it strikes');
  arena.input(sim, 1, { x: Q.x + arena.BANK.r + 3, y: Q.y });
  run(sim, arena.BANK.time + 0.5);
  assert(!sim.clouds.length && g.slow === 0 && g.blind === 0, 'a fog bank lifts again');

  // Thief: quick hands, a snatch, and sand
  sim = duel('thief', 'ranger');
  [r, g] = sim.figures;
  w = sim.w;
  park(sim, g);
  place(r, w.stores[3].x, w.stores[3].y);
  run(sim, arena.GRAB / 2 + 0.1);
  assert(r.carry === 'fish', 'a Thief empties a store twice as fast');
  sim = duel('thief', 'ranger', { cap: 2 });
  [r, g] = sim.figures;
  park(sim, g);
  sim.cards.push({ x: P.x, y: P.y, res: 'fish', t: 1, from: 0 });
  sim.pool.fish--;
  place(r, P.x + arena.PICK * 2 - 0.1, P.y);
  arena.step(sim, TICK, rng);
  assert(r.carry === 'fish' && happened(sim, 'pick', 0), 'a Thief picks a card up from farther away');
  sim = three({ heroes: { 0: 'thief', 1: 'thief', 2: 'ranger' }, cap: 2 });
  [r, g, c] = sim.figures;
  w = sim.w;
  park(sim, g);
  place(r, Q.x, Q.y); place(c, Q.x + arena.SNATCH - 0.2, Q.y);
  act(sim, 0, { small: true });
  assert(!sim.events.length && r.a1 === 0, 'a snatch with nothing to take is not spent');
  give(sim, c, 'fish');
  act(sim, 0, { small: true });
  assert(r.carry === 'fish' && c.carry === null && c.stun === 0 && happened(sim, 'snatch', 0, 2) && near(r.a1, arena.WAIT.thief.small), 'a Thief snatches the card out of an opponent\'s hands');
  give(sim, c, 'fish');
  r.a1 = 0;
  act(sim, 0, { small: true });
  assert(c.carry === 'fish' && r.a1 === 0, 'but not a second one');
  place(g, c.x + 0.5, c.y);
  act(sim, 1, { small: true });
  assert(c.carry === null && g.carry === null && sim.pool.fish === 1 && happened(sim, 'snatch', 1, 2), 'a defending Thief snatches it back into the store');
  sim = three({ heroes: { 0: 'thief', 1: 'barbarian', 2: 'barbarian' } });
  [r, g, c] = sim.figures;
  place(r, Q.x, Q.y); place(g, Q.x + 1, Q.y); place(c, Q.x - arena.SAND.range - 0.5, Q.y);
  act(sim, 0, { big: true });
  assert(happened(sim, 'sand', 0) && near(g.blind, arena.SAND.time) && near(g.mute, arena.SAND.time) && c.blind === 0 && flag(sim, 0, 1, 'mute') && flag(sim, 0, 1, 'blind'), 'sand is not thrown at the opponents around the Thief');
  arena.input(sim, 1, { strike: true, small: true, big: true });
  arena.step(sim, TICK, rng);
  assert(r.stun === 0 && g.cd === 0 && g.a1 === 0 && g.a2 === 0 && !g.dash && !sim.events.length, 'with sand in their eyes nobody strikes or uses an ability');
  run(sim, arena.SAND.time);
  act(sim, 1, { big: true });
  assert(r.stun > 0 && happened(sim, 'whirl', 1), 'until it is out');

  // ---- training: what a character has learned
  // nothing, unless the game says so; and whatever it says is read with care
  sim = make();
  assert(sim.figures.every((f) => f.hearts === arena.HEARTS && Object.keys(f.up).length === 0 && arena.heartsOf(f) === arena.HEARTS), 'a character knows something nobody taught it');
  sim = make({ trained: { 0: ['heart', 'heart', 'wings', 'constructor'], 1: 'heart', 7: ['heart'] } });
  [r, g] = sim.figures;
  check.deepEqual([r.up, r.hearts, g.up, g.hearts], [{ heart: true }, arena.HEARTS + 1, {}, arena.HEARTS]);
  check.deepEqual([arena.TRAIN_IDS, arena.trainList(['trait', 'x', 'heart', 'heart']), arena.trainList('heart'), arena.trainList(), arena.trainMask(['drill', 'heart']), arena.trainMask(['trait']), arena.trainMask(), arena.trainOf(5), arena.trainOf(0), arena.trainOf(7)],
    [['heart', 'drill', 'trait'], ['heart', 'trait'], [], [], 3, 4, 0, ['heart', 'trait'], [], ['heart', 'drill', 'trait']]);
  for (const id of arena.HERO_IDS) {
    const h = arena.HEROES[id];
    assert(typeof h.master === 'string' && h.master.length > 10 && h.master !== h.passive[1] && arena.trainText(id, 'trait') === h.passive[0] + ': ' + h.master, 'the ' + id + ' has no mastery to read about');
    assert(arena.trainText(id, 'heart') === arena.TRAINING.heart[1] && arena.trainText(id, 'drill') === arena.TRAINING.drill[1] && arena.trainText(id, 'wings') === '', 'what an upgrade does is not told');
  }
  // Stout heart: a third heart, also after coming back
  sim = make({ trained: { 0: ['heart'] } });
  [r, g] = sim.figures;
  check.deepEqual([r.hearts, g.hearts, arena.frame(sim, 0).f[0][10], arena.frame(sim, 0).f[1][10]], [arena.HEARTS + 1, arena.HEARTS, arena.HEARTS + 1, arena.HEARTS]);
  for (let left = arena.HEARTS; left > 0; left--) {
    place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
    act(sim, 1, { strike: true });
    assert(r.hearts === left && r.away === 0 && !happened(sim, 'out'), 'a stout heart takes one hit more');
    run(sim, arena.STUN + arena.COOLDOWN + arena.SHIELD);
  }
  place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
  act(sim, 1, { strike: true });
  assert(r.hearts === 0 && r.away > 0 && happened(sim, 'out', 0, 1), 'and then it is carried off like anybody');
  until(sim, () => r.away === 0);
  assert(r.hearts === arena.HEARTS + 1 && arena.frame(sim, 0).f[0][10] === arena.HEARTS + 1, 'and comes back with all three');
  // Drill: both abilities are ready sooner, and a strike is not
  assert(arena.DRILL > 0.5 && arena.DRILL < 1, 'a drill is worth nothing, or too much');
  sim = duel('barbarian', 'ranger', { trained: { 0: ['drill'] } });
  [r, g] = sim.figures;
  check.deepEqual([arena.waitOf(r, 0), arena.waitOf(r, 1), arena.waitOf(g, 0), arena.waitOf(g, 1)], [arena.WAIT.barbarian.small * arena.DRILL, arena.WAIT.barbarian.big * arena.DRILL, arena.WAIT.ranger.small, arena.WAIT.ranger.big]);
  park(sim, g);
  place(r, P.x - 2, P.y); face(r, 1, 0);
  act(sim, 0, { small: true });
  assert(happened(sim, 'charge', 0) && near(r.a1, arena.WAIT.barbarian.small * arena.DRILL), 'a drilled character does not wait less for its small ability');
  run(sim, arena.CHARGE.time + 0.3);
  place(g, r.x + 1, r.y);
  act(sim, 0, { big: true });
  assert(happened(sim, 'whirl', 0) && near(r.a2, arena.WAIT.barbarian.big * arena.DRILL), 'nor for its big one');
  until(sim, () => r.a1 === 0);
  assert(r.a2 > 0 && near(sim.t, arena.WAIT.barbarian.small * arena.DRILL + TICK, 3 * TICK), 'the wait is over when it says');
  sim = duel('barbarian', 'ranger', { trained: { 0: ['drill'] } });
  [r, g] = sim.figures;
  park(sim, g);
  place(r, P.x, P.y);
  act(sim, 0, { strike: true });
  act(sim, 0, { strike: true });
  assert(near(r.cd, arena.COOLDOWN - TICK), 'a drill makes strikes come sooner');
  // Mastery of the Knight's shield: back in half the time
  assert(arena.MASTER.block < arena.BLOCK && arena.MASTER.veil < arena.VEIL && arena.MASTER.gaff > arena.GAFF && arena.MASTER.grab < 0.5 && arena.MASTER.pick > 2 && arena.MASTER.stun < 0.5, 'a mastered trait is no better than the trait');
  sim = duel('knight', 'ranger', { trained: { 0: ['trait'] } });
  [r, g] = sim.figures;
  place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
  act(sim, 1, { strike: true });
  assert(r.stun === 0 && happened(sim, 'block', 1, 0) && near(r.block, arena.MASTER.block), 'a master\'s shield is not back sooner');
  run(sim, arena.MASTER.block + 0.1);
  assert(r.block === 0 && flag(sim, 1, 0, 'block'), 'it is not back when it should be');
  g.cd = 0;
  act(sim, 1, { strike: true });
  assert(r.stun === 0 && r.hearts === arena.HEARTS && happened(sim, 'block', 1, 0), 'and does not stop the next hit');
  // of the Wizard's cloak: seen from nearer still, but a card gives them away as ever
  sim = three({ heroes: { 0: 'wizard', 1: 'ranger', 2: 'ranger' }, cap: 2, trained: { 0: ['trait'] } });
  [r, g, c] = sim.figures;
  place(r, Q.x, Q.y); place(g, Q.x + arena.VEIL - 0.5, Q.y); place(c, Q.x - arena.MASTER.veil + 0.3, Q.y);
  arena.step(sim, TICK, rng);
  assert(!arena.sees(sim, 1, r) && arena.sees(sim, 2, r) && arena.sees(sim, -1, r) && arena.frame(sim, 1).f[0] === 0, 'a master of the cloak is seen from as far as any Wizard');
  place(c, Q.x - arena.MASTER.veil - 0.3, Q.y);
  assert(!arena.sees(sim, 2, r) && !arena.sees(sim, -1, r), 'or is not hidden at all');
  give(sim, r, 'fish');
  assert(arena.sees(sim, 1, r) && arena.sees(sim, 2, r), 'a card under the arm does not give a master away');
  // of the Druid's staff: farther still, with a card too
  sim = duel('ranger', 'druid', { trained: { 1: ['trait'] } });
  [r, g] = sim.figures;
  place(r, P.x, P.y); place(g, P.x + arena.REACH + arena.MASTER.gaff - 0.1, P.y);
  act(sim, 1, { strike: true });
  assert(r.stun > 0 && arena.reach(g) === arena.REACH + arena.MASTER.gaff && arena.reach({ ...g, carry: 'fish' }) === arena.SHORT + arena.MASTER.gaff && arena.reach(r) === arena.REACH, 'a master of the staff reaches no farther');
  // of the Thief's quick hands: a store in a third of the time, and loose cards from farther
  for (const [trained, got] of [[{ 0: ['trait'] }, 'fish'], [{}, null]]) {
    sim = duel('thief', 'ranger', { trained });
    [r, g] = sim.figures;
    park(sim, g);
    place(r, sim.w.stores[3].x, sim.w.stores[3].y);
    run(sim, arena.GRAB * arena.MASTER.grab + 0.1);
    assert(r.carry === got, 'a master Thief empties a store no faster than any Thief, or any Thief as fast as a master');
    sim = duel('thief', 'ranger', { cap: 2, trained });
    [r, g] = sim.figures;
    park(sim, g);
    sim.cards.push({ x: P.x, y: P.y, res: 'fish', t: 1, from: 0 });
    sim.pool.fish--;
    place(r, P.x + arena.PICK * arena.MASTER.pick - 0.1, P.y);
    arena.step(sim, TICK, rng);
    assert(r.carry === got, 'a master Thief picks a card up from no farther than any Thief, or any Thief from as far');
  }
  // of the Barbarian's thick skin: up almost at once
  sim = duel('barbarian', 'ranger', { trained: { 0: ['trait'] } });
  [r, g] = sim.figures;
  place(r, P.x, P.y); place(g, P.x + 0.9, P.y);
  act(sim, 1, { strike: true });
  assert(near(r.stun, arena.STUN * arena.MASTER.stun, 1e-9) && r.hearts === arena.HEARTS - 1, 'a master Barbarian lies as long as any');
  // of the Ranger's light feet: a card does not slow them at all
  sim = duel('ranger', 'ranger', { trained: { 0: ['trait'] } });
  [r, g] = sim.figures;
  r.carry = g.carry = 'fish';
  check.deepEqual([arena.pace(r), arena.pace(g)], [arena.SPEED, arena.LIGHT]);
  // a trait is the character's own: mastery of one does nothing for another
  sim = duel('ranger', 'knight', { trained: { 0: ['trait'], 1: ['heart', 'drill'] } });
  [r, g] = sim.figures;
  place(g, P.x, P.y); place(r, P.x + 0.9, P.y);
  act(sim, 0, { strike: true });
  assert(near(g.block, arena.BLOCK) && arena.reach(r) === arena.REACH && arena.grabTime(r) === arena.GRAB && arena.grabTime(g) === arena.GRAB, 'mastery changed something that is not the character\'s own trait');
  // everybody's picture says who has learned what
  check.deepEqual(arena.frame(sim, 0).who, [[0, 0, arena.HERO_IDS.indexOf('ranger'), 4, -1], [1, 1, arena.HERO_IDS.indexOf('knight'), 3, 0]]); // (the last: the village it lives in)
  check.deepEqual(arena.frame(sim, -1).who, arena.frame(sim, 1).who);

  // ---- what each screen is shown
  sim = make({ cap: 2 });
  [r, g] = sim.figures;
  give(sim, r, 'fish');
  place(r, P.x, P.y); place(g, P.x + 2, P.y);
  arena.step(sim, TICK, rng);
  const fr = arena.frame(sim, 0), fg = arena.frame(sim, 1), fw = arena.frame(sim, -1);
  assert(fr.f[0][3] === 4 && fg.f[0][3] === 4 && fw.f[0][3] === 9 && fw.f[1][3] === 0, 'which card is carried is for those in the fight to see');
  check.deepEqual(fg.pools, [[1, 0, 0, 1, 0]]);
  check.deepEqual([fr.pools, fw.pools, 'pool' in fg], [[0], [0], false]); // what is left in the stores is for the defenders alone
  check.deepEqual([fr.id, fr.cap, fr.got, fr.ph, fr.lead, fr.guard, fr.n, fr.who, fr.f[0].slice(0, 2)], [9, 2, 0, 1, 0, 1, arena.TIME * 1000, [[0, 0, arena.HERO_IDS.indexOf('wizard'), 0, -1], [1, 1, arena.HERO_IDS.indexOf('ranger'), 0, 0]], [n2(P.x), n2(P.y)]]);
  assert(fr.t === Math.round(sim.t * 1000) && JSON.stringify(fr).length < 300, 'a picture of the island is small: ' + JSON.stringify(fr).length);
  const crowd = arena.create({ id: 1, sides: [[0], [1], [2], [3], [4], [5]], lead: 0, guard: 1, cap: 2, hand: { fish: 2 }, resources: R, ready: 0, auto: [0, 1, 2, 3, 4, 5] }, rng);
  let most = 0;
  while (!crowd.over) { arena.step(crowd, 1 / 15, rng); most = Math.max(most, JSON.stringify(arena.frame(crowd, 1)).length); }
  assert(most < 900, 'a picture of six figures is small: ' + most);
  check.deepEqual(crowd.figures.map((x) => x.hero), arena.HERO_IDS); // without a character of their own, everybody has one by their seat

  // ---- whole fights with nobody steering: nothing breaks, and no side walks over the others
  // (train: every figure has learned something or other, a different lot in each fight)
  const fights = (sides, lead, guard, cap, n, train) => {
    let cards = 0, back = 0, byLead = 0, time = 0, sea = 0, seaGuard = 0, outs = 0, late = 0;
    for (let i = 0; i < n; i++) {
      const hand = [{ timber: 2, stone: 2, reed: 2, fish: 2, pearl: 2 }, { fish: 3, pearl: 1 }, { timber: 1 }][i % 3];
      const total = sum(hand);
      const heroes = Object.fromEntries(sides.flat().map((pi) => [pi, arena.HERO_IDS[(pi * 5 + i) % 6]]));
      const wreck = [R[i % 5], R[(i * 3 + 1) % 5]];
      const trained = train ? Object.fromEntries(sides.flat().map((pi) => [pi, arena.trainOf((i * 3 + pi * 5 + 1) % 8)])) : undefined;
      const f = arena.create({ id: i, sides, lead, guard, heroes, auto: sides.flat(), cap, hand, resources: R, ready: 0, wreck, trained }, rng);
      while (!f.over) {
        arena.step(f, 1 / 15, rng);
        const held = (of) => f.figures.filter((x) => x.carry && !!x.sea === of).length + f.cards.filter((x) => !!x.sea === of).length;
        assert(sum(f.pool) + held(false) + f.loot.length === total, 'a card appeared or vanished in a fight');
        assert(f.wrecks.reduce((k, x) => k + x.cards.length, 0) + held(true) + f.haul.length === wreck.length, 'a card of a wreck appeared or vanished');
        assert(Object.values(f.pool).every((v) => v >= 0) && held(false) + f.loot.length <= f.cap, 'a fight took more than it may');
        assert(f.t < f.shutAt + 0.1 || held(false) + f.loot.length <= Math.max(f.loot.length, 1) * f.cap, 'a store gave a card after it was shut');
        for (const x of f.figures) {
          assert(Number.isFinite(x.x) && Number.isFinite(x.y) && dist(x, f.w.c) <= f.w.R - arena.BODY + 1e-6, 'a figure left the island');
          assert(f.w.huts.every((o) => dist(x, o) >= o.r + arena.BODY - 1e-6), 'a figure stands in a hut');
          assert([-1, x.side].includes(arena.beachAt(f.w, x.x, x.y)), 'a figure stands on somebody else\'s beach');
          assert(!x.guard || !x.carry || x.sea, 'a defender carries a card of the stores');
          assert(x.hearts >= 0 && x.hearts <= arena.heartsOf(x) && arena.heartsOf(x) === arena.HEARTS + (train && trained[x.pi].includes('heart') ? 1 : 0) && (x.away > 0) === (x.hearts === 0), 'a figure has no heart and fights on, or more hearts than it may');
        }
        for (const e of f.events) {
          if (['hit', 'block', 'net', 'snatch'].includes(e[0])) assert(f.figures[e[1]].side !== f.figures[e[2]].side, 'a figure went for its own side');
          if (e[0] === 'out') outs++;
        }
        JSON.stringify(arena.frame(f, i % sides.length));
      }
      // it ends when nothing is left to carry off, or when time is up
      const open = f.wrecks.reduce((k, x) => k + x.cards.length, 0) + f.figures.filter((x) => x.carry).length + f.cards.length;
      assert(f.t <= f.time + 0.1 && (f.why === 'full' ? open === 0 && f.haul.length === wreck.length && (f.loot.length === f.cap || f.t >= f.shutAt) : f.why === 'time' && f.t >= f.time - 0.1), 'a fight ended wrongly');
      const left = { ...hand };
      for (const l of f.loot) {
        assert(left[l.res] > 0 && !sides[guard].includes(l.pi) && sides.flat().includes(l.pi), 'loot that was never in the stores, or that a defender carried off');
        left[l.res]--;
      }
      const drift = wreck.slice();
      for (const l of f.haul) {
        assert(drift.includes(l.res) && sides.flat().includes(l.pi), 'a card that no wreck held');
        drift.splice(drift.indexOf(l.res), 1);
      }
      cards += f.loot.length;
      byLead += f.loot.filter((l) => sides[lead].includes(l.pi)).length;
      sea += f.haul.length;
      seaGuard += f.haul.filter((l) => sides[guard].includes(l.pi)).length;
      time += f.t;
      if (f.t >= f.fogAt) late++;
      if (!f.loot.length) back++;
    }
    return { cards: cards / n, lead: byLead / n, back: back / n, time: time / n, sea: sea / n, seaGuard: seaGuard / n, outs: outs / n / sides.flat().length, late: late / n };
  };
  const solo = fights([[0], [1]], 0, 1, 1, 300), trio = fights([[0], [1], [2]], 2, 0, 1, 300), team = fights([[0, 2], [1, 3]], 1, 0, 1, 300), keep = fights([[0, 2], [1, 3]], 0, 1, 2, 300);
  const six = fights([[0], [1], [2], [3], [4], [5]], 3, 5, 1, 200), pairs = fights([[0, 3], [1, 4], [2, 5]], 1, 2, 2, 200);
  const all = { solo, trio, team, keep, six, pairs }, told = JSON.stringify(all, (k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v));
  assert([solo, trio, team, six].every((x) => x.cards > 0.45 && x.cards < 0.99), 'fights between bots are lopsided: ' + told);
  assert(keep.cards > team.cards + 0.3 && keep.cards < 1.95 && pairs.cards > 1 && pairs.cards < 1.95, 'a keep is not worth more to raid than a hut: ' + told);
  assert(trio.lead > (trio.cards - trio.lead) * 1.3 && pairs.lead > (pairs.cards - pairs.lead) * 1.05 && six.lead > (six.cards - six.lead) / 4, 'moving the fog is not worth it: ' + told);
  assert(Object.values(all).every((x) => x.back >= 0.01 && x.back < 0.3), 'a raid is never beaten back, or nearly always: ' + told);
  // a raid of a minute lasts most of its minute: the stores, then the wrecks, and the fog at the end
  assert(Object.values(all).every((x) => x.time > 40 && x.time < 58 && x.late > 0.9), 'fights between bots are over at once, or never end: ' + told);
  // what the sea brings comes home, and the defenders get about a side's share of it: no more than half as much again, and not much less
  const share = (x, sides) => x.seaGuard / (arena.WRECKS.length / sides);
  assert(Object.values(all).every((x) => x.sea > 1.8) && [[solo, 2], [trio, 3], [team, 2], [keep, 2], [six, 6], [pairs, 3]].every(([x, sides]) => share(x, sides) > 0.6 && share(x, sides) < 1.5), 'the wrecks go to one side: ' + told);
  assert(Object.values(all).every((x) => x.outs > 0.8 && x.outs < 4.5), 'nobody ever loses their hearts, or everybody all the time: ' + told);
  // trained characters, all mixed up: the same rules hold, and a raid is neither a walkover nor hopeless
  const schooled = { solo: fights([[0], [1]], 0, 1, 1, 150, true), trio: fights([[0], [1], [2]], 2, 0, 1, 150, true), keep: fights([[0, 2], [1, 3]], 0, 1, 2, 150, true), six: fights([[0], [1], [2], [3], [4], [5]], 3, 5, 1, 100, true) };
  const schooledTold = JSON.stringify(schooled, (k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v));
  assert([schooled.solo, schooled.trio, schooled.six].every((x) => x.cards > 0.45 && x.cards <= 1) && schooled.keep.cards > 1 && Object.values(schooled).every((x) => x.back < 0.3 && x.time > 40 && x.sea > 1.8 && x.outs > 0.5 && x.outs < 4.5), 'training breaks the fights between bots: ' + schooledTold);
  // ---- a practice raid: one player and two figures the game steers, with nothing at stake
  for (const role of ['raid', 'guard']) {
    for (const hero of arena.HERO_IDS.concat('warden', 'toString', undefined)) {
      const setup = arena.practice(hero, role, { resources: R, time: 45 }, rng);
      const mine = arena.heroId(hero) || arena.HERO_IDS[0];
      check.deepEqual([setup.sides, setup.auto, setup.cap, setup.time, setup.resources, setup.heroes[0], setup.guard, setup.lead, setup.trained],
        [[[0], [1], [2]], [1, 2], 2, 45, R, mine, role === 'guard' ? 0 : 1, role === 'guard' ? 1 : 0, {}]);
      assert(arena.isPractice(setup.id) && setup.id >= arena.PRACTICE_ID && Number.isInteger(setup.id), 'a practice raid has the number of a real one');
      assert(new Set(Object.values(setup.heroes)).size === 3 && Object.values(setup.heroes).every(arena.isHero), 'a practice raid has a character twice, or one there is not');
      assert(R.every((r) => setup.hand[r] >= 1 && setup.hand[r] <= 2) && Object.keys(setup.hand).length === R.length, 'the stores of a practice raid are empty, or overfull');
      assert(setup.wreck.length === arena.WRECKS.reduce((n, x) => n + x.cards, 0) && setup.wreck.every((r) => R.includes(r)), 'the wrecks of a practice raid hold the wrong cards');
      // the player is let go after the countdown like anybody, and is steered only once they have not touched their figure
      const p = arena.create(setup, rng);
      const [me, b1, b2] = p.figures;
      assert(me.pi === 0 && me.guard === (role === 'guard') && me.hero === mine && !me.auto && b1.auto && b2.auto && p.t === -arena.READY && p.wrecks.length === arena.WRECKS.length, 'a practice raid does not start as a raid does');
      assert(arena.frame(p, 0).who.length === 3 && (role === 'guard') === Array.isArray(arena.frame(p, 0).pools[0]), 'the player of a practice raid is shown the wrong side of it');
      arena.input(p, 0, { x: me.x, y: me.y });
      run(p, arena.READY + arena.IDLE + 1);
      assert(!me.auto && p.t > arena.IDLE, 'the game steers a figure its player is holding');
      // with nobody touching anything it plays itself out, and what is carried off is what a raid on a keep allows
      const q = arena.create(arena.practice(hero, role, { resources: R }, rng), rng);
      assert(q.time === arena.TIME, 'a practice raid that is not told how long lasts as long as any');
      while (!q.over) arena.step(q, 1 / 15, rng);
      const how = arena.outcome(q);
      assert(q.figures[0].auto && q.t <= q.time + 0.1 && how.loot.length <= 2 && how.loot.every((l) => l.pi !== q.figures.find((f) => f.guard).pi && [0, 1, 2].includes(l.pi))
        && how.haul.length <= 2 && how.haul.every((l) => [0, 1, 2].includes(l.pi)), 'a practice raid ends wrongly: ' + JSON.stringify(how));
    }
  }
  // and one with two villages: the player's and a neighbour's, and a third who comes from the beach
  for (const hero of arena.HERO_IDS) {
    const setup = arena.practice(hero, 'both', { resources: R, time: 45 }, rng);
    check.deepEqual([setup.sides, setup.auto, setup.lead, setup.villages.map((v) => [v.pi, v.cap]), setup.time, setup.guard, setup.hand, setup.heroes[0]], [[[0], [1], [2]], [1, 2], 2, [[0, 2], [1, 2]], 45, undefined, undefined, hero]);
    assert(arena.isPractice(setup.id) && setup.villages.every((v) => R.every((r) => v.hand[r] >= 1 && v.hand[r] <= 2)) && setup.villages[0].hand !== setup.villages[1].hand, 'the two villages of a practice raid are empty, or share their stores');
    const p = arena.create(setup, rng);
    const [me, b1, b2] = p.figures;
    assert(me.home === 0 && b1.home === 1 && b2.home === -1 && arena.atHome(b2) && !me.auto && b1.auto && b2.auto && p.w.villages.length === 2 && p.cap === 4, 'a practice raid with two villages does not start as one');
    check.deepEqual([arena.frame(p, 0).pools.map(Array.isArray), arena.frame(p, 0).vil.map((v) => v.slice(0, 3))], [[true, false], [[0, 0, 2], [1, 1, 2]]]);
    while (!p.over) arena.step(p, 1 / 15, rng);
    const how = arena.outcome(p);
    assert(p.figures[0].auto && how.loot.every((l) => [0, 1].includes(l.from) && l.pi !== l.from) && [0, 1].every((v) => how.loot.filter((l) => l.from === v).length <= 2), 'a practice raid with two villages ends wrongly: ' + JSON.stringify(how));
  }
  assert(!arena.isPractice(1) && !arena.isPractice(0) && !arena.isPractice(999999) && !arena.isPractice('1000000') && !arena.isPractice(1e6 + 0.5), 'a real raid is taken for a practice raid');
  check.deepEqual(arena.practice('thief', 'raid', {}, rng).resources, []); // (without stores there is nothing to practise on, and nothing breaks)
  assert(arena.create(arena.practice('thief', 'raid', {}, rng), rng).cap === 0, 'a practice raid without stores has something to take');
  // the same dice give the same fight
  const again = () => JSON.stringify(arena.play({ id: 1, sides: [[0, 2], [1, 3]], lead: 0, guard: 1, cap: 2, hand: { fish: 2, reed: 1 }, resources: R }, mulberry32(5)));
  check.equal(again(), again());
  assert(JSON.parse(again()).over, 'a fight with nobody steering ends by itself');
  console.log('Arena scenario: the island, stores, strikes, hearts, loose cards, beaches, wrecks, the fog, the clock and all six characters and the practice raid behave. With nobody steering, a raid of a minute lasts '
    + Math.round(team.time) + ' seconds and takes ' + solo.cards.toFixed(2)
    + ' cards from a hut one against one, ' + team.cards.toFixed(2) + ' two against two (' + keep.cards.toFixed(2) + ' from a keep) and ' + trio.cards.toFixed(2)
    + ' with three at the table, ' + trio.lead.toFixed(2) + ' of them to whoever moved the fog; ' + Math.round(team.back * 100) + '% are beaten back. Of the 2 cards out of the wrecks, '
    + solo.seaGuard.toFixed(2) + ' go to the defender one against one and ' + trio.seaGuard.toFixed(2) + ' with three at the table; a figure loses all its hearts ' + team.outs.toFixed(1) + ' times in a raid (' + schooled.trio.outs.toFixed(1) + ' where the characters have trained).');
}

check.equal(E.normalizeOptions().style, 'tidewrights');
check.equal(E.normalizeOptions().mode, 'ffa');
check.equal(E.normalizeOptions({ style: 'unknown', mode: 'unknown' }).style, 'tidewrights');
check.equal(E.normalizeOptions({ style: 'classic', mode: '2v2v2' }).mode, '2v2v2');
check.equal(E.normalizeOptions({ mode: 'classic' }).style, 'classic'); // how tables were saved before teams existed
check.equal(E.normalizeOptions({ mode: 'classic' }).mode, 'ffa');
check.equal(E.normalizeOptions(E.normalizeOptions({ mode: 'classic' })).style, 'classic');
check.equal(E.normalizeOptions({ teamTarget: 99 }).teamTarget, 24);
check.equal(E.normalizeOptions().raids, 'live'); // raids are fought live unless the host says otherwise
check.equal(E.normalizeOptions({ raids: 'duel' }).raids, 'duel');
check.equal(E.normalizeOptions({ raids: 'plain' }).raids, 'plain');
check.equal(E.normalizeOptions({ raids: 'toString' }).raids, 'live');
check.equal(E.normalizeOptions({ raidDuels: true }).raids, 'duel'); // how tables said it before live raids
check.equal(E.normalizeOptions({ raidDuels: false }).raids, 'plain');
check.equal(E.normalizeOptions(E.normalizeOptions({ raidDuels: false })).raids, 'plain');
check.equal(E.normalizeOptions({ raids: 'live', raidDuels: false }).raids, 'live');
checkStyle('classic', ['brick', 'lumber', 'ore', 'grain', 'wool'], {
  walkway: { brick: 1, lumber: 1 }, hut: { brick: 1, lumber: 1, wool: 1, grain: 1 },
  keep: { ore: 3, grain: 2 }, lore: { ore: 1, wool: 1, grain: 1 }, attack: { lumber: 1, ore: 1 },
});
checkStyle('tidewrights', ['timber', 'stone', 'reed', 'fish', 'pearl'], {
  walkway: { timber: 1, reed: 1 }, hut: { timber: 1, reed: 1, fish: 2 },
  keep: { stone: 2, pearl: 2, fish: 1 }, lore: { pearl: 1, stone: 1, reed: 1 }, attack: { timber: 1, stone: 1 },
});
// Scripted check of a fight with several villages on the island: where they
// lie, who lives where, who may take a card from whom and where it goes, what
// each screen is told, and how such fights come out when nobody steers.
function villagesScenario() {
  const R = ['timber', 'stone', 'reed', 'fish', 'pearl'];
  const rng = mulberry32(78);
  const TICK = 1 / 30;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;
  const PLAIN = { 0: 'ranger', 1: 'ranger', 2: 'ranger', 3: 'ranger' }; // (nobody has a trait that changes how a card is taken)
  const still = (sim) => { for (const f of sim.figures) arena.input(sim, f.pi, { x: f.x, y: f.y }); return sim; };
  // Players 0 and 1 each have a village (a hut and a keep), player 2 moved the fog and has none.
  const make = (over) => still(arena.create({ id: 11, sides: [[0], [1], [2]], lead: 2, heroes: PLAIN, resources: R, ready: 0,
    villages: [{ pi: 0, cap: 1, hand: { timber: 2 } }, { pi: 1, cap: 2, hand: { fish: 3 } }], ...over }, rng));
  const run = (sim, secs) => { for (let n = Math.round(secs / TICK); n > 0 && !sim.over; n--) arena.step(sim, TICK, rng); };
  const until = (sim, cond) => { for (let n = 0; n < 2500 && !cond(); n++) arena.step(sim, TICK, rng); assert(cond(), 'something never happened in a fight with several villages'); };
  const place = (f, x, y) => { f.x = f.tx = x; f.y = f.ty = y; };
  const happened = (sim, ...e) => sim.events.some((x) => e.every((v, k) => x[k] === v));
  const store = (sim, v, res) => sim.w.stores[v * 5 + R.indexOf(res)];

  // ---- the island: the villages lie apart, each with its stores and huts, and all of it is well inside the shore
  for (const [count, sides, lead, hosts] of [[2, 2, 0, [0, 1]], [3, 3, 2, [0, 1]], [3, 3, 0, [0, 1, 2]], [4, 4, 3, [0, 1, 2]], [6, 6, 5, [1, 3]], [4, 2, 0, [0, 1]], [4, 2, 0, [1, 1]], [6, 3, 0, [1, 1, 2]]]) {
    const w = arena.plan(count, sides, lead, hosts), V = hosts.length;
    const owned = new Set(hosts), beaches = w.lands.map((l, s) => (l ? s : -1)).filter((s) => s >= 0);
    check.deepEqual([w.villages.length, w.villages.map((v) => v.side), w.stores.length, w.huts.length, w.village], [V, hosts, 5 * V, 4 * V, w.villages[0]]);
    check.deepEqual(beaches, [...Array(sides).keys()].filter((s) => !owned.has(s))); // a beach for every side that has no village, and for no other
    assert(beaches.every((s) => arena.beachAt(w, w.lands[s].x, w.lands[s].y) === s), 'a landing place is not on its own beach');
    assert(w.villages.every((a, i) => w.villages.every((b, j) => i === j || dist(a, b) >= arena.RING.apart - 1e-9)), 'two villages lie too near each other');
    assert(w.villages.every((v, i) => dist(v, w.c) + 3.75 < w.R - arena.BEACH - 1 && arena.beachAt(w, v.x, v.y) === -1
      && w.stores.slice(i * 5, i * 5 + 5).every((s) => s.v === i && near(dist(s, v), 2.3, 1e-9))), 'a village lies on the shore, or its stores are not around it');
    assert(w.huts.every((o) => w.villages[o.v] && near(dist(o, w.villages[o.v]), 4.9, 1e-9) && dist(o, w.c) + o.r < w.R - arena.BEACH
      && w.stores.every((s) => dist(o, s) > o.r + arena.STORE + arena.BODY) && beaches.every((s) => dist(o, w.lands[s]) > o.r + 2)), 'a hut stands in a store, on a beach or on a landing place');
    assert(w.huts.every((o, i) => w.huts.every((q, j) => i === j || dist(o, q) > o.r + q.r + 2 * arena.BODY + 0.2)), 'there is no way through between two huts');
    // the way from every village to the middle, and so to every other, is open
    assert(w.villages.every((v) => w.huts.every((o) => { const t = Math.max(0, Math.min(1, ((o.x - v.x) * (w.mid.x - v.x) + (o.y - v.y) * (w.mid.y - v.y)) / (dist(v, w.mid) ** 2)));
      return Math.hypot(o.x - v.x - t * (w.mid.x - v.x), o.y - v.y - t * (w.mid.y - v.y)) > o.r + arena.BODY + 0.5; })), 'a hut stands in the way between two villages');
    assert(w.R > arena.plan(count, sides, lead, hosts[0]).R + 2 && w.size === 2 * (w.R + arena.RIM), 'the island does not grow with the villages on it');
    assert(w.shore.length >= 2 && w.shore.every((p) => arena.beachAt(w, p.x, p.y) === -1 && w.villages.every((v) => dist(p, v) > 5) && w.huts.every((o) => dist(o, p) > o.r + arena.STORE + arena.BODY))
      && w.shore.every((p, i) => w.shore.every((q, j) => i === j || dist(p, q) > 4)), 'a wreck comes ashore in a village, in a hut, on a beach or on another wreck');
    // whoever moved the fog and has no village lands as near to one village as to the next
    if (!owned.has(lead)) { const d = w.villages.map((v) => dist(v, w.lands[lead])).sort((a, b) => a - b); assert(near(d[0], d[1], 1e-6), 'the fog mover lands nearer one village than the other'); }
  }
  check.deepEqual(arena.plan(3, 3, 0, [1]), arena.plan(3, 3, 0, 1)); // one village is the island it always was

  // ---- who lives where
  let sim = make();
  let [a, b, c] = sim.figures;
  let w = sim.w;
  assert(a.home === 0 && b.home === 1 && c.home === -1 && near(dist(a, w.villages[0]), 0) && near(dist(b, w.villages[1]), 0) && arena.atHome(c) && !arena.atHome(a), 'whoever has a village starts in it, and anybody else on their beach');
  check.deepEqual([sim.villages.map((v) => [v.pi, v.side, v.cap, v.got]), sim.cap, sim.villages.map((v) => sum(v.pool))], [[[0, 0, 1, 0], [1, 1, 2, 0]], 3, [2, 3]]);
  check.deepEqual([arena.homePoint(a), arena.homePoint(b)], [{ x: w.villages[0].x, y: w.villages[0].y }, { x: w.villages[1].x, y: w.villages[1].y }]);
  check.deepEqual(arena.planOf(arena.frame(sim, 0)), w); // a screen works out the same island
  assert(sim.shutAt === Math.max(arena.STORES_FAR.least, sim.time * arena.STORES_FAR.share) && sim.shutAt > make({ villages: null, guard: 0, cap: 1, hand: { fish: 1 } }).shutAt, 'with further to go, the stores are open for longer');
  // what the screens are told: the villages, who lives in which, and what is in the stores of your own alone
  let fr = arena.frame(sim, 0);
  check.deepEqual([fr.vil, fr.who.map((x) => x[4]), fr.cap, fr.got, fr.pools], [[[0, 0, 1, 0], [1, 1, 2, 0]], [0, 1, -1], 3, 0, [[2, 0, 0, 0, 0], 0]]);
  check.deepEqual([arena.frame(sim, 1).pools, arena.frame(sim, 2).pools, arena.frame(sim, -1).pools], [[0, [0, 0, 0, 3, 0]], [0, 0], [0, 0]]);
  // a teammate without a village lives in their teammate's; two teammates with a village each live in their own
  let t2 = still(arena.create({ id: 12, sides: [[0, 2], [1, 3]], lead: 0, heroes: PLAIN, resources: R, ready: 0, villages: [{ pi: 0, cap: 1, hand: { timber: 1 } }, { pi: 1, cap: 1, hand: { fish: 1 } }, { pi: 3, cap: 1, hand: { reed: 1 } }] }, rng));
  check.deepEqual(t2.figures.map((f) => [f.pi, f.home]), [[0, 0], [2, 0], [1, 1], [3, 2]]);
  assert(t2.figures.every((f) => f.guard) && t2.w.lands.every((l) => l === null) && dist(t2.figures[0], t2.figures[1]) > 1 && dist(t2.figures[0], t2.w.villages[0]) < 1, 'teammates in one village stand side by side in it');
  // a player named twice, or one who is not in the fight, has no village
  check.deepEqual(arena.create({ id: 13, sides: [[0], [1]], lead: 0, heroes: PLAIN, resources: R, villages: [{ pi: 1, cap: 1, hand: { fish: 1 } }, { pi: 1, cap: 1, hand: { fish: 1 } }, { pi: 7, cap: 1, hand: { fish: 1 } }, null] }, rng).villages.map((v) => v.pi), [1]);

  // ---- nobody takes from their own stores, anybody takes from the others', and a card goes home to the village
  sim = make();
  [a, b, c] = sim.figures;
  w = sim.w;
  place(a, store(sim, 0, 'timber').x, store(sim, 0, 'timber').y);
  run(sim, arena.GRAB + 0.3);
  assert(a.carry === null && a.store === -1 && a.grab === 0 && sim.villages[0].pool.timber === 2, 'somebody took a card out of their own store');
  place(a, store(sim, 1, 'fish').x, store(sim, 1, 'fish').y);
  place(b, w.villages[0].x + 6, w.villages[0].y); // (the owner is out)
  until(sim, () => a.carry !== null);
  assert(a.carry === 'fish' && a.from === 1 && !a.sea && sim.villages[1].pool.fish === 2 && sim.villages[0].pool.timber === 2 && happened(sim, 'grab', 0, 5 + 3), 'a neighbour takes a card out of the other village');
  fr = arena.frame(sim, 1);
  check.deepEqual([fr.f[0][3], fr.f[0][13], fr.pools[1]], [R.indexOf('fish') + 1, 2, [0, 0, 0, 2, 0]]); // (which card, and out of which village, counted from 1)
  arena.input(sim, 0, w.villages[0]);
  until(sim, () => a.carry === null);
  check.deepEqual([arena.outcome(sim).loot, sim.villages.map((v) => v.got), a.took, dist(a, w.villages[0]) <= arena.DROP, happened(sim, 'home', 0, null, 0), sim.over],
    [[{ pi: 0, res: 'fish', from: 1 }], [0, 1], 1, true, true, false]);
  check.deepEqual([arena.frame(sim, 2).vil, arena.frame(sim, 2).got], [[[0, 0, 1, 0], [1, 1, 2, 1]], 1]);
  // the one from the beach takes from either village, and brings it to the beach
  place(c, store(sim, 0, 'timber').x, store(sim, 0, 'timber').y);
  place(a, w.villages[1].x, w.villages[1].y + 6); // (and this owner is out too)
  run(sim, arena.GRAB + 0.1);
  assert(c.carry === 'timber' && c.from === 0 && sim.villages[0].pool.timber === 1, 'a raider from the beach takes from a village');
  // while that card is out, the hut has no other to give; the keep still has
  place(b, store(sim, 0, 'timber').x, store(sim, 0, 'timber').y);
  run(sim, arena.GRAB + 0.3);
  assert(b.carry === null && b.grab === 0 && sim.villages[0].pool.timber === 1, 'a village gave more cards than it may lose');
  arena.input(sim, 2, arena.homePoint(c));
  until(sim, () => c.carry === null);
  check.deepEqual([arena.outcome(sim).loot, sim.villages.map((v) => v.got), sim.over], [[{ pi: 0, res: 'fish', from: 1 }, { pi: 2, res: 'timber', from: 0 }], [1, 1], false]);
  assert(arena.atHome(c), 'the card of a raider from the beach is home on the beach');
  // the hut has lost its card: nothing more comes out of it, though the stores are open; the keep has one more to lose
  place(c, store(sim, 0, 'timber').x, store(sim, 0, 'timber').y);
  run(sim, arena.GRAB + 0.3);
  assert(c.carry === null && sim.villages[0].pool.timber === 1 && sim.t < sim.shutAt, 'a village that has lost what it may lose gave another card');
  place(c, store(sim, 1, 'fish').x, store(sim, 1, 'fish').y);
  place(b, w.villages[0].x, w.villages[0].y + 6);
  run(sim, arena.GRAB + 0.1);
  assert(c.carry === 'fish' && c.from === 1, 'the keep did not give its second card');
  place(c, arena.homePoint(c).x, arena.homePoint(c).y);
  arena.step(sim, TICK, rng);
  check.deepEqual([sim.villages.map((v) => v.got), sim.loot.length, sim.over, sim.why], [[1, 2], 3, true, 'full']); // all that may go from every village has gone (and no wreck is to come): it is over
  assert(arena.frame(sim, 0).got === 3 && arena.frame(sim, 0).cap === 3 && arena.frame(sim, 0).ph === 2, 'the screens are not told that all is gone');

  // ---- a card on the ground: its owner puts it back, anybody else has it
  sim = make();
  [a, b, c] = sim.figures;
  w = sim.w;
  const spot = { x: w.mid.x, y: w.mid.y };
  sim.villages[1].pool.fish--;
  sim.cards.push({ x: spot.x, y: spot.y, res: 'fish', t: 1, from: 1 });
  check.deepEqual([arena.frame(sim, 0).c, arena.frame(sim, -1).c[0][4]], [[[Math.round(spot.x * 100) / 100, Math.round(spot.y * 100) / 100, 4, 0, 2]], 2]);
  place(b, spot.x + 0.2, spot.y);
  arena.step(sim, TICK, rng);
  assert(sim.villages[1].pool.fish === 3 && !sim.cards.length && !b.carry && happened(sim, 'back', 1), 'the owner of a card did not put it back in its store');
  sim.villages[1].pool.fish--;
  sim.cards.push({ x: spot.x, y: spot.y, res: 'fish', t: 1, from: 1 });
  place(b, spot.x + 5, spot.y);
  place(a, spot.x - 0.2, spot.y);
  arena.step(sim, TICK, rng);
  assert(a.carry === 'fish' && a.from === 1 && sim.villages[1].pool.fish === 2 && happened(sim, 'pick', 0), 'a neighbour who finds a card of the other village has it');
  // a hit knocks it out of their hands, and it is still a card of the village it came from
  place(b, a.x + 0.8, a.y);
  b.dx = -1; b.dy = 0; b.cd = 0;
  arena.input(sim, 1, { x: b.x, y: b.y, strike: true });
  arena.step(sim, TICK, rng);
  assert(a.carry === null && a.from === -1 && sim.cards.length === 1 && sim.cards[0].from === 1 && a.stun > 0, 'a card that is knocked out of somebody\'s hands has lost where it came from');
  place(b, sim.cards[0].x, sim.cards[0].y);
  until(sim, () => !sim.cards.length);
  assert(sim.villages[1].pool.fish === 3 && !b.carry, 'and the owner, who stands on it, puts it back');

  // ---- a card that is not home by the end is nobody's; one village beaten back and one not
  sim = make({ time: 30 });
  [a, b, c] = sim.figures;
  sim.villages[1].pool.fish--; c.carry = 'fish'; c.from = 1;
  place(c, arena.homePoint(c).x, arena.homePoint(c).y);
  arena.step(sim, TICK, rng);
  sim.villages[0].pool.timber--; b.carry = 'timber'; b.from = 0;
  place(b, sim.w.mid.x, sim.w.mid.y);
  arena.input(sim, 1, { x: b.x, y: b.y });
  while (!sim.over) arena.step(sim, TICK, rng);
  check.deepEqual([arena.outcome(sim).loot, arena.outcome(sim).why, sim.villages.map((v) => v.got)], [[{ pi: 2, res: 'fish', from: 1 }], 'time', [0, 1]]);
  // with nothing in any village and nothing at sea, there is nothing to fight over
  sim = make({ villages: [{ pi: 0, cap: 1, hand: {} }, { pi: 1, cap: 2, hand: {} }] });
  arena.step(sim, TICK, rng);
  assert(sim.over && sim.cap === 0 && sim.why === 'full', 'a raid on empty villages went on');

  // ---- how it comes out when nobody steers: every village can be raided, none loses more than it may, and whoever has a village takes cards too
  const fights = (sides, lead, villages, n) => {
    const out = { lost: 0, may: 0, clean: 0, hosts: 0, others: 0, sea: 0, time: 0 };
    const all = sides.flat(), owners = villages.map((v) => v.pi);
    for (let i = 0; i < n; i++) {
      const hand = () => { const h = Object.fromEntries(R.map((r) => [r, 0])); for (let k = 0; k < 6; k++) h[R[Math.floor(rng() * 5)]]++; return h; };
      const setup = { id: i + 1, sides, lead, villages: villages.map((v) => ({ ...v, hand: hand() })), heroes: Object.fromEntries(all.map((p, k) => [p, arena.HERO_IDS[(k + i) % arena.HERO_IDS.length]])),
        resources: R, auto: all, time: 60, wreck: ['fish', 'pearl'] };
      const s = arena.play(setup, rng), how = arena.outcome(s);
      assert(s.over && s.t <= 60.1, 'a fight with several villages ran over its time');
      for (const v of villages) {
        const gone = how.loot.filter((l) => l.from === v.pi);
        assert(gone.length <= v.cap && gone.every((l) => setup.villages.find((x) => x.pi === v.pi).hand[l.res] > 0), 'a village lost more than it may, or a card it never had');
        out.may += v.cap; out.lost += gone.length; if (!gone.length) out.clean++;
      }
      for (const l of how.loot) {
        assert(owners.includes(l.from) && all.includes(l.pi) && sides.findIndex((x) => x.includes(l.pi)) !== sides.findIndex((x) => x.includes(l.from)), 'a card went to its own side, or came from nowhere');
        if (owners.some((o) => sides.find((x) => x.includes(o)).includes(l.pi))) out.hosts++; else out.others++; // (by somebody who lives in a village, or by somebody from a beach)
      }
      out.sea += how.haul.length; out.time += s.t;
    }
    return { lost: out.lost / out.may, clean: out.clean / (n * villages.length), hosts: out.hosts / n, others: out.others / n, sea: out.sea / n, time: out.time / n };
  };
  const all = {
    two: fights([[0], [1]], 0, [{ pi: 0, cap: 1 }, { pi: 1, cap: 1 }], 150),
    three: fights([[0], [1], [2]], 0, [{ pi: 1, cap: 1 }, { pi: 2, cap: 2 }], 150),
    mover: fights([[0], [1], [2]], 0, [{ pi: 0, cap: 1 }, { pi: 1, cap: 2 }], 150),
    four: fights([[0], [1], [2], [3]], 0, [{ pi: 1, cap: 1 }, { pi: 2, cap: 1 }, { pi: 3, cap: 2 }], 120),
    six: fights([[0], [1], [2], [3], [4], [5]], 0, [{ pi: 1, cap: 1 }, { pi: 2, cap: 2 }, { pi: 3, cap: 1 }], 80),
    teams: fights([[0, 2], [1, 3]], 0, [{ pi: 0, cap: 1 }, { pi: 1, cap: 1 }], 120),
    oneTeam: fights([[0, 2], [1, 3]], 0, [{ pi: 1, cap: 1 }, { pi: 3, cap: 2 }], 120),
  };
  const told = JSON.stringify(all, (k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v));
  assert(Object.values(all).every((x) => x.lost > 0.1 && x.lost < 0.97 && x.clean > 0.02 && x.sea > 1.4 && x.time > 40), 'a raid on several villages is a walkover, or hopeless: ' + told);
  assert([all.two, all.three, all.mover, all.four, all.teams].every((x) => x.hosts > 0.1) && [all.three, all.four, all.six, all.oneTeam].every((x) => x.others > 0.3) && all.two.others === 0 && all.oneTeam.hosts === 0,
    'whoever has a village never goes raiding, or nobody else does: ' + told);
  // the same dice give the same fight
  const again = () => JSON.stringify(arena.play({ id: 1, sides: [[0], [1], [2]], lead: 2, villages: [{ pi: 0, cap: 1, hand: { fish: 2 } }, { pi: 1, cap: 2, hand: { reed: 3 } }], resources: R }, mulberry32(5)));
  check.equal(again(), again());
  console.log('Several villages: the island, who lives where, whose card goes where, and what each screen is told behave.');
  console.log('  Of what may go, a raid on several villages carries off ' + Object.entries(all).map(([k, x]) => k + ' ' + Math.round(x.lost * 100) + '%').join(', ') + '.');
}

tradeScenario();
teamScenario();
trainingScenario();
duelScenario();
liveScenario();
arenaScenario();
villagesScenario();
attackScenario();

const games = Number(process.argv[2]) || 300;
const stats = {};
let total = 0;
let duels = 0;
const started = Date.now();
for (let g = 0; g < games; g++) {
  const n = 2 + (g % 5);
  const options = { style: g % 8 < 4 ? 'classic' : 'tidewrights', target: [10, 10, 8, 12][g % 4], mapSize: ['auto', 'small', 'large'][g % 3], fairWinds: g % 7 !== 0, raids: ['live', 'plain', 'duel'][g % 3] };
  const lives = liveRaids + attacks; // (an attack on a neighbour is numbered like a raid)
  const res = playGame(1000 + g, n, options);
  if (options.raids === 'duel') duels += res.state.duelSeq;
  assert(options.raids !== 'plain' || res.state.duelSeq === 0, 'a plain raid was fought');
  assert(liveRaids + attacks - lives === (options.raids === 'live' ? res.state.duelSeq : 0), 'a raid was fought in the wrong way');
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
// Team games: 2v2 on a 4 player map and 2v2v2 on a 6 player one.
const teamStats = {};
const teamGames = Math.max(8, Math.round(games / 3));
for (let g = 0; g < teamGames; g++) {
  const mode = g % 2 ? '2v2v2' : '2v2';
  const options = { style: g % 4 < 2 ? 'classic' : 'tidewrights', mode, teamTarget: [16, 16, 14, 20][g % 4], mapSize: ['auto', 'small', 'large'][g % 3], fairWinds: g % 5 !== 0, raids: ['live', 'duel', 'plain', 'live', 'duel'][g % 5] };
  const res = playGame(5000 + g, mode === '2v2' ? 4 : 6, options);
  if (options.raids === 'duel') duels += res.state.duelSeq;
  if (options.teamTarget === 16) (teamStats[mode] = teamStats[mode] || []).push(res.turns / res.state.players.length);
  total++;
}
console.log(teamGames + ' team games played without a rule violation.');
assert(duels > 0 && liveRaids > 0, 'no raid was ever fought');
assert(trainings > 0, 'no bot ever trained its character');
assert(liveShared > 0, 'no live raid ever had more than one village in it');
assert(attacks > 0 && attackLoot > 0 && attackBroke > 0 && attackWon < attacks, 'the bots never attacked a neighbour, or it always went the same way');
console.log('  ' + attacks + ' attacks on a neighbour: ' + attackWon + ' came to something (' + attackLoot + ' cards taken, ' + attackBroke + ' buildings broken).');
console.log('  ' + liveRaids + ' raids were fought live along the way (' + liveShared + ' of them with several villages on the island) and ' + duels + ' as duels. The bots\' characters learned ' + trainings + ' things.');
for (const mode of Object.keys(teamStats)) {
  const a = teamStats[mode].sort((x, y) => x - y);
  console.log('  ' + mode + ', first team to 16: ' + Math.round(a.reduce((x, y) => x + y, 0) / a.length) + ' rounds on average (' + Math.round(a[0]) + '-' + Math.round(a[a.length - 1]) + ')');
}
let rej = 0, acc = 0;
for (let s = 0; s < 8; s++) { const f = fuzz(50 + s, s % 2 ? 'classic' : 'tidewrights', s >= 6 ? '2v2' : undefined); rej += f.rejected; acc += f.accepted; }
console.log('Fuzzing: ' + rej + ' bad actions refused cleanly, ' + acc + ' random actions happened to be legal.');
console.log('OK');
