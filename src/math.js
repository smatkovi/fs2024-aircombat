// Vector math, attitude and local geodesy.
//
// Local frame: ENU with x = east, y = north, z = altitude above mean sea level
// (metres).  Within the few tens of kilometres a fight covers, treating z as
// plain altitude is accurate to a few metres.
//
// Attitude follows the aviation convention: heading psi from north clockwise,
// pitch theta positive nose up, roll phi positive right wing down.  The
// SimConnect sign quirks are handled only in sim.js.

export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;
export const G = 9.80665;
export const KT = 0.514444; // m/s per knot
export const FT = 0.3048;

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const madd = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a) => {
  const l = len(a);
  return l > 1e-12 ? scale(a, 1 / l) : [0, 0, 0];
};
export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
export const angleBetween = (a, b) => {
  const la = len(a), lb = len(b);
  if (la < 1e-12 || lb < 1e-12) return Math.PI;
  return Math.acos(clamp(dot(a, b) / (la * lb), -1, 1));
};
// component of a perpendicular to unit vector n
export const perp = (a, n) => madd(a, n, -dot(a, n));

// Rotate vector a around unit axis k by angle t (Rodrigues).
export function rotate(a, k, t) {
  const c = Math.cos(t), s = Math.sin(t);
  const kxa = cross(k, a);
  const kda = dot(k, a);
  return [
    a[0] * c + kxa[0] * s + k[0] * kda * (1 - c),
    a[1] * c + kxa[1] * s + k[1] * kda * (1 - c),
    a[2] * c + kxa[2] * s + k[2] * kda * (1 - c),
  ];
}

// Body axes (forward, right, up) in ENU for heading/pitch/roll in radians.
export function bodyAxes(psi, theta, phi) {
  const ct = Math.cos(theta), st = Math.sin(theta);
  const sp = Math.sin(psi), cp = Math.cos(psi);
  const f = [sp * ct, cp * ct, st];
  const r0 = [cp, -sp, 0];
  const u0 = cross(r0, f);
  const cf = Math.cos(phi), sf = Math.sin(phi);
  const r = [r0[0] * cf - u0[0] * sf, r0[1] * cf - u0[1] * sf, r0[2] * cf - u0[2] * sf];
  const u = [u0[0] * cf + r0[0] * sf, u0[1] * cf + r0[1] * sf, u0[2] * cf + r0[2] * sf];
  return { f, r, u };
}

// Heading/pitch/roll (radians) from forward and up vectors.
export function eulerFromAxes(f, u) {
  const fn = norm(f);
  const theta = Math.asin(clamp(fn[2], -1, 1));
  let psi = Math.atan2(fn[0], fn[1]);
  if (psi < 0) psi += 2 * Math.PI;
  const r0 = [Math.cos(psi), -Math.sin(psi), 0];
  const u0 = cross(r0, fn);
  const phi = Math.atan2(dot(u, r0), dot(u, u0));
  return { psi, theta, phi };
}

// WGS84 local tangent plane around a reference latitude/longitude.
const A = 6378137.0;
const E2 = 6.69437999014e-3;
export class LocalFrame {
  constructor(lat0Deg, lon0Deg) {
    this.lat0 = lat0Deg;
    this.lon0 = lon0Deg;
    const s = Math.sin(lat0Deg * D2R);
    const w = Math.sqrt(1 - E2 * s * s);
    this.rn = A / w; // prime vertical radius
    this.rm = (A * (1 - E2)) / (w * w * w); // meridian radius
    this.cosLat0 = Math.cos(lat0Deg * D2R);
  }
  toLocal(latDeg, lonDeg, altM) {
    let dlon = lonDeg - this.lon0;
    if (dlon > 180) dlon -= 360;
    if (dlon < -180) dlon += 360;
    return [dlon * D2R * this.rn * this.cosLat0, (latDeg - this.lat0) * D2R * this.rm, altM];
  }
  toGeo(p) {
    let lon = this.lon0 + (p[0] / (this.rn * this.cosLat0)) * R2D;
    if (lon > 180) lon -= 360;
    if (lon < -180) lon += 360;
    return { lat: this.lat0 + (p[1] / this.rm) * R2D, lon, alt: p[2] };
  }
}

// ISA air density (kg/m^3) and speed of sound (m/s) up to 20 km.
export function isa(altM) {
  const h = clamp(altM, -500, 20000);
  if (h <= 11000) {
    const T = 288.15 - 0.0065 * h;
    const p = 101325 * Math.pow(T / 288.15, 5.25588);
    return { rho: p / (287.05 * T), a: Math.sqrt(1.4 * 287.05 * T) };
  }
  const T = 216.65;
  const p = 22632.1 * Math.exp((-G * (h - 11000)) / (287.05 * T));
  return { rho: p / (287.05 * T), a: Math.sqrt(1.4 * 287.05 * T) };
}

// Closest approach of segment p0->p1 to point c: returns {d, t} with t in [0,1].
export function segmentPointDistance(p0, p1, c) {
  const d = sub(p1, p0);
  const dd = dot(d, d);
  let t = dd > 1e-12 ? dot(sub(c, p0), d) / dd : 0;
  t = clamp(t, 0, 1);
  return { d: len(sub(madd(p0, d, t), c)), t };
}

// Deterministic PRNG (mulberry32) so tests and replays are repeatable.
export function rng(seed = 1) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.gauss = () => {
    const u = Math.max(next(), 1e-12), v = next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  return next;
}
