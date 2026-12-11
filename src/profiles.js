// Per-model flight data for the computer-flown aircraft, matched on the
// sim's aircraft title.  Built on a class from flight.TYPES; the stall speed
// follows from mass, wing area and clmax, the top speed from power (or
// thrust) and cd0 (cd0 fitted with tools/fit-profiles.js to the historic top
// speed at the given altitude).

import { D2R, G } from './math.js';
import { TYPES } from './flight.js';

// rho at sea level
const RHO0 = 1.225;

export const PROFILES = [
  // name, title pattern, base class, data; vmaxKmh @ altKm is the fit target
  { name: 'P-51D Mustang', re: /P-?51/, base: 'ww2_fighter', mass: 4175, wing: 21.65, clmax: 1.45, power: 1.24e6, critAlt: 7600, rollRate: 95, maxG: 6.5, vmaxKmh: 703, altKm: 7.6, cd0: 0.0215 },
  { name: 'Spitfire IX', re: /Spitfire/i, base: 'ww2_fighter', mass: 3400, wing: 22.48, clmax: 1.45, power: 1.17e6, critAlt: 8000, rollRate: 80, maxG: 6.5, vmaxKmh: 657, altKm: 7.6, cd0: 0.0246 },
  { name: 'Bf 109 G-6', re: /B[Ff] ?109|Me ?109/, base: 'ww2_fighter', mass: 3150, wing: 16.05, clmax: 1.5, power: 1.08e6, critAlt: 6000, rollRate: 90, maxG: 6.5, vmaxKmh: 630, altKm: 6.6, cd0: 0.0295 },
  { name: 'Fw 190 A-8', re: /F[Ww] ?190|Focke/i, base: 'ww2_fighter', mass: 4300, wing: 18.3, clmax: 1.4, power: 1.29e6, critAlt: 5500, rollRate: 160, maxG: 6.5, vmaxKmh: 650, altKm: 6.0, cd0: 0.0260 },
  { name: 'A6M Zero', re: /\bZero\b|A6M/, base: 'ww2_fighter', mass: 2410, wing: 22.44, clmax: 1.5, power: 0.70e6, critAlt: 4500, rollRate: 60, maxG: 7, vmaxKmh: 565, altKm: 6.0, cd0: 0.0165 },
  { name: 'P-47D Thunderbolt', re: /P-?47/, base: 'ww2_fighter', mass: 6600, wing: 27.87, clmax: 1.4, power: 1.7e6, critAlt: 9000, rollRate: 85, maxG: 6.5, vmaxKmh: 690, altKm: 9.0, cd0: 0.0265 },
  { name: 'F4U Corsair', re: /Corsair|F4U/, base: 'ww2_fighter', mass: 5600, wing: 29.17, clmax: 1.45, power: 1.5e6, critAlt: 6000, rollRate: 85, maxG: 6.5, vmaxKmh: 670, altKm: 6.0, cd0: 0.0187 },
  { name: 'F6F Hellcat', re: /Hellcat|F6F/, base: 'ww2_fighter', mass: 5700, wing: 31.03, clmax: 1.5, power: 1.5e6, critAlt: 6000, rollRate: 70, maxG: 6.5, vmaxKmh: 610, altKm: 7.0, cd0: 0.0225 },
  { name: 'Hurricane II', re: /Hurricane/i, base: 'ww2_fighter', mass: 3300, wing: 23.92, clmax: 1.45, power: 0.95e6, critAlt: 5500, rollRate: 70, maxG: 6, vmaxKmh: 550, altKm: 6.0, cd0: 0.0250 },
  { name: 'P-40 Warhawk', re: /P-?40|Warhawk/, base: 'ww2_fighter', mass: 3900, wing: 21.92, clmax: 1.4, power: 0.86e6, critAlt: 4000, rollRate: 85, maxG: 6, vmaxKmh: 560, altKm: 4.5, cd0: 0.0192 },
  { name: 'Me 262 A-1a', re: /Me[- ]?262|Schwalbe/i, base: 'ww2_jet', mass: 6400, wing: 21.7, clmax: 1.3, thrustMil: 17600, thrustAb: 17600, rollRate: 70, maxG: 6, vmaxKmh: 870, altKm: 6.0, cd0: 0.0277 },
  { name: 'Ho 229', re: /Horten|Ho ?229/i, base: 'ww2_jet', mass: 6900, wing: 50.8, clmax: 1.0, k: 0.05, thrustMil: 17600, thrustAb: 17600, rollRate: 70, maxG: 6, vmaxKmh: 900, altKm: 6.0, cd0: 0.0116 },
];

const cache = new Map();

// The flight type for an aircraft title, or null if no profile matches.
export function typeForTitle(title = '') {
  const p = PROFILES.find((x) => x.re.test(title));
  if (!p) return null;
  if (!cache.has(p)) cache.set(p, buildType(p));
  return cache.get(p);
}

// The flight type of one profile.
export function buildType(p) {
  const base = TYPES[p.base];
  const { name, re, base: _b, vmaxKmh, altKm, rollRate, ...data } = p;
  const t = { ...base, ...data, label: name, rollRate: rollRate * D2R, vmax: vmaxKmh / 3.6 };
  if (t.engine === 'prop') t.staticThrust = Math.max(base.staticThrust, t.power / 80);
  t.vmin = stallSpeed(t);
  return t;
}

// 1 g stall speed at sea level (m/s)
export function stallSpeed(t) {
  return Math.sqrt((2 * t.mass * G) / (RHO0 * t.wing * t.clmax));
}
