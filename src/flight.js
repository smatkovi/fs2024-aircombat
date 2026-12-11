// Point-mass flight model for computer-controlled aircraft.
//
// The aircraft is steered by a lift vector: the pilot asks for a load factor
// and a direction perpendicular to the velocity, the airframe rolls the lift
// vector there at a limited roll rate and pulls at most what the wing (CLmax)
// and the structure (maxG) allow.  Thrust minus induced and parasite drag
// changes the speed, so turning hard costs energy as it should.

import {
  G, D2R, add, scale, madd, dot, cross, len, norm, perp, rotate, clamp, isa,
  angleBetween, eulerFromAxes,
} from './math.js';

export const TYPES = {
  ww2_fighter: {
    label: 'WW2 fighter',
    mass: 4200, wing: 21.7, clmax: 1.45, cd0: 0.017, k: 0.067, clalpha: 5.0,
    engine: 'prop', power: 1.3e6, eta: 0.85, staticThrust: 15000, critAlt: 6000,
    maxG: 6.5, rollRate: 100 * D2R, vmin: 50, radius: 5.5, hp: 60, vmax: 195,
  },
  ww2_bomber: {
    label: 'WW2 bomber',
    mass: 25000, wing: 130, clmax: 1.3, cd0: 0.025, k: 0.055, clalpha: 5.0,
    engine: 'prop', power: 3.6e6, eta: 0.8, staticThrust: 50000, critAlt: 7000,
    maxG: 2.5, rollRate: 25 * D2R, vmin: 55, radius: 15, hp: 150, vmax: 130,
  },
  // Me 262: two Jumo 004 (8.8 kN each), no afterburner, fast but sluggish
  ww2_jet: {
    label: 'WW2 jet fighter',
    mass: 6400, wing: 21.7, clmax: 1.3, cd0: 0.025, k: 0.075, clalpha: 4.8,
    engine: 'jet', thrustMil: 17600, thrustAb: 17600,
    maxG: 6.0, rollRate: 70 * D2R, vmin: 60, radius: 6, hp: 70, vmax: 245,
  },
  jet_fighter: {
    label: 'jet fighter',
    mass: 15000, wing: 38, clmax: 1.5, cd0: 0.022, k: 0.12, clalpha: 4.0,
    engine: 'jet', thrustMil: 98000, thrustAb: 158000,
    maxG: 7.5, rollRate: 220 * D2R, vmin: 65, radius: 6.5, hp: 120, vmax: 400,
  },
};

export class Aircraft {
  /**
   * @param {object} type entry of TYPES
   * @param {number[]} pos ENU position (m)
   * @param {number[]} vel ENU velocity (m/s)
   */
  constructor(type, pos, vel) {
    this.type = type;
    this.pos = pos.slice();
    this.vel = vel.slice();
    const vh = norm(vel);
    // start with the lift vector pointing "up" perpendicular to the velocity
    this.lift = norm(perp([0, 0, 1], vh));
    if (len(this.lift) < 0.5) this.lift = norm(perp([0, 1, 0], vh));
    this.n = 1; // current load factor
    this.throttle = 1; // 0..1 military, >1 afterburner (jets, up to 2)
    this.alpha = 0;
    this.mach = 0;
    // pilot commands
    this.cmdLift = this.lift.slice();
    this.cmdN = 1;
  }

  speed() { return len(this.vel); }

  // Maximum load factor available right now (wing or structure limited).
  availableG() {
    const v = this.speed();
    const { rho } = isa(this.pos[2]);
    const q = 0.5 * rho * v * v;
    const t = this.type;
    return Math.min(t.maxG, (q * t.wing * t.clmax) / (t.mass * G));
  }

  thrust() {
    const t = this.type;
    const v = this.speed();
    const { rho, a } = isa(this.pos[2]);
    if (t.engine === 'prop') {
      const rhoCrit = isa(t.critAlt).rho;
      const p = t.power * Math.min(1, rho / rhoCrit) * t.eta;
      return Math.min(t.staticThrust, p / Math.max(v, 20)) * clamp(this.throttle, 0, 1);
    }
    const m = v / a;
    const lapse = Math.pow(rho / 1.225, 0.75) * (1 + 0.15 * m);
    const thr = clamp(this.throttle, 0, 2);
    const base = thr <= 1 ? t.thrustMil * thr : t.thrustMil + (t.thrustAb - t.thrustMil) * (thr - 1);
    return base * lapse;
  }

  step(dt) {
    const t = this.type;
    const v = Math.max(this.speed(), 1);
    const vh = scale(this.vel, 1 / v);
    const { rho, a } = isa(this.pos[2]);
    this.mach = v / a;
    const q = 0.5 * rho * v * v;

    // roll the lift vector toward the commanded direction
    let want = norm(perp(this.cmdLift, vh));
    if (len(want) < 0.5) want = this.lift;
    this.lift = norm(perp(this.lift, vh));
    const err = angleBetween(this.lift, want);
    const maxRoll = t.rollRate * dt;
    if (err > 1e-6) {
      const axis = norm(cross(this.lift, want));
      // a 180 degree reversal has no unique axis: roll around the velocity
      const k = len(axis) > 0.5 ? axis : vh;
      this.lift = norm(perp(rotate(this.lift, k, Math.min(err, maxRoll)), vh));
    }

    // load factor: first-order lag toward the command, limited by wing/structure
    const nMax = this.availableG();
    const nCmd = clamp(this.cmdN, -0.5 * nMax, nMax);
    this.n += (nCmd - this.n) * Math.min(1, dt * 6);

    const cl = (this.n * t.mass * G) / Math.max(q * t.wing, 1);
    this.alpha = clamp(cl / t.clalpha, -0.3, 0.45);
    let cd0 = t.cd0;
    if (t.engine === 'jet' && this.mach > 0.9) cd0 *= 1 + 2.5 * Math.min(this.mach - 0.9, 0.9);
    const cd = cd0 + t.k * cl * cl;
    const drag = q * t.wing * cd;

    const along = (this.thrust() - drag) / t.mass;
    let acc = scale(vh, along);
    acc = madd(acc, this.lift, this.n * G);
    acc[2] -= G;

    this.vel = madd(this.vel, acc, dt);
    this.pos = madd(this.pos, this.vel, dt);
  }

  // Attitude for display: the nose sits alpha above the velocity vector.
  attitude() {
    const vh = norm(this.vel);
    const L = norm(perp(this.lift, vh));
    const ca = Math.cos(this.alpha), sa = Math.sin(this.alpha);
    const f = add(scale(vh, ca), scale(L, sa));
    const u = add(scale(L, ca), scale(vh, -sa));
    return { ...eulerFromAxes(f, u), f, u };
  }

  // Steer so the velocity turns toward unit direction d; turn rate
  // proportional to the angle error (gain 1/s), gravity compensated.
  steerToward(d, gain = 2.5, gLimit = Infinity) {
    const v = Math.max(this.speed(), 1);
    const vh = scale(this.vel, 1 / v);
    const ang = angleBetween(vh, d);
    let pd = norm(perp(d, vh));
    // straight behind: any direction works, keep the current lift vector
    if (len(pd) < 0.5) pd = norm(perp(this.lift, vh));
    const omega = Math.min(ang * gain, 3);
    // required acceleration perpendicular to v, plus cancelling gravity
    let A = scale(pd, omega * v);
    A = add(A, scale(perp([0, 0, 1], vh), G));
    const n = len(A) / G;
    if (n > 1e-3) this.cmdLift = scale(A, 1 / (n * G));
    this.cmdN = Math.min(n, gLimit);
  }
}

// Corner speed (m/s): the slowest speed at which the type can still pull its
// structural limit.  The AI uses it to judge its energy state.
export function cornerSpeed(type, altM = 3000) {
  const { rho } = isa(altM);
  return Math.sqrt((2 * type.maxG * type.mass * G) / (rho * type.wing * type.clmax));
}
