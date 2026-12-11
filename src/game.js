// Glue between the sim, the fight, sound and controls.

import {
  D2R, R2D, LocalFrame, bodyAxes, sub, len, angleBetween, madd, norm, dot, cross, scale,
} from './math.js';
import { World, Actor } from './world.js';
import { TYPES } from './flight.js';
import { typeForTitle } from './profiles.js';
import { SCENARIOS, makePlayer, makeEnemies, makeFriends, won } from './scenarios.js';
import { leadDirection } from './ai.js';
import { irLock, GUNS } from './weapons.js';
import { Effects } from './effects.js';

// Enemy models: lists of patterns in order of preference.  The first entry
// with an installed match is used for the whole flight (random livery).
export const MODELS = {
  axis_fighter: [/B[Ff] ?109|Me ?109/, /F[Ww] ?190|Focke/i, /\bZero\b|A6M/, /Macchi|Ki-?\d+/, /Me[- ]?262|Schwalbe/i, /Horten|Ho ?229/i],
  allied_fighter: [/Spitfire/i, /P-?51/, /Corsair|F4U/, /Hellcat|F6F/, /P-?47/, /P-?38/, /Hurricane/i, /P-?40|Warhawk/, /Wildcat|F4F/, /Tempest/, /Yak-?[39]|La-?[57]/, /T-6 Texan|Harvard/],
  axis_bomber: [/Ju ?88|He ?111/, /Ju ?52/, /DC-?3|C-47|Douglas C-?47/],
  allied_bomber: [/B-?17/, /B-?25|Mitchell/, /Lancaster/i, /Mosquito/i, /DC-?3|C-47|Douglas C-?47/],
  jet_fighter: [/F\/?A-?18|Super ?Hornet/i, /F-?16/, /F-?15/, /F-?14/, /Eurofighter/, /Rafale|Gripen|MiG|Su-?\d\d/, /F-?35|F-?22/, /Mirage|Tornado|Harrier|Phantom/, /L-?39|Albatros|T-?38|MB-?339|Alpha ?Jet/],
};
// titles the patterns above would catch by mistake
const NOT_COMBAT = /(Citation|A-?10|Thunderbolt II|SF50|Wolverine|Texan 2|E190|1900|Bonanza)/i;
const START_AGL = 30; // m above the ground before a fight starts (was 300: low flyers saw no fight)
const HIT_SHOW = 30; // seconds a hit or kill message stays up
const REARM_TIME = 15; // seconds from empty to full when standing on a runway
const REPAIR_TIME = 40; // extra seconds for repairing a wreck (scaled by the damage)
// player aircraft that fly for the Axis (enemies are then Allied)
const AXIS = /B[Ff] ?109|Me ?109|F[Ww] ?190|Focke|Me[- ]?262|ME[- ]?262|Schwalbe|Horten|Ho ?229|\bZero\b|A6M|Ki-?\d+|Macchi|Stuka|Ju ?87/;
// player guns by aircraft title
const PLAYER_GUNS = [
  [/B[Ff] ?109|Me ?109/, 'bf109g'],
  [/F[Ww] ?190|Focke/i, 'fw190a'],
  [/Me[- ]?262|Schwalbe/i, 'mk108'],
  [/Horten|Ho ?229/i, 'mk108x2'],
  [/Macchi|Zero|A6M|Ki-?\d+/, 'mixed4'],
  [/Spitfire|Hurricane|Tempest|Typhoon Mk/i, 'brit'],
  [/P-?51|P-?47|Corsair|F4U|Hellcat|F6F|P-?40|Wildcat|F4F/, 'hmg6'],
];
// for "aircombat aircraft": every pattern flattened
export const MODEL_PATTERNS = Object.fromEntries(Object.entries(MODELS).map(([k, l]) => [k, new RegExp(l.map((r) => r.source).join('|'))]));

function clockOf(player, target) {
  const rel = sub(target.pos, player.pos);
  const brg = Math.atan2(rel[0], rel[1]) - player.att.psi;
  let clock = Math.round(((brg * R2D + 720) % 360) / 30) % 12;
  if (clock === 0) clock = 12;
  const elev = Math.atan2(rel[2], Math.hypot(rel[0], rel[1])) * R2D;
  const hl = elev > 15 ? ' high' : elev < -15 ? ' low' : '';
  return { clock, hl, dist: len(rel) };
}

// radio call sign of a wingman: you are "one", wingman 1 is "two", ...
const callsign = (a) => {
  const n = Number(a.name.split(' ')[1]) + 1;
  return NUM[n] || (Number.isFinite(n) ? String(n) : 'wingman');
};

const NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

export class Game {
  constructor({ sim, audio, input, cfg, log = console.log, status = null, trace = null, hud = null }) {
    this.trace = trace;
    this.hud = hud;
    this.hudT = 0;
    this.warnings = {};
    this.sim = sim;
    this.audio = audio;
    this.input = input;
    this.cfg = cfg;
    this.log = log;
    this.status = status;
    this.world = null;
    this.last = null;
    this.lastT = null;
    this.catalog = null;
    this.playerTitle = '';
    this.phase = 'idle';
    this.tickBudget = 0;
    this.nextCallout = 0;
    this.statusT = 0;
    this.kills = 0;
  }

  async init() {
    this.sim.onPlayer = (s) => this.onPlayer(s);
    this.sim.startPlayerStream();
    this.playerTitle = await this.sim.playerTitle();
    this.log(`player aircraft: ${this.playerTitle || '(unknown)'}`);
    this.catalog = await this.sim.listAircraft();
    this.log(`${this.catalog.length} aircraft/liveries installed`);
    this.actionHandler = (a) => this.onAction(a);
    this.input.on('down', this.actionHandler);
  }

  // Detach from a shared input (the panel server makes a new Game per sim
  // connection).
  dispose() {
    this.stop();
    if (this.actionHandler) this.input.off?.('down', this.actionHandler);
    this.actionHandler = null;
  }

  isAxis() { return AXIS.test(this.playerTitle); }

  // wingmen fly the player's model, so a Me 262 or Ho 229 player gets jet wingmen
  friendType() { return /Me[- ]?262|Schwalbe|Horten|Ho ?229/i.test(this.playerTitle) ? TYPES.ww2_jet : undefined; }

  playerGun() {
    for (const [re, g] of PLAYER_GUNS) if (re.test(this.playerTitle)) return GUNS[g];
    return null;
  }

  // role: 'fighter' | 'bomber'
  enemyModelKey(role) {
    if (this.scenario?.era === 'jet') return 'jet_fighter';
    const side = this.isAxis() ? 'allied' : 'axis';
    return `${side}_${role}`;
  }

  // wingmen fly your type, in another livery if there is one
  friendModel() {
    const cat = this.catalog || [];
    const base = this.playerTitle.replace(/\s*['"].*$/, '').trim();
    if (this.cfg.liveryTitles) {
      const same = cat.filter((c) => c.title !== this.playerTitle && base && c.title.startsWith(base));
      if (same.length) return same[Math.floor(Math.random() * same.length)];
    } else if (base && cat.some((c) => c.title === base)) {
      return { title: base, livery: '' };
    }
    if (this.scenario?.era === 'jet') return this.pickModel('jet_fighter');
    const own = cat.find((c) => c.title === this.playerTitle);
    return { title: this.playerTitle, livery: own ? own.livery : '' };
  }

  pickModel(key) {
    const want = this.cfg.models?.[key] || this.cfg.models?.[key.replace(/^(axis|allied)_/, 'ww2_')];
    const cat = (this.catalog || []).filter((c) => !NOT_COMBAT.test(c.title));
    const pick = (re) => {
      let hits = cat.filter((c) => re.test(c.title));
      if (!hits.length) return null;
      // Full models first: the sim draws them farther (range test 2026-12-11,
      // object LoD 4: full Asobo P-51 up to 2 km, its "Passive" traffic
      // variant and the FlyingIron Bf 109 up to 1.5 km).  The lightweight
      // "Passive" variants only when asked for (cfg.passiveModels) or when
      // nothing else matches.
      const passive = hits.filter((c) => /passive/i.test(c.title));
      const full = hits.filter((c) => !/passive/i.test(c.title));
      if (this.cfg.passiveModels && passive.length) hits = passive;
      else if (full.length) {
        // the base title with the livery the catalogue gives it (rendered in the range test)
        const shortest = Math.min(...full.map((c) => c.title.length));
        return full.find((c) => c.title.length === shortest);
      }
      if (this.cfg.liveryTitles) return hits[Math.floor(Math.random() * hits.length)];
      // MSFS 2024 creates but does not draw aircraft spawned by a livery
      // variant's title ("... Passive Voodoo", "BF 109G-6 'Yellow 6'"); the
      // base title (the shortest one) renders.  Tested 2026-12-10/11.
      const shortest = Math.min(...hits.map((c) => c.title.length));
      const base = hits.filter((c) => c.title.length === shortest);
      return { title: base[0].title, livery: '' };
    };
    if (want) {
      const exact = cat.find((c) => c.title === want);
      if (exact) return exact;
      const m = pick(new RegExp(want, 'i'));
      if (m) return m;
      this.log(`model "${want}" for ${key} not installed, falling back`);
    }
    // a fixed choice per flight, so a pair are the same type
    this.chosen = this.chosen || {};
    if (this.chosen[key]) return pick(this.chosen[key]) || this.chosen[key];
    for (const re of MODELS[key] || []) {
      const m = pick(re);
      if (m) { this.chosen[key] = re; return m; }
    }
    // any WW2 fighter of the other side as last resort, then your own type
    if (key.endsWith('_bomber')) return this.pickModel(key.replace('bomber', 'fighter'));
    const own = (this.catalog || []).find((c) => c.title === this.playerTitle);
    return { title: this.playerTitle, livery: own ? own.livery : '' };
  }

  waitForPlayer() {
    return new Promise((resolve) => {
      const chk = () => (this.last ? resolve(this.last) : setTimeout(chk, 100));
      chk();
    });
  }

  async start(name) {
    const sc = SCENARIOS[name];
    if (!sc) throw new Error(`unknown scenario ${name}`);
    this.stop();
    this.scenarioName = name;
    this.scenario = sc;
    // the player may have changed aircraft since the last fight
    try { this.playerTitle = (await this.sim.playerTitle()) || this.playerTitle; } catch { /* keep */ }
    let s = await this.waitForPlayer();
    // enemies and wingmen spawn around you at fighting speed: wait until you
    // are up there too
    // airborne (a little above the ground) and at flying speed; enemies still
    // come in with 600 m and wingmen with 150 m ground clearance (spawnOne)
    const minAgl = this.cfg.minAgl ?? START_AGL;
    const ready = (x) => !x.onGround && x.alt - x.ground > minAgl && Math.hypot(...x.vel) > 55;
    if (!ready(s)) {
      this.log(`waiting until you are airborne, above ${minAgl} m over the ground and faster than 200 km/h ...`);
      this.audio.say(minAgl > 100 ? `Waiting. Climb above ${Math.round(minAgl / 0.3048 / 100) * 100} feet.` : 'Waiting. Take off.', { urgent: true });
      this.phase = 'waiting';
      const token = (this.startToken = (this.startToken || 0) + 1);
      while (!ready(this.last)) {
        await new Promise((r) => setTimeout(r, 250));
        if (this.phase !== 'waiting' || token !== this.startToken) return; // restarted or ended
      }
      s = this.last;
    }
    const w = new World({ seed: (Date.now() & 0xffff) + 1, hitFrac: this.cfg.hitFrac });
    w.invulnerable = !!this.cfg.god;
    this.frame = new LocalFrame(s.lat, s.lon);
    this.chosen = {};
    this.traffic = new Map(); // sim object id -> neutral actor
    this.trafficT = 0;
    const ww2 = sc.era === 'ww2';
    const pg = ww2 ? this.playerGun() : null;
    const p = makePlayer(w, sc, { missiles: this.cfg.missiles, gun: pg || undefined });
    if (pg) this.log(`your guns: ${pg.label}`);
    p.maxHp *= this.cfg.toughness;
    p.hp = p.maxHp;
    this.world = w;
    this.player = p;
    this.updatePlayer(s);
    p.prevPos = p.pos.slice();
    const enemyGun = ww2 ? (this.isAxis() ? GUNS.hmg6 : GUNS.mixed4) : undefined;
    const enemies = makeEnemies(w, sc, p, { skill: this.cfg.skill, enemyGun, extra: this.cfg.extraEnemies || 0, count: this.cfg.enemyCount });
    const friends = makeFriends(w, sc, p, { wingmen: this.cfg.wingmen, friendGun: pg || undefined, friendType: ww2 ? this.friendType() : undefined, friendSkill: this.cfg.wingmanSkill });
    this.phase = 'spawning';
    this.kills = 0;
    this.damageStep = 0;
    let i = 0, j = 0;
    for (const a of [...friends, ...enemies]) {
      const friend = a.side === 'friend';
      const model = friend ? this.friendModel() : this.pickModel(this.enemyModelKey(a.role));
      // the model's own flight data (stall and top speed, roll, power)
      const prof = a.role === 'fighter' ? typeForTitle(model.title) : null;
      if (prof) {
        a.type = prof;
        const v = len(a.vel), vmax = 0.95 * prof.vmax;
        a.fly(a.pos, v > vmax ? scale(a.vel, vmax / v) : a.vel);
      }
      const g = this.frame.toGeo(a.pos);
      try {
        a.handle = await this.sim.spawn({ title: model.title, livery: model.livery, lat: g.lat, lon: g.lon, alt: g.alt, heading: a.att.psi * R2D, kt: len(a.vel) / 0.514444, tail: friend ? `WING${++j}` : `BANDIT${++i}` });
        this.sim.watchGround(a.handle, (gnd) => { a.groundAlt = gnd; });
        this.log(`${a.name}: ${model.title}${model.livery ? ` [${model.livery}]` : ''} (object ${a.handle}${prof ? `, flies as ${prof.label}, stall ${(prof.vmin * 3.6).toFixed(0)} km/h` : ''})`);
      } catch (e) {
        this.log(`could not spawn ${model.title}: ${e.message}`);
        a.alive = false;
        a.gone = true;
      }
    }
    if (!enemies.some((a) => a.handle != null)) {
      this.log('no enemy could be spawned, scenario aborted');
      this.phase = 'idle';
      this.world = null;
      return;
    }
    if (this.cfg.effects !== false && this.sim.spawnObject) {
      this.effects = new Effects({ sim: this.sim, frame: this.frame, log: this.log, dots: this.cfg.dots !== false, dotTraffic: this.cfg.traffic !== false });
      await this.effects.init(p);
    }
    this.phase = 'fight';
    this.startTime = w.time;
    this.nextCallout = 4;
    this.log(`=== ${sc.title}: ${sc.text}`);
    this.sim.text(`${sc.title}: ${sc.text}`, 8);
    this.audio.say(sc.era === 'jet' ? 'Bandits on the nose. Fight is on.' : 'Bandits ahead. Fight is on.', { urgent: true });
  }

  stop() {
    this.startToken = (this.startToken || 0) + 1;
    if (this.phase === 'waiting') this.phase = 'idle';
    if (this.effects) { this.effects.removeAll(); this.effects = null; }
    if (!this.world) return;
    for (const a of this.world.actors) if (a.handle != null) this.sim.remove(a.handle);
    // traffic: stop following it; wrecks stay where they fell (the sim
    // does not let a client remove its traffic: ILLEGAL_OPERATION)
    for (const a of this.traffic?.values() || []) {
      this.sim.unwatchObject?.(a.watch);
      this.sim.unwatchGround?.(a.trafficId);
    }
    this.traffic = new Map();
    this.sim.repairAll();
    this.world = null;
    this.phase = 'idle';
    for (const t of ['aim', 'growl', 'warn']) this.audio.setTone(t, { gain: 0 });
  }

  onAction(a) {
    if (a === 'restart' && this.scenarioName) {
      this.log('restart');
      this.start(this.scenarioName).catch((e) => this.log('restart failed:', e.message));
      return;
    }
    if (a === 'end') { this.log('scenario ended by player'); this.stop(); return; }
    const w = this.world, p = this.player;
    if (!w || this.phase !== 'fight' || !p.alive) return;
    if (a === 'missile') {
      if (p.missiles <= 0) { this.audio.play('noLock'); this.audio.say('Winchester'); return; }
      const t = this.seekerTarget();
      if (!t) { this.audio.play('noLock'); return; }
      w.launchMissile(p, t);
    } else if (a === 'flares') {
      if (!w.dropFlares(p, 2)) this.audio.play('noLock');
    }
  }

  // enemy the player's IR seeker is locked on (closest to the nose)
  seekerTarget() {
    const p = this.player;
    let best = null, ba = Infinity;
    for (const e of this.world.liveEnemies()) {
      if (!irLock(p, e, p.missileDef)) continue;
      const ang = angleBetween(p.f, sub(e.pos, p.pos));
      if (ang < ba) { ba = ang; best = e; }
    }
    return best;
  }

  updatePlayer(s) {
    const p = this.player;
    p.pos = this.frame.toLocal(s.lat, s.lon, s.alt);
    p.vel = s.vel.slice();
    const psi = s.heading * D2R, th = s.pitch * D2R, ph = s.bank * D2R;
    const ax = bodyAxes(psi, th, ph);
    p.f = ax.f;
    p.u = ax.u;
    p.att = { psi, theta: th, phi: ph };
    p.groundAlt = s.ground;
    p.onGround = s.onGround;
  }

  // Stall warning from the angle of attack (or the aircraft's own warning
  // flag, or the stall speed): a pulsing low tone that gets faster as the
  // margin shrinks, and a "Stall!" call at the edge.
  stallCue(s, dt) {
    const A = this.audio;
    if (!this.cfg.stallWarning || s.onGround || !(s.ias > 25)) { A.setTone('stall', { gain: 0 }); return; }
    let k = 0; // 0 = fine, 1 = at the stall
    if (s.stallAlpha > 3 && s.stallAlpha < 40 && Number.isFinite(s.alpha)) {
      k = Math.max(0, Math.min(1, (s.alpha - (s.stallAlpha - 4)) / 4));
    } else if (s.vs1 > 20) {
      k = Math.max(0, Math.min(1, (1.2 * s.vs1 - s.ias) / (0.25 * s.vs1)));
    }
    if (s.stallWarn) k = Math.max(k, 0.8);
    if (k > 0) A.setTone('stall', { freq: 160, gain: 0.16, pulse: 3 + 9 * k, wobble: 0.15 });
    else A.setTone('stall', { gain: 0 });
    this.warnings.stall = k >= 0.5;
    this.stallT = (this.stallT || 0) - dt;
    if (k >= 0.75 && this.stallT <= 0) {
      this.stallT = 2;
      A.say('Stall! Stall! Push forward!', { urgent: true });
    }
  }

  // Standing still on a runway rearms and repairs the player: after a short
  // wait guns, missiles and flares fill up and the hull is patched, over
  // REARM_TIME seconds plus up to REPAIR_TIME more for a badly damaged
  // aircraft. Rolling off stops it (what is done so far stays). If the sim
  // does not report the runway flag, any stop on the ground counts.
  rearmStep(s, dt) {
    const p = this.player;
    const still = p.alive && s.onGround && Math.hypot(...s.vel) < 2 && this.sim.onRunway !== false;
    if (!still) {
      if (this.rearm?.from && !this.rearm.done) { this.log('ground crew interrupted'); this.audio.say('Ground crew interrupted.'); }
      this.rearm = null;
      return;
    }
    const r = (this.rearm ??= { wait: 3, k: 0 });
    if (r.done) return;
    if (r.wait > 0) { r.wait -= dt; return; }
    if (!r.from) {
      r.from = { ammo: p.guns.map((g) => g.ammo), missiles: p.missiles, flares: p.flares, hp: p.hp };
      const armed = p.guns.every((g) => g.ammo >= g.def.ammo) && p.missiles >= (p.maxMissiles || 0) && p.flares >= (p.maxFlares || 0);
      const damaged = p.hp < p.maxHp;
      if (armed && !damaged) { r.done = true; return; }
      r.time = REARM_TIME + (damaged ? REPAIR_TIME * p.damageFrac() : 0);
      r.what = [armed ? null : 'rearming', damaged ? 'repairing' : null].filter(Boolean).join(' and ');
      this.log(`ground crew: ${r.what}, ${Math.round(r.time)} s`);
      this.audio.say(`${r.what[0].toUpperCase()}${r.what.slice(1)}.`, { urgent: true });
    }
    r.k = Math.min(1, r.k + dt / r.time);
    const fill = (from, max) => Math.max(from, Math.floor(from + (max - from) * r.k));
    p.guns.forEach((g, i) => { g.ammo = Math.max(g.ammo, fill(r.from.ammo[i], g.def.ammo)); });
    p.missiles = Math.max(p.missiles, fill(r.from.missiles, p.maxMissiles || 0));
    p.flares = Math.max(p.flares, fill(r.from.flares, p.maxFlares || 0));
    p.hp = Math.max(p.hp, r.from.hp + (p.maxHp - r.from.hp) * r.k);
    // undo the sim failures once the damage is below their threshold
    const d = p.damageFrac();
    if (d < 0.5) this.sim.setFailure?.('TOGGLE_HYDRAULIC_FAILURE', false);
    if (d < 0.8) this.sim.setFailure?.('TOGGLE_ELECTRICAL_FAILURE', false);
    this.damageStep = Math.min(this.damageStep || 0, Math.floor(d * 4));
    if (r.k >= 1) {
      r.done = true;
      p.hp = p.maxHp;
      (this.sim.repairAndRefuel || this.sim.repairAll)?.call(this.sim);
      this.damageStep = 0;
      this.log('ground crew done');
      this.audio.say('Ready to go. Good hunting.', { urgent: true });
    }
  }

  // The sim's own traffic (airliners, light aircraft, ...) joins the world as
  // neutral actors: nobody targets them, but stray and aimed rounds hit them.
  // Positions come from a scan twice a second; in between they coast.
  trafficStep(dt) {
    if (!this.cfg.traffic || !this.sim.scanTraffic || !this.frame) return;
    this.trafficT -= dt;
    if (this.trafficT > 0 || this.trafficBusy) return;
    this.trafficT = 0.5;
    this.trafficBusy = true;
    const w = this.world;
    this.sim.scanTraffic(this.cfg.trafficRadius ?? 15000)
      .then((list) => { if (this.world === w) this.updateTraffic(list); })
      .catch(() => {})
      .finally(() => { this.trafficBusy = false; });
  }

  updateTraffic(list) {
    const w = this.world;
    const seen = new Set();
    for (const t of list) {
      if (t.isUser || this.sim.objects?.has(t.id) || !Number.isFinite(t.lat)) continue;
      seen.add(t.id);
      const pos = this.frame.toLocal(t.lat, t.lon, t.alt);
      let a = this.traffic.get(t.id);
      if (!a) {
        const span = t.span > 3 && t.span < 90 ? t.span : 11;
        const radius = Math.max(4, span / 2);
        a = new Actor({
          name: `traffic ${t.id}`, side: 'neutral', role: 'traffic',
          type: radius > 10 ? TYPES.ww2_bomber : TYPES.ww2_fighter,
          radius, hp: Math.round(Math.min(300, Math.max(30, radius * 8))),
        });
        a.trafficId = t.id;
        a.title = t.title;
        a.pos = pos;
        w.add(a);
        this.traffic.set(t.id, a);
        (this.trace || this.log)(`traffic: ${t.title} (object ${t.id}, span ${span.toFixed(0)} m, ${(len(sub(pos, this.player.pos)) / 1000).toFixed(1)} km)`);
      }
      a.missed = 0;
      if (!a.alive || a.ac || a.landed) continue; // ours now (gliding, landed or a wreck)
      a.onGround = t.onGround;
      a.groundAlt = t.alt - (Number.isFinite(t.agl) ? t.agl : 0);
      const dist = len(sub(pos, this.player.pos));
      // close traffic: follow it every frame (the velocity the sim reports
      // for its traffic is not usable, so it comes from the positions)
      if (!a.watch && dist < 4000 && this.sim.watchObject) a.watch = this.sim.watchObject(t.id, (q) => this.trafficPose(a, q));
      else if (a.watch && dist > 5000) { this.sim.unwatchObject(a.watch); a.watch = null; }
      if (!a.watch) this.trafficPose(a, t);
    }
    for (const [id, a] of this.traffic) {
      if (seen.has(id) || !a.alive) continue;
      if (++a.missed > 4) { // left the area or despawned
        a.gone = true;
        this.sim.unwatchObject?.(a.watch);
        this.traffic.delete(id);
      }
    }
  }

  // A new position of a traffic aircraft (from a scan or every frame).
  trafficPose(a, q) {
    if (!a.alive || a.ac || a.landed || !this.frame) return;
    const now = performance.now() / 1000;
    const pos = this.frame.toLocal(q.lat, q.lon, q.alt);
    if (a.seenAt != null && now - a.seenAt > 0.004) {
      const v = scale(sub(pos, a.seenPos), 1 / (now - a.seenAt));
      // smooth; a jump (teleport, first frames) is taken as it is
      a.vel = len(sub(v, a.vel)) > 150 ? v : madd(scale(a.vel, 0.7), v, 0.3);
    } else if (q.vel) a.vel = q.vel.slice();
    a.seenAt = now;
    a.seenPos = pos;
    a.pos = pos;
    const psi = q.heading * D2R, th = q.pitch * D2R, ph = q.bank * D2R;
    const ax = bodyAxes(psi, th, ph);
    a.f = ax.f;
    a.u = ax.u;
    a.att = { psi, theta: th, phi: ph };
  }

  // Shot-down or engine-out traffic: freeze it so our model moves it down (airborne
  // traffic can be frozen and moved - tested in MSFS 2024; parked traffic
  // ignores it, so a wreck on the ground just burns where it stands).
  trafficDown(a) {
    if (a.handle != null || a.trafficId == null) return;
    this.sim.unwatchObject?.(a.watch);
    a.watch = null;
    this.sim.freeze?.(a.trafficId);
    if (!a.ac) return;
    a.handle = a.trafficId; // the pose loop flies it down
    this.sim.watchGround?.(a.trafficId, (gnd) => { a.groundAlt = gnd; });
  }

  // A short message when your rounds hit: "HIT BANDIT 3 - HULL 62%" (with
  // the number of hits on the same target in a row), "KILL - BANDIT 3".
  noteHit(victim, killed) {
    const now = performance.now() / 1000;
    const same = this.hitMsg && this.hitMsg.victim === victim && now < this.hitMsg.until + 1;
    this.hitMsg = { victim, killed, n: killed ? 0 : (same ? this.hitMsg.n : 0) + 1, until: now + HIT_SHOW };
  }

  hitText() {
    const h = this.hitMsg;
    if (!h || performance.now() / 1000 > h.until) return null;
    const v = h.victim;
    const who = v.side === 'neutral' ? 'CIVILIAN' : v.side === 'friend' ? `FRIENDLY ${v.name.split(' ')[1] || ''}`.trim()
      : `BANDIT ${v.name.split(' ')[1] || ''}`.trim();
    if (h.killed) return `KILL - ${who}`;
    return `HIT ${who}${h.n > 1 ? ` x${h.n}` : ''} - HULL ${Math.max(0, Math.round((v.hp / v.maxHp) * 100))}%`;
  }

  hudState() {
    const w = this.world, p = this.player;
    const msg = {
      idle: 'aircombat', waiting: `WAITING - take off (${this.cfg.minAgl ?? START_AGL} m, 200 km/h)`, spawning: 'SPAWNING ...',
      fight: (this.scenario?.title || '').toUpperCase(), won: 'MISSION COMPLETE', lost: 'SHOT DOWN',
    }[this.phase] || '';
    const out = { msg };
    const warn = [];
    if (this.warnings.missile) warn.push('MISSILE!');
    if (this.warnings.stall) warn.push('STALL');
    if (this.warnings.terrain) warn.push('PULL UP');
    if (warn.length) out.warn = warn.join('  ');
    if (this.rearm?.from && !this.rearm.done) out.msg = `GROUND CREW ${Math.round(this.rearm.k * 100)}%`;
    const hit = this.hitText();
    if (hit) out.hit = hit;
    if (!w || !p) return out;
    const gun = p.guns[0];
    out.hp = p.hp / p.maxHp;
    if (gun) { out.ammo = gun.ammo; out.ammoMax = gun.def.ammo; }
    if (this.scenario.era === 'jet') { out.missiles = p.missiles; out.flares = p.flares; }
    const wing = w.friends();
    if (wing.length) out.wing = `${wing.filter((a) => a.alive).length}/${wing.length}`;
    const en = w.enemies();
    out.bandits = `${en.filter((a) => a.alive).length}/${en.length}`;
    out.kills = this.kills;
    let near = null, nd = Infinity;
    for (const e of w.liveEnemies()) {
      const d = len(sub(e.pos, p.pos));
      if (d < nd) { nd = d; near = e; }
    }
    if (near) {
      const { clock, hl } = clockOf(p, near);
      out.target = `BANDIT ${clock}h${hl.toUpperCase()}  ${(nd / 1000).toFixed(1)} km  HULL ${Math.round((near.hp / near.maxHp) * 100)}%`;
    }
    return out;
  }

  onPlayer(s) {
    this.last = s;
    const now = performance.now() / 1000;
    let dt = this.lastT == null ? 0 : now - this.lastT;
    this.lastT = now;
    if (!this.sim.paused) this.stallCue(s, Math.min(dt, 0.1));
    this.hudT -= Math.min(dt, 0.1);
    if (this.hud && this.hudT <= 0) {
      this.hudT = 0.2;
      this.hud(this.hudState());
    }
    const w = this.world;
    if (!w || this.phase === 'spawning' || this.sim.paused) return;
    dt = Math.min(dt, 0.1) * (s.rate || 1);
    if (dt <= 0) return;
    const p = this.player;
    p.prevPos = p.pos.slice();
    this.updatePlayer(s);
    for (const g of p.guns) g.trigger = p.alive && !s.onGround && this.input.isHeld('guns');
    this.rearmStep(s, dt);
    this.trafficStep(dt);
    const n = Math.max(1, Math.ceil(dt / (1 / 60)));
    for (let i = 0; i < n; i++) {
      if (i > 0) p.prevPos = p.pos.slice();
      w.step(dt / n);
    }
    const events = w.drain();
    this.handleEvents(events);
    if (this.effects) this.effects.update(w, p, dt, events);
    for (const a of w.actors) {
      if (a === p || a.handle == null) continue;
      if (a.gone) {
        this.sim.remove(a.handle);
        a.handle = null;
        continue;
      }
      const g = this.frame.toGeo(a.pos);
      this.sim.setPose(a.handle, { lat: g.lat, lon: g.lon, alt: g.alt, pitch: a.att.theta * R2D, bank: a.att.phi * R2D, heading: a.att.psi * R2D });
    }
    this.cues(dt);
    this.checkEnd();
  }

  handleEvents(events) {
    const p = this.player, A = this.audio;
    for (const e of events) {
      switch (e.type) {
        case 'shots':
          A.play(this.scenario.era === 'jet' ? 'cannon' : 'shot', Math.min(1, 0.35 + e.n * 0.15));
          break;
        case 'hit':
          if (e.victim === p) {
            A.play('clank', 0.9);
            this.applyDamage();
            const step = Math.floor(p.damageFrac() * 4); // 25 % steps
            if (step > this.damageStep && p.alive) {
              this.damageStep = step;
              this.log(`!!! you're hit: ${Math.round(p.damageFrac() * 100)} % damage`);
              A.say(step >= 3 ? 'Heavy damage!' : "You're hit!", { urgent: true });
            }
          } else if (e.by === p) {
            if (this.tickBudget-- > 0) A.play('tick', 0.8);
            this.noteHit(e.victim, false);
          }
          break;
        case 'kill':
          if (e.victim === p) {
            this.log(`*** shot down (${e.how})`);
            A.play('boom', 1);
            A.say('You have been shot down.', { urgent: true });
            this.sim.text('You have been shot down.', 8);
            this.applyDamage(true);
          } else if (e.victim.side === 'neutral') {
            this.trafficDown(e.victim);
            if (e.by === p) this.noteHit(e.victim, true);
            const dist = len(sub(e.victim.pos, p.pos));
            A.play(dist < 2500 ? 'boom' : 'farBoom', dist < 2500 ? 0.8 : 0.6);
            if (e.how === 'ground') A.say('Civilian crashed.', { urgent: true });
            else A.say(e.by === p ? 'You shot down a civilian.' : 'Civilian aircraft down.', { urgent: true });
            this.log(`*** ${e.victim.title || e.victim.name} (${e.victim.name}) down (${e.how}${e.by === p ? ", by you" : e.by ? `, by ${e.by.name}` : ""})`);
          } else if (e.victim.side === 'friend') {
            if (e.by === p) this.noteHit(e.victim, true);
            A.say(`${callsign(e.victim)} is down!`, { urgent: true });
            this.log(`*** ${e.victim.name} down`);
          } else {
            const dist = len(sub(e.victim.pos, p.pos));
            A.play(dist < 2500 ? 'boom' : 'farBoom', dist < 2500 ? 0.8 : 0.6);
            if (e.by === p) this.noteHit(e.victim, true);
            if (e.by === p || e.how === 'ground') {
              this.kills++;
              A.say(e.how === 'ground' ? 'Bandit crashed.' : `Splash ${NUM[this.kills] || ''}.`, { urgent: true });
            } else if (e.by?.side === 'friend') {
              A.say(`Good kill, ${callsign(e.by)}.`, { urgent: true });
            }
            this.log(`*** ${e.victim.title || e.victim.name} (${e.victim.name}) down (${e.how}${e.by === p ? ", by you" : e.by ? `, by ${e.by.name}` : ""})`);
          }
          break;
        case 'engine-out':
          this.trafficDown(e.victim);
          A.say('Civilian lost its engines. It is going down.', { urgent: true });
          this.log(`*** ${e.victim.title} (${e.victim.name}) engines out, gliding${e.by === p ? ' - your hits' : ''}`);
          break;
        case 'landed':
          A.say('The civilian made it down.', { urgent: true });
          this.log(`*** ${e.victim.title} (${e.victim.name}) forced landing`);
          break;
        case 'falling':
          if (e.victim.handle != null) this.sim.smoke(e.victim.handle, true);
          break;
        case 'launch':
          if (e.shooter === p) { A.play('launch', 0.9); A.say('Fox two.'); }
          else { A.say('Missile launch!', { urgent: true }); this.log(`!!! ${e.shooter.name} launched a missile`); }
          break;
        case 'flares':
          if (e.actor === p) for (let i = 0; i < e.n; i++) A.play('pop', 0.7);
          break;
        case 'missile-end':
          if (e.hit) A.play(e.missile.target === p ? 'boom' : 'farBoom', 0.7);
          break;
        case 'collision':
          A.play('boom', 1);
          this.log('*** mid-air collision');
          break;
        default:
      }
    }
  }

  // Map the player's damage to sim failures.
  applyDamage(dead = false) {
    if (!this.cfg.failures) return;
    const p = this.player, s = this.sim;
    const d = p.damageFrac();
    if (d >= 0.5) s.setFailure('TOGGLE_HYDRAULIC_FAILURE', true);
    if (d >= 0.8) s.setFailure('TOGGLE_ELECTRICAL_FAILURE', true);
    if (dead || !p.alive) {
      const n = Math.min(4, this.last?.engines || 1);
      for (let i = 1; i <= n; i++) s.setFailure(`TOGGLE_ENGINE${i}_FAILURE`, true);
      s.smoke(0, true);
    }
  }

  // Sound cues: gun aim tone, missile seeker tone, missile warning, clock
  // call-outs, status line.
  cues(dt) {
    const w = this.world, p = this.player, A = this.audio, c = this.cfg;
    this.tickBudget = Math.min(this.tickBudget + dt * 25, 5);
    const live = w.liveEnemies();
    if (!p.alive || this.phase !== 'fight') {
      for (const t of ['aim', 'growl', 'warn']) A.setTone(t, { gain: 0 });
      return;
    }
    // gun aim tone
    const gun = p.guns[0];
    let bestErr = Infinity, bestTol = 0;
    if (c.aimTone && gun) {
      const bore = norm(madd(p.f, p.u, gun.elev));
      for (const e of live) {
        const L = leadDirection(p, e, gun.def);
        if (L.dist > gun.def.range * 1.3) continue;
        const err = angleBetween(bore, L.dir);
        if (err < bestErr) { bestErr = err; bestTol = Math.atan2(e.radius * 0.8, L.dist); }
      }
    }
    const win = 8 * D2R;
    if (bestErr < win) {
      const k = 1 - bestErr / win;
      A.setTone('aim', { freq: 500 + 900 * k, gain: 0.12, pulse: bestErr < bestTol ? 0 : 3 + 12 * k });
    } else A.setTone('aim', { gain: 0 });

    // IR seeker
    if (p.missiles > 0 && c.growl) {
      const t = this.seekerTarget();
      const inCone = live.some((e) => angleBetween(p.f, sub(e.pos, p.pos)) < p.missileDef.cone * 1.5);
      if (t) A.setTone('growl', { freq: 1150, gain: 0.13, pulse: 0, wobble: 0 });
      else if (inCone) A.setTone('growl', { freq: 280, gain: 0.08, pulse: 0, wobble: 0.25 });
      else A.setTone('growl', { gain: 0 });
    } else A.setTone('growl', { gain: 0 });

    // missile warning
    const threat = w.missiles.filter((m) => m.target === p && !m.decoy && !m.lost);
    this.warnings.missile = threat.length > 0;
    if (threat.length) {
      const tti = Math.min(...threat.map((m) => len(sub(m.pos, p.pos)) / Math.max(len(sub(m.vel, p.vel)), 50)));
      A.setTone('warn', { freq: 900, warnAlt: 1.35, gain: 0.14, pulse: Math.min(4 + 30 / Math.max(tti, 0.5), 25) });
    } else A.setTone('warn', { gain: 0 });

    // terrain warning: easy to fly into the ground while looking around
    this.pullUpT = (this.pullUpT || 0) - dt;
    const agl = p.pos[2] - p.groundAlt;
    const sink = -p.vel[2];
    this.warnings.terrain = !p.onGround && sink > 5 && (agl < 120 || agl < sink * 6);
    if (this.pullUpT <= 0 && this.warnings.terrain) {
      this.pullUpT = 2.5;
      A.say('Pull up! Pull up!', { urgent: true });
    }

    // clock call-outs when nobody is on the nose
    this.nextCallout -= dt;
    if (c.callouts && this.nextCallout <= 0 && live.length) {
      this.nextCallout = 7;
      let near = null, nd = Infinity;
      for (const e of live) {
        const d = len(sub(e.pos, p.pos));
        if (d < nd) { nd = d; near = e; }
      }
      if (angleBetween(p.f, sub(near.pos, p.pos)) > 25 * D2R) {
        const { clock, hl, dist } = clockOf(p, near);
        const nm = dist / 1852;
        const range = nm < 0.6 ? 'close' : nm < 1.5 ? 'one mile' : `${NUM[Math.min(12, Math.round(nm))] || Math.round(nm)} miles`;
        A.say(`Bandit, ${NUM[clock]} o'clock${hl}, ${range}.`);
      }
    }

    // trace for the log file: every aircraft relative to you
    this.traceT = (this.traceT || 0) - dt;
    if (this.trace && this.traceT <= 0) {
      this.traceT = 2;
      const me = `you alt ${p.pos[2].toFixed(0)} agl ${(p.pos[2] - p.groundAlt).toFixed(0)} v ${len(p.vel).toFixed(0)} hdg ${(p.att.psi * R2D).toFixed(0)} hp ${p.hp.toFixed(0)}/${p.maxHp} ammo ${gun ? gun.ammo : '-'}`;
      const others = w.actors.filter((a) => a !== p && !(a.side === 'neutral' && a.alive && len(sub(a.pos, p.pos)) > 3000)).map((a) => {
        const { clock, hl, dist } = clockOf(p, a);
        const st = a.gone ? 'gone' : a.alive ? (a.ai?.mode || '') : 'down';
        return `${a.name}[${a.handle ?? '-'}] ${clock}h${hl} ${dist.toFixed(0)}m alt ${a.pos[2].toFixed(0)} v ${len(a.vel).toFixed(0)} ${st}`;
      });
      this.trace(`${me} | ${others.join(' | ')}`);
    }

    // status line
    this.statusT -= dt;
    if (this.status && this.statusT <= 0) {
      this.statusT = 0.5;
      const parts = [`HP ${Math.round((p.hp / p.maxHp) * 100)}%`, `ammo ${gun ? gun.ammo : 0}`];
      const hitNow = this.hitText();
      if (hitNow) parts.unshift(hitNow);
      if (p.missiles || this.scenario.era === 'jet') parts.push(`msl ${p.missiles}`, `flr ${p.flares}`);
      const wing = w.friends();
      if (wing.length) parts.push(`wing ${wing.filter((a) => a.alive).length}/${wing.length}`);
      if (w.enemies().length > 4) parts.push(`bandits ${live.length}/${w.enemies().length}`);
      // the four nearest bandits
      const near4 = live.map((e) => [len(sub(e.pos, p.pos)), e]).sort((a, b) => a[0] - b[0]).slice(0, 4).map((x) => x[1]);
      for (const e of near4) {
        const { clock, hl, dist } = clockOf(p, e);
        parts.push(`${e.name}: ${clock}h${hl} ${(dist / 1000).toFixed(1)}km ${Math.round((e.hp / e.maxHp) * 100)}%`);
      }
      this.status(parts.join(' | '));
    }
  }

  checkEnd() {
    const w = this.world, p = this.player;
    if (this.phase !== 'fight') return;
    if (won(w, this.scenario) && p.alive) {
      this.phase = 'won';
      this.log(`=== mission complete (${this.kills} kills)`);
      this.audio.say('Mission complete. Well done.', { urgent: true });
      this.sim.text('Mission complete.', 8);
      this.endTimer(this.cfg.loop ? 8 : 15);
    } else if (!p.alive) {
      this.phase = 'lost';
      this.endTimer(this.cfg.loop ? 12 : 0);
    }
  }

  endTimer(sec) {
    if (!sec) return;
    const name = this.scenarioName;
    setTimeout(() => {
      if (this.phase !== 'won' && this.phase !== 'lost') return;
      if (this.cfg.loop) this.start(name).catch((e) => this.log('restart failed:', e.message));
      else if (this.phase === 'won') this.stop();
    }, sec * 1000);
  }
}
