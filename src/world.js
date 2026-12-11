// The fight itself: actors, projectiles, damage and the event stream the
// game layer turns into sounds, sim failures and messages.  Nothing here
// knows about SimConnect, so the whole fight runs headless in tests.

import { add, sub, scale, norm, len, madd, rng, cross } from './math.js';
import { Aircraft } from './flight.js';
import { GliderAI } from './ai.js';
import { Gun, MISSILES, Missile, irLock, stepBullets, stepMissiles, stepFlares, dropFlares } from './weapons.js';

let nextId = 1;
const ENGINE_OUT = 0.5; // damage fraction at which traffic loses its engines

export class Actor {
  constructor(opts) {
    this.id = nextId++;
    this.name = opts.name;
    this.side = opts.side; // 'player' | 'friend' | 'enemy' | 'neutral' (the sim's own traffic)
    this.team = opts.team || (this.side === 'enemy' ? 'red' : this.side === 'neutral' ? 'neutral' : 'blue');
    this.role = opts.role || 'fighter'; // 'fighter' | 'bomber'
    this.type = opts.type; // flight.TYPES entry
    this.radius = opts.radius ?? this.type.radius;
    this.maxHp = opts.hp ?? this.type.hp;
    this.hp = this.maxHp;
    this.alive = true;
    this.falling = false;
    this.gone = false;
    this.guns = [];
    this.turrets = [];
    this.missiles = 0;
    this.missileDef = MISSILES.ir;
    this.flares = 0;
    this.ai = null;
    this.ac = null;
    this.pos = (opts.pos || [0, 0, 0]).slice();
    this.prevPos = this.pos.slice();
    this.vel = (opts.vel || [0, 0, 0]).slice();
    this.f = [0, 1, 0];
    this.u = [0, 0, 1];
    this.att = { psi: 0, theta: 0, phi: 0 };
    this.groundAlt = 0;
    this.handle = null; // sim object (sim.js)
  }

  // Make this a computer-flown aircraft.
  fly(pos, vel) {
    this.ac = new Aircraft(this.type, pos, vel);
    this.syncFromModel();
    this.prevPos = this.pos.slice();
  }

  syncFromModel() {
    const ac = this.ac;
    this.pos = ac.pos.slice();
    this.vel = ac.vel.slice();
    const att = ac.attitude();
    this.f = att.f;
    this.u = att.u;
    this.att = att;
  }

  damageFrac() { return 1 - this.hp / this.maxHp; }
}

export class World {
  constructor({ seed = 7, hitFrac = 0.55 } = {}) {
    this.rand = rng(seed);
    this.hitFrac = hitFrac;
    this.actors = [];
    this.bullets = [];
    this.missiles = [];
    this.flares = [];
    this.events = [];
    this.time = 0;
    this.player = null;
    this.invulnerable = false;
  }

  add(actor) {
    this.actors.push(actor);
    if (actor.side === 'player') this.player = actor;
    return actor;
  }

  emit(e) { e.time = this.time; this.events.push(e); }

  drain() {
    const e = this.events;
    this.events = [];
    return e;
  }

  enemies() { return this.actors.filter((a) => a.side === 'enemy'); }
  friends() { return this.actors.filter((a) => a.side === 'friend'); }
  // nobody goes after the sim's traffic on purpose (stray rounds still hit it)
  hostilesOf(me) { return this.actors.filter((a) => a.alive && a.team !== me.team && a.team !== 'neutral'); }
  traffic() { return this.actors.filter((a) => a.side === 'neutral'); }
  liveEnemies() { return this.actors.filter((a) => a.side === 'enemy' && a.alive); }

  groundBelow(p) {
    // terrain under a point: use the nearest actor's terrain sample
    let best = null, bd = Infinity;
    for (const a of this.actors) {
      const d = (a.pos[0] - p[0]) ** 2 + (a.pos[1] - p[1]) ** 2;
      if (d < bd) { bd = d; best = a; }
    }
    return best ? best.groundAlt : 0;
  }

  newGun(def) { return new Gun(def, this.rand); }

  damage(victim, dmg, by, how) {
    if (!victim.alive) return;
    if (victim.side === 'player' && this.invulnerable) dmg = 0;
    victim.hp -= dmg;
    this.emit({ type: 'hit', victim, by, dmg, how });
    // airborne traffic with half its hull gone loses its engines and glides
    // down under our control (World.step: landing or crash)
    if (victim.side === 'neutral' && victim.hp > 0 && !victim.ac && !victim.onGround && victim.damageFrac() >= ENGINE_OUT) {
      victim.fly(victim.pos, victim.vel);
      victim.ai = new GliderAI(victim);
      this.emit({ type: 'engine-out', victim, by });
    }
    if (victim.hp <= 0) {
      victim.hp = 0;
      victim.alive = false;
      // the sim's traffic is flown by the sim until now: from here on our
      // model takes over (in the air it falls, on the ground it burns)
      if (victim.side === 'neutral' && !victim.ac && !victim.onGround) victim.fly(victim.pos, victim.vel);
      victim.falling = !!victim.ac;
      if (victim.ac) {
        victim.ac.throttle = 0;
        victim.ac.cmdN = 0.2;
      }
      for (const g of victim.guns) g.trigger = false;
      this.emit({ type: 'kill', victim, by, how });
    }
  }

  launchMissile(shooter, target) {
    if (shooter.missiles <= 0 || !irLock(shooter, target, shooter.missileDef)) return null;
    shooter.missiles--;
    const m = new Missile(shooter.missileDef, shooter, target);
    this.missiles.push(m);
    this.emit({ type: 'launch', shooter, target, missile: m });
    return m;
  }

  dropFlares(actor, n) { return dropFlares(this, actor, n); }

  // Advance the fight.  The player actor's state must already be current.
  step(dt) {
    this.time += dt;
    for (const a of this.actors) {
      if (a.gone) continue;
      if (!a.ac && a.side === 'neutral' && (a.alive || a.landed)) {
        // traffic between two scans: carry it along its last velocity; a
        // landed one rolls out and stops
        a.prevPos = a.pos.slice();
        if (a.landed) {
          const v = len(a.vel);
          a.vel = v > 0.5 ? scale(a.vel, Math.max(0, v - 2.5 * dt) / v) : [0, 0, 0];
          a.pos[2] = a.groundAlt + 1;
        }
        a.pos = madd(a.pos, a.vel, dt);
      }
      if (a.ac) {
        a.prevPos = a.pos.slice();
        if (a.alive && a.ai) a.ai.update(dt, this);
        if (a.falling) this.fall(a, dt);
        a.ac.step(dt);
        a.syncFromModel();
        if (a.pos[2] < a.groundAlt + 2) {
          // a glider that touches down gently and wings level has landed
          if (a.alive && a.ai?.forcedLanding && a.vel[2] > -6 && Math.abs(a.att.phi) < 0.35) {
            this.land(a);
            continue;
          }
          if (a.alive) {
            a.alive = false;
            this.emit({ type: 'kill', victim: a, by: null, how: 'ground' });
          }
          a.gone = true;
          a.falling = false;
          this.emit({ type: 'crash', victim: a });
        }
      }
      for (const g of a.guns) {
        const n = g.update(dt, a, this);
        if (n && a.side === 'player') this.emit({ type: 'shots', n });
      }
      for (const t of a.turrets) {
        if (t.gun.trigger) t.gun.update(dt, a, this, t.aim);
      }
    }
    stepBullets(this, dt);
    stepMissiles(this, dt);
    stepFlares(this, dt);
    this.checkCollisions();
  }

  // Touchdown of a gliding aircraft: from here on it rolls on the ground.
  land(a) {
    a.landed = true;
    a.onGround = true;
    a.ai = null;
    a.ac = null;
    a.vel = [a.vel[0], a.vel[1], 0];
    a.pos[2] = a.groundAlt + 1;
    const psi = a.att.psi;
    a.att = { psi, theta: 0, phi: 0 };
    a.f = [Math.sin(psi), Math.cos(psi), 0];
    a.u = [0, 0, 1];
    this.emit({ type: 'landed', victim: a });
  }

  // A burning aircraft rolls off and spirals down.
  fall(a, dt) {
    const ac = a.ac;
    ac.throttle = 0;
    ac.cmdLift = norm(add(cross(ac.vel, [0, 0, 1]), [0, 0, -0.3]));
    ac.cmdN = 0.6;
    if (!a.smoking) {
      a.smoking = true;
      this.emit({ type: 'falling', victim: a });
    }
  }

  checkCollisions() {
    const p = this.player;
    if (!p || !p.alive) return;
    for (const a of this.actors) {
      if (a === p || a.gone || (a.side === 'neutral' && a.onGround)) continue;
      const r0 = sub(p.prevPos, a.prevPos), r1 = sub(p.pos, a.pos);
      // closest approach during this step
      const d = sub(r1, r0);
      const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
      let t = dd > 1e-9 ? -(r0[0] * d[0] + r0[1] * d[1] + r0[2] * d[2]) / dd : 0;
      t = Math.max(0, Math.min(1, t));
      const miss = len(madd(r0, d, t));
      if (miss < (p.radius + a.radius) * 0.6) {
        this.emit({ type: 'collision', other: a });
        this.damage(a, 1e6, p, 'collision');
        this.damage(p, 1e6, a, 'collision');
      }
    }
  }
}
