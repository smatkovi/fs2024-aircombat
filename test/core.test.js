import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyAxes, eulerFromAxes, LocalFrame, D2R, len, sub, norm, angleBetween } from '../src/math.js';
import { Aircraft, TYPES } from '../src/flight.js';
import { World, Actor } from '../src/world.js';
import { GUNS, MISSILES } from '../src/weapons.js';
import { leadDirection } from '../src/ai.js';

test('attitude round trip', () => {
  for (const [psi, th, ph] of [[10, 5, 30], [200, -20, -70], [359, 60, 150], [90, 0, 0]]) {
    const { f, u } = bodyAxes(psi * D2R, th * D2R, ph * D2R);
    const e = eulerFromAxes(f, u);
    assert.ok(Math.abs(e.psi / D2R - psi) < 1e-6, `psi ${e.psi / D2R}`);
    assert.ok(Math.abs(e.theta / D2R - th) < 1e-6);
    assert.ok(Math.abs(e.phi / D2R - ph) < 1e-6);
  }
  // right roll lowers the right wing
  const { r } = bodyAxes(0, 0, 30 * D2R);
  assert.ok(r[2] < 0);
});

test('geodesy round trip', () => {
  const fr = new LocalFrame(47.5, 13.2);
  const p = fr.toLocal(47.6, 13.35, 2000);
  const g = fr.toGeo(p);
  assert.ok(Math.abs(g.lat - 47.6) < 1e-9 && Math.abs(g.lon - 13.35) < 1e-9 && g.alt === 2000);
  assert.ok(Math.abs(p[1] - 11120) < 30); // 0.1 deg latitude ~ 11.1 km
});

for (const name of ['ww2_fighter', 'jet_fighter', 'ww2_bomber']) {
  test(`${name} holds level flight`, () => {
    const v = name === 'jet_fighter' ? 220 : 120;
    const ac = new Aircraft(TYPES[name], [0, 0, 3000], [0, v, 0]);
    for (let i = 0; i < 60 * 30; i++) {
      ac.steerToward([0, 1, 0], 1.5);
      ac.throttle = name === 'jet_fighter' ? 0.7 : 1;
      ac.step(1 / 60);
    }
    assert.ok(Math.abs(ac.pos[2] - 3000) < 60, `alt ${ac.pos[2]}`);
    assert.ok(ac.speed() > 60, `speed ${ac.speed()}`);
  });
}

test('fighter turns 90 deg in plausible time', () => {
  const ac = new Aircraft(TYPES.ww2_fighter, [0, 0, 3000], [0, 150, 0]);
  let t = 0;
  while (t < 40) {
    ac.steerToward([1, 0, 0], 3);
    ac.step(1 / 60);
    t += 1 / 60;
    if (ac.vel[0] > 0.98 * ac.speed()) break;
  }
  assert.ok(t > 2 && t < 9, `turn time ${t}`);
  assert.ok(Math.abs(ac.pos[2] - 3000) < 300, `alt ${ac.pos[2]}`);
  assert.ok(ac.speed() < 150, `speed ${ac.speed()}`);
});

test('guns hit a target dead ahead when aimed with lead', () => {
  const w = new World({ seed: 3 });
  const p = w.add(new Actor({ name: 'p', side: 'player', type: TYPES.ww2_fighter, pos: [0, 0, 3000], vel: [0, 150, 0] }));
  p.f = [0, 1, 0]; p.u = [0, 0, 1];
  p.guns.push(w.newGun(GUNS.hmg6));
  const e = new Actor({ name: 'e', side: 'enemy', type: TYPES.ww2_fighter });
  e.fly([20, 300, 3000], [0, 140, 0]);
  w.add(e);
  let hits = 0;
  for (let i = 0; i < 60; i++) {
    const L = leadDirection(p, e, GUNS.hmg6);
    p.f = L.dir;
    p.guns[0].trigger = true;
    p.prevPos = p.pos.slice();
    p.pos = p.pos.map((x, k) => x + p.vel[k] / 60);
    e.ac.steerToward([0, 1, 0], 1);
    w.step(1 / 60);
    hits += w.drain().filter((x) => x.type === 'hit').length;
  }
  assert.ok(hits > 10, `hits ${hits}`);
});

test('IR missile kills a non-manoeuvring target from the tail', () => {
  const w = new World({ seed: 5 });
  const p = w.add(new Actor({ name: 'p', side: 'player', type: TYPES.jet_fighter, pos: [0, 0, 5000], vel: [0, 250, 0] }));
  p.f = [0, 1, 0]; p.u = [0, 0, 1]; p.missiles = 2; p.missileDef = MISSILES.ir;
  const e = new Actor({ name: 'e', side: 'enemy', type: TYPES.jet_fighter });
  e.fly([300, 3000, 5100], [0, 230, 0]);
  w.add(e);
  w.step(1 / 60);
  assert.ok(w.launchMissile(p, e));
  for (let i = 0; i < 60 * 25 && e.alive; i++) {
    p.prevPos = p.pos.slice();
    p.pos = p.pos.map((x, k) => x + p.vel[k] / 60);
    e.ac.steerToward([0.3, 1, 0].map((x) => x / Math.hypot(0.3, 1)), 1);
    w.step(1 / 60);
  }
  assert.equal(e.alive, false);
});

test('stall warning ramps up toward the stall angle', async () => {
  const { Game } = await import('../src/game.js');
  const tones = {}, said = [];
  const audio = { setTone: (n, p) => { tones[n] = { ...tones[n], ...p }; }, say: (t) => said.push(t) };
  const g = new Game({ sim: {}, audio, input: { on() {} }, cfg: { stallWarning: true }, log: () => {} });
  const base = { onGround: false, ias: 120, stallAlpha: 16, alpha: 5, stallWarn: false, vs1: 70 };
  g.stallCue(base, 0.02);
  assert.equal(tones.stall.gain, 0);
  g.stallCue({ ...base, alpha: 13 }, 0.02);
  assert.ok(tones.stall.gain > 0 && said.length === 0);
  g.stallCue({ ...base, alpha: 15.5 }, 0.02);
  assert.ok(said.some((t) => /Stall/.test(t)));
  // no angle of attack known: fall back to the stall speed
  g.stallCue({ ...base, stallAlpha: 0, alpha: NaN, ias: 75 }, 0.02);
  assert.ok(tones.stall.pulse > 3);
});

test('standing on a runway rearms and repairs the player', async () => {
  const { Game } = await import('../src/game.js');
  const said = [];
  const fails = new Set(['TOGGLE_HYDRAULIC_FAILURE', 'TOGGLE_ELECTRICAL_FAILURE']);
  const sim = { onRunway: true, setFailure: (n, on) => (on ? fails.add(n) : fails.delete(n)), repairAll: () => fails.clear() };
  const g = new Game({ sim, audio: { setTone() {}, say: (t) => said.push(t) }, input: { on() {} }, cfg: {}, log: () => {} });
  const gun = { ammo: 100, def: { ammo: 800 } };
  g.player = { alive: true, guns: [gun], missiles: 0, maxMissiles: 2, flares: 5, maxFlares: 30, hp: 20, maxHp: 100,
    damageFrac() { return 1 - this.hp / this.maxHp; } };
  const stopped = { onGround: true, vel: [0.3, 0, 0] };
  for (let t = 0; t < 2; t += 0.1) g.rearmStep(stopped, 0.1);
  assert.equal(gun.ammo, 100); // still waiting
  for (let t = 0; t < 9; t += 0.1) g.rearmStep(stopped, 0.1);
  assert.ok(gun.ammo > 100 && gun.ammo < 800 && said.includes('Rearming and repairing.'));
  assert.ok(g.player.hp > 20 && g.player.hp < 100);
  // rolling off keeps what is loaded
  const part = gun.ammo;
  g.rearmStep({ ...stopped, vel: [10, 0, 0] }, 0.1);
  assert.equal(gun.ammo, part);
  // off the runway nothing happens
  sim.onRunway = false;
  for (let t = 0; t < 30; t += 0.1) g.rearmStep(stopped, 0.1);
  assert.equal(gun.ammo, part);
  sim.onRunway = true;
  for (let t = 0; t < 60; t += 0.1) g.rearmStep(stopped, 0.1);
  assert.equal(gun.ammo, 800);
  assert.equal(g.player.hp, 100);
  assert.equal(fails.size, 0);
  assert.equal(g.player.missiles, 2);
  assert.equal(g.player.flares, 30);
  assert.ok(said.some((t) => /Ready to go/.test(t)));
});

test('sim traffic: not a target, but rounds bring it down and it falls', () => {
  const w = new World({ seed: 4 });
  const p = w.add(new Actor({ name: 'p', side: 'player', type: TYPES.ww2_fighter, pos: [0, 0, 3000], vel: [0, 150, 0] }));
  p.f = [0, 1, 0]; p.u = [0, 0, 1];
  p.guns.push(w.newGun(GUNS.hmg6));
  const t = w.add(new Actor({ name: 'traffic 1', side: 'neutral', type: TYPES.ww2_bomber, radius: 17, hp: 40, pos: [0, 250, 3000], vel: [0, 120, 0] }));
  t.groundAlt = 500;
  const e = new Actor({ name: 'e', side: 'enemy', type: TYPES.ww2_fighter });
  e.fly([0, 3000, 3000], [0, -140, 0]);
  w.add(e);
  assert.ok(!w.hostilesOf(e).includes(t) && !w.hostilesOf(p).includes(t));
  let killed = false, crashed = false;
  for (let i = 0; i < 60 * 120 && !crashed; i++) {
    p.prevPos = p.pos.slice();
    p.pos = p.pos.map((x, k) => x + p.vel[k] / 60);
    p.f = norm(sub(t.pos, p.pos));
    p.guns[0].trigger = t.alive && i < 120;
    w.step(1 / 60);
    for (const x of w.drain()) {
      if (x.type === 'kill' && x.victim === t) killed = true;
      if (x.type === 'crash' && x.victim === t) crashed = true;
    }
    // traffic coasts along its velocity while alive
    if (i === 10 && t.alive) assert.ok(t.pos[1] > 250);
  }
  assert.ok(killed, 'traffic shot down');
  assert.ok(t.ac, 'our model took over');
  assert.ok(crashed && t.pos[2] < 520, `fell to the ground (alt ${t.pos[2].toFixed(0)})`);
});

test('traffic that loses its engines glides down and lands on flat ground', () => {
  for (const type of [TYPES.ww2_bomber, TYPES.ww2_fighter]) {
    const w = new World({ seed: 9 });
    const t = w.add(new Actor({ name: 'traffic 2', side: 'neutral', type, radius: 15, hp: 100, pos: [0, 0, 1500], vel: [0, 110, 0] }));
    t.groundAlt = 500;
    const ev = [];
    w.damage(t, 40, null, 'gun');
    assert.ok(!t.ac, 'still the sim\'s at 40 %');
    w.damage(t, 15, null, 'gun');
    assert.ok(t.ac && t.ai && t.alive, 'engines out at 55 %: ours, gliding');
    for (let i = 0; i < 60 * 300 && !t.landed; i++) { w.step(1 / 60); ev.push(...w.drain()); }
    assert.ok(t.landed && t.alive, `${type.label}: landed (alt ${t.pos[2].toFixed(0)}, ${ev.map((e) => e.type).join(',')})`);
    for (let i = 0; i < 60 * 60; i++) w.step(1 / 60);
    assert.equal(len(t.vel), 0, 'rolled out and stopped');
    assert.ok(Math.abs(t.pos[2] - 501) < 0.01);
    // shot on the ground it burns where it stands
    w.damage(t, 1000, null, 'gun');
    assert.ok(!t.alive && !t.falling);
  }
});

test('spotting dots sit on the line of sight to far aircraft only', async () => {
  const { Effects } = await import('../src/effects.js');
  const fr = new LocalFrame(47, 11);
  const poses = new Map();
  let n = 0;
  const sim = { spawnObject: async () => ++n, setPose: (o, p) => poses.set(o, p), remove() {} };
  const fx = new Effects({ sim, frame: fr, pools: { tracer: 1, dot: 3 } });
  const w = new World();
  const p = w.add(new Actor({ name: 'p', side: 'player', type: TYPES.ww2_fighter, pos: [0, 0, 3000], vel: [0, 0, 0] }));
  p.groundAlt = 500;
  const far = w.add(new Actor({ name: 'e', side: 'enemy', type: TYPES.ww2_fighter, pos: [3000, 4000, 3000] }));
  w.add(new Actor({ name: 'near', side: 'enemy', type: TYPES.ww2_fighter, pos: [0, 800, 3000] }));
  await fx.init(p);
  fx.update(w, p, 0.016);
  const placed = fx.slots.dot.filter((s) => !s.parked);
  assert.equal(placed.length, 1, 'only the far one gets a dot');
  const q = poses.get(placed[0].obj);
  const at = sub(fr.toLocal(q.lat, q.lon, q.alt), p.pos);
  const d = len(at);
  assert.ok(d > 1100 && d < 2500, `dot ${d.toFixed(0)} m ahead`);
  assert.ok(angleBetween(at, sub(far.pos, p.pos)) < 0.01, 'on the line of sight');
  assert.ok(Math.abs(q.heading - 36.87) < 0.5, `faces along the sight line (hdg ${q.heading.toFixed(1)})`);
});

test('enemies never start faster than their type can fly', async () => {
  const { SCENARIOS, makePlayer, makeEnemies } = await import('../src/scenarios.js');
  const w = new World();
  const sc = SCENARIOS['ww2-chase'];
  const p = makePlayer(w, sc);
  p.pos = [0, 0, 6000]; p.vel = [0, 250, 0]; p.groundAlt = 500; // a Ho 229 at 900 km/h
  p.att = { psi: 0, theta: 0, phi: 0 };
  for (const e of makeEnemies(w, sc, p, {})) assert.ok(len(e.vel) <= 0.95 * e.type.vmax + 1e-9, `${e.name} ${len(e.vel).toFixed(0)} m/s`);
});

test('per-model profiles: stall and top speeds differ like the real aircraft', async () => {
  const { typeForTitle } = await import('../src/profiles.js');
  const st = (t) => typeForTitle(t).vmin * 3.6;
  assert.ok(st('A6M Zero') < st('Spitfire') && st('Spitfire') < st('P-51D') && st('P-51D') < st('Fw 190') && st('Fw 190') < st('Me 262'));
  const top = (title, alt) => {
    const a = new Aircraft(typeForTitle(title), [0, 0, alt], [0, 150, 0]);
    a.throttle = a.type.engine === 'jet' ? 2 : 1;
    for (let i = 0; i < 60 * 240; i++) { a.steerToward([0, 1, 0], 1, 2); a.step(1 / 60); }
    return a.speed() * 3.6;
  };
  const p51 = top('P-51D', 7600), ho = top('Horten Ho 229', 6000);
  assert.ok(Math.abs(p51 - 703) < 25, `P-51 ${p51.toFixed(0)} km/h`);
  assert.ok(ho > p51 + 150, `Ho 229 ${ho.toFixed(0)} km/h`);
});

test('hit and kill messages for the player', async () => {
  const { Game } = await import('../src/game.js');
  const g = new Game({ sim: {}, audio: { setTone() {}, say() {}, play() {} }, input: { on() {} }, cfg: {}, log: () => {} });
  const v = { name: 'fighter 3', side: 'enemy', hp: 40, maxHp: 64 };
  assert.equal(g.hitText(), null);
  g.noteHit(v, false);
  g.noteHit(v, false);
  assert.equal(g.hitText(), 'HIT BANDIT 3 x2 - HULL 63%');
  g.noteHit({ name: 'wingman 4', side: 'friend', hp: 10, maxHp: 60 }, false);
  assert.match(g.hitText(), /^HIT FRIENDLY 4 - HULL 17%$/);
  g.noteHit(v, true);
  assert.equal(g.hitText(), 'KILL - BANDIT 3');
  g.hitMsg.until = 0;
  assert.equal(g.hitText(), null);
});
