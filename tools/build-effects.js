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
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// output folder; a path on the command line only when run as a script
const RUN_AS_SCRIPT = import.meta.url === `file://${process.argv[1]}`;
const OUT = (RUN_AS_SCRIPT && process.argv[2]) || path.join(ROOT, 'build', 'aircombat');
const VERSION = '0.4.0';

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

// Three crossed squares (the XY, YZ and XZ planes) with UVs: with a soft
// round alpha texture this reads as a puff from every direction.  stretch
// scales the axes (the tracer is long along Z).
function crossQuads(r, stretch = [1, 1, 1]) {
  const pos = [], nor = [], uv = [], idx = [];
  const planes = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]], // XY plane, normal Z
    [[0, 0, 1], [0, 1, 0], [1, 0, 0]], // ZY plane, normal X
    [[1, 0, 0], [0, 0, 1], [0, 1, 0]], // XZ plane, normal Y
  ];
  for (const [a, b, n] of planes) {
    const base = pos.length;
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push([0, 1, 2].map((k) => (a[k] * s + b[k] * t) * r * stretch[k]));
      nor.push(n);
      uv.push([(s + 1) / 2, (1 - t) / 2]);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { pos, nor, uv, idx };
}

// ---- textures -------------------------------------------------------------

// value noise for a cloudy look
function noise2(seed) {
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const G = 16, grid = Array.from({ length: G * G }, rnd);
  const at = (x, y) => grid[((y % G) + G) % G * G + ((x % G) + G) % G];
  return (u, v) => {
    const x = u * G, y = v * G, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a0 = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
    const a1 = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
    return a0 + (a1 - a0) * sy;
  };
}

// RGBA bytes, size x size: a soft round blob.  kind: 'smoke' | 'fire' | 'tracer' | 'dot'
function blob(size, kind, seed) {
  const n1 = noise2(seed), n2 = noise2(seed + 7);
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size;
      const dx = u - 0.5, dy = v - 0.5;
      const r = Math.hypot(dx, dy) * 2; // 0 centre .. 1 edge
      const cloud = 0.6 * n1(u, v) + 0.4 * n2(u * 2, v * 2);
      let a, c = [255, 255, 255];
      if (kind === 'dot') {
        // a dark, nearly hard-edged disc: a far aircraft as a speck
        a = Math.min(1, Math.max(0, (1 - r) * 5));
        c = [38, 40, 44];
      } else if (kind === 'tracer') {
        // hot core, soft glow, sharp along the streak (U across, V along)
        const across = Math.abs(dx) * 2, along = Math.abs(dy) * 2;
        a = Math.max(0, 1 - across * 1.7) ** 1.4 * Math.max(0, 1 - along ** 4);
        c = [255, Math.round(200 + 55 * (1 - across)), Math.round(120 + 135 * Math.max(0, 1 - across * 3))];
      } else {
        const edge = Math.max(0, 1 - r) ** 1.3;
        a = Math.min(1, edge * (0.55 + 0.9 * cloud));
        if (kind === 'fire') c = [255, Math.round(90 + 150 * Math.max(0, 1 - r * 1.8)), Math.round(20 + 80 * Math.max(0, 1 - r * 3))];
        else { const g = Math.round(200 + 55 * cloud); c = [g, g, g]; }
      }
      const o = (y * size + x) * 4;
      px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = Math.round(255 * Math.max(0, Math.min(1, a)));
    }
  }
  return px;
}

// DXT5 DDS with mipmaps plus the .json MSFS keeps beside each texture
function writeDds(dir, name, size, rgba) {
  fs.mkdirSync(dir, { recursive: true });
  const raw = path.join(dir, `${name}.rgba`);
  fs.writeFileSync(raw, rgba);
  try {
    execFileSync('magick', ['-size', `${size}x${size}`, '-depth', '8', `rgba:${raw}`,
      '-define', 'dds:compression=dxt5', '-define', 'dds:mipmaps=8', path.join(dir, name)]);
  } finally {
    fs.rmSync(raw, { force: true });
  }
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({
    Version: 2, SourceFileDate: Math.round((Date.now() / 1000 + 11644473600) * 1e7),
    Flags: ['FL_BITMAP_COMPRESSION', 'FL_BITMAP_MIPMAP', 'FL_BITMAP_QUALITY_HIGH'],
  }));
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

function gltf(name, mesh, material, texture = null) {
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
    // TEXCOORD_0 (f16), TEXCOORD_1 = 0, COLOR_0 = white (f16 x4)
    const [tu, tv] = mesh.uv ? mesh.uv[i] : [0, 0];
    vb.writeUInt16LE(half(tu), o + 20); vb.writeUInt16LE(half(tv), o + 22);
    vb.writeUInt16LE(0, o + 24); vb.writeUInt16LE(0, o + 26);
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
  if (texture) {
    g.images = [{ uri: texture, extras: 'ASOBO_image_converted_meta' }];
    g.textures = [{ extensions: { MSFT_texture_dds: { source: 0 } } }];
    g.extensionsUsed.push('MSFT_texture_dds');
    g.extensionsRequired = ['MSFT_texture_dds'];
  }
  return { json: JSON.stringify(g, null, 1), bin };
}

// ---- SimObjects ------------------------------------------------------------

// glTF: +Y up, +Z forward.  The tracer is a streak along Z.
const tex = { baseColorTexture: { index: 0 } };
const OBJECTS = [
  {
    id: 'tracer', title: 'aircombat tracer', texture: 'TRACER.PNG.DDS', tex: 'tracer',
    mesh: crossQuads(1, [0.25, 0.25, 3.0]),
    material: { name: 'tracer', doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { ...tex, baseColorFactor: [1, 0.85, 0.5, 1], metallicFactor: 0, roughnessFactor: 1 }, emissiveTexture: { index: 0 }, emissiveFactor: [1, 0.7, 0.3] },
  },
  {
    id: 'smoke_light', title: 'aircombat smoke light', texture: 'SMOKE.PNG.DDS', tex: 'smoke',
    mesh: crossQuads(3),
    material: { name: 'smoke_light', doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { ...tex, baseColorFactor: [0.85, 0.85, 0.85, 0.55], metallicFactor: 0, roughnessFactor: 1 } },
  },
  {
    id: 'smoke_dark', title: 'aircombat smoke dark', texture: 'SMOKE.PNG.DDS', tex: 'smoke',
    mesh: crossQuads(4.5),
    material: { name: 'smoke_dark', doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { ...tex, baseColorFactor: [0.1, 0.1, 0.1, 0.75], metallicFactor: 0, roughnessFactor: 1 } },
  },
  {
    // spotting dot: placed on the line of sight to a far aircraft (the
    // XY quad faces back along +Z, which aircombat points at the target)
    id: 'dot', title: 'aircombat dot', texture: 'DOT.PNG.DDS', tex: 'dot',
    mesh: crossQuads(3.0), // ~3.5 px at 10 km on a 1080p screen (the dot sits 1.75 km ahead)
    material: { name: 'dot', doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { ...tex, baseColorFactor: [1, 1, 1, 0.95], metallicFactor: 0, roughnessFactor: 1 } },
  },
  {
    id: 'fire', title: 'aircombat fire', texture: 'FIRE.PNG.DDS', tex: 'fire',
    mesh: crossQuads(2.2),
    material: { name: 'fire', doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { ...tex, baseColorFactor: [1, 1, 1, 0.9], metallicFactor: 0, roughnessFactor: 1 }, emissiveTexture: { index: 0 }, emissiveFactor: [1, 0.8, 0.5] },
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
    title: 'aircombat (effects and toolbar panel)',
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
    writeDds(path.join(dir, 'texture'), o.texture, 128, blob(128, o.tex, o.id.length * 31 + 5));
    fs.writeFileSync(path.join(dir, 'texture', 'texture.cfg'), '[fltsim]\n');
    const g = gltf(o.id, o.mesh, o.material, o.texture);
    fs.writeFileSync(path.join(dir, 'model', `${o.id}.gltf`), g.json);
    fs.writeFileSync(path.join(dir, 'model', `${o.id}.bin`), g.bin);
  }
  // the toolbar panel: its html_ui files, and the panel definition once it
  // has been built with the SDK (panel/README.md)
  const panel = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'panel');
  fs.cpSync(path.join(panel, 'html_ui'), path.join(out, 'html_ui'), { recursive: true });
  const spb = path.join(panel, 'prebuilt', 'InGamePanel_Aircombat.spb');
  if (fs.existsSync(spb)) {
    fs.mkdirSync(path.join(out, 'InGamePanels'), { recursive: true });
    fs.copyFileSync(spb, path.join(out, 'InGamePanels', 'InGamePanel_Aircombat.spb'));
  }
  writeManifestAndLayout(out);
  return out;
}

export const PANEL_BUILT = fs.existsSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'panel', 'prebuilt', 'InGamePanel_Aircombat.spb'));

export const EFFECT_TITLES = Object.fromEntries(OBJECTS.map((o) => [o.id, o.title]));

if (RUN_AS_SCRIPT) {
  console.log(`built ${build()}`);
}
