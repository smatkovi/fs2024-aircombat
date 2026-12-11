// Stand-in for the sim: the player aircraft is our own flight model flown by
// a simple bot that chases the nearest spawned enemy and holds the trigger
// when it is close.  Lets the whole program run without MSFS.

import { Aircraft, TYPES } from './flight.js';
import { LocalFrame, R2D, D2R, sub, len, norm } from './math.js';

export class FakeSim {
  constructor({ log = console.log, era = 'ww2', signs = { pitch: -1, bank: -1 } } = {}) {
    this.log = log;
    this.signs = signs;
    this.paused = false;
    this.onPlayer = () => {};
    this.onStop = () => {};
    this.frame = new LocalFrame(47.26, 11.35);
    this.ac = new Aircraft(era === 'jet' ? TYPES.jet_fighter : TYPES.ww2_fighter, [0, 0, 3000], [0, era === 'jet' ? 220 : 140, 0]);
    this.objects = new Map();
    this.nextObj = 10;
    this.failures = new Set();
    this.texts = [];
    this.trigger = false;
  }
  async connect() { return { applicationName: 'FakeSim' }; }
  startPlayerStream() {
    this.timer = setInterval(() => this.tick(1 / 60), 1000 / 60);
  }
  tick(dt) {
    const ac = this.ac;
    // chase the nearest object (poses arrive in geo, convert back)
    let best = null, bd = Infinity;
    for (const o of this.objects.values()) {
      if (!o.pose || o.effect) continue;
      const q = this.frame.toLocal(o.pose.lat, o.pose.lon, o.pose.alt);
      const d = len(sub(q, ac.pos));
      if (d < bd) { bd = d; best = q; }
    }
    if (best) ac.steerToward(norm(sub(best, ac.pos)), 2.5, 6);
    else ac.steerToward(norm([ac.vel[0], ac.vel[1], 0]), 1);
    this.trigger = bd < 700;
    ac.step(dt);
    const att = ac.attitude();
    const g = this.frame.toGeo(ac.pos);
    this.onPlayer({
      lat: g.lat, lon: g.lon, alt: g.alt,
      pitch: att.theta * R2D, bank: att.phi * R2D, heading: att.psi * R2D,
      vel: ac.vel.slice(), ground: 600, onGround: false, engines: 1, rate: 1,
      alpha: ac.alpha * R2D, stallAlpha: TYPES.ww2_fighter.clmax / TYPES.ww2_fighter.clalpha * R2D, stallWarn: false, ias: ac.speed() / 0.514444, vs1: 90,
    });
  }
  async playerTitle() { return 'Fake Fighter'; }
  async listAircraft() {
    return [
      { title: 'Fake P-51D Mustang', livery: 'Silver' },
      { title: 'Fake B-17G', livery: 'Olive' },
      { title: 'Fake F/A-18E Super Hornet', livery: 'Grey' },
    ];
  }
  async spawn(o) {
    const id = this.nextObj++;
    this.objects.set(id, { ...o, pose: null });
    return id;
  }
  async spawnObject(o) {
    const id = this.nextObj++;
    this.objects.set(id, { ...o, pose: null, effect: true });
    return id;
  }
  setPose(id, pose) {
    const o = this.objects.get(id);
    if (!o) throw new Error(`setPose on unknown object ${id}`);
    for (const k of ['lat', 'lon', 'alt', 'pitch', 'bank', 'heading']) if (!Number.isFinite(pose[k])) throw new Error(`bad pose ${k}`);
    o.pose = pose;
  }
  watchGround(id, cb) { setTimeout(() => cb(600), 50); }
  remove(id) { this.objects.delete(id); }
  setFailure(name, on) { if (on) this.failures.add(name); else this.failures.delete(name); }
  smoke() {}
  repairAll() { this.failures.clear(); }
  repairAndRefuel() { this.repairAll(); }
  text(msg) { this.texts.push(msg); }
  cleanup() { this.objects.clear(); this.repairAll(); }
  close() { clearInterval(this.timer); }
}
