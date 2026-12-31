'use strict';
// Starts the real server on a spare port with a throwaway data folder and checks
// the things that matter when it is hosted: table codes, rejoining, repeated
// requests, and getting a table back after the server has lost everything.
//
//   node test/server.js

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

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

const A = 'tokenAAAAAAAAAAAA', B = 'tokenBBBBBBBBBBBB', C = 'tokenCCCCCCCCCCCC';

async function main() {
  // ---- an old single-table save is picked up and given a code
  fs.writeFileSync(path.join(DIR, 'save.json'), JSON.stringify({
    seats: [{ id: 's1', token: A, name: 'Old Hand', color: 'red', bot: false }], options: { target: 8 }, game: null, seq: 1,
  }));
  await start({ TIDEWRIGHTS_SECRET: 'first-secret' });
  let r = await api({ type: 'mine', token: A });
  ok(r.ok && r.tables.length === 1 && r.tables[0].you === 'Old Hand' && /^[A-Z2-9]{6}$/.test(r.tables[0].code), 'an old save becomes a table with a code');
  ok((await api({ type: 'mine', token: B })).tables.length === 0, 'other people do not see that table as theirs');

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
  ok(a.state.options.mode === 'tidewrights', 'new tables use Tidewrights');
  const classic = { type: 'options', t: code, options: { mode: 'classic' } };
  ok(!(await api({ ...classic, token: B })).ok, 'only the host can pick the mode');
  ok((await api({ ...classic, token: A })).ok, 'the host selects Classic');
  await b.wait((s) => s.state.options.mode === 'classic', 'everyone sees the mode change');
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

  // ---- lobby: a dropped player takes their seat back by name
  b.close();
  await a.wait((s) => s.state.seats.find((x) => x.id === 's2' && !x.connected), 'Ben shows as offline');
  const NEW = 'tokenNEWPHONE0001';
  ok((await api({ type: 'join', token: NEW, t: code, name: 'ben' })).ok, 'Ben rejoins from another device by name');
  const b2 = stream(code, NEW);
  await b2.wait((s) => s.state && s.state.you === 's2', 'and gets the same seat');
  ok(a.state.seats.filter((x) => !x.bot).length === 2, 'no duplicate seat was made');

  // ---- game, sealed copies
  ok((await api({ type: 'start', token: A, t: code })).ok, 'the host starts the game');
  await a.wait((s) => s.state.game && s.state.board, 'the game and the board arrive');
  const gameId = a.state.game.id;
  ok(a.state.game.options.mode === 'classic' && a.state.game.costs.keep.ore === 3, 'the game uses Classic costs');
  ok(!(await api({ type: 'options', t: code, token: A, options: { mode: 'tidewrights' } })).ok, 'mode is locked during play');
  const copy = await a.wait((s) => { const k = s.last('backup'); return k && k.rev >= s.state.rev - 1 ? k : null; }, 'players are sent a sealed copy');
  ok(typeof copy.blob === 'string' && copy.blob.length > 500 && !/Ann|Ben|token/.test(copy.blob), 'the copy is not readable');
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
  ok(a2.state.game.options.mode === 'classic', 'mode survives a restart');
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
  ok(a2.state.game.options.mode === 'classic' && a2.state.game.costs.hut.wool === 1, 'restored games keep their mode and prices');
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
  console.log('Server: ' + checks + ' checks passed (table codes, rejoining, repeated requests, lost-table recovery, limits).');
}, (err) => {
  console.error(err.message || err);
  process.exitCode = 1;
}).finally(async () => {
  await stop('SIGKILL');
  fs.rmSync(DIR, { recursive: true, force: true });
});
