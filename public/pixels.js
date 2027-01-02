'use strict';
// Pixel art for the live raid, shared by the browser and the tests.
//
// A raid is drawn in the style of Kenney's "Tiny Dungeon" tiles
// (kenney.nl, CC0): 16 by 16 pixels to a tile, a dark outline, a small warm
// palette. The characters, their weapons and the chests are tiles of that
// pack (tiny-dungeon.png, see TILES). Everything the pack does not have is
// drawn here in the same palette: the island itself, the sea, huts, boats,
// palms, cards, the effects of the abilities, the icons and a small font.
//
// Nothing in this file touches the page. Every picture is a plain buffer
// ({ w, h, data }, four bytes to a pixel), so that the tests can look at it
// too; raidview.js turns the buffers into canvases and draws the fight.
const TidePixels = (() => {
  const UNIT = 16; // pixels to a pace of the island, and to a tile of the pack

  // The palette of the pack, and a few greens and blues of our own for the island and the sea.
  const PAL = {
    k: '#3f2631', n: '#262b44', d: '#52607c', e: '#5a6988', g: '#8b9bb4', h: '#aab7cc', l: '#c0cbdc', w: '#e4edf9', W: '#ffffff',
    m: '#763b36', b: '#bd6c4a', o: '#cf8254', s: '#e19a65', S: '#eaa56c', t: '#f7c282', T: '#fec99c',
    r: '#e84537', R: '#ff706d', y: '#feae34', Y: '#fee761',
    G: '#25956a', M: '#43e1b3', N: '#69ffd4', u: '#0099db', U: '#75e3ff', p: '#9b4ca3', P: '#d176d0',
    a: '#6ab04c', A: '#8fcf5c', f: '#4c9245', F: '#37763f', c: '#b8843f',
  };
  const SEA = { deep: '#1f8fd0', wave: '#3aa6e0', glint: '#8fe2fb', shallow: '#46b6e6', shore: '#7fd8f4' };

  // Which tile of the pack is what (tiles are counted along the rows, twelve to a row).
  const TILES = {
    knight: 96, wizard: 84, druid: 100, thief: 111, barbarian: 87, ranger: 112,
    sword: 104, staff: 129, crook: 130, dagger: 103, axe: 119, spear: 131,
    chest: 89, chestAjar: 90, chestOpen: 91,
  };
  // What a character holds, and how. `hand` is where the hand is, from the middle of the figure (forward, down);
  // `rest` is how far the weapon leans forward when nothing happens; `long` ones are held by the middle of
  // the shaft; the axe's picture has its blade on the other side, so it is turned over.
  const GEAR = {
    knight: { weapon: 'sword', hand: [7, 4], rest: 0.5, shield: true },
    wizard: { weapon: 'staff', hand: [8, 3], rest: 0.1, long: true },
    druid: { weapon: 'crook', hand: [8, 3], rest: 0.1, long: true },
    thief: { weapon: 'dagger', hand: [7, 4], rest: 0.6 },
    barbarian: { weapon: 'axe', hand: [7, 4], rest: 0.3, mirror: true },
    ranger: { weapon: 'spear', hand: [8, 3], rest: 0.16, long: true },
  };

  const rgb = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  const RGB = Object.fromEntries(Object.entries(PAL).map(([k, v]) => [k, rgb(v)]));
  const mix = (a, b, t) => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t));
  const shade = (c, t) => (t >= 0 ? mix(c, [255, 255, 255], t) : mix(c, [30, 20, 40], -t));

  // ---- buffers

  const make = (w, h) => ({ w, h, data: new Uint8ClampedArray(w * h * 4) });
  const put = (b, x, y, c, a = 255) => {
    if (x < 0 || y < 0 || x >= b.w || y >= b.h) return;
    const o = (y * b.w + x) * 4;
    b.data[o] = c[0]; b.data[o + 1] = c[1]; b.data[o + 2] = c[2]; b.data[o + 3] = a;
  };
  const alphaAt = (b, x, y) => (x < 0 || y < 0 || x >= b.w || y >= b.h ? 0 : b.data[(y * b.w + x) * 4 + 3]);
  const rect = (b, x, y, w, h, c, a) => { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) put(b, x + i, y + j, c, a); };
  const disc = (b, cx, cy, rx, ry, c, a) => {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const u = (x + 0.5 - cx) / rx, v = (y + 0.5 - cy) / ry;
      if (u * u + v * v <= 1) put(b, x, y, c, a);
    }
  };
  // A copy with a line of one colour drawn around everything that is there.
  function outlined(src, c, corners) {
    const out = make(src.w + 2, src.h + 2);
    for (let y = 0; y < out.h; y++) for (let x = 0; x < out.w; x++) {
      const sx = x - 1, sy = y - 1;
      if (alphaAt(src, sx, sy)) {
        const o = (sy * src.w + sx) * 4;
        put(out, x, y, [src.data[o], src.data[o + 1], src.data[o + 2]], src.data[o + 3]);
      } else if (alphaAt(src, sx - 1, sy) || alphaAt(src, sx + 1, sy) || alphaAt(src, sx, sy - 1) || alphaAt(src, sx, sy + 1)
        || (corners && (alphaAt(src, sx - 1, sy - 1) || alphaAt(src, sx + 1, sy - 1) || alphaAt(src, sx - 1, sy + 1) || alphaAt(src, sx + 1, sy + 1)))) {
        put(out, x, y, c);
      }
    }
    return out;
  }
  // One buffer drawn onto another.
  function stamp(dst, src, dx, dy) {
    for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) {
      const o = (y * src.w + x) * 4;
      if (src.data[o + 3]) put(dst, dx + x, dy + y, [src.data[o], src.data[o + 1], src.data[o + 2]], src.data[o + 3]);
    }
    return dst;
  }

  // A picture written out as rows of letters: each letter is a colour of the
  // palette, a dot is nothing. `team` gives the three letters x, X and z their
  // colours: a side's own colour, a darker and a lighter one.
  function grid(rows, team) {
    const w = rows[0].length;
    const b = make(w, rows.length);
    const swap = team ? { x: rgb(team), X: shade(rgb(team), -0.32), z: shade(rgb(team), 0.38) } : null;
    rows.forEach((row, y) => {
      if (row.length !== w) throw new Error('a row of a picture is ' + row.length + ' wide, not ' + w + ': ' + row);
      for (let x = 0; x < w; x++) {
        const ch = row[x];
        if (ch === '.') continue;
        const c = (swap && swap[ch]) || RGB[ch];
        if (!c) throw new Error('no colour is called ' + ch);
        put(b, x, y, c);
      }
    });
    return b;
  }

  // ---- the small pictures, written out

  const ART = {
    // what lies in the stores: eight by eight, with no line around them (a card or a sign gives them one)
    timber: ['.bbbbbb.', 'bbbmbbsS', 'bmbbbsmS', 'bbbbbbsS', '.mmmmmm.', 'bbbmbbsS', 'bmbbbsmS', '.bbbbbb.'],
    stone: ['..hhhh..', '.hllllg.', 'hllwllgg', 'hllllggg', 'hlllgggd', 'gllggggd', '.ggggdd.', '..dddd..'],
    reed: ['.m....m.', '.m.A..m.', '.m.A..m.', '.G.A..G.', '.G.AA.G.', '.GA.A.G.', '.GA.AGG.', '..GGGG..'],
    fish: ['........', '..uuu..u', '.uUUuuuu', 'uUuunuuu', 'uuuuuuuu', '.uuuuu.u', '..uuu...', '........'],
    pearl: ['..PPPP..', '.PTTTTP.', 'PTTwwTTP', 'PTwWWwTP', 'PTTwwTTP', '.pTTTTp.', '..pppp..', '........'],
    brick: ['........', 'rrrrrrrr', 'rRRrRRRr', 'rrrrrrrr', 'mmmmmmmm', 'rRRRrRRr', 'rrrrrrrr', '........'],
    lumber: ['bb.bb.bb', 'sS.sS.sS', 'ss.ss.ss', 'sS.sS.sS', 'ss.ss.ss', 'sS.sS.sS', 'ss.ss.ss', 'bb.bb.bb'],
    ore: ['..dddd..', '.deeeed.', 'deeYeeed', 'deeeeyed', 'dyeeeeed', 'deeeYedd', '.deeedd.', '..dddd..'],
    grain: ['...Y....', '..YyY...', '...Y.Y..', '..YyYyY.', '...Y.Y..', '...y....', '...y....', '...y....'],
    wool: ['..wwww..', '.wWWWWw.', 'wWWwWWWw', 'wWWWWwWw', 'wWwWWWWw', '.wWWWWw.', '..llll..', '........'],
    unknown: ['........', '..YYYY..', '.YY..YY.', '....YY..', '...YY...', '........', '...YY...', '........'],
    // a card, and the back of one (for whoever only watches)
    card: ['.kkkkkkkk.', 'kTTTTTTTTk', 'kTttttttTk', 'kTttttttTk', 'kTttttttTk', 'kTttttttTk', 'kTttttttTk', 'kTttttttTk', 'kTttttttTk', 'kTttttttTk', 'kTTTTTTTsk', '.kkkkkkkk.'],
    cardBack: ['.kkkkkkkk.', 'kwwwwwwwwk', 'kwuuuuuuwk', 'kwuUuuUuwk', 'kwuuUUuuwk', 'kwuuUUuuwk', 'kwuUuuUuwk', 'kwuuuuuuwk', 'kwuUuuUuwk', 'kwuuuuuuwk', 'kwwwwwwwwk', '.kkkkkkkk.'],
    shield: ['..kkkk..', '.klwwlk.', 'klwzzwlk', 'kwzxxxwk', 'kwxxxXhk', '.khXXhk.', '..khhk..', '...kk...'],
    // a card out of a wreck has a blue edge, so that nobody takes it for one of the stores
    cardSea: ['.kkkkkkkk.', 'kUUUUUUUUk', 'kUttttttUk', 'kUttttttUk', 'kUttttttUk', 'kUttttttUk', 'kUttttttUk', 'kUttttttUk', 'kUttttttUk', 'kUttttttUk', 'kUUUUUUUuk', '.kkkkkkkk.'],
    cardSeaBack: ['.kkkkkkkk.', 'kUUUUUUUUk', 'kUuuuuuuUk', 'kUuWuuWuUk', 'kUuuWWuuUk', 'kUuuWWuuUk', 'kUuWuuWuUk', 'kUuuuuuuUk', 'kUuWuuWuUk', 'kUuuuuuuUk', 'kUUUUUUUUk', '.kkkkkkkk.'],
    cardSeaSlot: ['.uu.uu.uu.', 'u........u', 'u........u', '..........', 'u........u', 'u........u', '..........', 'u........u', 'u........u', '..........', 'u........u', '.uu.uu.uu.'],
    // hearts: the hits a figure can still take, and the ones it has taken (big for my own, small over everybody)
    heart: ['.kk...kk.', 'krrk.krrk', 'kRWrkrrrk', 'kRrrrrrrk', '.krrrrrk.', '..krrrk..', '...krk...', '....k....'],
    heartOff: ['.kk...kk.', 'kddk.kddk', 'kdnnkdnnk', 'kdnnnnnnk', '.kdnnnnk.', '..kdnnk..', '...kdk...', '....k....'],
    pip: ['.k.k.', 'kRkrk', 'krrrk', '.krk.', '..k..'],
    pipOff: ['.k.k.', 'kdkdk', 'kdddk', '.kdk.', '..k..'],
    // what a character has learned from Training cards: a star for each (big by the player's own hearts, small under a name)
    starBig: ['....k....', '...kYk...', 'kkkkYkkkk', 'kYYYYYYYk', '.kYYYYYk.', '.kYYyYYk.', 'kYYk.kYYk', 'kkk...kkk'],
    starPip: ['..k..', 'kkYkk', 'kYYYk', '.kYk.', '.k.k.'],
    hourglass: ['kkkkkkk', 'kWWWWWk', '.kYYYk.', '..kYk..', '...k...', '..kWk..', '.kWYWk.', 'kYYYYYk', 'kkkkkkk'],
    // the stores are shut
    lock: ['..kkk..', '.klllk.', '.kl.lk.', 'kkkkkkk', 'kYYYYYk', 'kYykyYk', 'kyyyyyk', 'kkkkkkk'],
    // a wreck, small, for the list of what the sea brings
    wreckIcon: ['......k....', '.....kwk...', '....kwwk...', '...kkmkk...', 'kkkkkmkkkkk', 'kbbbbbbbbbk', '.kmmmkmmmk.', '..kkkkkkk..'],
    plank: ['.kkkkkk.', 'kbbobbsk', '.kkkkkk.'],
    // an attack on a neighbour: the rock somebody throws from a boat (and a small one, for how many they have
    // left), and a building that can be broken: whole, and broken
    stone: ['.kkkk.', 'khlllk', 'kllggk', 'klgggk', 'kggddk', '.kkkk.'],
    stonePip: ['.kkk.', 'khlgk', 'klgdk', '.kkk.'],
    stoneOff: ['.kkk.', 'kdnnk', 'knnnk', '.kkk.'],
    house: ['....kk....', '...krrk...', '..krRRrk..', '.krRRRRrk.', 'krRRRRRRrk', 'kkkkkkkkkk', '.kwwwwbbk.', '.kwkkwbbk.', '.kwwwwbbk.', '.kkkkkkkk.'],
    houseOff: ['..........', '...k......', '..kdk..k..', '.kdddk.dk.', 'kddkddkddk', 'kkkkkkkkkk', '.kggkgddk.', '.kgkkgkdk.', '.kgggkddk.', '.kkkkkkkk.'],
    // what is left of a boat the sea has thrown up: the hull has broken in two (its chest stands in the gap), and the mast leans with a rag of sail on it
    wreck: ['..mm................................', '..mbm...............................', '...mbwww............................', '...mbwWwww..........................', '....mbwlwww.........................', '....mbllwl..........................', '.....mb.ll..........................', '.....mb..l..........................', '......mb.........................S..', '......mb.......................SSo..', '.SSSSSmbSSSSSSSSSSS....SSSSSSSSSob..', '.obbbbbbbbbbbbbbbbb....bbbbbbbbbbm..', '..mbbobbbbbobbbbbb..s...bbbobbbbm...', '..mmbbbbbbbbbbbbb...s..s.bbbbbbm....', '...mmmbbbbmbbbbb..s.s..s..bbbmm.....', '.....mmmmbbbbbb...s....s...mmm......', '.......mmmmmmm......................'],
    cardSlot: ['.gg.gg.gg.', 'g........g', 'g........g', '..........', 'g........g', 'g........g', '..........', 'g........g', 'g........g', '..........', 'g........g', '.gg.gg.gg.'],
    // over the player's own figure, and at the edge of the screen
    mine: ['kkkkkkkkk', 'kYYYYYYYk', '.kYYYYYk.', '..kYYYk..', '...kYk...', '....k....'],
    pointer: ['...kk......', '...kYk.....', 'kkkkYYk....', 'kYYYYYYk...', 'kYYYYYYYk..', 'kYYYYYYk...', 'kkkkYYk....', '...kYk.....', '...kk......'],
    pointerD: ['kkk......', 'kYYk.....', 'kYYYk....', '.kYYYk.kk', '..kYYYkYk', '...kYYYYk', '....kYYYk', '...kYYYYk', '...kkkkkk'],
    // the same two in the colour of a side: they point at somebody's village
    pointerT: ['...kk......', '...kxk.....', 'kkkkxxk....', 'kxxxxxxk...', 'kxxxxxxxk..', 'kxxxxxxk...', 'kkkkxxk....', '...kxk.....', '...kk......'],
    pointerTD: ['kkk......', 'kxxk.....', 'kxxxk....', '.kxxxk.kk', '..kxxxkxk', '...kxxxxk', '....kxxxk', '...kxxxxk', '...kkkkkk'],
    // sparks and dust
    star: ['..Y..', '.YYY.', 'YYWYY', '.YYY.', '..Y..'],
    spark: ['...W...', '...W...', '..WWW..', 'WWWWWWW', '..WWW..', '...W...', '...W...'],
    glint: ['.W.', 'WWW', '.W.'],
    ting: ['....W....', '....W....', '...UWU...', '..UWWWU..', 'WWWWWWWWW', '..UWWWU..', '...UWU...', '....W....', '....W....'],
    gull0: ['W.....W', '.WW.WW.', '...W...'], gull1: ['.......', 'WWW.WWW', '...W...'],
    dust0: ['.www..', 'wwwwl.', 'wwwwwl', '.wwll.', '..ll..'],
    dust1: ['.ww..', 'wwwl.', '.wwll', '..l..'],
    dust2: ['.w.', 'w.l', '.l.'],
    leaf: ['.GG..', 'GMMG.', '.GMMG', '..GG.'],
    note: ['..kkk.', '..kWk.', '..kWk.', 'kkkWk.', 'kWWWk.', 'kkkkk.'],
    // roots that hold a figure fast
    roots: [
      '....................',
      '..m..............m..',
      '.mbm....m..m....mbm.',
      '.mbbm..mbmmbm..mbbm.',
      '..mbbmmbbGbbbmmbbm..',
      '.mmbbbbbmbbmbbbbbmm.',
      'mbbbmbbbbbbbbbbmbbbm',
      '.mmmbbmmbbbbmmbbmmm.',
      '...mmm..mmmm..mmm...',
    ],
    // a flag on a beach, in the colour of its side (two pictures: it flutters)
    flag0: ['.kk.........', 'kmmkkkkkkk..', 'kmmxxzzxxxk.', 'kmmxxxxxzzxk', 'kmmxxxxxxxk.', 'kmmXXXXXkk..', 'kmmkkkkk....', 'kmmk........', 'kmmk........', 'kmmk........', 'kmmk........', 'kmmk........', 'kmmk........', 'kmmk........', 'kmmk........', '.kk.........'],
    flag1: ['.kk.........', 'kmmkkkkkk...', 'kmmxzzxxxkk.', 'kmmxxxxzzxxk', 'kmmxxxxxxxxk', 'kmmXXXXXXkk.', 'kmmkkkkkk...', 'kmmk........', 'kmmk........', 'kmmk........', 'kmmk........', 'kmmk........', 'kmmk........', 'kmmk........', 'kmmk........', '.kk.........'],
    rock: ['..hhhl....', '.hlllllg..', 'hllwllggg.', 'hlllgggggd', 'gllggggddd', '.ggggddd..'],
    bush: ['...aAa......', '.aaAAAaa.aa.', 'aAAaaAAaaAAa', 'aAaaaaaaAAaa', 'faaafaaaaaaf', 'ffaafffaafff', '.ffffffffff.'],
    // the abilities, twelve by twelve
    bash: ['....hhhh....', '..hhllllhh..', '.hllllllllg.', '.hllggggllg.', 'hllggwwgglgg', 'hllgwwwwglgg', 'hllgwwwwglgg', 'hllggwwgglgg', '.hllggggllg.', '.hgllllllgg.', '..ggllllgg..', '....gggg....'],
    wall: ['hhhhhghhhhhg', 'lllllghllllg', 'gggggggggggg', 'hhghhhhhghhh', 'llghllllghll', 'gggggggggggg', 'hhhhhghhhhhg', 'lllllghllllg', 'gggggggggggg', 'hhghhhhhghhh', 'llghllllghll', 'dddddddddddd'],
    blink: ['.....PP.....', '.....PP.....', '....PWWP....', '..P.PWWP.P..', '.PPPWWWWPPP.', 'PPWWWWWWWWPP', 'PPWWWWWWWWPP', '.PPPWWWWPPP.', '..P.PWWP.P..', '....PWWP....', '.....PP.....', '.....PP.....'],
    mist: ['............', '....www.....', '...wWWWww...', '.wwWWWWWWw..', 'wWWWWWWWWWw.', 'wWWWWWWWWWWw', 'wWWWWWWWWWWw', '.lwWWWWWWwl.', '..llllllll..', '............', '.l.ll..ll.l.', '............'],
    roots_: ['.....GG.....', '....GMMG....', '....GMG.....', '.....b......', '.....bb.....', '..b..bb..b..', '..bb.bb.bb..', '...bbbbbb...', '.b..bbbb..b.', '.bbbbbbbbbb.', '..bb.bb.bb..', '..b..b...b..'],
    vines: ['..GG........', '.GMMG..GG...', '.GMG..GMMG..', '..G...GMG...', '..G..GG.....', '..GG.G......', '...GGG..GG..', '....GG.GMMG.', '....GGGGMG..', '...GG..GG...', '..GG........', '..G.........'],
    snatch: ['...t.t.t....', '...t.t.t.t..', '...t.t.t.t..', '.t.ttttttt..', '.t.ttttttt..', '.tttttttts..', '..ttttttts..', '...ttttss...', '....tsss....', '....mmmm....', '....bbbb....', '....mmmm....'],
    smoke: ['........Y...', '.......YyY..', '......m.Y...', '.....m......', '...nnnn.....', '..nddddn....', '.nddwddnn...', '.ndwddddn...', '.nddddddn...', '.nnddddnn...', '..nnddnn....', '...nnnn.....'],
    charge: ['............', '......rr....', '......rRr...', 'rrrrrrrRRr..', 'rRRRRRRRRRr.', 'rRRRRRRRRRRr', 'rRRRRRRRRRr.', 'rrrrrrrRRr..', '......rRr...', '......rr....', '............', '............'],
    whirl: ['.yyyyyyyyyy.', 'yYYYYYYYYYYy', '.yyyyyyyyy..', '..yYYYYYYYy.', '...yyyyyyy..', '..yYYYYYy...', '...yyyyy....', '....yYYYy...', '.....yyy....', '....yYy.....', '.....yy.....', '.....y......'],
    sprint: ['............', '.GG...GG....', '.GMG..GMG...', '..GMG..GMG..', '...GMG..GMG.', '....GMG..GMG', '...GMG..GMG.', '..GMG..GMG..', '.GMG..GMG...', '.GG...GG....', '............', '............'],
    dodge: ['.........UU.', '.......UUWU.', '.....UUWWWU.', '....UWWWWU..', '...UWWWWWU..', '..UWWWWWU...', '..UWWWUU....', '.UWWWU......', '.UUUU.......', '.uU.........', 'uU..........', 'u...........'],
  };
  // Which picture is the icon of which ability (as KIT in arena.js names them).
  const ABILITY_ICON = {
    shove: 'bash', barricade: 'wall', step: 'blink', bank: 'mist', net: 'roots_', riptide: 'vines',
    snatch: 'snatch', sand: 'smoke', charge: 'charge', whirl: 'whirl', sprint: 'sprint', slip: 'dodge',
  };
  const LINED = { // which of them get a dark line around them, and whether around the corners too
    star: 0, spark: 0, rock: 0, bush: 0, leaf: 0, gull0: 0, gull1: 0, wreck: 1,
    bash: 1, wall: 1, blink: 1, mist: 1, roots_: 1, vines: 1, snatch: 1, smoke: 1, charge: 1, whirl: 1, sprint: 1, dodge: 1,
  };

  // ---- the bigger pictures, built up

  // A stilt hut with a thatched roof, and a pennant in the colour of the raided side.
  function hut(team) {
    const b = make(30, 32);
    const c = RGB;
    rect(b, 7, 24, 3, 6, c.m); rect(b, 20, 24, 3, 6, c.m);             // the stilts
    rect(b, 8, 24, 1, 6, c.b); rect(b, 21, 24, 1, 6, c.b);
    rect(b, 4, 22, 22, 3, c.b); rect(b, 4, 22, 22, 1, c.o);            // the floor
    rect(b, 6, 13, 18, 9, c.S);                                        // the wall
    for (let x = 8; x < 24; x += 3) rect(b, x, 13, 1, 9, c.s);
    rect(b, 6, 13, 18, 2, c.s);                                        // in the shade of the roof
    rect(b, 12, 15, 6, 7, c.m); rect(b, 13, 16, 4, 6, c.k);            // the door
    rect(b, 19, 16, 3, 3, c.k); rect(b, 20, 17, 1, 1, c.y);            // a window with a light in it
    for (let y = 3; y <= 13; y++) {                                    // the roof
      const hw = 3 + Math.round(((y - 3) * 12) / 10);
      for (let x = 15 - hw; x < 15 + hw; x++) {
        const straw = (x * 3 + y * 5) % 7 === 0 ? c.s : (x + y * 2) % 4 === 0 ? c.S : c.t;
        put(b, x, y, y === 13 ? c.s : x < 15 - hw + 2 ? c.T : x >= 15 + hw - 2 ? c.s : straw);
      }
    }
    rect(b, 14, 0, 2, 4, c.m);                                         // the ridge pole
    const flag = team ? rgb(team) : c.r;
    rect(b, 16, 0, 4, 3, flag); rect(b, 20, 1, 2, 1, flag); rect(b, 16, 2, 4, 1, shade(flag, -0.3));
    return outlined(b, c.k);
  }

  // A boat lying off a beach, with a sail in the colour of its side.
  function boat(team) {
    const b = make(30, 26);
    const c = RGB, sail = team ? rgb(team) : c.w;
    for (let y = 0; y < 6; y++) {                                      // the hull
      const inset = [0, 1, 2, 3, 5, 7][y];
      for (let x = 2 + inset; x < 28 - inset; x++) put(b, x, 18 + y, y === 0 ? c.o : y < 3 ? c.b : c.m);
    }
    rect(b, 2, 17, 26, 1, c.S);                                        // the rail
    rect(b, 14, 2, 2, 15, c.m);                                        // the mast
    for (let y = 0; y < 12; y++) {                                     // the sail, bellying out
      const wd = 3 + Math.round(Math.sin(((y + 1) / 13) * Math.PI) * 8);
      for (let x = 0; x < wd; x++) put(b, 16 + x, 3 + y, x >= wd - 2 ? shade(sail, -0.25) : y % 4 === 3 ? shade(sail, -0.12) : x < 2 ? shade(sail, 0.3) : sail);
    }
    for (let y = 0; y < 8; y++) {                                      // the jib
      const wd = 1 + Math.round((y / 7) * 6);
      for (let x = 0; x < wd; x++) put(b, 13 - x, 6 + y, x === wd - 1 ? c.l : c.w);
    }
    rect(b, 12, 0, 4, 2, sail);                                        // a pennant at the masthead
    return outlined(b, c.k);
  }

  // Fog, as a tile of 64 pixels that repeats: thick, and thin for where it begins.
  function fogTile(thin) {
    const N = 64, b = make(N, N);
    const T2 = Math.PI * 2;
    const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]; // which pixels of four by four come first
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const u = (x / N) * T2, v = (y / N) * T2;
      // banks of it, thicker and thinner: made of whole turns only, so that the tile meets itself at its edges
      const n = Math.max(0, Math.min(1, 0.5 + 0.25 * Math.sin(u + 1.6 * Math.sin(v)) + 0.2 * Math.sin(2 * v + 1.2 * Math.sin(u + 1)) + 0.1 * Math.sin(3 * u - 2 * v)));
      // the island shows through it: what is hidden is who walks there, not the ground
      const dense = thin ? 0.1 + 0.3 * n : 0.4 + 0.5 * n;
      if (dense <= (BAYER[(y % 4) * 4 + (x % 4)] + 0.5) / 16) continue;
      put(b, x, y, n > 0.72 ? RGB.W : n > 0.3 ? RGB.w : RGB.l);
    }
    return b;
  }

  // A palm. `lean` is -1 or 1: which way the trunk bends.
  function palm(lean) {
    const b = make(26, 30);
    const c = RGB;
    const top = { x: 13 + lean * 2, y: 10 };
    for (let y = 28; y >= top.y; y--) {                                // the trunk
      const t = (28 - y) / (28 - top.y);
      const x = Math.round(13 - lean * 1 + lean * 3 * t * t);
      rect(b, x - 1, y, 3, 1, y % 3 === 0 ? c.m : c.b);
      put(b, x - 1, y, y % 3 === 0 ? c.m : c.o);
    }
    const frond = (ang, len, droop) => {                               // a leaf: out from the crown, and down
      for (let i = 0; i <= len * 2; i++) {
        const t = i / (len * 2);
        const x = top.x + Math.cos(ang) * len * t, y = top.y + Math.sin(ang) * len * t + droop * t * t;
        const wide = t < 0.15 ? 1 : t > 0.8 ? 1 : 2;
        for (let k = 0; k < wide; k++) {
          put(b, Math.round(x), Math.round(y) + k, k === 0 ? (t > 0.45 ? c.a : c.A) : c.f);
        }
      }
    };
    frond(Math.PI * 1.02, 11, 6); frond(-0.02 * Math.PI, 11, 6);
    frond(Math.PI * 1.22, 10, 3); frond(-0.22 * Math.PI, 10, 3);
    frond(Math.PI * 1.42, 8, 1); frond(-0.42 * Math.PI, 8, 1);
    frond(Math.PI * 0.86, 8, 8); frond(0.14 * Math.PI, 8, 8);
    disc(b, top.x + 0.5, top.y + 0.5, 2.2, 1.8, c.f);
    put(b, top.x - 1, top.y + 2, c.m); put(b, top.x + 1, top.y + 2, c.b);   // coconuts
    return outlined(b, c.k);
  }

  // The Knight's wall: a round tower of stone, as wide as it is in the fight.
  function tower() {
    const b = make(34, 34);
    const c = RGB;
    for (let y = 8; y < 33; y++) for (let x = 0; x < 34; x++) {        // the side
      const u = (x + 0.5 - 17) / 17;
      const bottom = 26 + Math.sqrt(Math.max(0, 1 - u * u)) * 7, topEdge = 8 + Math.sqrt(Math.max(0, 1 - u * u)) * -6 + 6;
      if (Math.abs(u) > 1 || y > bottom || y < topEdge) continue;
      const row = Math.floor((y - 8) / 5), joint = (x + (row % 2) * 4) % 8 === 0 || (y - 8) % 5 === 4;
      put(b, x, y, joint ? c.e : u > 0.55 ? c.g : u < -0.6 ? c.l : c.h);
    }
    disc(b, 17, 8.5, 17, 7.5, c.l);                                    // the top
    disc(b, 17, 8.5, 13, 5, c.h);
    disc(b, 17, 9, 11, 4, c.g);
    for (let k = 0; k < 8; k++) {                                      // battlements
      const a = (k / 8) * Math.PI * 2 + 0.2;
      rect(b, Math.round(17 + Math.cos(a) * 14.5) - 1, Math.round(8 + Math.sin(a) * 6) - 2, 3, 3, c.w);
    }
    return outlined(b, c.n);
  }

  // A puff of mist or of smoke. `k` picks one of a few shapes.
  function puff(k, smoke) {
    const b = make(22, 15);
    const c = RGB;
    const top = smoke ? c.h : c.W, mid = smoke ? c.g : c.w, low = smoke ? c.e : c.l;
    const blobs = [[[7, 8, 6, 5], [13, 7, 6, 6], [17, 9, 4, 4]], [[6, 9, 5, 4], [11, 7, 6, 6], [16, 8, 5, 5]], [[8, 7, 7, 6], [14, 9, 6, 5], [4, 10, 3, 3]]][k % 3];
    for (const [x, y, rx, ry] of blobs) disc(b, x, y + 1, rx, ry, low);
    for (const [x, y, rx, ry] of blobs) disc(b, x, y, rx, ry - 0.6, mid);
    for (const [x, y, rx, ry] of blobs) disc(b, x - 1, y - 1.5, rx - 2, ry - 2.4, top);
    return b;
  }

  // The flash of a blow: a star with eight points.
  function pow() {
    const b = make(17, 17);
    const c = RGB;
    for (let y = 0; y < 17; y++) for (let x = 0; x < 17; x++) {
      const dx = x - 8, dy = y - 8, d = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
      const r = 4.2 + 3.8 * Math.abs(Math.cos(a * 4));
      if (d <= r) put(b, x, y, d < 2.6 ? c.W : d < r - 1.6 ? c.Y : c.y);
    }
    return outlined(b, c.k);
  }

  // The sweep of a weapon: a crescent, opening to the right.
  // The sweep of a weapon, in three pictures: it opens, it is whole, it fades.
  function slash(k) {
    const b = make(18, 30);
    const c = RGB;
    const from = [-1.25, -1.2, -0.2][k], to = [0.25, 1.2, 1.3][k], R = 15;
    for (let y = 0; y < 30; y++) for (let x = 0; x < 18; x++) {
      const dx = x + 1.5, dy = y - 14.5, d = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
      if (a < from || a > to) continue;
      // thickest where the blade is now (the leading end), a thin tail behind it
      const lead = (a - from) / (to - from);
      const thick = k === 2 ? 0.8 + lead * 1.6 : 1 + lead * 4;
      if (d > R || d < R - thick) continue;
      put(b, x, y, d > R - 1.3 ? c.W : k === 2 ? c.w : c.Y, k === 2 ? 190 : 255);
    }
    return b;
  }
  // Where a Wizard blinks away from and to: a tall spark, in three pictures.
  function warp(k) {
    const b = make(9, 21);
    const c = RGB;
    const hw = [4.5, 2.6, 1.4][k], hh = [10.5, 8.5, 5.5][k];
    for (let y = 0; y < 21; y++) for (let x = 0; x < 9; x++) {
      const u = Math.abs(x + 0.5 - 4.5) / hw + Math.abs(y + 0.5 - 10.5) / hh;
      if (u <= 1) put(b, x, y, u < 0.42 ? c.W : u < 0.75 ? c.P : c.p);
    }
    return b;
  }

  function ring(r, dot, gap) {
    const n = Math.max(8, Math.round(2 * Math.PI * r));
    let lx = null, ly = null;
    for (let i = 0; i < n; i++) {
      if (gap && Math.floor(i / gap) % 2) continue;
      const a = (i / n) * 2 * Math.PI, x = Math.round(Math.cos(a) * r), y = Math.round(Math.sin(a) * r);
      if (x === lx && y === ly) continue;
      lx = x; ly = y;
      dot(x, y);
    }
  }

  // ---- letters

  // A small font, five pixels high: capitals, digits and a few marks. Greek
  // capitals that look like Latin ones use theirs. A glyph is written row by
  // row, rows parted by a slash.
  const GLYPHS = {
    A: '.X./X.X/XXX/X.X/X.X', B: 'XX./X.X/XX./X.X/XX.', C: '.XX/X../X../X../.XX', D: 'XX./X.X/X.X/X.X/XX.', E: 'XXX/X../XX./X../XXX',
    F: 'XXX/X../XX./X../X..', G: '.XX/X../X.X/X.X/.XX', H: 'X.X/X.X/XXX/X.X/X.X', I: 'XXX/.X./.X./.X./XXX', J: '..X/..X/..X/X.X/.X.',
    K: 'X.X/X.X/XX./X.X/X.X', L: 'X../X../X../X../XXX', M: 'X...X/XX.XX/X.X.X/X...X/X...X', N: 'X..X/XX.X/X.XX/X..X/X..X', O: '.X./X.X/X.X/X.X/.X.',
    P: 'XX./X.X/XX./X../X..', Q: '.X./X.X/X.X/XX./.XX', R: 'XX./X.X/XX./X.X/X.X', S: '.XX/X../.X./..X/XX.', T: 'XXX/.X./.X./.X./.X.',
    U: 'X.X/X.X/X.X/X.X/XXX', V: 'X.X/X.X/X.X/X.X/.X.', W: 'X...X/X...X/X.X.X/XX.XX/X...X', X: 'X.X/X.X/.X./X.X/X.X', Y: 'X.X/X.X/.X./.X./.X.',
    Z: 'XXX/..X/.X./X../XXX',
    0: 'XXX/X.X/X.X/X.X/XXX', 1: '.X./XX./.X./.X./XXX', 2: 'XXX/..X/XXX/X../XXX', 3: 'XXX/..X/.XX/..X/XXX', 4: 'X.X/X.X/XXX/..X/..X',
    5: 'XXX/X../XXX/..X/XXX', 6: 'XXX/X../XXX/X.X/XXX', 7: 'XXX/..X/..X/..X/..X', 8: 'XXX/X.X/XXX/X.X/XXX', 9: 'XXX/X.X/XXX/..X/XXX',
    '!': 'X/X/X/./X', '?': 'XXX/..X/.X./.../.X.', '.': '././././X', ',': './././X/X', ':': './X/./X/.', "'": 'X/X/././.', '+': '.../.X./XXX/.X./...',
    '-': '.../.../XXX/.../...', '/': '..X/..X/.X./X../X..', '\u00B7': '././X/./.', '(': '.X/X./X./X./.X', ')': 'X./.X/.X/.X/X.', '"': 'X.X/X.X/.../.../...',
    '_': '.../.../.../.../XXX', '=': '.../XXX/.../XXX/...', '*': '.../X.X/.X./X.X/...', '#': 'X.X/XXX/X.X/XXX/X.X', '&': '.X./X.X/.X./X.X/.XX', '\u00D7': '.../X.X/.X./X.X/...', '%': 'X.X/..X/.X./X../X.X',
    '\u0393': 'XXX/X../X../X../X..', '\u0394': '.X./.X./X.X/X.X/XXX', '\u0398': '.X./X.X/XXX/X.X/.X.', '\u039B': '.X./.X./X.X/X.X/X.X', '\u039E': 'XXX/.../XXX/.../XXX',
    '\u03A0': 'XXX/X.X/X.X/X.X/X.X', '\u03A3': 'XXX/X../.X./X../XXX', '\u03A6': '.X./XXX/X.X/XXX/.X.', '\u03A8': 'X.X/X.X/XXX/.X./.X.', '\u03A9': '.X./X.X/X.X/.X./X.X',
  };
  const SAME = { '\u0391': 'A', '\u0392': 'B', '\u0395': 'E', '\u0396': 'Z', '\u0397': 'H', '\u0399': 'I', '\u039A': 'K', '\u039C': 'M', '\u039D': 'N', '\u039F': 'O', '\u03A1': 'P', '\u03A4': 'T', '\u03A5': 'Y', '\u03A7': 'X' };
  const FONT = Object.fromEntries(Object.entries(GLYPHS).map(([ch, rows]) => [ch, rows.split('/')]));
  for (const [ch, rows] of Object.entries(FONT)) if (rows.length !== 5 || rows.some((r) => r.length !== rows[0].length)) throw new Error('the letter ' + ch + ' is not five even rows');
  const FONT_H = 5;
  // What can be written: capitals without their accents.
  const plain = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[\u0391-\u03A9]/g, (ch) => SAME[ch] || ch);
  const glyph = (ch) => (ch === ' ' ? null : FONT[ch] || null);
  const canWrite = (s) => [...plain(s)].every((ch) => ch === ' ' || FONT[ch]);
  function textWidth(s) {
    let w = 0;
    for (const ch of plain(s)) { const g = glyph(ch); w += (g ? g[0].length : ch === ' ' ? 2 : 3) + 1; }
    return Math.max(0, w - 1);
  }
  // Calls dot(x, y) for every pixel of a line of writing, from (0, 0).
  function write(s, dot) {
    let x = 0;
    for (const ch of plain(s)) {
      const g = glyph(ch);
      if (!g) { x += (ch === ' ' ? 2 : 3) + 1; continue; }
      for (let r = 0; r < FONT_H; r++) for (let k = 0; k < g[r].length; k++) if (g[r][k] === 'X') dot(x + k, r);
      x += g[0].length + 1;
    }
    return x - 1;
  }
  // A line of writing as a picture, with a dark line around it if asked for.
  function label(s, ink, line) {
    const b = make(Math.max(1, textWidth(s)), FONT_H);
    write(s, (x, y) => put(b, x, y, ink));
    return line ? outlined(b, line, true) : b;
  }

  // ---- the island

  // Numbers that look random and are the same every time: from a place and a seed.
  function hash(x, y, s) {
    let n = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul((s | 0) + 1, 1274126177);
    n = Math.imul(n ^ (n >>> 13), 1103515245);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }
  // The same, smoothed out: hills of the given size.
  function noise(x, y, size, s) {
    const fx = x / size, fy = y / size, ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const a = hash(ix, iy, s), b = hash(ix + 1, iy, s), c = hash(ix, iy + 1, s), d = hash(ix + 1, iy + 1, s);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  }
  const turnTo = (a, b) => { let d = (a - b) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; return d; };

  const ZONE = { sea: 0, shallow: 1, wet: 2, sand: 3, beach: 4, grass: 5, path: 6, square: 7, rim: 8, mat: 9 };

  // The island of a raid, as arena.js lays it out (`w` is its plan), painted
  // pixel by pixel. `o.sides` gives every side its colour, `o.stores` every
  // kind of store its colour, `o.seed` makes one island differ from the next.
  // Where there are several villages, `o.villages` gives each the colour of its
  // owner: the kerb around it is laid in that colour. Returns
  // the ground ({ w, h, data }) and what stands on it: palms, bushes and
  // rocks, as { kind, x, y } in paces.
  function island(w, o = {}) {
    const seed = o.seed | 0;
    const N = Math.round(w.size * UNIT);
    const ground = make(N, N);
    const zone = new Uint8Array(N * N);
    const owner = new Int8Array(N * N).fill(-1);  // whose beach, or which store's mat
    const BEACH = o.beach || 1.8;
    const lands = w.lands.map((l, s) => (l ? { ...l, s } : null)).filter(Boolean);
    const villages = w.villages && w.villages.length ? w.villages : [w.village];
    const many = villages.length > 1, hub = w.mid || w.village;
    const near = new Uint8Array(N * N); // the village each bit of kerb belongs to
    const segDist = (px, py, ax, ay, bx, by) => {
      const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1)));
      return Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay));
    };
    // how far the shore lies beyond the edge of the fight, by the direction from the middle
    const shoreAt = (a) => w.R + 0.3 + 0.3 * noise(Math.cos(a) * 40 + 100, Math.sin(a) * 40 + 100, 9, seed + 11) + 0.12 * Math.sin(a * 7 + seed);

    for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
      const x = (px + 0.5) / UNIT, y = (py + 0.5) / UNIT;
      const dx = x - w.c.x, dy = y - w.c.y, d = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
      const i = py * N + px;
      const shore = shoreAt(a);
      const rough = (hash(px, py, seed + 3) - 0.5) / UNIT * 1.6; // a ragged edge, a pixel or so
      if (d > shore + 1.25 + rough) { zone[i] = ZONE.sea; continue; }
      if (d > shore) { zone[i] = ZONE.shallow; continue; }
      if (d > shore - 0.2) { zone[i] = ZONE.wet; continue; }
      const land = lands.find((l) => Math.abs(turnTo(a, l.a)) <= l.half);
      if (land && d > w.R - BEACH) { zone[i] = ZONE.beach; owner[i] = land.s; continue; }
      const strip = 0.55 + 0.35 * noise(px, py, 22, seed + 5);
      if (d > w.R - strip + rough) { zone[i] = ZONE.sand; continue; }
      let dv = Infinity, nv = 0;
      villages.forEach((o2, k) => { const dd = Math.hypot(x - o2.x, y - o2.y); if (dd < dv) { dv = dd; nv = k; } });
      const store = dv <= 3.45 ? w.stores.findIndex((s) => Math.hypot(x - s.x, y - s.y) <= 0.9) : -1;
      if (store >= 0) { zone[i] = ZONE.mat; owner[i] = store; continue; }
      if (dv <= 3.45) { zone[i] = ZONE.square; continue; }
      if (dv <= 3.75) { zone[i] = ZONE.rim; near[i] = nv; continue; }
      // A path leads from every beach to the village (with several villages: to the middle, and from there to each).
      const wide = 0.5 + 0.22 * noise(px, py, 10, seed + 7) + rough;
      let onPath = false;
      for (const l of lands) {
        const ex = w.c.x + Math.cos(l.a) * (w.R - BEACH + 0.2), ey = w.c.y + Math.sin(l.a) * (w.R - BEACH + 0.2);
        if (segDist(x, y, ex, ey, hub.x, hub.y) < wide) { onPath = true; break; }
      }
      if (!onPath && many) onPath = villages.some((o2) => segDist(x, y, o2.x, o2.y, hub.x, hub.y) < wide);
      zone[i] = onPath ? ZONE.path : ZONE.grass;
    }

    const Z = (px, py) => (px < 0 || py < 0 || px >= N || py >= N ? ZONE.sea : zone[py * N + px]);
    const c = RGB, sea = Object.fromEntries(Object.entries(SEA).map(([k, v]) => [k, rgb(v)]));
    const sideRgb = (s) => (o.sides && o.sides[s] ? rgb(o.sides[s]) : c.w);
    const storeRgb = (k) => (o.stores && o.stores[k % 5] ? rgb(o.stores[k % 5]) : c.o);
    const kerbRgb = (v) => (many && o.villages && o.villages[v] ? rgb(o.villages[v]) : null);
    for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
      const i = py * N + px, z = zone[i];
      const r1 = hash(px, py, seed), r2 = hash(px, py, seed + 1);
      const x = (px + 0.5) / UNIT, y = (py + 0.5) / UNIT;
      let col = null;
      if (z === ZONE.sea) continue;
      if (z === ZONE.shallow) {
        const edge = Z(px - 1, py) === ZONE.sea || Z(px + 1, py) === ZONE.sea || Z(px, py - 1) === ZONE.sea || Z(px, py + 1) === ZONE.sea;
        const d = Math.hypot(x - w.c.x, y - w.c.y) - shoreAt(Math.atan2(y - w.c.y, x - w.c.x));
        col = d < 0.32 ? sea.shore : d < 0.75 || (d < 0.95 && (px + py) % 2 === 0) ? sea.shallow : (px + py) % 2 === 0 || d < 1.05 ? mix(sea.shallow, sea.deep, 0.5) : sea.deep;
        if (edge) col = mix(sea.shallow, sea.deep, 0.75);
      } else if (z === ZONE.wet) {
        col = r1 < 0.12 ? c.s : c.o;
      } else if (z === ZONE.sand || z === ZONE.beach) {
        col = r1 < 0.012 ? c.T : r1 < 0.035 ? c.S : c.t;
        if (Z(px, py - 1) === ZONE.grass || Z(px, py - 1) === ZONE.path) col = c.S; // in the shade of the turf
        if (z === ZONE.beach) {
          // a beach is marked off in the colour of its side: a dotted line where the fight ends
          const own = owner[i];
          const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ex, ey]) => { const zz = Z(px + ex, py + ey); return zz !== ZONE.beach && zz !== ZONE.wet && zz !== ZONE.shallow; })
            || [[2, 0], [-2, 0], [0, 2], [0, -2]].some(([ex, ey]) => { const zz = Z(px + ex, py + ey); return zz !== ZONE.beach && zz !== ZONE.wet && zz !== ZONE.shallow; });
          if (edge) col = (px + py) % 6 < 4 ? sideRgb(own) : shade(sideRgb(own), -0.35);
          else if (r2 < 0.03) col = mix(c.t, sideRgb(own), 0.5);
        }
      } else if (z === ZONE.grass) {
        const patch = noise(px, py, 30, seed + 21);
        col = patch > 0.66 ? mix(c.a, c.A, 0.35) : c.a;
        if (r1 < 0.012) col = c.A; else if (r1 < 0.03) col = c.f;
        // a darker edge where the turf ends
        const below = Z(px, py + 1), beside = Z(px + 1, py), beside2 = Z(px - 1, py);
        if (below !== ZONE.grass && below !== ZONE.path) col = c.F;
        else if (Z(px, py + 2) !== ZONE.grass && Z(px, py + 2) !== ZONE.path) col = c.f;
        else if ((beside !== ZONE.grass && beside !== ZONE.path) || (beside2 !== ZONE.grass && beside2 !== ZONE.path)) col = c.f;
      } else if (z === ZONE.path) {
        col = r1 < 0.04 ? c.s : r1 < 0.08 ? c.t : c.S;
        if (Z(px, py - 1) === ZONE.grass) col = c.s;
      } else if (z === ZONE.square) {
        const row = Math.floor(py / 8), joint = py % 8 === 0 || (px + (row % 2) * 6) % 12 === 0;
        col = joint ? c.s : r1 < 0.05 ? c.T : r1 < 0.12 ? c.S : c.t;
      } else if (z === ZONE.rim) {
        const vil = villages[near[i]], tint = kerbRgb(near[i]);
        const a = Math.atan2(y - vil.y, x - vil.x);
        const slab = Math.floor(((a + Math.PI) * 3.6 * UNIT) / 9);
        const jointA = Math.floor(((a + Math.PI) * 3.6 * UNIT + 1) / 9) !== slab;
        col = jointA ? c.e : tint ? (slab % 2 ? tint : shade(tint, -0.28)) : slab % 2 ? c.h : c.l;
        if (Z(px, py + 1) === ZONE.grass || Z(px, py + 1) === ZONE.path) col = c.e;
      } else if (z === ZONE.mat) {
        const s = w.stores[owner[i]];
        const d = Math.hypot(x - s.x, y - s.y);
        const tint = storeRgb(owner[i]);
        col = d > 0.78 ? c.m : d > 0.62 ? tint : d > 0.52 ? shade(tint, -0.3) : (Math.floor(d * UNIT) + (px + py)) % 2 ? c.S : c.s;
      }
      if (col) put(ground, px, py, col);
    }

    // the surf: two pictures of the foam along the shore, for the screen to change between
    const foam = [make(N, N), make(N, N)];
    for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
      if (zone[py * N + px] !== ZONE.shallow) continue;
      const x = (px + 0.5) / UNIT, y = (py + 0.5) / UNIT, a = Math.atan2(y - w.c.y, x - w.c.x);
      const d = (Math.hypot(x - w.c.x, y - w.c.y) - shoreAt(a)) * UNIT; // pixels out from the wet sand
      const along = Math.floor(((a + Math.PI) * w.R * UNIT) / 7);
      if (d < 1.1 && hash(along, 0, seed + 51) < 0.8) put(foam[0], px, py, c.W);
      if (d >= 1.6 && d < 2.8 && hash(along, 1, seed + 52) < 0.62) put(foam[1], px, py, c.W);
      if (d >= 4.2 && d < 5.2 && hash(along, 2, seed + 53) < 0.22) put(foam[0], px, py, c.w, 200);
      if (d >= 5.4 && d < 6.4 && hash(along, 2, seed + 53) < 0.22) put(foam[1], px, py, c.w, 200);
    }

    // little things in the grass and on the sand, painted straight onto the ground
    const dab = (px, py, rows, pal) => rows.forEach((row, j) => [...row].forEach((ch, k) => { if (ch !== '.' && Z(px + k, py + j) === Z(px, py)) put(ground, px + k, py + j, pal[ch] || c[ch]); }));
    const cell = 11;
    for (let gy = 0; gy < N; gy += cell) for (let gx = 0; gx < N; gx += cell) {
      const r = hash(gx, gy, seed + 31), px = gx + Math.floor(hash(gx, gy, seed + 32) * (cell - 4)), py = gy + Math.floor(hash(gx, gy, seed + 33) * (cell - 4));
      const z = Z(px, py);
      if (z === ZONE.grass && Z(px + 3, py + 2) === ZONE.grass && Z(px, py + 3) === ZONE.grass) {
        if (r < 0.2) dab(px, py, ['f.f', '.f.'], {});                                      // a tuft
        else if (r < 0.3) dab(px, py, ['A.A', '.A.'], {});
        else if (r < 0.36) dab(px, py, ['.W.', 'WYW', '.f.'], {});                         // a daisy
        else if (r < 0.4) dab(px, py, ['.R.', 'RYR', '.f.'], {});
        else if (r < 0.43) dab(px, py, ['.P.', 'PYP', '.f.'], {});
        else if (r < 0.46) dab(px, py, ['.hl.', 'hlgg', '.gd.'], {});                      // a pebble
      } else if ((z === ZONE.sand || z === ZONE.beach) && Z(px + 2, py + 2) === z) {
        if (r < 0.07) dab(px, py, ['.R.', 'RTR'], {});                                     // a shell
        else if (r < 0.14) dab(px, py, ['s.s', '.s.'], {});                                // a dent in the sand
        else if (r < 0.18) dab(px, py, ['hl', 'gg'], {});
      } else if (z === ZONE.square && r < 0.1) {
        dab(px, py, ['ss.', '.ss'], {});
      }
    }

    // what stands on it
    const decor = [];
    const free = (x, y, room) => !w.huts.some((h) => Math.hypot(x - h.x, y - h.y) < h.r + room)
      && !(w.shore || []).some((q) => Math.hypot(x - q.x, y - q.y) < 2 + room) // where a wreck may come ashore
      && villages.every((o2) => Math.hypot(x - o2.x, y - o2.y) > 3.75 + room)
      && !decor.some((q) => Math.hypot(x - q.x, y - q.y) < room + 0.6);
    const zoneAt = (x, y) => Z(Math.floor(x * UNIT), Math.floor(y * UNIT));
    // palms along the shore, but not on a beach
    const palms = Math.round(w.R * 1.1);
    for (let k = 0; k < palms; k++) {
      const a = ((k + hash(k, 1, seed + 41) * 0.7) / palms) * Math.PI * 2;
      if (lands.some((l) => Math.abs(turnTo(a, l.a)) <= l.half + 0.09)) continue;
      const r = w.R - 0.15 - hash(k, 2, seed + 42) * 0.5;
      const x = w.c.x + Math.cos(a) * r, y = w.c.y + Math.sin(a) * r;
      if (free(x, y, 0.8)) decor.push({ kind: hash(k, 3, seed + 43) < 0.5 ? 'palmL' : 'palmR', x, y });
    }
    // bushes and rocks in the grass, off the paths
    for (let k = 0; k < Math.round(w.R * w.R * 0.16); k++) {
      const a = hash(k, 4, seed + 44) * Math.PI * 2, r = Math.sqrt(hash(k, 5, seed + 45)) * (w.R - 1.6);
      const x = w.c.x + Math.cos(a) * r, y = w.c.y + Math.sin(a) * r;
      if (zoneAt(x, y) !== ZONE.grass || zoneAt(x - 0.5, y) !== ZONE.grass || zoneAt(x + 0.5, y) !== ZONE.grass || !free(x, y, 0.9)) continue;
      decor.push({ kind: hash(k, 6, seed + 46) < 0.62 ? 'bush' : 'rock', x, y });
    }
    return { ground, foam, decor, zone, size: N };
  }

  // A tile of open sea, 32 pixels square, in one of four moments of its swell.
  function seaTile(frame) {
    const b = make(32, 32);
    const s = Object.fromEntries(Object.entries(SEA).map(([k, v]) => [k, rgb(v)]));
    rect(b, 0, 0, 32, 32, s.deep);
    // short strokes of lighter water that creep along from one moment to the next
    const strokes = [[3, 4, 6], [19, 9, 5], [10, 15, 7], [25, 20, 5], [5, 25, 6], [16, 29, 4], [28, 2, 3]];
    strokes.forEach(([x, y, n], k) => {
      const shift = (frame + k) % 4, x0 = x + [0, 1, 2, 1][shift];
      const len = n + [0, 1, 0, -1][shift];
      for (let i = 0; i < len; i++) put(b, (x0 + i) % 32, y, s.wave);
      if (shift === 1 || shift === 2) put(b, (x0 + 1) % 32, y - 1 < 0 ? 31 : y - 1, k % 2 ? s.glint : s.wave);
      if (k % 3 === 0) put(b, (x0 + len - 2 + 32) % 32, y, s.glint);
    });
    return b;
  }

  // The named pictures, built when first asked for. `team` is the colour of a side, where a picture has one.
  const BUILT = {
    hut: (team) => hut(team), boat: (team) => boat(team), palmL: () => palm(-1), palmR: () => palm(1), tower: () => tower(),
    mist0: () => puff(0), mist1: () => puff(1), mist2: () => puff(2), smoke0: () => puff(0, true), smoke1: () => puff(1, true), smoke2: () => puff(2, true),
    pow: () => pow(), slash0: () => slash(0), slash1: () => slash(1), slash2: () => slash(2),
    warp0: () => warp(0), warp1: () => warp(1), warp2: () => warp(2),
  };
  const cache = new Map();
  function art(name, team) {
    const key = name + '|' + (team || '');
    if (cache.has(key)) return cache.get(key);
    let b;
    if (BUILT[name]) b = BUILT[name](team);
    else if (ART[name]) {
      b = grid(ART[name], team);
      if (name in LINED) b = outlined(b, name === 'rock' ? RGB.n : RGB.k, !!LINED[name]);
    } else throw new Error('there is no picture called ' + name);
    cache.set(key, b);
    return b;
  }
  const names = () => Object.keys(ART).concat(Object.keys(BUILT));
  // A resource on a card, and on a sign of its own.
  // (`sea`: it is out of a wreck.)
  function cardOf(res, sea) {
    const key = 'card:' + res + (sea ? ':sea' : '');
    if (!cache.has(key)) cache.set(key, res ? stamp(stamp(make(10, 12), art(sea ? 'cardSea' : 'card'), 0, 0), art(ART[res] ? res : 'unknown'), 1, 2) : art(sea ? 'cardSeaBack' : 'cardBack'));
    return cache.get(key);
  }
  function signOf(res) {
    const key = 'sign:' + res;
    if (!cache.has(key)) cache.set(key, outlined(art(ART[res] ? res : 'unknown'), RGB.k, true));
    return cache.get(key);
  }

  return {
    UNIT, PAL, RGB, SEA, TILES, GEAR, ABILITY_ICON, ZONE, FONT_H,
    rgb, mix, shade, make, put, rect, disc, stamp, outlined, grid,
    art, names, cardOf, signOf, ring, island, seaTile, fogTile, hash, noise,
    plain, canWrite, textWidth, write, label,
  };
})();

if (typeof module !== 'undefined') module.exports = TidePixels;
