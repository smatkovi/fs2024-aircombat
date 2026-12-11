// Engagements.  Enemies spawn relative to the player's position and heading,
// so a scenario can start anywhere the player happens to be flying.

import { D2R, add, scale, norm, rotate, madd, cross, len } from './math.js';
import { TYPES } from './flight.js';
import { GUNS, MISSILES } from './weapons.js';
import { Actor } from './world.js';
import { FighterAI, BomberAI } from './ai.js';

// bearing: degrees off the player's nose (clockwise), dist m, dalt m,
// hdg: enemy heading relative to the player's heading (deg), kt: speed
export const SCENARIOS = {
  'ww2-chase': {
    era: 'ww2', title: 'Tail chase',
    text: 'A fighter 600 m ahead, same direction. He sees you after a few seconds.',
    enemies: [{ role: 'fighter', bearing: 0, dist: 600, dalt: 20, hdg: 0, kt: null, calm: 6 }],
  },
  'ww2-duel': {
    era: 'ww2', title: 'Head-on duel',
    text: 'One fighter, head-on, 3 km. Fight\'s on at the merge.',
    enemies: [{ role: 'fighter', bearing: 0, dist: 3000, dalt: 0, hdg: 180, kt: 260 }],
  },
  'ww2-bounce': {
    era: 'ww2', title: 'Bounced',
    text: 'A fighter dives on you from your right rear quarter. Break!',
    enemies: [{ role: 'fighter', bearing: 140, dist: 1400, dalt: 400, hdg: -20, kt: 300 }],
  },
  'ww2-pair': {
    era: 'ww2', title: 'Two-ship',
    text: 'Two fighters ahead, 4 km, slightly high.',
    enemies: [
      { role: 'fighter', bearing: -8, dist: 4000, dalt: 200, hdg: 180, kt: 260 },
      { role: 'fighter', bearing: 8, dist: 4300, dalt: 300, hdg: 180, kt: 260, skill: 'rookie' },
    ],
  },
  'ww2-bombers': {
    era: 'ww2', title: 'Bomber intercept',
    text: 'Three bombers cross ahead at 5 km, two escorts above them. Get the bombers.',
    enemies: [
      { role: 'bomber', bearing: 0, dist: 5000, dalt: 500, hdg: 90, kt: 190 },
      { role: 'bomber', bearing: -3, dist: 5150, dalt: 470, hdg: 90, kt: 190 },
      { role: 'bomber', bearing: 3, dist: 5150, dalt: 530, hdg: 90, kt: 190 },
      { role: 'fighter', bearing: -10, dist: 5500, dalt: 1200, hdg: 90, kt: 240, skill: 'rookie' },
      { role: 'fighter', bearing: 10, dist: 5500, dalt: 1200, hdg: 90, kt: 240 },
    ],
    goal: 'bombers',
  },
  'ww2-3v3': {
    era: 'ww2', title: 'Three against three',
    text: 'You and two wingmen against three fighters, 5 km ahead.',
    friends: 2,
    enemies: [
      { role: 'fighter', bearing: 0, dist: 5000, dalt: 300, hdg: 180, kt: 260 },
      { role: 'fighter', bearing: -6, dist: 5300, dalt: 250, hdg: 180, kt: 260 },
      { role: 'fighter', bearing: 6, dist: 5300, dalt: 350, hdg: 180, kt: 260, skill: 'rookie' },
    ],
  },
  'ww2-escort': {
    era: 'ww2', title: 'Escort fight',
    text: 'You and three wingmen against three bombers and three escorts.',
    friends: 3,
    enemies: [
      { role: 'bomber', bearing: 0, dist: 6000, dalt: 400, hdg: 90, kt: 190 },
      { role: 'bomber', bearing: -3, dist: 6150, dalt: 370, hdg: 90, kt: 190 },
      { role: 'bomber', bearing: 3, dist: 6150, dalt: 430, hdg: 90, kt: 190 },
      { role: 'fighter', bearing: -10, dist: 6500, dalt: 1100, hdg: 90, kt: 240 },
      { role: 'fighter', bearing: 0, dist: 6600, dalt: 1200, hdg: 90, kt: 240, skill: 'rookie' },
      { role: 'fighter', bearing: 10, dist: 6500, dalt: 1100, hdg: 90, kt: 240 },
    ],
    goal: 'bombers',
  },
  'jet-chase': {
    era: 'jet', title: 'Tail chase',
    text: 'A jet 900 m ahead, same direction. Guns only. He sees you after a few seconds.',
    missiles: false,
    enemies: [{ role: 'fighter', bearing: 0, dist: 900, dalt: 30, hdg: 0, kt: null, calm: 6 }],
  },
  'ww2-30v30': {
    era: 'ww2', title: 'Big furball',
    text: 'You and 29 wingmen against 30 fighters, 6 km ahead.',
    friends: 29,
    extra: 29,
    enemies: [{ role: 'fighter', bearing: 0, dist: 6000, dalt: 300, hdg: 180, kt: 250 }],
  },
  'jet-guns': {
    era: 'jet', title: 'Guns only',
    text: 'One jet, head-on, 4 km. Guns only.',
    missiles: false,
    enemies: [{ role: 'fighter', bearing: 0, dist: 4000, dalt: 0, hdg: 180, kt: 380 }],
  },
  'jet-fox2': {
    era: 'jet', title: 'Heat seekers',
    text: 'One jet, head-on, 12 km. Two infrared missiles each, then guns.',
    enemies: [{ role: 'fighter', bearing: 0, dist: 12000, dalt: 300, hdg: 180, kt: 420 }],
  },
  'jet-3v3': {
    era: 'jet', title: 'Three against three',
    text: 'You and two wingmen against three jets, 15 km ahead.',
    friends: 2,
    enemies: [
      { role: 'fighter', bearing: 0, dist: 15000, dalt: 300, hdg: 180, kt: 420 },
      { role: 'fighter', bearing: -10, dist: 15500, dalt: 600, hdg: 180, kt: 420 },
      { role: 'fighter', bearing: 10, dist: 15500, dalt: 0, hdg: 180, kt: 420, skill: 'rookie' },
    ],
  },
  'jet-30v30': {
    era: 'jet', title: 'Big furball',
    text: 'You and 29 wingmen against 30 jets, 18 km ahead.',
    friends: 29,
    extra: 29,
    enemies: [{ role: 'fighter', bearing: 0, dist: 18000, dalt: 300, hdg: 180, kt: 420 }],
  },
  'jet-2v1': {
    era: 'jet', title: 'Two against one',
    text: 'Two jets, 15 km ahead, split formation.',
    enemies: [
      { role: 'fighter', bearing: -12, dist: 15000, dalt: 500, hdg: 180, kt: 420 },
      { role: 'fighter', bearing: 12, dist: 15500, dalt: -300, hdg: 180, kt: 420, skill: 'rookie' },
    ],
  },
};

export const ERA = {
  ww2: { fighter: TYPES.ww2_fighter, bomber: TYPES.ww2_bomber, playerGun: GUNS.hmg6, enemyGun: GUNS.mixed4, missiles: 0, flares: 0 },
  jet: { fighter: TYPES.jet_fighter, bomber: TYPES.ww2_bomber, playerGun: GUNS.rotary20, enemyGun: GUNS.revolver30, missiles: 2, flares: 30 },
};

// Create the player actor (its state is fed from the sim every frame).
export function makePlayer(world, scenario, overrides = {}) {
  const era = ERA[scenario.era];
  const p = new Actor({ name: 'player', side: 'player', type: era.fighter });
  p.guns.push(world.newGun(overrides.gun || era.playerGun));
  const missiles = scenario.missiles === false ? 0 : (overrides.missiles ?? era.missiles);
  p.missiles = missiles;
  p.missileDef = MISSILES.ir;
  p.flares = era.flares;
  p.maxMissiles = missiles; // what a stop on a runway refills to
  p.maxFlares = era.flares;
  world.add(p);
  return p;
}

// Wingmen formation slots relative to the player: left, right, left-wide,
// right-wide, all slightly behind.
const SLOTS = [
  { bearing: -125, dist: 120, dalt: 0 },
  { bearing: 125, dist: 120, dalt: 0 },
  { bearing: -140, dist: 260, dalt: 20 },
  { bearing: 140, dist: 260, dalt: 20 },
  { bearing: 180, dist: 200, dalt: 40 },
];

// Scale a scenario: n extra enemy fighters next to the first enemy fighter.
export const MAX_PER_SIDE = 40;

// Scale a scenario: n extra enemy fighters around the first enemy fighter.
// Up to four sit beside it; more fly in a block of rows of six, 160 m
// apart and 200 m deep, seen from you.
function extraEnemies(scenario, n) {
  const base = scenario.enemies.find((e) => e.role === 'fighter') || scenario.enemies[0];
  const out = [];
  if (n <= 4) {
    for (let k = 0; k < n; k++) {
      const sgn = k % 2 ? 1 : -1;
      const step = Math.floor(k / 2) + 1;
      out.push({ ...base, role: 'fighter', bearing: base.bearing + sgn * 7 * step, dist: base.dist + 250 * step, dalt: base.dalt + 80 * step * sgn, skill: undefined, calm: base.calm });
    }
    return out;
  }
  const b = base.bearing * D2R;
  const u = [Math.sin(b), Math.cos(b)], pp = [Math.cos(b), -Math.sin(b)];
  for (let k = 1; k <= n; k++) { // slot 0 is the base fighter itself
    const col = k % 6, row = Math.floor(k / 6);
    const lat = (col - 2.5) * 160, depth = row * 200;
    const x = (base.dist + depth) * u[0] + lat * pp[0];
    const y = (base.dist + depth) * u[1] + lat * pp[1];
    out.push({ ...base, role: 'fighter', bearing: Math.atan2(x, y) / D2R, dist: Math.hypot(x, y), dalt: base.dalt + row * 40 + (col % 2) * 25, skill: k % 3 === 0 ? 'veteran' : 'rookie', calm: base.calm });
  }
  return out;
}

// Formation slot k (0-based) for wingmen: the five classic slots, then a
// block behind you, rows of six, 150 m apart and 180 m deep.
function wingSlot(k) {
  if (k < SLOTS.length) return SLOTS[k];
  const j = k - SLOTS.length;
  const col = j % 6, row = Math.floor(j / 6) + 2;
  const lat = (col - 2.5) * 150, back = row * 180;
  return { bearing: Math.atan2(lat, -back) / D2R, dist: Math.hypot(lat, back), dalt: 20 + row * 25 };
}

function spawnOne(world, scenario, player, e, side, idx, opts) {
  const era = ERA[scenario.era];
  const psi = player.att.psi;
  const b = psi + e.bearing * D2R;
  const pos = [
    player.pos[0] + Math.sin(b) * e.dist,
    player.pos[1] + Math.cos(b) * e.dist,
    Math.max(player.pos[2] + e.dalt, player.groundAlt + (side === 'friend' ? 150 : 600)),
  ];
  const h = psi + (e.hdg || 0) * D2R;
  const type = e.role === 'bomber' ? era.bomber : (side === 'friend' && opts.friendType) || era.fighter;
  let vel;
  if (e.kt == null) {
    // formation: same velocity as the player (but not slower than ~120 kt);
    // an enemy in front flies 10 % slower so you close in.  Never faster
    // than the type can fly: a P-51 does not start at a Ho 229's speed.
    const ps = len(player.vel);
    const k = side === 'enemy' ? 0.9 : 1;
    const v = Math.min(ps * k, 0.95 * (type.vmax || Infinity));
    vel = ps > 60 ? scale([Math.sin(h) * ps, Math.cos(h) * ps, player.vel[2]], v / ps) : [Math.sin(h) * 62, Math.cos(h) * 62, 0];
  } else {
    const v = Math.min(e.kt * 0.514444, 0.95 * (type.vmax || Infinity));
    vel = [Math.sin(h) * v, Math.cos(h) * v, 0];
  }
  const name = side === 'friend' ? `wingman ${idx}` : `${e.role} ${idx}`;
  const a = new Actor({ name, side, role: e.role, type });
  a.groundAlt = player.groundAlt;
  a.fly(pos, vel);
  const skill = e.skill || opts.skill || 'veteran';
  if (e.role === 'bomber') {
    // tail, top and belly gunners
    const sectors = [
      { fn: (m) => scale(m.f, -1), arc: 70 * D2R },
      { fn: (m) => m.u, arc: 80 * D2R },
      { fn: (m) => scale(m.u, -1), arc: 70 * D2R },
    ];
    for (const sct of sectors) {
      const gun = world.newGun(GUNS.turret);
      a.turrets.push({ gun, sectorFn: sct.fn, sector: sct.fn(a), arc: sct.arc, aim: a.f });
    }
    a.ai = new BomberAI(a, skill, world.rand);
  } else {
    const gun = side === 'friend' ? (opts.friendGun || era.playerGun) : (opts.enemyGun || era.enemyGun);
    a.guns.push(world.newGun(gun));
    a.missiles = scenario.missiles === false ? 0 : era.missiles;
    a.flares = era.flares;
    a.ai = new FighterAI(a, skill, world.rand);
    a.ai.calm = e.calm || 0;
  }
  world.add(a);
  return a;
}

// Spawn enemies and wingmen around the player.  player must have
// pos/vel/att set.  opts: { skill, enemyGun, friendGun, wingmen, extra }
export function makeEnemies(world, scenario, player, opts = {}) {
  const out = [];
  // opts.count: exactly this many (1..MAX_PER_SIDE), else the scenario's
  // own plus opts.extra
  let base = scenario.enemies, extra;
  if (opts.count != null) {
    const n = Math.max(1, Math.min(MAX_PER_SIDE, Math.round(opts.count)));
    base = base.slice(0, n);
    extra = n - base.length;
  } else extra = Math.min(MAX_PER_SIDE - base.length, (opts.extra ?? 0) + (scenario.extra ?? 0));
  const list = [...base, ...extraEnemies(scenario, Math.max(0, extra))];
  list.forEach((e, i) => out.push(spawnOne(world, scenario, player, e, 'enemy', i + 1, opts)));
  return out;
}

export function makeFriends(world, scenario, player, opts = {}) {
  const n = Math.min(MAX_PER_SIDE - 1, opts.wingmen ?? scenario.friends ?? 0);
  const out = [];
  for (let i = 0; i < n; i++) {
    const e = { role: 'fighter', ...wingSlot(i), hdg: 0, kt: null, skill: opts.friendSkill || 'veteran' };
    out.push(spawnOne(world, scenario, player, e, 'friend', i + 1, opts));
  }
  return out;
}

// Has the scenario been won?
export function won(world, scenario) {
  const en = world.enemies();
  if (scenario.goal === 'bombers') return en.filter((a) => a.role === 'bomber').every((a) => !a.alive);
  return en.every((a) => !a.alive);
}
