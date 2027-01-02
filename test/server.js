'use strict';
// Starts the real server on a spare port with a throwaway data folder and checks
// the things that matter when it is hosted: table codes, rejoining, repeated
// requests, getting a table back after the server has lost everything, and the
// clock of a raid duel.
//
//   node test/server.js

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const styles = require('../public/styles');
const E = require('../game/engine');
const arena = require('../public/arena');

const ROOT = path.join(__dirname, '..');
const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = 'http://127.0.0.1:' + PORT;
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tidewrights-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let checks = 0;
function ok(cond, what) {
  checks++;
  if (!cond) throw new Error('FAILED: ' + what);
}

let child = null;
async function start(env) {
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', TIDEWRIGHTS_DATA: DIR, PUBLIC_URL: 'http://test.invalid', ...env },
  });
  child.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  child.stdout.resume();
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + '/healthz')).ok) return; } catch (e) { /* not up yet */ }
    await sleep(50);
  }
  throw new Error('The server did not start.');
}
function stop(signal) {
  return new Promise((resolve) => {
    if (!child) return resolve();
    const c = child;
    child = null;
    c.once('exit', resolve);
    c.kill(signal || 'SIGTERM');
  });
}

async function api(body, headers) {
  const r = await fetch(BASE + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(headers || {}) }, body: JSON.stringify(body) });
  return r.json();
}

// A minimal reader for the live stream.
function stream(code, token, rev) {
  const s = { events: [], state: null, closed: false, req: null };
  s.req = http.get(BASE + '/events?t=' + code + '&token=' + token + (rev ? '&rev=' + rev : ''), (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let name = 'message', data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event: ')) name = line.slice(7);
          else if (line.startsWith('data: ')) data += line.slice(6);
        }
        if (!data) continue;
        let parsed = null;
        try { parsed = JSON.parse(data); } catch (e) { continue; }
        s.events.push({ name, data: parsed });
        if (name === 'message') s.state = parsed;
      }
    });
    res.on('close', () => { s.closed = true; });
  });
  s.req.on('error', () => { s.closed = true; });
  s.close = () => s.req.destroy();
  s.wait = async (pred, what, ms = 4000) => {
    const until = Date.now() + ms;
    for (;;) {
      const hit = pred(s);
      if (hit) return hit;
      if (Date.now() > until) throw new Error('FAILED (timed out): ' + what);
      await sleep(25);
    }
  };
  s.last = (name) => { for (let i = s.events.length - 1; i >= 0; i--) if (s.events[i].name === name) return s.events[i].data; return null; };
  return s;
}

const A = 'tokenAAAAAAAAAAAA', B = 'tokenBBBBBBBBBBBB', C = 'tokenCCCCCCCCCCCC', D = 'tokenDDDDDDDDDDDD';

// A saved table of two where a raid is about to happen: it is Ann's turn, the
// fog is hers to move, and the other player has a hut where the two `tiles`
// meet. Ann also holds a scout, so she can move the fog a second time.
function raidSave(code, bot, raids = 'duel') {
  // Neither of these characters changes what the other side is shown of a fight.
  const game = E.createGame([{ id: 's1', name: 'Ann', color: 'red', hero: 'barbarian' }, { id: 's2', name: bot || 'Ben', color: 'blue', bot: !!bot, hero: 'ranger' }], { raids });
  const ann = game.players.findIndex((p) => p.id === 's1'), other = 1 - ann;
  const corner = game.board.vertices.find((v) => v.hexes.length >= 2 && !v.hexes.includes(game.fog));
  game.phase = 'play';
  game.turn = { player: ann, number: 2, step: 'fog', dice: null, lorePlayed: false, free: 0, discards: {}, raidTargets: [], resume: 'main' };
  game.buildings[corner.id] = { owner: other, kind: 'hut' };
  game.players[other].pieces.hut--;
  for (const r of Object.keys(game.players[other].hand)) game.players[other].hand[r] = 1;
  game.players[ann].lore.push({ type: 'scout', turn: 0 });
  return {
    code, other, tiles: corner.hexes.slice(0, 2),
    room: {
      code, options: game.options, game, seq: 2, rev: 1,
      seats: [{ id: 's1', token: A, name: 'Ann', color: 'red', bot: false }, { id: 's2', token: bot ? null : B, name: bot || 'Ben', color: 'blue', bot: !!bot }],
    },
  };
}

async function main() {
  // ---- an old single-table save is picked up and given a code
  fs.writeFileSync(path.join(DIR, 'save.json'), JSON.stringify({
    seats: [{ id: 's1', token: A, name: 'Old Hand', color: 'red', bot: false }], options: { target: 8, mode: 'classic' }, game: null, seq: 1,
  }));
  await start({ TIDEWRIGHTS_SECRET: 'first-secret' });
  let r = await api({ type: 'mine', token: A });
  ok(r.ok && r.tables.length === 1 && r.tables[0].you === 'Old Hand' && /^[A-Z2-9]{6}$/.test(r.tables[0].code), 'an old save becomes a table with a code');
  ok((await api({ type: 'mine', token: B })).tables.length === 0, 'other people do not see that table as theirs');
  const old = stream(r.tables[0].code, A);
  await old.wait((s) => s.state, 'the old table is served');
  ok(old.state.options.style === 'classic' && old.state.options.mode === 'ffa' && old.state.options.target === 8, 'what old saves called the mode is now the style');
  old.close();
  ok((await fetch(BASE + '/styles.js')).ok, 'the shared styles and modes are served');

  // ---- pages and headers
  const page = await fetch(BASE + '/?t=ABCDEF');
  ok(page.ok && /Tidewrights/.test(await page.text()), 'the page is served with a table code in the address');
  ok(/default-src 'self'/.test(page.headers.get('content-security-policy') || ''), 'the page carries a content security policy');
  ok((await fetch(BASE + '/..%2fserver.js')).status !== 200, 'files outside the public folder are not served');
  ok((await fetch(BASE + '/dice3d.js')).ok, 'the 3D dice script is served');
  for (const name of fs.readdirSync(path.join(ROOT, 'public', 'vendor')).filter((f) => f.endsWith('.min.js'))) {
    const size = fs.statSync(path.join(ROOT, 'public', 'vendor', name)).size;
    const lib = await new Promise((resolve, reject) => {
      http.get(BASE + '/vendor/' + name, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
        let n = 0;
        res.on('data', (d) => { n += d.length; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes: n }));
      }).on('error', reject);
    });
    ok(lib.status === 200 && /javascript/.test(lib.headers['content-type']), name + ' is served as a script');
    ok(lib.headers['content-encoding'] === 'gzip' && lib.bytes < size / 2, name + ' goes out compressed');
    ok(/immutable/.test(lib.headers['cache-control']), name + ' may be kept by the browser');
    const plain = await fetch(BASE + '/vendor/' + name, { headers: { 'Accept-Encoding': 'identity' } });
    ok(plain.ok && (await plain.arrayBuffer()).byteLength === size, name + ' is also served uncompressed');
  }

  // ---- tables and codes
  r = await api({ type: 'create', token: A });
  ok(r.ok && /^[A-HJ-NP-Z2-9]{6}$/.test(r.code), 'creating a table gives a 6 character code');
  const code = r.code;
  const other = (await api({ type: 'create', token: C })).code;
  ok(other && other !== code, 'a second table gets its own code');

  const lost = stream('ZZZZZZ', A);
  await lost.wait((s) => s.last('gone') && s.closed, 'an unknown code answers "gone" and closes');
  r = await api({ type: 'join', token: A, t: 'ZZZZZZ', name: 'Ann' });
  ok(!r.ok && r.gone === true, 'requests to an unknown table say it is gone');

  const a = stream(code.toLowerCase(), A);
  await a.wait((s) => s.state, 'the stream sends the table');
  ok(a.state.code === code && a.state.seats.length === 0, 'codes work in lower case too');
  ok((await api({ type: 'join', token: A, t: code, name: 'Ann', color: 'blue' })).ok, 'Ann joins');
  const b = stream(code, B);
  ok((await api({ type: 'join', token: B, t: code, name: 'Ben' })).ok, 'Ben joins');
  await a.wait((s) => s.state.seats.length === 2 && s.state.seats.every((x) => x.connected), 'both are seated and connected');
  ok(a.state.you === 's1' && a.state.hostId === 's1' && b.state.you === 's2', 'each stream knows its own seat; the first is host');
  ok(a.state.options.style === 'tidewrights' && a.state.options.mode === 'ffa', 'new tables are a Tidewrights free-for-all');
  const classic = { type: 'options', t: code, options: { style: 'classic' } };
  ok(!(await api({ ...classic, token: B })).ok, 'only the host can pick the style');
  ok((await api({ ...classic, token: A })).ok, 'the host selects Classic');
  await b.wait((s) => s.state.options.style === 'classic', 'everyone sees the style change');
  ok(b.state.options.mode === 'ffa', 'changing the style leaves the mode alone');
  ok(!(await api({ type: 'shuffleTeams', token: A, t: code })).ok, 'there are no teams to shuffle in a free-for-all');
  ok((await api({ type: 'join', token: C, t: other, name: 'Cy' })).ok, 'the other table is separate');
  await sleep(100);
  ok(a.state.seats.length === 2, 'joining another table does not touch this one');

  // ---- a repeated request is answered again but not done twice
  r = await api({ type: 'addBot', token: A, t: code, rid: 'abc123xyz' });
  const again = await api({ type: 'addBot', token: A, t: code, rid: 'abc123xyz' });
  ok(r.ok && again.ok, 'the repeated request is answered');
  await a.wait((s) => s.state.seats.length === 3, 'the bot was added');
  await sleep(150);
  ok(a.state.seats.length === 3, 'the repeat did not add a second bot');
  ok((await api({ type: 'addBot', token: A, t: code, rid: 'another999' })).ok, 'a new request id is a new request');
  await a.wait((s) => s.state.seats.length === 4, 'which adds the second bot');
  ok(!(await api({ type: 'addBot', token: B, t: code })).ok, 'only the host can add bots');
  ok((await api({ type: 'removeSeat', token: A, t: code, id: 's4' })).ok, 'the host removes a bot');

  // ---- characters: everybody has one to fight live raids as, and picks it before the game
  await a.wait((s) => s.state.seats.length === 3, 'three are seated');
  const heroOf = (s, id) => s.state.seats.find((x) => x.id === id).hero;
  const pick = (token, hero, id) => api({ type: 'hero', token, t: code, hero, id });
  ok(heroOf(a, 's1') === 'knight' && heroOf(a, 's2') === 'wizard' && heroOf(a, 's3') === 'druid', 'whoever sits down is given a character nobody else has');
  ok((await pick(B, 'thief')).ok, 'Ben picks another');
  await a.wait((s) => heroOf(s, 's2') === 'thief', 'and everyone sees it');
  ok((await pick(A, 'thief')).ok, 'two players may fight as the same character');
  for (const bad of ['toString', 'constructor', 'Knight', 'warden', '', 7, null, ['barbarian'], { a: 1 }]) ok(!(await pick(B, bad)).ok, 'a character that does not exist is refused');
  ok(!(await pick(B, 'ranger', 's3')).ok && !(await pick(B, 'ranger', 's1')).ok, 'nobody chooses for somebody else');
  ok((await pick(A, 'wizard', 's3')).ok, 'but the host chooses for a bot');
  ok(!(await pick(A, 'ranger', 's2')).ok, 'not for a person');
  ok(!(await pick(D, 'ranger')).ok, 'and whoever has no seat has no character');
  await a.wait((s) => heroOf(s, 's1') === 'thief' && heroOf(s, 's3') === 'wizard', 'the table shows who fights as what');
  ok(heroOf(a, 's2') === 'thief', 'and what was refused changed nothing');

  // ---- lobby: a dropped player takes their seat back by name
  b.close();
  await a.wait((s) => s.state.seats.find((x) => x.id === 's2' && !x.connected), 'Ben shows as offline');
  const NEW = 'tokenNEWPHONE0001';
  ok((await api({ type: 'join', token: NEW, t: code, name: 'ben' })).ok, 'Ben rejoins from another device by name');
  const b2 = stream(code, NEW);
  await b2.wait((s) => s.state && s.state.you === 's2', 'and gets the same seat');
  ok(a.state.seats.filter((x) => !x.bot).length === 2 && a.state.seats.find((x) => x.id === 's2').hero === 'thief', 'no duplicate seat was made, and his character is still his');

  // ---- team games: a seat's colour is its team
  const T = (body) => api({ t: other, ...body });
  const c = stream(other, C);
  await c.wait((s) => s.state && s.state.seats.length === 1, 'Cy sees the other table');
  const colorsOf = (s) => s.state.seats.map((x) => x.color).sort().join();
  const sides = (s) => s.state.seats.reduce((n, x) => { const t = styles.teamOfColor(x.color); n[t] = (n[t] || 0) + 1; return n; }, {});
  ok((await T({ type: 'options', token: C, options: { mode: '2v2' } })).ok, 'the host picks 2v2');
  await c.wait((s) => s.state.options.mode === '2v2', 'the table is in 2v2');
  ok(c.state.options.style === 'tidewrights' && c.state.options.teamTarget === 16, 'the style is untouched and teams play to 16');
  ok(!(await T({ type: 'color', token: C, color: 'white' })).ok, 'a third team\'s colours are not in play in 2v2');
  ok(!(await T({ type: 'start', token: C })).ok, 'a team game does not start with a seat empty');
  for (let i = 0; i < 3; i++) ok((await T({ type: 'addBot', token: C })).ok, 'a bot fills a seat');
  await c.wait((s) => s.state.seats.length === 4, 'four are seated');
  ok(colorsOf(c) === 'blue,orange,red,violet' && sides(c)[0] === 2 && sides(c)[1] === 2, 'newcomers are spread over two teams of two');
  ok(!(await T({ type: 'addBot', token: C })).ok, 'a 2v2 table is full at four');
  r = await T({ type: 'join', token: D, name: 'Dee' });
  ok(!r.ok && /full/.test(r.error), 'and a fifth player cannot join it');
  const cy = () => c.state.seats.find((x) => x.id === c.state.you);
  const was = cy().color;
  const rival = c.state.seats.find((x) => x.bot && styles.teamOfColor(x.color) !== styles.teamOfColor(was));
  ok((await T({ type: 'color', token: C, color: rival.color })).ok, 'taking a bot\'s colour swaps places with it');
  await c.wait((s) => cy().color === rival.color && s.state.seats.find((x) => x.id === rival.id).color === was, 'the two changed sides');
  ok(sides(c)[0] === 2 && sides(c)[1] === 2, 'the teams are still even');
  ok((await T({ type: 'shuffleTeams', token: C })).ok, 'the host shuffles the teams');
  await sleep(100);
  ok(colorsOf(c) === 'blue,orange,red,violet', 'shuffling keeps two teams of two');
  ok((await T({ type: 'options', token: C, options: { mode: '2v2v2' } })).ok, 'the host picks 2v2v2');
  ok(!(await T({ type: 'start', token: C })).ok, '2v2v2 does not start with four players');
  ok((await T({ type: 'join', token: D, name: 'Dee', color: 'white' })).ok, 'Dee joins the third team');
  ok((await T({ type: 'addBot', token: C })).ok, 'a sixth player is added');
  await c.wait((s) => s.state.seats.length === 6, 'six are seated');
  ok([0, 1, 2].every((t) => sides(c)[t] === 2), 'three teams of two');
  r = await T({ type: 'color', token: D, color: cy().color });
  ok(!r.ok, 'a player cannot take another player\'s place');
  ok((await T({ type: 'color', token: C, color: 'white' })).ok, 'but the host can swap with anyone');
  await c.wait((s) => cy().color === 'white', 'the host moved');
  ok([0, 1, 2].every((t) => sides(c)[t] === 2), 'and the teams are still even');
  r = await T({ type: 'options', token: C, options: { mode: '2v2' } });
  ok(!r.ok && /Remove 2 players/.test(r.error), 'a full 2v2v2 table cannot be turned into 2v2');
  ok((await T({ type: 'start', token: C })).ok, 'the team game starts');
  await c.wait((s) => s.state.game, 'the team game arrives');
  const tg = c.state.game;
  ok(tg.options.mode === '2v2v2' && tg.goal === 16 && tg.teams.length === 3 && tg.teams.every((t) => t.members.length === 2), 'three teams of two play to 16');
  ok(tg.players.every((p) => p.team === styles.teamOfColor(p.color)), 'each player is on the team of their colour');
  ok(tg.players.every((p, i) => p.team !== tg.players[(i + 1) % 6].team), 'teammates never play straight after each other');
  ok(tg.players.every((p, i) => (p.team === tg.players[tg.you].team) === (p.hand !== undefined)), 'you see your teammate\'s cards and nobody else\'s');
  c.close();

  // ---- game, sealed copies
  ok((await api({ type: 'start', token: A, t: code })).ok, 'the host starts the game');
  await a.wait((s) => s.state.game && s.state.board, 'the game and the board arrive');
  const gameId = a.state.game.id;
  ok(a.state.game.options.style === 'classic' && a.state.game.costs.keep.ore === 3, 'the game uses Classic costs');
  ok(a.state.game.teams === null && a.state.game.goal === 10, 'a free-for-all has no teams');
  const as = (name) => a.state.game.players.find((p) => p.name === name).hero;
  ok(as('Ann') === 'thief' && as('Ben') === 'thief' && a.state.game.players.find((p) => p.bot).hero === 'wizard', 'everybody plays the character they had in the lobby');
  ok(!(await api({ type: 'hero', token: A, t: code, hero: 'barbarian' })).ok && as('Ann') === 'thief', 'which is locked once the game has started');
  ok(!(await api({ type: 'options', t: code, token: A, options: { style: 'tidewrights' } })).ok, 'style is locked during play');
  ok(!(await api({ type: 'options', t: code, token: A, options: { mode: '2v2' } })).ok, 'and so is the mode');
  const copy = await a.wait((s) => { const k = s.last('backup'); return k && k.rev >= s.state.rev - 1 ? k : null; }, 'players are sent a sealed copy');
  // Looked for in the bytes the copy holds, and with their quotes: three letters alone turn up in sealed text by chance.
  const sealed = Buffer.from(String(copy.blob), 'base64').toString('latin1');
  ok(typeof copy.blob === 'string' && copy.blob.length > 500 && !/token/.test(copy.blob) && !/"Ann"|"Ben"|token/.test(sealed), 'the copy is not readable');
  const watcher = stream(code, C);
  await watcher.wait((s) => s.state, 'a spectator connects');
  await sleep(1800);
  ok(!watcher.last('backup'), 'spectators are not sent a copy');
  watcher.close();

  // rejoining by name during a game
  r = await api({ type: 'join', token: C, t: code, name: 'Ben' });
  ok(!r.ok && /still connected/.test(r.error), 'a connected seat cannot be taken over by name');
  r = await api({ type: 'join', token: C, t: code, name: 'Zed' });
  ok(!r.ok && /rejoin/.test(r.error), 'strangers cannot join a running game');

  // ---- the server stops: the newest copy is handed out first
  await api({ type: 'seatBot', token: A, t: code, id: 's2', bot: true });
  const revBefore = (await a.wait((s) => s.state.game.players.find((p) => p.id === 's2').bot && s.state, 'the last change arrives')).rev;
  await stop('SIGTERM');
  await a.wait((s) => s.closed, 'the stream closes when the server stops');
  const finalCopy = a.last('backup');
  ok(finalCopy.rev >= revBefore, 'stopping hands out the newest copy (rev ' + finalCopy.rev + ' >= ' + revBefore + ')');
  ok(JSON.parse(fs.readFileSync(path.join(DIR, 'save.json'), 'utf8')).rooms.some((x) => x.code === code && x.rev >= revBefore), 'and writes the save file');

  // ---- same disk: the table is simply there again
  await start({ TIDEWRIGHTS_SECRET: 'first-secret' });
  let a2 = stream(code, A, finalCopy.rev);
  await a2.wait((s) => s.state && s.state.game, 'after a restart the game is back from the save file');
  ok(a2.state.game.id === gameId && a2.state.you === 's1', 'same game, same seat');
  ok(a2.state.game.options.style === 'classic', 'style survives a restart');
  ok(!a2.last('stale') && !a2.last('gone'), 'no copy is asked for when the disk has it');
  a2.close();
  await stop();

  // ---- wiped disk (free hosting): the browser's copy brings the table back
  fs.rmSync(path.join(DIR, 'save.json'));
  await start({ TIDEWRIGHTS_SECRET: 'first-secret' });
  a2 = stream(code, A, finalCopy.rev);
  await a2.wait((s) => s.last('gone'), 'the fresh server does not know the table');
  r = await api({ type: 'restore', token: A, blob: finalCopy.blob.slice(0, -8) + 'AAAAAAA=' });
  ok(!r.ok, 'a damaged copy is refused');
  r = await api({ type: 'restore', token: A, blob: 'x'.repeat(200) });
  ok(!r.ok, 'nonsense is refused');
  r = await api({ type: 'restore', token: A, blob: copy.blob });
  ok(r.ok && r.restored && r.code === code, 'an older copy restores the table');
  r = await api({ type: 'restore', token: B, blob: finalCopy.blob });
  ok(r.ok && r.restored, 'a newer copy from another player replaces it');
  r = await api({ type: 'restore', token: A, blob: copy.blob });
  ok(r.ok && r.restored === false, 'the older copy can no longer roll the table back');
  a2 = stream(code, A, finalCopy.rev);
  await a2.wait((s) => s.state && s.state.game, 'the restored game is served');
  ok(a2.state.game.id === gameId && a2.state.you === 's1' && a2.state.rev === finalCopy.rev, 'same game, same seat, same version');
  ok(a2.state.game.options.style === 'classic' && a2.state.game.costs.hut.wool === 1, 'restored games keep their style and prices');
  ok(a2.state.game.players.find((p) => p.id === 's2').bot === true, 'including the very last change');
  const b3 = stream(code, NEW);
  await b3.wait((s) => s.state && s.state.you === 's2', 'the other player is still seated too');
  await b3.wait((s) => s.last('backup'), 'a browser without a copy is sent one');
  // a browser holding a newer copy than the server is asked for it
  const ahead = stream(code, A, finalCopy.rev + 50);
  await ahead.wait((s) => s.last('stale'), 'a browser with a newer copy is asked to hand it over');
  ahead.close(); a2.close(); b3.close();
  await stop();

  // ---- a different secret cannot read the copies
  fs.rmSync(path.join(DIR, 'save.json'), { force: true });
  await start({ TIDEWRIGHTS_SECRET: 'second-secret' });
  r = await api({ type: 'restore', token: A, blob: finalCopy.blob });
  ok(!r.ok, 'a copy sealed with another secret is refused');

  // ---- limits
  let made = 0, refused = null;
  for (let i = 0; i < 40 && !refused; i++) {
    r = await api({ type: 'create', token: A }, { 'X-Forwarded-For': '203.0.113.9' });
    if (r.ok) made++; else refused = r.error;
  }
  ok(made === 30 && /lot of tables/.test(refused || ''), 'one visitor cannot open tables without end (' + made + ')');
  ok((await api({ type: 'create', token: A }, { 'X-Forwarded-For': '203.0.113.10' })).ok, 'other visitors are not affected');
  r = await api({ type: 'join', token: 'short', t: code, name: 'x' });
  ok(!r.ok, 'malformed keys are refused');
  const big = await fetch(BASE + '/api', { method: 'POST', body: 'x'.repeat(900000) }).then((x) => x.status, () => 'dropped');
  ok(big === 'dropped' || big >= 400, 'oversized requests are dropped');
  // One player with more open pages than allowed: the oldest stream is closed, and the server keeps running.
  const crowded = (await api({ type: 'create', token: A }, { 'X-Forwarded-For': '203.0.113.11' })).code;
  const many = [];
  for (let i = 0; i < 7; i++) { many.push(stream(crowded, A)); await sleep(40); }
  await sleep(200);
  ok((await fetch(BASE + '/healthz').then((x) => x.ok, () => false)), 'too many streams for one player do not stop the server');
  ok(many[0].closed && !many[6].closed, 'the oldest stream is the one that is closed');
  for (const s of many) s.close();
  await stop();

  // ---- a page that stops saying "still here" is shown as offline
  fs.rmSync(path.join(DIR, 'save.json'), { force: true });
  await start({ TIDEWRIGHTS_SECRET: 'x', TIDEWRIGHTS_STREAM_TIMEOUT: '1200' });
  const c3 = (await api({ type: 'create', token: A })).code;
  await api({ type: 'join', token: A, t: c3, name: 'Ann' });
  await api({ type: 'join', token: B, t: c3, name: 'Ben' });
  const alive = stream(c3, A), silent = stream(c3, B);
  const cid = (await alive.wait((s) => s.last('hello'), 'the stream is given an id')).cid;
  await alive.wait((s) => s.state && s.state.seats.length === 2 && s.state.seats.every((x) => x.connected), 'both connected');
  const beats = setInterval(() => fetch(BASE + '/beat?c=' + cid).catch(() => {}), 300);
  await alive.wait((s) => s.state.seats.find((x) => x.name === 'Ben' && !x.connected), 'the silent page is dropped and shows as offline', 5000);
  ok(silent.closed && !alive.closed, 'only the silent stream was closed');
  ok(alive.state.seats.find((x) => x.name === 'Ann').connected, 'the page that keeps in touch stays connected');
  clearInterval(beats);
  ok((await fetch(BASE + '/beat?c=nosuchstream')).status === 410, 'an unknown stream id is told to reconnect');
  alive.close();
  await stop();

  // ---- raid duels: the server keeps the clock, and keeps it through a restart
  const CLOCK = 2000;
  const clocked = { TIDEWRIGHTS_SECRET: 'x', TIDEWRIGHTS_DUEL_CLOCK: String(CLOCK) };
  const raid = raidSave('DUELAA'), botRaid = raidSave('DUELBB', 'Pebble');
  fs.writeFileSync(path.join(DIR, 'save.json'), JSON.stringify({ v: 2, rooms: [raid.room, botRaid.room] }));
  await start(clocked);
  const move = (token, action, t) => api({ type: 'action', token, t: t || raid.code, action });
  const table = async (t) => {
    const all = [stream(t, A), stream(t, B), stream(t, C)]; // Ann, Ben (who only watches at the bot's table), and a spectator
    for (const s of all) await s.wait((x) => x.state && x.state.game, 'the saved table is served');
    return all;
  };
  const duelOf = (s) => s.state.game.duel, lastOf = (s) => s.state.game.lastDuel;
  let [da, db, dw] = await table(raid.code);
  ok(da.state.game.options.raids === 'duel' && duelOf(da) === null && !da.state.duelClock, 'no raid is being fought yet');
  ok(!(await move(A, { type: 'duelPick', res: 'fish' })).ok, 'there is nothing to strike before a raid');
  ok((await move(A, { type: 'moveFog', hex: raid.tiles[0] })).ok, 'Ann moves the fog onto Ben\'s hut');
  for (const s of [da, db, dw]) await s.wait((x) => duelOf(x), 'a raid begins for everyone');
  const clock = db.state.duelClock;
  ok(clock && clock.total === CLOCK && clock.left > CLOCK / 2 && clock.left <= CLOCK, 'and everyone is sent its clock');
  ok(duelOf(da).side === 'strike' && duelOf(db).side === 'guard' && duelOf(dw).side === null, 'each is told which side they are on');
  ok(da.state.game.turn.step === 'duel' && da.state.game.waiting.length === 2, 'the game waits for both of them');
  ok(!(await move(C, { type: 'duelPick', res: 'fish' })).ok, 'a spectator has no pick to place');
  ok(!(await move(B, { type: 'duelPick', slot: 0, res: 'gold' })).ok, 'and there is no such store');
  await sleep(60);
  ok((await move(A, { type: 'duelPick', slot: 0, res: 'fish' })).ok, 'Ann places a strike');
  await da.wait((x) => duelOf(x).strike.picks[0] === 'fish', 'Ann sees her own strike');
  for (const s of [db, dw]) await s.wait((x) => duelOf(x).strike.in[0], 'the others are told that she has picked');
  ok(duelOf(db).strike.picks === undefined && duelOf(dw).strike.picks === undefined && duelOf(dw).guard.picks === undefined, 'but not where');
  ok(db.state.duelClock.left < clock.left, 'a pick does not wind the clock back');

  // the server stops in the middle of the raid
  await stop('SIGTERM');
  const kept = JSON.parse(fs.readFileSync(path.join(DIR, 'save.json'), 'utf8')).rooms.find((x) => x.code === raid.code).game;
  ok(kept.turn.step === 'duel' && kept.duel.strike.picks[0] === 'fish', 'a raid that is being fought is saved as it stands');
  await start(clocked);
  [da, db, dw] = await table(raid.code);
  const left = da.state.duelClock && da.state.duelClock.left;
  const since = Date.now();
  ok(duelOf(da) && duelOf(da).strike.picks[0] === 'fish' && duelOf(db).side === 'guard', 'after a restart the raid is still being fought');
  ok(left > CLOCK / 2 && left <= CLOCK, 'on a fresh clock');
  for (const s of [da, db, dw]) await s.wait((x) => !duelOf(x) && lastOf(x), 'the clock settles the raid', CLOCK + 3000);
  ok(Date.now() - since >= left / 2, 'not before its time');
  const done = lastOf(da);
  ok(done.strike.picks[0] === 'fish' && String(done.strike.auto) === 'false,true' && String(done.guard.auto) === 'true,true', 'the picks nobody made are placed by the clock');
  ok(da.state.game.turn.step === 'main' && !da.state.duelClock && da.state.game.waiting.length === 1, 'and the turn goes on, without a clock');
  ok(done.taken === done.hits.filter((h) => h.result === 'taken').length && da.state.game.players[raid.other].cards === 5 - done.taken, 'what was taken is gone from Ben\'s hand');
  ok(String(lastOf(dw).strike.picks) === String(done.strike.picks) && String(lastOf(dw).guard.picks) === String(done.guard.picks), 'a spectator is shown every strike and guard');
  ok(lastOf(dw).hits.every((h) => h.took === undefined) && lastOf(db).hits.every((h) => (h.result === 'taken') === (typeof h.took === 'string')), 'but only the two sides learn which cards went');
  ok(!(await move(B, { type: 'duelPick', res: 'fish' })).ok, 'a guard that comes too late is refused');

  // a second raid, settled by its last pick
  ok((await move(A, { type: 'playLore', card: 'scout' })).ok && (await move(A, { type: 'moveFog', hex: raid.tiles[1] })).ok, 'Ann sends out a scout and moves the fog again');
  for (const s of [da, db]) await s.wait((x) => duelOf(x) && duelOf(x).id === done.id + 1, 'which starts a second raid');
  const began = Date.now();
  ok(da.state.duelClock.left > CLOCK / 2, 'with a clock of its own');
  ok((await move(A, { type: 'duelPick', res: 'fish' })).ok && (await move(A, { type: 'duelPick', res: 'pearl' })).ok, 'Ann places both strikes');
  ok((await move(B, { type: 'duelPick', res: 'fish' })).ok && (await move(B, { type: 'duelPick', res: 'fish', slot: 1 })).ok, 'Ben places both guards');
  for (const s of [da, db, dw]) await s.wait((x) => lastOf(x) && lastOf(x).id === done.id + 1, 'the last pick settles the raid');
  ok(Date.now() - began < CLOCK / 2, 'without waiting for the clock');
  ok(![...lastOf(da).strike.auto, ...lastOf(da).guard.auto].includes(true) && String(lastOf(dw).hits.map((h) => h.result)) === 'blocked,taken', 'as the picks say: one strike is stopped, one gets through');
  ok(typeof lastOf(da).hits[1].took === 'string' && lastOf(dw).hits[1].took === undefined, 'and the card it took is named to Ann only');
  ok(da.state.game.turn.step === 'main' && !da.state.duelClock, 'the turn goes on');
  for (const s of [da, db, dw]) s.close();

  // a bot picks by itself, long before the clock
  [da, db, dw] = await table(botRaid.code);
  ok(duelOf(db) === null && db.state.you === null, 'Ben is only watching at the other table');
  ok((await move(A, { type: 'moveFog', hex: botRaid.tiles[0] }, botRaid.code)).ok, 'Ann raids a bot');
  await da.wait((x) => duelOf(x), 'the raid on the bot begins');
  const botBegan = Date.now();
  ok(duelOf(db).side === null && duelOf(db).guard.picks === undefined, 'someone watching sees no picks');
  ok((await move(A, { type: 'duelPick', res: 'reed' }, botRaid.code)).ok && (await move(A, { type: 'duelPick', res: 'stone' }, botRaid.code)).ok, 'Ann places both strikes');
  await da.wait((x) => lastOf(x), 'the bot places its guards and the raid is settled', CLOCK + 3000);
  ok(![...lastOf(da).strike.auto, ...lastOf(da).guard.auto].includes(true), 'every pick was made by a player, none by the clock (' + (Date.now() - botBegan) + ' ms)');
  ok(lastOf(da).guard.picks[0] !== lastOf(da).guard.picks[1], 'the bot guards two different stores');
  for (const s of [da, db, dw]) s.close();
  await stop();

  // ---- live raids: the server runs the fight, sends every screen pictures of it, and takes what the players steer
  const TIME = 1500, READY = 300;
  const fighting = (time) => ({ TIDEWRIGHTS_SECRET: 'x', TIDEWRIGHTS_SKIRMISH_TIME: String(time), TIDEWRIGHTS_SKIRMISH_READY: String(READY) });
  const live = raidSave('LVEAAA', null, 'live'), liveBot = raidSave('LVEBBB', 'Pebble', 'live');
  // At the table with the bot, the bot's character has trained, and Ann holds a Training card of her own.
  liveBot.room.game.players[liveBot.other].trained = ['trait', 'heart'];
  liveBot.room.game.players[1 - liveBot.other].lore.push({ type: 'training', turn: 0 });
  // A third table, saved before the whole table took part in a raid: one bot is raiding another, and Ann only looks on.
  const botsOnly = (() => {
    const game = E.createGame([{ id: 's1', name: 'Ann', color: 'red' }, { id: 's2', name: 'Pebble', color: 'blue', bot: true }, { id: 's3', name: 'Gull', color: 'orange', bot: true }], { raids: 'live' });
    const [peb, gull] = ['s2', 's3'].map((id) => game.players.findIndex((p) => p.id === id));
    game.phase = 'play';
    game.turn = { player: peb, number: 2, step: 'skirmish', dice: null, lorePlayed: false, free: 0, discards: {}, raidTargets: [], resume: 'main' };
    for (const r of Object.keys(game.players[gull].hand)) game.players[gull].hand[r] = 1;
    game.duelSeq = 1;
    game.skirmish = { id: 1, leader: peb, victim: gull, cap: 1, raiders: [peb], guards: [gull] };
    for (const p of game.players) delete p.hero; // nobody had a character then
    return { code: 'LVECCC', gull, room: { code: 'LVECCC', options: game.options, game, seq: 3, rev: 1,
      seats: [{ id: 's1', token: A, name: 'Ann', color: 'red', bot: false }, { id: 's2', token: null, name: 'Pebble', color: 'blue', bot: true }, { id: 's3', token: null, name: 'Gull', color: 'orange', bot: true }] } };
  })();
  // A table of bots alone, in the middle of a raid as it is saved today: everybody is in it, and the sea brings two pearls.
  const botsNow = (() => {
    const game = E.createGame([{ id: 's1', name: 'Reef', color: 'red', bot: true }, { id: 's2', name: 'Pebble', color: 'blue', bot: true }, { id: 's3', name: 'Gull', color: 'orange', bot: true }], { raids: 'live' });
    const [peb, gull] = ['s2', 's3'].map((id) => game.players.findIndex((p) => p.id === id));
    game.phase = 'play';
    game.turn = { player: peb, number: 2, step: 'skirmish', dice: null, lorePlayed: false, free: 0, discards: {}, raidTargets: [], resume: 'main' };
    game.players.forEach((p, i) => { for (const r of Object.keys(p.hand)) p.hand[r] = i === gull ? 1 : 0; });
    game.duelSeq = 1;
    game.skirmish = { id: 1, leader: peb, victim: gull, cap: 1, sides: [[0], [1], [2]], lead: peb, guard: gull, wreck: ['pearl', 'pearl'] };
    return { code: 'LVEEEE', peb, gull, room: { code: 'LVEEEE', options: game.options, game, seq: 3, rev: 1,
      seats: [{ id: 's1', token: null, name: 'Reef', color: 'red', bot: true }, { id: 's2', token: null, name: 'Pebble', color: 'blue', bot: true }, { id: 's3', token: null, name: 'Gull', color: 'orange', bot: true }] } };
  })();
  // And a table of three people, where Ann is about to raid Ben: Cy is in that fight too.
  const trio = (() => {
    const game = E.createGame([{ id: 's1', name: 'Ann', color: 'red', hero: 'barbarian' }, { id: 's2', name: 'Ben', color: 'blue', hero: 'ranger' }, { id: 's3', name: 'Cy', color: 'orange', hero: 'druid' }], { raids: 'live' });
    const [ann, ben, cy] = ['s1', 's2', 's3'].map((id) => game.players.findIndex((p) => p.id === id));
    const corner = game.board.vertices.find((v) => v.hexes.length >= 2 && !v.hexes.includes(game.fog));
    game.phase = 'play';
    game.turn = { player: ann, number: 2, step: 'fog', dice: null, lorePlayed: false, free: 0, discards: {}, raidTargets: [], resume: 'main' };
    game.buildings[corner.id] = { owner: ben, kind: 'hut' };
    game.players[ben].pieces.hut--;
    for (const r of Object.keys(game.players[ben].hand)) game.players[ben].hand[r] = 1;
    return { code: 'LVEDDD', ann, ben, cy, tile: corner.hexes[0], room: { code: 'LVEDDD', options: game.options, game, seq: 3, rev: 1,
      seats: [{ id: 's1', token: A, name: 'Ann', color: 'red', bot: false }, { id: 's2', token: B, name: 'Ben', color: 'blue', bot: false }, { id: 's3', token: C, name: 'Cy', color: 'orange', bot: false }] } };
  })();
  // And another table of three, where Ann and Ben each have a hut on the same tile: they are neighbours, and it is Ann's turn to build.
  const feud = (() => {
    const game = E.createGame([{ id: 's1', name: 'Ann', color: 'red', hero: 'barbarian' }, { id: 's2', name: 'Ben', color: 'blue', hero: 'ranger' }, { id: 's3', name: 'Cy', color: 'orange', hero: 'druid' }], { raids: 'live' });
    const [ann, ben, cy] = ['s1', 's2', 's3'].map((id) => game.players.findIndex((p) => p.id === id));
    const tile = game.board.hexes.find((h) => h.id !== game.fog);
    game.phase = 'play';
    game.turn = { player: ann, number: 2, step: 'main', dice: [3, 4], lorePlayed: false, free: 0, discards: {}, raidTargets: [], resume: 'main', attacked: false };
    game.buildings[tile.verts[0]] = { owner: ann, kind: 'hut' };
    game.buildings[tile.verts[3]] = { owner: ben, kind: 'hut' };
    game.players[ann].pieces.hut--;
    game.players[ben].pieces.hut--;
    for (const p of game.players) for (const r of Object.keys(p.hand)) p.hand[r] = 2;
    return { code: 'LVEFFF', ann, ben, cy, room: { code: 'LVEFFF', options: game.options, game, seq: 3, rev: 1,
      seats: [{ id: 's1', token: A, name: 'Ann', color: 'red', bot: false }, { id: 's2', token: B, name: 'Ben', color: 'blue', bot: false }, { id: 's3', token: C, name: 'Cy', color: 'orange', bot: false }] } };
  })();
  fs.writeFileSync(path.join(DIR, 'save.json'), JSON.stringify({ v: 2, rooms: [live.room, liveBot.room, botsOnly.room, trio.room, botsNow.room, feud.room] }));
  await start(fighting(TIME));
  const frames = (s) => s.events.filter((e) => e.name === 'arena').map((e) => e.data);
  const newest = (s) => frames(s).pop();
  const skOf = (s) => s.state.game.skirmish, lastSk = (s) => s.state.game.lastSkirmish;
  const cidOf = (s) => s.last('hello').cid;
  const steer = async (s, q, id = 1) => (await fetch(BASE + '/arena?c=' + cidOf(s) + '&i=' + id + q, { method: 'POST' })).status;
  const ann = 1 - live.other, ben = live.other;
  // The island of a fight between the two: Ann moved the fog, so the one beach is hers, and Ben starts in his village.
  const isle = arena.plan(2, 2, ann, ben);
  const to = (p) => '&x=' + p.x.toFixed(2) + '&y=' + p.y.toFixed(2);
  const ashore = (f) => arena.beachAt(isle, f.f[ann][0], f.f[ann][1]) === ann;

  // bots fight among themselves at once, and nobody is sent the fight
  const lookOn = stream(botsOnly.code, A);
  await lookOn.wait((x) => x.state && x.state.game && lastSk(x), 'a raid among bots is settled by itself', 3000);
  ok(lastSk(lookOn).id === 1 && lastSk(lookOn).taken <= 1 && lastSk(lookOn).loot.length === lastSk(lookOn).taken && lastSk(lookOn).loot.every((l) => l.res === null) && !frames(lookOn).length, 'without a fight to watch');
  ok(lastSk(lookOn).role === null && lastSk(lookOn).sides.length === 2 && lookOn.state.game.players.every((p) => arena.isHero(p.hero)), 'a raid from an older save is fought by its two sides, each as a character');
  ok(lookOn.state.game.players[botsOnly.gull].cards === 5 - lastSk(lookOn).taken && lookOn.state.game.turn.step !== 'skirmish', 'and the game goes on');
  ok(Array.isArray(lastSk(lookOn).haul) && !lastSk(lookOn).haul.length, 'a raid from before there were wrecks has none');
  lookOn.close();
  // as it is saved today: a whole minute, all three in it, and what the sea brought is handed out of the bank
  const seaSide = stream(botsNow.code, A);
  await seaSide.wait((x) => x.state && x.state.game && lastSk(x), 'a raid among three bots is settled by itself too', 3000);
  const fromSea = lastSk(seaSide).haul, afterSea = seaSide.state.game;
  ok(lastSk(seaSide).sides.length === 3 && lastSk(seaSide).taken <= 1 && !frames(seaSide).length && afterSea.options.raidTime === 60, 'the whole table was in it, for the minute a table plays unless it chooses otherwise');
  ok(Array.isArray(fromSea) && fromSea.length >= 1 && fromSea.length <= 2 && fromSea.every((l) => l.res === null && [0, 1, 2].includes(l.pi)), 'the bots brought home what the wrecks held, and somebody watching is told who, not what');
  ok(afterSea.players.reduce((n, p) => n + p.cards, 0) === 5 + fromSea.length && afterSea.players[botsNow.gull].cards === 5 - lastSk(seaSide).taken + fromSea.filter((l) => l.pi === botsNow.gull).length,
    'those cards are in their hands, on top of what the raid moved');
  const seaLine = afterSea.log.map((l) => l.text).filter((t) => /raid/.test(t)).pop();
  ok(/ From the wrecks: \S+ saves [12] cards?( and \S+ saves 1 card)?\.$/.test(seaLine), 'and the table is told: ' + seaLine);
  seaSide.close();

  let [la, lb, lw] = await table(live.code);
  ok(la.state.game.options.raids === 'live' && la.state.skirmishTime === TIME && skOf(la) === null && !frames(la).length, 'no live raid is being fought yet');
  ok(await steer(la, '&n=1&x=5&y=5') === 409, 'and there is nothing to steer');
  ok((await move(A, { type: 'moveFog', hex: live.tiles[0] }, live.code)).ok, 'Ann moves the fog onto Ben\'s hut');
  for (const s of [la, lb, lw]) await s.wait((x) => skOf(x), 'a live raid begins for everyone');
  ok(skOf(la).role === 'raid' && skOf(lb).role === 'guard' && skOf(lw).role === null && skOf(la).you === ann && skOf(lb).you === ben && skOf(lw).you === -1, 'each is told what they are there for');
  ok(la.state.game.turn.step === 'skirmish' && la.state.game.waiting.length === 2 && la.state.game.players[ben].cards === 5, 'the game waits for the fight, and nothing is taken yet');
  ok(!(await move(A, { type: 'endTurn' }, live.code)).ok, 'the turn cannot go on meanwhile');
  for (const s of [la, lb, lw]) await s.wait((x) => frames(x).length >= 2, 'everyone is sent pictures of the island');
  const first = frames(la)[0];
  ok(first.id === 1 && first.ph === 0 && first.t < 0 && first.n === TIME && first.cap === 1 && first.got === 0, 'starting with a countdown');
  ok(first.lead === ann && first.guard === ben && first.f.length === 2 && first.who.every((x, i) => x[0] === i && x[1] === i && arena.HERO_IDS[x[2]] === la.state.game.players[i].hero),
    'a picture says who is in the fight, on which side and as which character');
  ok(ashore(first) && Math.hypot(first.f[ben][0] - isle.village.x, first.f[ben][1] - isle.village.y) < 0.01, 'Ann\'s figure is on her beach and Ben\'s in his village');
  ok(newest(lb).pools.length === 1 && Array.isArray(newest(lb).pools[0]) && newest(lb).pools[0].join() === '1,1,1,1,1' && newest(la).pools[0] === 0 && newest(lw).pools[0] === 0, 'only the defender is shown what is in the stores');
  ok(JSON.stringify(first.vil) === JSON.stringify([[ben, ben, 1, 0]]) && first.who[ben][4] === 0 && first.who[ann][4] === -1, 'and everybody is told whose village it is, and who lives in it');
  ok(await steer(la, '&n=2' + to(isle.village)) === 204, 'Ann tells her figure where to go');
  ok(await steer(lw, '&n=1&x=5&y=5') === 409, 'a spectator has no figure to steer');
  ok(await steer(la, '&n=3&x=5&y=5', 7) === 409, 'and a raid that is not being fought cannot be steered');
  ok((await fetch(BASE + '/arena?c=nosuchstream&i=1&n=4&x=5&y=5', { method: 'POST' })).status === 410, 'an unknown stream id is told to reconnect');
  ok((await fetch(BASE + '/arena?c=' + cidOf(la) + '&i=1&n=5&x=1&y=1')).status === 404, 'steering is not done with a GET');
  await la.wait((x) => newest(x).ph === 1 && newest(x).f[ann][1] < first.f[ann][1] - 0.5, 'after the countdown her figure walks', READY + 2000);
  await lw.wait((x) => newest(x).f[ann][1] < first.f[ann][1] - 0.5, 'for everyone to see');
  ok(newest(la).f[ben][1] === first.f[ben][1], 'while Ben\'s stands where it was');
  // two calls that overtake each other: the older "go there" does not undo the newer one
  const wasAt = { x: newest(la).f[ann][0], y: newest(la).f[ann][1] };
  ok(await steer(la, '&n=9' + to({ x: wasAt.x - 6, y: wasAt.y })) === 204 && await steer(la, '&n=8' + to({ x: wasAt.x + 6, y: wasAt.y })) === 204, 'Ann sends two more');
  await la.wait((x) => Math.abs(newest(x).f[ann][0] - wasAt.x) > 0.3, 'and her figure turns');
  ok(newest(la).f[ann][0] < wasAt.x, 'the way the newer one said');
  ok(await steer(lb, '&s=1') === 204, 'Ben strikes');
  await lw.wait((x) => frames(x).some((f) => f.ev.some((e) => e[0] === 'miss' && e[1] === ben)), 'and everyone sees him hit nothing');
  ok(newest(la).f[ben][6] > 0, 'after which he has to wait before he can strike again');

  // Both transports share the stream's seat and the movement sequence.
  const socketUrl = (s) => BASE.replace('http:', 'ws:') + '/arena?c=' + cidOf(s) + '&run=' + newest(s).run;
  const socket = new WebSocket(socketUrl(la));
  const received = [];
  socket.onmessage = (ev) => received.push(JSON.parse(ev.data));
  socket.onopen = () => {
    socket.send('&n=11&x=10&y=10');
    socket.send('&n=10&x=22&y=22');
  };
  await la.wait(() => received.some((f) => f.ack === 11 && !ashore(f)), 'socket turn off the beach');
  socket.send('&s=1');
  await la.wait(() => received.some((f) => f.ack === 11 && f.ev.some((e) => e[0] === 'miss' && e[1] === ann)), 'socket strike with the newer direction');
  const ack = received.find((f) => f.ack === 11);
  ok(ack.elapsed > 0 && ack.run === first.run && !(ack.pools && ack.pools[0]) && !newest(lw).ack, 'only the player sees their acknowledgment, and only the guard sees the stores');
  socket.send('&n=12&a=2&h=0');
  socket.send('&n=13&x=10&y=10');
  await la.wait(() => received.some((f) => f.ack === 13 && f.control.casts[1] === 12 && f.control.wait[1] > 0), 'a cast has its own receipt even after another movement');
  ok(!newest(lw).control && newest(lb).control.casts[1] === 0, 'only the casting page gets its receipt');
  socket.close();
  await la.wait(() => newest(la).ack === 13, 'stream resumes after a disconnected socket');
  ok(await steer(la, '&n=14&x=10&y=10') === 204, 'HTTP steering still works after fallback');

  // the server stops in the middle of the fight
  await stop('SIGTERM');
  const keptLive = JSON.parse(fs.readFileSync(path.join(DIR, 'save.json'), 'utf8')).rooms.find((x) => x.code === live.code).game;
  ok(keptLive.turn.step === 'skirmish' && keptLive.skirmish.id === 1 && keptLive.skirmish.sides.length === 2 && !('arena' in keptLive), 'a live raid that is being fought is saved as an open raid');
  await start(fighting(TIME));
  [la, lb, lw] = await table(live.code);
  await la.wait((x) => frames(x).length > 0, 'after a restart the fight starts over');
  const restarted = Date.now();
  ok(frames(la)[0].id === 1 && frames(la)[0].ph === 0 && ashore(frames(la)[0]) && skOf(la).role === 'raid' && skOf(lb).role === 'guard', 'from the countdown, with everyone back in place');
  ok(await steer(la, '&n=1' + to(isle.lands[ann])) === 204 && await steer(lb, '&n=1' + to(isle.village)) === 204, 'this time both hold their figures still');
  await lb.wait(() => newest(lb), 'guard sees the new countdown');
  const guardSocket = new WebSocket(socketUrl(lb));
  let guardFrame;
  guardSocket.onmessage = (ev) => { guardFrame = JSON.parse(ev.data); };
  await lb.wait(() => guardFrame, 'a socket opens after the server restarts');
  ok(guardFrame.run !== first.run && guardFrame.pools[0].length === 5, 'a fresh raid and the defender view on the socket');
  for (const s of [la, lb, lw]) await s.wait((x) => !skOf(x) && lastSk(x), 'when time is up the raid is settled', READY + TIME + 3000);
  await lb.wait(() => guardSocket.readyState === WebSocket.CLOSED, 'the socket closes at settlement');
  ok(newest(lb).ph === 2, 'the final frame precedes the result on the board stream');
  ok(Date.now() - restarted >= TIME, 'not before its time');
  const end = newest(lw);
  ok(end.ph === 2 && end.got === 0 && end.ev.some((e) => e[0] === 'over' && e[1] === 'time') && end.f[ann][2] === 0, 'the last picture says how it ended');
  ok(lastSk(la).taken === 0 && lastSk(la).loot.length === 0 && lastSk(lw).loot.length === 0 && lastSk(lb).role === 'guard', 'nothing was carried off');
  ok(la.state.game.turn.step === 'main' && la.state.game.waiting.length === 1 && la.state.game.players[ben].cards === 5, 'and the turn goes on');
  ok(await steer(la, '&n=2&x=5&y=5') === 409, 'a figure cannot be steered once the raid is over');
  const sent = frames(la).length;
  await sleep(250);
  ok(frames(la).length === sent, 'and no more pictures are sent');

  // three at a table: everybody is in the raid, and every raider is there for themselves
  const [ta, tb, tc] = await table(trio.code);
  ok((await move(A, { type: 'moveFog', hex: trio.tile }, trio.code)).ok, 'at a table of three, Ann raids Ben');
  for (const s of [ta, tb, tc]) await s.wait((x) => skOf(x) && frames(x).length > 0, 'and all three are sent the fight');
  ok(skOf(ta).role === 'raid' && skOf(tb).role === 'guard' && skOf(tc).role === 'raid' && skOf(tc).you === trio.cy && skOf(ta).you === trio.ann && ta.state.game.waiting.length === 3, 'Cy raids too, on a side of his own');
  const isle3 = arena.plan(3, 3, trio.ann, trio.ben);
  const landed = frames(tc)[0];
  const beachOf = (i) => arena.beachAt(isle3, landed.f[i][0], landed.f[i][1]);
  ok(landed.f.length === 3 && landed.lead === trio.ann && landed.guard === trio.ben && beachOf(trio.cy) === trio.cy && beachOf(trio.ann) === trio.ann && beachOf(trio.ben) === -1, 'each raider lands on a beach of their own');
  ok(landed.f.every((f) => f[10] === arena.HEARTS && f[11] === 0 && f[12] === 0) && landed.n === TIME && landed.shut === TIME && landed.fog === TIME * (1 - arena.FOG.share) && Array.isArray(landed.x) && !landed.x.length && landed.hauled === 0,
    'everybody has their hearts, and a raid as short as this test\'s has its stores open all through and no wreck');
  ok(Array.isArray(newest(tb).pools[0]) && newest(tc).pools[0] === 0 && newest(ta).pools[0] === 0, 'and only Ben is shown his stores');
  ok(await steer(ta, '&n=1' + to(isle3.lands[trio.ann])) === 204 && await steer(tb, '&n=1' + to(isle3.village)) === 204 && await steer(tc, '&n=1' + to(isle3.village)) === 204, 'Ann and Ben stay where they are, and Cy sets off');
  await ta.wait((x) => newest(x).ph === 1 && Math.hypot(newest(x).f[trio.cy][0] - landed.f[trio.cy][0], newest(x).f[trio.cy][1] - landed.f[trio.cy][1]) > 0.5, 'which the others see', READY + 2000);
  for (const s of [ta, tb, tc]) await s.wait((x) => !skOf(x) && lastSk(x), 'the raid of three is settled when time is up', READY + TIME + 3000);
  ok(lastSk(tc).role === 'raid' && lastSk(tc).taken === 0 && tc.state.game.turn.step === 'main' && tc.state.game.players[trio.ben].cards === 5, 'and the game goes on');
  // an attack on a neighbour: the two of them fight, and the third is in a boat with rocks to throw
  const [fa, fb, fc] = await table(feud.code);
  ok(fa.state.game.hints.attack.length === 1 && fa.state.game.hints.attack[0].pi === feud.ben && fa.state.game.hints.attack[0].marks === 1 && !fb.state.game.hints.attack.length, 'at a table of neighbours, Ann is told whom she can attack');
  ok(!(await move(B, { type: 'attack', target: feud.ann, aim: 'plunder' }, feud.code)).ok && !(await move(A, { type: 'attack', target: feud.cy, aim: 'plunder' }, feud.code)).ok, 'nobody attacks out of turn, or somebody who is no neighbour');
  ok((await move(A, { type: 'attack', target: feud.ben, aim: 'sabotage' }, feud.code)).ok, 'Ann attacks Ben, to break his hut');
  for (const s of [fa, fb, fc]) await s.wait((x) => skOf(x) && frames(x).length > 0, 'and all three are sent the fight');
  ok(skOf(fa).role === 'raid' && skOf(fb).role === 'guard' && skOf(fc).role === 'watch' && skOf(fc).you === -1 && skOf(fc).attack.aim === 'sabotage' && skOf(fc).attack.marks.length === 1 && skOf(fc).watch.join() === String(feud.cy),
    'Ann attacks, Ben defends, and Cy looks on');
  ok(fa.state.game.players[feud.ann].cards === 8 && fa.state.game.players[feud.ben].truce === true && fa.state.game.waiting.length === 3, 'the attack is paid for at once, Ben will be left in peace after it, and the game waits for all three');
  const met = frames(fc)[0];
  ok(met.atk === 2 && met.mk.length === 1 && met.mk[0] === 0 && met.f.length === 2 && met.b.length === 1 && met.b[0][0] === feud.cy && met.b[0][3] === 2 && met.r.length === 0 && met.n === TIME,
    'the picture of it has the two of them, the hut at stake, and Cy\'s boat with two rocks');
  ok(met.f[0][10] === arena.HEARTS + arena.DUEL.both && met.f[1][10] === arena.HEARTS + arena.DUEL.both + arena.DUEL.home, 'both have more hearts than in a raid, and Ben one more');
  const sea = arena.planOf(met);
  ok(await steer(fc, '&n=1' + to({ x: sea.c.x, y: sea.c.y - sea.R - 1 })) === 204, 'Cy steers his boat');
  await fc.wait((x) => newest(x).ph === 1, 'the fight begins', READY + 2000);
  ok(await steer(fc, '&rt=1') === 204, 'and throws a rock at Ben');
  await fa.wait((x) => newest(x).b[0][3] === 1 && Math.hypot(newest(x).b[0][1] - met.b[0][1], newest(x).b[0][2] - met.b[0][2]) > 0.3, 'which everybody sees: the boat has moved and has one rock left', 2000);
  ok(frames(fa).some((f) => f.r && f.r.length === 1), 'and the rock was seen in the air');
  ok(await steer(fc, '&rt=7') === 204 && await steer(fa, '&rt=1') === 204, 'a rock at nobody, or from somebody who has none, is not an error');
  for (const s of [fa, fb, fc]) await s.wait((x) => !skOf(x) && lastSk(x), 'the attack is settled when time is up', READY + TIME + 3000);
  ok(lastSk(fc).role === 'watch' && lastSk(fc).attack.aim === 'sabotage' && Array.isArray(lastSk(fc).attack.hurt) && lastSk(fc).attack.hurt.length === 0 && fc.state.game.turn.step === 'main' && fc.state.game.turn.player === feud.ann,
    'nobody went near the hut, so nothing is broken, and Ann\'s turn goes on');
  ok(newest(fa).b[0][3] === 1, 'the rock thrown at nobody was never thrown');
  ok(!(await move(A, { type: 'attack', target: feud.ben, aim: 'plunder' }, feud.code)).ok && fa.state.game.players[feud.ben].truce === true && !fa.state.game.hints.attack.length, 'and she cannot attack a second time in her turn');
  for (const s of [la, lb, lw, ta, tb, tc, fa, fb, fc]) s.close();
  await stop();

  // a raid that is won: Ann fetches a card and carries it home, while at another table she leaves her figure to the game
  const LONG = 14000;
  await start(fighting(LONG));
  [la, lb, lw] = await table(live.code);
  const [ba] = [stream(liveBot.code, A)];
  await ba.wait((x) => x.state && x.state.game, 'the table with the bot is served');
  ok((await move(A, { type: 'moveFog', hex: liveBot.tiles[0] }, liveBot.code)).ok, 'Ann raids a bot');
  ok((await move(A, { type: 'playLore', card: 'scout' }, live.code)).ok && (await move(A, { type: 'moveFog', hex: live.tiles[1] }, live.code)).ok, 'and, at the first table, sends out a scout and moves the fog again');
  for (const s of [la, lb, lw]) await s.wait((x) => skOf(x) && skOf(x).id === 2 && frames(x).length > 0, 'which starts a second live raid');
  const fightBegan = Date.now();
  ok(await steer(lb, '&n=1' + to(isle.village), 2) === 204 && await steer(la, '&n=1' + to(isle.stores[3]), 2) === 204, 'Ben holds still and Ann runs for a store');
  // on her way she uses her big ability (a whirl or slipping away, as her character has it)
  await la.wait((x) => newest(x).ph === 1 && !ashore(newest(x)), 'she leaves her beach', READY + 4000);
  ok(await steer(la, '&a=2', 2) === 204, 'and uses her big ability');
  await lw.wait((x) => frames(x).some((f) => f.ev.some((e) => ['whirl', 'slip'].includes(e[0]) && e[1] === ann)), 'which everyone sees');
  await la.wait((x) => newest(x).f[ann][8] > 100 && newest(x).f[ann][7] === 0, 'after that it has to be waited for, and her small one is untouched');
  await la.wait((x) => newest(x).f[ann][3] > 0, 'at the store she takes a card', 9000);
  const carried = newest(la).f[ann][3];
  ok(carried === 4 && frames(la).some((f) => f.ev.some((e) => e[0] === 'grab' && e[1] === ann && e[2] === 3)), 'from the store she stood in');
  await lw.wait((x) => newest(x).f[ann][3] > 0, 'everyone sees that she carries one');
  ok(newest(lb).f[ann][3] === carried && newest(lw).f[ann][3] === 9 && newest(lb).pools[0].reduce((a, b) => a + b, 0) === 4, 'but only those in the fight see which');
  ok(await steer(la, '&n=2' + to(isle.lands[ann]), 2) === 204, 'she runs back to her beach');
  for (const s of [la, lb, lw]) await s.wait((x) => lastSk(x) && lastSk(x).id === 2, 'and with the card home the raid is over', 9000);
  ok(Date.now() - fightBegan < LONG, 'before time is up');
  ok(newest(lw).ph === 2 && newest(lw).got === 1 && newest(lw).ev.some((e) => e[0] === 'over' && e[1] === 'full') && frames(lw).some((f) => f.ev.some((e) => e[0] === 'home' && e[1] === ann)), 'as the last picture says');
  const took = lastSk(la).loot;
  ok(lastSk(la).taken === 1 && took.length === 1 && took[0].pi === ann && took[0].res === E.rulesFor(keptLive).resources[carried - 1] && JSON.stringify(lastSk(lb).loot) === JSON.stringify(took)
    && JSON.stringify(lastSk(lw).loot) === JSON.stringify([{ pi: ann, res: null, from: ben }]) && took[0].from === ben, 'the card she carried is the one that was taken');
  ok(la.state.game.players[ann].hand[took[0].res] === 1 && lb.state.game.players[ben].hand[took[0].res] === 0 && la.state.game.players[ben].cards === 4, 'and it is in her hand now');
  ok(la.state.game.log.slice(-1)[0].text === 'You raid Ben and take 1 ' + took[0].res + '.' && lw.state.game.log.slice(-1)[0].text === 'Ann raids Ben and takes 1 card.', 'the table is told, each as much as they may know');
  ok(la.state.game.turn.step === 'main', 'the turn goes on');
  // meanwhile, at the other table: the game steers for the bot from the start, and for Ann once she has not touched her figure
  const bot = liveBot.other, annThere = 1 - liveBot.other;
  ok(frames(ba).length > 0 && frames(ba).find((f) => f.ph === 1).f[bot][2] & 4, 'the bot\'s figure is steered by the game');
  ok(!(frames(ba).find((f) => f.ph === 1).f[annThere][2] & 4) && frames(ba).some((f) => f.f[annThere][2] & 4), 'and so is Ann\'s, after a while');
  await ba.wait((x) => lastSk(x), 'that raid comes to an end by itself', READY + LONG + 3000);
  ok(lastSk(ba).taken <= 1 && lastSk(ba).loot.length === lastSk(ba).taken && ba.state.game.players[bot].cards === 5 - lastSk(ba).taken && ba.state.game.turn.step === 'main', 'and is settled like any other');
  // what the characters have learned: the bot fought with it, and Ann's character learns something now
  const opening = frames(ba).find((f) => f.ph === 0);
  ok(opening.who[bot][3] === 5 && opening.who[annThere][3] === 0 && opening.f[bot][10] === arena.HEARTS + 1 && opening.f[annThere][10] === arena.HEARTS, 'a picture says what each character has learned, and a stout heart shows');
  ok(ba.state.game.players[bot].trained.join() === 'heart,trait' && ba.state.game.players[annThere].trained.length === 0, 'and so does the table');
  ok(!(await move(A, { type: 'playLore', card: 'training' }, liveBot.code)).ok && !(await move(A, { type: 'playLore', card: 'training', skill: 'wings' }, liveBot.code)).ok, 'a Training card wants to be told what to learn');
  ok((await move(A, { type: 'playLore', card: 'training', skill: 'drill' }, liveBot.code)).ok, 'Ann\'s character learns something');
  await ba.wait((x) => x.state.game.players[annThere].trained.join() === 'drill', 'which the table is shown');
  ok(ba.state.game.log.slice(-1)[0].text === 'Ann trains the Barbarian: Drill.' && !ba.state.game.players[annThere].lore.some((c) => c.type === 'training'), 'and told, and the card is played');
  ok(!(await move(A, { type: 'playLore', card: 'scout' }, liveBot.code)).ok, 'it was her lore card for this turn');
  for (const s of [la, lb, lw, ba]) s.close();
  await stop();

  // ---- without a configured secret the key is kept next to the save file
  fs.rmSync(path.join(DIR, 'save.json'), { force: true });
  await start({ TIDEWRIGHTS_SECRET: '' });
  const c2 = (await api({ type: 'create', token: A })).code;
  await api({ type: 'join', token: A, t: c2, name: 'Ann' });
  const s1 = stream(c2, A);
  const k = await s1.wait((s) => s.last('backup'), 'a copy is sent');
  await stop();
  ok(fs.existsSync(path.join(DIR, 'secret.key')), 'the key file is written');
  fs.rmSync(path.join(DIR, 'save.json'), { force: true });
  await start({ TIDEWRIGHTS_SECRET: '' });
  r = await api({ type: 'restore', token: A, blob: k.blob });
  ok(r.ok && r.restored, 'copies still open after a restart thanks to the key file');
  await stop();

  // ---- keep-awake: the server visits its own public address, only when asked to
  let visits = 0;
  const outside = http.createServer((req, res) => { if (req.url === '/healthz') visits++; res.end('ok'); });
  await new Promise((resolve) => outside.listen(0, '127.0.0.1', resolve));
  const outsideUrl = 'http://127.0.0.1:' + outside.address().port;
  await start({ PUBLIC_URL: outsideUrl, TIDEWRIGHTS_KEEP_AWAKE: '', TIDEWRIGHTS_KEEP_AWAKE_EVERY: '100' });
  await sleep(600);
  ok(visits === 0, 'no keep-awake visits unless switched on');
  await stop();
  await start({ PUBLIC_URL: outsideUrl, TIDEWRIGHTS_KEEP_AWAKE: '1', TIDEWRIGHTS_KEEP_AWAKE_EVERY: '100' });
  for (let i = 0; i < 60 && visits < 3; i++) await sleep(50);
  ok(visits >= 3, 'keep-awake visits the public address again and again');
  await stop();
  await new Promise((resolve) => outside.close(resolve));
}

main().then(() => {
  console.log('Server: ' + checks + ' checks passed (table codes, rejoining, repeated requests, lost-table recovery, limits, characters, the raid clock, live raids, an attack on a neighbour).');
}, (err) => {
  console.error(err.message || err);
  process.exitCode = 1;
}).finally(async () => {
  await stop('SIGKILL');
  fs.rmSync(DIR, { recursive: true, force: true });
});
