// Layered height columns: the shape of an object or a whole environment as
// seen from above, for walking, standing and bumping into things.
//
// The footprint is split into square cells. Each cell keeps a short list of
// solid height ranges ("spans") stacked above it: for a classroom, the floor;
// for a desk, the desk top and its legs; for a two-storey building, the
// ground floor, the upper floor, and the roof; for a wall, one tall span from
// the ground to its top. The gaps between spans are open air you can stand
// in. Spans are found by rasterising every triangle into the cells it covers.
//
// No PlayCanvas here, so the same code runs in collisionWorker.js (for big
// environments, off the main thread) and directly for small objects.
//
// Layout of the result (all heights and positions relative to the model's
// own position when it was built):
//   { minX, minZ, cell, nx, nz,
//     offsets: Uint32Array(nx*nz + 1),   spans of cell k are spans[2*offsets[k] .. 2*offsets[k+1])
//     spans: Float32Array }              pairs [bottom, top], sorted bottom-up

const MERGE_GAP = 0.06; // spans closer than this are one solid piece
const WALL_SLOPE = 12; // steeper than this (rise per metre) counts as a wall

/**
 * @param {{ tris: Float32Array, boxes: Float32Array, minX, maxX, minZ, maxZ }} input
 *   tris: 9 floats per triangle (x, y, z ×3); boxes: 6 floats per box
 *   (minX, maxX, minZ, maxZ, bottom, top) for parts that only have a box.
 * @param {{ cells: number, minCell: number, maxCell?: number }} detail
 *   cells: target cells along the longer side.
 */
export function rasterize(input, detail) {
  const { tris, boxes, minX, maxX, minZ, maxZ } = input;
  const span = Math.max(maxX - minX, maxZ - minZ);
  let cell = Math.max(detail.minCell, span / detail.cells);
  if (detail.maxCell) cell = Math.min(cell, detail.maxCell);
  const nx = Math.floor((maxX - minX) / cell) + 1;
  const nz = Math.floor((maxZ - minZ) / cell) + 1;
  const count = nx * nz;

  // Raw spans as linked lists per cell, merged at the end.
  const head = new Int32Array(count).fill(-1);
  let cap = Math.max(1024, (tris.length / 9) * 2);
  let lo = new Float32Array(cap);
  let hi = new Float32Array(cap);
  let next = new Int32Array(cap);
  let used = 0;
  const add = (i, j, b, t) => {
    if (i < 0 || j < 0 || i >= nx || j >= nz) return;
    if (used === cap) {
      cap *= 2;
      const l2 = new Float32Array(cap); l2.set(lo); lo = l2;
      const h2 = new Float32Array(cap); h2.set(hi); hi = h2;
      const n2 = new Int32Array(cap); n2.set(next); next = n2;
    }
    const k = j * nx + i;
    lo[used] = b;
    hi[used] = t;
    next[used] = head[k];
    head[k] = used++;
  };
  const ci = (x) => Math.floor((x - minX) / cell);
  const cj = (z) => Math.floor((z - minZ) / cell);

  // Marks the cells along a segment (x0,z0)-(x1,z1) with [b, t].
  const line = (x0, z0, x1, z1, b, t) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.ceil(len / (cell * 0.5)));
    let li = -1;
    let lj = -1;
    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const i = ci(x0 + (x1 - x0) * f);
      const j = cj(z0 + (z1 - z0) * f);
      if (i !== li || j !== lj) add(i, j, b, t);
      li = i;
      lj = j;
    }
  };

  const half = cell * 0.5;
  for (let p = 0; p < tris.length; p += 9) {
    const ax = tris[p], ay = tris[p + 1], az = tris[p + 2];
    const bx = tris[p + 3], by = tris[p + 4], bz = tris[p + 5];
    const cx = tris[p + 6], cy = tris[p + 7], cz = tris[p + 8];
    const ylo = Math.min(ay, by, cy);
    const yhi = Math.max(ay, by, cy);
    const i0 = ci(Math.min(ax, bx, cx));
    const i1 = ci(Math.max(ax, bx, cx));
    const j0 = cj(Math.min(az, bz, cz));
    const j1 = cj(Math.max(az, bz, cz));

    if (i0 === i1 && j0 === j1) {
      add(i0, j0, ylo, yhi); // small triangle: one cell
      continue;
    }

    // Plane y = ay + gx (x - ax) + gz (z - az), from the XZ projection.
    const ux = bx - ax, uz = bz - az, vx = cx - ax, vz = cz - az;
    const det = ux * vz - vx * uz;
    const uy = by - ay, vy = cy - ay;
    const gx = det ? (uy * vz - vy * uz) / det : Infinity;
    const gz = det ? (ux * vy - vx * uy) / det : Infinity;
    if (!Number.isFinite(gx) || !Number.isFinite(gz) || Math.abs(gx) + Math.abs(gz) > WALL_SLOPE) {
      // A wall seen edge-on from above: mark the cells along its edges with
      // its full height.
      line(ax, az, bx, bz, ylo, yhi);
      line(bx, bz, cx, cz, ylo, yhi);
      line(cx, cz, ax, az, ylo, yhi);
      continue;
    }

    // A floor, roof or slope: every cell whose square overlaps it gets the
    // plane's height there, widened by how much the slope rises across a cell.
    const spread = (Math.abs(gx) + Math.abs(gz)) * half;
    for (let j = Math.max(0, j0); j <= Math.min(nz - 1, j1); j++) {
      const pz = minZ + (j + 0.5) * cell;
      for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) {
        const px = minX + (i + 0.5) * cell;
        // Barycentric coordinates of the cell centre; allow half a cell of
        // slack so thin triangles still mark the cells they cross.
        const wx = px - ax, wz = pz - az;
        const s = (wx * vz - vx * wz) / det;
        const t = (ux * wz - wx * uz) / det;
        const slack = (half * 1.5) / Math.sqrt(Math.abs(det));
        if (s < -slack || t < -slack || s + t > 1 + slack) continue;
        const y = ay + gx * wx + gz * wz;
        add(i, j, Math.max(ylo, y - spread), Math.min(yhi, y + spread));
      }
    }
  }

  for (let p = 0; p < boxes.length; p += 6) {
    for (let j = Math.max(0, cj(boxes[p + 2])); j <= Math.min(nz - 1, cj(boxes[p + 3])); j++) {
      for (let i = Math.max(0, ci(boxes[p])); i <= Math.min(nx - 1, ci(boxes[p + 1])); i++) add(i, j, boxes[p + 4], boxes[p + 5]);
    }
  }

  // Merge each cell's spans: sort bottom-up and join any that touch.
  const offsets = new Uint32Array(count + 1);
  const out = [];
  const tmp = [];
  for (let k = 0; k < count; k++) {
    offsets[k] = out.length / 2;
    tmp.length = 0;
    for (let n = head[k]; n !== -1; n = next[n]) tmp.push(lo[n], hi[n]);
    if (!tmp.length) continue;
    const pairs = [];
    for (let q = 0; q < tmp.length; q += 2) pairs.push([tmp[q], tmp[q + 1]]);
    pairs.sort((a, b) => a[0] - b[0]);
    let [cb, ct] = pairs[0];
    for (let q = 1; q < pairs.length; q++) {
      const [b, t] = pairs[q];
      if (b <= ct + MERGE_GAP) ct = Math.max(ct, t);
      else {
        out.push(cb, ct);
        cb = b;
        ct = t;
      }
    }
    out.push(cb, ct);
  }
  offsets[count] = out.length / 2;
  return { minX, minZ, cell, nx, nz, offsets, spans: Float32Array.from(out) };
}

/**
 * Calls visit(bottom, top) (relative heights) for every span in every cell
 * that a circle at (lx, lz), relative to the model, with radius r touches.
 */
export function forEachSpanInCircle(cols, lx, lz, r, visit) {
  const { minX, minZ, cell, nx, nz, offsets, spans } = cols;
  const i0 = Math.max(0, Math.floor((lx - r - minX) / cell));
  const i1 = Math.min(nx - 1, Math.floor((lx + r - minX) / cell));
  const j0 = Math.max(0, Math.floor((lz - r - minZ) / cell));
  const j1 = Math.min(nz - 1, Math.floor((lz + r - minZ) / cell));
  const r2 = r * r;
  for (let j = j0; j <= j1; j++) {
    const z0 = minZ + j * cell;
    const dz = lz < z0 ? z0 - lz : lz > z0 + cell ? lz - z0 - cell : 0;
    for (let i = i0; i <= i1; i++) {
      const k = j * nx + i;
      const a = offsets[k];
      const b = offsets[k + 1];
      if (a === b) continue;
      const x0 = minX + i * cell;
      const dx = lx < x0 ? x0 - lx : lx > x0 + cell ? lx - x0 - cell : 0;
      if (dx * dx + dz * dz > r2) continue;
      for (let s = a; s < b; s++) visit(spans[2 * s], spans[2 * s + 1]);
    }
  }
}
