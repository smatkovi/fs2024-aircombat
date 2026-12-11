#!/usr/bin/env node
// Build the release archives: dist/aircombat-<version>-windows-x64.zip and
// dist/aircombat-<version>-linux-x64.tar.gz.  Each holds the program, its
// node_modules, a Node.js runtime, the ready-made sim package
// (sim-package/aircombat: effects + toolbar panel) and start/install
// launchers, so nothing else needs installing.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from './build-effects.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const CACHE = path.join(ROOT, 'build', 'node-cache');
const NODE = process.env.AIRCOMBAT_NODE || 'v22.24.0';
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });

function fetchNode(file) {
  fs.mkdirSync(CACHE, { recursive: true });
  const f = path.join(CACHE, file);
  if (!fs.existsSync(f)) run('curl', ['-fsSL', '-o', f, `https://nodejs.org/dist/${NODE}/${file}`]);
  return f;
}

function stageApp(dir, simPkg) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const p of ['bin', 'src', 'LICENSE', 'README.md', 'package.json', 'package-lock.json']) fs.cpSync(path.join(ROOT, p), path.join(dir, p), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tools'));
  for (const t of ['status.js', 'objects.js', 'hud.py', 'selftest.js']) if (fs.existsSync(path.join(ROOT, 'tools', t))) fs.copyFileSync(path.join(ROOT, 'tools', t), path.join(dir, 'tools', t));
  fs.cpSync(path.join(ROOT, 'panel', 'html_ui'), path.join(dir, 'panel', 'html_ui'), { recursive: true });
  fs.cpSync(simPkg, path.join(dir, 'sim-package', 'aircombat'), { recursive: true });
  run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir });
}

function windows(simPkg) {
  const name = `aircombat-${version}-windows-x64`;
  const dir = path.join(DIST, name);
  stageApp(dir, simPkg);
  const zip = fetchNode(`node-${NODE}-win-x64.zip`);
  const tmp = path.join(CACHE, 'win-unpack');
  fs.rmSync(tmp, { recursive: true, force: true });
  run('bsdtar', ['-xf', zip, '-C', CACHE.replace(/$/, ''), '--include', `node-${NODE}-win-x64/node.exe`]);
  fs.mkdirSync(path.join(dir, 'node'));
  fs.renameSync(path.join(CACHE, `node-${NODE}-win-x64`, 'node.exe'), path.join(dir, 'node', 'node.exe'));
  fs.rmSync(path.join(CACHE, `node-${NODE}-win-x64`), { recursive: true, force: true });
  const crlf = (t) => t.replace(/\n/g, '\r\n');
  fs.writeFileSync(path.join(dir, 'aircombat.cmd'), crlf('@echo off\n"%~dp0node\\node.exe" "%~dp0bin\\aircombat.js" %*\n'));
  fs.writeFileSync(path.join(dir, 'Start aircombat.cmd'), crlf('@echo off\ntitle aircombat\n"%~dp0node\\node.exe" "%~dp0bin\\aircombat.js" serve\npause\n'));
  fs.writeFileSync(path.join(dir, 'Install into the sim.cmd'), crlf('@echo off\n"%~dp0node\\node.exe" "%~dp0bin\\aircombat.js" install\npause\n'));
  const out = path.join(DIST, `${name}.zip`);
  fs.rmSync(out, { force: true });
  run('zip', ['-qr9', out, name], { cwd: DIST });
  return out;
}

function linux(simPkg) {
  const name = `aircombat-${version}-linux-x64`;
  const dir = path.join(DIST, name);
  stageApp(dir, simPkg);
  const tar = fetchNode(`node-${NODE}-linux-x64.tar.xz`);
  run('bsdtar', ['-xf', tar, '-C', CACHE, `node-${NODE}-linux-x64/bin/node`]);
  fs.mkdirSync(path.join(dir, 'node'));
  fs.renameSync(path.join(CACHE, `node-${NODE}-linux-x64`, 'bin', 'node'), path.join(dir, 'node', 'node'));
  fs.rmSync(path.join(CACHE, `node-${NODE}-linux-x64`), { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, 'aircombat'), '#!/bin/sh\nd=$(dirname "$(readlink -f "$0")")\nexec "$d/node/node" "$d/bin/aircombat.js" "$@"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'install.sh'), [
    '#!/bin/sh',
    '# puts the "aircombat" command into ~/.local/bin and the package into the sim',
    'set -e',
    'd=$(dirname "$(readlink -f "$0")")',
    'mkdir -p "$HOME/.local/bin"',
    'ln -sf "$d/aircombat" "$HOME/.local/bin/aircombat"',
    'echo "linked $HOME/.local/bin/aircombat"',
    '"$d/aircombat" install',
    '',
  ].join('\n'), { mode: 0o755 });
  const out = path.join(DIST, `${name}.tar.gz`);
  run('tar', ['-czf', out, '-C', DIST, name]);
  return out;
}

fs.mkdirSync(DIST, { recursive: true });
const simPkg = build();
const which = process.argv.slice(2);
const outs = [];
if (!which.length || which.includes('windows')) outs.push(windows(simPkg));
if (!which.length || which.includes('linux')) outs.push(linux(simPkg));
// the sim package alone, for people who run from source
const pkgZip = path.join(DIST, `aircombat-${version}-sim-package.zip`);
fs.rmSync(pkgZip, { force: true });
run('zip', ['-qr9', pkgZip, 'aircombat'], { cwd: path.dirname(simPkg) });
outs.push(pkgZip);
for (const o of outs) console.log(`${o} (${(fs.statSync(o).size / 1e6).toFixed(1)} MB)`);
