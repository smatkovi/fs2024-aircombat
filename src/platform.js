// Where the sim keeps things, and whether it runs - on Windows and on Linux
// (Steam + Proton).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const WIN = process.platform === 'win32';
const STEAM_APP = '2537590';
const SIM_EXE = 'FlightSimulator2024.exe';

// Steam library folders (Linux)
function steamLibraries() {
  const vdfs = [
    path.join(os.homedir(), '.local/share/Steam/steamapps/libraryfolders.vdf'),
    path.join(os.homedir(), '.steam/steam/steamapps/libraryfolders.vdf'),
  ];
  const libs = new Set();
  for (const vdf of vdfs) {
    if (!fs.existsSync(vdf)) continue;
    for (const m of fs.readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1]);
  }
  return [...libs];
}

// The Proton prefix of the sim (Linux), or null.
export function protonPrefix() {
  for (const lib of steamLibraries()) {
    const p = path.join(lib, 'steamapps/compatdata', STEAM_APP, 'pfx');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// The sim's UserCfg.opt, or null.
export function findUserCfg() {
  const cands = [];
  if (WIN) {
    const appdata = process.env.APPDATA || '', local = process.env.LOCALAPPDATA || '';
    cands.push(path.join(appdata, 'Microsoft Flight Simulator 2024', 'UserCfg.opt')); // Steam
    cands.push(path.join(local, 'Packages', 'Microsoft.Limitless_8wekyb3d8bbwe', 'LocalCache', 'UserCfg.opt')); // MS Store
  } else {
    const pfx = protonPrefix();
    if (pfx) cands.push(path.join(pfx, 'drive_c/users/steamuser/AppData/Roaming/Microsoft Flight Simulator 2024/UserCfg.opt'));
  }
  return cands.find((f) => fs.existsSync(f)) || null;
}

// A Windows path as the sim writes it, as a path we can open.
export function hostPath(winPath) {
  if (WIN) return winPath;
  const pfx = protonPrefix();
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(winPath.trim());
  if (!pfx || !m) return null;
  const drive = path.join(pfx, 'dosdevices', `${m[1].toLowerCase()}:`);
  return path.join(fs.existsSync(drive) ? fs.realpathSync(drive) : path.join(pfx, 'drive_c'), ...m[2].split(/[\\/]/));
}

// The Community folder: from InstalledPackagesPath in UserCfg.opt, else next
// to UserCfg.opt.
export function communityDir() {
  const cfg = findUserCfg();
  if (!cfg) return null;
  const m = /InstalledPackagesPath\s+"([^"]+)"/.exec(fs.readFileSync(cfg, 'utf8'));
  const cands = [];
  if (m) { const p = hostPath(m[1]); if (p) cands.push(path.join(p, 'Community')); }
  cands.push(path.join(path.dirname(cfg), 'Packages', 'Community'));
  return cands.find((d) => fs.existsSync(d)) || null;
}

// Is the sim running?
export function simRunning() {
  if (WIN) {
    try {
      return execFileSync('tasklist', ['/FI', `IMAGENAME eq ${SIM_EXE}`, '/NH'], { encoding: 'utf8' }).includes(SIM_EXE);
    } catch { return false; }
  }
  return fs.readdirSync('/proc').some((p) => {
    if (!/^\d+$/.test(p)) return false;
    try {
      const c = fs.readFileSync(`/proc/${p}/cmdline`, 'utf8');
      return c.includes(SIM_EXE) && !/\b(bash|sh|grep|node)\b/.test(c.split('\0')[0]);
    } catch { return false; }
  });
}

// Object level of detail ("how far are objects drawn in detail") in
// UserCfg.opt: { desktop, vr } read, or written into the text.
export function readLod(txt) {
  const sec = (name) => {
    const m = txt.match(new RegExp(`\\{${name}[\\s\\S]*?\\{ObjectsLoD\\s+LoDFactor ([\\d.]+)`));
    return m ? Number(m[1]) : null;
  };
  return { desktop: sec('Graphics\\b'), vr: sec('GraphicsVR') };
}

export function writeLod(txt, { desktop, vr }) {
  const set = (section, val) => {
    if (!Number.isFinite(val)) return;
    txt = txt.replace(new RegExp(`(\\{${section}[\\s\\S]*?\\{ObjectsLoD\\s+LoDFactor )([\\d.]+)`), (m0, a) => a + val.toFixed(6));
  };
  set('Graphics\\b', desktop);
  set('GraphicsVR', vr);
  return txt;
}

// Set the LoD in the sim's UserCfg.opt (the sim must not be running: it
// rewrites the file on exit).  Keeps a one-time backup.  Returns the new values.
export function applyLod(lod, file = findUserCfg()) {
  if (!file) throw new Error('UserCfg.opt not found');
  const bak = `${file}.aircombat-bak`;
  if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
  const txt = writeLod(fs.readFileSync(file, 'utf8'), lod);
  fs.writeFileSync(file, txt);
  return readLod(txt);
}

// Our cache/log folder.
export function cacheDir() {
  const base = WIN ? (process.env.LOCALAPPDATA || os.homedir()) : (process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'));
  const d = path.join(base, 'aircombat');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
