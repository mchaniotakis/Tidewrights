'use strict';

const assert = require('node:assert/strict');
const A = require('../public/arena');
const net = require('../public/raidnet');

function duel(gap = 1.15) {
  const sim = A.create({
    ready: 0, resources: ['fish'], hand: { fish: 1 }, time: 60, cap: 1,
    sides: [[0], [1]], guard: 1, lead: 0, heroes: { 0: 'ranger', 1: 'thief' },
  });
  const [a, b] = sim.figures;
  for (const f of [a, b]) {
    f.x = f.tx = sim.w.village.x + (f === b ? gap : 0);
    f.y = f.ty = sim.w.village.y;
  }
  return { sim, a, b };
}

const tick = (sim) => { A.step(sim, A.TICK_MS / 1000); A.remember(sim); };

// Turn, cast and release between two ticks. The cast keeps the direction
// at the press. The browser preview uses an independent copy of the field.
for (const [hero, slot, kind] of [['wizard', 0, 'step'], ['barbarian', 0, 'charge'], ['knight', 1, 'wall']]) {
  const { sim, a } = duel(-4);
  a.hero = hero;
  const { x, y } = a;
  const picture = A.frame(sim, 0), me = structuredClone(a);
  A.aim(me, x + 3, y);
  A.face(me);
  const event = A.previewCast(me, slot, picture);
  assert.equal(event[0], kind);
  if (me.dash) A.previewCharge(me, picture, A.TICK_MS / 1000);
  assert.ok(me.x > x && me.y === y);
  assert.equal(a.x, x);
  assert.equal(sim.w.walls.length, 0);
  A.input(sim, 0, { x: x + 3, y, small: slot === 0, big: slot === 1 });
  A.input(sim, 0, { x, y });
  tick(sim);
  assert.ok(Math.abs(a.x - me.x) < 0.001 && a.y === me.y, hero + ' turned before casting');
  if (kind === 'charge') {
    A.input(sim, 0, { x: x + A.CHARGE.dist, y: y - 3 });
    for (let i = 0; a.dash && i < 12; i++) tick(sim);
    assert.ok(!a.dash);
    tick(sim);
    assert.ok(a.y < y, 'a turn during the charge survives landing');
  }
}
{
  const { sim, a } = duel(-4);
  const { x, y } = a;
  a.hero = 'barbarian';
  A.input(sim, 0, { x, y, small: true, heading: 0 });
  tick(sim);
  A.input(sim, 0, { x, y, strike: true });
  for (let i = 0; i < 15; i++) tick(sim);
  assert.ok(Math.abs(a.x - x - A.CHARGE.dist) < 0.001 && a.tx === a.x,
    'striking during a charge does not send the player back to the start');
}
{
  const { sim, a, b } = duel(4);
  a.hero = 'wizard';
  A.input(sim, 0, { small: true, x: a.x, y: a.y, heading: 0 });
  A.input(sim, 0, { strike: true });
  tick(sim);
  assert.equal(b.hearts, 1, 'a follow-up strike uses the teleport destination');
  assert.ok(sim.events.some((e) => e[0] === 'step'));
}
{
  const { sim, a, b } = duel();
  const frame = A.frame(sim, 0);
  const me = structuredClone(a);
  me.slow = me.root = 1;
  A.previewCast(me, 0, frame);
  A.previewCast(me, 1, frame);
  assert.ok(me.slip && A.pace(me) > A.SPEED && !me.root && !me.slow);
  assert.equal(a.haste, 0);
  me.hero = 'barbarian';
  A.previewCast(me, 1, frame);
  assert.equal(b.hearts, A.HEARTS, 'a preview never damages an opponent');
  me.hero = 'druid';
  assert.equal(A.previewCast(me, 0, frame), null, 'the server chooses a net target');
  a.a2 = 0.077;
  a.stun = 0.085;
  const control = A.controls(a, [7, 9]);
  assert.deepEqual(control.casts, [7, 9]);
  assert.equal(control.wait[1], 77);
  assert.equal(control.stun, 85);
}

// The step that brings us into range counts for a strike on that tick.
{
  const { sim, a, b } = duel(1.4);
  A.input(sim, 0, { strike: true, x: b.x, y: b.y });
  tick(sim);
  assert.equal(b.hearts, 1);
  assert.equal(a.cd, A.COOLDOWN);
}

// The target moves away while an old picture is displayed and the input
// travels to the server. No position or target is supplied by the attacker.
function chase(viewTime, change = () => {}) {
  const { sim, a, b } = duel();
  tick(sim);
  A.input(sim, 1, { x: b.x + 3, y: b.y });
  for (let i = 0; i < 3; i++) tick(sim);
  assert.ok(b.x - a.x > A.reach(a));
  change(b);
  A.input(sim, 0, { strike: true, viewTime });
  tick(sim);
  assert.equal(a.cd, A.COOLDOWN);
  return b.hearts;
}
assert.equal(chase(48), 1, 'interpolates the position shown between two ticks');
assert.equal(chase(90), 2, 'the opponent was already out of reach');
assert.equal(chase(undefined), 2, 'without a timestamp only current positions count');
assert.equal(chase(900), 2, 'no future positions');
assert.equal(chase(48, (b) => { b.shield = 0.5; }), 2, 'shield still protects');
assert.equal(chase(48, (b) => { b.slip = 0.5; }), 2, 'dodge still protects');
assert.equal(chase(48, (b) => { b.x += 3; }), 2, 'a teleport breaks the path');
{
  const { sim, b } = duel();
  tick(sim);
  A.input(sim, 1, { x: b.x + 3, y: b.y });
  for (let i = 0; i < 5; i++) tick(sim);
  A.input(sim, 0, { strike: true, viewTime: 33 });
  tick(sim);
  assert.equal(b.hearts, 2, 'an expired position cannot rescue a miss');
  for (let i = 0; i < 40; i++) tick(sim);
  assert.ok(sim.history.length <= 2 + A.REWIND_MS / A.TICK_MS);
}

assert.equal(net.delay([50, 50, 50]), 43);
assert.equal(net.delay([50, 70, 72]), 63);
assert.equal(net.delay([50, 300, 400]), 100);

// 120 ms of simulated input latency. 33 ms of the acknowledged walk
// already happened. The next command reverses direction after 60 ms.
{
  const { a } = duel();
  const inputs = [
    { n: 1, at: 0, x: a.x - 3, y: a.y },
    { n: 2, at: 100, x: a.x + 3, y: a.y },
    { n: 3, at: 160, x: a.x - 3, y: a.y },
  ];
  const sf = [a.x + A.SPEED * 0.033, a.y];
  const frame = { ack: 2, elapsed: 33 };
  const predicted = net.replay(a, sf, frame, inputs, 220);
  assert.ok(Math.abs(predicted.x - a.x) < 1e-6);
  assert.deepEqual(inputs.map((i) => i.n), [2, 3]);
  inputs.push({ n: 4, at: 220, x: a.x, y: a.y });
  assert.ok(Math.abs(net.replay(a, sf, frame, inputs, 270).x - a.x) < 1e-6, 'release stops movement');
}
console.log('Raid timing, melee compensation, protection and movement replay passed.');
