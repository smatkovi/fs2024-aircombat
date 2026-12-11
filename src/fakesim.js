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
    // one airliner of the sim's own traffic, crossing ahead
    this.trafficId = 900;
    this.airliner = new Aircraft(TYPES.ww2_bomber, [-3000, 2500, 3000], [110, 0, 0]);
    this.airlinerPose = null; // set once we fly its wreck
    this.chaseTraffic = !!process.env.AIRCOMBAT_FAKE_CHASE_TRAFFIC; // bot goes for the airliner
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
    if (!this.airlinerPose) {
      this.airliner.steerToward([1, 0, 0], 1);
      this.airliner.step(dt);
    }
    const aq = this.airlinerPose ? this.frame.toLocal(this.airlinerPose.lat, this.airlinerPose.lon, this.airlinerPose.alt) : this.airliner.pos;
    if (this.chaseTraffic) { bd = len(sub(aq, ac.pos)); best = aq; }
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
  async scanTraffic() {
    const me = this.frame.toGeo(this.ac.pos);
    const a = this.airliner, g = this.frame.toGeo(this.airlinerPose ? this.frame.toLocal(this.airlinerPose.lat, this.airlinerPose.lon, this.airlinerPose.alt) : a.pos);
    const att = a.attitude();
    return [
      { id: 1, title: 'Fake Fighter', lat: me.lat, lon: me.lon, alt: me.alt, pitch: 0, bank: 0, heading: 0, vel: this.ac.vel.slice(), agl: me.alt - 600, onGround: false, isUser: true, span: 11 },
      { id: this.trafficId, title: 'Fake Airliner', lat: g.lat, lon: g.lon, alt: g.alt, pitch: att.theta * R2D, bank: att.phi * R2D, heading: att.psi * R2D, vel: a.vel.slice(), agl: g.alt - 600, onGround: false, isUser: false, span: 34 },
    ];
  }
  freeze() {}
  watchObject() { return null; }
  unwatchObject() {}
  unwatchGround() {}
  setPose(id, pose) {
    if (id === this.trafficId) { this.airlinerPose = pose; return; }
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
