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
  // A view must never leak an opponent's hand; teammates play with open hands.
  const view = E.viewFor(state, 0);
  if (state.phase !== 'over') view.players.forEach((p, i) => {
    if (E.allied(state, 0, i)) assert(p.hand && p.lore, 'a teammate\'s hand is missing from the view');
    else assert(p.hand === undefined && p.lore === undefined, 'view leaks a hand');
  });
  E.viewFor(state, -1).players.forEach((p) => assert(state.phase === 'over' || p.hand === undefined, 'a spectator sees a hand'));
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
function fuzz(seed, style, mode) {
  const rng = mulberry32(seed);
  const defs = (mode ? [0, 1, 2, 3] : [0, 1, 2]).map((i) => ({ id: 's' + i, name: 'P' + i, color: 'c' + i, bot: true }));
  const state = E.createGame(defs, { style, mode }, rng);
  const junk = [undefined, null, -1, 1.5, 9999, 'x', {}, [], { timber: -1 }, { timber: 1e9 }, { gold: 1 }, '__proto__', NaN];
  const types = ['placeHut', 'placeWalkway', 'roll', 'discard', 'moveFog', 'raid', 'boon', 'build', 'buyLore', 'playLore',
    'bankTrade', 'offerTrade', 'respondTrade', 'counterTrade', 'acceptCounter', 'confirmTrade', 'cancelTrade', 'give', 'endTurn', 'constructor', 'toString', '', 42];
  const pick = (a) => a[Math.floor(rng() * a.length)];
  let rejected = 0, accepted = 0;
  for (let i = 0; i < 20000 && state.phase !== 'over'; i++) {
    if (rng() < 0.5) {
      const before = JSON.stringify(state);
      const action = { type: pick(types), v: pick(junk), e: pick(junk), hex: pick(junk), target: pick(junk), res: pick(junk),
        kind: pick(['walkway', 'hut', 'keep', 'x']), card: pick(['scout', 'bounty', 'toll', 'surveyor', 'heirloom', 'x']),
        cards: pick(junk), give: pick(junk), want: pick(junk), with: pick(junk), to: pick([0, 1, 2, 3, ...junk]), accept: rng() < 0.5 };
      if (rng() < 0.2) action.cards = { [E.rulesFor(state).resources[0]]: 1 };
      try {
        E.applyAction(state, pick([0, 1, 2, 3, -1, 7, 'a']), action, rng);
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
  while (s.phase === 'setup' || s.turn.step !== 'main') { const n = bot.nextBotAction(s, rng); E.applyAction(s, n.pi, n.action, rng); }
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

check.equal(E.normalizeOptions().style, 'tidewrights');
check.equal(E.normalizeOptions().mode, 'ffa');
check.equal(E.normalizeOptions({ style: 'unknown', mode: 'unknown' }).style, 'tidewrights');
check.equal(E.normalizeOptions({ style: 'classic', mode: '2v2v2' }).mode, '2v2v2');
check.equal(E.normalizeOptions({ mode: 'classic' }).style, 'classic'); // how tables were saved before teams existed
check.equal(E.normalizeOptions({ mode: 'classic' }).mode, 'ffa');
check.equal(E.normalizeOptions(E.normalizeOptions({ mode: 'classic' })).style, 'classic');
check.equal(E.normalizeOptions({ teamTarget: 99 }).teamTarget, 24);
checkStyle('classic', ['brick', 'lumber', 'ore', 'grain', 'wool'], {
  walkway: { brick: 1, lumber: 1 }, hut: { brick: 1, lumber: 1, wool: 1, grain: 1 },
  keep: { ore: 3, grain: 2 }, lore: { ore: 1, wool: 1, grain: 1 },
});
checkStyle('tidewrights', ['timber', 'stone', 'reed', 'fish', 'pearl'], {
  walkway: { timber: 1, reed: 1 }, hut: { timber: 1, reed: 1, fish: 2 },
  keep: { stone: 2, pearl: 2, fish: 1 }, lore: { pearl: 1, stone: 1, reed: 1 },
});
tradeScenario();
teamScenario();

const games = Number(process.argv[2]) || 300;
const stats = {};
let total = 0;
const started = Date.now();
for (let g = 0; g < games; g++) {
  const n = 2 + (g % 5);
  const options = { style: g % 8 < 4 ? 'classic' : 'tidewrights', target: [10, 10, 8, 12][g % 4], mapSize: ['auto', 'small', 'large'][g % 3], fairWinds: g % 7 !== 0 };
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
// Team games: 2v2 on a 4 player map and 2v2v2 on a 6 player one.
const teamStats = {};
const teamGames = Math.max(8, Math.round(games / 3));
for (let g = 0; g < teamGames; g++) {
  const mode = g % 2 ? '2v2v2' : '2v2';
  const options = { style: g % 4 < 2 ? 'classic' : 'tidewrights', mode, teamTarget: [16, 16, 14, 20][g % 4], mapSize: ['auto', 'small', 'large'][g % 3], fairWinds: g % 5 !== 0 };
  const res = playGame(5000 + g, mode === '2v2' ? 4 : 6, options);
  if (options.teamTarget === 16) (teamStats[mode] = teamStats[mode] || []).push(res.turns / res.state.players.length);
  total++;
}
console.log(teamGames + ' team games played without a rule violation.');
for (const mode of Object.keys(teamStats)) {
  const a = teamStats[mode].sort((x, y) => x - y);
  console.log('  ' + mode + ', first team to 16: ' + Math.round(a.reduce((x, y) => x + y, 0) / a.length) + ' rounds on average (' + Math.round(a[0]) + '-' + Math.round(a[a.length - 1]) + ')');
}
let rej = 0, acc = 0;
for (let s = 0; s < 8; s++) { const f = fuzz(50 + s, s % 2 ? 'classic' : 'tidewrights', s >= 6 ? '2v2' : undefined); rej += f.rejected; acc += f.accepted; }
console.log('Fuzzing: ' + rej + ' bad actions refused cleanly, ' + acc + ' random actions happened to be legal.');
console.log('OK');
