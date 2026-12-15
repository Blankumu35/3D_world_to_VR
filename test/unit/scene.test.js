// The scene format: the example worlds pass the schema, broken ones don't.
// Run with `npm run test:unit`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { validateScene } from '../../shared/scene/validateScene.js';
import { migrateScene } from '../../shared/scene/migrate.js';

const load = async (name) =>
  JSON.parse(await readFile(new URL(`../../shared/scene/${name}`, import.meta.url), 'utf8'));

for (const file of ['example.scene.json', 'test-city.world.json']) {
  test(`${file} is a valid world`, async () => {
    const result = validateScene(migrateScene(await load(file)));
    assert.deepEqual(result.errors ?? [], []);
    assert.equal(result.ok, true);
  });
}

test('a world without entities is refused', async () => {
  const scene = migrateScene(await load('example.scene.json'));
  delete scene.entities;
  assert.equal(validateScene(scene).ok, false);
});

test('two things with the same id are refused', async () => {
  const scene = migrateScene(await load('example.scene.json'));
  assert.ok(scene.entities.length > 0, 'the example needs at least one thing');
  scene.entities.push({ ...scene.entities[0] });
  const result = validateScene(scene);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('more than once')), result.errors.join('\n'));
});

test('an unknown weather type is refused', async () => {
  const scene = migrateScene(await load('example.scene.json'));
  scene.environment.weather = { type: 'hurricane' };
  assert.equal(validateScene(scene).ok, false);
});

test('every ready-made world is a valid world', async () => {
  const files = (await readdir(new URL('../../shared/scene/starters/', import.meta.url))).filter((f) => f.endsWith('.world.json'));
  assert.ok(files.length >= 4, `only ${files.length} starters`);
  for (const file of files) {
    const result = validateScene(migrateScene(await load(`starters/${file}`)));
    assert.deepEqual(result.errors ?? [], [], file);
  }
});
