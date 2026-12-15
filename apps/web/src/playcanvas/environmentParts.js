import * as pc from 'playcanvas';
import { readPositions, readIndices } from './collisionShape.js';

/**
 * Taking a thing (a car, a boat, a lamp post…) out of an environment so it
 * becomes an object of its own.
 *
 * Environments from the web are rarely split into tidy named parts: a city
 * often has every car, sign and bench merged into a few big meshes, one per
 * material. So a "thing" is found from its geometry instead:
 *   1. the click is traced to the exact triangle it hit;
 *   2. that triangle's connected piece is found (triangles sharing corners);
 *   3. other pieces lying wholly inside the box around it, plus a margin, are
 *      added (a car's wheels, windows and lights are separate pieces).
 * The piece the click hit is the "seed": { mesh, triangle }, numbered in the
 * environment's original file, so a saved world can repeat the same steps
 * when it's opened again.
 *
 * The thing gets its own copy of the vertices it uses, and the environment
 * stops drawing those triangles (a new index list over its own vertices; the
 * model file loaded from the library is never changed).
 */

// Biggest thing that can be taken out (metres across, flat): a bus or a
// plane fits; a whole building or the street doesn't.
export const MAX_PART_SIZE = 40;

/** How far around the clicked piece to gather the rest of the thing. */
export const PART_REACH = {
  piece: null, // just the piece you clicked
  thing: { share: 0.1, min: 0.15 },
  more: { share: 0.3, min: 0.5 }
};

const indexes = new WeakMap();

/** Every mesh instance of the environment, in file order (the seed's numbering). */
export function partIndex(entity) {
  let index = indexes.get(entity);
  if (!index) {
    const parts = [];
    entity.findComponents('render').forEach((render) => render.meshInstances.forEach((mi) => parts.push({ mi })));
    index = { parts };
    indexes.set(entity, index);
  }
  return index;
}

/**
 * Reads a mesh instance's triangles once (from the mesh it had when the
 * environment loaded) and splits them into connected pieces. World-space
 * positions and piece boxes are refreshed if the environment has moved.
 */
function prepare(part) {
  if (!part.ready) {
    part.ready = true;
    const mi = part.mi;
    const mesh = mi.mesh;
    const prim = mesh?.primitive?.[0] || {};
    if (!mesh || mi.skinInstance || mi.morphInstance || (prim.type !== undefined && prim.type !== pc.PRIMITIVE_TRIANGLES)) {
      part.unusable = true;
      return part;
    }
    const positions = readPositions(mesh);
    if (!positions) {
      part.unusable = true;
      return part;
    }
    const n = positions.length / 3;
    const idx = readIndices(mesh);
    const base = prim.base || 0;
    let count = idx ? Math.min(prim.count ?? idx.length, idx.length - base) : Math.min(prim.count ?? n, n - base);
    count -= count % 3;
    const tris = new Uint32Array(count);
    for (let k = 0; k < count; k++) tris[k] = idx ? idx[base + k] : base + k;

    part.origMesh = mesh;
    part.positions = positions;
    part.tris = tris;
    part.triCount = count / 3;
    part.removed = new Uint8Array(part.triCount);
    findPieces(part);
  }
  if (!part.unusable) refreshWorld(part);
  return part;
}

/** Union-find over corners welded by position (vertices split at UV seams count as one). */
function findPieces(part) {
  const { positions: p, tris, triCount } = part;
  const n = p.length / 3;
  let lo = [Infinity, Infinity, Infinity];
  let hi = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < n; v++) {
    for (let a = 0; a < 3; a++) {
      const c = p[v * 3 + a];
      if (c < lo[a]) lo[a] = c;
      if (c > hi[a]) hi[a] = c;
    }
  }
  const tol = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-5 || 1e-7;
  const weld = new Int32Array(n);
  const seen = new Map();
  for (let v = 0; v < n; v++) {
    const key = `${Math.round(p[v * 3] / tol)},${Math.round(p[v * 3 + 1] / tol)},${Math.round(p[v * 3 + 2] / tol)}`;
    let w = seen.get(key);
    if (w === undefined) {
      w = v;
      seen.set(key, v);
    }
    weld[v] = w;
  }
  const parent = new Int32Array(n);
  for (let v = 0; v < n; v++) parent[v] = v;
  const find = (v) => {
    while (parent[v] !== v) {
      parent[v] = parent[parent[v]];
      v = parent[v];
    }
    return v;
  };
  const union = (a, b) => {
    a = find(a);
    b = find(b);
    if (a !== b) parent[a] = b;
  };
  for (let t = 0; t < triCount; t++) {
    const a = weld[tris[t * 3]];
    union(a, weld[tris[t * 3 + 1]]);
    union(a, weld[tris[t * 3 + 2]]);
  }
  const ids = new Map();
  const triPiece = new Int32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const root = find(weld[tris[t * 3]]);
    let id = ids.get(root);
    if (id === undefined) {
      id = ids.size;
      ids.set(root, id);
    }
    triPiece[t] = id;
  }
  part.triPiece = triPiece;
  part.pieceCount = ids.size;
  part.pieceGone = new Uint8Array(ids.size);
}

function refreshWorld(part) {
  const m = part.mi.node.getWorldTransform();
  const key = Array.from(m.data, (x) => x.toFixed(5)).join(',');
  if (part.worldKey === key) return;
  part.worldKey = key;
  const { positions: p, tris, triCount, triPiece, pieceCount } = part;
  const n = p.length / 3;
  const w = new Float32Array(n * 3);
  const tmp = new pc.Vec3();
  const out = new pc.Vec3();
  for (let v = 0; v < n; v++) {
    tmp.set(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);
    m.transformPoint(tmp, out);
    w[v * 3] = out.x;
    w[v * 3 + 1] = out.y;
    w[v * 3 + 2] = out.z;
  }
  part.world = w;
  // Piece boxes: min x, y, z then max x, y, z.
  const box = new Float32Array(pieceCount * 6);
  for (let i = 0; i < pieceCount; i++) {
    box.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], i * 6);
  }
  for (let t = 0; t < triCount; t++) {
    const b = triPiece[t] * 6;
    for (let k = 0; k < 3; k++) {
      const v = tris[t * 3 + k] * 3;
      for (let a = 0; a < 3; a++) {
        const c = w[v + a];
        if (c < box[b + a]) box[b + a] = c;
        if (c > box[b + 3 + a]) box[b + 3 + a] = c;
      }
    }
  }
  part.pieceBox = box;
}

/**
 * The triangle a camera ray hits first in the environment.
 * @returns {{ mesh: number, triangle: number, distance: number }|null}
 */
export function raycastEnvironment(entity, ray) {
  const { parts } = partIndex(entity);
  const candidates = [];
  const hit = new pc.Vec3();
  parts.forEach((part, i) => {
    if (!part.mi.visible || part.unusable) return;
    if (part.mi.aabb.intersectsRay(ray, hit)) candidates.push({ i, entry: hit.distance(ray.origin) });
  });
  candidates.sort((a, b) => a.entry - b.entry);

  const o = ray.origin;
  const d = ray.direction;
  let best = null;
  for (const { i, entry } of candidates) {
    if (best && entry > best.distance) break;
    const part = prepare(parts[i]);
    if (part.unusable) continue;
    const { world: w, tris, triCount, removed } = part;
    for (let t = 0; t < triCount; t++) {
      if (removed[t]) continue;
      const dist = rayTriangle(o, d, w, tris[t * 3] * 3, tris[t * 3 + 1] * 3, tris[t * 3 + 2] * 3);
      if (dist !== null && (!best || dist < best.distance)) best = { mesh: i, triangle: t, distance: dist };
    }
  }
  return best;
}

// Möller–Trumbore, both faces.
function rayTriangle(o, d, w, a, b, c) {
  const e1x = w[b] - w[a], e1y = w[b + 1] - w[a + 1], e1z = w[b + 2] - w[a + 2];
  const e2x = w[c] - w[a], e2y = w[c + 1] - w[a + 1], e2z = w[c + 2] - w[a + 2];
  const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  const tx = o.x - w[a], ty = o.y - w[a + 1], tz = o.z - w[a + 2];
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < 0 || u > 1) return null;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (d.x * qx + d.y * qy + d.z * qz) * inv;
  if (v < 0 || u + v > 1) return null;
  const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return dist > 1e-4 ? dist : null;
}

/**
 * Gathers the thing around a seed triangle.
 * @returns {{ ok: true, members: Map<number, Set<number>>, box: number[], triCount: number }
 *         | { ok: false, reason: string }}
 */
export function selectPart(entity, seed, reach = 'thing') {
  const { parts } = partIndex(entity);
  const first = parts[seed.mesh] && prepare(parts[seed.mesh]);
  if (!first || first.unusable || seed.triangle >= first.triCount) return { ok: false, reason: 'missing' };
  if (first.removed[seed.triangle]) return { ok: false, reason: 'gone' };

  const members = new Map([[seed.mesh, new Set([first.triPiece[seed.triangle]])]]);
  let box = Array.from(first.pieceBox.subarray(first.triPiece[seed.triangle] * 6, first.triPiece[seed.triangle] * 6 + 6));
  if (flatSize(box) > MAX_PART_SIZE) return { ok: false, reason: 'too-big' };

  const spec = PART_REACH[reach];
  for (let round = 0; spec && round < 3; round++) {
    const size = Math.max(box[3] - box[0], box[4] - box[1], box[5] - box[2]);
    const m = Math.max(spec.min, size * spec.share);
    const grow = [box[0] - m, box[1] - m, box[2] - m, box[3] + m, box[4] + m, box[5] + m];
    const next = box.slice();
    let added = 0;
    parts.forEach((part, i) => {
      if (!part.mi.visible || part.unusable) return;
      const a = part.mi.aabb;
      if (a.center.x + a.halfExtents.x < grow[0] || a.center.x - a.halfExtents.x > grow[3]) return;
      if (a.center.y + a.halfExtents.y < grow[1] || a.center.y - a.halfExtents.y > grow[4]) return;
      if (a.center.z + a.halfExtents.z < grow[2] || a.center.z - a.halfExtents.z > grow[5]) return;
      prepare(part);
      if (part.unusable) return;
      const pb = part.pieceBox;
      for (let k = 0; k < part.pieceCount; k++) {
        if (part.pieceGone[k]) continue;
        const o = k * 6;
        if (pb[o] < grow[0] || pb[o + 1] < grow[1] || pb[o + 2] < grow[2]) continue;
        if (pb[o + 3] > grow[3] || pb[o + 4] > grow[4] || pb[o + 5] > grow[5]) continue;
        let set = members.get(i);
        if (!set) members.set(i, (set = new Set()));
        if (set.has(k)) continue;
        set.add(k);
        added++;
        for (let a = 0; a < 3; a++) {
          next[a] = Math.min(next[a], pb[o + a]);
          next[a + 3] = Math.max(next[a + 3], pb[o + 3 + a]);
        }
      }
    });
    if (flatSize(next) > MAX_PART_SIZE) break; // gathered too much: keep what we had
    box = next;
    if (!added) break;
  }

  let triCount = 0;
  members.forEach((pieces, i) => {
    const part = parts[i];
    for (let t = 0; t < part.triCount; t++) if (!part.removed[t] && pieces.has(part.triPiece[t])) triCount++;
  });
  return { ok: true, members, box, triCount };
}

function flatSize(box) {
  return Math.max(box[3] - box[0], box[5] - box[2]);
}

/**
 * Makes the selected thing an entity of its own: a root at the middle of
 * its footprint, turned so its long side points along +Z (the way vehicles
 * drive), holding a "body" (turned round by "front is the other end") with
 * one child per mesh it came from.
 */
export function buildPartEntity(app, entity, selection, name) {
  const { parts } = partIndex(entity);
  const device = app.graphicsDevice;

  // Which way it's long: the turn whose flat box is smallest.
  const pts = [];
  selection.members.forEach((pieces, i) => {
    const part = parts[i];
    for (let t = 0; t < part.triCount; t++) {
      if (part.removed[t] || !pieces.has(part.triPiece[t])) continue;
      const v = part.tris[t * 3] * 3;
      pts.push(part.world[v], part.world[v + 2]);
    }
  });
  const step = Math.max(1, Math.floor(pts.length / 2 / 4000));
  let bestArea = Infinity;
  let bestAngle = 0;
  for (let deg = 0; deg < 90; deg++) {
    const th = (deg * Math.PI) / 180;
    const c = Math.cos(th);
    const s = Math.sin(th);
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (let k = 0; k < pts.length; k += 2 * step) {
      const a = pts[k] * c + pts[k + 1] * s;
      const b = -pts[k] * s + pts[k + 1] * c;
      if (a < a0) a0 = a;
      if (a > a1) a1 = a;
      if (b < b0) b0 = b;
      if (b > b1) b1 = b;
    }
    const area = (a1 - a0) * (b1 - b0);
    if (area < bestArea - 1e-9) {
      bestArea = area;
      bestAngle = deg;
    }
  }
  // Candidate forward directions: the box's two axes; take the longer one.
  const th = (bestAngle * Math.PI) / 180;
  const axes = [
    [Math.cos(th), Math.sin(th)],
    [-Math.sin(th), Math.cos(th)]
  ];
  const extent = ([fx, fz]) => {
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < pts.length; k += 2 * step) {
      const a = pts[k] * fx + pts[k + 1] * fz;
      if (a < lo) lo = a;
      if (a > hi) hi = a;
    }
    return [lo, hi];
  };
  const [ext0, ext1] = axes.map(extent);
  const [fx, fz] = ext0[1] - ext0[0] >= ext1[1] - ext1[0] ? axes[0] : axes[1];
  const rx = -fz;
  const rz = fx;
  const [fLo, fHi] = extent([fx, fz]);
  const [rLo, rHi] = extent([rx, rz]);
  const midF = (fLo + fHi) / 2;
  const midR = (rLo + rHi) / 2;
  const yaw = (Math.atan2(fx, fz) * 180) / Math.PI;

  const root = new pc.Entity(name);
  root.setPosition(fx * midF + rx * midR, selection.box[1], fz * midF + rz * midR);
  root.setEulerAngles(0, yaw, 0);
  const body = new pc.Entity('body');
  root.addChild(body);
  app.root.addChild(root);
  const toBody = new pc.Mat4().copy(body.getWorldTransform()).invert();

  selection.members.forEach((pieces, i) => {
    const part = parts[i];
    const keep = [];
    for (let t = 0; t < part.triCount; t++) {
      if (!part.removed[t] && pieces.has(part.triPiece[t])) keep.push(t);
    }
    if (!keep.length) return;
    const mesh = copyTriangles(device, part, keep);
    const child = new pc.Entity(`piece-${i}`);
    body.addChild(child);
    const local = new pc.Mat4().mul2(toBody, part.mi.node.getWorldTransform());
    const scale = local.getScale(new pc.Vec3());
    const d = local.data;
    const det = d[0] * (d[5] * d[10] - d[6] * d[9]) - d[1] * (d[4] * d[10] - d[6] * d[8]) + d[2] * (d[4] * d[9] - d[5] * d[8]);
    if (det < 0) scale.x = -scale.x; // mirrored in the file
    child.setLocalPosition(local.getTranslation(new pc.Vec3()));
    child.setLocalRotation(new pc.Quat().setFromMat4(local));
    child.setLocalScale(scale);
    const src = part.mi;
    const mi = new pc.MeshInstance(mesh, src.material, child);
    child.addComponent('render', { castShadows: src.castShadow, receiveShadows: src.receiveShadow });
    child.render.meshInstances = [mi];
  });
  return { root, yaw: ((yaw % 360) + 360) % 360 };
}

/** A new mesh holding only these triangles, with its own (compacted) vertices. */
function copyTriangles(device, part, keep) {
  const srcVb = part.origMesh.vertexBuffer;
  const srcFormat = srcVb.format;
  const remap = new Map();
  const order = [];
  const indices = new Uint32Array(keep.length * 3);
  keep.forEach((t, k) => {
    for (let c = 0; c < 3; c++) {
      const v = part.tris[t * 3 + c];
      let nv = remap.get(v);
      if (nv === undefined) {
        nv = order.length;
        remap.set(v, nv);
        order.push(v);
      }
      indices[k * 3 + c] = nv;
    }
  });

  const format = new pc.VertexFormat(
    device,
    srcFormat.elements.map((el) => ({
      semantic: el.name,
      components: el.numComponents,
      type: el.dataType,
      normalize: el.normalize,
      asInt: el.asInt
    }))
  );
  const src = new Uint8Array(srcVb.storage instanceof ArrayBuffer ? srcVb.storage : srcVb.storage.buffer, srcVb.storage.byteOffset || 0);
  const data = new Uint8Array(format.size * order.length);
  srcFormat.elements.forEach((el, e) => {
    const dst = format.elements[e];
    order.forEach((v, nv) => {
      const from = el.offset + v * el.stride;
      data.set(src.subarray(from, from + el.size), dst.offset + nv * dst.stride);
    });
  });
  const vb = new pc.VertexBuffer(device, format, order.length, { data: data.buffer });

  const small = order.length <= 65535;
  const ib = new pc.IndexBuffer(
    device,
    small ? pc.INDEXFORMAT_UINT16 : pc.INDEXFORMAT_UINT32,
    indices.length,
    pc.BUFFER_STATIC,
    small ? Uint16Array.from(indices).buffer : indices.buffer
  );

  const mesh = new pc.Mesh(device);
  mesh.vertexBuffer = vb;
  mesh.indexBuffer[0] = ib;
  mesh.primitive[0] = { type: pc.PRIMITIVE_TRIANGLES, base: 0, baseVertex: 0, count: indices.length, indexed: true };
  const lo = new pc.Vec3(Infinity, Infinity, Infinity);
  const hi = new pc.Vec3(-Infinity, -Infinity, -Infinity);
  const p = part.positions;
  order.forEach((v) => {
    lo.x = Math.min(lo.x, p[v * 3]);
    lo.y = Math.min(lo.y, p[v * 3 + 1]);
    lo.z = Math.min(lo.z, p[v * 3 + 2]);
    hi.x = Math.max(hi.x, p[v * 3]);
    hi.y = Math.max(hi.y, p[v * 3 + 1]);
    hi.z = Math.max(hi.z, p[v * 3 + 2]);
  });
  const aabb = new pc.BoundingBox();
  aabb.setMinMax(lo, hi);
  mesh.aabb = aabb;
  return mesh;
}

/** Stops the environment drawing (and colliding with) the taken-out triangles. */
export function removeFromEnvironment(app, entity, selection) {
  const { parts } = partIndex(entity);
  selection.members.forEach((pieces, i) => {
    const part = parts[i];
    pieces.forEach((k) => (part.pieceGone[k] = 1));
    for (let t = 0; t < part.triCount; t++) {
      if (pieces.has(part.triPiece[t])) part.removed[t] = 1;
    }
    redrawPart(app, part);
  });
}

/**
 * The opposite of removeFromEnvironment: puts the pieces a thing was taken
 * out with back into the environment (used by undo). `members` is the
 * selection's members, as removeFromEnvironment got them.
 */
export function putBackInEnvironment(app, entity, members) {
  const { parts } = partIndex(entity);
  members.forEach((pieces, i) => {
    const part = parts[i];
    pieces.forEach((k) => (part.pieceGone[k] = 0));
    for (let t = 0; t < part.triCount; t++) {
      if (pieces.has(part.triPiece[t])) part.removed[t] = 0;
    }
    redrawPart(app, part);
  });
}

/** Draws a mesh of the environment with only the triangles that are still in it. */
function redrawPart(app, part) {
  const device = app.graphicsDevice;
  const left = [];
  for (let t = 0; t < part.triCount; t++) {
    if (!part.removed[t]) left.push(part.tris[t * 3], part.tris[t * 3 + 1], part.tris[t * 3 + 2]);
  }
  const mi = part.mi;
  const old = mi.mesh;
  if (!left.length) {
    mi.visible = false;
    return;
  }
  mi.visible = true;
  if (left.length === part.triCount * 3) {
    // Everything is back: draw the model's own mesh again.
    mi.mesh = part.origMesh;
    if (old !== part.origMesh && old.refCount < 1) old.destroy();
    return;
  }
  const vertices = part.origMesh.vertexBuffer.numVertices;
  const small = vertices <= 65535;
  const ib = new pc.IndexBuffer(
    device,
    small ? pc.INDEXFORMAT_UINT16 : pc.INDEXFORMAT_UINT32,
    left.length,
    pc.BUFFER_STATIC,
    (small ? Uint16Array.from(left) : Uint32Array.from(left)).buffer
  );
  const mesh = new pc.Mesh(device);
  // Shares the loaded model's vertices; must not destroy them, since the
  // library's copy of the model still uses them.
  mesh.vertexBuffer = part.origMesh.vertexBuffer;
  mesh.indexBuffer[0] = ib;
  mesh.primitive[0] = { type: pc.PRIMITIVE_TRIANGLES, base: 0, baseVertex: 0, count: left.length, indexed: true };
  mesh.aabb = part.origMesh.aabb;
  mesh.destroy = function destroyKeepingVertices() {
    this.vertexBuffer = null;
    pc.Mesh.prototype.destroy.call(this);
  };
  mi.mesh = mesh;
  if (old !== part.origMesh && old.refCount < 1) old.destroy();
}
