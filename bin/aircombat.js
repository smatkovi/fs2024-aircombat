#!/usr/bin/env node
// aircombat: air combat for Microsoft Flight Simulator 2024 (Linux/Proton or
// Windows) over SimConnect.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SCENARIOS } from '../src/scenarios.js';
import { Audio } from '../src/audio.js';
import { Input } from '../src/input.js';
import { Game, MODEL_PATTERNS } from '../src/game.js';

const DEFAULTS = {
  host: '127.0.0.1',
  port: 500,
  skill: 'rookie', // rookie | veteran | ace
  toughness: 2.5, // player hit points relative to the enemy's
  hitFrac: 0.55,
  failures: true, // damage -> sim failures (hydraulics, electrics, engines)
  god: false,
  loop: false,
  aimTone: true,
  stallWarning: true,
  effects: true, // tracers, smoke and fire (needs the aircombat-effects package)
  hud: true, // status box over the sim (damage, ammunition, ...)
  traffic: true, // the sim's own traffic can be hit (and shot down)
  dots: false, // far aircraft also shown as dark specks (--dots / panel; needs package 0.4)
  hudPos: '+20+20',
  liveryTitles: false, // spawn livery-variant titles (invisible in MSFS 2024 as of 12/2026)
  growl: true,
  callouts: true,
  voice: true,
  volume: 0.7,
  signs: { pitch: -1, bank: -1 }, // SimConnect: nose up and right bank are negative
  joystick: '/dev/input/js0',
  keyboard: true,
  // X11 keycodes: 105 Right Ctrl, 62 Right Shift, 135 Menu, 110 Home, 115 End
  bind: {
    guns: { buttons: [0], keys: [105] },
    missile: { buttons: [1], keys: [62] },
    flares: { buttons: [2], keys: [135] },
    restart: { buttons: [], keys: [110] },
    end: { buttons: [], keys: [115] },
  },
  // Windows (or "input": "sim"): the same controls as SimConnect input
  // definitions, e.g. "joystick:0:button:0" or "Shift+F"
  simBind: {
    guns: ['joystick:0:button:0'],
    missile: ['joystick:0:button:1'],
    flares: ['joystick:0:button:2'],
  },
  wingmen: undefined, // number of wingmen (default: what the scenario says)
  extraEnemies: 0,
  wingmanSkill: 'veteran',
  models: {}, // e.g. { "ww2_fighter": "P-51D", "jet_fighter": "F/A-18E" }
};

const CFG_PATH = process.platform === 'win32'
  ? path.join(process.env.APPDATA || os.homedir(), 'aircombat', 'config.json')
  : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'aircombat', 'config.json');

function loadConfig() {
  let user = {};
  if (fs.existsSync(CFG_PATH)) user = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
  return { ...DEFAULTS, ...user, bind: { ...DEFAULTS.bind, ...(user.bind || {}) }, simBind: { ...DEFAULTS.simBind, ...(user.simBind || {}) }, signs: { ...DEFAULTS.signs, ...(user.signs || {}) }, portSet: user.port != null };
}

function parseArgs(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) opt[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('--') && ['skill', 'host', 'port', 'joystick', 'volume', 'toughness', 'wingmen', 'enemies', 'start-agl', 'community', 'panel-port', 'seconds', 'usercfg', 'steps', 'hold', 'model'].includes(k)) opt[k] = argv[++i];
      else opt[k] = true;
    } else pos.push(a);
  }
  return { pos, opt };
}

function usage() {
  console.log(`usage: aircombat <command> [options]

commands:
  serve                   (default) wait for the sim and take orders from the
                          aircombat toolbar panel in the sim
  list                    scenarios
  play <scenario>         start a fight around your aircraft (fly first!)
  aircraft                installed aircraft and the enemy models chosen
  calibrate               show your attitude as the sim reports it
  spawntest               park test aircraft 100 m in front of you (visibility check)
  rangetest               an enemy straight ahead, moved out 1..12 km: how far is it drawn?
  vistest                 five ways of inserting an aircraft (A-E): which one can you see?
  input                   show joystick buttons and key codes as you press them
  sounds                  play every sound effect
  lod [desktop [vr]]      show/set the sim's object level of detail (sim closed), e.g. lod 3 2
  install                 build the aircombat package (effects + toolbar panel) into Community
  repair                  the sim's repair + refuel for your aircraft, then its state
  status                  your aircraft's engines, failures, flaps, gear (why won't it fly?)
  effecttest              show the four effect objects 80 m in front of you
  selftest                run all scenarios headless (no sim)

options for play:
  --skill rookie|veteran|ace   enemy skill (default ${DEFAULTS.skill})
  --wingmen N                  N wingmen on your side (0-5, overrides the scenario)
  --enemies N                  N extra enemy fighters
  --god                        you can't be hurt
  --loop                       restart the scenario after it ends
  --passive                    lightweight traffic models for the enemies (drawn less far)
  --no-voice  --no-failures  --no-aimtone  --no-stall  --no-effects  --no-hud
  --fake (no sim, bot pilot)

config: ${CFG_PATH}`);
}

async function connectSim(cfg, opt) {
  if (opt.fake) {
    const { FakeSim } = await import('../src/fakesim.js');
    const sc = SCENARIOS[opt._scenario];
    return new FakeSim({ era: sc?.era || 'ww2', signs: cfg.signs });
  }
  const { Sim } = await import('../src/sim.js');
  const sim = new Sim({ host: cfg.host, port: Number(cfg.port), fixedPort: !!cfg.portSet, signs: cfg.signs });
  try {
    const o = await sim.connect();
    console.log(`connected to ${o.applicationName} on ${cfg.host}:${sim.port} (${sim.protocol})`);
  } catch (e) {
    console.error(`cannot reach SimConnect on ${cfg.host}:${cfg.port}: ${e.message}`);
    console.error('Is the sim running? Under Proton the dynamic port is found automatically.');
    process.exit(1);
  }
  return sim;
}

// connected sim, or an exception (no exit: the panel server keeps trying)
async function openSim(cfg, opt) {
  if (opt.fake) {
    const { FakeSim } = await import('../src/fakesim.js');
    return new FakeSim({ era: 'ww2', signs: cfg.signs });
  }
  const { Sim } = await import('../src/sim.js');
  const sim = new Sim({ host: cfg.host, port: Number(cfg.port), fixedPort: !!cfg.portSet, signs: cfg.signs, log: () => {} });
  await sim.connect();
  return sim;
}

// write the panel's choices into the user config, keeping everything else
function savePanelSettings(panel) {
  let user = {};
  try { if (fs.existsSync(CFG_PATH)) user = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')); } catch { /* broken: start over */ }
  user.panel = panel;
  fs.mkdirSync(path.dirname(CFG_PATH), { recursive: true });
  fs.writeFileSync(CFG_PATH, `${JSON.stringify(user, null, 2)}\n`);
}

async function main() {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  const cmd = pos[0] || 'serve';
  const cfg = loadConfig();
  for (const k of ['skill', 'host', 'port', 'joystick']) if (opt[k]) cfg[k] = opt[k];
  if (opt.port) cfg.portSet = true;
  if (opt.volume) cfg.volume = Number(opt.volume);
  if (opt.wingmen !== undefined) cfg.wingmen = Number(opt.wingmen);
  if (opt.enemies !== undefined) cfg.extraEnemies = Number(opt.enemies);
  if (opt.toughness) cfg.toughness = Number(opt.toughness);
  if (opt.god) cfg.god = true;
  if (opt.loop) cfg.loop = true;
  if (opt['start-agl'] != null) cfg.minAgl = Number(opt['start-agl']);
  if (opt['no-voice']) cfg.voice = false;
  if (opt['no-failures']) cfg.failures = false;
  if (opt['no-aimtone']) cfg.aimTone = false;
  if (opt['no-stall']) cfg.stallWarning = false;
  if (opt['no-effects']) cfg.effects = false;
  if (opt['no-hud']) cfg.hud = false;
  if (opt['no-traffic']) cfg.traffic = false;
  if (opt['no-dots']) cfg.dots = false;
  if (opt.dots) cfg.dots = true;
  if (opt.passive) cfg.passiveModels = true;

  if (cmd === 'help' || opt.help) return usage();

  if (cmd === 'serve') {
    const { PanelServer } = await import('../src/server.js');
    const { cacheDir } = await import('../src/platform.js');
    const logFile = path.join(cacheDir(), opt.fake ? 'serve-fake.log' : 'serve.log');
    try { fs.renameSync(logFile, logFile.replace(/\.log$/, '.prev.log')); } catch { /* first run */ }
    fs.writeFileSync(logFile, `# aircombat serve - ${new Date().toISOString()}\n`);
    const toFile = (line) => { try { fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`); } catch { /* ignore */ } };
    const log = (...a) => { const t = a.map(String).join(' '); console.log(t); toFile(t); };
    process.on('uncaughtException', (e) => { toFile(`CRASH ${e.stack}`); console.error(e); process.exit(1); });
    process.on('unhandledRejection', (e) => { toFile(`CRASH ${e?.stack || e}`); console.error(e); });
    const audio = new Audio({ volume: cfg.volume, voice: cfg.voice, enabled: !opt.mute });
    audio.start();
    const input = new Input(cfg);
    input.start();
    input.on('down', (a) => log(`[${a}]`));
    const { readFileSync } = fs;
    const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    const server = new PanelServer({
      cfg, saveCfg: opt.fake ? () => {} : savePanelSettings, makeSim: () => openSim(cfg, opt), audio, input, log, trace: toFile,
      port: Number(opt['panel-port'] || cfg.panelPort || 51780), version,
    });
    // test mode: the stand-in sim's bot pilot pulls the trigger
    if (opt.fake) input.isHeld = (a) => a === 'guns' && !!server.sim?.trigger;
    try {
      await server.run();
    } catch (e) {
      console.error(`cannot open the panel port: ${e.message} (is aircombat already running?)`);
      process.exit(1);
    }
    log(`aircombat ${version}: open the aircombat panel from the sim's toolbar (log: ${logFile})`);
    const quit = () => { log('bye'); server.close(); audio.stop(); input.stop(); setTimeout(() => process.exit(0), 300); };
    process.on('SIGINT', quit);
    process.on('SIGTERM', quit);
    if (opt.fake && opt.seconds) setTimeout(quit, Number(opt.seconds) * 1000);
    return;
  }

  if (cmd === 'list') {
    for (const [k, s] of Object.entries(SCENARIOS)) console.log(`${k.padEnd(13)} ${s.title.padEnd(18)} ${s.text}`);
    return;
  }

  if (cmd === 'selftest') {
    const { runHeadless } = await import('../tools/selftest.js');
    for (const n of Object.keys(SCENARIOS)) {
      const s = runHeadless(n, { seed: 1 });
      console.log(n.padEnd(13), s.result.padEnd(11), `t=${s.time.toFixed(0)}s kills=${s.kills} hits=${s.hitsByPlayer}/${s.hitsOnPlayer} minAGL=${s.minAgl.toFixed(0)}${s.nan ? ' NaN!' : ''}`);
    }
    return;
  }

  if (cmd === 'sounds') {
    const a = new Audio({ volume: cfg.volume });
    a.start();
    const names = Object.keys(a.sounds);
    for (const n of names) {
      console.log(n);
      a.play(n);
      await new Promise((r) => setTimeout(r, 900));
    }
    console.log('aim tone / seeker / warning');
    a.setTone('aim', { freq: 1100, gain: 0.12, pulse: 10 });
    await new Promise((r) => setTimeout(r, 1200));
    a.setTone('aim', { gain: 0 });
    a.setTone('growl', { freq: 280, gain: 0.1, wobble: 0.25 });
    await new Promise((r) => setTimeout(r, 1200));
    a.setTone('growl', { freq: 1150, gain: 0.13, wobble: 0 });
    await new Promise((r) => setTimeout(r, 1200));
    a.setTone('growl', { gain: 0 });
    a.setTone('warn', { freq: 900, warnAlt: 1.35, gain: 0.14, pulse: 8 });
    await new Promise((r) => setTimeout(r, 1500));
    a.setTone('warn', { gain: 0 });
    a.say('Bandit, four o\'clock high, two miles.', { urgent: true });
    await new Promise((r) => setTimeout(r, 2500));
    a.stop();
    return;
  }

  if (cmd === 'input') {
    const inp = new Input({ ...cfg });
    inp.on('raw', (e) => e.down && console.log(`${e.kind} ${e.n}`));
    inp.on('down', (a) => console.log(`  -> ${a}`));
    inp.start();
    console.log('press joystick buttons / keys (Ctrl+C to quit)');
    return;
  }

  if (cmd === 'repair') {
    // the sim's repair + refuel for the user aircraft, then its state
    const sim = await connectSim(cfg, opt);
    sim.repairAndRefuel();
    console.log('sent REPAIR_AND_REFUEL (the sim ignores it when its realism settings forbid it)');
    await new Promise((r) => setTimeout(r, 800));
    sim.close();
    const { spawnSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'status.js'), String(sim.port)], { stdio: 'inherit' });
    process.exit(0);
  }

  if (cmd === 'status') {
    const { spawnSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'status.js')], { stdio: 'inherit' });
    process.exit(0);
  }

  if (cmd === 'calibrate') {
    const sim = await connectSim(cfg, opt);
    console.log('Bank right and pull the nose up: bank and pitch should both read positive.');
    let t = 0;
    sim.onPlayer = (s) => {
      if (Date.now() - t < 500) return;
      t = Date.now();
      process.stdout.write(`\rpitch ${s.pitch.toFixed(1).padStart(6)}  bank ${s.bank.toFixed(1).padStart(6)}  hdg ${s.heading.toFixed(0).padStart(3)}  alt ${s.alt.toFixed(0)} m  gnd ${s.ground.toFixed(0)} m  v ${Math.hypot(...s.vel).toFixed(0)} m/s   `);
    };
    sim.startPlayerStream();
    return;
  }

  if (cmd === 'rangetest') {
    // How far does the sim draw an aircraft?  One enemy model 2 degrees above
    // your nose (wherever it points), moved out step by step; each distance
    // is announced.  Fly straight and level while it runs.
    const { LocalFrame, D2R, bodyAxes, madd } = await import('../src/math.js');
    const sim = await connectSim(cfg, opt);
    const audio = new Audio({ volume: cfg.volume, voice: cfg.voice });
    audio.start();
    const g = new Game({ sim, audio, input: new Input({}), cfg, log: () => {} });
    g.playerTitle = await sim.playerTitle();
    g.catalog = await sim.listAircraft();
    g.scenario = { era: 'ww2' };
    // --model <regex>: test another installed model (e.g. --model "BF 109")
    const m = opt.model ? g.catalog.filter((c) => new RegExp(opt.model, 'i').test(c.title)).sort((a, b) => a.title.length - b.title.length)[0]
      : g.pickModel(g.enemyModelKey('fighter'));
    if (!m) { console.error(`no installed aircraft matches ${opt.model}`); process.exit(2); }
    const steps = (opt.steps ? String(opt.steps).split(',') : ['0.2', '0.4', '0.6', '0.8', '1', '1.5', '2', '3', '5', '8', '10']).map(Number);
    const hold = Number(opt.hold || 10);
    let last = null, obj = null, dist = 0, frame = null;
    sim.onPlayer = (s) => {
      last = s;
      if (obj == null) return;
      frame = frame || new LocalFrame(s.lat, s.lon);
      const me = frame.toLocal(s.lat, s.lon, s.alt);
      const ax = bodyAxes(s.heading * D2R, s.pitch * D2R, s.bank * D2R);
      // along your nose, 2 degrees above it: in the windscreen whatever your attitude
      const p = madd(madd(me, ax.f, dist * Math.cos(2 * D2R)), ax.u, dist * Math.sin(2 * D2R));
      const q = frame.toGeo(p);
      sim.setPose(obj, { lat: q.lat, lon: q.lon, alt: q.alt, pitch: s.pitch, bank: s.bank, heading: s.heading });
    };
    sim.startPlayerStream();
    while (!last) await new Promise((r) => setTimeout(r, 100));
    console.log(`model: ${m.title}; 2 degrees above your nose, ${hold} s per step - fly straight and level`);
    dist = steps[0] * 1000;
    try {
      obj = await sim.spawn({ title: m.title, livery: m.livery, lat: last.lat, lon: last.lon, alt: last.alt + 50, heading: last.heading, kt: Math.hypot(...last.vel) / 0.514444, tail: 'RANGE' });
    } catch (e) {
      console.log(`spawn failed: ${e.message}`);
      process.exit(1);
    }
    // what the sim says about the test aircraft, each step (also in rangetest.log)
    const { cacheDir } = await import('../src/platform.js');
    const logFile = path.join(cacheDir(), 'rangetest.log');
    fs.writeFileSync(logFile, `# rangetest ${m.title} [${m.livery || ''}] - ${new Date().toISOString()}\n`);
    const note = (t) => { console.log(t); fs.appendFileSync(logFile, `${t}\n`); };
    const report = async (km) => {
      const list = await sim.scanTraffic(Math.max(3000, km * 1000 + 2000));
      const me = list.find((t) => t.isUser), it = list.find((t) => t.id === obj);
      if (!me || !it) { note(`${km} km: test aircraft not reported by the sim`); return; }
      const fr = new LocalFrame(me.lat, me.lon);
      const r = fr.toLocal(it.lat, it.lon, it.alt);
      const d = Math.hypot(r[0], r[1], r[2] - me.alt);
      note(`${km} km: real distance ${d.toFixed(0)} m; you ${me.agl.toFixed(0)} m above ground, it ${it.agl.toFixed(0)} m above ground, on ground ${it.onGround ? 'YES' : 'no'}`);
    };
    for (const km of steps) {
      dist = km * 1000;
      console.log(`${km} km`);
      audio.say(km < 1 ? `${Math.round(km * 1000)} meters.` : `${km} kilometers.`, { urgent: true });
      await new Promise((r) => setTimeout(r, Math.min(3000, hold * 500)));
      try { await report(km); } catch (e) { note(`${km} km: ${e.message}`); }
      await new Promise((r) => setTimeout(r, Math.max(0, hold * 1000 - Math.min(3000, hold * 500))));
    }
    const o = obj;
    obj = null;
    sim.remove(o);
    await new Promise((r) => setTimeout(r, 800));
    audio.stop();
    sim.close();
    setTimeout(() => process.exit(0), 300);
    return;
  }

  if (cmd === 'spawntest') {
    // Visibility check: park one model after another 100 m in front of you,
    // flying formation with you, 15 s each.
    const { LocalFrame, bodyAxes, D2R, madd } = await import('../src/math.js');
    const sim = await connectSim(cfg, opt);
    const audio = new Audio({ volume: cfg.volume, voice: cfg.voice });
    audio.start();
    const g = new Game({ sim, audio, input: new Input({}), cfg, log: () => {} });
    g.playerTitle = await sim.playerTitle();
    g.catalog = await sim.listAircraft();
    g.scenario = { era: 'ww2' };
    const cat = g.catalog;
    const find = (re) => cat.find((c) => re.test(c.title));
    const tests = [
      ['your own type', g.friendModel()],
      ['enemy fighter', g.pickModel(g.enemyModelKey('fighter'))],
      ['non-passive model', find(/^P51-D Mustang Asobo Reno$/) || find(/^North American T-6 Texan Reno$/)],
    ].filter(([, m]) => m);
    let last = null, obj = null, frame = null;
    sim.onPlayer = (s) => {
      last = s;
      if (obj == null) return;
      frame = frame || new LocalFrame(s.lat, s.lon);
      const ax = bodyAxes(s.heading * D2R, s.pitch * D2R, s.bank * D2R);
      const p = madd(madd(frame.toLocal(s.lat, s.lon, s.alt), ax.f, 100), ax.u, 8);
      const q = frame.toGeo(p);
      sim.setPose(obj, { lat: q.lat, lon: q.lon, alt: q.alt, pitch: s.pitch, bank: s.bank, heading: s.heading });
    };
    sim.startPlayerStream();
    while (!last) await new Promise((r) => setTimeout(r, 100));
    for (const [what, m] of tests) {
      console.log(`${what}: ${m.title} - 100 m straight ahead for 15 s`);
      audio.say(`Look ahead. ${what}.`, { urgent: true });
      try {
        obj = await sim.spawn({ title: m.title, livery: m.livery, lat: last.lat, lon: last.lon, alt: last.alt + 30, heading: last.heading, kt: Math.hypot(...last.vel) / 0.514444, tail: 'TEST' });
      } catch (e) {
        console.log(`  spawn failed: ${e.message}`);
        continue;
      }
      await new Promise((r) => setTimeout(r, 15000));
      const o = obj;
      obj = null;
      sim.remove(o);
      await new Promise((r) => setTimeout(r, 1500));
    }
    audio.stop();
    sim.close();
    setTimeout(() => process.exit(0), 300);
    return;
  }

  if (cmd === 'lod') {
    // object level of detail (how far away objects, aircraft included, are
    // drawn in detail) beyond the menu maximum of 2: aircombat lod 3 [vr]
    const { findUserCfg, readLod, applyLod, simRunning } = await import('../src/platform.js');
    const file = opt.usercfg || findUserCfg();
    if (!file) { console.error('UserCfg.opt not found; pass --usercfg=...'); process.exit(1); }
    const show = (l) => console.log(`objects LoD: desktop ${l.desktop}, VR ${l.vr}`);
    show(readLod(fs.readFileSync(file, 'utf8')));
    const desk = Number(pos[1]), vr = pos[2] != null ? Number(pos[2]) : null;
    if (!Number.isFinite(desk)) return;
    if (simRunning() && !opt.force) { console.error('the sim is running and would overwrite this on exit; close it first (or --force)'); process.exit(1); }
    show(applyLod({ desktop: desk, vr }, file));
    console.log(`backup: ${file}.aircombat-bak`);
    return;
  }

  if (cmd === 'install' || cmd === 'install-effects') {
    // build the package (effects + toolbar panel) and put it into Community
    const { fileURLToPath } = await import('node:url');
    const prebuiltPkg = fs.existsSync(new URL('../sim-package/aircombat', import.meta.url));
    const { build, PANEL_BUILT: panelInSource } = prebuiltPkg ? { build: null, PANEL_BUILT: false } : await import('../tools/build-effects.js');
    const PANEL_BUILT = prebuiltPkg ? fs.existsSync(new URL('../sim-package/aircombat/InGamePanels', import.meta.url)) : panelInSource;
    const { communityDir, simRunning } = await import('../src/platform.js');
    const community = opt.community || communityDir();
    if (!community) {
      console.error('Community folder not found; pass --community=/path/to/Packages/Community');
      process.exit(1);
    }
    if (simRunning() && !opt.force) {
      console.error('the sim is running: replacing the package now breaks the loaded one (UNRECOGNIZED_ID). Close the sim first (or --force).');
      process.exit(1);
    }
    // a release ships the package ready-made (no ImageMagick needed)
    const prebuilt = new URL('../sim-package/aircombat', import.meta.url);
    const pkg = fs.existsSync(prebuilt) ? fileURLToPath(prebuilt) : build();
    fs.rmSync(path.join(community, 'aircombat-effects'), { recursive: true, force: true }); // the old name
    const dest = path.join(community, 'aircombat');
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(pkg, dest, { recursive: true });
    console.log(`installed ${dest}`);
    if (!PANEL_BUILT) console.log('note: the toolbar panel definition is not built yet (panel/README.md), so there is no toolbar button yet.');
    console.log('Start the sim to load it.');
    return;
  }

  if (cmd === 'effecttest') {
    // the four effect objects in a row 80 m in front of you, 15 s
    const { LocalFrame, bodyAxes, D2R, madd } = await import('../src/math.js');
    const { EFFECT_TITLES } = await import('../src/effects.js');
    // copy all terminal output (including SimConnect exceptions) to a log file
    const logDir = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'aircombat');
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, 'effecttest.log');
    fs.writeFileSync(logFile, `# aircombat effecttest - ${new Date().toISOString()}\n`);
    for (const k of ['log', 'error', 'warn']) {
      const orig = console[k].bind(console);
      console[k] = (...a) => { orig(...a); try { fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${a.map(String).join(' ')}\n`); } catch { /* ignore */ } };
    }
    console.log(`log file: ${logFile}`);
    const sim = await connectSim(cfg, opt);
    const audio = new Audio({ volume: cfg.volume, voice: cfg.voice });
    audio.start();
    let last = null;
    const objs = [];
    sim.onPlayer = (s) => {
      last = s;
      const fr = new LocalFrame(s.lat, s.lon);
      const ax = bodyAxes(s.heading * D2R, s.pitch * D2R, s.bank * D2R);
      objs.forEach((o, i) => {
        const q = fr.toGeo(madd(madd(madd([0, 0, s.alt], ax.f, 80), ax.r, (i - 2) * 12), ax.u, 4));
        sim.setPose(o, { lat: q.lat, lon: q.lon, alt: q.alt, pitch: s.pitch, bank: 0, heading: s.heading });
      });
    };
    sim.startPlayerStream();
    while (!last) await new Promise((r) => setTimeout(r, 100));
    for (const [kind, title] of Object.entries(EFFECT_TITLES)) {
      try {
        objs.push(await sim.spawnObject({ title, lat: last.lat, lon: last.lon, alt: last.alt - 500 }));
        console.log(`${kind}: object ${objs.at(-1)}`);
      } catch (e) {
        console.log(`${kind}: spawn failed (${e.message}) - package installed and sim restarted?`);
      }
    }
    console.log('left to right: tracer, light smoke, dark smoke, fire, spotting dot - 80 m ahead for 15 s');
    audio.say('Look ahead. Tracer, light smoke, dark smoke, fire, dot.', { urgent: true });
    await new Promise((r) => setTimeout(r, 15000));
    const gone = objs.splice(0);
    for (const o of gone) sim.remove(o);
    await new Promise((r) => setTimeout(r, 500));
    audio.stop();
    sim.close();
    setTimeout(() => process.exit(0), 300);
    return;
  }

  if (cmd === 'vistest') {
    // Which way of putting an aircraft into the sim makes it visible?
    // Variants A-E, 12 s each, announced by voice and in the terminal.
    const { LocalFrame, bodyAxes, D2R, madd } = await import('../src/math.js');
    const sim = await connectSim(cfg, opt);
    const audio = new Audio({ volume: cfg.volume, voice: cfg.voice });
    audio.start();
    const cat = await sim.listAircraft();
    const pass = cat.find((c) => c.title === 'P51-D Mustang Asobo Reno Passive') || cat.find((c) => /Passive/.test(c.title));
    const full = cat.find((c) => c.title === 'P51-D Mustang Asobo Reno' && c.livery) || cat.find((c) => c.livery);
    const variants = [
      ['A', 'sim flies it itself, nothing frozen', pass, { freeze: false }, 'none', 250],
      ['B', 'frozen, standing still', pass, { freeze: true }, 'none', 400],
      ['C', 'frozen and moved by us (the combat method)', pass, { freeze: true }, 'follow', 120],
      ['D', 'old spawn function, frozen and moved', pass, { freeze: true, legacy: true }, 'follow', 120],
      ['E', 'full model with livery, frozen and moved', full, { freeze: true }, 'follow', 120],
    ];
    let last = null, cur = null, frame = null;
    sim.onPlayer = (s) => {
      last = s;
      if (!cur || cur.mode !== 'follow') return;
      frame = frame || new LocalFrame(s.lat, s.lon);
      const ax = bodyAxes(s.heading * D2R, s.pitch * D2R, s.bank * D2R);
      const p = madd(madd(frame.toLocal(s.lat, s.lon, s.alt), ax.f, cur.dist), ax.u, 6);
      const q = frame.toGeo(p);
      sim.setPose(cur.obj, { lat: q.lat, lon: q.lon, alt: q.alt, pitch: s.pitch, bank: s.bank, heading: s.heading });
    };
    sim.startPlayerStream();
    while (!last) await new Promise((r) => setTimeout(r, 100));
    for (const [letter, what, m, sp, mode, dist] of variants) {
      if (!m) { console.log(`${letter}: no model`); continue; }
      const fr = new LocalFrame(last.lat, last.lon);
      const ax = bodyAxes(last.heading * D2R, 0, 0);
      const q = fr.toGeo(madd(madd(fr.toLocal(last.lat, last.lon, last.alt), ax.f, dist), [0, 0, 1], 6));
      console.log(`${letter}: ${what} - ${m.title}${m.livery ? ` [${m.livery}]` : ''}, ${dist} m ahead`);
      audio.say(`Test ${letter}. Look ahead.`, { urgent: true });
      try {
        const obj = await sim.spawn({ title: m.title, livery: m.livery, lat: q.lat, lon: q.lon, alt: q.alt, heading: last.heading, kt: Math.hypot(...last.vel) / 0.514444, tail: `TEST${letter}`, ...sp });
        cur = { obj, mode, dist };
        frame = null;
        console.log(`   object ${obj}`);
      } catch (e) {
        console.log(`   spawn failed: ${e.message}`);
        continue;
      }
      await new Promise((r) => setTimeout(r, 12000));
      const o = cur.obj;
      cur = null;
      sim.remove(o);
      await new Promise((r) => setTimeout(r, 2000));
    }
    audio.say('Test finished.', { urgent: true });
    await new Promise((r) => setTimeout(r, 1500));
    audio.stop();
    sim.close();
    setTimeout(() => process.exit(0), 300);
    return;
  }

  if (cmd === 'aircraft') {
    const sim = await connectSim(cfg, opt);
    const g = new Game({ sim, audio: new Audio({ enabled: false }), input: new Input({}), cfg, log: () => {} });
    g.playerTitle = await sim.playerTitle();
    g.catalog = await sim.listAircraft();
    const titles = [...new Set(g.catalog.map((c) => c.title))].sort();
    for (const t of titles) {
      const tag = Object.entries(MODEL_PATTERNS).filter(([, re]) => re.test(t)).map(([k]) => k);
      console.log(`${tag.length ? `[${tag.join(',')}]`.padEnd(14) : ''.padEnd(14)} ${t}`);
    }
    console.log(`\nyour aircraft: ${g.playerTitle} (${g.isAxis() ? 'Axis: enemies are Allied' : 'enemies are Axis'})`);
    const pg = g.playerGun();
    if (pg) console.log(`your guns in WW2 scenarios: ${pg.label}`);
    for (const k of Object.keys(MODEL_PATTERNS)) console.log(`${k.padEnd(15)} ${g.pickModel(k).title}`);
    sim.close();
    return;
  }

  if (cmd === 'play') {
    const name = pos[1];
    if (!SCENARIOS[name]) {
      console.error(`unknown scenario "${name ?? ''}"; try: aircombat list`);
      process.exit(2);
    }
    opt._scenario = name;
    const sim = await connectSim(cfg, opt);
    const audio = new Audio({ volume: cfg.volume, voice: cfg.voice, enabled: !opt.mute });
    audio.start();
    const input = new Input(cfg);
    input.start();
    input.attachSim(sim);
    // show every recognised control once per press, so a wrong binding is obvious
    input.on('down', (a) => log(`[${a}]`));
    input.on('raw', (e) => toFile(`raw ${e.kind} ${e.n} ${e.down ? 'down' : 'up'}`));
    let unbound = 0;
    input.on('raw', (e) => {
      if (!e.down || e.kind !== 'button') return;
      const known = Object.values(cfg.bind).some((b) => (b.buttons || []).includes(e.n));
      if (!known && unbound++ < 20) log(`(joystick button ${e.n} has no aircombat binding)`);
    });
    if (opt.fake) input.isHeld = (a) => a === 'guns' && sim.trigger;
    const tty = process.stdout.isTTY;
    const status = (line) => { if (tty) process.stdout.write(`\r\x1b[K${line.slice(0, process.stdout.columns - 1)}`); };
    // everything also goes to a log file, for looking at a fight afterwards
    const logDir = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'aircombat');
    fs.mkdirSync(logDir, { recursive: true });
    // test runs without the sim get their own file, so they never touch a real fight's log
    const logName = opt.fake ? 'play-fake' : 'play';
    const logFile = path.join(logDir, `${logName}.log`);
    try { fs.renameSync(logFile, path.join(logDir, `${logName}.prev.log`)); } catch { /* first run */ }
    fs.writeFileSync(logFile, `# aircombat play ${process.argv.slice(3).join(' ')} - ${new Date().toISOString()}\n`);
    const toFile = (line) => { try { fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`); } catch { /* ignore */ } };
    const log = (...a) => {
      if (tty) process.stdout.write('\r\x1b[K');
      console.log(...a);
      toFile(a.map(String).join(' '));
    };
    process.on('uncaughtException', (e) => { toFile(`CRASH ${e.stack}`); console.error(e); process.exit(1); });
    process.on('unhandledRejection', (e) => { toFile(`CRASH ${e?.stack || e}`); console.error(e); });
    // status box over the sim
    let hud = null, hudProc = null;
    if (cfg.hud && process.env.DISPLAY) {
      const { spawn } = await import('node:child_process');
      const { fileURLToPath } = await import('node:url');
      const hudPy = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'hud.py');
      hudProc = spawn('python3', [hudPy, cfg.hudPos], { stdio: ['pipe', 'ignore', 'inherit'] });
      hudProc.on('error', () => { hudProc = null; });
      hudProc.stdin.on('error', () => { hudProc = null; });
      hud = (state) => { if (hudProc) hudProc.stdin.write(`${JSON.stringify(state)}\n`); };
    }
    const game = new Game({ sim, audio, input, cfg, log, status, trace: toFile, hud });
    let quitting = false;
    const quit = (code = 0) => {
      if (quitting) return;
      quitting = true;
      log('cleaning up');
      game.stop();
      sim.cleanup?.();
      setTimeout(() => { audio.stop(); input.stop(); hudProc?.stdin.end(); sim.close(); process.exit(code); }, 300);
    };
    process.on('SIGINT', () => quit(0));
    process.on('SIGTERM', () => quit(0));
    sim.onStop = () => { log('flight ended'); quit(0); };
    log(`log file: ${logFile}`);
    await game.init();
    await game.start(name);
    if (opt.fake && opt.seconds) setTimeout(() => quit(0), Number(opt.seconds) * 1000);
    return;
  }

  usage();
  process.exit(2);
}

main().catch((e) => {
  console.error(e.stack || e.message);
  process.exit(1);
});
