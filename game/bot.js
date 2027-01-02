'use strict';
// Tidewrights - a simple computer player. It is not a strategist, but it plays
// legal, sensible turns: good enough to fill a seat or cover for a friend who
// dropped out. It never proposes trades and only accepts ones that help it.
// In a team game it leaves its teammate alone, says yes to their offers when it
// can spare the cards, and passes on cards it has no use for.

const E = require('./engine');

const pip = (n) => (n ? 6 - Math.abs(7 - n) : 0);

function vertexValue(state, v) {
  const vert = state.board.vertices[v];
  let val = 0;
  const kinds = new Set();
  for (const h of vert.hexes) {
    const hex = state.board.hexes[h];
    const res = E.rulesFor(state).terrain[hex.terrain].res;
    if (!res) continue;
    val += pip(hex.number);
    kinds.add(res);
  }
  val += kinds.size * 0.8;
  if (vert.market) val += 1;
  return val;
}

// Could a hut ever stand here (ignoring the need for a walkway)?
const siteFree = (state, v) => !state.buildings[v] && !state.board.vertices[v].adj.some((a) => state.buildings[a]);

function best(list, scoreFn, rng) {
  let top = null, topScore = -Infinity;
  for (const item of list) {
    const s = scoreFn(item) + rng() * 0.01;
    if (s > topScore) { topScore = s; top = item; }
  }
  return top;
}

// How promising is building a walkway on edge e? Looks a few steps ahead for hut sites.
function walkwayValue(state, pi, e) {
  const { edges, vertices } = state.board;
  const edge = edges[e];
  let value = 0;
  for (const start of [edge.a, edge.b]) {
    const seen = new Set([start]);
    let frontier = [start];
    for (let depth = 0; depth <= 2 && frontier.length; depth++) {
      const next = [];
      for (const v of frontier) {
        const b = state.buildings[v];
        if (b && !E.allied(state, pi, b.owner)) continue;
        if (siteFree(state, v) && !vertices[v].edges.some((x) => state.walkways[x] === pi)) {
          value = Math.max(value, vertexValue(state, v) / (depth + 1));
        }
        for (const x of vertices[v].edges) {
          if (x === e || state.walkways[x] !== undefined) continue;
          const o = edges[x].a === v ? edges[x].b : edges[x].a;
          if (!seen.has(o)) { seen.add(o); next.push(o); }
        }
      }
      frontier = next;
    }
  }
  return value;
}

// What the bot is currently saving up for.
function goalOf(state, pi, h) {
  const p = state.players[pi];
  if (h.huts.length && p.pieces.hut > 0) return 'hut';
  if (h.keeps.length && p.pieces.keep > 0) {
    // Mix expanding and upgrading so the bot does not box itself in.
    if (p.pieces.hut > 0 && h.walkways.length && E.canAfford(p.hand, E.rulesFor(state).costs.walkway)) return 'walkway';
    return 'keep';
  }
  if (h.walkways.length && p.pieces.walkway > 0) return 'walkway';
  return 'lore';
}

function missing(hand, cost) {
  const out = {};
  for (const r of Object.keys(cost)) if (hand[r] < cost[r]) out[r] = cost[r] - hand[r];
  return out;
}

function mostMissing(state, pi, rng) {
  const h = E.hints(state, pi);
  const hand = state.players[pi].hand;
  // During the roll/boon steps hints are empty, so fall back to a generic wish list.
  const goal = state.turn && state.turn.step === 'main' ? goalOf(state, pi, h) : (E.ownHuts(state, pi).length ? 'keep' : 'hut');
  const miss = missing(hand, E.rulesFor(state).costs[goal]);
  const keys = Object.keys(miss);
  if (keys.length) return best(keys, (r) => miss[r], rng);
  return best(E.rulesFor(state).resources, (r) => -hand[r], rng);
}

function mainAction(state, pi, rng) {
  const { costs, resources } = E.rulesFor(state);
  const p = state.players[pi];
  const t = state.turn;
  const h = E.hints(state, pi);
  const hand = p.hand;

  t.botActs = (t.botActs || 0) + 1;
  if (t.botActs > 40) return { type: 'endTurn' };

  // Free walkways from a Surveyor.
  if (t.free > 0 && h.walkways.length) {
    return { type: 'build', kind: 'walkway', e: best(h.walkways, (e) => walkwayValue(state, pi, e), rng) };
  }

  // Lore cards (one per turn, never the turn they were bought).
  if (!t.lorePlayed) {
    const ready = (type) => p.lore.some((c) => c.type === type && c.turn < t.number);
    // Training first: it counts in every raid from now on. The heart, then the character's own trait, then the drill.
    if (ready('training')) {
      const done = E.trainedOf(state, pi);
      const skill = ['heart', 'trait', 'drill'].find((k) => !done.includes(k));
      if (skill) return { type: 'playLore', card: 'training', skill };
    }
    if (ready('scout')) return { type: 'playLore', card: 'scout' };
    if (ready('bounty')) {
      const a = mostMissing(state, pi, rng);
      hand[a]++; // peek at the next need as if we already held the first pick
      const b = mostMissing(state, pi, rng);
      hand[a]--;
      return { type: 'playLore', card: 'bounty', res: [a, b] };
    }
    if (ready('surveyor') && h.walkways.length && p.pieces.walkway > 0) return { type: 'playLore', card: 'surveyor' };
    if (ready('toll')) return { type: 'playLore', card: 'toll', res: mostMissing(state, pi, rng) };
  }

  if (h.keeps.length && E.canAfford(hand, costs.keep)) {
    return { type: 'build', kind: 'keep', v: best(h.keeps, (v) => vertexValue(state, v), rng) };
  }
  if (h.huts.length && E.canAfford(hand, costs.hut)) {
    return { type: 'build', kind: 'hut', v: best(h.huts, (v) => vertexValue(state, v), rng) };
  }

  const goal = goalOf(state, pi, h);
  if (h.walkways.length && E.canAfford(hand, costs.walkway)) {
    const spare = Object.entries(costs.walkway).every(([r, n]) => hand[r] >= 2 * n);
    if (goal === 'walkway' || (spare && p.pieces.walkway > 4 && !h.huts.length)) {
      const e = best(h.walkways, (x) => walkwayValue(state, pi, x), rng);
      if (goal === 'walkway' || walkwayValue(state, pi, e) > 0) return { type: 'build', kind: 'walkway', e };
    }
  }
  if (state.deck.length && E.canAfford(hand, costs.lore)) {
    const keepNeeds = goal === 'keep' ? costs.keep : {};
    const after = { ...hand };
    for (const r of Object.keys(costs.lore)) after[r] -= costs.lore[r];
    const hurts = Object.keys(keepNeeds).some((r) => hand[r] >= keepNeeds[r] && after[r] < keepNeeds[r]);
    if (!hurts || goal === 'lore') return { type: 'buyLore' };
  }

  const war = attackAction(state, pi, h, rng);
  if (war) return war;

  // Trade surplus with the market toward the current goal.
  const cost = costs[goal];
  const miss = missing(hand, cost);
  const want = Object.keys(miss);
  if (want.length) {
    const target = best(want, (r) => miss[r], rng);
    const give = resources.filter((r) => r !== target && hand[r] - (cost[r] || 0) >= E.bankRate(state, pi, r));
    if (give.length) {
      return { type: 'bankTrade', give: best(give, (r) => hand[r] - (cost[r] || 0) - E.bankRate(state, pi, r), rng), want: target };
    }
  }
  return giftAction(state, pi, cost) || { type: 'endTurn' };
}

// An attack on a neighbour, now and then: when it can pay for one, on whoever of its neighbours is ahead.
// It is keener with cards to spare, and keenest when that neighbour is about to win. It goes for the
// stores when there is enough in them, and for the buildings otherwise (or for a change).
function attackAction(state, pi, h, rng) {
  const t = state.turn;
  const targets = (h.attack || []).filter((o) => !o.truce && (o.loot > 0 || o.marks > 0));
  if (!targets.length || !E.canAfford(state.players[pi].hand, E.rulesFor(state).costs.attack)) return null;
  if (t.botMood === undefined) t.botMood = rng(); // how warlike it feels this turn: made up once
  const target = best(targets, (o) => E.standing(state, o.pi, false) * 2 + o.loot, rng);
  const keen = E.standing(state, target.pi, false) >= E.goal(state) - 3 ? 0.6 : E.handSize(state.players[pi].hand) >= 6 ? 0.3 : 0.1;
  if (t.botMood > keen) return null;
  const aim = !target.marks ? 'plunder' : target.loot < 2 || rng() < 0.3 ? 'sabotage' : 'plunder';
  return { type: 'attack', target: target.pi, aim };
}

// Team games: cards this bot is not saving for go to a teammate who is short of them.
function giftAction(state, pi, keep) {
  const { costs, resources } = E.rulesFor(state);
  const hand = state.players[pi].hand;
  for (const mate of E.mates(state, pi)) {
    const theirs = state.players[mate].hand;
    const sites = { huts: E.legalHuts(state, mate, false), walkways: E.legalWalkways(state, mate), keeps: E.ownHuts(state, mate) };
    const need = missing(theirs, costs[goalOf(state, mate, sites)]);
    const cards = {};
    for (const r of resources) {
      const n = Math.min(need[r] || 0, hand[r] - (keep[r] || 0));
      if (n > 0) cards[r] = n;
    }
    if (Object.keys(cards).length) return { type: 'give', to: mate, cards };
  }
  return null;
}

function discardAction(state, pi) {
  const { resources } = E.rulesFor(state);
  const need = state.turn.discards[pi];
  const hand = { ...state.players[pi].hand };
  const cards = {};
  for (let i = 0; i < need; i++) {
    let top = resources[0];
    for (const r of resources) if (hand[r] > hand[top]) top = r;
    hand[top]--;
    cards[top] = (cards[top] || 0) + 1;
  }
  return { type: 'discard', cards };
}

function fogAction(state, pi, rng) {
  const target = E.goal(state);
  const hexes = state.board.hexes.filter((h) => h.id !== state.fog);
  const value = (h) => {
    let s = 0;
    for (const v of h.verts) {
      const b = state.buildings[v];
      if (!b) continue;
      if (b.owner === pi) { s -= 50; continue; }
      if (E.allied(state, pi, b.owner)) { s -= 30; continue; }
      s += pip(h.number) * (b.kind === 'keep' ? 2 : 1) * (1 + E.standing(state, b.owner, false) / target);
      if (E.handSize(state.players[b.owner].hand) > 0) s += 1;
    }
    return s;
  };
  return { type: 'moveFog', hex: best(hexes, value, rng).id };
}

// A raid duel: the bot's next strike or guard. It leans a little towards the
// store it cares about (what the raid leader is short of, or the victim's
// fullest one) but mostly picks at random, and never twice where its own side
// already stands: a raider or a guard who can be guessed is easy to beat.
function duelAction(state, pi, rng) {
  const d = state.duel;
  const striking = d.strike.who.includes(pi);
  const part = striking ? d.strike : d.guard;
  const slot = part.who.findIndex((p, k) => p === pi && part.picks[k] === null);
  const { resources } = E.rulesFor(state);
  const free = resources.filter((r) => !part.picks.includes(r));
  const hand = state.players[d.victim].hand;
  const lean = striking ? mostMissing(state, d.leader, rng) : best(resources, (r) => hand[r], rng);
  return { type: 'duelPick', slot, res: best(free, (r) => rng() + (r === lean ? 0.25 : 0), rng) };
}

function respondAction(state, pi) {
  const { costs, resources } = E.rulesFor(state);
  const tr = state.trade;
  const p = state.players[pi];
  const decline = { type: 'respondTrade', id: tr.id, accept: false };
  if (!E.canAfford(p.hand, tr.want)) return decline;
  const mate = E.allied(state, pi, tr.from);
  // Do not feed a player (or a team) who is about to win.
  if (!mate && E.standing(state, tr.from, false) >= E.goal(state) - 2) return decline;
  const fakeHints = { huts: E.legalHuts(state, pi, false), walkways: E.legalWalkways(state, pi), keeps: E.ownHuts(state, pi) };
  const cost = costs[goalOf(state, pi, fakeHints)];
  // tr.want is what the bot gives away, tr.give is what it receives.
  const dipsIntoNeeds = resources.some((r) => tr.want[r] > 0 && p.hand[r] - tr.want[r] < (cost[r] || 0));
  const helps = resources.some((r) => tr.give[r] > 0 && p.hand[r] < (cost[r] || 0));
  const fair = E.handSize(tr.give) >= E.handSize(tr.want);
  // A teammate gets whatever the bot is not saving for, fair swap or not.
  return { type: 'respondTrade', id: tr.id, accept: !dipsIntoNeeds && (mate || (helps && fair)) };
}

// The next thing some bot should do, as { pi, action }, or null if no bot is due.
function nextBotAction(state, rng = Math.random) {
  if (!state || state.phase === 'over') return null;
  const isBot = (i) => state.players[i] && state.players[i].bot;

  if (state.phase === 'setup') {
    const pi = E.currentPlayer(state);
    if (!isBot(pi)) return null;
    if (state.setup.step === 'hut') {
      const v = best(E.legalHuts(state, pi, true), (x) => vertexValue(state, x), rng);
      return { pi, action: { type: 'placeHut', v } };
    }
    const from = state.setup.lastHut;
    const e = best(E.setupWalkways(state), (x) => {
      const edge = state.board.edges[x];
      const far = edge.a === from ? edge.b : edge.a;
      let s = 0;
      for (const w of state.board.vertices[far].adj) {
        if (w !== from && siteFree(state, w)) s = Math.max(s, vertexValue(state, w));
      }
      return s;
    }, rng);
    return { pi, action: { type: 'placeWalkway', e } };
  }

  const t = state.turn;
  if (t.step === 'discard') {
    for (const k of Object.keys(t.discards)) {
      const pi = Number(k);
      if (isBot(pi)) return { pi, action: discardAction(state, pi) };
    }
    return null;
  }
  // A live raid is fought in real time, bots and all, by whoever runs the game
  // (see "live raids" in the engine): there is no move to make in the rules.
  if (t.step === 'skirmish') return null;
  if (t.step === 'duel' && state.duel) {
    // Everyone in the raid picks, whoever's turn it is. People get the clock.
    for (const part of [state.duel.strike, state.duel.guard]) {
      for (let k = 0; k < part.who.length; k++) {
        if (part.picks[k] === null && isBot(part.who[k])) return { pi: part.who[k], action: duelAction(state, part.who[k], rng) };
      }
    }
    return null;
  }
  if (state.trade) {
    for (let pi = 0; pi < state.players.length; pi++) {
      if (pi !== state.trade.from && isBot(pi) && !state.trade.responses[pi]) return { pi, action: respondAction(state, pi) };
    }
  }
  const pi = t.player;
  if (!isBot(pi)) return null;
  if (state.trade && state.trade.from === pi) return { pi, action: { type: 'cancelTrade' } };
  switch (t.step) {
    case 'roll': return { pi, action: { type: 'roll' } };
    case 'fog': return { pi, action: fogAction(state, pi, rng) };
    case 'raid': {
      const target = best(t.raidTargets, (o) => E.standing(state, o, false) * 10 + E.handSize(state.players[o].hand), rng);
      return { pi, action: { type: 'raid', target } };
    }
    case 'boon': return { pi, action: { type: 'boon', res: mostMissing(state, pi, rng) } };
    case 'main': return { pi, action: mainAction(state, pi, rng) };
    default: return null;
  }
}

// A dull but always-legal move, used if a bot's first choice is ever rejected.
function fallbackAction(state, pi) {
  if (state.phase === 'setup') {
    if (state.setup.step === 'hut') return { type: 'placeHut', v: E.legalHuts(state, pi, true)[0] };
    return { type: 'placeWalkway', e: E.setupWalkways(state)[0] };
  }
  const t = state.turn;
  if (t.step === 'discard') return discardAction(state, pi);
  if (t.step === 'roll') return { type: 'roll' };
  if (t.step === 'fog') return { type: 'moveFog', hex: state.board.hexes.find((h) => h.id !== state.fog).id };
  if (t.step === 'raid') return { type: 'raid', target: t.raidTargets[0] };
  if (t.step === 'duel') return { type: 'duelPick', res: E.rulesFor(state).resources[0] }; // lands on its first open pick
  if (t.step === 'boon') return { type: 'boon', res: E.rulesFor(state).resources[0] };
  return { type: 'endTurn' };
}

module.exports = { nextBotAction, fallbackAction, vertexValue };
