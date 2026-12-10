// Free, offline "make it move": gives a still model a skeleton and a few
// moves (idle, walk, run, jump), right here on the server. No paid service,
// no account, no network.
//
// It works from the model's shape alone, so it suits simple, upright models
// that face forward (+Z, the glTF convention):
//   - characters standing on two legs (arms down, out to the side, or in a
//     T-pose), and
//   - animals standing on four legs, longer than they are tall, with a gap
//     under the belly.
// It guesses where the hips, knees, shoulders, elbows and so on are from
// the model's proportions and where its parts stick out, gives every vertex
// to its nearest bone or two, and adds hand-made animations. It isn't as
// good as an artist's (or an AI rigger's) rig: loose clothes, tails and
// unusual shapes can bend oddly. Anything else is refused with a reason.
//
// Steps:
//   1. read the .glb (compressed positions are expanded first);
//   2. move every mesh into one frame ("model space") so one skeleton fits;
//   3. measure it, decide two legs or four, and place the joints;
//   4. skin weights: each vertex goes to its nearest bone (two near joints);
//   5. animations, as keyframes on the joints' rotations;
//   6. write a new .glb.

import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize } from '@gltf-transform/functions';

export class RigError extends Error {}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

/**
 * @param {Buffer|Uint8Array} glb
 * @returns {Promise<{ glb: Buffer, rigType: 'biped'|'quadruped' }>}
 */
export async function autoRig(glb) {
  let doc;
  try {
    doc = await io.readBinary(new Uint8Array(glb));
  } catch (err) {
    throw new RigError(`unreadable model (${err.message})`);
  }
  const root = doc.getRoot();
  if (root.listSkins().length || root.listAnimations().length) throw new RigError('already moves');
  await doc.transform(dequantize());

  const { meshNodes, points } = bakeToModelSpace(doc);
  if (!meshNodes.length || points.length < 30) throw new RigError('no mesh to rig');

  const shape = measure(points);
  const plan = planBiped(points, shape) || planQuadruped(points, shape);
  if (!plan) throw new RigError("can't tell where its legs are");

  const joints = buildSkeleton(doc, plan);
  for (const node of meshNodes) skinMesh(doc, node, plan, joints);
  addAnimations(doc, plan, joints);

  return { glb: Buffer.from(await io.writeBinary(doc)), rigType: plan.type };
}

// ---------------------------------------------------------------------------
// 2. One frame for everything
// ---------------------------------------------------------------------------

/**
 * Bakes each mesh node's world transform into its vertices and puts all the
 * meshes under one new root with no transform. A skinned mesh ignores its
 * node's own transform, so this is what lets one skeleton drive them all.
 * Returns the new mesh nodes and every vertex position (model space).
 */
function bakeToModelSpace(doc) {
  const root = doc.getRoot();
  const scene = root.getDefaultScene() || root.listScenes()[0];
  if (!scene) throw new RigError('no scene');

  const found = [];
  scene.traverse((node) => {
    if (node.getMesh()) found.push({ node, matrix: node.getWorldMatrix() });
  });

  const model = doc.createNode('Model');
  const done = new Map(); // accessor -> matrix key it was baked with
  const points = [];
  const meshNodes = [];

  for (const { node, matrix } of found) {
    const key = matrix.map((v) => v.toFixed(6)).join(',');
    let mesh = node.getMesh();
    // The same mesh drawn twice in different places: give each its own copy.
    if (mesh.listParents().filter((p) => p.propertyType === 'Node').length > 1) mesh = cloneMesh(doc, mesh);
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue; // triangles only
      for (const semantic of ['POSITION', 'NORMAL']) {
        let acc = prim.getAttribute(semantic);
        if (!acc) continue;
        if (done.has(acc) && done.get(acc) !== key) {
          acc = acc.clone();
          prim.setAttribute(semantic, acc);
        }
        if (!done.has(acc)) {
          transformAccessor(acc, matrix, semantic === 'NORMAL');
          done.set(acc, key);
        }
      }
      // Morph targets would move baked vertices the wrong way: drop them.
      prim.listTargets().forEach((t) => prim.removeTarget(t));
      const pos = prim.getAttribute('POSITION');
      const v = [0, 0, 0];
      for (let i = 0; i < pos.getCount(); i++) points.push(pos.getElement(i, v).slice());
    }
    const fresh = doc.createNode(node.getName() || 'Mesh').setMesh(mesh);
    model.addChild(fresh);
    meshNodes.push(fresh);
  }

  // The new root replaces the old node tree.
  scene.listChildren().forEach((child) => scene.removeChild(child));
  scene.addChild(model);
  root.listNodes().forEach((n) => {
    if (n !== model && !meshNodes.includes(n)) n.dispose();
  });
  doc.model = model;
  return { meshNodes, points };
}

function cloneMesh(doc, mesh) {
  const copy = doc.createMesh(mesh.getName());
  for (const prim of mesh.listPrimitives()) {
    const p = doc.createPrimitive().setMode(prim.getMode()).setMaterial(prim.getMaterial());
    if (prim.getIndices()) p.setIndices(prim.getIndices());
    for (const semantic of prim.listSemantics()) p.setAttribute(semantic, prim.getAttribute(semantic).clone());
    copy.addPrimitive(p);
  }
  return copy;
}

function transformAccessor(acc, m, isNormal) {
  const v = [0, 0, 0];
  for (let i = 0; i < acc.getCount(); i++) {
    acc.getElement(i, v);
    const [x, y, z] = v;
    if (isNormal) {
      // Fine for rotation and uniform scale (renormalised below).
      let nx = m[0] * x + m[4] * y + m[8] * z;
      let ny = m[1] * x + m[5] * y + m[9] * z;
      let nz = m[2] * x + m[6] * y + m[10] * z;
      const len = Math.hypot(nx, ny, nz) || 1;
      acc.setElement(i, [nx / len, ny / len, nz / len]);
    } else {
      acc.setElement(i, [
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14]
      ]);
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Measuring and placing joints
// ---------------------------------------------------------------------------

function measure(points) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    for (let k = 0; k < 3; k++) {
      if (p[k] < lo[k]) lo[k] = p[k];
      if (p[k] > hi[k]) hi[k] = p[k];
    }
  }
  return { lo, hi, size: hi.map((h, k) => h - lo[k]) };
}

const median = (values) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** Two legs: taller than deep, and not much wider than tall (a T-pose is about as wide as tall). */
function planBiped(points, { lo, size }) {
  const [W, H, D] = size;
  if (H < D * 1.2 || H < W * 0.55) return null;
  const y0 = lo[1];
  const at = (f) => y0 + f * H;

  // The torso's middle, from the band between waist and chest.
  const torso = points.filter((p) => p[1] > at(0.45) && p[1] < at(0.75));
  // (The middle of its left-most and right-most points there: arms either
  // side balance out, and a mesh's vertex spacing doesn't tip it.)
  const xs = torso.map((p) => p[0]);
  const x0 = (Math.min(...xs) + Math.max(...xs)) / 2;
  const z0 = mean(torso.map((p) => p[2]));

  // Feet: the left foot is on +X (the model faces +Z, so its left is +X).
  const low = points.filter((p) => p[1] < at(0.12));
  const footFor = (side) => {
    const own = low.filter((p) => (p[0] - x0) * side > 0.01 * H);
    return own.length > 5
      ? [mean(own.map((p) => p[0])), mean(own.map((p) => p[2]))]
      : [x0 + side * 0.08 * H, z0];
  };
  const footL = footFor(1);
  const footR = footFor(-1);
  const legGap = Math.abs(footL[0] - footR[0]);
  // Two legs means two feet with a gap between them. (A tree, a lamp or a
  // house is also tall and thin, but stands on one base.)
  const between = low.filter((p) => p[1] < at(0.06) && Math.abs(p[0] - x0) < Math.max(0.015 * H, 0.15 * legGap));
  if (legGap < 0.04 * H || between.length > low.length * 0.02) return null;

  // Hips: just above the crotch, the lowest point between the legs. A long
  // skirt or robe has none, so then use ordinary proportions.
  const middle = points.filter((p) => Math.abs(p[0] - x0) < Math.max(0.2 * legGap, 0.01 * H) && p[1] < at(0.7));
  const crotch = middle.length ? Math.min(...middle.map((p) => p[1])) : null;
  const hipFrac = crotch !== null && crotch > at(0.3) && crotch < at(0.6) ? (crotch - y0) / H + 0.03 : 0.5;
  const hipY = at(hipFrac);
  const up = (f) => hipY + f * (y0 + H - hipY); // fractions of the upper body

  const shoulderY = up(0.64);
  const shoulderX = Math.max(0.09 * H, Math.min(0.13 * H, legGap * 0.9));
  const joints = {
    Hips: [x0, hipY, z0],
    Spine: [x0, up(0.15), z0],
    Chest: [x0, up(0.42), z0],
    Neck: [x0, up(0.7), z0],
    Head: [x0, up(0.78), z0],
    HeadTop: [x0, y0 + H, z0]
  };

  for (const [side, name] of [[1, 'Left'], [-1, 'Right']]) {
    const foot = side > 0 ? footL : footR;
    const hipX = x0 + side * Math.max(0.05 * H, Math.min(0.5 * legGap, 0.12 * H));
    joints[`${name}UpLeg`] = [hipX, hipY - 0.03 * H, z0];
    joints[`${name}Leg`] = [(hipX + foot[0]) / 2, y0 + (hipY - y0) * 0.48, (z0 + foot[1]) / 2];
    joints[`${name}Foot`] = [foot[0], y0 + 0.05 * H, foot[1]];
    joints[`${name}Toe`] = [foot[0], y0 + 0.01 * H, foot[1] + 0.08 * H];

    // Hand: the part furthest out to that side, above the knees. Arms held
    // tight to the body don't stick out, so then guess.
    const shoulder = [x0 + side * shoulderX, shoulderY, z0];
    const out = points.filter((p) => p[1] > at(0.3) && (p[0] - x0) * side > shoulderX * 1.15);
    let hand = null;
    if (out.length > 5) {
      const far = out.reduce((a, b) => ((b[0] - x0) * side > (a[0] - x0) * side ? b : a));
      hand = [far[0] - side * 0.04 * H, far[1], far[2]];
    } else {
      hand = [x0 + side * (shoulderX + 0.03 * H), hipY - 0.02 * H, z0];
    }
    const elbow = [(shoulder[0] + hand[0]) / 2, (shoulder[1] + hand[1]) / 2, (shoulder[2] + hand[2]) / 2 - 0.01 * H];
    joints[`${name}Shoulder`] = [x0 + side * shoulderX * 0.4, shoulderY + 0.01 * H, z0];
    joints[`${name}Arm`] = shoulder;
    joints[`${name}ForeArm`] = elbow;
    joints[`${name}Hand`] = hand;
    const dir = norm(sub(hand, elbow));
    joints[`${name}HandEnd`] = add(hand, scale(dir, 0.07 * H));
  }

  // Arms that hang free (or stick out) can swing; arms folded or held
  // against the body can't move without tearing it, so they stay put.
  const armsFree = ['Left', 'Right'].every((name) => {
    const side = name === 'Left' ? 1 : -1;
    const hand = joints[`${name}Hand`];
    if ((hand[0] - x0) * side > 0.25 * H) return true; // out to the side
    // Hanging down: daylight between the arm and the body at waist height.
    const band = points.filter((p) => p[1] > hipY && p[1] < up(0.35) && (p[0] - x0) * side > 0);
    const reach = band.map((p) => (p[0] - x0) * side);
    if (!reach.length) return false;
    const step = 0.01 * H;
    const filled = new Set(reach.map((r) => Math.floor(r / step)));
    const far = Math.floor(Math.max(...reach) / step);
    for (let b = Math.floor((0.05 * H) / step); b < far; b++) {
      if (!filled.has(b) && !filled.has(b + 1)) return true;
    }
    return false;
  });

  return {
    type: 'biped',
    H,
    x0,
    hipY,
    shoulderY,
    armsFree,
    joints,
    forward: [0, 0, 1],
    parents: {
      Hips: null,
      Spine: 'Hips',
      Chest: 'Spine',
      Neck: 'Chest',
      Head: 'Neck',
      LeftShoulder: 'Chest',
      LeftArm: 'LeftShoulder',
      LeftForeArm: 'LeftArm',
      LeftHand: 'LeftForeArm',
      RightShoulder: 'Chest',
      RightArm: 'RightShoulder',
      RightForeArm: 'RightArm',
      RightHand: 'RightForeArm',
      LeftUpLeg: 'Hips',
      LeftLeg: 'LeftUpLeg',
      LeftFoot: 'LeftLeg',
      RightUpLeg: 'Hips',
      RightLeg: 'RightUpLeg',
      RightFoot: 'RightLeg'
    },
    // Bones as segments, for the skin weights: [joint, from, to, region].
    bones: [
      ['Hips', 'Hips', 'Spine', 'body'],
      ['Spine', 'Spine', 'Chest', 'body'],
      ['Chest', 'Chest', 'Neck', 'body'],
      ['Neck', 'Neck', 'Head', 'head'],
      ['Head', 'Head', 'HeadTop', 'head'],
      ['LeftArm', 'LeftArm', 'LeftForeArm', 'armL'],
      ['LeftForeArm', 'LeftForeArm', 'LeftHand', 'armL'],
      ['LeftHand', 'LeftHand', 'LeftHandEnd', 'armL'],
      ['RightArm', 'RightArm', 'RightForeArm', 'armR'],
      ['RightForeArm', 'RightForeArm', 'RightHand', 'armR'],
      ['RightHand', 'RightHand', 'RightHandEnd', 'armR'],
      ['LeftUpLeg', 'LeftUpLeg', 'LeftLeg', 'legL'],
      ['LeftLeg', 'LeftLeg', 'LeftFoot', 'legL'],
      ['LeftFoot', 'LeftFoot', 'LeftToe', 'legL'],
      ['RightUpLeg', 'RightUpLeg', 'RightLeg', 'legR'],
      ['RightLeg', 'RightLeg', 'RightFoot', 'legR'],
      ['RightFoot', 'RightFoot', 'RightToe', 'legR']
    ]
  };
}

/**
 * Four legs: longer than tall (along Z, or X), with daylight under the
 * belly, so the legs are separate. The front is the +Z (or +X) end.
 */
function planQuadruped(points, { lo, size }) {
  const [W, H, D] = size;
  const alongX = W > D;
  const L = alongX ? W : D;
  if (L < H * 0.9) return null;
  const A = alongX ? 0 : 2; // long axis
  const S = alongX ? 2 : 0; // side axis
  const y0 = lo[1];
  const s0 = median(points.map((p) => p[S]));

  // Slices along its length: the ones touching the ground are legs. There
  // must be legs at both ends and daylight (the belly) in between.
  const BINS = 24;
  const minY = new Array(BINS).fill(Infinity);
  const binOf = (p) => Math.min(BINS - 1, Math.floor(((p[A] - lo[A]) / L) * BINS));
  for (const p of points) minY[binOf(p)] = Math.min(minY[binOf(p)], p[1]);
  const grounded = minY.map((y) => y < y0 + 0.1 * H);
  const runs = [];
  grounded.forEach((g, b) => {
    if (!g) return;
    if (runs.length && runs[runs.length - 1][1] === b - 1) runs[runs.length - 1][1] = b;
    else runs.push([b, b]);
  });
  if (runs.length < 2) return null;
  const backRun = runs[0];
  const frontRun = runs[runs.length - 1];
  // (A slice with nothing in it at all is a gap in a low-poly model: skip it.)
  const gapBins = minY.slice(backRun[1] + 1, frontRun[0]).filter(Number.isFinite);
  if (!gapBins.length) return null;
  const belly = Math.max(...gapBins);
  if (belly < y0 + 0.2 * H) return null;
  const binA = (b) => lo[A] + ((b + 0.5) / BINS) * L;
  const a0 = (binA(backRun[1]) + binA(frontRun[0])) / 2; // middle of the belly
  const rel = (p) => p[A] - a0;
  const bodyPts = points.filter((p) => p[1] > belly && Math.abs(rel(p)) < L * 0.2);
  const bodyY = bodyPts.length ? mean(bodyPts.map((p) => p[1])) : belly + 0.2 * H;

  // Each leg: what's near the ground at that end, on that side.
  const low = points.filter((p) => p[1] < belly - 0.05 * H);
  const legs = {};
  for (const [name, run, side] of [['FrontLeft', frontRun, 1], ['FrontRight', frontRun, -1], ['BackLeft', backRun, 1], ['BackRight', backRun, -1]]) {
    const own = low.filter((p) => binOf(p) >= run[0] - 1 && binOf(p) <= run[1] + 1 && (p[S] - s0) * side >= 0);
    if (own.length < 4) return null; // no leg there
    legs[name] = [mean(own.map((p) => rel(p))), mean(own.map((p) => p[S]))];
  }
  const legReach = (L / BINS) * Math.max(3, frontRun[1] - frontRun[0] + 2, backRun[1] - backRun[0] + 2);

  const P = (a, y, s) => {
    const v = [0, y, 0];
    v[A] = a0 + a;
    v[S] = s;
    return v;
  };
  const frontA = mean([legs.FrontLeft[0], legs.FrontRight[0]]);
  const backA = mean([legs.BackLeft[0], legs.BackRight[0]]);
  // The head: towards the front end, as high as the model is there.
  const endA = lo[A] + L - a0;
  const headA = frontA + 0.6 * (endA - frontA);
  const neckA = frontA + 0.3 * (endA - frontA);
  const nearHead = points.filter((p) => Math.abs(rel(p) - headA) < 0.06 * L && p[1] > belly);
  const headY = nearHead.length ? mean(nearHead.map((p) => p[1])) : bodyY + 0.2 * H;
  const joints = {
    Hips: P(backA, bodyY, s0),
    Spine: P((backA + frontA) / 2, bodyY, s0),
    Chest: P(frontA, bodyY, s0),
    Neck: P(neckA, (bodyY + headY) / 2, s0),
    Head: P(headA, headY, s0),
    HeadTop: P(lo[A] + L - a0, bodyY + 0.3 * H, s0),
    Tail: P(lo[A] - a0, bodyY, s0)
  };
  const parents = { Hips: null, Spine: 'Hips', Chest: 'Spine', Neck: 'Chest', Head: 'Neck' };
  const bones = [
    ['Hips', 'Tail', 'Hips', 'body'],
    ['Hips', 'Hips', 'Spine', 'body'],
    ['Spine', 'Spine', 'Chest', 'body'],
    ['Chest', 'Chest', 'Neck', 'body'],
    ['Neck', 'Neck', 'Head', 'head'],
    ['Head', 'Head', 'HeadTop', 'head']
  ];
  for (const [name, [a, s]] of Object.entries(legs)) {
    const top = P(a, belly + 0.05 * H, s);
    joints[`${name}Leg`] = top;
    joints[`${name}Knee`] = P(a, y0 + (belly - y0) * 0.45, s);
    joints[`${name}Paw`] = P(a, y0 + 0.03 * H, s);
    joints[`${name}Toe`] = P(a + 0.05 * L, y0, s);
    parents[`${name}Leg`] = name.startsWith('Front') ? 'Chest' : 'Hips';
    parents[`${name}Knee`] = `${name}Leg`;
    parents[`${name}Paw`] = `${name}Knee`;
    const region = `leg${name}`;
    bones.push([`${name}Leg`, `${name}Leg`, `${name}Knee`, region], [`${name}Knee`, `${name}Knee`, `${name}Paw`, region], [`${name}Paw`, `${name}Paw`, `${name}Toe`, region]);
  }
  const forward = [0, 0, 0];
  forward[A] = 1;
  return { type: 'quadruped', H, L, A, S, a0, s0, belly, joints, parents, bones, forward, legs, legReach };
}

// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------

/**
 * Joint nodes with no rest rotation, so every joint's axes line up with the
 * model's: animation rotations below are written in model axes.
 */
function buildSkeleton(doc, plan) {
  const nodes = {};
  const order = Object.keys(plan.parents);
  for (const name of order) {
    const parent = plan.parents[name];
    const p = plan.joints[name];
    const local = parent ? sub(p, plan.joints[parent]) : p;
    nodes[name] = doc.createNode(name).setTranslation(local);
    if (parent) nodes[parent].addChild(nodes[name]);
  }
  doc.model.addChild(nodes[order[0]]);

  const inverseBind = new Float32Array(order.length * 16);
  order.forEach((name, i) => {
    const [x, y, z] = plan.joints[name];
    inverseBind.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1], i * 16);
  });
  const buffer = doc.getRoot().listBuffers()[0] || doc.createBuffer();
  const skin = doc
    .createSkin('Skeleton')
    .setSkeleton(nodes[order[0]])
    .setInverseBindMatrices(doc.createAccessor().setType('MAT4').setArray(inverseBind).setBuffer(buffer));
  order.forEach((name) => skin.addJoint(nodes[name]));
  return { nodes, order, skin, index: Object.fromEntries(order.map((n, i) => [n, i])) };
}

// ---------------------------------------------------------------------------
// 4. Skin weights
// ---------------------------------------------------------------------------

function skinMesh(doc, node, plan, joints) {
  node.setSkin(joints.skin);
  const buffer = doc.getRoot().listBuffers()[0];
  const segments = plan.bones.map(([joint, from, to, region]) => ({
    joint: joints.index[joint],
    a: plan.joints[from],
    b: plan.joints[to],
    region
  }));
  for (const prim of node.getMesh().listPrimitives()) {
    const pos = prim.getAttribute('POSITION');
    if (!pos) continue;
    const n = pos.getCount();
    const idx = new Uint16Array(n * 4);
    const wts = new Float32Array(n * 4);
    const v = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      pos.getElement(i, v);
      const best = nearestBones(v, segments, plan);
      const [first, second] = best;
      // Rigid near the middle of a bone; blended near a joint.
      let w1 = 1;
      let w2 = 0;
      if (second && second.d < first.d * 1.6) {
        const a = 1 / Math.pow(first.d + 1e-6, 4);
        const b = 1 / Math.pow(second.d + 1e-6, 4);
        w1 = a / (a + b);
        w2 = b / (a + b);
      }
      idx[i * 4] = first.joint;
      wts[i * 4] = w1;
      if (w2 > 0) {
        idx[i * 4 + 1] = second.joint;
        wts[i * 4 + 1] = w2;
      }
    }
    prim.setAttribute('JOINTS_0', doc.createAccessor().setType('VEC4').setArray(idx).setBuffer(buffer));
    prim.setAttribute('WEIGHTS_0', doc.createAccessor().setType('VEC4').setArray(wts).setBuffer(buffer));
  }
}

/** The two nearest bones a vertex may belong to (by region: an arm vertex never goes to a leg). */
function nearestBones(p, segments, plan) {
  const allowed = regionsFor(p, plan);
  const scored = [];
  for (const s of segments) {
    if (!allowed.has(s.region)) continue;
    scored.push({ joint: s.joint, d: segmentDistance(p, s.a, s.b) });
  }
  scored.sort((x, y) => x.d - y.d);
  // Two bones of the same joint (the quadruped's hips) count once.
  const out = [];
  for (const s of scored) {
    if (!out.some((o) => o.joint === s.joint)) out.push(s);
    if (out.length === 2) break;
  }
  return out;
}

function regionsFor(p, plan) {
  const r = new Set(['body']);
  if (plan.type === 'biped') {
    const { H, x0, hipY, shoulderY } = plan;
    const dx = p[0] - x0;
    if (p[1] > shoulderY - 0.03 * H) r.add('head');
    if (p[1] < hipY + 0.04 * H) {
      if (dx > -0.02 * H) r.add('legL');
      if (dx < 0.02 * H) r.add('legR');
    }
    if (!plan.armsFree) return r;
    // Arms: only away from the middle of the body, and above the knees.
    if (p[1] > hipY * 0.6 && Math.abs(dx) > 0.07 * H) r.add(dx > 0 ? 'armL' : 'armR');
    // Far out to the side, it can only be an arm (a T-pose's arms pass the head).
    if (Math.abs(dx) > 0.2 * H) {
      r.delete('head');
      r.delete('body');
      r.add(dx > 0 ? 'armL' : 'armR');
    }
    return r;
  }
  const { H, L, A, S, a0, s0, belly, legs, legReach } = plan;
  const a = p[A] - a0;
  if (a > 0.15 * L) r.add('head');
  if (p[1] < belly + 0.04 * H) {
    const name = `${a > 0 ? 'Front' : 'Back'}${p[S] - s0 >= 0 ? 'Left' : 'Right'}`;
    // Only near that leg (a long tail hanging low isn't a leg).
    if (Math.abs(a - legs[name][0]) < legReach) {
      r.add(`leg${name}`);
      if (p[1] < belly - 0.1 * H) r.delete('body');
    }
  }
  return r;
}

function segmentDistance(p, a, b) {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return Math.hypot(...sub(p, add(a, scale(ab, t))));
}

// ---------------------------------------------------------------------------
// 5. Animations
// ---------------------------------------------------------------------------

/**
 * Hand-made moves. Angles are degrees about the model's own axes: "swing"
 * turns a limb hanging down towards the front, so a positive swing is a step
 * forward and a negative knee swing folds the lower leg back.
 */
function addAnimations(doc, plan, joints) {
  const fwd = plan.forward;
  const swingAxis = norm(cross([0, -1, 0], fwd)); // turns "down" towards "forward"
  const twistAxis = [0, 1, 0];
  const buffer = doc.getRoot().listBuffers()[0];
  const q = (axis, deg) => quatAxisAngle(axis, (deg * Math.PI) / 180);

  // Arms out to the side (T or A pose) come down by the body first, in every
  // move, so they swing like arms instead of wings.
  const lowerArm = {};
  const elbowAxis = {};
  if (plan.type === 'biped') {
    for (const [side, name] of [[1, 'Left'], [-1, 'Right']]) {
      const dir = norm(sub(plan.joints[`${name}Hand`], plan.joints[`${name}Arm`]));
      const target = norm([side * 0.18, -1, 0]);
      lowerArm[name] = quatFromTo(dir, target);
      // The elbow bends forwards once the arm is down.
      elbowAxis[name] = rotate(quatConj(lowerArm[name]), swingAxis);
    }
  }
  const armRot = (name, swingDeg) => quatMul(q(swingAxis, swingDeg), lowerArm[name]);

  const clips = plan.type === 'biped' ? bipedClips(plan, q, swingAxis, twistAxis, armRot, elbowAxis) : quadrupedClips(plan, q, swingAxis);
  const still = plan.type === 'biped' && !plan.armsFree ? /Arm$|ForeArm$|Hand$/ : null;
  // Every move must set every joint any move uses. A joint a clip leaves
  // out keeps whatever the previous clip left it at, so stopping a walk
  // would freeze one foot forward; filling in the rest pose puts it back.
  const everyJoint = new Set();
  for (const { frames } of Object.values(clips)) Object.keys(frames(0)).forEach((j) => everyJoint.add(j));
  const restOf = (joint) => {
    if (!joint.endsWith(':move')) return [0, 0, 0, 1]; // joints have no rest rotation
    const name = joint.slice(0, -5);
    const parent = plan.parents[name];
    return parent ? sub(plan.joints[name], plan.joints[parent]) : plan.joints[name];
  };

  for (const [clipName, { length, keys, frames: ownFrames }] of Object.entries(clips)) {
    const frames = (t) => {
      const pose = ownFrames(t);
      for (const j of everyJoint) if (!(j in pose)) pose[j] = restOf(j);
      return pose;
    };
    const anim = doc.createAnimation(clipName);
    const times = new Float32Array(keys + 1);
    for (let k = 0; k <= keys; k++) times[k] = (k / keys) * length;
    const input = doc.createAccessor().setType('SCALAR').setArray(times).setBuffer(buffer);
    // Collect every joint the clip moves.
    const perJoint = new Map();
    for (let k = 0; k <= keys; k++) {
      const t = k / keys; // 0..1 through the clip
      const pose = frames(t);
      for (const [joint, value] of Object.entries(pose)) {
        if (!perJoint.has(joint)) perJoint.set(joint, []);
        perJoint.get(joint).push(value);
      }
    }
    for (const [joint, values] of perJoint) {
      const isMove = joint.endsWith(':move');
      const name = isMove ? joint.slice(0, -5) : joint;
      const target = joints.nodes[name];
      if (!target || (still && still.test(name))) continue;
      const out = new Float32Array(values.flat());
      const sampler = doc
        .createAnimationSampler()
        .setInput(input)
        .setOutput(doc.createAccessor().setType(isMove ? 'VEC3' : 'VEC4').setArray(out).setBuffer(buffer))
        .setInterpolation('LINEAR');
      anim.addSampler(sampler).addChannel(
        doc.createAnimationChannel().setTargetNode(target).setTargetPath(isMove ? 'translation' : 'rotation').setSampler(sampler)
      );
    }
  }
}

function bipedClips(plan, q, swing, twist, armRot, elbowAxis) {
  const { H, joints } = plan;
  const hipRest = joints.Hips;
  const TAU = Math.PI * 2;
  const walkCycle = (stride, knee, arm, elbow, bob, lean, twistDeg) => (t) => {
    const s = Math.sin(TAU * t);
    const bend = (phase) => Math.max(0, Math.sin(TAU * t + phase));
    return {
      'Hips:move': [hipRest[0], hipRest[1] + bob * H * Math.cos(2 * TAU * t), hipRest[2]],
      // The whole body takes part: hips turn and rock with each step, the
      // chest turns the other way, the head nods.
      Hips: quatMul(q(twist, -twistDeg * s), q(plan.forward, 3 * s)),
      Spine: q(twist, twistDeg * 0.5 * s),
      Chest: quatMul(q(twist, twistDeg * 1.2 * s), q(swing, -lean)),
      Head: q(swing, -2 * Math.cos(2 * TAU * t)),
      LeftUpLeg: q(swing, stride * s),
      RightUpLeg: q(swing, -stride * s),
      LeftLeg: q(swing, -(5 + knee * bend(Math.PI))),
      RightLeg: q(swing, -(5 + knee * bend(0))),
      LeftArm: armRot('Left', -arm * s),
      RightArm: armRot('Right', arm * s),
      LeftForeArm: q(elbowAxis.Left, elbow),
      RightForeArm: q(elbowAxis.Right, elbow)
    };
  };
  return {
    Idle: {
      length: 3,
      keys: 12,
      frames: (t) => {
        const b = Math.sin(Math.PI * 2 * t);
        return {
          'Hips:move': [hipRest[0], hipRest[1] + 0.004 * H * b, hipRest[2]],
          Chest: q(swing, -1.5 * b),
          Head: q(twist, 3 * Math.sin(Math.PI * 2 * t + 1)),
          LeftArm: armRot('Left', 2 * b),
          RightArm: armRot('Right', 2 * b),
          LeftForeArm: q(elbowAxis.Left, 8),
          RightForeArm: q(elbowAxis.Right, 8)
        };
      }
    },
    Walk: { length: 1.0, keys: 16, frames: walkCycle(28, 45, 22, 15, 0.02, 3, 8) },
    Run: { length: 0.6, keys: 16, frames: walkCycle(45, 80, 45, 70, 0.035, 12, 10) },
    Jump: {
      length: 0.8,
      keys: 8,
      frames: (t) => {
        const tuck = Math.sin(Math.PI * t);
        return {
          'Hips:move': hipRest,
          LeftUpLeg: q(swing, 35 * tuck),
          RightUpLeg: q(swing, 20 * tuck),
          LeftLeg: q(swing, -70 * tuck),
          RightLeg: q(swing, -50 * tuck),
          LeftArm: armRot('Left', 60 + 40 * tuck),
          RightArm: armRot('Right', 60 + 40 * tuck),
          LeftForeArm: q(elbowAxis.Left, 20),
          RightForeArm: q(elbowAxis.Right, 20)
        };
      }
    }
  };
}

function quadrupedClips(plan, q, swing) {
  const TAU = Math.PI * 2;
  const pairs = { FrontLeft: 1, BackRight: 1, FrontRight: -1, BackLeft: -1 }; // diagonal pairs step together
  const gait = (stride, knee, nod) => (t) => {
    const s = Math.sin(TAU * t);
    const pose = { Neck: q(swing, -nod * Math.sin(2 * TAU * t)) };
    for (const [leg, sign] of Object.entries(pairs)) {
      const front = leg.startsWith('Front');
      pose[`${leg}Leg`] = q(swing, sign * stride * s);
      // Front knees fold back, back knees (hocks) forward.
      const fold = knee * Math.max(0, -sign * s);
      pose[`${leg}Knee`] = q(swing, front ? -fold : fold);
    }
    return pose;
  };
  return {
    Idle: {
      length: 3,
      keys: 12,
      frames: (t) => ({ Neck: q(swing, -3 * Math.sin(TAU * t)), Head: q([0, 1, 0], 6 * Math.sin(TAU * t + 1)) })
    },
    Walk: { length: 1.0, keys: 16, frames: gait(22, 30, 2) },
    Run: { length: 0.55, keys: 16, frames: gait(38, 55, 5) },
    Jump: {
      length: 0.8,
      keys: 8,
      frames: (t) => {
        const tuck = Math.sin(Math.PI * t);
        return {
          FrontLeftLeg: q(swing, 40 * tuck),
          FrontRightLeg: q(swing, 40 * tuck),
          BackLeftLeg: q(swing, -40 * tuck),
          BackRightLeg: q(swing, -40 * tuck),
          FrontLeftKnee: q(swing, -50 * tuck),
          FrontRightKnee: q(swing, -50 * tuck),
          BackLeftKnee: q(swing, 50 * tuck),
          BackRightKnee: q(swing, 50 * tuck)
        };
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Small vector and quaternion helpers (quaternions are [x, y, z, w])
// ---------------------------------------------------------------------------

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function scale(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function norm(a) {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
function quatAxisAngle(axis, rad) {
  const [x, y, z] = norm(axis);
  const s = Math.sin(rad / 2);
  return [x * s, y * s, z * s, Math.cos(rad / 2)];
}
function quatMul(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz
  ];
}
function quatConj([x, y, z, w]) {
  return [-x, -y, -z, w];
}
function rotate(qt, v) {
  const p = quatMul(quatMul(qt, [v[0], v[1], v[2], 0]), quatConj(qt));
  return [p[0], p[1], p[2]];
}
/** The rotation taking direction a to direction b. */
function quatFromTo(a, b) {
  const d = dot(a, b);
  if (d > 0.9999) return [0, 0, 0, 1];
  if (d < -0.9999) return quatAxisAngle(Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]), Math.PI);
  const c = cross(a, b);
  const qt = [c[0], c[1], c[2], 1 + d];
  const l = Math.hypot(...qt);
  return qt.map((x) => x / l);
}
