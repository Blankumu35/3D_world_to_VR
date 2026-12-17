// Gets a downloaded model (e.g. from Sketchfab) ready for the library.
//
// Run: node tools/prepare-model.mjs <in.glb> <out.glb> [options]
//   --character      bake any skeleton into a still pose, stand it upright
//                    with its feet at y = 0, centred, so the free rigger
//                    (server/generate/autoRig.js) can give it moves
//   --scale=N        multiply the size (e.g. --scale=0.01 for a model in cm)
//   --turn=DEG       turn it about the vertical axis (to make it face +Z)
//   --tilt=DEG       turn it about the X axis (e.g. --tilt=-90 for Z-up models)
//   --ground         for a place: put its lowest point at y = 0 and centre it
//   --drop=a,b       leave out the parts (mesh nodes) with these names
//   --max-texture=N  largest texture side in pixels (default 1024)
//
// Textures go through tools/shrink-textures.mjs's rule: opaque ones become
// JPEG, see-through ones stay PNG. Needs Python 3 with Pillow.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize, prune, transformMesh, getBounds } from '@gltf-transform/functions';

const args = process.argv.slice(2);
const [input, output] = args.filter((a) => !a.startsWith('--'));
const opt = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => {
  const [k, v] = a.slice(2).split('=');
  return [k, v === undefined ? true : (k === 'drop' ? v : Number(v))];
}));
if (!input || !output) {
  console.error('usage: node tools/prepare-model.mjs <in.glb> <out.glb> [--character] [--ground] [--scale=N] [--turn=DEG] [--tilt=DEG] [--max-texture=N]');
  process.exit(1);
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(input);
const root = doc.getRoot();
await doc.transform(dequantize());
const scene = root.getDefaultScene() || root.listScenes()[0];

// ---- 4x4 column-major matrix helpers -------------------------------------
const mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
};
const rotX = (deg) => { const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; };
const rotY = (deg) => { const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; };
const scaleM = (k) => [k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1];
const translateM = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const applyPoint = (m, v) => [
  m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
  m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
  m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14]
];
const applyDir = (m, v) => {
  const o = [m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2], m[2] * v[0] + m[6] * v[1] + m[10] * v[2]];
  const l = Math.hypot(...o) || 1;
  return o.map((x) => x / l);
};

// ---- 1. Bake skins into a still pose --------------------------------------
// A skinned vertex is drawn at sum_i w_i * (jointWorld_i * inverseBind_i) * v.
// Doing that sum once, with the skeleton as it stands, gives the pose the
// model shows when nothing animates it; after that the skin can go.
let bakedSkins = 0;
for (const node of [...root.listNodes()]) {
  const skin = node.getSkin();
  const mesh = node.getMesh();
  if (!skin || !mesh) continue;
  const joints = skin.listJoints();
  const ibm = skin.getInverseBindMatrices();
  const jointMats = joints.map((j, i) => {
    const inv = ibm ? ibm.getElement(i, []) : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    return mul(j.getWorldMatrix(), inv);
  });
  const baked = mesh.clone();
  for (const prim of baked.listPrimitives()) {
    const pos = prim.getAttribute('POSITION');
    const nor = prim.getAttribute('NORMAL');
    const J = prim.getAttribute('JOINTS_0');
    const W = prim.getAttribute('WEIGHTS_0');
    if (!pos || !J || !W) continue;
    const newPos = pos.clone();
    const newNor = nor ? nor.clone() : null;
    const j = [], w = [], v = [], n = [];
    for (let i = 0; i < pos.getCount(); i++) {
      J.getElement(i, j); W.getElement(i, w); pos.getElement(i, v);
      let m = new Array(16).fill(0);
      let total = 0;
      for (let k = 0; k < 4; k++) {
        if (!w[k]) continue;
        total += w[k];
        const jm = jointMats[j[k]];
        for (let e = 0; e < 16; e++) m[e] += w[k] * jm[e];
      }
      if (!total) m = node.getWorldMatrix();
      newPos.setElement(i, applyPoint(m, v));
      if (newNor) { nor.getElement(i, n); newNor.setElement(i, applyDir(m, n)); }
    }
    prim.setAttribute('POSITION', newPos);
    if (newNor) prim.setAttribute('NORMAL', newNor);
    prim.setAttribute('JOINTS_0', null).setAttribute('WEIGHTS_0', null);
  }
  // The baked mesh is already in world space: hang it straight off the scene.
  const flat = doc.createNode(node.getName() || 'mesh').setMesh(baked);
  scene.addChild(flat);
  node.setMesh(null).setSkin(null);
  bakedSkins++;
}
root.listSkins().forEach((s) => s.dispose());
root.listAnimations().forEach((a) => a.dispose());

// ---- 2. One frame: bake every mesh node's world transform -----------------
const extra = mul(translateM(0, 0, 0), mul(rotY(opt.turn || 0), mul(rotX(opt.tilt || 0), scaleM(opt.scale || 1))));
const meshNodes = [];
const dropped = new Set(opt.drop ? String(opt.drop).split(',') : []);
scene.traverse((node) => { if (node.getMesh() && !dropped.has(node.getName())) meshNodes.push(node); });
const holder = doc.createNode('model');
for (const node of meshNodes) {
  const mesh = node.getMesh().clone();
  transformMesh(mesh, mul(extra, node.getWorldMatrix()));
  holder.addChild(doc.createNode(node.getName() || 'part').setMesh(mesh));
}
for (const child of scene.listChildren()) scene.removeChild(child);
scene.addChild(holder);
await doc.transform(prune());

// ---- 3. Stand it up, centred ----------------------------------------------
let b = getBounds(scene);
let size = b.max.map((v, i) => v - b.min[i]);
if (opt.character && size[2] > size[1] * 1.3 && size[2] > size[0]) {
  // Lying down (a Z-up export): stand it up.
  for (const node of holder.listChildren()) transformMesh(node.getMesh(), rotX(-90));
  b = getBounds(scene);
  size = b.max.map((v, i) => v - b.min[i]);
}
if (opt.character || opt.ground) {
  const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
  for (const node of holder.listChildren()) transformMesh(node.getMesh(), translateM(-cx, -b.min[1], -cz));
  b = getBounds(scene);
  size = b.max.map((v, i) => v - b.min[i]);
}

// ---- 4. Simpler materials -------------------------------------------------
// Glass-like "transmission" needs an extra render pass (an error in the
// editor without it, and slow on a headset): plain see-through instead.
for (const mat of root.listMaterials()) {
  const tr = mat.getExtension('KHR_materials_transmission');
  if (!tr) continue;
  mat.setExtension('KHR_materials_transmission', null);
  const c = mat.getBaseColorFactor();
  mat.setAlphaMode('BLEND').setBaseColorFactor([c[0], c[1], c[2], Math.min(c[3], 1 - 0.5 * tr.getTransmissionFactor())]);
}
root.listExtensionsUsed().filter((e) => e.extensionName === 'KHR_materials_transmission').forEach((e) => e.dispose());

// ---- 5. Smaller textures ----------------------------------------------------
const max = opt['max-texture'] || 1024;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-'));
let before = 0, after = 0;
for (const t of root.listTextures()) {
  const img = t.getImage();
  if (!img) continue;
  // Already small enough: leave it exactly as it is. (Re-saving a small
  // colour-palette texture as JPEG smears its colours together.)
  const sz = t.getSize();
  if (sz && Math.max(sz[0], sz[1]) <= max) continue;
  before += img.byteLength;
  const src = path.join(tmp, 'in'), dst = path.join(tmp, 'out');
  fs.writeFileSync(src, img);
  const kind = execFileSync('python3', ['-c', `
import sys
from PIL import Image
im = Image.open(sys.argv[1]); im.load()
if im.mode in ('P', 'LA', 'L', 'I;16'): im = im.convert('RGBA')
alpha = im.mode == 'RGBA' and im.getchannel('A').getextrema()[0] < 250
m = int(sys.argv[3])
if max(im.size) > m: im = im.resize((max(1, m * im.width // max(im.size)), max(1, m * im.height // max(im.size))), Image.LANCZOS)
if alpha: im.save(sys.argv[2], 'PNG'); print('png')
else: im.convert('RGB').save(sys.argv[2], 'JPEG', quality=85); print('jpeg')
`, src, dst, String(max)]).toString().trim();
  const out = fs.readFileSync(dst);
  after += out.length;
  t.setImage(new Uint8Array(out)).setMimeType(kind === 'png' ? 'image/png' : 'image/jpeg');
}
fs.rmSync(tmp, { recursive: true, force: true });

await io.write(output, doc);
let tris = 0;
root.listMeshes().forEach((m) => m.listPrimitives().forEach((p) => {
  const i = p.getIndices();
  tris += (i ? i.getCount() : p.getAttribute('POSITION').getCount()) / 3;
}));
console.log(`${path.basename(output)}: ${size.map((s) => s.toFixed(2)).join(' x ')} m, ${Math.round(tris)} triangles, ` +
  `${bakedSkins} skin(s) baked, textures ${(before / 1e6).toFixed(1)} -> ${(after / 1e6).toFixed(1)} MB, file ${(fs.statSync(output).size / 1e6).toFixed(2)} MB`);
