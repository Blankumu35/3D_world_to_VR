// Prepares apps/web/public/assets/objects/super_human.glb from the Sketchfab
// download (see README Credits). Run: node tools/fix-super-human.mjs <in.glb> <still.glb>
// then shrink its textures: node tools/shrink-textures.mjs <still.glb> <out.glb> 1024
// (needs Python 3 with Pillow).
// One-off fix for injured_super_human__male.glb (Sketchfab, CC-BY 4.0):
// its body is in centimetres and upside down, its hair, beard and eyebrows
// in metres, upright and mirrored, held together by a skeleton that standard
// glTF viewers don't draw the same way. This writes a still model in metres,
// standing up, 1.8 m tall, facing +Z, with no skeleton, for the free rigger.
import fs from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, dedup, dequantize } from '@gltf-transform/functions';

const [, , input, output] = process.argv;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.readBinary(new Uint8Array(fs.readFileSync(input)));
await doc.transform(dequantize());
const root = doc.getRoot();
const scene = root.listScenes()[0];
const meshNodes = [];
scene.traverse((n) => { if (n.getMesh()) meshNodes.push(n); });

const done = new Set();
for (const node of meshNodes) {
  for (const prim of node.getMesh().listPrimitives()) {
    const pos = prim.getAttribute('POSITION');
    if (done.has(pos)) continue;
    done.add(pos);
    const big = Math.max(...pos.getMax([]).map(Math.abs), ...pos.getMin([]).map(Math.abs)) > 50;
    // Body (cm, upside down): turn half over about X. Hair (m): mirror in X.
    const f = big ? (v) => [v[0] * 0.001, -v[1] * 0.001, -v[2] * 0.001] : (v) => [-v[0], v[1], v[2]];
    const fd = big ? (v) => [v[0], -v[1], -v[2]] : (v) => [-v[0], v[1], v[2]];
    const v = [];
    for (let i = 0; i < pos.getCount(); i++) { pos.getElement(i, v); pos.setElement(i, f(v)); }
    const nrm = prim.getAttribute('NORMAL');
    if (nrm) for (let i = 0; i < nrm.getCount(); i++) { nrm.getElement(i, v); nrm.setElement(i, fd(v)); }
    const tan = prim.getAttribute('TANGENT');
    if (tan) for (let i = 0; i < tan.getCount(); i++) {
      tan.getElement(i, v);
      const d = fd(v);
      tan.setElement(i, [d[0], d[1], d[2], big ? v[3] : -v[3]]);
    }
    if (!big) {
      // Mirroring turns triangles inside out; turn them back.
      const idx = prim.getIndices();
      for (let t = 0; t + 2 < idx.getCount(); t += 3) {
        const b = idx.getScalar(t + 1);
        idx.setScalar(t + 1, idx.getScalar(t + 2));
        idx.setScalar(t + 2, b);
      }
    }
    prim.setAttribute('JOINTS_0', null);
    prim.setAttribute('WEIGHTS_0', null);
  }
}

// A flat scene, no skeleton or clips.
const flat = doc.createNode('SuperHuman');
for (const node of meshNodes) flat.addChild(doc.createNode(node.getName()).setMesh(node.getMesh()));
scene.listChildren().forEach((c) => scene.removeChild(c));
scene.addChild(flat);
root.listAnimations().forEach((a) => a.dispose());
root.listSkins().forEach((s) => s.dispose());
await doc.transform(prune(), dedup());

// 1.8 m tall, feet on the ground, in the middle.
let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
for (const a of done) { const mn = a.getMin([]), mx = a.getMax([]); for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], mn[k]); hi[k] = Math.max(hi[k], mx[k]); } }
const k = 1.8 / (hi[1] - lo[1]);
const c = [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
for (const a of done) { const v = []; for (let i = 0; i < a.getCount(); i++) { a.getElement(i, v); a.setElement(i, [(v[0] - c[0]) * k, (v[1] - c[1]) * k, (v[2] - c[2]) * k]); } }
console.log('scaled by', k.toFixed(3), '->', ((hi[0] - lo[0]) * k).toFixed(2), 'x 1.80 x', ((hi[2] - lo[2]) * k).toFixed(2), 'm');
fs.writeFileSync(output, await io.writeBinary(doc));
