import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { PanelServer, cleanSettings, scenarioCounts } from '../src/server.js';
import { FakeSim } from '../src/fakesim.js';
import { readLod, writeLod } from '../src/platform.js';

test('panel settings are checked and clamped', () => {
  const s = cleanSettings({ side: 400, enemies: 0, skill: 'god-like', scenario: 'nope', traffic: 0, extra: 5 }, { side: 3, skill: 'rookie', scenario: 'ww2-duel' });
  assert.deepEqual(s, { side: 40, enemies: 1, skill: 'rookie', scenario: 'ww2-duel', traffic: false });
  assert.deepEqual(scenarioCounts('ww2-30v30'), { side: 30, enemies: 30 });
});

test('object LoD is read and written in both sections', () => {
  const txt = '{Graphics\n\t{ObjectsLoD\n\t\tLoDFactor 2.000000\n\t}\n}\n{GraphicsVR\n\t{ObjectsLoD\n\t\tLoDFactor 0.500000\n\t}\n}\n';
  assert.deepEqual(readLod(txt), { desktop: 2, vr: 0.5 });
  assert.deepEqual(readLod(writeLod(txt, { desktop: 4.5, vr: null })), { desktop: 4.5, vr: 0.5 });
});

test('panel server: settings, start and stop over the socket', async () => {
  const cfg = { skill: 'rookie', toughness: 2.5, hitFrac: 0.55, failures: true, effects: false, hud: false, traffic: false, dots: false, signs: { pitch: -1, bank: -1 }, minAgl: 0 };
  const saved = [];
  const audio = { start() {}, stop() {}, play() {}, say() {}, setTone() {} };
  const input = { on() {}, off() {}, isHeld: () => false };
  const port = 51790 + Math.floor(Math.random() * 100);
  const server = new PanelServer({ cfg, saveCfg: (p) => saved.push(p), makeSim: async () => new FakeSim({ log: () => {} }), audio, input, log: () => {}, port });
  await server.run();
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const msgs = [];
    ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
    await new Promise((r) => ws.on('open', r));
    const until = async (f, ms = 8000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 50)); } };
    await until(() => msgs.some((m) => m.type === 'state' && m.connected));
    ws.send(JSON.stringify({ type: 'set', settings: { scenario: 'ww2-pair', side: 2, enemies: 5 } }));
    await until(() => saved.length > 0);
    assert.equal(cfg.wingmen, 1);
    assert.equal(cfg.enemyCount, 5);
    ws.send(JSON.stringify({ type: 'start' }));
    await until(() => msgs.some((m) => m.type === 'state' && m.phase === 'fight'));
    assert.equal(server.game.world.enemies().length, 5);
    assert.equal(server.game.world.friends().length, 1);
    ws.send(JSON.stringify({ type: 'stop' }));
    await until(() => server.game.phase === 'idle');
    ws.close();
  } finally {
    server.close();
  }
});
