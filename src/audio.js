// Sound: a small software mixer streaming raw PCM into pw-play.  All
// effects are synthesised at start-up, so the repo ships no audio files.
// Voice call-outs go through espeak-ng.

import { spawn } from 'node:child_process';
import { rng } from './math.js';

const RATE = 48000;

function env(n, attack, decay) {
  const a = Math.max(1, Math.floor(attack * RATE));
  return (i) => (i < a ? i / a : Math.exp(-(i - a) / (decay * RATE)));
}

function synth(seconds, fn) {
  const n = Math.floor(seconds * RATE);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = fn(i, i / RATE);
  return out;
}

// one-pole low-pass over white noise
function noise(seconds, cutoff, envFn, seed = 1) {
  const r = rng(seed);
  const k = 1 - Math.exp((-2 * Math.PI * cutoff) / RATE);
  let y = 0;
  return synth(seconds, (i) => {
    y += k * ((r() * 2 - 1) - y);
    return y * envFn(i);
  });
}

function makeSounds() {
  const s = {};
  // single gunshot: sharp crack plus a low thump
  const crack = noise(0.06, 3500, env(0, 0.001, 0.012), 2);
  const thump = synth(0.08, (i, t) => Math.sin(2 * Math.PI * 90 * t) * Math.exp(-t / 0.025));
  s.shot = crack.map((x, i) => 0.6 * x + 0.5 * (thump[i] || 0));
  s.cannon = noise(0.12, 1500, env(0, 0.001, 0.03), 3).map((x, i, a) => 0.9 * x + 0.5 * Math.sin(2 * Math.PI * 60 * i / RATE) * Math.exp(-i / RATE / 0.04));
  // our hits on the enemy: small metallic ticks
  s.tick = synth(0.05, (i, t) => (Math.sin(2 * Math.PI * 2300 * t) + 0.6 * Math.sin(2 * Math.PI * 3700 * t)) * Math.exp(-t / 0.008) * 0.5);
  // hits on us: heavy clank
  const clank = noise(0.25, 900, env(0, 0.001, 0.05), 4);
  s.clank = clank.map((x, i) => 1.2 * x + 0.5 * Math.sin(2 * Math.PI * 340 * i / RATE) * Math.exp(-i / RATE / 0.06));
  // explosion: long rumble
  s.boom = noise(2.2, 250, env(0, 0.01, 0.55), 5).map((x) => x * 3.5);
  s.farBoom = noise(1.6, 160, env(0, 0.02, 0.4), 6).map((x) => x * 2.0);
  // missile launch: rising roar
  s.launch = noise(1.6, 2500, (i) => Math.min(1, i / (0.05 * RATE)) * Math.exp(-i / (0.9 * RATE)), 7).map((x) => x * 1.6);
  // flare pop
  s.pop = noise(0.15, 1200, env(0, 0.001, 0.03), 8).map((x) => x * 1.5);
  // short beeps
  s.beep = synth(0.07, (i, t) => Math.sin(2 * Math.PI * 1500 * t) * 0.25);
  s.noLock = synth(0.25, (i, t) => Math.sign(Math.sin(2 * Math.PI * 180 * t)) * 0.12);
  return s;
}

export class Audio {
  constructor({ enabled = true, volume = 0.7, voice = true } = {}) {
    this.enabled = enabled;
    this.volume = volume;
    this.voiceOn = voice;
    this.sounds = makeSounds();
    this.playing = [];
    // continuous tones: freq (Hz), gain, pulse (Hz, 0 = steady), wobble
    this.tones = {
      growl: { freq: 0, gain: 0, pulse: 0, wobble: 0, ph: 0, pp: 0 },
      aim: { freq: 0, gain: 0, pulse: 0, wobble: 0, ph: 0, pp: 0 },
      warn: { freq: 0, gain: 0, pulse: 0, wobble: 0, ph: 0, pp: 0, alt: 0 },
      stall: { freq: 0, gain: 0, pulse: 0, wobble: 0, ph: 0, pp: 0 },
    };
    this.lastVoice = 0;
    this.voiceQueue = [];
    this.proc = null;
  }

  start() {
    if (!this.enabled) return;
    this.proc = spawn('pw-play', ['-a', '--format', 's16', '--rate', String(RATE), '--channels', '1', '--latency', '20ms', '--media-role', 'Game', '-'], { stdio: ['pipe', 'ignore', 'ignore'] });
    this.proc.on('error', (e) => { console.error('audio: pw-play failed:', e.message); this.enabled = false; });
    this.proc.stdin.on('error', () => {});
    this.t0 = process.hrtime.bigint();
    this.written = 0;
    this.timer = setInterval(() => this.pump(), 10);
  }

  stop() {
    clearInterval(this.timer);
    if (this.proc) this.proc.stdin.end();
    this.proc = null;
  }

  play(name, gain = 1) {
    if (!this.enabled) return;
    const buf = this.sounds[name];
    if (buf) this.playing.push({ buf, pos: 0, gain });
  }

  setTone(name, params) { Object.assign(this.tones[name], params); }

  say(text, { urgent = false } = {}) {
    if (!this.voiceOn) return;
    const now = Date.now();
    if (!urgent && now - this.lastVoice < 1500) return;
    this.lastVoice = now;
    const p = spawn('espeak-ng', ['-v', 'en-us', '-s', '175', '-a', '120', text], { stdio: 'ignore' });
    p.on('error', () => { this.voiceOn = false; });
  }

  pump() {
    if (!this.proc) return;
    const elapsed = Number(process.hrtime.bigint() - this.t0) / 1e9;
    const target = Math.floor((elapsed + 0.04) * RATE);
    let n = target - this.written;
    if (n <= 0) return;
    if (n > RATE / 5) { // fell behind (suspend etc.): skip ahead
      this.written = target - 480;
      n = 480;
    }
    const out = Buffer.alloc(n * 2);
    const mix = new Float32Array(n);
    for (const v of this.playing) {
      const m = Math.min(n, v.buf.length - v.pos);
      for (let i = 0; i < m; i++) mix[i] += v.buf[v.pos + i] * v.gain;
      v.pos += m;
    }
    this.playing = this.playing.filter((v) => v.pos < v.buf.length);
    for (const tn of Object.values(this.tones)) {
      if (tn.gain <= 0 || tn.freq <= 0) continue;
      for (let i = 0; i < n; i++) {
        tn.pp += tn.pulse / RATE;
        if (tn.pp >= 1) { tn.pp -= 1; tn.alt = (tn.alt || 0) ^ 1; }
        const on = tn.pulse > 0 ? tn.pp < 0.5 : true;
        const f = tn.freq * (tn.alt && tn.warnAlt ? tn.warnAlt : 1) * (1 + tn.wobble * Math.sin(2 * Math.PI * 23 * i / RATE + tn.ph * 0.01));
        tn.ph += (2 * Math.PI * f) / RATE;
        if (tn.ph > 1e6) tn.ph -= 2 * Math.PI * Math.floor(tn.ph / (2 * Math.PI));
        if (on) mix[i] += Math.sin(tn.ph) * tn.gain;
      }
    }
    for (let i = 0; i < n; i++) {
      let x = mix[i] * this.volume;
      x = Math.tanh(x); // soft clip
      out.writeInt16LE(Math.round(x * 32000), i * 2);
    }
    this.written += n;
    this.proc.stdin.write(out);
  }
}
