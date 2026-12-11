#!/usr/bin/env node
// Fit cd0 of every profile in src/profiles.js to its historic top speed:
// level flight at full power at altKm until the speed settles.
import { PROFILES, buildType, stallSpeed } from '../src/profiles.js';
import { Aircraft } from '../src/flight.js';

function topSpeed(t, altM) {
  const a = new Aircraft(t, [0, 0, altM], [0, 150, 0]);
  a.throttle = t.engine === 'jet' ? 2 : 1;
  let last = 0;
  for (let i = 0; i < 60 * 600; i++) {
    a.steerToward([0, 1, 0], 1, 2);
    a.step(1 / 60);
    if (i % 600 === 0) { const v = a.speed(); if (Math.abs(v - last) < 0.05) break; last = v; }
  }
  return a.speed() * 3.6;
}

for (const p of PROFILES) {
  const t = buildType(p);
  let lo = 0.008, hi = 0.05;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (topSpeed({ ...t, cd0: mid }, p.altKm * 1000) > p.vmaxKmh) lo = mid; else hi = mid;
  }
  const cd0 = (lo + hi) / 2;
  const vs = stallSpeed({ ...t, cd0 }) * 3.6;
  console.log(`${p.name.padEnd(18)} cd0 ${cd0.toFixed(4)}  top ${topSpeed({ ...t, cd0 }, p.altKm * 1000).toFixed(0)} km/h @ ${p.altKm} km, sea level ${topSpeed({ ...t, cd0 }, 300).toFixed(0)}, stall ${vs.toFixed(0)} km/h`);
}
