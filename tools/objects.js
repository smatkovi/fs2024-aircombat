#!/usr/bin/env node
// List all aircraft the sim knows within 50 km: object id, title, position.
import simconnect from 'node-simconnect';
import { wineServerPorts } from '../src/sim.js';
const { open, Protocol, SimConnectDataType, SimObjectType } = simconnect;

const port = Number(process.argv[2]) || wineServerPorts()[0];
const { handle: h } = await open('aircombat-objects', Protocol.SunRise, { remote: { host: '127.0.0.1', port } });
h.addToDataDefinition(1, 'TITLE', null, SimConnectDataType.STRING256);
for (const [n, u] of [['PLANE LATITUDE', 'degrees'], ['PLANE LONGITUDE', 'degrees'], ['PLANE ALTITUDE', 'meters'],
  ['PLANE PITCH DEGREES', 'degrees'], ['PLANE BANK DEGREES', 'degrees'], ['PLANE HEADING DEGREES TRUE', 'degrees'],
  ['AIRSPEED TRUE', 'knots'], ['IS USER SIM', 'bool']]) h.addToDataDefinition(1, n, u, SimConnectDataType.FLOAT64);
h.on('simObjectDataByType', (r) => {
  const d = r.data;
  const t = d.readString256();
  const v = Array.from({ length: 8 }, () => d.readFloat64());
  console.log(`${String(r.objectID).padStart(6)} ${v[7] ? 'USER ' : '     '}${t.padEnd(50)} ${v[0].toFixed(5)} ${v[1].toFixed(5)} alt ${v[2].toFixed(0)} m p ${v[3].toFixed(0)} b ${v[4].toFixed(0)} hdg ${v[5].toFixed(0)} tas ${v[6].toFixed(0)} kt`);
  if (r.entryNumber >= r.outOf) setTimeout(() => process.exit(0), 200);
});
h.on('exception', (e) => console.log('exception', e.exceptionName));
h.requestDataOnSimObjectType(1, 1, 50000, SimObjectType.AIRCRAFT);
setTimeout(() => process.exit(0), 5000);
