// SimConnect side: player state in, enemy aircraft out.
//
// Enemies are ordinary AI aircraft (any model installed in the sim), frozen
// so the sim's own AI pilot stays out of it, and moved every sim frame to
// where our flight model says they are.

import { execFileSync } from 'node:child_process';
import simconnect from 'node-simconnect';

const {
  open, Protocol, SimConnectDataType, SimConnectPeriod, SimConnectConstants,
  InitPosition, RawBuffer, EventFlag, SimObjectType, TextType, DataRequestFlag,
} = simconnect;

const DEF = { PLAYER: 1, TITLE: 2, POSE: 3, GROUND: 4, RUNWAY: 5, TRAFFIC: 6 };
const REQ = { PLAYER: 1, TITLE: 2, ENUM: 3, RUNWAY: 4, SPAWN: 1000, GROUND: 5000, TRAFFIC: 200, WATCH: 200000 };
const TRAFFIC_VARS = [
  ['PLANE LATITUDE', 'degrees'], ['PLANE LONGITUDE', 'degrees'], ['PLANE ALTITUDE', 'meters'],
  ['PLANE PITCH DEGREES', 'degrees'], ['PLANE BANK DEGREES', 'degrees'], ['PLANE HEADING DEGREES TRUE', 'degrees'],
  ['VELOCITY WORLD X', 'meters per second'], ['VELOCITY WORLD Y', 'meters per second'], ['VELOCITY WORLD Z', 'meters per second'],
  ['PLANE ALT ABOVE GROUND', 'meters'], ['SIM ON GROUND', 'bool'], ['IS USER SIM', 'bool'], ['WING SPAN', 'meters'],
];
const USER = SimConnectConstants.OBJECT_ID_USER;
const PRIORITY_HIGHEST = 1;

const EVENTS = [
  'FREEZE_LATITUDE_LONGITUDE_SET', 'FREEZE_ALTITUDE_SET', 'FREEZE_ATTITUDE_SET',
  'GEAR_UP', 'SMOKE_ON', 'SMOKE_OFF', 'ENGINE_AUTO_START',
  'TOGGLE_ENGINE1_FAILURE', 'TOGGLE_ENGINE2_FAILURE', 'TOGGLE_ENGINE3_FAILURE', 'TOGGLE_ENGINE4_FAILURE',
  'TOGGLE_ELECTRICAL_FAILURE', 'TOGGLE_HYDRAULIC_FAILURE', 'TOGGLE_PITOT_BLOCKAGE', 'TOGGLE_VACUUM_FAILURE',
  'REPAIR_AND_REFUEL',
];
const SYS = { PAUSE: 900, SIMSTOP: 901, SIMSTART: 902 };

// Loopback TCP ports wineserver listens on (the sim's dynamic SimConnect
// ports live there); loopback first.
export function wineServerPorts() {
  if (process.platform !== 'linux') return [];
  let out = '';
  try {
    out = execFileSync('ss', ['-ltnpH'], { encoding: 'utf8' });
  } catch {
    return [];
  }
  const local = [], other = [];
  for (const line of out.split('\n')) {
    if (!line.includes('"wineserver"')) continue;
    const m = line.match(/\s(127\.0\.0\.1|0\.0\.0\.0):(\d+)\s/);
    if (!m) continue;
    (m[1] === '127.0.0.1' ? local : other).push(Number(m[2]));
  }
  return [...local, ...other];
}

export class Sim {
  constructor({ host = '127.0.0.1', port = 500, fixedPort = false, signs = { pitch: -1, bank: -1 }, log = console.log } = {}) {
    this.host = host;
    this.port = port;
    this.fixedPort = fixedPort; // only this port (no Windows auto-discovery)
    this.signs = signs;
    this.log = log;
    this.h = null;
    this.ev = {};
    this.spawnWait = new Map();
    this.groundReq = new Map();
    this.nextSpawn = REQ.SPAWN;
    this.sent = new Map();
    this.paused = false;
    this.failures = new Set();
    this.onPlayer = () => {};
    this.onStop = () => {};
    this.objects = new Set();
  }

  async openAt(port) {
    const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));
    // SunRise (MSFS 2024) is needed for liveries/enumeration; fall back for MSFS 2020
    for (const [name, proto] of [['SunRise', Protocol.SunRise], ['KittyHawk', Protocol.KittyHawk]]) {
      try {
        const res = await Promise.race([open('aircombat', proto, { remote: { host: this.host, port } }), timeout(2500)]);
        this.protocol = name;
        return res;
      } catch (e) {
        if (/ECONNREFUSED|timeout/.test(e.message)) throw e;
      }
    }
    throw new Error('protocol not accepted');
  }

  // Windows: let node-simconnect find the sim itself (named pipe or the
  // port the sim puts into the registry).
  async openAuto() {
    const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));
    for (const [name, proto] of [['SunRise', Protocol.SunRise], ['KittyHawk', Protocol.KittyHawk]]) {
      try {
        const res = await Promise.race([open('aircombat', proto), timeout(4000)]);
        this.protocol = name;
        return res;
      } catch (e) {
        if (/timeout|ENOENT|ECONNREFUSED|Could not find/.test(e.message)) throw e;
      }
    }
    throw new Error('protocol not accepted');
  }

  async connect() {
    let res, lastErr;
    if (process.platform === 'win32' && !this.fixedPort) {
      try {
        res = await this.openAuto();
        this.port = 'auto';
      } catch (e) { lastErr = e; }
    }
    // Under Wine the sim cannot bind the static port 500 (< 1024), but it
    // also opens dynamic ports: find those on the wineserver and try them.
    const ports = res ? [] : [this.port, ...wineServerPorts().filter((p) => p !== this.port)];
    for (const port of ports) {
      try {
        res = await this.openAt(port);
        this.port = port;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!res) throw lastErr || new Error('no SimConnect port found');
    const { recvOpen, handle } = res;
    this.h = handle;
    this.simName = recvOpen.applicationName;
    const h = handle;

    const P = [
      ['PLANE LATITUDE', 'degrees'], ['PLANE LONGITUDE', 'degrees'], ['PLANE ALTITUDE', 'meters'],
      ['PLANE PITCH DEGREES', 'degrees'], ['PLANE BANK DEGREES', 'degrees'], ['PLANE HEADING DEGREES TRUE', 'degrees'],
      ['VELOCITY WORLD X', 'meters per second'], ['VELOCITY WORLD Y', 'meters per second'], ['VELOCITY WORLD Z', 'meters per second'],
      ['GROUND ALTITUDE', 'meters'], ['SIM ON GROUND', 'bool'], ['NUMBER OF ENGINES', 'number'], ['SIMULATION RATE', 'number'],
      ['INCIDENCE ALPHA', 'degrees'], ['STALL ALPHA', 'degrees'], ['STALL WARNING', 'bool'], ['AIRSPEED INDICATED', 'knots'],
      ['DESIGN SPEED VS1', 'knots'],
    ];
    for (const [n, u] of P) h.addToDataDefinition(DEF.PLAYER, n, u, SimConnectDataType.FLOAT64);
    h.addToDataDefinition(DEF.TITLE, 'TITLE', null, SimConnectDataType.STRING256);
    for (const [n, u] of P.slice(0, 6)) h.addToDataDefinition(DEF.POSE, n, u, SimConnectDataType.FLOAT64);
    h.addToDataDefinition(DEF.GROUND, 'GROUND ALTITUDE', 'meters', SimConnectDataType.FLOAT64);
    // own definition, so an unknown variable cannot break the main stream
    h.addToDataDefinition(DEF.RUNWAY, 'ON ANY RUNWAY', 'bool', SimConnectDataType.FLOAT64);
    // other aircraft in the sim (its own traffic), polled by scanTraffic()
    h.addToDataDefinition(DEF.TRAFFIC, 'TITLE', null, SimConnectDataType.STRING256);
    for (const [n, u] of TRAFFIC_VARS) h.addToDataDefinition(DEF.TRAFFIC, n, u, SimConnectDataType.FLOAT64);
    h.on('simObjectDataByType', (r) => {
      const scan = this.scans?.get(r.requestID);
      if (!scan) return;
      const d = r.data;
      const title = d.readString256();
      const v = Array.from({ length: TRAFFIC_VARS.length }, () => d.readFloat64());
      scan.list.push({
        id: r.objectID, title, lat: v[0], lon: v[1], alt: v[2],
        pitch: v[3] * this.signs.pitch, bank: v[4] * this.signs.bank, heading: v[5],
        vel: [v[6], v[8], v[7]], agl: v[9], onGround: v[10] > 0.5, isUser: v[11] > 0.5, span: v[12],
      });
      if (r.entryNumber >= r.outOf) scan.done();
    });

    EVENTS.forEach((name, i) => {
      this.ev[name] = 100 + i;
      h.mapClientEventToSimEvent(100 + i, name);
    });
    h.subscribeToSystemEvent(SYS.PAUSE, 'Pause');
    h.subscribeToSystemEvent(SYS.SIMSTOP, 'SimStop');
    h.subscribeToSystemEvent(SYS.SIMSTART, 'SimStart');

    h.on('event', (e) => {
      const inp = this.inputEvents?.get(e.clientEventId);
      if (inp) { this.inputCb?.(inp[0], inp[1], inp[2]); return; }
      if (e.clientEventId === SYS.PAUSE) this.paused = e.data !== 0;
      // the flight ended (back to the menu); onFlightEnd if set, else onStop
      if (e.clientEventId === SYS.SIMSTOP) (this.onFlightEnd || this.onStop)();
    });
    h.on('exception', (e) => {
      const what = this.sent.get(e.sendId) || '?';
      this.log(`SimConnect exception ${e.exceptionName} (${what})`);
      if (what.startsWith('spawn')) {
        const id = Number(what.split(' ')[1]);
        const w = this.spawnWait.get(id);
        if (w) { this.spawnWait.delete(id); w.reject(new Error(e.exceptionName)); }
      }
    });
    h.on('assignedObjectID', (r) => {
      const w = this.spawnWait.get(r.requestID);
      if (w) { this.spawnWait.delete(r.requestID); w.resolve(r.objectID); }
      else if (r.requestID >= REQ.SPAWN && r.requestID < REQ.GROUND) {
        // arrived after its spawn timed out: nobody flies it, take it away
        // again (otherwise it is left in the sim as an AI aircraft)
        this.log(`late spawn ${r.requestID} -> object ${r.objectID}, removing it`);
        try { this.track(this.h.aIRemoveObject(r.objectID, 0), `remove late ${r.objectID}`); } catch { /* gone */ }
      }
    });
    h.on('simObjectData', (r) => {
      if (r.requestID === REQ.PLAYER) {
        const d = r.data;
        const v = Array.from({ length: P.length }, () => d.readFloat64());
        this.onPlayer({
          lat: v[0], lon: v[1], alt: v[2],
          // aviation convention: pitch up +, right wing down +
          pitch: v[3] * this.signs.pitch, bank: v[4] * this.signs.bank, heading: v[5],
          vel: [v[6], v[8], v[7]], // world X east, Z north, Y up -> ENU
          ground: v[9], onGround: v[10] > 0.5, engines: Math.round(v[11]) || 1, rate: v[12] || 1,
          alpha: v[13], stallAlpha: v[14], stallWarn: v[15] > 0.5, ias: v[16], vs1: v[17],
        });
      } else if (r.requestID === REQ.TITLE) {
        this.titleWait?.(r.data.readString256());
      } else if (r.requestID === REQ.RUNWAY) {
        this.onRunway = r.data.readFloat64() > 0.5;
      } else if (this.groundReq.has(r.requestID)) {
        this.groundReq.get(r.requestID)(r.data.readFloat64());
      } else if (this.watches?.has(r.requestID)) {
        const d = r.data;
        const v = Array.from({ length: 6 }, () => d.readFloat64());
        this.watches.get(r.requestID)({ lat: v[0], lon: v[1], alt: v[2], pitch: v[3] * this.signs.pitch, bank: v[4] * this.signs.bank, heading: v[5] });
      }
    });
    // the sim closed; onQuit if set, else onStop
    h.on('quit', () => { this.log('sim quit'); (this.onQuit || this.onStop)(); });
    h.on('close', () => { this.log('SimConnect connection closed'); (this.onQuit || this.onStop)(); });
    h.on('error', (e) => this.log('SimConnect error:', e.message));
    return recvOpen;
  }

  track(sendId, what) {
    this.sent.set(sendId, what);
    if (this.sent.size > 500) this.sent.delete(this.sent.keys().next().value);
  }

  startPlayerStream() {
    this.h.requestDataOnSimObject(REQ.PLAYER, DEF.PLAYER, USER, SimConnectPeriod.SIM_FRAME);
    this.h.requestDataOnSimObject(REQ.RUNWAY, DEF.RUNWAY, USER, SimConnectPeriod.SECOND);
  }

  playerTitle() {
    return new Promise((resolve) => {
      this.titleWait = (t) => { this.titleWait = null; resolve(t); };
      this.h.requestDataOnSimObject(REQ.TITLE, DEF.TITLE, USER, SimConnectPeriod.ONCE);
      setTimeout(() => resolve(''), 3000);
    });
  }

  // All aircraft (title + livery) the sim knows about (MSFS 2024).
  listAircraft(timeout = 8000) {
    return new Promise((resolve) => {
      const out = [];
      const done = () => { this.h.off('enumerateSimobjectAndLiveryList', on); resolve(out); };
      const on = (r) => {
        if (r.requestID !== REQ.ENUM) return;
        for (const e of r.simobjectLiveries) out.push({ title: e.aircraftTitle, livery: e.liveryName });
        if (r.entryNumber >= r.outOf - 1) done();
      };
      this.h.on('enumerateSimobjectAndLiveryList', on);
      try {
        this.track(this.h.enumerateSimObjectsAndLiveries(REQ.ENUM, SimObjectType.AIRCRAFT), 'enumerate');
      } catch (e) {
        this.log('enumerate failed:', e.message);
        done();
      }
      setTimeout(done, timeout);
    });
  }

  // Spawn an AI aircraft at lat/lon/alt (m) with heading (deg) and speed (kt).
  async spawn({ title, livery = '', lat, lon, alt, heading, kt, tail = 'BANDIT', freeze = true, legacy = false }) {
    const pos = new InitPosition();
    pos.latitude = lat;
    pos.longitude = lon;
    pos.altitude = alt / 0.3048;
    pos.pitch = 0;
    pos.bank = 0;
    pos.heading = heading;
    pos.onGround = false;
    pos.airspeed = Math.round(kt);
    const id = this.nextSpawn++;
    const wait = new Promise((resolve, reject) => {
      this.spawnWait.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.spawnWait.has(id)) { this.spawnWait.delete(id); reject(new Error('spawn timeout')); }
      }, 10000);
    });
    const send = legacy
      ? this.h.aICreateNonATCAircraft(title, tail, pos, id)
      : this.h.aICreateNonATCAircraftEx1(title, livery, tail, pos, id);
    this.track(send, `spawn ${id} ${title}`);
    const obj = await wait;
    this.objects.add(obj);
    // keep the sim's AI pilot out: we fly it
    if (freeze) for (const e of ['FREEZE_LATITUDE_LONGITUDE_SET', 'FREEZE_ALTITUDE_SET', 'FREEZE_ATTITUDE_SET']) this.send(obj, e, 1);
    this.send(obj, 'GEAR_UP', 0);
    return obj;
  }

  // A SimObject that is not an aircraft (the aircombat-effects objects).
  async spawnObject({ title, lat, lon, alt, heading = 0 }) {
    const pos = new InitPosition();
    Object.assign(pos, { latitude: lat, longitude: lon, altitude: alt / 0.3048, pitch: 0, bank: 0, heading, onGround: false, airspeed: 0 });
    const id = this.nextSpawn++;
    const wait = new Promise((resolve, reject) => {
      this.spawnWait.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.spawnWait.has(id)) { this.spawnWait.delete(id); reject(new Error('spawn timeout')); }
      }, 10000);
    });
    this.track(this.h.aICreateSimulatedObjectEx1(title, '', pos, id), `spawn ${id} ${title}`);
    const obj = await wait;
    this.objects.add(obj);
    return obj;
  }

  send(obj, name, data = 0) {
    const s = this.h.transmitClientEvent(obj, this.ev[name], data, PRIORITY_HIGHEST, EventFlag.EVENT_FLAG_GROUPID_IS_PRIORITY);
    this.track(s, `${name} -> ${obj}`);
  }

  setPose(obj, { lat, lon, alt, pitch, bank, heading }) {
    const b = new RawBuffer(48);
    b.writeFloat64(lat);
    b.writeFloat64(lon);
    b.writeFloat64(alt);
    b.writeFloat64(pitch * this.signs.pitch);
    b.writeFloat64(bank * this.signs.bank);
    b.writeFloat64(heading);
    const s = this.h.setDataOnSimObject(DEF.POSE, obj, { buffer: b, arrayCount: 0, tagged: false });
    this.track(s, `pose -> ${obj}`);
  }

  watchGround(obj, cb) {
    const req = REQ.GROUND + (obj % 100000);
    this.groundReq.set(req, cb);
    this.h.requestDataOnSimObject(req, DEF.GROUND, obj, SimConnectPeriod.SECOND);
  }

  unwatchGround(obj) {
    const req = REQ.GROUND + (obj % 100000);
    if (!this.groundReq.delete(req)) return;
    try { this.h.requestDataOnSimObject(req, DEF.GROUND, obj, SimConnectPeriod.NEVER); } catch { /* gone */ }
  }

  remove(obj) {
    if (!this.objects.has(obj)) return;
    this.objects.delete(obj);
    for (const [req] of this.groundReq) if (req === REQ.GROUND + (obj % 100000)) this.groundReq.delete(req);
    try {
      this.h.requestDataOnSimObject(REQ.GROUND + (obj % 100000), DEF.GROUND, obj, SimConnectPeriod.NEVER);
      this.track(this.h.aIRemoveObject(obj, 0), `remove ${obj}`);
    } catch { /* connection gone */ }
  }

  // Player failures are toggles in the sim; remember which ones we set so
  // they can be repaired again.
  setFailure(name, on) {
    if (on === this.failures.has(name)) return;
    this.send(USER, name, 0);
    if (on) this.failures.add(name); else this.failures.delete(name);
  }

  smoke(obj, on) { this.send(obj, on ? 'SMOKE_ON' : 'SMOKE_OFF', 0); }

  repairAll() {
    for (const f of [...this.failures]) this.setFailure(f, false);
    try { this.smoke(USER, false); } catch { /* ignore */ }
  }

  // Controls through the sim (Windows; or "input": "sim" in the config):
  // bindings { action: ['joystick:0:button:0', 'Shift+F', ...] } call
  // cb(action, down).  Not maskable, so the sim still sees them too.
  mapInputs(bindings, cb) {
    const h = this.h, GROUP = 7;
    let id = 700;
    this.inputEvents = new Map();
    for (const [action, defs] of Object.entries(bindings || {})) {
      for (const def of defs || []) {
        const down = id++, up = id++;
        try {
          h.mapClientEventToSimEvent(down);
          h.mapClientEventToSimEvent(up);
          this.track(h.mapInputEventToClientEvent(GROUP, def, down, 0, up, 0, false), `input ${action} ${def}`);
          this.inputEvents.set(down, [action, true, def]);
          this.inputEvents.set(up, [action, false, def]);
        } catch (e) { this.log(`input ${def}: ${e.message}`); }
      }
    }
    h.setInputGroupPriority(GROUP, PRIORITY_HIGHEST);
    h.setInputGroupState(GROUP, true);
    this.inputCb = cb;
  }

  // All aircraft within radius (m), the user and our own objects included.
  scanTraffic(radius = 15000) {
    this.scans ??= new Map();
    this.scanSeq = ((this.scanSeq || 0) + 1) % 100;
    const req = REQ.TRAFFIC + this.scanSeq;
    return new Promise((resolve) => {
      const scan = { list: [] };
      const finish = () => { clearTimeout(scan.timer); this.scans.delete(req); resolve(scan.list); };
      scan.done = finish;
      scan.timer = setTimeout(finish, 2000);
      this.scans.set(req, scan);
      try {
        this.h.requestDataOnSimObjectType(req, DEF.TRAFFIC, Math.round(radius), SimObjectType.AIRCRAFT);
      } catch { finish(); }
    });
  }

  // Every-frame pose of any object (close traffic); returns a handle for
  // unwatchObject.
  watchObject(obj, cb) {
    this.watches ??= new Map();
    this.watchSeq = ((this.watchSeq || 0) + 1) % 50000;
    const req = REQ.WATCH + this.watchSeq;
    this.watches.set(req, cb);
    try { this.h.requestDataOnSimObject(req, DEF.POSE, obj, SimConnectPeriod.SIM_FRAME); } catch { /* gone */ }
    return { req, obj };
  }

  unwatchObject(w) {
    if (!w || !this.watches?.delete(w.req)) return;
    try { this.h.requestDataOnSimObject(w.req, DEF.POSE, w.obj, SimConnectPeriod.NEVER); } catch { /* gone */ }
  }

  // Take an object out of the sim's hands (traffic we shot down): freeze it
  // so setPose moves it.
  freeze(obj) {
    for (const e of ['FREEZE_LATITUDE_LONGITUDE_SET', 'FREEZE_ALTITUDE_SET', 'FREEZE_ATTITUDE_SET']) this.send(obj, e, 1);
  }

  // The sim's own repair: fixes its damage model and refuels (ignored when
  // the sim enforces realism).  Our failure toggles are undone first.
  repairAndRefuel() {
    this.repairAll();
    this.send(USER, 'REPAIR_AND_REFUEL', 0);
  }

  text(msg, seconds = 4) {
    try {
      this.track(this.h.text(TextType.PRINT_WHITE, seconds, 0, msg), 'text');
    } catch { /* not supported */ }
  }

  cleanup() {
    for (const o of [...this.objects]) this.remove(o);
    this.repairAll();
  }

  close() {
    try { this.h?.close(); } catch { /* ignore */ }
  }
}
