// Controls.  Linux: joystick buttons straight from the joystick device,
// keys from X11 raw events (xinput, nothing grabbed, so the sim still sees
// the keys too).  Windows (or "input": "sim"): buttons and keys through
// SimConnect input events once a sim is attached (cfg.simBind).

import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

export class Input extends EventEmitter {
  /**
   * @param {object} cfg { joystick: '/dev/input/js0' | null, keyboard: bool,
   *                      bind: { action: { buttons: [n], keys: [keycode] } } }
   */
  constructor(cfg) {
    super();
    this.cfg = cfg;
    this.held = new Set();
    this.procs = [];
    this.viaSim = (cfg.input || (process.platform === 'win32' ? 'sim' : 'linux')) === 'sim';
  }

  // Map the controls in the sim (Windows); call again after a reconnect.
  attachSim(sim) {
    if (!this.viaSim || !sim.mapInputs) return;
    this.held.clear();
    sim.mapInputs(this.cfg.simBind || {}, (action, down, def) => {
      this.emit('raw', { kind: 'sim', n: def, down });
      const id = `sim:${action}:${def}`;
      if (down && !this.held.has(id)) { this.held.add(id); this.emit('down', action); }
      else if (!down && this.held.has(id)) { this.held.delete(id); this.emit('up', action); }
    });
  }

  start() {
    if (this.viaSim) return;
    const js = this.cfg.joystick;
    if (js && fs.existsSync(js)) this.openJoystick(js);
    else if (js) console.error(`input: ${js} not found, joystick buttons disabled`);
    if (this.cfg.keyboard && process.env.DISPLAY) this.openKeyboard();
  }

  stop() {
    for (const p of this.procs) p.kill();
    clearInterval(this.jsTimer);
    if (this.fd != null) fs.closeSync(this.fd);
    this.fd = null;
  }

  openJoystick(path) {
    // struct js_event { u32 time; s16 value; u8 type; u8 number; }
    // Non-blocking fd polled on a timer: a blocking read stream would park a
    // libuv worker thread and keep the process from exiting.
    try {
      this.fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    } catch (e) {
      console.error(`input: ${path}: ${e.message}`);
      return;
    }
    const buf = Buffer.alloc(8 * 32);
    this.jsTimer = setInterval(() => {
      for (;;) {
        let n;
        try {
          n = fs.readSync(this.fd, buf, 0, buf.length, null);
        } catch (e) {
          if (e.code !== 'EAGAIN') { console.error('input: joystick:', e.message); clearInterval(this.jsTimer); }
          return;
        }
        if (n <= 0) return;
        for (let o = 0; o + 8 <= n; o += 8) {
          const value = buf.readInt16LE(o + 4), type = buf[o + 6], number = buf[o + 7];
          if (type & 0x80) continue; // initial state burst
          if (type === 1) this.raw('button', number, value !== 0);
        }
      }
    }, 4);
  }

  openKeyboard() {
    const p = spawn('xinput', ['test-xi2', '--root'], { stdio: ['ignore', 'pipe', 'ignore'] });
    p.on('error', () => console.error('input: xinput not available, keyboard disabled'));
    this.procs.push(p);
    let kind = null, buf = '';
    p.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        const ev = line.match(/^EVENT type (\d+) \((\w+)\)/);
        if (ev) { kind = ev[2]; continue; }
        const det = line.match(/^\s+detail: (\d+)/);
        if (det && (kind === 'RawKeyPress' || kind === 'RawKeyRelease')) {
          this.raw('key', Number(det[1]), kind === 'RawKeyPress');
          kind = null;
        }
      }
    });
  }

  raw(kind, n, down) {
    this.emit('raw', { kind, n, down });
    for (const [action, b] of Object.entries(this.cfg.bind || {})) {
      const list = kind === 'button' ? b.buttons : b.keys;
      if (!list || !list.includes(n)) continue;
      const id = `${kind}${n}`;
      if (down && !this.held.has(id)) {
        this.held.add(id);
        this.emit('down', action);
      } else if (!down && this.held.has(id)) {
        this.held.delete(id);
        this.emit('up', action);
      }
    }
  }

  isHeld(action) {
    const b = this.cfg.bind?.[action];
    if (this.viaSim) return [...this.held].some((id) => id.startsWith(`sim:${action}:`));
    if (!b) return false;
    return (b.buttons || []).some((n) => this.held.has(`button${n}`)) || (b.keys || []).some((n) => this.held.has(`key${n}`));
  }
}
