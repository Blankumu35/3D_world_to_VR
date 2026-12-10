// Shape-fitted collision for placed objects and environments.
//
// Each model's real triangles are turned into layered height columns (see
// heightColumns.js): over every small square of its footprint, the solid
// height ranges stacked above it. Characters use them to bump into the
// parts that are at their height, stand on whatever top is under their
// feet (a car roof, a classroom floor, a stair), walk under tables, and
// fall off edges.
//
// Columns are stored relative to the model's position, so moving it
// doesn't need a rebuild; turning or resizing it does (see shapeKey).
// Animated (skinned) parts use their bounding box, since their vertices
// only take their final shape on the GPU.

import * as pc from 'playcanvas';
import { rasterize, forEachSpanInCircle } from './heightColumns.js';

export { forEachSpanInCircle };

// How fine the columns are: objects get up to 64 cells along their longer
// side (at least 5 cm each); environments up to 600 (15 cm to 1 m each).
export const OBJECT_DETAIL = { cells: 64, minCell: 0.05 };
export const ENVIRONMENT_DETAIL = { cells: 600, minCell: 0.15, maxCell: 1 };

/** Changes when the model's shape in the world changes (not when it just moves). */
export function shapeKey(record) {
  const [rx, ry, rz] = record.rotation;
  return `${rx.toFixed(1)},${ry.toFixed(1)},${rz.toFixed(1)}|${record.scaleLevel}|${record.baseScale}`;
}

// Reads a mesh's vertex positions straight from its vertex buffer, as
// floats. Handles compressed (quantised) positions (glTF
// KHR_mesh_quantization, e.g. 16-bit integers), which Mesh.getPositions
// can't read back. The dequantising scale is in the node's transform.
const READERS = {
  [pc.TYPE_FLOAT32]: [4, (dv, o) => dv.getFloat32(o, true), 1],
  [pc.TYPE_INT16]: [2, (dv, o) => dv.getInt16(o, true), 32767],
  [pc.TYPE_UINT16]: [2, (dv, o) => dv.getUint16(o, true), 65535],
  [pc.TYPE_INT8]: [1, (dv, o) => dv.getInt8(o), 127],
  [pc.TYPE_UINT8]: [1, (dv, o) => dv.getUint8(o), 255]
};

export function readPositions(mesh) {
  const vb = mesh.vertexBuffer;
  const storage = vb?.storage;
  const el = vb?.format?.elements?.find((e) => e.name === pc.SEMANTIC_POSITION);
  const reader = el && READERS[el.dataType];
  if (!storage || !reader) return null;
  const [size, get, max] = reader;
  const dv = new DataView(storage instanceof ArrayBuffer ? storage : storage.buffer, storage.byteOffset || 0);
  const n = vb.numVertices;
  const out = new Float32Array(n * 3);
  // Normalised integers map to -1..1 (0..1 unsigned); the most negative
  // signed value is clamped to -1, as glTF says.
  const read = el.normalize ? (o) => Math.max(-1, get(dv, o) / max) : (o) => get(dv, o);
  for (let v = 0; v < n; v++) {
    const o = el.offset + v * el.stride;
    if (o + size * 3 > dv.byteLength) break;
    out[v * 3] = read(o);
    out[v * 3 + 1] = read(o + size);
    out[v * 3 + 2] = read(o + 2 * size);
  }
  return out;
}

export function readIndices(mesh) {
  const ib = mesh.indexBuffer?.[0];
  const storage = ib?.storage;
  if (!storage) return null;
  const buffer = storage instanceof ArrayBuffer ? storage : storage.buffer;
  const offset = storage.byteOffset || 0;
  const n = ib.numIndices;
  if (ib.format === pc.INDEXFORMAT_UINT32) return new Uint32Array(buffer, offset, n);
  if (ib.format === pc.INDEXFORMAT_UINT8) return new Uint8Array(buffer, offset, n);
  return new Uint16Array(buffer, offset, n);
}

/**
 * The model's triangles in world space, relative to its position, ready for
 * rasterize(). skip(meshInstance) leaves parts out (a ground sheet).
 * @returns {{ tris: Float32Array, boxes: Float32Array, minX, maxX, minZ, maxZ }|null}
 */
export function collectTriangles(entity, skip = null) {
  const origin = entity.getPosition().clone();
  const chunks = [];
  const boxes = [];
  let total = 0;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const grow = (x, z) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };
  const tmp = new pc.Vec3();
  const out = new pc.Vec3();

  entity.findComponents('render').forEach((render) => {
    render.meshInstances.forEach((mi) => {
      if (skip?.(mi) || !mi.visible) return; // hidden: everything in it was taken out
      const mesh = mi.mesh;
      const positions = mi.skinInstance ? null : readPositions(mesh);
      const n = positions ? positions.length / 3 : 0;
      if (!n) {
        const b = mi.aabb;
        const box = [b.center.x - b.halfExtents.x - origin.x, b.center.x + b.halfExtents.x - origin.x,
          b.center.z - b.halfExtents.z - origin.z, b.center.z + b.halfExtents.z - origin.z,
          b.center.y - b.halfExtents.y - origin.y, b.center.y + b.halfExtents.y - origin.y];
        boxes.push(...box);
        grow(box[0], box[2]);
        grow(box[1], box[3]);
        return;
      }
      const m = mi.node.getWorldTransform();
      const w = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        tmp.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
        m.transformPoint(tmp, out);
        w[i * 3] = out.x - origin.x;
        w[i * 3 + 1] = out.y - origin.y;
        w[i * 3 + 2] = out.z - origin.z;
        grow(w[i * 3], w[i * 3 + 2]);
      }
      const prim = mesh.primitive?.[0] || {};
      if (prim.type !== undefined && prim.type !== pc.PRIMITIVE_TRIANGLES) return; // lines, points
      const idx = readIndices(mesh);
      const base = prim.base || 0;
      let count = idx ? Math.min(prim.count ?? idx.length, idx.length - base) : Math.min(prim.count ?? n, n - base);
      count -= count % 3;
      const t = new Float32Array(count * 3);
      for (let k = 0; k < count; k++) {
        const v = (idx ? idx[base + k] : base + k) * 3;
        if (v + 2 >= w.length) continue;
        t[k * 3] = w[v];
        t[k * 3 + 1] = w[v + 1];
        t[k * 3 + 2] = w[v + 2];
      }
      chunks.push(t);
      total += t.length;
    });
  });
  if (!Number.isFinite(minX)) return null;
  const tris = new Float32Array(total);
  let o = 0;
  for (const c of chunks) {
    tris.set(c, o);
    o += c.length;
  }
  return { tris, boxes: Float32Array.from(boxes), minX, maxX, minZ, maxZ };
}

/** Height columns for a (small) object, built straight away. */
export function buildColumns(entity, skip = null) {
  const input = collectTriangles(entity, skip);
  return input ? rasterize(input, OBJECT_DETAIL) : null;
}

/**
 * The object's 8 corners of its own (unrotated) bounding box, in world
 * space: a box that turns with the object, for the selection outline.
 * Null when it has animated parts (their box comes from the GPU pose).
 * skip(meshInstance) leaves parts out (e.g. a ground sheet under a model).
 */
export function orientedCorners(entity, skip = null) {
  const inv = new pc.Mat4().copy(entity.getWorldTransform()).invert();
  const toLocal = new pc.Mat4();
  const min = new pc.Vec3(Infinity, Infinity, Infinity);
  const max = new pc.Vec3(-Infinity, -Infinity, -Infinity);
  const p = new pc.Vec3();
  const q = new pc.Vec3();
  let skinned = false;
  entity.findComponents('render').forEach((render) => {
    render.meshInstances.forEach((mi) => {
      if (skip?.(mi)) return;
      if (mi.skinInstance) {
        skinned = true;
        return;
      }
      toLocal.mul2(inv, mi.node.getWorldTransform());
      const { center, halfExtents: h } = mi.mesh.aabb;
      for (let c = 0; c < 8; c++) {
        p.set(center.x + (c & 1 ? h.x : -h.x), center.y + (c & 2 ? h.y : -h.y), center.z + (c & 4 ? h.z : -h.z));
        toLocal.transformPoint(p, q);
        min.min(q);
        max.max(q);
      }
    });
  });
  if (skinned || !Number.isFinite(min.x)) return null;
  const world = entity.getWorldTransform();
  const corners = [];
  for (let c = 0; c < 8; c++) {
    const local = new pc.Vec3(c & 1 ? max.x : min.x, c & 2 ? max.y : min.y, c & 4 ? max.z : min.z);
    corners.push(world.transformPoint(local, new pc.Vec3()));
  }
  return corners;
}

/** The 12 edges of a box from orientedCorners, as pairs of corner indices. */
export const BOX_EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7], // along x
  [0, 2], [1, 3], [4, 6], [5, 7], // along y
  [0, 4], [1, 5], [2, 6], [3, 7] // along z
];
