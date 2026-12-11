#!/usr/bin/env node
// Build the "aircombat-effects" Community package: four simple SimObjects
// (tracer streak, light smoke puff, dark smoke puff, fire ball) that
// aircombat spawns and moves to draw tracers, smoke trails and fire.
//
// MSFS only draws glTF files in the layout its package tool produces
// ("ASOBO_asset_optimized"): one interleaved vertex view with stride 36
// (POSITION f32x3, TANGENT i8x4, NORMAL i8x4, TEXCOORD_0/1 f16x2,
// COLOR_0 f16x4), uint16 indices, ASOBO_primitive extras.  This writer
// produces that layout directly, so no Windows tools are needed.
//
// usage: node tools/build-effects.js [outdir]   (default build/aircombat-effects)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] || path.join(ROOT, 'build', 'aircombat-effects');
const VERSION = '0.1.0';

// ---- geometry --------------------------------------------------------------

// icosphere with radius r, subdivided n times; returns {pos, nor, idx}
function icosphere(r, n = 1, stretch = [1, 1, 1]) {
  const t = (1 + Math.sqrt(5)) / 2;
  let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => { const l = Math.hypot(...p); return p.map((x) => x / l); });
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < n; s++) {
    const cache = new Map();
    const mid = (a, b) => {
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      if (cache.has(k)) return cache.get(k);
      const p = v[a].map((x, i) => (x + v[b][i]) / 2);
      const l = Math.hypot(...p);
      v.push(p.map((x) => x / l));
      cache.set(k, v.length - 1);
      return v.length - 1;
    };
    const nf = [];
    for (const [a, b, c] of f) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    f = nf;
  }
  const pos = v.map((p) => p.map((x, i) => x * r * stretch[i]));
  const nor = v.map((p) => { const q = p.map((x, i) => x / stretch[i]); const l = Math.hypot(...q); return q.map((x) => x / l); });
  return { pos, nor, idx: f.flat() };
}

// ---- MSFS-optimised glTF ---------------------------------------------------

function half(x) {
  const f32 = new Float32Array([x]);
  const u = new Uint32Array(f32.buffer)[0];
  const sign = (u >> 16) & 0x8000;
  let exp = ((u >> 23) & 0xff) - 127 + 15;
  const mant = u & 0x7fffff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | (mant >> 13);
}

function gltf(name, mesh, material) {
  const n = mesh.pos.length;
  const STRIDE = 36;
  const vb = Buffer.alloc(n * STRIDE);
  for (let i = 0; i < n; i++) {
    const o = i * STRIDE;
    const [x, y, z] = mesh.pos[i];
    vb.writeFloatLE(x, o); vb.writeFloatLE(y, o + 4); vb.writeFloatLE(z, o + 8);
    // tangent: any vector perpendicular to the normal, w = handedness
    const [nx, ny, nz] = mesh.nor[i];
    let t = Math.abs(ny) < 0.9 ? [nz, 0, -nx] : [0, -nz, ny];
    const tl = Math.hypot(...t) || 1;
    t = t.map((c) => c / tl);
    const b = (v) => Math.max(-127, Math.min(127, Math.round(v * 127)));
    vb.writeInt8(b(t[0]), o + 12); vb.writeInt8(b(t[1]), o + 13); vb.writeInt8(b(t[2]), o + 14); vb.writeInt8(127, o + 15);
    vb.writeInt8(b(nx), o + 16); vb.writeInt8(b(ny), o + 17); vb.writeInt8(b(nz), o + 18); vb.writeInt8(0, o + 19);
    // TEXCOORD_0, TEXCOORD_1 = 0 (f16), COLOR_0 = white (f16 x4)
    for (let k = 0; k < 4; k++) vb.writeUInt16LE(0, o + 20 + 2 * k);
    for (let k = 0; k < 4; k++) vb.writeUInt16LE(half(1), o + 28 + 2 * k);
  }
  const ib = Buffer.alloc(mesh.idx.length * 2);
  mesh.idx.forEach((v, i) => ib.writeUInt16LE(v, i * 2));
  const ibPadded = Buffer.concat([ib, Buffer.alloc((4 - (ib.length % 4)) % 4)]);
  const bin = Buffer.concat([vb, ibPadded]);
  const min = [0, 1, 2].map((k) => Math.min(...mesh.pos.map((p) => p[k])));
  const max = [0, 1, 2].map((k) => Math.max(...mesh.pos.map((p) => p[k])));
  const va = (off, ct, type, extra = {}) => ({ bufferView: 0, ...(off ? { byteOffset: off } : {}), componentType: ct, count: n, type, ...extra });
  const g = {
    asset: {
      generator: 'aircombat', version: '2.0', extensions: {
        ASOBO_asset_optimized: { BoundingBoxMax: max, BoundingBoxMin: min, MajorVersion: 4, MinorVersion: 4 },
        ASOBO_normal_map_convention: { tangent_space_convention: 'DirectX' },
      },
    },
    extensionsUsed: ['ASOBO_normal_map_convention', 'ASOBO_asset_optimized'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    materials: [material],
    meshes: [{
      name,
      primitives: [{
        attributes: { POSITION: 0, TANGENT: 1, NORMAL: 2, TEXCOORD_0: 3, TEXCOORD_1: 4, COLOR_0: 5 },
        indices: 6, mode: 4, material: 0,
        extras: { ASOBO_primitive: { PrimitiveCount: mesh.idx.length / 3, VertexType: 'VTX', VertexVersion: 2 } },
      }],
    }],
    accessors: [
      va(0, 5126, 'VEC3', { min, max }), va(12, 5120, 'VEC4'), va(16, 5120, 'VEC4'),
      va(20, 5122, 'VEC2'), va(24, 5122, 'VEC2'), va(28, 5123, 'VEC4'),
      { bufferView: 1, componentType: 5123, count: mesh.idx.length, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: vb.length, byteStride: STRIDE, target: 34962, name: 'BufferViewVertexND' },
      { buffer: 0, byteOffset: vb.length, byteLength: ib.length, target: 34963, name: 'BufferViewIndex' },
    ],
    buffers: [{ byteLength: bin.length, uri: `${name}.bin` }],
  };
  return { json: JSON.stringify(g, null, 1), bin };
}

// ---- SimObjects ------------------------------------------------------------

// glTF: +Y up, +Z forward.  The tracer is a thin streak along Z.
const OBJECTS = [
  {
    id: 'tracer', title: 'aircombat tracer',
    mesh: icosphere(1, 1, [0.12, 0.12, 3.0]),
    material: { name: 'tracer', doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [1, 0.8, 0.35, 1], metallicFactor: 0, roughnessFactor: 1 }, emissiveFactor: [1, 0.65, 0.2] },
  },
  {
    id: 'smoke_light', title: 'aircombat smoke light',
    mesh: icosphere(2.5, 2),
    material: { name: 'smoke_light', doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [0.75, 0.75, 0.75, 0.45], metallicFactor: 0, roughnessFactor: 1 } },
  },
  {
    id: 'smoke_dark', title: 'aircombat smoke dark',
    mesh: icosphere(3.5, 2),
    material: { name: 'smoke_dark', doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [0.08, 0.08, 0.08, 0.6], metallicFactor: 0, roughnessFactor: 1 } },
  },
  {
    id: 'fire', title: 'aircombat fire',
    mesh: icosphere(1.8, 2),
    material: { name: 'fire', doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [1, 0.45, 0.05, 0.85], metallicFactor: 0, roughnessFactor: 1 }, emissiveFactor: [1, 0.4, 0.05] },
  },
];

function simCfg(title) {
  return `; aircombat effect object
[VERSION]
major = 1
minor = 0

[fltsim.0]
title = "${title}"
model = ""
texture = ""

[General]
category = SimpleObject
`;
}

function modelXml(id) {
  return `<?xml version="1.0" encoding="utf-8" ?>
<ModelInfo>
    <LODS>
        <LOD minSize="0" ModelFile="${id}.gltf"/>
    </LODS>
</ModelInfo>
`;
}

function writeManifestAndLayout(pkg) {
  const files = [];
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else {
        const rel = path.relative(pkg, p).split(path.sep).join('/');
        if (rel === 'layout.json' || rel === 'manifest.json') continue;
        files.push({ path: rel, size: st.size, date: Math.round((st.mtimeMs / 1000 + 11644473600) * 1e7) });
      }
    }
  };
  walk(pkg);
  fs.writeFileSync(path.join(pkg, 'layout.json'), JSON.stringify({ content: files }, null, 2));
  const total = files.reduce((s, f) => s + f.size, 0);
  fs.writeFileSync(path.join(pkg, 'manifest.json'), JSON.stringify({
    dependencies: [],
    content_type: 'MISC',
    title: 'aircombat effects (tracers, smoke, fire)',
    manufacturer: 'aircombat',
    creator: 'fs2024-aircombat',
    package_version: VERSION,
    minimum_game_version: '1.37.19',
    release_notes: { neutral: { LastUpdate: new Date().toISOString().slice(0, 10), OlderHistory: '' } },
    total_package_size: String(total).padStart(20, '0'),
  }, null, 2));
}

export function build(out = OUT) {
  fs.rmSync(out, { recursive: true, force: true });
  for (const o of OBJECTS) {
    const dir = path.join(out, 'SimObjects', 'Misc', `aircombat_${o.id}`);
    fs.mkdirSync(path.join(dir, 'model'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sim.cfg'), simCfg(o.title));
    fs.writeFileSync(path.join(dir, 'model', 'model.cfg'), `[MODELS]\nnormal = ${o.id}.xml\n`);
    fs.writeFileSync(path.join(dir, 'model', `${o.id}.xml`), modelXml(o.id));
    const g = gltf(o.id, o.mesh, o.material);
    fs.writeFileSync(path.join(dir, 'model', `${o.id}.gltf`), g.json);
    fs.writeFileSync(path.join(dir, 'model', `${o.id}.bin`), g.bin);
  }
  writeManifestAndLayout(out);
  return out;
}

export const EFFECT_TITLES = Object.fromEntries(OBJECTS.map((o) => [o.id, o.title]));

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`built ${build()}`);
}
