// Visual effects drawn with the objects of the aircombat-effects package:
// tracer streaks that follow tracer rounds, smoke trails behind damaged
// aircraft, fire behind burning ones, flashes where bullets hit.
//
// Spawning a SimObject takes a round trip to the sim, so every kind has a
// fixed pool created at the start of a fight; unused objects are parked
// deep under the terrain and moved into place when needed.

import { R2D, len, madd, norm, sub } from './math.js';

export const EFFECT_TITLES = {
  tracer: 'aircombat tracer',
  smoke_light: 'aircombat smoke light',
  smoke_dark: 'aircombat smoke dark',
  fire: 'aircombat fire',
  dot: 'aircombat dot',
};

const POOL = { tracer: 40, smoke_light: 40, smoke_dark: 60, fire: 30, dot: 60 };

// Spotting dots: an aircraft farther than DOT_MIN is shown as a dark speck
// on the line of sight, DOT_DIST..2x DOT_DIST in front of you (a bit
// farther for farther targets, so they read smaller), up to DOT_MAX.
const DOT_MIN = 1500, DOT_DIST = 1200, DOT_MAX = 20000;

export class Effects {
  constructor({ sim, frame, log = () => {}, pools = POOL, dots = true, dotTraffic = true }) {
    this.sim = sim;
    this.frame = frame;
    this.log = log;
    this.pools = dots ? pools : Object.fromEntries(Object.entries(pools).filter(([k]) => k !== 'dot'));
    this.dotTraffic = dotTraffic;
    this.slots = {}; // kind -> [{obj, until, bullet}]
    this.next = {}; // ring position per kind
    this.enabled = false;
    this.emitT = new Map(); // actor -> seconds until the next puff
    this.flashT = new Map();
    this.time = 0;
  }

  parkPose(p) {
    const g = this.frame.toGeo([p.pos[0], p.pos[1], p.groundAlt - 300]);
    return { lat: g.lat, lon: g.lon, alt: g.alt, pitch: 0, bank: 0, heading: 0 };
  }

  // Spawn the pools under the player.  False if the package is missing.
  async init(player) {
    const park = this.parkPose(player);
    try {
      this.slots.tracer = [await this.spawn('tracer', park)];
    } catch (e) {
      this.log(`effects off (is the aircombat-effects package installed? ${e.message})`);
      return false;
    }
    const jobs = [];
    for (const [kind, n] of Object.entries(this.pools)) {
      this.slots[kind] = this.slots[kind] || [];
      this.next[kind] = 0;
      for (let i = this.slots[kind].length; i < n; i++) {
        jobs.push(this.spawn(kind, park).then((s) => this.slots[kind].push(s)).catch(() => {}));
      }
    }
    await Promise.all(jobs);
    this.enabled = true;
    this.log(`effects: ${Object.entries(this.slots).map(([k, v]) => `${v.length} ${k}`).join(', ')}`);
    if ('dot' in this.pools && !(this.slots.dot || []).length) {
      this.log('spotting dots OFF: the installed aircombat package has no dot object (too old). Close the sim and run: aircombat install');
    }
    return true;
  }

  async spawn(kind, pose) {
    const obj = await this.sim.spawnObject({ title: EFFECT_TITLES[kind], ...pose });
    return { obj, until: 0, bullet: null, parked: true };
  }

  place(slot, pos, heading = 0, pitch = 0) {
    const g = this.frame.toGeo(pos);
    this.sim.setPose(slot.obj, { lat: g.lat, lon: g.lon, alt: g.alt, pitch, bank: 0, heading });
    slot.parked = false;
  }

  park(slot, player) {
    if (slot.parked) return;
    this.sim.setPose(slot.obj, this.parkPose(player));
    slot.parked = true;
    slot.bullet = null;
  }

  // a short-lived puff of one kind at pos, recycling the oldest
  puff(kind, pos, life) {
    const pool = this.slots[kind];
    if (!pool || !pool.length) return;
    const i = this.next[kind] % pool.length;
    this.next[kind] = i + 1;
    const s = pool[i];
    s.until = this.time + life;
    this.place(s, pos);
  }

  update(world, player, dt, events = []) {
    if (!this.enabled) return;
    this.time += dt;

    // tracers: the tracer rounds nearest to the player get the streaks
    const pool = this.slots.tracer;
    const tracers = world.bullets.filter((b) => b.tracer);
    let chosen = tracers;
    if (tracers.length > pool.length) {
      chosen = tracers.map((b) => [len(sub(b.pos, player.pos)), b]).sort((a, b) => a[0] - b[0]).slice(0, pool.length).map((x) => x[1]);
    }
    const want = new Set(chosen);
    for (const s of pool) if (s.bullet && !want.has(s.bullet)) this.park(s, player);
    const has = new Set(pool.map((s) => s.bullet).filter(Boolean));
    let free = pool.filter((s) => !s.bullet);
    for (const b of chosen) {
      if (has.has(b)) continue;
      const s = free.pop();
      if (!s) break;
      s.bullet = b;
    }
    for (const s of pool) {
      if (!s.bullet) continue;
      const v = s.bullet.vel;
      const sp = len(v) || 1;
      // the streak trails behind the round
      this.place(s, madd(s.bullet.pos, v, -2.5 / sp), Math.atan2(v[0], v[1]) * R2D, Math.asin(v[2] / sp) * R2D);
    }

    // smoke and fire behind damaged and burning aircraft
    for (const a of world.actors) {
      if (a.gone) continue;
      const d = a.damageFrac();
      const burning = !a.alive || d >= 0.75;
      if (d < 0.4 && a.alive) continue;
      let t = (this.emitT.get(a) ?? 0) - dt;
      if (t <= 0) {
        t = burning ? 0.18 : 0.3;
        const tail = madd(a.pos, norm(a.vel), -a.radius * 1.2);
        this.puff(burning ? 'smoke_dark' : 'smoke_light', tail, burning ? 9 : 6);
        if (burning) this.puff('fire', madd(a.pos, norm(a.vel), -a.radius * 0.6), 0.5);
      }
      this.emitT.set(a, t);
    }

    // flashes where the player's rounds hit
    for (const e of events) {
      if (e.type !== 'hit' || e.how !== 'gun' || e.victim === player) continue;
      const k = this.flashT.get(e.victim) ?? 0;
      if (this.time < k) continue;
      this.flashT.set(e.victim, this.time + 0.15);
      this.puff('fire', e.victim.pos, 0.25);
    }

    // spotting dots for far aircraft
    const dots = this.slots.dot;
    if (dots?.length) {
      // the sim shows the pose one frame late: aim from where you will be
      const eye = madd(player.pos, player.vel, dt);
      const far = [];
      for (const a of world.actors) {
        if (a === player || a.gone || (a.landed && !a.alive)) continue;
        if (a.side === 'neutral' && (!this.dotTraffic || a.onGround)) continue;
        const d = len(sub(a.pos, eye));
        if (d > DOT_MIN && d < DOT_MAX) far.push([a.side === 'neutral' ? d + 1e6 : d, d, a]); // fighters first
      }
      far.sort((x, y) => x[0] - y[0]);
      dots.forEach((s, i) => {
        const f = far[i];
        if (!f) { this.park(s, player); return; }
        const [, d, a] = f;
        const dir = norm(sub(a.pos, eye));
        const at = DOT_DIST * Math.min(2, (d / DOT_MIN) ** 0.2);
        this.place(s, madd(eye, dir, at), Math.atan2(dir[0], dir[1]) * R2D, Math.asin(dir[2]) * R2D);
      });
    }

    // retire expired puffs
    for (const kind of ['smoke_light', 'smoke_dark', 'fire']) {
      for (const s of this.slots[kind] || []) if (!s.parked && this.time > s.until) this.park(s, player);
    }
  }

  removeAll() {
    for (const list of Object.values(this.slots)) for (const s of list) this.sim.remove(s.obj);
    this.slots = {};
    this.enabled = false;
  }
}
