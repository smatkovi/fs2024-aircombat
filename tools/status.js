#!/usr/bin/env node
// Print the user aircraft's state: height, speed, engines, failures,
// configuration - for finding out why it will not fly.  One data definition
// per variable, so a variable the aircraft does not have cannot hide the rest.
import simconnect from 'node-simconnect';
import { wineServerPorts } from '../src/sim.js';
const { open, Protocol, SimConnectDataType, SimConnectPeriod } = simconnect;

const VARS = [
  ['PLANE ALT ABOVE GROUND', 'meters'], ['AIRSPEED INDICATED', 'knots'], ['VERTICAL SPEED', 'feet per minute'],
  ['SIM ON GROUND', 'bool'], ['NUMBER OF ENGINES', 'number'], ['ENGINE TYPE', 'number'],
  ['GENERAL ENG THROTTLE LEVER POSITION:1', 'percent'], ['GENERAL ENG THROTTLE LEVER POSITION:2', 'percent'],
  ['GENERAL ENG COMBUSTION:1', 'bool'], ['GENERAL ENG COMBUSTION:2', 'bool'],
  ['GENERAL ENG RPM:1', 'rpm'], ['GENERAL ENG RPM:2', 'rpm'],
  ['TURB ENG N1:1', 'percent'], ['TURB ENG N1:2', 'percent'],
  ['TURB ENG JET THRUST:1', 'pounds'], ['TURB ENG JET THRUST:2', 'pounds'],
  ['ENG FAILED:1', 'bool'], ['ENG FAILED:2', 'bool'], ['ENG ON FIRE:1', 'bool'], ['ENG ON FIRE:2', 'bool'],
  ['GENERAL ENG DAMAGE PERCENT:1', 'percent'], ['GENERAL ENG DAMAGE PERCENT:2', 'percent'],
  ['FUEL TOTAL QUANTITY', 'gallons'], ['TOTAL WEIGHT', 'kilograms'],
  ['GEAR HANDLE POSITION', 'bool'], ['FLAPS HANDLE PERCENT', 'percent'], ['SPOILERS HANDLE POSITION', 'percent'],
  ['BRAKE PARKING POSITION', 'bool'], ['ELECTRICAL MASTER BATTERY', 'bool'],
  ['PARTIAL PANEL ELECTRICAL', 'number'], ['PARTIAL PANEL HYDRAULIC', 'number'], ['HYDRAULIC PRESSURE:1', 'psf'],
  ['STRUCTURAL ICE PCT', 'percent'], ['ELEVATOR TRIM PCT', 'percent'], ['ELEVATOR POSITION', 'percent'],
  ['STALL WARNING', 'bool'], ['SIMULATION RATE', 'number'],
];

const port = Number(process.argv[2]) || wineServerPorts()[0];
const { handle: h } = await open('aircombat-status', Protocol.SunRise, { remote: { host: '127.0.0.1', port } });
const got = new Map();
VARS.forEach(([n, u], i) => {
  h.addToDataDefinition(100 + i, n, u, SimConnectDataType.FLOAT64);
  h.requestDataOnSimObject(100 + i, 100 + i, 0, SimConnectPeriod.ONCE);
});
h.on('simObjectData', (r) => got.set(r.requestID - 100, r.data.readFloat64()));
h.on('exception', () => {});
setTimeout(() => {
  for (const [i, [n, u]] of VARS.entries()) {
    const v = got.get(i);
    console.log(`${n.padEnd(40)} ${v == null ? '-' : `${Number.isInteger(v) ? v : v.toFixed(2)} ${u}`}`);
  }
  process.exit(0);
}, 1500);
