'use strict';
// Throws the 3D dice many times in the physics world alone (nothing is drawn)
// and checks what matters: every throw comes to rest, flat, inside its tray,
// showing exactly the numbers that were asked for.
//
//   node test/dice.js

const path = require('path');
const { pathToFileURL } = require('url');
const Dice = require('../public/dice3d.js');

let checks = 0;
function ok(cond, what) {
  checks++;
  if (!cond) throw new Error('FAILED: ' + what);
}

async function main() {
  const C = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'vendor', 'cannon-es-0.20.0.min.js')).href);

  // A die is a real die: opposite faces add up to 7.
  for (const v of [1, 2, 3]) ok(Dice.FACE[v].every((c, i) => c === -Dice.FACE[7 - v][i]), v + ' sits opposite ' + (7 - v));

  // Trays from a small phone to a wide screen; my throws (+1) and other players' (-1).
  let thrown = 0, missed = 0, longest = 0;
  for (const [hx, hz] of [[1.7, 1.7], [2.4, 2.2], [3, 2.9], [4.6, 3.4]]) {
    for (const dir of [1, -1]) {
      for (let a = 1; a <= 6; a++) {
        for (let b = 1; b <= 6; b++) {
          for (let k = 0; k < 3; k++) {
            thrown++;
            const rec = Dice.simulate(C, [a, b], { hx, hz, dir });
            if (!rec) { missed++; continue; } // the game shows its flat dice instead
            longest = Math.max(longest, rec.time);
            ok(rec.time > 0.3 && rec.time <= 1.75, 'a throw takes a moment, never long (' + rec.time.toFixed(2) + 's)');
            const end = rec.dice.map((d) => d[rec.n - 1]);
            [a, b].forEach((want, i) => {
              const top = Dice.showing(rec.dice[i], rec.n - 1);
              ok(top.value === want && top.y > 0.999, 'die ' + i + ' lies flat showing ' + want + ' (shows ' + top.value + ')');
              ok(Math.abs(end[i].p[0]) <= hx - 0.45 && Math.abs(end[i].p[2]) <= hz - 0.45, 'die ' + i + ' rests inside the tray');
              ok(Math.abs(end[i].p[1] - 0.5) < 0.04, 'die ' + i + ' rests on the table');
              ok(rec.dice[i].every((f) => f.p.concat(f.q).every(Number.isFinite)), 'every frame of die ' + i + ' is a real position');
            });
            ok(Math.hypot(end[0].p[0] - end[1].p[0], end[0].p[2] - end[1].p[2]) >= 1, 'the dice do not end up inside each other');
            ok(rec.hits.every((h, i) => h.t >= 0 && h.t <= rec.time + 0.01 && (!i || h.t >= rec.hits[i - 1].t)), 'knocks are in time order, within the throw');
          }
        }
      }
    }
  }
  ok(missed / thrown < 0.03, 'nearly every throw settles (' + missed + ' of ' + thrown + ' fell back to flat dice)');
  console.log('Dice: ' + checks + ' checks passed (' + thrown + ' throws, longest ' + longest.toFixed(2) + 's, ' + missed + ' fell back to flat dice).');
}

main().catch((err) => {
  console.error(err.message || err);
  process.exitCode = 1;
});
