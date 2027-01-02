'use strict';
// Shared by the browser and the rules engine.
//
// A "style" is what a game looks and sounds like: its resources, tiles, piece
// names and prices. Piece IDs stay the same on the wire and in saves, while
// each style has its own vocabulary and resource IDs.
//
// A "mode" is who plays against whom: everyone for themselves, or teams of two.
const TideStyles = (() => {
  function define(id, name, terrain, weights, costs, terms) {
    const resources = Object.values(terrain).map((tile) => tile.res);
    const terrainByResource = Object.fromEntries(Object.entries(terrain).map(([key, tile]) => [tile.res, key]));
    terrain.sandbar = { res: null, a: '#f3e6bb', b: '#d6c287', name: 'Sandbar' };
    return { id, name, terrain, resources, terrainByResource, weights, costs, terms };
  }

  const tidewrights = define('tidewrights', 'Tidewrights', {
    grove: { res: 'timber', a: '#58ab72', b: '#2f7a4a', name: 'Grove' },
    quarry: { res: 'stone', a: '#a3aeba', b: '#6c7987', name: 'Quarry' },
    marsh: { res: 'reed', a: '#c6cc63', b: '#8f9a35', name: 'Marsh' },
    shoal: { res: 'fish', a: '#6fcde5', b: '#3291b0', name: 'Shoal' },
    reef: { res: 'pearl', a: '#f7c4b9', b: '#d88a80', name: 'Reef' },
  }, { timber: 4, reed: 4, fish: 4, stone: 3, pearl: 3 }, {
    walkway: { timber: 1, reed: 1 },
    hut: { timber: 1, reed: 1, fish: 2 },
    keep: { stone: 2, pearl: 2, fish: 1 },
    lore: { pearl: 1, stone: 1, reed: 1 },
    attack: { timber: 1, stone: 1 }, // (an attack on a neighbour: see "attacks" in game/engine.js)
  }, {
    walkway: 'walkway', walkways: 'walkways', hut: 'hut', huts: 'huts',
    keep: 'keep', keeps: 'keeps', lore: 'lore', cardLabel: 'Lore',
  });

  const classic = define('classic', 'Classic', {
    hill: { res: 'brick', a: '#ed9872', b: '#b7583c', name: 'Hill' },
    forest: { res: 'lumber', a: '#58ab72', b: '#236843', name: 'Forest' },
    mountain: { res: 'ore', a: '#abb9cd', b: '#68768e', name: 'Mountain' },
    field: { res: 'grain', a: '#ffe28a', b: '#d59a3d', name: 'Field' },
    pasture: { res: 'wool', a: '#c3df86', b: '#83b45e', name: 'Pasture' },
  }, { brick: 3, lumber: 4, ore: 3, grain: 4, wool: 4 }, {
    walkway: { brick: 1, lumber: 1 },
    hut: { brick: 1, lumber: 1, wool: 1, grain: 1 },
    keep: { ore: 3, grain: 2 },
    lore: { ore: 1, wool: 1, grain: 1 },
    attack: { lumber: 1, ore: 1 },
  }, {
    walkway: 'road', walkways: 'roads', hut: 'settlement', huts: 'settlements',
    keep: 'city', keeps: 'cities', lore: 'development', cardLabel: 'Dev card',
  });

  const modes = [
    { id: 'ffa', name: 'Free for all', teams: 0 },
    { id: '2v2', name: '2v2', teams: 2 },
    { id: '2v2v2', name: '2v2v2', teams: 3 },
  ];
  // Teammates wear neighbouring colours, so allies are easy to tell apart from
  // opponents on the map. A seat's colour is its team.
  const teams = [
    { name: 'Embers', colors: ['red', 'orange'] },
    { name: 'Tides', colors: ['blue', 'violet'] },
    { name: 'Gulls', colors: ['white', 'black'] },
  ];

  return {
    all: [tidewrights, classic],
    get: (id) => id === 'classic' ? classic : tidewrights,
    modes,
    mode: (id) => modes.find((m) => m.id === id) || modes[0],
    teams,
    teamOfColor: (color) => teams.findIndex((t) => t.colors.includes(color)),
  };
})();

if (typeof module !== 'undefined') module.exports = TideStyles;
