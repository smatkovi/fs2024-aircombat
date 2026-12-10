// Engagements.  Enemies spawn relative to the player's position and heading,
// so a scenario can start anywhere the player happens to be flying.

import { D2R, add, scale, norm, rotate, madd, cross } from './math.js';
import { TYPES } from './flight.js';
import { GUNS, MISSILES } from './weapons.js';
import { Actor } from './world.js';
import { FighterAI, BomberAI } from './ai.js';

// bearing: degrees off the player's nose (clockwise), dist m, dalt m,
// hdg: enemy heading relative to the player's heading (deg), kt: speed
export const SCENARIOS = {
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
  world.add(p);
  return p;
}

// Spawn the enemies around the player.  player must have pos/vel/att set.
export function makeEnemies(world, scenario, player, opts = {}) {
  const era = ERA[scenario.era];
  const psi = player.att.psi;
  const out = [];
  let i = 0;
  for (const e of scenario.enemies) {
    i++;
    const b = (psi + e.bearing * D2R);
    const pos = [
      player.pos[0] + Math.sin(b) * e.dist,
      player.pos[1] + Math.cos(b) * e.dist,
      Math.max(player.pos[2] + e.dalt, player.groundAlt + 600),
    ];
    const h = psi + e.hdg * D2R;
    const v = e.kt * 0.514444;
    const vel = [Math.sin(h) * v, Math.cos(h) * v, 0];
    const type = e.role === 'bomber' ? era.bomber : era.fighter;
    const a = new Actor({ name: `${e.role} ${i}`, side: 'enemy', role: e.role, type });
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
      for (const s of sectors) {
        const gun = world.newGun(GUNS.turret);
        a.turrets.push({ gun, sectorFn: s.fn, sector: s.fn(a), arc: s.arc, aim: a.f });
      }
      a.ai = new BomberAI(a, skill, world.rand);
    } else {
      a.guns.push(world.newGun(opts.enemyGun || era.enemyGun));
      a.missiles = scenario.missiles === false ? 0 : era.missiles;
      a.flares = era.flares;
      a.ai = new FighterAI(a, skill, world.rand);
    }
    world.add(a);
    out.push(a);
  }
  return out;
}

// Has the scenario been won?
export function won(world, scenario) {
  const en = world.enemies();
  if (scenario.goal === 'bombers') return en.filter((a) => a.role === 'bomber').every((a) => !a.alive);
  return en.every((a) => !a.alive);
}
