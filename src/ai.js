// Computer pilots.
//
// FighterAI flies basic fighter manoeuvres against the player: lead pursuit
// into a gun solution, lag pursuit to save energy, break turns and jinks when
// the player sits behind it, missile shots and flares for jets, and it never
// flies into the ground.  BomberAI holds course and altitude and lets its
// turret gunners shoot back.

import {
  G, D2R, add, sub, scale, madd, dot, len, norm, perp, clamp, angleBetween, cross, rotate,
} from './math.js';
import { cornerSpeed } from './flight.js';
import { irLock } from './weapons.js';

export const SKILL = {
  rookie: { aimErr: 2.5 * D2R, fireCone: 4 * D2R, reaction: 1.2, gFrac: 0.7, floor: 400, flareChance: 0.3, jink: 0.3, missileDelay: 8 },
  veteran: { aimErr: 1.2 * D2R, fireCone: 2.5 * D2R, reaction: 0.7, gFrac: 0.85, floor: 300, flareChance: 0.6, jink: 0.6, missileDelay: 4 },
  ace: { aimErr: 0.6 * D2R, fireCone: 1.8 * D2R, reaction: 0.4, gFrac: 0.95, floor: 250, flareChance: 0.85, jink: 0.9, missileDelay: 2 },
};

// Time for a bullet fired with muzzle speed mv (relative to the shooter) to
// meet a target at rel moving with vr (relative to the shooter); null if none.
export function interceptTime(rel, vr, mv) {
  const a = dot(vr, vr) - mv * mv;
  const b = 2 * dot(rel, vr);
  const c = dot(rel, rel);
  if (Math.abs(a) < 1e-6) return b < 0 ? -c / b : null;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t1 = (-b - s) / (2 * a), t2 = (-b + s) / (2 * a);
  const t = Math.min(t1 > 0 ? t1 : Infinity, t2 > 0 ? t2 : Infinity);
  return Number.isFinite(t) ? t : null;
}

// Direction to point the guns (in the world frame) for a hit, including drop.
export function leadDirection(shooter, target, gunDef) {
  const rel = sub(target.pos, shooter.pos);
  const vr = sub(target.vel, shooter.vel);
  // average bullet speed over the flight (drag)
  const dist = len(rel);
  const mvEff = gunDef.mv * Math.exp(-gunDef.k * dist * 0.5);
  const t = interceptTime(rel, vr, mvEff);
  if (t == null) return { dir: norm(rel), t: null, dist };
  const aim = madd(madd(rel, vr, t), [0, 0, 1], 0.5 * G * t * t);
  return { dir: norm(aim), t, dist };
}

export class FighterAI {
  constructor(actor, skillName = 'veteran', rand) {
    this.me = actor;
    this.skill = SKILL[skillName] || SKILL.veteran;
    this.rand = rand;
    this.mode = 'engage';
    this.modeTime = 0;
    this.jinkTime = 0;
    this.jinkDir = null;
    this.aimNoise = [0, 0, 0];
    this.noiseTime = 0;
    this.missileTimer = this.skill.missileDelay;
    this.flareTimer = 0;
    this.think = 0;
    // whom to fight: the player by default; tests fly the player with this
    // class too and point it at the nearest enemy
    this.pickTarget = (world) => world.player;
  }

  update(dt, world) {
    const me = this.me, ac = me.ac, s = this.skill;
    const tgt = this.pickTarget(world);
    const gun = me.guns[0];
    this.modeTime += dt;
    this.think -= dt;
    this.missileTimer -= dt;
    this.flareTimer -= dt;
    this.noiseTime -= dt;
    if (this.noiseTime <= 0) {
      this.noiseTime = 0.5 + this.rand() * 0.8;
      this.aimNoise = [this.rand.gauss() * s.aimErr, this.rand.gauss() * s.aimErr, this.rand.gauss() * s.aimErr];
    }

    const v = ac.speed();
    const vh = scale(ac.vel, 1 / Math.max(v, 1));
    const corner = cornerSpeed(me.type, me.pos[2]);
    const gMax = me.type.maxG * s.gFrac;
    if (gun) gun.trigger = false;

    // 1. Ground: nothing else matters.
    const look = me.pos[2] + Math.min(ac.vel[2], 0) * (3 + v / 60) - me.groundAlt;
    if (look < s.floor || me.pos[2] - me.groundAlt < s.floor * 0.6) {
      const up = norm(add(scale(norm([vh[0], vh[1], 0]), 1), [0, 0, 1.2]));
      ac.steerToward(up, 3, me.type.maxG);
      ac.throttle = me.type.engine === 'jet' ? 2 : 1;
      this.mode = 'recover';
      return;
    }

    if (!tgt || !tgt.alive) {
      // fight over: fly level and wander off
      ac.steerToward(norm([vh[0], vh[1], 0]), 1, 2);
      ac.throttle = 0.8;
      return;
    }

    const rel = sub(tgt.pos, me.pos);
    const dist = len(rel);
    const los = scale(rel, 1 / Math.max(dist, 1));
    // is the player pointing at me from behind?
    const fromTgt = scale(los, -1);
    const tgtNose = angleBetween(tgt.f, fromTgt);
    const myTail = angleBetween(vh, los); // ~180 deg: player behind me
    const threatRange = gun ? gun.def.range * 1.8 : 1500;
    const threatened = tgtNose < 25 * D2R && myTail > 100 * D2R && dist < threatRange;
    const incoming = world.missiles.find((m) => m.target === me && m.alive && !m.decoy && !m.lost);

    // reaction time: decisions only change every so often
    if (this.think <= 0) {
      this.think = s.reaction * (0.6 + 0.8 * this.rand());
      if (incoming) this.setMode('missile-defense');
      else if (threatened) this.setMode('defensive');
      else if (this.mode !== 'engage' && this.modeTime > 2) this.setMode('engage');
    }

    // head-on pass: don't ram
    const closing = -dot(sub(tgt.vel, me.vel), los);
    if (dist < 350 && closing > 80 && angleBetween(vh, los) < 25 * D2R && angleBetween(tgt.f, fromTgt) < 30 * D2R) {
      const side = norm(add(cross(vh, [0, 0, 1]), [0, 0, 0.5]));
      ac.steerToward(norm(add(vh, scale(side, 1.2))), 3, gMax);
      ac.throttle = me.type.engine === 'jet' ? 2 : 1;
      return;
    }

    if (this.mode === 'missile-defense' && incoming) {
      // turn the missile onto the beam, flares, pull hard
      const mrel = norm(sub(incoming.pos, me.pos));
      const beam = norm(perp(mrel, [0, 0, 1]));
      let d = norm(cross(beam, [0, 0, 1]));
      if (dot(d, vh) < 0) d = scale(d, -1);
      d = norm(add(d, [0, 0, -0.15]));
      ac.steerToward(d, 3, me.type.maxG);
      ac.throttle = 2;
      if (me.flares > 0 && this.flareTimer <= 0 && len(sub(incoming.pos, me.pos)) < 3500) {
        this.flareTimer = 0.6;
        if (this.rand() < s.flareChance) world.dropFlares(me, 2);
      }
      return;
    }

    if (this.mode === 'defensive') {
      // break turn into the attacker, with jinks to spoil the gun solution
      this.jinkTime -= dt;
      let d = los;
      if (this.jinkTime <= 0) {
        this.jinkTime = 1.2 + this.rand() * 2;
        this.jinkDir = this.rand() < s.jink ? rotate(perp(los, vh), vh, (this.rand() - 0.5) * Math.PI) : null;
      }
      if (this.jinkDir) d = norm(add(vh, scale(norm(this.jinkDir), 1.5)));
      ac.steerToward(d, 4, gMax);
      ac.throttle = me.type.engine === 'jet' ? 2 : 1;
      return;
    }

    // engage: missile first if we have one and the seeker likes the target
    if (me.missiles > 0 && this.missileTimer <= 0 && irLock(me, tgt, me.missileDef)) {
      const flying = world.missiles.filter((m) => m.owner === me).length;
      if (flying === 0 && dist > 1500) {
        world.launchMissile(me, tgt);
        this.missileTimer = 12 + this.rand() * 10;
      }
    }

    let dir;
    let gLim = gMax;
    if (gun && dist < gun.def.range * 2.2) {
      // lead pursuit for the gun solution
      const L = leadDirection(me, tgt, gun.def);
      dir = norm(add(L.dir, this.aimNoise));
      const err = angleBetween(me.f, L.dir);
      if (err < s.fireCone && dist < gun.def.range && gun.ammo > 0) gun.trigger = true;
      // overshoot guard: slow down when closing fast from behind
      if (dist < 500 && closing > 40) ac.throttle = 0.5;
      else ac.throttle = me.type.engine === 'jet' ? (v < corner ? 2 : 1) : 1;
    } else {
      // lag pursuit: aim a bit behind the target, keep energy
      const behind = madd(tgt.pos, norm(tgt.vel), -Math.min(dist * 0.25, 600));
      dir = norm(sub(behind, me.pos));
      if (dist > 2500) dir = los; // pure pursuit to close
      ac.throttle = me.type.engine === 'jet' ? (v < corner * 1.1 || dist > 4000 ? 2 : 1) : 1;
      if (v < corner * 0.8) gLim = Math.min(gMax, 3);
    }
    ac.steerToward(dir, 2.5, gLim);
  }

  setMode(m) {
    if (m !== this.mode) {
      this.mode = m;
      this.modeTime = 0;
    }
  }
}

export class BomberAI {
  constructor(actor, skillName = 'veteran', rand) {
    this.me = actor;
    this.skill = SKILL[skillName] || SKILL.veteran;
    this.rand = rand;
    this.course = null;
    this.alt = actor.pos[2];
  }

  update(dt, world) {
    const me = this.me, ac = me.ac;
    if (!this.course) this.course = norm([ac.vel[0], ac.vel[1], 0]);
    const climb = clamp((this.alt - me.pos[2]) / 400, -0.15, 0.15);
    ac.steerToward(norm([this.course[0], this.course[1], climb]), 0.8, 1.6);
    ac.throttle = 0.85;
    const tgt = world.player;
    // sectors rotate with the aircraft
    for (const t of me.turrets) t.sector = t.sectorFn(me);
    for (const t of me.turrets) {
      t.gun.trigger = false;
      if (!tgt || !tgt.alive) continue;
      const L = leadDirection(me, tgt, t.gun.def);
      if (L.dist > t.gun.def.range) continue;
      // each gunner covers its own sector
      if (angleBetween(L.dir, t.sector) > t.arc) continue;
      t.aim = norm(add(L.dir, [this.rand.gauss() * 0.02, this.rand.gauss() * 0.02, this.rand.gauss() * 0.02]));
      t.gun.trigger = this.rand() < 0.9;
    }
  }
}
