// Glue between the sim, the fight, sound and controls.

import {
  D2R, R2D, LocalFrame, bodyAxes, sub, len, angleBetween, madd, norm, dot, cross,
} from './math.js';
import { World } from './world.js';
import { SCENARIOS, makePlayer, makeEnemies, won } from './scenarios.js';
import { leadDirection } from './ai.js';
import { irLock } from './weapons.js';

// Default model choice: first installed aircraft whose title matches.
export const MODEL_PATTERNS = {
  ww2_fighter: /(P-?51|Mustang|Spitfire|Bf ?109|Fw ?190|Corsair|F4U|Hellcat|F6F|P-?47|Thunderbolt|P-?38|Lightning|Zero|A6M|Yak-?[39]|Hurricane|P-?40|Warhawk|Wildcat|F4F|Tempest|Typhoon Mk|La-?[57]|Ki-?\d+|Macchi|T-?6|Texan|Harvard)/i,
  ww2_bomber: /(B-?17|B-?25|B-?24|Mitchell|Lancaster|Ju ?88|He ?111|Mosquito|Ju ?52|DC-?3|C-?47|Dakota|Li-?2)/i,
  jet_fighter: /(F\/A-?18|F-?18|Hornet|F-?16|F-?15|F-?14|F-?35|F-?22|Eurofighter|Rafale|Gripen|MiG|Su-?\d+|Mirage|Tornado|Harrier|F-?4\b|Phantom|F-?5|Tiger II|L-?39|Albatros|T-?38|Talon|MB-?339|Alpha ?Jet|Hawk T|Draken|Viggen|Saab 3\d)/i,
};

function clockOf(player, target) {
  const rel = sub(target.pos, player.pos);
  const brg = Math.atan2(rel[0], rel[1]) - player.att.psi;
  let clock = Math.round(((brg * R2D + 720) % 360) / 30) % 12;
  if (clock === 0) clock = 12;
  const elev = Math.atan2(rel[2], Math.hypot(rel[0], rel[1])) * R2D;
  const hl = elev > 15 ? ' high' : elev < -15 ? ' low' : '';
  return { clock, hl, dist: len(rel) };
}

const NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

export class Game {
  constructor({ sim, audio, input, cfg, log = console.log, status = null }) {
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
    this.input.on('down', (a) => this.onAction(a));
  }

  pickModel(typeKey) {
    const want = this.cfg.models?.[typeKey];
    const cat = this.catalog || [];
    const pick = (re) => {
      const hits = cat.filter((c) => re.test(c.title));
      if (!hits.length) return null;
      return hits[Math.floor(Math.random() * hits.length)];
    };
    if (want) {
      const exact = cat.find((c) => c.title === want);
      if (exact) return exact;
      const m = pick(new RegExp(want, 'i'));
      if (m) return m;
      this.log(`model "${want}" for ${typeKey} not installed, falling back`);
    }
    const m = pick(MODEL_PATTERNS[typeKey]);
    if (m) return m;
    // nothing fitting installed: fight a copy of your own aircraft
    const own = cat.find((c) => c.title === this.playerTitle);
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
    const s = await this.waitForPlayer();
    if (s.onGround) this.log('warning: you are on the ground; take off first, enemies spawn around you');
    const w = new World({ seed: (Date.now() & 0xffff) + 1, hitFrac: this.cfg.hitFrac });
    w.invulnerable = !!this.cfg.god;
    this.frame = new LocalFrame(s.lat, s.lon);
    const p = makePlayer(w, sc, { missiles: this.cfg.missiles });
    p.maxHp *= this.cfg.toughness;
    p.hp = p.maxHp;
    this.world = w;
    this.player = p;
    this.updatePlayer(s);
    p.prevPos = p.pos.slice();
    const enemies = makeEnemies(w, sc, p, { skill: this.cfg.skill });
    this.phase = 'spawning';
    this.kills = 0;
    let i = 0;
    for (const a of enemies) {
      const key = a.role === 'bomber' ? 'ww2_bomber' : sc.era === 'jet' ? 'jet_fighter' : 'ww2_fighter';
      const model = this.pickModel(key);
      const g = this.frame.toGeo(a.pos);
      try {
        a.handle = await this.sim.spawn({ title: model.title, livery: model.livery, lat: g.lat, lon: g.lon, alt: g.alt, heading: a.att.psi * R2D, kt: len(a.vel) / 0.514444, tail: `BANDIT${++i}` });
        this.sim.watchGround(a.handle, (gnd) => { a.groundAlt = gnd; });
        this.log(`${a.name}: ${model.title}${model.livery ? ` [${model.livery}]` : ''} (object ${a.handle})`);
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
    this.phase = 'fight';
    this.startTime = w.time;
    this.nextCallout = 4;
    this.log(`=== ${sc.title}: ${sc.text}`);
    this.sim.text(`${sc.title}: ${sc.text}`, 8);
    this.audio.say(sc.era === 'jet' ? 'Bandits on the nose. Fight is on.' : 'Bandits ahead. Fight is on.', { urgent: true });
  }

  stop() {
    if (!this.world) return;
    for (const a of this.world.actors) if (a.handle != null) this.sim.remove(a.handle);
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

  onPlayer(s) {
    this.last = s;
    const now = performance.now() / 1000;
    let dt = this.lastT == null ? 0 : now - this.lastT;
    this.lastT = now;
    const w = this.world;
    if (!w || this.phase === 'spawning' || this.sim.paused) return;
    dt = Math.min(dt, 0.1) * (s.rate || 1);
    if (dt <= 0) return;
    const p = this.player;
    p.prevPos = p.pos.slice();
    this.updatePlayer(s);
    for (const g of p.guns) g.trigger = p.alive && !s.onGround && this.input.isHeld('guns');
    const n = Math.max(1, Math.ceil(dt / (1 / 60)));
    for (let i = 0; i < n; i++) {
      if (i > 0) p.prevPos = p.pos.slice();
      w.step(dt / n);
    }
    this.handleEvents(w.drain());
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
          } else if (e.by === p && this.tickBudget-- > 0) A.play('tick', 0.8);
          break;
        case 'kill':
          if (e.victim === p) {
            this.log(`*** shot down (${e.how})`);
            A.play('boom', 1);
            A.say('You have been shot down.', { urgent: true });
            this.sim.text('You have been shot down.', 8);
            this.applyDamage(true);
          } else {
            const dist = len(sub(e.victim.pos, p.pos));
            A.play(dist < 2500 ? 'boom' : 'farBoom', dist < 2500 ? 0.8 : 0.6);
            if (e.by === p || e.how === 'ground') {
              this.kills++;
              A.say(e.how === 'ground' ? 'Bandit crashed.' : `Splash ${NUM[this.kills] || ''}.`, { urgent: true });
            }
            this.log(`*** ${e.victim.name} down (${e.how}${e.by === p ? ', your kill' : ''})`);
          }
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
    if (d >= 0.4) s.setFailure('TOGGLE_HYDRAULIC_FAILURE', true);
    if (d >= 0.7) s.setFailure('TOGGLE_ELECTRICAL_FAILURE', true);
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
    if (threat.length) {
      const tti = Math.min(...threat.map((m) => len(sub(m.pos, p.pos)) / Math.max(len(sub(m.vel, p.vel)), 50)));
      A.setTone('warn', { freq: 900, warnAlt: 1.35, gain: 0.14, pulse: Math.min(4 + 30 / Math.max(tti, 0.5), 25) });
    } else A.setTone('warn', { gain: 0 });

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

    // status line
    this.statusT -= dt;
    if (this.status && this.statusT <= 0) {
      this.statusT = 0.5;
      const parts = [`HP ${Math.round((p.hp / p.maxHp) * 100)}%`, `ammo ${gun ? gun.ammo : 0}`];
      if (p.missiles || this.scenario.era === 'jet') parts.push(`msl ${p.missiles}`, `flr ${p.flares}`);
      for (const e of live) {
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
