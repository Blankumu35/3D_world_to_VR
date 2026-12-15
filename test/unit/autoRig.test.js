// The free "Make it move" rigger (server/generate/autoRig.js), on the
// built-in models. Run with `npm run test:unit`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { autoRig, RigError } from '../../server/generate/autoRig.js';

const model = (name) =>
  readFile(new URL(`../../apps/web/public/assets/objects/${name}`, import.meta.url));
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

test('the Man gets a two-legged skeleton and four moves', async () => {
  const { glb, rigType } = await autoRig(await model('low_poly_person.glb'));
  assert.equal(rigType, 'biped');

  const root = (await io.readBinary(new Uint8Array(glb))).getRoot();
  assert.equal(root.listSkins().length, 1);
  const joints = root.listSkins()[0].listJoints();
  assert.ok(joints.length >= 10, `only ${joints.length} joints`);

  const clips = root.listAnimations();
  assert.deepEqual(clips.map((a) => a.getName()).sort(), ['Idle', 'Jump', 'Run', 'Walk']);

  // A joint that any move turns is set by every move, so nothing is left
  // where the last move put it (this keeps the feet together when standing).
  const drivenBy = clips.map((clip) => new Set(clip.listChannels().map((c) => c.getTargetNode())));
  const used = new Set(drivenBy.flatMap((set) => [...set]));
  assert.ok(used.size >= 6, `only ${used.size} joints move`);
  clips.forEach((clip, i) => {
    for (const joint of used) {
      assert.ok(drivenBy[i].has(joint), `${clip.getName()} leaves ${joint.getName()} where it was`);
    }
  });

  // Every vertex is weighted to a bone, and nothing came out as NaN.
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const weights = prim.getAttribute('WEIGHTS_0');
      assert.ok(weights, `${mesh.getName()} has no skin weights`);
      const w = [];
      for (let i = 0; i < weights.getCount(); i++) {
        weights.getElement(i, w);
        const sum = w.reduce((a, b) => a + b, 0);
        assert.ok(Math.abs(sum - 1) < 0.01, `vertex ${i} weights add up to ${sum}`);
      }
    }
  }
  for (const joint of joints) {
    assert.ok(joint.getTranslation().every(Number.isFinite), `${joint.getName()} is not a number`);
  }
});

test('the Super Human (a T-pose) gets a two-legged skeleton too', async () => {
  const { glb, rigType } = await autoRig(await model('super_human.glb'));
  assert.equal(rigType, 'biped');
  const root = (await io.readBinary(new Uint8Array(glb))).getRoot();
  assert.deepEqual(root.listAnimations().map((a) => a.getName()).sort(), ['Idle', 'Jump', 'Run', 'Walk']);
});

test('a model that already moves is refused with a reason', async () => {
  await assert.rejects(autoRig(await model('fox.glb')), (err) => err instanceof RigError && /already moves/.test(err.message));
});

test('a file that is not a model is refused', async () => {
  await assert.rejects(autoRig(Buffer.from('not a glb')), RigError);
});
