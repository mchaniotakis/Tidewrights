'use strict';
// Shared by the browser and the server.
//
// A live raid: for a minute everybody at the table is on the island under the
// fog, each steering a character. Whoever has built on the fogged tile has a
// village there, with five stores (one for each resource) that hold what they
// have in hand: one village lies in the middle, several lie spread out on a
// bigger island. Whoever has a village lives in it, and so does their teammate
// in a team game; every other side has a stretch of beach of its own. Anybody
// may raid any village but their own side's: stand in a store for a moment to
// take a card, and carry it home, to your beach or to the middle of your
// village. So whoever has a village chooses between guarding it and raiding a
// neighbour. Whoever moved the fog lands nearest the villages.
//
// Anybody may strike anybody who is not on their side. Whoever is hit is
// knocked down for a moment, drops the card they carry and loses a heart. The
// card lies where it fell: whoever walks over it has it, and whoever touches a
// card of their own side's village puts it back in its store. Whoever has no heart
// left is carried back to where they landed, and is out of the fight for a
// few seconds. Your own beach is out of the fight: nobody else may set foot on
// it, and nobody on their beach strikes or is struck.
//
// The raid has three parts. First the stores are open: a village has beaten
// the raid back if none of its cards has been carried off by the time they
// are shut. Then the fight is over what the sea brings: twice a wreck comes
// ashore with a card from the bank in it, the first as the stores are shut.
// That card is for anybody, who carries it home like any other. Towards the
// end the fog rolls in, and everybody sees only what is near them.
//
// Every character has a trait of its own and two abilities, a small one and a
// big one (see HEROES). During the game a character can be trained, which
// makes it stronger in every raid that follows (see TRAINING).
//
// An attack on a neighbour is a fight of its own (see "attacks" in
// game/engine.js): only the two of them are on a small island, for half a
// minute. The attacker has come either to plunder, which is a raid on the
// stores as above, or to break buildings: then the stores are shut, and the
// attacker stands at a building of the village until it gives way. There is
// no wreck and no fog. Everybody else rides a boat around the island with a
// rock or two to throw: a rock knocks down whoever it lands on for a moment,
// costs no heart and no card, and is none too accurate. Holding it back before
// the throw makes it land nearer its mark, but the boat is slow meanwhile.
//
// This file is the whole fight and nothing else: no clock, no network. The
// server calls step() several times a second with the time that has passed and
// sends frame() to the screens; a browser uses move() to show its own figure
// without waiting for the answer. The rules engine learns only how it ended
// (see "live raids" in game/engine.js).
const TideArena = (() => {
  const TICK_MS = 33;              // live and practice raids
  const REWIND_MS = 180;           // maximum age of an opponent's position for a melee strike
  const BODY = 0.45;               // a figure is a circle this big, in paces
  const SPEED = 3.3, LOADED = 2.5; // paces a second, empty-handed and with a card
  const LIGHT = 2.9;               // the Ranger with a card
  const REACH = 1.3, SHORT = 1.0;  // how far a strike reaches, centre to centre: with free hands, and with a card under one arm
  const COOLDOWN = 1.4;            // seconds between two strikes
  const STUN = 1.3;                // seconds on the ground after being hit
  const SHIELD = 0.9;              // seconds nobody can hit you again after getting up
  const KNOCK = 0.9;               // a hit throws you this far
  const GRAB = 1.2;                // seconds in a store to take a card
  const STORE = 0.9;               // a store is a circle this big
  const PICK = 0.75;               // a card on the ground is picked up from this near
  const LOOSE = 0.3;               // seconds a dropped card lies before anybody can take it
  const RIM = 2.4;                 // water shown around the island
  const ISLAND = { r: 11, per: 0.6, max: 15 }; // the island's radius: so much, and so much more for every figure
  const BEACH = 1.8;               // how deep a beach is, from the water's edge
  const SPREAD = 28;               // how wide a beach can be: degrees of shore to either side of its middle
  const LEAD = 4;                  // the village lies this much nearer the beach of whoever moved the fog
  // Several villages lie in a ring around the middle: at least so far from it, with so much between two of them.
  // The island is as much bigger as the ring is wide, less `room`. They all lie half of LEAD nearer the fog mover's beach.
  const RING = { least: 6.5, apart: 12.5, room: 3 };
  const STORES_FAR = { share: 0.5, least: 20 }; // with several villages it is further to everything: the stores are open for longer
  const WATCH = 8.5;               // with several villages, a figure the game steers guards its own against whoever comes this near
  const READY = 3;                 // seconds of countdown before anybody moves
  const TIME = 60;                 // seconds the raid lasts
  const HEARTS = 2;                // hits a figure takes before it is carried off
  const AWAY = 3.5;                // seconds a figure without a heart is out of the fight
  const LIE = 1;                   // of which it lies where it fell, before it is back where it landed
  const STORES = { share: 0.4, least: 15 }; // the stores are open for this share of the raid, and for this many seconds at least
  // What the sea brings: when each wreck comes ashore (as a share of the time that is left once the stores are shut), and how many cards it holds.
  const WRECKS = [{ at: 0, cards: 1 }, { at: 0.55, cards: 1 }];
  const DRIFT = 1.2;               // a wreck lies this far in from the water's edge
  const WRECK_LEAST = 5;           // a wreck comes ashore with at least so many seconds of the raid to go, or not at all
  const DROP = 1.8;                // a defender has a wreck's card home this near the middle of the village
  const FOG = { last: 15, share: 0.25, see: 4.5 }; // the fog: it comes so long before the end (but for no more than this share of the raid), and one sees this far in it
  const IDLE = 2.5;                // a person who has not touched their figure by now is played for
  const VIEW = 10;                 // paces a screen shows across its shorter side
  // An attack on a neighbour: the island is this big, its village lies this much nearer the attacker's beach, and it lasts so long.
  // Both of them take `both` more hits than in a raid, and whoever is attacked fights at home and takes `home`
  // more still. An attacker who has no heart left is carried off for good (`last`): the attack is beaten back
  // there and then.
  const DUEL = { r: 9.5, lead: 0, time: 30, both: 1, home: 1, last: 1 };
  const BREAK = { time: 3, near: 0.5 }; // seconds at a building to break it, and how near its wall one stands for that
  const MARK = 100;                // a figure's `store` from here on is a building it is breaking
  const MARKS = [0, 1, 4];         // which huts of the village the buildings at stake are: the two on the attacker's side first
  // Whoever watches an attack rides a boat on the water around the island: between so far and so far from the
  // shore, at this speed, and at this share of it while a rock is held back.
  const BOAT = { speed: 3.2, slow: 0.35, in: 0.9, out: 1.9 };
  // A rock: it flies so far at most and so fast (for so long at least), lands within so many paces of its mark when
  // thrown at once and within so many when held back for `aim` seconds, and knocks down for `stun` seconds whoever
  // is within `r` of where it lands.
  const ROCK = { range: 12, speed: 13, least: 0.45, wide: 3.2, tight: 0.5, aim: 1.4, r: 1, stun: 0.9 };

  // What the abilities do, in paces and seconds.
  const CHARGE = { dist: 3.5, time: 0.3, knock: 1.4, aim: 4.5, cone: 0.5 };
  const WHIRL = { range: 2.4, knock: 1.6 };
  const SPRINT = { time: 1.8, speed: 1.6 };
  const SLIP = 1.2;
  const GAFF = 0.5;                // how much farther the Druid's strike reaches
  const NET = { range: 5, time: 1.8 };
  const RIP = { range: 5, pull: 3, slow: 2 };
  const SLOW = 0.5;                // a slowed figure walks at this share of its speed
  const BLOCK = 6;                 // seconds before the Knight's shield is back
  const SHOVE = { range: 2, push: 3 };
  const WALL = { r: 1.1, time: 6 };
  const STEP = 3;
  const BANK = { r: 3, time: 3 };
  const VEIL = 4.5;                // from farther than this the Wizard is not seen
  const SNATCH = 2;
  const SAND = { range: 3, time: 2.5 };

  // What training does. Each of the three can be learned once (see "Training" in game/engine.js).
  const DRILL = 0.75;              // a drilled character waits this share of the time for its abilities
  // A character that has mastered its trait: the Knight's shield is back after so many seconds, the Wizard is
  // seen from this near only, the Druid's strike reaches this much farther, the Thief needs this share of the
  // time at a store and picks up from this many times as far, and the Barbarian lies for this share of the time.
  // (The Ranger walks as fast with a card as without one.)
  const MASTER = { block: 3, veil: 2.5, gaff: 0.9, grab: 1 / 3, pick: 2.6, stun: 0.25 };

  // Seconds before an ability can be used again: the small one and the big one.
  const WAIT = {
    knight: { small: 5, big: 22 }, wizard: { small: 7, big: 22 }, druid: { small: 6, big: 16 },
    thief: { small: 7, big: 16 }, barbarian: { small: 6, big: 16 }, ranger: { small: 7, big: 20 },
  };

  // The characters. Each has a trait that is always on, a small ability and a
  // big one: [name, what it does].
  const HEROES = {
    knight: {
      name: 'Knight', line: 'Hard to move, and in the way',
      passive: ['Shield', 'Your shield stops one hit every ' + BLOCK + ' seconds.'],
      master: 'Your shield stops one hit every ' + MASTER.block + ' seconds.',
      small: ['Bash', 'Throw back every opponent next to you with your shield.'],
      big: ['Wall', 'A stone wall rises where you stand. Nobody can pass it.'],
    },
    wizard: {
      name: 'Wizard', line: 'Never where you expect',
      passive: ['Cloak', 'Opponents see you only from close by, or when you carry a card.'],
      master: 'Opponents see you only when they are almost next to you, or when you carry a card.',
      small: ['Blink', 'Jump a few paces ahead, through anything.'],
      big: ['Mist', 'A cloud of mist settles where you stand. Opponents in it are slow and cannot strike.'],
    },
    druid: {
      name: 'Druid', line: 'Holds opponents where they stand',
      passive: ['Long staff', 'Your strike reaches farther.'],
      master: 'Your strike reaches farther still.',
      small: ['Roots', 'An opponent nearby cannot move or take a card for a moment.'],
      big: ['Vines', 'Drag every opponent nearby to you, and slow them.'],
    },
    thief: {
      name: 'Thief', line: 'The quickest hands on the island',
      passive: ['Quick hands', 'You empty a store twice as fast, and pick up loose cards from farther away.'],
      master: 'You empty a store three times as fast, and pick up loose cards from farther still.',
      small: ['Snatch', 'Take the card out of the hands of an opponent next to you.'],
      big: ['Smoke', 'A smoke bomb: for a moment the opponents around you cannot strike or use abilities.'],
    },
    barbarian: {
      name: 'Barbarian', line: 'Hits hard and is soon back up',
      passive: ['Tough', 'You are knocked down for half as long.'],
      master: 'You are back on your feet almost at once.',
      small: ['Charge', 'Dash at an opponent ahead of you and knock them down.'],
      big: ['Whirl', 'Swing your axe all around: every opponent next to you is knocked down.'],
    },
    ranger: {
      name: 'Ranger', line: 'The fastest feet on the island',
      passive: ['Light feet', 'A card hardly slows you down.'],
      master: 'A card does not slow you down at all.',
      small: ['Sprint', 'Run much faster for a moment.'],
      big: ['Dodge', 'For a moment nothing can touch you.'],
    },
  };
  const HERO_IDS = Object.keys(HEROES);
  // What a character can learn during the game, for every raid after it: [name, what it does].
  // (What mastery does depends on the character: see `master` above, and trainText.)
  const TRAINING = {
    heart: ['Stout heart', 'You have ' + (HEARTS + 1) + ' hearts instead of ' + HEARTS + '.'],
    drill: ['Drill', 'Your two abilities are ready a quarter sooner.'],
    trait: ['Mastery', 'Your character\'s own trait grows stronger.'],
  };
  const TRAIN_IDS = Object.keys(TRAINING);
  // What a character has learned, as a list of those names with no stranger and no name twice. (Anything may come in.)
  const trainList = (list) => TRAIN_IDS.filter((k) => Array.isArray(list) && list.includes(k));
  // The same as one number, for the screens: 1 for the heart, 2 for the drill, 4 for the trait. And back.
  const trainMask = (list) => trainList(list).reduce((m, k) => m | (1 << TRAIN_IDS.indexOf(k)), 0);
  const trainOf = (mask) => TRAIN_IDS.filter((k, i) => (mask >> i) & 1);
  // What one of the three does for this character, in a line.
  const trainText = (hero, k) => (k === 'trait' && HEROES[hero] ? HEROES[hero].passive[0] + ': ' + HEROES[hero].master : TRAINING[k] ? TRAINING[k][1] : '');
  // Whether this names a character. (Anything may come in from a screen or an old save.)
  const isHero = (id) => typeof id === 'string' && HERO_IDS.includes(id);
  // The characters had other names once, and a table saved then still means the
  // same ones. The character a name stands for, or null.
  const OLD_NAMES = { warden: 'knight', fogwalker: 'wizard', netcaster: 'druid', smuggler: 'thief', reaver: 'barbarian', runner: 'ranger' };
  const heroId = (id) => (isHero(id) ? id : typeof id === 'string' && Object.prototype.hasOwnProperty.call(OLD_NAMES, id) ? OLD_NAMES[id] : null);

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  // The turn from direction b to direction a, between -180 and 180 degrees (in radians).
  const turnTo = (a, b) => {
    let d = (a - b) % (2 * Math.PI);
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    return d;
  };

  // ---- the island

  // How big the island is and where everything stands. It follows from who is
  // in the fight alone, so a browser works it out just as the server does.
  // `count` is the number of figures, `sides` the number of sides, `lead` the
  // side of whoever moved the fog and `hosts` the side each village belongs
  // to, one for every village (or a single side, for one village).
  //
  // `villages` are the villages ({ x, y, side }), `stores` the stores of all of
  // them, five each and one village after the other ({ x, y, v }: v is its
  // village), `lands` the beach of every side that has no village, `mid` the
  // spot the villages lie around, and `village` the first village. `duel` says
  // that it is an attack on a neighbour: a small island for the two of them.
  function plan(count, sides, lead, hosts, duel) {
    const owners = (Array.isArray(hosts) ? hosts : [hosts]).filter((s) => Number.isInteger(s) && s >= 0 && s < sides);
    if (!owners.length) owners.push(-1); // (a village that is nobody's: everybody has a beach)
    const V = owners.length, many = V > 1;
    const ring = many ? Math.max(RING.least, RING.apart / 2 / Math.sin(Math.PI / V)) : 0;
    const R = duel ? DUEL.r : Math.min(ISLAND.max, ISLAND.r + ISLAND.per * count) + (many ? ring - RING.room : 0);
    const size = 2 * (R + RIM);
    const c = { x: size / 2, y: size / 2 };
    const at = (o, a, d) => ({ x: o.x + Math.cos(a) * d, y: o.y + Math.sin(a) * d });
    // The sides without a village share out the shore, the fog mover's side first: it lands at the bottom of the map.
    const order = [];
    for (let s = 0; s < sides; s++) if (!owners.includes(s) && s !== lead) order.push(s);
    if (!owners.includes(lead) && lead >= 0 && lead < sides) order.unshift(lead);
    const m = Math.max(1, order.length);
    const turn = (k) => Math.PI / 2 + (k * 2 * Math.PI) / m;
    const half = Math.min(SPREAD, 180 / m - 8) * (Math.PI / 180);
    const lands = Array.from({ length: sides }, () => null);
    order.forEach((s, k) => { lands[s] = { a: turn(k), half, ...at(c, turn(k), R - 1) }; });
    // One village lies in the middle, nearer the fog mover's beach. Several lie in a ring, evenly to
    // the left and right of that beach, so that it is as far to the two that are nearest.
    const mid = { x: c.x, y: c.y + (duel ? DUEL.lead : !many ? LEAD : order.length && order[0] === lead ? LEAD / 2 : 0) };
    const first = -Math.PI / 2 + (V % 2 ? 0 : Math.PI / V);
    const villages = owners.map((side, k) => ({ side, ...(many ? at(mid, first + (k * 2 * Math.PI) / V, ring) : mid) }));
    const village = villages[0];
    const stores = villages.flatMap((o, v) => [0, 1, 2, 3, 4].map((k) => ({ ...at(o, -Math.PI / 2 + (k * 2 * Math.PI) / 5, 2.3), v })));
    let huts;
    if (!many) {
      // Huts stand between the ways in from the beaches.
      const gaps = m >= 3 ? order.map((_, k) => turn(k + 0.5)) : [30, 150, 210, 330].concat(m === 1 ? [270] : []).map((d) => (d * Math.PI) / 180);
      huts = gaps.map((a, k) => ({ ...at(village, a, 4.9), r: k % 2 ? 0.8 : 0.95, v: 0 }));
    } else {
      // Four to a village: they leave open the way to the middle of the island, the way to the shore and the ways past.
      huts = villages.flatMap((o, v) => {
        const inward = Math.atan2(mid.y - o.y, mid.x - o.x);
        return [55, -55, 125, -125].map((d, k) => ({ ...at(o, inward + (d * Math.PI) / 180, 4.9), r: k % 2 ? 0.8 : 0.95, v }));
      });
    }
    // A wreck comes ashore between two beaches (with one beach only: at either end of the island, as seen
    // from it; with no beach at all: between two villages).
    const gaps = !order.length && many ? villages.map((_, k) => first + ((k + 0.5) * 2 * Math.PI) / V) : m >= 2 ? order.map((_, k) => turn(k + 0.5)) : [turn(0.25), turn(0.75)];
    const shore = gaps.map((a) => ({ a, ...at(c, a, R - DRIFT) }));
    return { R, size, c, mid, village, villages, stores, huts, lands, shore, walls: [] };
  }

  // Whose beach a spot is on: a side, or -1.
  function beachAt(w, x, y) {
    const dx = x - w.c.x, dy = y - w.c.y;
    if (Math.hypot(dx, dy) <= w.R - BEACH) return -1;
    const a = Math.atan2(dy, dx);
    for (let s = 0; s < w.lands.length; s++) {
      const l = w.lands[s];
      if (l && Math.abs(turnTo(a, l.a)) <= l.half) return s;
    }
    return -1;
  }
  const atHome = (f) => beachAt(f.w, f.x, f.y) === f.side;

  // Where a figure carries a card to: the spot on its own beach that is nearest
  // to it, or the middle of the village it lives in.
  function homePoint(f) {
    const w = f.w, l = w.lands[f.side];
    if (!l) { const o = (w.villages && w.villages[f.home]) || w.village; return { x: o.x, y: o.y }; }
    const a = l.a + clamp(turnTo(Math.atan2(f.y - w.c.y, f.x - w.c.x), l.a), -(l.half - 0.1), l.half - 0.1);
    return { x: w.c.x + Math.cos(a) * (w.R - 0.8), y: w.c.y + Math.sin(a) * (w.R - 0.8) };
  }

  function pushOut(f, o) {
    const min = o.r + BODY;
    let dx = f.x - o.x, dy = f.y - o.y;
    let d = Math.hypot(dx, dy);
    if (d >= min) return false;
    if (d < 1e-6) { dx = 0; dy = 1; d = 1; }
    f.x = o.x + (dx / d) * min;
    f.y = o.y + (dy / d) * min;
    return true;
  }

  // A boat keeps to the water around the island.
  function afloat(f, w) {
    let dx = f.x - w.c.x, dy = f.y - w.c.y, d = Math.hypot(dx, dy);
    if (d < 1e-6) { dx = 0; dy = -1; d = 1; }
    const r = clamp(d, w.R + BOAT.in, w.R + BOAT.out);
    f.x = w.c.x + (dx / d) * r;
    f.y = w.c.y + (dy / d) * r;
    return null;
  }

  // Keeps a point (with the side it is on) out of the huts and walls, on the
  // island, and off everybody else's beach. Returns what was in the way, if
  // a hut or a wall was.
  function settle(f, w) {
    if (f.boat) return afloat(f, w);
    let wall = null;
    // Out of a wall may be into a hut, so look again. Where the two leave no
    // room between them, the hut has the last word: it is the one that stays.
    for (let n = 0; n < 4; n++) {
      let pushed = false;
      for (const o of w.walls) if (pushOut(f, o)) { wall = o; pushed = true; }
      for (const o of w.huts) if (pushOut(f, o)) { wall = o; pushed = true; }
      if (!pushed) break;
    }
    const dx = f.x - w.c.x, dy = f.y - w.c.y;
    let d = Math.hypot(dx, dy);
    const max = w.R - BODY;
    if (d > max) { f.x = w.c.x + (dx / d) * max; f.y = w.c.y + (dy / d) * max; d = max; }
    if (d > w.R - BEACH) {
      const s = beachAt(w, f.x, f.y);
      if (s >= 0 && s !== f.side) {
        // Out of it by the shorter way: inland or sideways.
        const l = w.lands[s];
        const a = Math.atan2(f.y - w.c.y, f.x - w.c.x);
        const off = turnTo(a, l.a);
        const inland = d - (w.R - BEACH);
        if (inland <= (l.half - Math.abs(off)) * d) {
          const r = w.R - BEACH - 1e-3;
          f.x = w.c.x + Math.cos(a) * r;
          f.y = w.c.y + Math.sin(a) * r;
        } else {
          const b = l.a + (off >= 0 ? 1 : -1) * (l.half + 1e-3);
          f.x = w.c.x + Math.cos(b) * d;
          f.y = w.c.y + Math.sin(b) * d;
        }
      }
    }
    return wall;
  }

  // Tells a figure where to go: the nearest spot to (x, y) it can stand on.
  function aim(f, x, y) {
    const w = f.w;
    const p = { x: clamp(x, 0, w.size), y: clamp(y, 0, w.size), side: f.side, boat: f.boat };
    settle(p, w);
    f.tx = p.x;
    f.ty = p.y;
  }

  // Whether a figure has learned this (see TRAINING).
  const knows = (f, k) => !!(f.up && f.up[k]);
  // The hits it takes, how long it waits for an ability, and how long it needs at a store or a wreck.
  const heartsOf = (f) => HEARTS + (knows(f, 'heart') ? 1 : 0) + (f.more || 0);
  const waitOf = (f, slot) => WAIT[f.hero][slot ? 'big' : 'small'] * (knows(f, 'drill') ? DRILL : 1);
  const grabTime = (f) => GRAB * (f.hero === 'thief' ? (knows(f, 'trait') ? MASTER.grab : 0.5) : 1);

  // How fast a figure walks right now.
  function pace(f) {
    if (f.boat) return BOAT.speed * (f.hold >= 0 ? BOAT.slow : 1); // a boat, and slowly while its rock is held back
    if (f.root > 0) return 0;
    let v = !f.carry ? SPEED : f.hero === 'ranger' ? (knows(f, 'trait') ? SPEED : LIGHT) : LOADED;
    if (f.haste > 0) v *= SPRINT.speed;
    if (f.slow > 0) v *= SLOW;
    return v;
  }

  function face(f, threshold = 1e-3) {
    const dx = f.tx - f.x, dy = f.ty - f.y;
    const d = Math.hypot(dx, dy);
    if (d < threshold) return 0;
    f.dx = dx / d;
    f.dy = dy / d;
    return d;
  }

  // One figure walks towards where it was told to go, around anything in its
  // way. The browser runs this too, for the player's own figure.
  function move(f, dt) {
    if (f.boat) return sail(f, dt);
    const d = face(f);
    if (!d) return;
    const step = Math.min(d, pace(f) * dt);
    if (step <= 0) return;
    const ox = f.x, oy = f.y;
    f.x += f.dx * step;
    f.y += f.dy * step;
    const hut = settle(f, f.w);
    if (!hut) return;
    // What the hut took from this step is walked along its wall instead.
    const lost = step - Math.hypot(f.x - ox, f.y - oy);
    if (lost <= 1e-4) return;
    const nd = Math.hypot(f.x - hut.x, f.y - hut.y) || 1;
    let wx = -(f.y - hut.y) / nd, wy = (f.x - hut.x) / nd;
    if (wx * f.dx + wy * f.dy < 0) { wx = -wx; wy = -wy; } // the way round that leads on
    f.x += wx * lost;
    f.y += wy * lost;
    settle(f, f.w);
  }

  // A boat goes round the island to where it was told to go, by the shorter way.
  function sail(f, dt) {
    const c = f.w.c;
    const r = Math.hypot(f.x - c.x, f.y - c.y) || 1, rt = Math.hypot(f.tx - c.x, f.ty - c.y);
    const a = Math.atan2(f.y - c.y, f.x - c.x);
    const turn = rt < 1e-6 ? 0 : turnTo(Math.atan2(f.ty - c.y, f.tx - c.x), a);
    const step = pace(f) * dt, arc = Math.abs(turn) * r;
    if (step <= 0 || (arc < 1e-3 && Math.abs(rt - r) < 1e-3)) return;
    const way = turn < 0 ? -1 : 1;
    const na = a + way * (Math.min(arc, step) / r), nr = r + clamp(rt - r, -step, step);
    f.x = c.x + Math.cos(na) * nr;
    f.y = c.y + Math.sin(na) * nr;
    if (arc >= 1e-3) { f.dx = -Math.sin(na) * way; f.dy = Math.cos(na) * way; }
    afloat(f, f.w);
  }

  // One of its own abilities has carried a figure here from (fx, fy). It
  // stays, unless it was on its way to somewhere farther on. (Without this a
  // figure that stood still would walk back to where it was.) The browser
  // does the same for the player's own figure.
  function landed(f, fx, fy) {
    const dx = f.x - fx, dy = f.y - fy;
    const d = Math.hypot(dx, dy);
    if (d < 1e-6 || ((f.tx - f.x) * dx + (f.ty - f.y) * dy) / d > 0.3) return false;
    f.tx = f.x;
    f.ty = f.y;
    return true;
  }

  // ---- a fight

  // setup: { id, sides: [[player...]...], lead, villages: [{ pi, cap, hand }...],
  //          heroes: { player: hero }, auto: [player...], resources, time, ready }
  // `sides` lists who fights together and `lead` is the side of the fog mover.
  // `villages` lists who has a village on the island: the player, how many
  // cards may be carried off from it, and what the player holds (the fight
  // works on its own copy). A raid on one player can also be given as `guard`
  // (their side: the village is its first player's), `cap` and `hand`. `auto`
  // lists the players the game steers from the start.
  //
  // An attack on a neighbour has `attack` as well: { aim: 'plunder' or
  // 'sabotage', marks: how many buildings can be broken }, two sides of one
  // player each, the attacker's first, and the attacked player's village. And
  // `watch` lists who looks on from a boat: { pi, rocks (how many they have),
  // at (the player they would throw at, when the game steers their boat) }.
  function create(setup, rng = Math.random) {
    const resources = setup.resources.slice(0, 5);
    const duel = setup.attack && (setup.attack.aim === 'plunder' || setup.attack.aim === 'sabotage') ? setup.attack.aim : null;
    const ready = Number.isFinite(setup.ready) && setup.ready >= 0 ? setup.ready : READY;
    const sides = setup.sides.map((s) => s.slice());
    const sideOf = (pi) => sides.findIndex((s) => s.includes(pi));
    const asked = Array.isArray(setup.villages) && setup.villages.length ? setup.villages
      : [{ pi: sides[setup.guard] ? sides[setup.guard][0] : -1, cap: setup.cap, hand: setup.hand }];
    const villages = [];
    for (const o of asked) {
      if (!o || sideOf(o.pi) < 0 || villages.some((v) => v.pi === o.pi)) continue;
      const pool = Object.fromEntries(resources.map((r) => [r, Math.max(0, Math.floor(Number(o.hand && o.hand[r]) || 0))]));
      const held = resources.reduce((n, r) => n + pool[r], 0);
      villages.push({
        i: villages.length, pi: o.pi, side: sideOf(o.pi),
        cap: duel === 'sabotage' ? 0 : Math.max(0, Math.min(Number.isInteger(o.cap) ? o.cap : 1, held)), // how many cards may be carried off from it
        pool,   // what is still in its stores
        got: 0, // how many of its cards have been carried off
      });
    }
    const w = plan(sides.reduce((n, s) => n + s.length, 0), sides.length, setup.lead, villages.map((v) => v.side), !!duel);
    villages.forEach((v, k) => { v.x = w.villages[k].x; v.y = w.villages[k].y; });
    const many = villages.length > 1;
    const time = Number.isFinite(setup.time) && setup.time > 0 ? setup.time : TIME;
    const opens = many ? STORES_FAR : STORES;
    // (In an attack the stores are open to the end, or not at all when the attacker has come to break buildings.)
    const shutAt = duel ? (duel === 'plunder' ? time : 0) : Math.min(time, Math.max(opens.least, time * opens.share));
    // The first wreck comes ashore near the beach of whoever moved the fog (their raid, their luck), the last one far from it.
    const far = (p) => Math.round(Math.abs(turnTo(p.a, Math.PI / 2)) * 100);
    const spots = w.shore.map((p) => ({ p, r: rng() })).sort((p, q) => far(p.p) - far(q.p) || p.r - q.r).map((x) => x.p);
    const flotsam = (Array.isArray(setup.wreck) && !duel ? setup.wreck : []).filter((r) => resources.includes(r));
    const wrecks = [];
    for (const k of WRECKS) {
      const cards = flotsam.splice(0, k.cards);
      const n = wrecks.length;
      const at = shutAt + (time - shutAt) * k.at;
      if (at > time - WRECK_LEAST) continue; // it would come too late for anybody to bring its card home: then it does not come (only in a raid far shorter than a table can choose)
      if (cards.length) wrecks.push({ ...spots[n ? Math.max(0, spots.length - n) : 0], at, cards, n: cards.length, landed: false });
    }
    const sim = {
      id: setup.id,
      resources,
      villages,         // the villages on the island: { i, pi, side, cap, pool, got, x, y }
      cap: villages.reduce((n, v) => n + v.cap, 0), // how many cards may be carried off in all
      time,
      shutAt,           // until then a card can be taken out of a store
      fogAt: duel ? time + 1 : time - Math.min(FOG.last, time * FOG.share), // from then on nobody sees far (in an attack: never)
      ready,
      t: -ready,        // seconds since everybody was let go (negative during the countdown)
      over: false,
      why: null,        // 'full' (there is nothing left to carry off) or 'time'
      pool: villages.length ? villages[0].pool : {}, // (what is still in the stores of the first village)
      loot: [],         // the cards carried off, in the order they got home: { pi, res, from (whose it was), v (out of which village) }
      haul: [],         // the cards out of the wrecks that somebody brought home: { pi, res }
      w,                // the island
      lead: setup.lead,
      guard: villages.length ? villages[0].side : -1, // (the side of the first village)
      figures: [],
      cards: [],        // cards lying on the ground: { x, y, res, t, sea (it is out of a wreck), from (or out of this village) }
      wrecks,           // what the sea brings: { x, y, a, at, cards: [res...], n (how many it came with), landed }
      clouds: [],       // fog banks: { x, y, side, t }
      events: [],       // what happened in the last step, for the screens
      attack: duel,     // an attack on a neighbour: 'plunder' or 'sabotage' (null: a raid)
      // the buildings the attacker has come to break: { i, x, y, r, done }
      marks: duel !== 'sabotage' ? [] : MARKS.slice(0, clamp(Math.floor(Number(setup.attack.marks) || 1), 1, MARKS.length))
        .map((k, i) => ({ i, x: w.huts[k].x, y: w.huts[k].y, r: w.huts[k].r, done: false })),
      boats: [],        // whoever watches an attack: { i, pi, x, y, rocks, hold (seconds the rock has been held back, or -1), at (the figure it is meant for) }
      rocks: [],        // rocks in the air: { x, y (where it lands), fx, fy (where it was thrown), t (seconds to go), T (of so many), by (whose) }
    };
    const auto = setup.auto || [];
    const heroes = setup.heroes || {};
    const trained = setup.trained || {};
    sides.forEach((players, s) => {
      const ours = villages.filter((v) => v.side === s);
      const guard = ours.length > 0;
      // Whoever has a village lives in it, and so does a teammate who has none.
      const homes = players.map((pi) => (guard ? (ours.find((v) => v.pi === pi) || ours[0]).i : -1));
      players.forEach((pi, k) => {
        const together = players.filter((_, j) => homes[j] === homes[k]), n = together.indexOf(pi);
        const home = guard ? villages[homes[k]] : w.lands[s] || w.village;
        // Shoulder to shoulder, facing the middle (the defenders of a single village face the fog mover's beach).
        const to = many ? w.mid : w.village;
        let fx = guard && !many ? 0 : to.x - home.x, fy = guard && !many ? 1 : to.y - home.y;
        const fl = Math.hypot(fx, fy) || 1;
        fx /= fl; fy /= fl;
        const off = (n - (together.length - 1) / 2) * 1.15;
        const x = home.x - fy * off, y = home.y + fx * off;
        sim.figures.push({
          i: sim.figures.length, pi, side: s, guard, w,
          home: homes[k],          // the village it lives in (its own, or a teammate's), or -1: it has a beach
          hero: heroId(heroes[pi]) || HERO_IDS[pi % HERO_IDS.length],
          up: Object.fromEntries(trainList(trained[pi]).map((t) => [t, true])), // what it has learned
          x, y, tx: x, ty: y, dx: fx, dy: fy,
          hx: x, hy: y,            // where it landed: it is carried back there when it has no heart left
          more: !duel ? 0 : DUEL.both + (guard ? DUEL.home : 0), // (in an attack on a neighbour: it takes more hits)
          hearts: HEARTS + (trainList(trained[pi]).includes('heart') ? 1 : 0) + (!duel ? 0 : DUEL.both + (guard ? DUEL.home : 0)), away: 0, // hits it can still take, and the seconds it is out of the fight for
          stun: 0, shield: 0, cd: 0, a1: 0, a2: 0,
          haste: 0, slip: 0, root: 0, slow: 0, blind: 0, mute: 0, block: 0, dash: null,
          carry: null, sea: false, from: -1, // the card it carries, whether that is out of a wreck, and otherwise out of which village
          store: -1, grab: 0,      // the store it is emptying (from 5 on: a wreck), and for how long
          took: 0, hauled: 0,      // cards it has brought home: from the stores, and out of the wrecks
          want: false, want1: false, want2: false,
          auto: auto.includes(pi), // played by the game: a bot, or a person who is away
          touched: false,          // its player has steered it at least once
          // (With several villages. bold: it leaves its own at once to raid a neighbour's, as long as nobody is near;
          // patience: otherwise it does so when nobody has come near for this long; calm: how long nobody has; out: it has left.
          // Whoever moved the fog is after something. Of two in one village, one stays.)
          brain: {
            wait: rng() * 0.3, store: -1, react: null, cast: null,
            bold: guard && many && (together.length > 1 ? n % 2 === 1 : s === setup.lead || rng() < 0.5),
            patience: guard && many ? 4 + rng() * 8 : 0, calm: 0, out: false,
            mark: -1, // (in an attack: the building it is going for)
          },
        });
      });
    });
    // Whoever watches an attack starts off the shore to the west or to the east (on a wide screen all of the
    // island is seen from there), away from the attacker's beach.
    for (const o of duel && Array.isArray(setup.watch) ? setup.watch : []) {
      if (!o || !Number.isInteger(o.pi) || sideOf(o.pi) >= 0 || sim.boats.some((b) => b.pi === o.pi)) continue;
      const n = sim.boats.length, k = Math.floor(n / 2), off = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.55;
      const a = n % 2 ? -off : Math.PI + off;
      const r = w.R + (BOAT.in + BOAT.out) / 2, x = w.c.x + Math.cos(a) * r, y = w.c.y + Math.sin(a) * r;
      const like = sim.figures.findIndex((f) => f.pi === o.at);
      sim.boats.push({
        i: n, pi: o.pi, boat: true, side: -1, w,
        x, y, tx: x, ty: y, dx: 0, dy: 1,
        rocks: clamp(Math.floor(Number(o.rocks) || 0), 0, 9),
        hold: -1, at: -1, loose: false, // the rock it holds back: for how long, meant for which figure, and whether it is let fly in this step
        auto: auto.includes(o.pi), touched: false,
        // (like: whom the game would have it throw at; wait: how long until it next thinks of throwing; aim: how long it holds this rock back)
        brain: { like: like >= 0 ? like : Math.floor(rng() * sim.figures.length), wait: 2 + rng() * 7, aim: 0 },
      });
    }
    return sim;
  }

  const figureOf = (sim, pi) => sim.figures.find((f) => f.pi === pi) || null;
  const boatOf = (sim, pi) => (sim.boats || []).find((b) => b.pi === pi) || null;

  // A player steers: where to go, whether to strike, and which ability to
  // use. From then on the figure is theirs alone.
  function input(sim, pi, what) {
    const f = figureOf(sim, pi);
    if (!f) return helm(sim, boatOf(sim, pi), what);
    if (sim.over || !what) return false;
    if (!f.touched || f.auto) { f.tx = f.x; f.ty = f.y; } // it stops where the game had walked it to
    if (Number.isFinite(what.x) && Number.isFinite(what.y)) {
      // Actions repeat the current destination. Only a new destination
      // overrides the normal stop at the end of a charge.
      const { tx, ty } = f;
      aim(f, what.x, what.y);
      if (f.dash && Math.hypot(f.tx - tx, f.ty - ty) > 0.01) f.dash.steered = true;
    }
    if (sim.t >= 0) { // nothing done during the countdown is saved up
      if (what.strike && !f.want) {
        f.want = true;
        f.viewTime = what.viewTime;
      }
      // Capture the direction at button-down, even if a release or another
      // turn arrives before the next tick. A heading never supplies distance.
      if (what.small || what.big) {
        const heading = Number.isFinite(what.heading) ? what.heading
          : Math.hypot(f.tx - f.x, f.ty - f.y) > 0.01 ? Math.atan2(f.ty - f.y, f.tx - f.x) : Math.atan2(f.dy, f.dx);
        if (what.small && !f.want1) { f.want1 = true; f.heading1 = heading; }
        if (what.big && !f.want2) { f.want2 = true; f.heading2 = heading; }
      }
    }
    f.touched = true;
    f.auto = false;
    return true;
  }

  // Whoever watches an attack steers a boat: where to go, a rock held back for
  // one of the two on the island (`aim`: which figure) and a rock let fly
  // (`hurl`: at which figure; at once, if none was held back for them).
  function helm(sim, b, what) {
    if (!b || sim.over || !what) return false;
    if (!b.touched || b.auto) { b.tx = b.x; b.ty = b.y; b.hold = -1; b.loose = false; } // it stops where the game had taken it, and no rock is in the air by mistake
    if (Number.isFinite(what.x) && Number.isFinite(what.y)) aim(b, what.x, what.y);
    if (sim.t >= 0 && b.rocks > 0) { // nothing done during the countdown is saved up
      const fig = (k) => Number.isInteger(k) && !!sim.figures[k];
      if (fig(what.aim) && b.hold < 0) { b.hold = 0; b.at = what.aim; }
      if (fig(what.hurl)) {
        if (b.hold < 0 || b.at !== what.hurl) { b.hold = 0; b.at = what.hurl; }
        b.loose = true;
      }
    }
    b.touched = true;
    b.auto = false;
    return true;
  }

  // The game takes over a figure (or a boat) whose player has gone.
  function away(sim, pi) {
    const f = figureOf(sim, pi) || boatOf(sim, pi);
    if (f) f.auto = true;
  }

  const reach = (f) => (f.carry ? SHORT : REACH) + (f.hero === 'druid' ? (knows(f, 'trait') ? MASTER.gaff : GAFF) : 0);
  const canStrike = (f) => f.stun <= 0 && f.cd <= 0 && f.blind <= 0 && !atHome(f);
  const canBeHit = (f) => f.stun <= 0 && f.shield <= 0 && f.slip <= 0 && !atHome(f);

  // Only the live server keeps history. Never replace the world with an old
  // one: only the distance test may use an opponent's previous position.
  function remember(sim) {
    if (sim.t < 0) return;
    const t = Math.round(sim.t * 1000);
    const history = sim.history || (sim.history = []);
    history.push({ t, positions: sim.figures.map((f) => canBeHit(f) && !f.dash ? { x: f.x, y: f.y } : null) });
    while (history.length > 1 && history[1].t < t - REWIND_MS) history.shift();
  }

  function inReach(sim, f, o, t) {
    if (!canBeHit(o)) return false;
    if (dist(o, f) <= reach(f)) return true;
    const history = sim.history;
    const age = Math.round(sim.t * 1000) - t;
    if (!history || !Number.isFinite(age) || age < 0 || age > REWIND_MS || o.dash || !sees(sim, f.side, o)) return false;
    // A blink, pull or charge out of reach is a dodge. Only interpolate
    // ordinary walking, and never reach back through a protected interval.
    const speed = SPEED * SPRINT.speed;
    let b = { t: Math.round(sim.t * 1000), p: o };
    for (let i = history.length - 1; i >= 0; i--) {
      const a = history[i], p = a.positions[o.i];
      if (!p || dist(p, b.p) > speed * (b.t - a.t) / 1000 + 0.001) return false;
      if (a.t <= t) {
        const k = (t - a.t) / Math.max(1, b.t - a.t);
        return dist(f, { x: p.x + (b.p.x - p.x) * k, y: p.y + (b.p.y - p.y) * k }) <= reach(f);
      }
      b = { t: a.t, p };
    }
    return false;
  }
  const open = (f) => f.slip <= 0 && f.away <= 0 && !atHome(f); // whom an ability can reach
  // What is left in the stores of a village.
  const left = (sim, v) => sim.resources.reduce((s, r) => s + v.pool[r], 0);
  // Its cards that are out of its stores: carried off, in somebody's hands, or on the ground.
  const out = (sim, v) => v.got + sim.cards.filter((c) => !c.sea && c.from === v.i).length + sim.figures.reduce((n, f) => n + (f.carry && !f.sea && f.from === v.i ? 1 : 0), 0);
  // Whether its stores can still be emptied.
  const stockedAt = (sim, v) => sim.t < sim.shutAt && left(sim, v) > 0 && out(sim, v) < v.cap;
  const stocked = (sim) => sim.villages.some((v) => stockedAt(sim, v));
  // Whether it can still lose a card: its stores are open, or one of its cards is on its way.
  const stakeAt = (sim, v) => v.got < v.cap && (sim.t < sim.shutAt || out(sim, v) > v.got);
  const atStake = (sim) => sim.villages.some((v) => stakeAt(sim, v));
  // Whether a card (in somebody's hands, or on the ground) is out of the stores of this figure's own side.
  const ours = (sim, f, c) => !c.sea && !!sim.villages[c.from] && sim.villages[c.from].side === f.side;
  // Whether a figure is where it carries a card to: on its own beach, or in the middle of its village.
  const isHome = (sim, f) => (f.home >= 0 ? dist(f, sim.villages[f.home]) <= DROP : atHome(f));
  // The cards out of the wrecks that are still to be had: in a wreck (one to come too), in somebody's hands, or on the ground.
  const adrift = (sim) => sim.wrecks.reduce((n, x) => n + x.cards.length, 0) + sim.cards.filter((c) => c.sea).length + sim.figures.reduce((n, f) => n + (f.carry && f.sea ? 1 : 0), 0);
  const foggy = (sim) => sim.t >= sim.fogAt;
  const foesOf = (sim, f) => sim.figures.filter((o) => o.side !== f.side);
  // How much o lies ahead of f: 1 straight ahead, 0 to the side, -1 behind.
  const ahead = (f, o) => { const d = dist(o, f) || 1; return ((o.x - f.x) / d) * f.dx + ((o.y - f.y) / d) * f.dy; };

  // Whether a side can see a figure: in the fog only from near, and the Wizard
  // is hidden from afar at any time. Somebody who only watches (side -1) sees
  // through the fog, and sees a Wizard when any opponent does.
  function sees(sim, side, o) {
    if (o.side === side) return true;
    const near = (r) => sim.figures.some((v) => (side < 0 ? v.side !== o.side : v.side === side) && dist(v, o) <= r);
    if (side >= 0 && foggy(sim) && !near(FOG.see)) return false;
    if (o.hero !== 'wizard' || o.carry || o.grab > 0 || o.stun > 0) return true;
    return near(knows(o, 'trait') ? MASTER.veil : VEIL);
  }
  // The same for something that lies on the ground.
  const seesSpot = (sim, side, p) => side < 0 || !foggy(sim) || sim.figures.some((v) => v.side === side && dist(v, p) <= FOG.see);

  function drop(sim, f) {
    if (!f.carry) return false;
    sim.cards.push({ x: f.x, y: f.y, res: f.carry, t: 0, sea: f.sea, from: f.from });
    f.carry = null;
    f.sea = false;
    f.from = -1;
    return true;
  }

  // f hits o: with a strike, a charge or a whirl. (ux, uy) is the way o is thrown.
  function hit(sim, f, o, knock, ux, uy) {
    if (o.hero === 'knight' && o.block <= 0) {
      o.block = knows(o, 'trait') ? MASTER.block : BLOCK;
      sim.events.push(['block', f.i, o.i]);
      return;
    }
    o.hearts = Math.max(0, o.hearts - 1);
    const gone = o.hearts === 0; // no heart left: it is carried back to where it landed
    o.stun = gone ? AWAY : STUN * (o.hero === 'barbarian' ? (knows(o, 'trait') ? MASTER.stun : 0.5) : 1);
    o.away = gone ? AWAY : 0;
    o.store = -1;
    o.grab = 0;
    o.dash = null;
    o.haste = 0;
    const lost = drop(sim, o);
    if (ux === undefined) {
      ux = o.x - f.x; uy = o.y - f.y;
      const d = Math.hypot(ux, uy);
      if (d < 1e-6) { ux = 0; uy = o.guard ? -1 : 1; } else { ux /= d; uy /= d; }
    }
    o.x += ux * knock;
    o.y += uy * knock;
    settle(o, sim.w);
    sim.events.push(['hit', f.i, o.i, lost ? 1 : 0, o.hearts]);
    if (gone) sim.events.push(['out', o.i, f.i]);
    if (gone && sim.attack && !o.guard && DUEL.last && !sim.preview) { sim.over = true; sim.why = 'beaten'; } // an attacker does not come back
  }

  // ---- rocks from the boats

  // A rock lands on a figure. It is down for a moment, and whatever it had its hands on is let go: it costs no
  // heart and no card, and whoever gets up from it is not spared the next blow. (The Knight's shield stops a rock
  // as it stops a blow.)
  function stone(sim, o) {
    if (o.hero === 'knight' && o.block <= 0) {
      o.block = knows(o, 'trait') ? MASTER.block : BLOCK;
      sim.events.push(['stoned', o.i, null, 1]);
      return;
    }
    o.stun = ROCK.stun * (o.hero === 'barbarian' ? (knows(o, 'trait') ? MASTER.stun : 0.5) : 1);
    sim.stoned = (sim.stoned || 0) + 1;
    o.rocked = true;
    o.store = -1;
    o.grab = 0;
    o.dash = null;
    o.haste = 0;
    sim.events.push(['stoned', o.i, null, 0]);
  }

  // How far from its mark a rock may land that has been held back for so long.
  const spreadOf = (hold) => ROCK.wide + (ROCK.tight - ROCK.wide) * clamp(hold / ROCK.aim, 0, 1);

  // A boat lets its rock fly at where its mark stands right now: somewhere near that, and only so far.
  function hurl(sim, b, rng) {
    const o = sim.figures[b.at];
    if (!o || b.rocks <= 0) return false;
    const a = rng() * 2 * Math.PI, off = Math.sqrt(rng()) * spreadOf(b.hold);
    let x = o.x + Math.cos(a) * off, y = o.y + Math.sin(a) * off;
    let d = Math.hypot(x - b.x, y - b.y);
    if (d > ROCK.range) { x = b.x + ((x - b.x) / d) * ROCK.range; y = b.y + ((y - b.y) / d) * ROCK.range; d = ROCK.range; }
    const T = Math.max(ROCK.least, d / ROCK.speed);
    sim.rocks.push({ x, y, fx: b.x, fy: b.y, t: T, T, by: b.i });
    b.rocks--;
    sim.events.push(['throw', null, null, b.i]);
    return true;
  }

  // A boat nobody is steering: it keeps near whom it is after, and now and then throws a rock at them, sooner
  // when they stand still with their hands full.
  function sailor(sim, b, dt, rng) {
    const br = b.brain;
    const o = sim.figures[br.like] || sim.figures[0];
    if (!o) return;
    // (each boat keeps a little to its own side of whoever it follows, so that two of them do not sail as one)
    const c = b.w.c, lean = (b.i % 2 ? 1 : -1) * Math.ceil(b.i / 2) * 0.3;
    const a = Math.atan2(o.y - c.y, o.x - c.x) + lean, d = Math.hypot(o.x - c.x, o.y - c.y);
    aim(b, c.x + Math.cos(a) * d, c.y + Math.sin(a) * d);
    if (sim.t < 0.5 || b.rocks <= 0) return;
    if (b.hold >= 0) {
      if (b.hold >= br.aim) { b.loose = true; br.wait = 4 + rng() * 7; }
      return;
    }
    br.wait -= dt;
    const busy = o.grab > 0;
    if (dist(b, o) > ROCK.range - 1 || !canBeHit(o) || (br.wait > 0 && !(busy && br.wait <= 2))) return;
    b.hold = 0;
    b.at = o.i;
    br.aim = 0.25 + rng() * (ROCK.aim - 0.2);
  }

  // ---- the abilities: each says whether it was used

  function shift(sim, o, x, y) {
    o.x = x; o.y = y;
    settle(o, sim.w);
    o.store = -1;
    o.grab = 0;
  }

  // Abilities that pick their own target go for whoever carries a card, and
  // otherwise for whoever is nearest.
  const pick = (list, f) => nearest(list.filter((o) => o.carry), f) || nearest(list, f);
  // Whom a charge would go for: somebody ahead.
  const chargeAt = (sim, f) => pick(foesOf(sim, f).filter((q) => canBeHit(q) && sees(sim, f.side, q) && dist(q, f) <= CHARGE.aim && ahead(f, q) >= CHARGE.cone), f);
  // Whom a net would catch.
  const netAt = (sim, f) => pick(foesOf(sim, f).filter((q) => open(q) && q.stun <= 0 && q.root <= 0 && sees(sim, f.side, q) && dist(q, f) <= NET.range), f);

  const ABILITY = {
    // Barbarian
    charge(sim, f) {
      if (f.root > 0) return false;
      // At the nearest opponent ahead, or straight on when there is none.
      let x = f.dx, y = f.dy;
      const o = chargeAt(sim, f);
      if (o) { const d = dist(o, f) || 1; x = (o.x - f.x) / d; y = (o.y - f.y) / d; f.dx = x; f.dy = y; }
      f.dash = { t: CHARGE.time, x, y, fx: f.x, fy: f.y };
      sim.events.push(['charge', f.i]);
      return true;
    },
    whirl(sim, f) {
      sim.events.push(['whirl', f.i]);
      for (const o of foesOf(sim, f)) if (canBeHit(o) && dist(o, f) <= WHIRL.range) hit(sim, f, o, WHIRL.knock);
      return true;
    },
    // Ranger
    sprint(sim, f) {
      f.haste = SPRINT.time;
      sim.events.push(['sprint', f.i]);
      return true;
    },
    slip(sim, f) {
      f.slip = SLIP;
      f.root = 0;
      f.slow = 0;
      sim.events.push(['slip', f.i]);
      return true;
    },
    // Druid
    net(sim, f) {
      const o = netAt(sim, f);
      if (!o) return false;
      o.root = NET.time;
      o.dash = null;
      o.store = -1; // hands in the net: no card is taken meanwhile
      o.grab = 0;
      sim.events.push(['net', f.i, o.i]);
      return true;
    },
    riptide(sim, f) {
      const caught = foesOf(sim, f).filter((o) => open(o) && dist(o, f) <= RIP.range);
      if (!caught.length) return false;
      for (const o of caught) {
        const d = dist(o, f);
        const pull = Math.min(RIP.pull, Math.max(0, d - 1));
        if (pull > 0) shift(sim, o, o.x + ((f.x - o.x) / d) * pull, o.y + ((f.y - o.y) / d) * pull);
        o.slow = Math.max(o.slow, RIP.slow);
        o.dash = null;
      }
      sim.events.push(['rip', f.i]);
      return true;
    },
    // Knight
    shove(sim, f) {
      const close = foesOf(sim, f).filter((o) => open(o) && dist(o, f) <= SHOVE.range);
      if (!close.length) return false;
      for (const o of close) {
        const d = dist(o, f);
        const ux = d < 1e-6 ? f.dx : (o.x - f.x) / d, uy = d < 1e-6 ? f.dy : (o.y - f.y) / d;
        shift(sim, o, o.x + ux * SHOVE.push, o.y + uy * SHOVE.push);
        o.dash = null;
      }
      sim.events.push(['shove', f.i]);
      return true;
    },
    barricade(sim, f) {
      const wall = { x: f.x, y: f.y, r: WALL.r, t: WALL.time };
      // The Knight steps out of it the way they were facing; everybody else is pushed out of it.
      f.x += f.dx * (WALL.r + BODY);
      f.y += f.dy * (WALL.r + BODY);
      sim.w.walls.push(wall);
      for (const o of sim.figures) settle(o, sim.w);
      if (Math.hypot(f.tx - wall.x, f.ty - wall.y) < WALL.r + BODY) { f.tx = f.x; f.ty = f.y; } // not back into it
      sim.events.push(['wall', f.i]);
      return true;
    },
    // Wizard
    step(sim, f) {
      if (f.root > 0) return false;
      const fx = f.x, fy = f.y;
      const from = [Math.round(fx * 100) / 100, Math.round(fy * 100) / 100];
      f.x += f.dx * STEP;
      f.y += f.dy * STEP;
      settle(f, sim.w);
      landed(f, fx, fy);
      f.store = -1;
      f.grab = 0;
      sim.events.push(['step', f.i, from[0], from[1]]);
      return true;
    },
    bank(sim, f) {
      sim.clouds.push({ x: f.x, y: f.y, side: f.side, t: BANK.time });
      sim.events.push(['bank', f.i]);
      return true;
    },
    // Thief
    snatch(sim, f) {
      // A card of their own stores is put straight back; any other card goes into free hands.
      const can = (x) => ours(sim, f, x) || !f.carry;
      const o = nearest(foesOf(sim, f).filter((x) => x.carry && can(x) && open(x) && dist(x, f) <= SNATCH), f);
      if (!o) return false;
      if (ours(sim, f, o)) sim.villages[o.from].pool[o.carry]++; else { f.carry = o.carry; f.sea = o.sea; f.from = o.from; }
      o.carry = null;
      o.sea = false;
      o.from = -1;
      sim.events.push(['snatch', f.i, o.i]);
      return true;
    },
    sand(sim, f) {
      sim.events.push(['sand', f.i]);
      for (const o of foesOf(sim, f)) {
        if (!open(o) || dist(o, f) > SAND.range) continue;
        o.blind = Math.max(o.blind, SAND.time);
        o.mute = Math.max(o.mute, SAND.time);
      }
      return true;
    },
  };
  const KIT = {
    knight: ['shove', 'barricade'], wizard: ['step', 'bank'], druid: ['net', 'riptide'],
    thief: ['snatch', 'sand'], barbarian: ['charge', 'whirl'], ranger: ['sprint', 'slip'],
  };

  // A charging Barbarian: straight on until somebody is in the way.
  function charging(sim, f, dt) {
    const go = (CHARGE.dist / CHARGE.time) * Math.min(dt, f.dash.t);
    for (let rest = go; rest > 1e-6 && f.dash; rest -= 0.25) {
      const s = Math.min(0.25, rest);
      f.x += f.dash.x * s;
      f.y += f.dash.y * s;
      settle(f, sim.w);
      const o = atHome(f) ? null : nearest(foesOf(sim, f).filter((x) => canBeHit(x) && dist(x, f) <= BODY * 2 + 0.2), f);
      if (!o) continue;
      if (!sim.preview) hit(sim, f, o, CHARGE.knock, f.dash.x, f.dash.y);
      if (!f.dash.steered) landed(f, f.dash.fx, f.dash.fy);
      f.dash = null;
    }
    if (f.dash && (f.dash.t -= dt) <= 0) {
      if (!f.dash.steered) landed(f, f.dash.fx, f.dash.fy);
      f.dash = null;
    }
    f.store = -1;
    f.grab = 0;
  }

  // ---- figures nobody is steering

  function nearest(list, f) {
    let best = null, bd = Infinity;
    for (const o of list) { const d = dist(o, f); if (d < bd) { bd = d; best = o; } }
    return best;
  }

  // Which ability a figure would use right now: 1 (small), 2 (big) or 0.
  // `foes` are the opponents it can see and get at, `up` those of them on their
  // feet, and `ward` says whether it is guarding its side's stores.
  function tactics(sim, f, foes, up, ward) {
    const s = f.a1 <= 0, b = f.a2 <= 0;
    if (!s && !b) return 0;
    const near = nearest(up, f);
    const nd = near ? dist(near, f) : Infinity;
    const busy = f.grab > 0;                             // in a store, taking a card
    const hot = !!f.carry || busy;                       // there is something to lose
    const danger = near && nd <= 2 && near.cd <= 0.4 && near.blind <= 0; // about to be hit
    const carrier = nearest(foes.filter((o) => o.carry && open(o)), f);
    const cdist = carrier ? dist(carrier, f) : Infinity;
    const NS = sim.w.stores.length;
    const theirs = (k) => k >= NS || sim.villages[sim.w.stores[k].v].side === f.side;
    const thief = nearest(up.filter((o) => o.grab > 0 && open(o) && theirs(o.store)), f); // somebody emptying one of its side's stores, or a wreck
    const tdist = thief ? dist(thief, f) : Infinity;
    const count = (r) => up.filter((o) => dist(o, f) <= r).length;
    const free = f.root <= 0;
    switch (f.hero) {
      case 'barbarian': {
        const mark = busy ? null : chargeAt(sim, f);
        const md = mark ? dist(mark, f) : Infinity;
        if (s && free && mark && md > 1.6 && (mark.carry || mark.grab > 0 || (f.carry && md <= 2.6) || (ward && md <= 3))) return 1;
        if (s && free && f.carry && !mark && nd <= 2.4) return 1; // break away
        const around = up.filter((o) => canBeHit(o) && dist(o, f) <= WHIRL.range * 0.9);
        if (b && around.length && (around.length >= 2 || hot || around.some((o) => o.carry || (ward && o.grab > 0)))) return 2;
        return 0;
      }
      case 'ranger':
        if (b && hot && danger) return 2;
        if (s && free && ((f.carry && nd <= 4.5) || (!f.carry && carrier && cdist > 2 && cdist <= 8) || (ward && thief && tdist > 2.5))) return 1;
        return 0;
      case 'druid': {
        const o = s ? netAt(sim, f) : null;
        const od = o ? dist(o, f) : Infinity;
        // Hold a carrier, a thief we cannot reach in time, or whoever is coming for what we hold.
        if (o && ((o.carry && od > 1.2) || (ward && o.grab > 0 && od > reach(f) * 0.9) || (hot && od > 1.7 && od <= 4))) return 1;
        if (b && !hot && ((carrier && cdist > 1.6 && cdist <= RIP.range * 0.95) || (ward && thief && tdist > reach(f) && tdist <= RIP.range * 0.95))) return 2;
        return 0;
      }
      case 'knight': {
        if (s && ((hot && nd <= SHOVE.range * 0.9) || (ward && thief && tdist <= SHOVE.range * 0.9 && (f.cd > 0.2 || tdist > reach(f))))) return 1;
        if (b && ward && thief && tdist <= 1.3 && f.cd > 0.2 && f.a1 > 0.2) return 2;
        if (b && f.carry && near && nd >= 1.6 && nd <= 3.6) {
          // Only with the pursuer behind: the wall goes up between them.
          const h = homePoint(f);
          const hl = dist(h, f) || 1;
          if (((h.x - f.x) / hl) * ((near.x - f.x) / nd) + ((h.y - f.y) / hl) * ((near.y - f.y) / nd) < -0.2) return 2;
        }
        return 0;
      }
      case 'wizard': {
        if (s && free && f.carry && nd <= 2.3) return 1;
        if (s && free && !hot && carrier && cdist > 2.2 && cdist <= STEP + 1.2 && ahead(f, carrier) > 0.85) return 1;
        // Past whoever stands in the way of the store we are going for.
        const goal = !hot && !ward && f.brain.store >= 0 ? sim.w.stores[f.brain.store] : null;
        if (s && free && goal && near && nd <= 2.6 && Math.abs(dist(goal, f) - STEP) <= 0.7 && ahead(f, goal) > 0.9 && stockedAt(sim, sim.villages[goal.v])) return 1;
        if (b && ((hot && nd <= 2.4) || (ward && thief && tdist <= 2.4))) return 2;
        return 0;
      }
      case 'thief':
        if (s && carrier && cdist <= SNATCH * 0.93 && (ours(sim, f, carrier) || !f.carry)) return 1;
        if (b && ((hot && nd <= 2.6) || (ward && thief && tdist <= SAND.range * 0.9 && count(SAND.range * 0.9) >= 2))) return 2;
        return 0;
      default:
        return 0;
    }
  }

  function think(sim, f, dt, rng) {
    const b = f.brain, w = sim.w;
    const many = sim.villages.length > 1;
    // Whoever is on their own beach is out of the fight, and a veiled Wizard is not seen.
    const foes = sim.figures.filter((o) => o.side !== f.side && !atHome(o) && sees(sim, f.side, o));
    const up = foes.filter((o) => o.stun <= 0);
    const mates = sim.figures.filter((o) => o.side === f.side && o !== f);
    const fog = foggy(sim);
    // The villages of its side that can still lose a card, the others that can still be raided, and whoever has a card of its side's.
    const held = sim.villages.filter((v) => v.side === f.side && stakeAt(sim, v));
    const prey = sim.villages.filter((v) => v.side !== f.side && stockedAt(sim, v));
    const robbers = foes.filter((o) => o.carry && ours(sim, f, o));
    // Whether it guards its side's stores right now. With one village on the island its defenders do nothing
    // else. With several, it goes raiding while nobody is near its own (a bold one at once, another after a
    // while), and comes back when somebody is.
    let ward = held.length > 0;
    if (ward && many) {
      const near = (r) => up.some((o) => held.some((v) => dist(o, v) <= r));
      const lost = robbers.length > 0 || sim.cards.some((c) => ours(sim, f, c));
      b.calm = lost || near(WATCH) ? 0 : b.calm + dt;
      b.out = prey.length > 0 && !lost && !near(b.out ? WATCH / 2 : WATCH) && (b.bold || b.out || b.calm >= b.patience);
      ward = !b.out;
    }
    const keen = many ? ward : f.guard; // (a single village's defenders strike whoever is in reach to the end)
    // Strike a little after somebody worth it comes into reach, as a person would.
    const worth = (o) => keen || f.carry || o.carry || o.grab > 0 || (many ? o.home >= 0 && dist(o, sim.villages[o.home]) <= 6 : o.guard);
    if (canStrike(f) && foes.some((o) => canBeHit(o) && worth(o) && dist(o, f) <= reach(f) * 0.92)) {
      b.react = b.react === null ? 0.22 + rng() * 0.38 : b.react - dt;
      if (b.react <= 0) { f.want = true; b.react = null; }
    } else {
      b.react = null;
    }
    const use = sim.t >= 0.4 && f.stun <= 0 && f.mute <= 0 && !atHome(f) ? tactics(sim, f, foes, up, keen) : 0;
    if (use) {
      b.cast = b.cast === null ? 0.12 + rng() * 0.3 : b.cast - dt;
      if (b.cast <= 0) { if (use === 1) f.want1 = true; else f.want2 = true; b.cast = null; }
    } else {
      b.cast = null;
    }

    b.wait -= dt;
    let gx = f.x, gy = f.y;
    // A card on the ground that it could do something with: a free hand takes any, and a card of its own side's stores is put back even with a full one.
    const loose = nearest(sim.cards.filter((c) => (!f.carry || ours(sim, f, c)) && (!fog || dist(c, f) <= FOG.see)), f);
    const carriers = foes.filter((o) => o.carry);
    const wreck = nearest(sim.wrecks.filter((x) => x.landed && x.cards.length), f); // one with a card still in it
    const coming = sim.wrecks.find((x) => !x.landed);
    // Where to wait for the next wreck: a few paces inland of where it will come ashore.
    const wait = (x) => { const d = dist(x, w.c) || 1; gx = x.x + ((w.c.x - x.x) / d) * 2; gy = x.y + ((w.c.y - x.y) / d) * 2; };
    // The way to go when there is nothing (more) to take from the stores: for what the sea has brought.
    const salvage = () => {
      if (loose && dist(loose, f) <= 8) { gx = loose.x; gy = loose.y; return true; }
      if (wreck) { gx = wreck.x; gy = wreck.y; return true; }
      if (carriers.length) {
        // Somebody else has a card: get in their way.
        const mark = nearest(carriers, f);
        const h = homePoint(mark);
        const d = dist(h, mark) || 1;
        gx = mark.x + ((h.x - mark.x) / d) * 1;
        gy = mark.y + ((h.y - mark.y) / d) * 1;
        return true;
      }
      if (mates.some((o) => o.carry)) {
        // A teammate has one: keep the others off them.
        const mate = mates.find((o) => o.carry);
        const g = nearest(up, mate);
        gx = g ? g.x : mate.x;
        gy = g ? g.y : mate.y;
        return true;
      }
      if (coming && coming.at - sim.t <= 12) { wait(coming); return true; }
      return false;
    };
    const marks = sim.marks.filter((m) => !m.done); // (an attack on the buildings: the ones that still stand)
    if (sim.marks.length) {
      const foe = nearest(foes, f);
      if (!marks.length) { const h = homePoint(f); gx = h.x; gy = h.y; }
      else if (!f.guard) {
        // The attacker: to the building that is near and that the defender is far from, and stay with it once chosen.
        const free = !foe || foe.stun > 0.6; // nobody can come for a moment
        if (!marks.some((m) => m.i === b.mark) || (free && b.wait <= 0 && f.grab <= 0)) {
          b.mark = (b.mark < 0 ? marks[Math.floor(rng() * marks.length)] : nearest(marks, f)).i; // (the first one: either)
          b.wait = 1.5;
        }
        const m = marks.find((o) => o.i === b.mark);
        // Somebody in the way who can strike: have it out with them first. Otherwise to the wall.
        if (foe && foe.stun <= 0 && dist(foe, f) <= 2.2 && f.grab <= 0 && f.cd <= 0.3) { gx = foe.x; gy = foe.y; } else { gx = m.x; gy = m.y; }
      } else if (foe) {
        // The defender: at whoever is at a wall, and otherwise between them and the building they are nearest to.
        const m = nearest(marks, foe), d = dist(m, foe) || 1;
        if (d <= m.r + BODY + BREAK.near + 1.2) { gx = foe.x; gy = foe.y; }
        else { const stand = m.r + BODY + 0.5; gx = m.x + ((foe.x - m.x) / d) * stand; gy = m.y + ((foe.y - m.y) / d) * stand; }
      } else { gx = w.village.x; gy = w.village.y; }
    } else if (f.carry && f.guard && !many) {
      // A single village's defender with a card out of a wreck: to the middle of the village with it.
      gx = w.village.x;
      gy = w.village.y;
    } else if (f.carry) {
      // Run for home, veering away from anybody who is level with us or ahead.
      const h = homePoint(f);
      const hl = dist(h, f) || 1;
      let ux = (h.x - f.x) / hl, uy = (h.y - f.y) / hl;
      const g = nearest(up, f);
      const gd = g ? dist(g, f) : Infinity;
      if (g && gd < 4.5 && hl > 2.5) {
        const ex = (g.x - f.x) / (gd || 1), ey = (g.y - f.y) / (gd || 1);
        if (ux * ex + uy * ey > -0.1) {
          const turn = ux * ey - uy * ex >= 0 ? -1 : 1; // to the side they are not on
          const sx = -uy * turn * 0.9, sy = ux * turn * 0.9;
          ux += sx;
          uy += sy;
          const l = Math.hypot(ux, uy) || 1;
          ux /= l; uy /= l;
        }
        gx = f.x + ux * 3;
        gy = f.y + uy * 3;
      } else {
        gx = h.x;
        gy = h.y;
      }
    } else if (ward) {
      const post = nearest(held, f); // the village it guards
      const mark = nearest(many ? robbers : carriers, f);
      if (loose && (!mark || dist(loose, f) < dist(mark, f) - 0.5) && (!many || ours(sim, f, loose) || dist(loose, post) <= WATCH)) {
        gx = loose.x;
        gy = loose.y;
      } else if (mark) {
        // Cut them off on their way home.
        const h = homePoint(mark);
        const d = dist(h, mark) || 1;
        gx = mark.x + ((h.x - mark.x) / d) * 1.1;
        gy = mark.y + ((h.y - mark.y) / d) * 1.1;
      } else {
        // Each defender takes a raider of their own, the one nearest the village first. (With several
        // villages: only one who has come near this one.)
        const guards = sim.figures.filter((o) => o.side === f.side);
        const active = foes.filter((o) => o.stun <= 0);
        const from = (active.length ? active : foes).filter((o) => !many || dist(o, post) <= WATCH).sort((p, q) => dist(p, post) - dist(q, post));
        const who = from.length ? from[guards.indexOf(f) % from.length] : null;
        if (who) {
          // Stand between the raider and the store they are closest to.
          const s = nearest(w.stores.filter((o) => o.v === post.i), who);
          const d = dist(s, who) || 1;
          const stand = Math.min(0.8, d);
          gx = who.x + ((s.x - who.x) / d) * stand;
          gy = who.y + ((s.y - who.y) / d) * stand;
        } else {
          gx = post.x;
          gy = post.y;
        }
      }
    } else if (f.guard && !many) {
      // A single village with nothing more to lose: its defenders go for what the sea brings too.
      if (!salvage()) { gx = w.village.x; gy = w.village.y; }
    } else if (loose && dist(loose, f) <= 8) {
      gx = loose.x;
      gy = loose.y;
    } else if (wreck && (!prey.length || dist(wreck, f) < dist(nearest(prey, f), f) - 2)) {
      gx = wreck.x;
      gy = wreck.y;
    } else if (prey.length) {
      if (b.wait <= 0 || b.store < 0 || !prey.includes(sim.villages[w.stores[b.store].v])) {
        // The store that is easy for us and awkward for them.
        let best = -1, bs = -Infinity;
        w.stores.forEach((s, k) => {
          const v = sim.villages[s.v];
          if (!prey.includes(v)) return;
          const watch = up.filter((o) => o.side === v.side), rivals = up.filter((o) => o.side !== v.side);
          const guard = watch.length ? Math.min(9, ...watch.map((o) => dist(o, s))) : 9;
          const rival = rivals.length ? Math.min(6, ...rivals.map((o) => dist(o, s))) : 6;
          const crowd = mates.some((o) => !o.carry && o.brain.store === k) ? 1.6 : 0;
          const score = guard * 1.2 + rival * 0.3 - dist(f, s) * 0.6 - crowd + (b.store === k ? 0.8 : 0) + rng() * 0.7;
          if (score > bs) { bs = score; best = k; }
        });
        b.store = best;
        b.wait = 0.5 + rng() * 0.5;
      }
      gx = w.stores[b.store].x;
      gy = w.stores[b.store].y;
    } else if (!salvage()) {
      const h = homePoint(f); // nothing left to take: back home
      gx = h.x;
      gy = h.y;
    }
    aim(f, gx, gy);
  }

  // ---- one step of the fight

  const TIMERS = ['cd', 'a1', 'a2', 'shield', 'haste', 'slip', 'root', 'slow', 'blind', 'mute', 'block'];

  function step(sim, dt, rng = Math.random) {
    sim.events = [];
    if (sim.over || !(dt > 0)) return sim;
    const was = sim.t;
    sim.t += dt;
    if (sim.t < 0) return sim; // still counting down
    if (was < 0) { sim.events.push(['go']); dt = sim.t; }
    const w = sim.w;
    // Somebody who has not touched their figure by now is played for, until they do.
    if (sim.t >= IDLE) for (const f of sim.figures.concat(sim.boats)) if (!f.touched) f.auto = true;

    for (const f of sim.figures) {
      for (const k of TIMERS) if (f[k] > 0) f[k] = Math.max(0, f[k] - dt);
      if (f.away > 0) {
        // No heart left: it lies where it fell for a moment, and is then back where it landed.
        const lying = f.away > AWAY - LIE;
        f.away = Math.max(0, f.away - dt);
        f.stun = f.away || 1e-9; // (on its feet again in the lines below, with the moment's grace everybody gets)
        if (lying && f.away <= AWAY - LIE) { f.x = f.hx; f.y = f.hy; f.tx = f.x; f.ty = f.y; }
        if (f.away === 0) { f.hearts = heartsOf(f); sim.events.push(['in', f.i]); }
      }
      if (f.stun > 0) {
        f.stun = Math.max(0, f.stun - dt);
        if (f.stun === 0) { if (f.rocked) f.rocked = false; else f.shield = SHIELD; } // (whoever gets up from a rock is not spared the next blow)
      }
    }
    // What the sea brings, and the fog.
    sim.wrecks.forEach((x, k) => {
      if (x.landed || sim.t < x.at) return;
      x.landed = true;
      sim.events.push(['wreck', null, null, k]);
    });
    if (!sim.attack && was < sim.shutAt && sim.t >= sim.shutAt) sim.events.push(['shut']);
    if (was < sim.fogAt && sim.t >= sim.fogAt) sim.events.push(['fog']);
    for (const o of w.walls) o.t -= dt;
    if (w.walls.some((o) => o.t <= 0)) w.walls = w.walls.filter((o) => o.t > 0);
    for (const o of sim.clouds) o.t -= dt;
    sim.clouds = sim.clouds.filter((o) => o.t > 0);
    for (const c of sim.cards) c.t += dt;

    for (const f of sim.figures) if (f.auto) think(sim, f, dt, rng);

    // The boats of whoever watches, and the rocks thrown from them.
    for (const b of sim.boats) {
      if (b.auto) sailor(sim, b, dt, rng);
      if (b.hold >= 0) { b.hold += dt; if (b.hold > ROCK.aim + 2.5) b.loose = true; } // (a rock is not held back for ever)
      move(b, dt);
      if (!b.loose) continue;
      b.loose = false;
      if (b.hold >= 0) hurl(sim, b, rng);
      b.hold = -1;
    }
    for (let k = sim.rocks.length - 1; k >= 0; k--) {
      const r = sim.rocks[k];
      if ((r.t -= dt) > 0) continue;
      sim.rocks.splice(k, 1);
      sim.events.push(['rock', null, null, Math.round(r.x * 100) / 100, Math.round(r.y * 100) / 100]);
      for (const o of sim.figures) if (canBeHit(o) && dist(o, r) <= ROCK.r) stone(sim, o);
    }

    // Abilities, in the order of the figures.
    for (const f of sim.figures) {
      for (let slot = 0; slot < 2; slot++) {
        const key = slot ? 'want2' : 'want1', cd = slot ? 'a2' : 'a1';
        if (!f[key]) continue;
        f[key] = false;
        const direction = slot ? 'heading2' : 'heading1', angle = f[direction];
        f[direction] = undefined;
        if (f.stun > 0 || f.mute > 0 || f[cd] > 0 || atHome(f)) continue;
        const ability = KIT[f.hero][slot];
        if (angle !== undefined && (ability === 'step' || ability === 'charge' || ability === 'barricade')) {
          f.dx = Math.cos(angle);
          f.dy = Math.sin(angle);
        }
        if (ABILITY[ability](sim, f, rng)) f[cd] = waitOf(f, slot);
      }
    }

    // Use this tick's walk for reach, including a turn sent with the strike.
    for (const f of sim.figures) if (f.stun <= 0 && !f.dash) move(f, dt);

    // Strikes land together: two who swing in the same moment both go down.
    const hits = [];
    for (const f of sim.figures) {
      if (!f.want) continue;
      f.want = false;
      const viewTime = f.viewTime;
      f.viewTime = undefined;
      if (!canStrike(f)) continue;
      f.cd = COOLDOWN;
      const struck = foesOf(sim, f).filter((o) => inReach(sim, f, o, viewTime));
      if (!struck.length) sim.events.push(['miss', f.i]);
      for (const o of struck) hits.push([f, o]);
    }
    for (const [f, o] of hits) hit(sim, f, o, o.stun > 0 ? 0 : KNOCK);

    for (const f of sim.figures) if (f.stun <= 0 && f.dash) charging(sim, f, dt);

    for (const c of sim.clouds) {
      for (const o of sim.figures) {
        if (o.side === c.side || !open(o) || dist(o, c) > BANK.r) continue;
        o.slow = Math.max(o.slow, 0.25);
        o.blind = Math.max(o.blind, 0.25);
      }
    }

    // Cards on the ground. One out of the stores: whoever reaches it has it,
    // unless it is out of their own side's stores: then they put it back. One
    // out of a wreck is for any free hand.
    for (let k = sim.cards.length - 1; k >= 0; k--) {
      const c = sim.cards[k];
      if (c.t < LOOSE) continue;
      let who = null, best = Infinity;
      for (const f of sim.figures) {
        if (f.stun > 0 || f.root > 0 || f.dash || (f.carry && !ours(sim, f, c))) continue;
        const d = dist(f, c);
        if (d <= PICK * (f.hero === 'thief' ? (knows(f, 'trait') ? MASTER.pick : 2) : 1) && d < best) { best = d; who = f; }
      }
      if (!who) continue;
      sim.cards.splice(k, 1);
      if (ours(sim, who, c)) {
        sim.villages[c.from].pool[c.res]++;
        sim.events.push(['back', who.i]);
      } else {
        who.carry = c.res;
        who.sea = !!c.sea;
        who.from = c.sea ? -1 : c.from;
        who.store = -1;
        who.grab = 0;
        sim.events.push(['pick', who.i]);
      }
    }

    const NS = w.stores.length; // (a store has a number below this, a wreck one from this on)
    for (const f of sim.figures) {
      if (f.stun > 0) continue;
      if (f.carry) {
        // Home with it: on their own beach, or in the middle of the village they live in.
        const v = f.sea ? null : sim.villages[f.from];
        if (isHome(sim, f) && (f.sea || (v && v.side !== f.side && v.got < v.cap))) {
          if (f.sea) { sim.haul.push({ pi: f.pi, res: f.carry }); f.hauled++; }
          else { sim.loot.push({ pi: f.pi, res: f.carry, from: v.pi, v: v.i }); v.got++; f.took++; }
          sim.events.push(['home', f.i, null, f.sea ? 1 : 0]);
          f.carry = null;
          f.sea = false;
          f.from = -1;
        }
        continue;
      }
      // With free hands: at a store of somebody else's village, or at a wreck that has come ashore. (An
      // attacker who has come to break buildings: at the wall of one that still stands.)
      let k = -1;
      if (!f.dash && f.root <= 0) {
        if (sim.marks.length) {
          const m = f.guard ? null : nearest(sim.marks.filter((o) => !o.done && dist(o, f) <= o.r + BODY + BREAK.near), f);
          if (m) k = MARK + m.i;
        } else {
          k = w.stores.findIndex((s) => sim.villages[s.v].side !== f.side && dist(s, f) <= STORE);
          if (k < 0) { const x = sim.wrecks.findIndex((o) => o.landed && o.cards.length && dist(o, f) <= STORE); if (x >= 0) k = NS + x; }
        }
      }
      if (k < 0) { f.store = -1; f.grab = 0; continue; }
      if (f.store !== k) { f.store = k; f.grab = 0; }
      if (k >= MARK) {
        // It gives way when somebody has stood at it for long enough in one go.
        f.grab += dt;
        if (f.grab < BREAK.time) continue;
        sim.marks.find((m) => m.i === k - MARK).done = true;
        f.grab = 0;
        f.store = -1;
        f.broke = (f.broke || 0) + 1;
        sim.events.push(['break', f.i, k]);
        continue;
      }
      const v = k < NS ? sim.villages[w.stores[k].v] : null;
      if (v && !stockedAt(sim, v)) { f.grab = 0; continue; }
      f.grab += dt;
      if (f.grab < grabTime(f)) continue;
      let got;
      if (!v) {
        got = sim.wrecks[k - NS].cards.shift();
        f.sea = true;
      } else {
        // The card of this store, or any card of the village when the store is empty.
        got = sim.resources[k % 5];
        if (v.pool[got] <= 0) {
          let n = Math.floor(rng() * left(sim, v));
          for (const r of sim.resources) { if (n < v.pool[r]) { got = r; break; } n -= v.pool[r]; }
        }
        v.pool[got]--;
        f.from = v.i;
      }
      f.carry = got;
      f.grab = 0;
      f.store = -1; // the store is no longer being emptied
      sim.events.push(['grab', f.i, k]);
    }

    // It runs its full time, unless there is nothing left to carry off: the
    // stores can lose no more, and the sea has given all it had.
    // (An attack on the buildings: until they are all broken.)
    if (sim.over) { /* (an attacker was carried off: see hit()) */ } else if (sim.t >= sim.time) { sim.over = true; sim.why = 'time'; }
    else if (sim.marks.length ? sim.marks.every((m) => m.done) : !atStake(sim) && !adrift(sim)) { sim.over = true; sim.why = 'full'; } // before its time: nothing is left to carry off
    if (sim.over) sim.events.push(['over', sim.why]);
    return sim;
  }

  // ---- what the screens are sent

  // The state of a figure, as bits.
  const FLAG = { down: 1, safe: 2, auto: 4, fast: 8, slip: 16, root: 32, slow: 64, blind: 128, mute: 256, dash: 512, block: 1024, away: 2048, sea: 4096 };
  const flagsOf = (f) => (f.stun > 0 ? FLAG.down : 0) | (f.shield > 0 ? FLAG.safe : 0) | (f.auto ? FLAG.auto : 0)
    | (f.haste > 0 ? FLAG.fast : 0) | (f.slip > 0 ? FLAG.slip : 0) | (f.root > 0 ? FLAG.root : 0) | (f.slow > 0 ? FLAG.slow : 0)
    | (f.blind > 0 ? FLAG.blind : 0) | (f.mute > 0 ? FLAG.mute : 0) | (f.dash ? FLAG.dash : 0)
    | (f.hero === 'knight' && f.block <= 0 ? FLAG.block : 0) | (f.away > 0 ? FLAG.away : 0) | (f.carry && f.sea ? FLAG.sea : 0);

  // Only for the controlling page. Rounded public countdowns are too coarse
  // for the last 100 ms of a cooldown. Each slot has a separate receipt so a
  // later movement packet cannot be mistaken for an ability confirmation.
  function controls(f, casts = [0, 0]) {
    return {
      casts, wait: [Math.ceil((f.a1 || 0) * 1000), Math.ceil((f.a2 || 0) * 1000)], stun: Math.ceil((f.stun || 0) * 1000), // (a boat has neither)
      angle: Math.atan2(f.dy, f.dx), target: [f.tx, f.ty],
    };
  }

  // A local preview uses the same collision and ability code, with only
  // visible figures as obstacles. It can't award damage, cards or a debuff.
  function previewField(me, picture) {
    const figures = [me];
    for (let i = 0; i < picture.f.length; i++) {
      const p = picture.f[i], side = picture.who[i][1];
      if (!p || side === me.side || p[2] & (FLAG.down | FLAG.safe | FLAG.slip | FLAG.away)) continue;
      figures.push({ x: p[0], y: p[1], side, w: me.w, stun: 0, shield: 0, slip: 0, carry: p[3] });
    }
    return { preview: true, figures, events: [], w: me.w };
  }
  function previewCast(me, slot, picture) {
    const ability = KIT[me.hero][slot];
    if (!['charge', 'step', 'barricade', 'sprint', 'slip', 'sand', 'whirl', 'bank'].includes(ability)) return null;
    const sim = ability === 'charge' ? previewField(me, picture)
      : { preview: true, figures: [me], events: [], w: me.w, clouds: [] };
    if (!ABILITY[ability](sim, me)) return null;
    return sim.events[0];
  }
  function previewCharge(me, picture, dt) {
    if (me.dash) charging(previewField(me, picture), me, dt);
  }

  // What one screen is sent after a step. `view` is the side the screen is
  // on, or -1 for somebody watching. Everybody in the fight sees which card is
  // carried; what is left in each store is for the village's own side alone, as
  // it is their hand. A figure the screen cannot see (a Wizard from afar, anybody
  // in the fog) is left out (0), and so is a card that lies out of sight.
  function frame(sim, view) {
    const n = (v) => Math.round(v * 100) / 100;
    const card = (res) => (view < 0 ? 9 : 1 + sim.resources.indexOf(res));
    // An attack on a neighbour has more to show: what it is after (1: the stores, 2: the buildings), which
    // buildings are broken, the boats (whose, where, rocks left, the figure its rock is held back for or -1, how
    // far along that is, and whether the game steers it) and the rocks in the air (where it lands, where it was
    // thrown, how long it still flies, and of how long).
    const more = !sim.attack ? null : {
      atk: sim.attack === 'sabotage' ? 2 : 1,
      mk: sim.marks.map((m) => (m.done ? 1 : 0)),
      b: sim.boats.map((b) => [b.pi, n(b.x), n(b.y), b.rocks, b.hold >= 0 ? b.at : -1, b.hold >= 0 ? Math.round(clamp(b.hold / ROCK.aim, 0, 1) * 100) : 0, b.auto ? 1 : 0]),
      r: sim.rocks.map((r) => [n(r.x), n(r.y), n(r.fx), n(r.fy), Math.round(r.t * 1000), Math.round(r.T * 1000)]),
    };
    return {
      ...more,
      id: sim.id,
      t: Math.round(sim.t * 1000),
      n: Math.round(sim.time * 1000),
      ph: sim.over ? 2 : sim.t < 0 ? 0 : 1,
      cap: sim.cap,             // how many cards may be carried off in all, and how many have been
      got: sim.loot.length,
      vil: sim.villages.map((v) => [v.pi, v.side, v.cap, v.got]), // the villages: whose, on which side, how many cards it may lose, and has
      shut: Math.round(sim.shutAt * 1000), // when the stores are shut
      fog: Math.round(sim.fogAt * 1000),   // and when the fog rolls in
      lead: sim.lead,
      guard: sim.guard,
      who: sim.figures.map((f) => [f.pi, f.side, HERO_IDS.indexOf(f.hero), trainMask(Object.keys(f.up)), f.home]), // (the last two: what it has learned, and the village it lives in)
      f: sim.figures.map((f) => (!sim.over && !sees(sim, view, f) ? 0 : [ // (once it is over, everybody sees how it stands)
        n(f.x), n(f.y), flagsOf(f), f.carry ? card(f.carry) : 0, f.store,
        Math.round(clamp(f.grab / (f.store >= MARK ? BREAK.time : grabTime(f)), 0, 1) * 100),
        Math.round(f.cd * 100), Math.round(f.a1 * 10), Math.round(f.a2 * 10), f.took,
        f.hearts, f.hauled, Math.ceil(f.away * 10),
        f.carry && !f.sea ? f.from + 1 : 0, // out of which village its card is: 1 for the first (0: it has none, or one out of a wreck)
      ])),
      c: sim.cards.filter((c) => seesSpot(sim, view, c)).map((c) => [n(c.x), n(c.y), card(c.res), c.sea ? 1 : 0, c.sea ? 0 : c.from + 1]),
      // The wrecks: where, whether ashore, the cards still in it, and how long until it lands.
      x: sim.wrecks.map((o) => [n(o.x), n(o.y), o.landed ? 1 : 0, o.cards.length, Math.max(0, Math.round((o.at - Math.max(0, sim.t)) * 1000)), n(o.a), o.n]),
      hauled: sim.haul.length,
      w: sim.w.walls.map((o) => [n(o.x), n(o.y)]),
      k: sim.clouds.map((o) => [n(o.x), n(o.y), o.side]),
      // Nothing is told about what a figure does that this side cannot see.
      ev: sim.events.filter((e) => !Number.isInteger(e[1]) || e[0] === 'over' || !sim.figures[e[1]] || sees(sim, view, sim.figures[e[1]])),
      // What is left in the stores of each village: for its own side alone (0 for anybody else).
      pools: sim.villages.map((v) => (view === v.side ? sim.resources.map((r) => v.pool[r]) : 0)),
    };
  }

  // The island a picture shows.
  const planOf = (f) => plan(f.who.length, f.who.reduce((m, x) => Math.max(m, x[1] + 1), 0), f.lead, Array.isArray(f.vil) ? f.vil.map((v) => v[1]) : f.guard, !!f.atk);

  // How it ended: who carried off which card and whose it was, in the order
  // they got away, and who brought home which card out of a wreck.
  // (After an attack on a neighbour, `hurt` lists which of the buildings at stake were broken.)
  const outcome = (sim) => ({
    loot: sim.loot.map((l) => ({ pi: l.pi, res: l.res, from: l.from })), haul: sim.haul.map((l) => ({ pi: l.pi, res: l.res })), why: sim.why,
    ...(sim.attack ? { hurt: sim.marks.map((m, j) => (m.done ? j : -1)).filter((j) => j >= 0) } : null), // (which of the buildings at stake: the first, the second…)
  });

  // A whole raid with nobody steering, for the tests and for a table where
  // nobody can be reached.
  function play(setup, rng = Math.random, dt = 1 / 15) {
    const sim = create({ ...setup, ready: 0, auto: setup.sides.flat().concat((setup.watch || []).map((o) => o.pi)) }, rng);
    for (let i = 0; !sim.over && i < 100000; i++) step(sim, dt, rng);
    return sim;
  }

  // A raid to practise in, with nothing at stake: one player (seat 0) and two
  // figures the game steers. As 'raid' the player moved the fog: a rival raids
  // too, and the third defends. As 'guard' the player defends against the other
  // two. As 'both' the player and one of the others each have a village, and
  // the third moved the fog: guard your own, or raid the neighbour's. It is a
  // raid on keeps (2 cards each), so that there is something to do.
  // `o.resources` are the stores and `o.time` how long it lasts. No raid of a
  // game has a number as high as a practice raid's.
  const PRACTICE_ID = 1e6;
  const isPractice = (id) => Number.isInteger(id) && id >= PRACTICE_ID;
  function practice(hero, role, o = {}, rng = Math.random) {
    const mine = heroId(hero) || HERO_IDS[0];
    const others = HERO_IDS.filter((h) => h !== mine).map((h) => ({ h, r: rng() })).sort((a, b) => a.r - b.r).map((x) => x.h);
    const resources = (Array.isArray(o.resources) ? o.resources : []).slice(0, 5);
    const any = () => resources[Math.floor(rng() * resources.length)];
    const guard = role === 'guard' ? 0 : 1;
    const hand = () => Object.fromEntries(resources.map((r) => [r, 1 + Math.floor(rng() * 2)]));
    // An attack on a neighbour, to try. As 'attack' the player has come to break two buildings of the second
    // figure's, and the third throws rocks from a boat. As 'rocks' the other two have it out over the stores,
    // and the player has the boat. It lasts as long as an attack does.
    if (role === 'attack' || role === 'rocks') {
      const me = role === 'attack';
      return {
        id: PRACTICE_ID + Math.floor(rng() * 1e6),
        sides: me ? [[0], [1]] : [[1], [2]], lead: 0,
        villages: [{ pi: me ? 1 : 2, cap: 2, hand: hand() }],
        attack: { aim: me ? 'sabotage' : 'plunder', marks: 2 },
        watch: [me ? { pi: 2, rocks: 2, at: 0 } : { pi: 0, rocks: 3 }],
        heroes: { 0: mine, 1: others[0], 2: others[1] }, trained: {},
        resources, auto: [1, 2], time: DUEL.time, wreck: [],
      };
    }
    const what = role === 'both' ? { lead: 2, villages: [{ pi: 0, cap: 2, hand: hand() }, { pi: 1, cap: 2, hand: hand() }] }
      : { lead: guard === 0 ? 1 : 0, guard, cap: 2, hand: hand() };
    return {
      id: PRACTICE_ID + Math.floor(rng() * 1e6),
      sides: [[0], [1], [2]], ...what,
      heroes: { 0: mine, 1: others[0], 2: others[1] }, trained: {},
      resources,
      auto: [1, 2],
      time: Number.isFinite(o.time) && o.time > 0 ? o.time : TIME,
      wreck: Array.from({ length: WRECKS.reduce((n, x) => n + x.cards, 0) }, any),
    };
  }

  return {
    TICK_MS, REWIND_MS, remember, controls, face, previewCast, previewCharge,
    BODY, SPEED, LOADED, LIGHT, REACH, SHORT, COOLDOWN, STUN, SHIELD, KNOCK, GRAB, STORE, PICK, LOOSE, RIM, ISLAND, BEACH, SPREAD, LEAD, RING, STORES_FAR, WATCH, READY, TIME, IDLE, VIEW,
    HEARTS, AWAY, LIE, STORES, WRECKS, WRECK_LEAST, DRIFT, DROP, FOG,
    DUEL, BREAK, MARK, MARKS, BOAT, ROCK, spreadOf, boatOf,
    CHARGE, WHIRL, SPRINT, SLIP, GAFF, NET, RIP, SLOW, BLOCK, SHOVE, WALL, STEP, BANK, VEIL, SNATCH, SAND,
    HEROES, HERO_IDS, isHero, heroId, KIT, WAIT, FLAG,
    DRILL, MASTER, TRAINING, TRAIN_IDS, trainList, trainMask, trainOf, trainText, knows, heartsOf, waitOf, grabTime,
    plan, planOf, beachAt, atHome, homePoint, create, input, away, step, frame, outcome, move, settle, aim, landed, pace, reach, sees, play,
    PRACTICE_ID, isPractice, practice,
  };
})();

if (typeof module !== 'undefined') module.exports = TideArena;
