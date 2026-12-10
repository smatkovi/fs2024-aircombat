#!/usr/bin/env node
// Headless check of every scenario: the player is flown by the same AI as the
// enemies (aimed at the nearest enemy) and the fight runs without the sim.
import { World } from '../src/world.js';
import { SCENARIOS, makePlayer, makeEnemies, makeFriends, won } from '../src/scenarios.js';
import { FighterAI } from '../src/ai.js';
import { len, sub } from '../src/math.js';

export function runHeadless(name, { seed = 1, seconds = 240, skill = 'veteran', verbose = false, wingmen, extra } = {}) {
  const sc = SCENARIOS[name];
  const w = new World({ seed });
  const p = makePlayer(w, sc);
  p.groundAlt = 200;
  p.fly([0, 0, 3000], [0, sc.era === 'jet' ? 220 : 140, 0]);
  const bot = new FighterAI(p, 'veteran', w.rand);
  bot.pickTarget = (world) => {
    let best = null, bd = Infinity;
    for (const a of world.liveEnemies()) {
      if (sc.goal === 'bombers' && a.role !== 'bomber' && world.liveEnemies().some((b) => b.role === 'bomber')) continue;
      const d = len(sub(a.pos, p.pos));
      if (d < bd) { bd = d; best = a; }
    }
    return best;
  };
  p.ai = bot;
  makeEnemies(w, sc, p, { skill, extra });
  makeFriends(w, sc, p, { wingmen });
  const stats = { friendLost: 0, friendKills: 0, kills: 0, hitsOnPlayer: 0, hitsByPlayer: 0, launches: 0, flares: 0, minAgl: Infinity, nan: false, time: 0, result: 'timeout' };
  const dt = 1 / 60;
  for (let i = 0; i < seconds / dt; i++) {
    w.step(dt);
    for (const a of w.actors) {
      if (a.pos.some((x) => !Number.isFinite(x))) stats.nan = true;
      if (a.alive) stats.minAgl = Math.min(stats.minAgl, a.pos[2] - a.groundAlt);
    }
    for (const e of w.drain()) {
      if (e.type === 'hit' && e.victim === p) stats.hitsOnPlayer++;
      if (e.type === 'hit' && e.by === p) stats.hitsByPlayer++;
      if (e.type === 'kill' && e.victim.side === 'enemy') stats.kills++;
      if (e.type === 'kill' && e.victim.side === 'enemy' && e.by?.side === 'friend') stats.friendKills++;
      if (e.type === 'kill' && e.victim.side === 'friend') stats.friendLost++;
      if (e.type === 'hit' && e.victim.team === e.by?.team) stats.friendlyFire = (stats.friendlyFire || 0) + 1;
      if (e.type === 'launch') stats.launches++;
      if (e.type === 'flares') stats.flares += e.n;
      if (verbose && e.type !== 'hit' && e.type !== 'shots') console.log(w.time.toFixed(1), e.type, e.victim?.name ?? e.shooter?.name ?? e.actor?.name ?? '', e.how ?? '');
    }
    stats.time = w.time;
    if (!p.alive) { stats.result = 'player down'; break; }
    if (won(w, sc)) { stats.result = 'won'; break; }
  }
  return stats;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const names = process.argv[2] ? [process.argv[2]] : Object.keys(SCENARIOS);
  for (const n of names) {
    for (const seed of [1, 2, 3]) {
      const s = runHeadless(n, { seed, verbose: !!process.argv[2] && seed === 1 });
      console.log(n.padEnd(12), 'seed', seed, s.result.padEnd(11), `t=${s.time.toFixed(0)}s kills=${s.kills} (wing ${s.friendKills}) wingLost=${s.friendLost}${s.friendlyFire ? ' FF!' : ''} hitsBy=${s.hitsByPlayer} hitsOn=${s.hitsOnPlayer} launches=${s.launches} flares=${s.flares} minAGL=${s.minAgl.toFixed(0)}${s.nan ? ' NaN!' : ''}`);
    }
  }
}
