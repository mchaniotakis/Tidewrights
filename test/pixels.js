'use strict';
// Checks the pixel art of the live raid without a browser: every picture
// builds, every character has a body, a weapon and an icon for each ability,
// the small font can write everything the raid says, and the sprite sheet
// that is shipped is the one the tile numbers were read from.
//
//   node test/pixels.js

const fs = require('fs');
const path = require('path');
const X = require('../public/pixels.js');
const A = require('../public/arena.js');

let checks = 0;
function ok(cond, what) {
  checks++;
  if (!cond) throw new Error('FAILED: ' + what);
}
const solid = (b) => { let n = 0; for (let i = 3; i < b.data.length; i += 4) if (b.data[i]) n++; return n; };

// ---- every picture builds, and has something in it
const names = X.names();
ok(names.length > 40, 'there are pictures');
for (const name of names) {
  const b = X.art(name, '#e23b3b');
  ok(b && b.w > 0 && b.h > 0 && b.data.length === b.w * b.h * 4, 'picture ' + name + ' has a size');
  ok(solid(b) > 0, 'picture ' + name + ' is not empty');
}
// a picture in a player's colour differs from player to player
for (const name of ['hut', 'boat', 'flag0', 'shield']) {
  const red = X.art(name, '#e23b3b'), blue = X.art(name, '#2f74e6');
  ok(Buffer.compare(Buffer.from(red.data), Buffer.from(blue.data)) !== 0, name + ' takes the colour of its side');
}
// the pictures the renderer asks for by name
const view = fs.readFileSync(path.join(__dirname, '..', 'public', 'raidview.js'), 'utf8');
const asked = new Set();
for (const m of view.matchAll(/\bpic\('([a-zA-Z_]+)'(?: \+ )?/g)) asked.add(m[1]);
for (const m of view.matchAll(/flashPic\('([a-zA-Z_]+)'/g)) asked.add(m[1]);
ok(asked.size > 15, 'the renderer asks for pictures by name');
for (const name of asked) {
  // 'slash' + n, 'mist' + n and the like are numbered from 0
  const hit = names.includes(name) || names.includes(name + '0');
  ok(hit, 'the renderer asks for "' + name + '", which exists');
}

// ---- the characters
const TILES_IN_SHEET = 12 * 11;
for (const id of A.HERO_IDS) {
  const gear = X.GEAR[id];
  ok(Number.isInteger(X.TILES[id]) && X.TILES[id] >= 0 && X.TILES[id] < TILES_IN_SHEET, id + ' has a body in the sheet');
  ok(gear && Number.isInteger(X.TILES[gear.weapon]), id + ' has a weapon in the sheet');
  ok(Array.isArray(gear.hand) && gear.hand.length === 2 && Number.isFinite(gear.rest), id + ' knows how to hold it');
  for (const key of A.KIT[id]) {
    ok(X.ABILITY_ICON[key] && names.includes(X.ABILITY_ICON[key]), id + "'s ability " + key + ' has an icon');
  }
  const h = A.HEROES[id];
  for (const s of [h.name, h.passive[0], h.small[0], h.big[0], h.passive[1]]) ok(X.canWrite(s), 'the font can write "' + s + '"');
}
ok(new Set(A.HERO_IDS.map((id) => X.TILES[id])).size === A.HERO_IDS.length, 'no two characters look the same');
for (const r of ['timber', 'stone', 'reed', 'fish', 'pearl', 'brick', 'lumber', 'ore', 'grain', 'wool']) {
  ok(solid(X.cardOf(r)) > 0 && solid(X.signOf(r)) > 0, 'there is a card and a sign for ' + r);
}

// ---- the font
for (const s of [
  'YOUR BEACH', 'GO!', 'DROPPED!', 'BLOCK!', 'GOT IT!', 'SAVED!', '+1', 'CHARGE!', 'WHIRL!', 'SPRINT!', 'DODGE!', 'ROOTED!', 'VINES!',
  'BASH!', 'WALL!', 'MIST!', 'SNATCHED!', 'SMOKE!', 'Left thumb walks \u00B7 right thumb strikes',
  'Arrow keys or WASD walk \u00B7 Space strikes \u00B7 Q and E are your abilities', 'You get away with 2 cards!', "Ann's raid on Ben", '0123456789',
]) ok(X.canWrite(s), 'the font can write "' + s + '"');
ok(X.textWidth('AB') > X.textWidth('A'), 'wider words are wider');
ok(!X.canWrite('\u4F60\u597D'), 'and it says so when it cannot write something');
const line = X.label('RAID', '#ffffff', '#000000');
ok(line.w >= X.textWidth('RAID') && solid(line) > 0, 'a written line is a picture');

// ---- the island
const plan = A.plan(4, 4, 0, 1);
const isl = X.island(plan, { seed: 7, sides: ['#e23b3b', '#2f74e6', '#f5821f', '#9156ea'], stores: ['#555', '#666', '#777', '#888', '#999'], beach: A.BEACH });
ok(isl.size === Math.round(plan.size * X.UNIT) && isl.ground.w === isl.size && isl.ground.h === isl.size, 'the island is painted at 16 pixels a pace');
ok(isl.foam.length === 2 && isl.decor.length > 10, 'with foam around it and things growing on it');
const again = X.island(plan, { seed: 7, sides: ['#e23b3b', '#2f74e6', '#f5821f', '#9156ea'], stores: ['#555', '#666', '#777', '#888', '#999'], beach: A.BEACH });
ok(Buffer.compare(Buffer.from(isl.ground.data), Buffer.from(again.ground.data)) === 0, 'and the same seed paints the same island for everybody');
for (const d of isl.decor) {
  ok(names.includes(d.kind), 'what grows there (' + d.kind + ') has a picture');
  // nothing grows in the village, where the chests stand
  ok(d.x > 0 && d.y > 0 && d.x < plan.size && d.y < plan.size, 'it grows on the map');
  ok(Math.hypot(d.x - plan.village.x, d.y - plan.village.y) > 2.5, 'nothing grows among the chests');
}

// ---- what a longer raid shows: hearts, what the sea brings, and the fog
// nothing grows where a wreck may come ashore
for (const spot of plan.shore) for (const d of isl.decor) ok(Math.hypot(d.x - spot.x, d.y - spot.y) > 1.5, 'nothing grows where a wreck lands');
ok(plan.shore.length >= 2, 'the island has places for a wreck');
// a card out of a wreck looks different from one out of a store, whichever card it is
for (const res of ['timber', 'pearl', '']) {
  const land = X.cardOf(res), sea = X.cardOf(res, true);
  ok(sea.w === land.w && sea.h === land.h && Buffer.compare(Buffer.from(sea.data), Buffer.from(land.data)) !== 0, 'a card out of a wreck has its own edge (' + (res || 'face down') + ')');
}
ok(solid(X.art('heart')) === solid(X.art('heartOff')), 'a heart that is lost keeps its shape');
// the fog is a veil: it repeats without a seam, thick where it lies and thin at its edge, and the island shows through both
const thick = X.fogTile(false), thin = X.fogTile(true);
const share = (b) => solid(b) / (b.w * b.h);
ok(thick.w === 64 && thick.h === 64 && thin.w === 64 && thin.h === 64, 'the fog is a tile of 64 pixels');
ok(share(thick) > 0.5 && share(thick) < 0.8, 'the thick of the fog lets the island show through: ' + share(thick).toFixed(2));
ok(share(thin) > 0.1 && share(thin) < share(thick) - 0.25, 'its edge is thinner: ' + share(thin).toFixed(2));

// ---- the sprite sheet that is shipped
const png = fs.readFileSync(path.join(__dirname, '..', 'public', 'tiny-dungeon.png'));
ok(png.subarray(1, 4).toString('latin1') === 'PNG', 'the sprite sheet is a PNG');
ok(png.readUInt32BE(16) === 192 && png.readUInt32BE(20) === 176, 'of 12 by 11 tiles of 16 pixels');
ok(fs.existsSync(path.join(__dirname, '..', 'public', 'tiny-dungeon-license.txt')), 'and its licence is shipped with it');

console.log('Pixels: ' + checks + ' checks passed (' + names.length + ' pictures, ' + A.HERO_IDS.length + ' characters, the font, the island, hearts, wrecks, the fog, the sprite sheet).');
