// The link between the in-sim aircombat panel (toolbar button) and the
// fight: a WebSocket server on localhost.  It keeps (re)connecting to the
// sim, runs a Game per sim connection and does what the panel asks: pick a
// scenario, set the counts and options, start and stop, and schedule an
// object LoD beyond the sim's menu (written to UserCfg.opt once the sim has
// closed, because the sim rewrites that file on exit).
//
// Messages, all JSON:
//   panel -> server  {type:'hello'} | {type:'set', settings} | {type:'start'}
//                    | {type:'stop'} | {type:'lod', desktop, vr}
//   server -> panel  {type:'info', ...}  scenarios, settings, LoD, version
//                    {type:'state', ...} connection, phase and the status box

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Game } from './game.js';
import { SCENARIOS, MAX_PER_SIDE } from './scenarios.js';
import { findUserCfg, readLod, applyLod, simRunning } from './platform.js';

export const PANEL_PORT = 51780;
const PANEL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'panel', 'html_ui');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

// A page that shows the panel in a normal browser: http://127.0.0.1:51780/
// (?hold=ms keeps the page loading that long, for headless screenshots that
// should show live data)
function previewPage(hold) {
  const frag = fs.readFileSync(path.join(PANEL_DIR, 'InGamePanels/Aircombat/AircombatPanel.html'), 'utf8')
    .replace('./AircombatPanel.css', '/panel/InGamePanels/Aircombat/AircombatPanel.css')
    .replace('src="AircombatPanel.js"', 'src="/panel/InGamePanels/Aircombat/AircombatPanel.js"');
  return `<!doctype html><html><head><meta charset="utf-8"><title>aircombat panel preview</title>
<style>body{background:#4a5568;margin:0;font-family:Roboto,Arial,sans-serif}.frame{width:380px;height:860px;margin:16px}</style></head>
<body><div class="frame"><aircombat-panel></aircombat-panel></div>
${frag}
${hold ? `<img src="/hold?ms=${hold}" style="display:none">` : ''}
</body></html>`;
}

function serveStatic(req, res) {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  const query = new URLSearchParams((req.url || '').split('?')[1] || '');
  if (url === '/' || url === '/preview') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(previewPage(Math.min(10000, Number(query.get('hold')) || 0)));
    return;
  }
  if (url === '/hold') {
    setTimeout(() => { res.writeHead(204); res.end(); }, Math.min(10000, Number(query.get('ms')) || 0));
    return;
  }
  if (url.startsWith('/panel/')) {
    const f = path.normalize(path.join(PANEL_DIR, url.slice(7)));
    if (f.startsWith(PANEL_DIR) && fs.existsSync(f) && fs.statSync(f).isFile()) {
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
      res.end(fs.readFileSync(f));
      return;
    }
  }
  res.writeHead(404);
  res.end();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// what the panel may change, with limits
export const PANEL_SETTINGS = {
  scenario: { type: 'scenario' },
  side: { type: 'int', min: 1, max: MAX_PER_SIDE }, // you + wingmen
  enemies: { type: 'int', min: 1, max: MAX_PER_SIDE },
  skill: { type: 'enum', values: ['rookie', 'veteran', 'ace'] },
  traffic: { type: 'bool' },
  dots: { type: 'bool' },
  effects: { type: 'bool' },
  god: { type: 'bool' },
};

export function cleanSettings(input, base = {}) {
  const out = { ...base };
  for (const [k, def] of Object.entries(PANEL_SETTINGS)) {
    if (!(k in (input || {}))) continue;
    const v = input[k];
    if (def.type === 'int') {
      const n = Math.round(Number(v));
      if (Number.isFinite(n)) out[k] = Math.max(def.min, Math.min(def.max, n));
    } else if (def.type === 'bool') out[k] = !!v;
    else if (def.type === 'enum' && def.values.includes(v)) out[k] = v;
    else if (def.type === 'scenario' && SCENARIOS[v]) out[k] = v;
  }
  return out;
}

// Scenario defaults for the counts
export function scenarioCounts(name) {
  const sc = SCENARIOS[name];
  return { side: 1 + (sc?.friends ?? 0), enemies: (sc?.enemies.length ?? 1) + (sc?.extra ?? 0) };
}

export class PanelServer {
  /**
   * @param {object} o
   * @param {object} o.cfg      aircombat config (changed in place by the panel)
   * @param {Function} o.saveCfg persist the panel settings
   * @param {Function} o.makeSim async () => connected sim (throws if none)
   * @param {object} o.audio, o.input, o.log, o.trace
   */
  constructor({ cfg, saveCfg = () => {}, makeSim, audio, input, log = console.log, trace = () => {}, port = PANEL_PORT, version = '' }) {
    Object.assign(this, { cfg, saveCfg, makeSim, audio, input, log, trace, port, version });
    this.sim = null;
    this.game = null;
    this.hud = {};
    this.clients = new Set();
    const name = cfg.panel?.scenario && SCENARIOS[cfg.panel.scenario] ? cfg.panel.scenario : 'ww2-3v3';
    this.settings = cleanSettings(cfg.panel || {}, { scenario: name, ...scenarioCounts(name), skill: cfg.skill, traffic: cfg.traffic !== false, dots: cfg.dots !== false, effects: cfg.effects !== false, god: !!cfg.god });
    this.pendingLod = null;
    this.stopped = false;
  }

  async run() {
    this.http = http.createServer(serveStatic);
    this.wss = new WebSocketServer({ server: this.http });
    await new Promise((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(this.port, '127.0.0.1', resolve);
    });
    this.log(`panel server on ws://127.0.0.1:${this.port}`);
    this.wss.on('connection', (ws) => {
      this.clients.add(ws);
      ws.on('close', () => this.clients.delete(ws));
      ws.on('message', (data) => { try { this.onMessage(ws, JSON.parse(String(data))); } catch (e) { this.log(`panel message: ${e.message}`); } });
      this.send(ws, this.info());
      this.send(ws, this.state());
    });
    this.tick = setInterval(() => this.broadcast(this.state()), 500);
    this.connectLoop();
  }

  close() {
    this.stopped = true;
    clearInterval(this.tick);
    this.game?.dispose();
    this.sim?.cleanup?.();
    this.sim?.close();
    for (const ws of this.clients) ws.close();
    this.wss?.close();
    this.http?.close();
  }

  async connectLoop() {
    let said = false;
    while (!this.stopped) {
      if (this.sim) { await sleep(1000); continue; }
      try {
        const sim = await this.makeSim();
        await this.attach(sim);
        said = false;
      } catch (e) {
        if (!said) { this.log(`waiting for the sim (${e.message})`); said = true; }
        await sleep(5000);
      }
    }
  }

  async attach(sim) {
    this.sim = sim;
    this.hud = {};
    const game = new Game({
      sim, audio: this.audio, input: this.input, cfg: this.cfg, log: this.log, trace: this.trace,
      hud: (st) => { this.hud = st; },
    });
    this.game = game;
    sim.onFlightEnd = () => { this.log('flight ended'); game.stop(); this.hud = {}; };
    sim.onQuit = () => this.detach();
    this.input.attachSim?.(sim);
    await game.init();
    this.log(`connected to the sim; aircraft: ${game.playerTitle || '?'}`);
    this.broadcast(this.info());
  }

  detach() {
    if (!this.sim) return;
    this.log('sim gone');
    try { this.game?.dispose(); } catch { /* ignore */ }
    try { this.sim.close(); } catch { /* ignore */ }
    this.sim = null;
    this.game = null;
    this.hud = {};
    this.broadcast(this.state());
    if (this.pendingLod) this.applyLodWhenClosed();
  }

  // The sim writes UserCfg.opt when it exits: wait until it is gone.
  async applyLodWhenClosed() {
    for (let i = 0; i < 120 && simRunning(); i++) await sleep(1000);
    if (simRunning() || !this.pendingLod) return;
    await sleep(2000);
    try {
      const now = applyLod(this.pendingLod);
      this.log(`object LoD set: desktop ${now.desktop}, VR ${now.vr}`);
      this.pendingLod = null;
    } catch (e) {
      this.log(`could not set the LoD: ${e.message}`);
    }
    this.broadcast(this.info());
  }

  lod() {
    const f = findUserCfg();
    let current = null;
    try { if (f) current = readLod(fs.readFileSync(f, 'utf8')); } catch { /* unreadable */ }
    return { current, pending: this.pendingLod };
  }

  info() {
    return {
      type: 'info',
      version: this.version,
      maxPerSide: MAX_PER_SIDE,
      scenarios: Object.entries(SCENARIOS).map(([id, s]) => ({ id, era: s.era, title: s.title, text: s.text, ...scenarioCounts(id) })),
      settings: this.settings,
      lod: this.lod(),
      aircraft: this.game?.playerTitle || null,
    };
  }

  state() {
    return {
      type: 'state',
      connected: !!this.sim,
      phase: this.game?.phase || 'idle',
      scenario: this.game?.scenarioName || null,
      ...this.hud,
    };
  }

  send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
  broadcast(msg) { for (const ws of this.clients) this.send(ws, msg); }

  // panel settings -> the config the Game reads
  applySettings() {
    const s = this.settings, c = this.cfg;
    c.wingmen = s.side - 1;
    c.enemyCount = s.enemies;
    c.skill = s.skill;
    c.traffic = s.traffic;
    c.dots = s.dots;
    c.effects = s.effects;
    c.god = s.god;
    c.panel = { ...s };
    this.saveCfg(c.panel);
  }

  onMessage(ws, m) {
    switch (m.type) {
      case 'hello':
        this.send(ws, this.info());
        break;
      case 'set': {
        const before = this.settings.scenario;
        this.settings = cleanSettings(m.settings, this.settings);
        // a new scenario brings its own counts unless the panel sent counts too
        if (this.settings.scenario !== before && !('side' in m.settings) && !('enemies' in m.settings)) Object.assign(this.settings, scenarioCounts(this.settings.scenario));
        this.applySettings();
        this.broadcast(this.info());
        break;
      }
      case 'start':
        if (!this.game) { this.send(ws, { type: 'error', text: 'The sim is not connected yet.' }); break; }
        this.applySettings();
        this.log(`panel: start ${this.settings.scenario} (${this.settings.side} vs ${this.settings.enemies}, ${this.settings.skill})`);
        this.game.start(this.settings.scenario).catch((e) => this.log(`start failed: ${e.message}`));
        break;
      case 'stop':
        this.log('panel: stop');
        this.game?.stop();
        this.hud = {};
        this.broadcast(this.state());
        break;
      case 'lod': {
        const v = (x) => (x == null ? null : Math.max(0.5, Math.min(10, Number(x))));
        const cur = this.lod().current || {};
        this.pendingLod = { desktop: v(m.desktop) ?? cur.desktop, vr: v(m.vr) ?? cur.vr };
        this.log(`panel: object LoD ${this.pendingLod.desktop} / VR ${this.pendingLod.vr} scheduled for the next sim start`);
        if (!this.sim && !simRunning()) this.applyLodWhenClosed();
        this.broadcast(this.info());
        break;
      }
      default:
        break;
    }
  }
}
