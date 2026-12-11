// Guns, bullets, IR missiles and flares.  Everything is simulated in the
// local ENU frame; hits are found with swept tests in the target's frame so
// fast bullets cannot tunnel through a target between two steps.

import {
  G, add, sub, scale, madd, dot, cross, len, norm, perp, clamp, angleBetween,
  segmentPointDistance, isa,
} from './math.js';

export const GUNS = {
  // six .50 cal machine guns (late-war American fighter)
  hmg6: { label: '6 x .50 cal', rps: 78, mv: 870, dmg: 2.0, ammo: 1880, disp: 2.5e-3, k: 3.6e-4, range: 800, converge: 300 },
  // two 20 mm cannon + two 13 mm machine guns (late-war European fighter)
  mixed4: { label: '2 x 20 mm + 2 x 13 mm', rps: 46, mv: 760, dmg: 3.2, ammo: 900, disp: 3.0e-3, k: 4.0e-4, range: 700, converge: 300 },
  // Bf 109 G-6: one 20 mm MG 151/20 through the hub + two 13 mm MG 131
  bf109g: { label: '20 mm MG 151 + 2 x 13 mm MG 131', rps: 42, mv: 750, dmg: 3.0, ammo: 800, disp: 2.5e-3, k: 4.0e-4, range: 700, converge: 300 },
  // Fw 190 A-8: four 20 mm MG 151/20 in the wings and roots + two 13 mm MG 131
  fw190a: { label: '4 x 20 mm MG 151 + 2 x 13 mm MG 131', rps: 72, mv: 760, dmg: 3.4, ammo: 1100, disp: 3.0e-3, k: 4.0e-4, range: 700, converge: 300 },
  // Me 262 A-1a: four 30 mm MK 108 in the nose - slow, heavy shells, short range
  mk108: { label: '4 x 30 mm MK 108', rps: 40, mv: 540, dmg: 8.0, ammo: 360, disp: 3.0e-3, k: 5.5e-4, range: 500, converge: 400 },
  // Horten Ho 229 (planned armament): two 30 mm MK 108
  mk108x2: { label: '2 x 30 mm MK 108', rps: 20, mv: 540, dmg: 8.0, ammo: 240, disp: 3.0e-3, k: 5.5e-4, range: 500, converge: 400 },
  // eight .303 machine guns or 2 x 20 mm + 4 x .303 (British fighters)
  brit: { label: '2 x 20 mm + 4 x .303', rps: 60, mv: 780, dmg: 2.2, ammo: 1500, disp: 3.0e-3, k: 4.2e-4, range: 650, converge: 250 },
  // six-barrel 20 mm rotary cannon (jet fighter)
  rotary20: { label: '20 mm rotary', rps: 100, mv: 1050, dmg: 3.0, ammo: 578, disp: 2.0e-3, k: 2.7e-4, range: 1100, converge: 600 },
  // single 30 mm revolver cannon (jet fighter)
  revolver30: { label: '30 mm revolver', rps: 25, mv: 900, dmg: 9.0, ammo: 150, disp: 2.0e-3, k: 3.0e-4, range: 1000, converge: 500 },
  // defensive turret on a bomber
  turret: { label: 'turret .50 cal', rps: 14, mv: 850, dmg: 2.0, ammo: 100000, disp: 9e-3, k: 3.6e-4, range: 700, converge: 0 },
};

export const MISSILES = {
  // short-range infrared missile
  ir: {
    label: 'IR missile', count: 2, cone: 25 * Math.PI / 180, gimbal: 45 * Math.PI / 180,
    minRange: 400, maxRangeTail: 9000, burn: 2.4, accel: 260, maxG: 35, nav: 4,
    drag: 1.6e-4, life: 22, fuse: 9, dmg: 180, flareRes: 0.65,
  },
};

const BULLET_LIFE_EXTRA = 1.4;

// Bullets leave the guns this much above the boresight so they cross it at
// the convergence range (compensates the drop).
export function gunElevation(def) {
  if (!def.converge) return 0;
  const t = def.converge / (def.mv * Math.exp(-def.k * def.converge * 0.5));
  return (0.5 * G * t * t) / def.converge;
}

export class Gun {
  constructor(def, rand) {
    this.def = def;
    this.ammo = def.ammo;
    this.acc = 0;
    this.trigger = false;
    this.rand = rand;
    this.elev = gunElevation(def);
    this.fired = 0;
    this.tracerEvery = def.tracerEvery ?? 5;
  }
  // Emits bullets for this step; returns the number fired.
  update(dt, shooter, world, aim = null) {
    if (!this.trigger || this.ammo <= 0 || !shooter.alive) {
      this.acc = 0;
      return 0;
    }
    this.acc += this.def.rps * dt;
    let n = Math.min(Math.floor(this.acc), this.ammo);
    this.acc -= Math.floor(this.acc);
    const d = this.def;
    // boresight: aircraft nose (or a turret aim direction), raised by elev
    let dir = aim ? aim : madd(shooter.f, shooter.u, this.elev);
    dir = norm(dir);
    const right = norm(cross(dir, [0, 0, 1]));
    const up = norm(cross(right, dir));
    for (let i = 0; i < n; i++) {
      const frac = i / Math.max(n, 1); // spread the bullets over the step
      const bd = norm(add(dir, add(scale(right, this.rand.gauss() * d.disp), scale(up, this.rand.gauss() * d.disp))));
      const vel = add(shooter.vel, scale(bd, d.mv));
      const pos = madd(madd(shooter.pos, shooter.f, shooter.radius * 0.6), vel, dt * frac);
      const tracer = this.tracerEvery > 0 && this.fired++ % this.tracerEvery === 0;
      world.bullets.push({ pos, vel, owner: shooter, dmg: d.dmg, k: d.k, t: 0, life: (d.range / d.mv) * BULLET_LIFE_EXTRA + 0.3, tracer });
    }
    this.ammo -= n;
    return n;
  }
}

// Step all bullets, apply hits.  Hit spheres are generous (a sphere around the
// wingspan); hitFrac thins out hits to roughly match a real silhouette.
export function stepBullets(world, dt) {
  const keep = [];
  for (const b of world.bullets) {
    const p0 = b.pos;
    const v = len(b.vel);
    // drag (quadratic, thinner air up high) and gravity
    const rhoR = isa(p0[2]).rho / 1.225;
    b.vel = madd(b.vel, b.vel, -b.k * rhoR * v * dt);
    b.vel[2] -= G * dt;
    b.pos = madd(p0, b.vel, dt);
    b.t += dt;
    let hit = false;
    for (const a of world.actors) {
      if (!a.alive || a.team === b.owner.team) continue;
      // relative motion: target moved from prevPos to pos during the step
      const r0 = sub(p0, a.prevPos), r1 = sub(b.pos, a.pos);
      const { d } = segmentPointDistance(r0, r1, [0, 0, 0]);
      if (d < a.radius && world.rand() < world.hitFrac) {
        world.damage(a, b.dmg, b.owner, 'gun');
        hit = true;
        break;
      }
    }
    if (!hit && b.t < b.life && b.pos[2] > (world.groundBelow?.(b.pos) ?? -1e9)) keep.push(b);
  }
  world.bullets = keep;
}

// Can shooter's IR seeker see target right now?
export function irLock(shooter, target, def) {
  if (!target.alive) return false;
  const rel = sub(target.pos, shooter.pos);
  const r = len(rel);
  if (r < def.minRange) return false;
  if (angleBetween(shooter.f, rel) > def.cone) return false;
  // tail aspect gives the seeker a hot exhaust and the missile a tail chase
  const tail = (1 - Math.cos(angleBetween(target.f, scale(rel, -1)))) / 2;
  return r < def.maxRangeTail * (0.4 + 0.6 * tail);
}

export class Missile {
  constructor(def, shooter, target) {
    this.def = def;
    this.owner = shooter;
    this.target = target;
    this.decoy = null;
    this.pos = madd(shooter.pos, shooter.u, -2);
    this.vel = madd(shooter.vel, shooter.f, 25);
    this.t = 0;
    this.lost = false;
    this.alive = true;
    this.seenFlares = new Set();
  }

  step(dt, world) {
    const d = this.def;
    this.t += dt;
    const aim = this.decoy || this.target;
    const v = len(this.vel);
    const vh = scale(this.vel, 1 / Math.max(v, 1));
    let acc = [0, 0, -G];
    if (this.t < d.burn) acc = madd(acc, vh, d.accel);
    const rhoR = isa(this.pos[2]).rho / 1.225;
    acc = madd(acc, vh, -d.drag * rhoR * v * v);

    const r = sub(aim.pos, this.pos);
    if (!this.lost && angleBetween(vh, r) > d.gimbal) this.lost = true;
    if (!this.lost && (aim === this.decoy || aim.alive) && this.t > 0.3) {
      const vr = sub(aim.vel, this.vel);
      const rl = Math.max(len(r), 1);
      const omega = scale(cross(r, vr), 1 / (rl * rl));
      const vc = -dot(r, vr) / rl;
      let a = scale(cross(omega, scale(r, 1 / rl)), d.nav * Math.max(vc, 50));
      a = perp(a, vh);
      a = add(a, scale(perp([0, 0, 1], vh), G)); // hold up against gravity
      const al = len(a);
      const amax = d.maxG * G;
      if (al > amax) a = scale(a, amax / al);
      acc = add(acc, a);
      acc = madd(acc, vh, -0.06 * Math.min(al, amax)); // induced drag
    }
    const p0 = this.pos;
    this.vel = madd(this.vel, acc, dt);
    this.pos = madd(p0, this.vel, dt);

    // proximity fuse against the real target (flares just absorb the missile)
    if (this.decoy) {
      const { d: dd } = segmentPointDistance(sub(p0, this.decoy.prevPos ?? this.decoy.pos), sub(this.pos, this.decoy.pos), [0, 0, 0]);
      if (dd < d.fuse) { this.explode(world, null, dd); return; }
    }
    const tg = this.target;
    if (tg.alive) {
      const { d: dd } = segmentPointDistance(sub(p0, tg.prevPos), sub(this.pos, tg.pos), [0, 0, 0]);
      if (dd < d.fuse + tg.radius * 0.5) { this.explode(world, tg, dd); return; }
    }
    if (this.t > d.life || (this.t > d.burn && len(this.vel) < 220) || this.pos[2] < (world.groundBelow?.(this.pos) ?? -1e9)) {
      this.explode(world, null, Infinity);
    }
  }

  explode(world, victim, dist) {
    this.alive = false;
    if (victim) {
      const f = clamp(1.3 - dist / (this.def.fuse * 3), 0.35, 1);
      world.damage(victim, this.def.dmg * f, this.owner, 'missile');
    }
    world.emit({ type: 'missile-end', missile: this, hit: !!victim });
  }
}

export function stepMissiles(world, dt) {
  for (const m of world.missiles) if (m.alive) m.step(dt, world);
  world.missiles = world.missiles.filter((m) => m.alive);
}

// Flares: hot, draggy, short-lived.  Each new flare gets one chance per
// missile that is tracking its dispenser.
export function dropFlares(world, actor, n = 2) {
  if (actor.flares <= 0) return 0;
  n = Math.min(n, actor.flares);
  actor.flares -= n;
  for (let i = 0; i < n; i++) {
    const side = scale(actor.u, -8 + world.rand.gauss() * 4);
    const flare = { pos: actor.pos.slice(), prevPos: actor.pos.slice(), vel: add(actor.vel, side), vel0: 0, t: 0, alive: true };
    world.flares.push(flare);
    for (const m of world.missiles) {
      if (m.target !== actor || m.decoy || m.lost) continue;
      if (world.rand() > m.def.flareRes) m.decoy = flare;
    }
  }
  world.emit({ type: 'flares', actor, n });
  return n;
}

export function stepFlares(world, dt) {
  for (const f of world.flares) {
    f.prevPos = f.pos;
    const v = len(f.vel);
    f.vel = madd(f.vel, f.vel, -0.004 * v * dt);
    f.vel[2] -= G * dt;
    f.pos = madd(f.pos, f.vel, dt);
    f.t += dt;
    if (f.t > 4) f.alive = false;
  }
  world.flares = world.flares.filter((f) => f.alive);
}
