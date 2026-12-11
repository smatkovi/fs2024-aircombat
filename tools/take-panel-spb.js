#!/usr/bin/env node
// Copy the panel definition the sim built (panel/README.md) into panel/prebuilt.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const panel = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'panel');
const found = [];
const walk = (d) => {
  for (const n of fs.existsSync(d) ? fs.readdirSync(d) : []) {
    const p = path.join(d, n);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (n.toLowerCase() === 'ingamepanel_aircombat.spb' && !p.includes(`${path.sep}prebuilt${path.sep}`)) found.push(p);
  }
};
walk(panel);
if (!found.length) {
  console.error('no InGamePanel_Aircombat.spb under panel/ - build the project in the sim first (panel/README.md)');
  process.exit(1);
}
found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
fs.mkdirSync(path.join(panel, 'prebuilt'), { recursive: true });
fs.copyFileSync(found[0], path.join(panel, 'prebuilt', 'InGamePanel_Aircombat.spb'));
console.log(`took ${found[0]}`);
