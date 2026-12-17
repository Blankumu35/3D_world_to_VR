// The editor in a real browser: adding things, saving and loading, playing
// as a character, driving, weather and the edge of the world.
//
// The tests click the editor like a person would where that's simple (the
// asset library), and otherwise talk to the 3D engine through the
// window.__engine hook (development builds only) to set things up and to
// check what happened in the 3D world, which the page itself doesn't show.
import { test, expect } from '@playwright/test';

/** Opens the editor and collects any errors the page reports. `welcome`: as on a first visit. */
async function openEditor(page, { welcome = false } = {}) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    // The site has no favicon.ico yet; the browser asking for one isn't a fault in the editor.
    if (msg.type() === 'error' && !msg.location().url.endsWith('/favicon.ico')) errors.push(msg.text());
  });
  // Not a first visit, so no welcome screen in the way.
  if (!welcome) await page.addInitScript(() => localStorage.setItem('vr-world-builder.welcomed', '1'));
  await page.goto('/');
  await page.waitForFunction(() => window.__engine?.app);
  return errors;
}

/** Clicks a card in the asset library and returns the new thing's id once it's loaded. */
async function addFromLibrary(page, name) {
  const before = await page.evaluate(() => window.__engine.listEntities());
  await page.getByTitle(`Drag onto the scene, or click to add "${name}"`).click();
  const handle = await page.waitForFunction(
    ({ before, name }) => {
      const engine = window.__engine;
      return engine.listEntities().find((id) => !before.includes(id) && engine.entities.get(id)?.name === name) || null;
    },
    { before, name },
  );
  return handle.jsonValue();
}

/** Where a thing is, as [x, y, z]. */
const positionOf = (page, id) =>
  page.evaluate((id) => {
    const p = window.__engine.entities.get(id).entity.getPosition();
    return [p.x, p.y, p.z];
  }, id);

const distance = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** Waits until a thing has been swapped for its moving version; returns its model ref. */
const movesBy = (page, id) =>
  page
    .waitForFunction((id) => {
      const r = window.__engine.entities.get(id);
      return r?.animation && r.assetRef?.source === 'generated' ? r.assetRef.id : null;
    }, id, { timeout: 60_000 })
    .then((h) => h.jsonValue());

const heightOf = (page, id) => page.evaluate((id) => window.__engine.getWorldAabb(window.__engine.entities.get(id).entity).halfExtents.y * 2, id);

/** Lets the 3D world run for a while (it keeps animating by itself). */
const wait = (page, ms) => page.waitForTimeout(ms);

test('the editor opens without errors', async ({ page }) => {
  const errors = await openEditor(page);
  await wait(page, 2000);
  await expect(page.locator('canvas').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('a thing from the library can be added, moved and taken out', async ({ page }) => {
  const errors = await openEditor(page);
  const car = await addFromLibrary(page, 'Car');
  expect(await page.evaluate((id) => window.__engine.entities.get(id).vehicle, car)).toBeTruthy();

  await page.evaluate((id) => window.__engine.setEntityPosition(id, [4, 0, -3]), car);
  const [x, , z] = await positionOf(page, car);
  expect(x).toBeCloseTo(4, 0);
  expect(z).toBeCloseTo(-3, 0);

  await page.evaluate((id) => window.__engine.removeEntity(id), car);
  expect(await page.evaluate(() => window.__engine.listEntities())).not.toContain(car);
  expect(errors).toEqual([]);
});

test('a saved world loads back the same', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const car = await addFromLibrary(page, 'Car');
  await page.evaluate(({ man, car }) => {
    const engine = window.__engine;
    engine.setEntityPosition(man, [2, 0, 1]);
    engine.setEntityPosition(car, [-5, 0, 4]);
    engine.setWeather('snow');
  }, { man, car });

  // serializeScene checks the result against the scene schema itself and
  // throws if it doesn't fit.
  const scene = await page.evaluate(() => window.__engine.serializeScene({ title: 'Test world' }).scene);
  expect(scene.entities).toHaveLength(2);
  expect(scene.environment.weather.type).toBe('snow');

  const loaded = await page.evaluate(async (scene) => {
    const { resolveAssetUrl } = await import('/apps/web/src/services/publish.js');
    const engine = window.__engine;
    engine.clearScene();
    engine.setWeather('clear');
    const { warnings } = await engine.loadScene(scene, resolveAssetUrl);
    return {
      warnings,
      weather: engine.getWeather(),
      things: engine.listEntities().map((id) => {
        const record = engine.entities.get(id);
        const p = record.entity.getPosition();
        return { name: record.name, vehicle: !!record.vehicle, x: p.x, z: p.z };
      }),
    };
  }, scene);

  expect(loaded.warnings).toEqual([]);
  expect(loaded.weather).toBe('snow');
  const byName = Object.fromEntries(loaded.things.map((t) => [t.name, t]));
  expect(Object.keys(byName).sort()).toEqual(['Car', 'Man']);
  expect(byName.Car.vehicle).toBe(true);
  expect(byName.Car.x).toBeCloseTo(-5, 0);
  expect(byName.Car.z).toBeCloseTo(4, 0);
  expect(errors).toEqual([]);
});

test('playing as the Man, he walks forward', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  expect(await page.evaluate((id) => window.__engine.setActivePlayer(id), man)).toBe(true);

  const start = await positionOf(page, man);
  await page.evaluate(() => window.__engine.setMoveInput({ forward: true }));
  await wait(page, 1500);
  await page.evaluate(() => window.__engine.setMoveInput({ forward: false }));
  const end = await positionOf(page, man);

  expect(distance(start, end)).toBeGreaterThan(1);
  expect(errors).toEqual([]);
});

test('the Man can get in the car, drive it and get out', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const car = await addFromLibrary(page, 'Car');
  await page.evaluate(({ man, car }) => {
    const engine = window.__engine;
    engine.setEntityPosition(car, [0, 0, 0]);
    engine.setEntityPosition(man, [3, 0, 0]);
    engine.setActivePlayer(man);
  }, { man, car });

  expect(await page.evaluate((id) => window.__engine.enterVehicle(id), car)).toBe(true);
  expect(await page.evaluate(() => window.__engine.driving?.mode)).toBe('drive');
  expect(await page.evaluate(() => window.__engine.activePlayerId)).toBe(car);

  const start = await positionOf(page, car);
  await page.evaluate(() => window.__engine.setMoveInput({ forward: true }));
  await wait(page, 2000);
  await page.evaluate(() => window.__engine.setMoveInput({ forward: false }));
  await wait(page, 1500); // let it roll to a stop
  expect(distance(start, await positionOf(page, car))).toBeGreaterThan(1);

  expect(await page.evaluate(() => window.__engine.exitVehicle())).toBe(true);
  expect(await page.evaluate(() => window.__engine.driving)).toBeNull();
  expect(await page.evaluate(() => window.__engine.activePlayerId)).toBe(man);
  expect(await page.evaluate((id) => window.__engine.entities.get(id).entity.enabled, man)).toBe(true);
  expect(errors).toEqual([]);
});

test('every kind of weather can be switched on', async ({ page }) => {
  const errors = await openEditor(page);
  for (const type of ['cloudy', 'rain', 'storm', 'snow', 'fog', 'clear']) {
    await page.evaluate((t) => window.__engine.setWeather(t), type);
    await wait(page, 400);
    expect(await page.evaluate(() => window.__engine.getWeather())).toBe(type);
  }
  expect(errors).toEqual([]);
});

test('walking past the edge of the world leads into the other dimension and back', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  await page.evaluate((id) => window.__engine.setActivePlayer(id), man);
  expect(await page.evaluate(() => window.__engine.dimension)).toBe(0);

  await page.evaluate((id) => window.__engine.setEntityPosition(id, [300, 0, 0]), man);
  await page.waitForFunction(() => window.__engine.dimension > 0.9);

  await page.evaluate((id) => window.__engine.setEntityPosition(id, [0, 0, 0]), man);
  await page.waitForFunction(() => window.__engine.dimension === 0);
  expect(errors).toEqual([]);
});

// ---- Undo, redo and duplicate ----

/** Waits until the editor has recorded exactly `n` undo steps. */
const undoSteps = (page, n) => page.waitForFunction((n) => window.__engine.history?.undo.length === n && !window.__engine.history.busy, n);
const idle = (page) => page.waitForFunction(() => !window.__engine.history.busy);

test('adding, moving and removing can be undone and redone', async ({ page }) => {
  const errors = await openEditor(page);
  const car = await addFromLibrary(page, 'Car');
  await undoSteps(page, 1);
  const placed = await positionOf(page, car);

  await page.evaluate((id) => window.__engine.setEntityPosition(id, [4, 0, -3]), car);
  await undoSteps(page, 2);

  await page.keyboard.press('Control+z'); // the move
  await undoSteps(page, 1);
  expect(distance(await positionOf(page, car), placed)).toBeLessThan(0.01);

  await page.keyboard.press('Control+z'); // adding it
  await undoSteps(page, 0);
  expect(await page.evaluate(() => window.__engine.listEntities())).toEqual([]);

  await page.keyboard.press('Control+y'); // back again, still a vehicle
  await undoSteps(page, 1);
  expect(await page.evaluate((id) => window.__engine.entities.get(id)?.vehicle, car)).toBe('drive');
  await page.keyboard.press('Control+Shift+z');
  await undoSteps(page, 2);
  const [x, , z] = await positionOf(page, car);
  expect([Math.round(x), Math.round(z)]).toEqual([4, -3]);

  await page.evaluate((id) => window.__engine.removeEntity(id), car);
  await undoSteps(page, 3);
  await page.keyboard.press('Control+z');
  await undoSteps(page, 2);
  expect(await page.evaluate(() => window.__engine.listEntities())).toEqual([car]);
  expect(errors).toEqual([]);
});

test('the Undo and Redo buttons undo a change of weather', async ({ page }) => {
  const errors = await openEditor(page);
  const undo = page.getByRole('button', { name: 'Undo' });
  const redo = page.getByRole('button', { name: 'Redo' });
  await expect(undo).toBeDisabled();

  await page.evaluate(() => window.__engine.setWeather('rain'));
  await undoSteps(page, 1);
  await expect(undo).toBeEnabled();
  await undo.click();
  await idle(page);
  expect(await page.evaluate(() => window.__engine.getWeather())).toBe('clear');
  await expect(redo).toBeEnabled();
  await redo.click();
  await idle(page);
  expect(await page.evaluate(() => window.__engine.getWeather())).toBe('rain');
  expect(errors).toEqual([]);
});

test('Duplicate puts a copy next to the original, and undo takes it away', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  await undoSteps(page, 1);
  await page.evaluate((id) => {
    window.__engine.setEntityScaleLevel(id, 2);
    window.__engine.selectEntity(id);
  }, man);
  await undoSteps(page, 2);

  await page.getByRole('button', { name: /Duplicate/ }).click();
  await undoSteps(page, 3);
  const things = await page.evaluate(() =>
    window.__engine.listEntities().map((id) => {
      const r = window.__engine.entities.get(id);
      const p = r.entity.getPosition();
      return { id, name: r.name, scaleLevel: r.scaleLevel, x: p.x, z: p.z };
    })
  );
  expect(things.map((t) => t.name)).toEqual(['Man', 'Man 2']);
  expect(things[1].scaleLevel).toBe(2);
  expect(Math.hypot(things[0].x - things[1].x, things[0].z - things[1].z)).toBeGreaterThan(0.5);
  // The copy is selected, so Ctrl+D copies again.
  expect(await page.evaluate(() => window.__engine.selectedId)).toBe(things[1].id);

  await page.keyboard.press('Control+z');
  await undoSteps(page, 2);
  expect(await page.evaluate(() => window.__engine.listEntities())).toEqual([man]);
  expect(errors).toEqual([]);
});

test('undoing "take it out" puts the part back into the place', async ({ page }) => {
  const errors = await openEditor(page);
  await page.getByRole('button', { name: /Places/ }).first().click();
  const city = await addFromLibrary(page, 'City');
  await undoSteps(page, 1);

  // Triangles the City draws (a taken-out van leaves a hole).
  const drawn = () =>
    page.evaluate((id) => {
      let n = 0;
      window.__engine.entities.get(id).entity.findComponents('render').forEach((r) =>
        r.meshInstances.forEach((mi) => {
          if (mi.visible) n += mi.mesh.primitive[0].count;
        })
      );
      return n;
    }, city);
  const whole = await drawn();

  const part = await page.evaluate((id) => window.__engine.takeOutPart(id, { mesh: 130, triangle: 592 }, 'thing', { name: 'Van' }), city);
  expect(part).toBeTruthy();
  await undoSteps(page, 2);
  const withHole = await drawn();
  expect(withHole).toBeLessThan(whole);

  await page.keyboard.press('Control+z');
  await undoSteps(page, 1);
  expect(await page.evaluate(() => window.__engine.listEntities().length)).toBe(1);
  expect(await drawn()).toBe(whole);

  await page.keyboard.press('Control+y');
  await undoSteps(page, 2);
  expect(await page.evaluate((id) => !!window.__engine.entities.get(id)?.part, part)).toBe(true);
  expect(await drawn()).toBe(withHole);
  expect(errors).toEqual([]);
});

test('walking about as the player is not something to undo', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  await undoSteps(page, 1);
  await page.evaluate((id) => window.__engine.setActivePlayer(id), man);
  await page.evaluate(() => window.__engine.setMoveInput({ forward: true }));
  await wait(page, 1200);
  // A last step and leave player mode at once, before the editor's next check.
  await page.evaluate((id) => {
    const engine = window.__engine;
    engine.setMoveInput({ forward: false });
    engine.entities.get(id).entity.translate(0.5, 0, 0.5);
    engine.clearActivePlayer();
  }, man);
  await wait(page, 1500);
  expect(await page.evaluate(() => window.__engine.history.undo.length)).toBe(1);
  expect(errors).toEqual([]);
});

// ---- Starting a world ----

test('a first visit offers ready-made worlds and a tour', async ({ page }) => {
  const errors = await openEditor(page, { welcome: true });
  const dialog = page.getByRole('dialog', { name: 'Build a world, then step inside it' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /Fox meadow/ }).click();
  await expect(dialog).toBeHidden();

  const names = await page.evaluate(() => window.__engine.listEntities().map((id) => window.__engine.entities.get(id).name).sort());
  expect(names).toEqual(['Car', 'Fox', 'Fox', 'Man']);
  await expect(page.getByRole('textbox', { name: 'World name' })).toHaveValue('Fox meadow');
  // The Man in it learns to move, as if he'd been added by hand.
  const man = await page.evaluate(() => window.__engine.listEntities().find((id) => window.__engine.entities.get(id).name === 'Man'));
  await movesBy(page, man);
  expect(await page.evaluate(() => window.__engine.history.undo.length)).toBe(0);

  // "Show me around first" was ticked: six steps, then it closes.
  const tour = page.getByRole('dialog', { name: 'Tour of the editor' });
  await expect(tour).toContainText('1 of 6');
  for (let i = 0; i < 5; i++) await tour.getByRole('button', { name: 'Next' }).click();
  await expect(tour).toContainText('6 of 6');
  await tour.getByRole('button', { name: 'Start building' }).click();
  await expect(tour).toBeHidden();

  // Not shown again.
  await page.reload();
  await page.waitForFunction(() => window.__engine?.app);
  await expect(page.getByRole('dialog', { name: 'Build a world, then step inside it' })).toBeHidden();
  expect(errors).toEqual([]);
});

test('New offers the same choice, and can start empty', async ({ page }) => {
  const errors = await openEditor(page);
  await addFromLibrary(page, 'Car');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Start a new world' });
  await expect(dialog).toContainText('Save it first');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(await page.evaluate(() => window.__engine.listEntities().length)).toBe(1);

  await page.getByRole('button', { name: 'New', exact: true }).click();
  await dialog.getByRole('checkbox').uncheck();
  await dialog.getByRole('button', { name: 'Start with an empty world' }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.__engine.listEntities())).toEqual([]);
  await expect(page.getByRole('dialog', { name: 'Tour of the editor' })).toBeHidden();
  expect(errors).toEqual([]);
});

test('every ready-made world opens without anything missing', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await openEditor(page);
  const results = await page.evaluate(async () => {
    const { STARTERS } = await import('/apps/web/src/starters.js');
    const { resolveAssetUrl } = await import('/apps/web/src/services/publish.js');
    const out = [];
    for (const s of STARTERS) {
      const { warnings } = await window.__engine.loadScene(s.scene, resolveAssetUrl);
      out.push({ id: s.id, warnings, things: window.__engine.listEntities().length, player: window.__engine.activePlayerId });
    }
    return out;
  });
  for (const r of results) {
    expect(r.warnings, r.id).toEqual([]);
    expect(r.things, r.id).toBeGreaterThan(1);
    expect(r.player, r.id).toBeTruthy();
  }
  expect(errors).toEqual([]);
});

// ---- Picture quality ----

/** What the 3D view is drawing: 'rich' (extra passes) or 'simple', and whether the passes are really on. */
const picture = (page) =>
  page.evaluate(() => {
    const e = window.__engine;
    return { current: e.graphics.current, passes: e.camera.camera.framePasses?.length || 0 };
  });

test('the picture can be rich or simple, and the choice is remembered', async ({ page }) => {
  const errors = await openEditor(page);
  expect(await picture(page)).toEqual({ current: 'rich', passes: 1 });

  await page.getByRole('tab', { name: /World/ }).click();
  await page.getByRole('button', { name: /Simple/ }).click();
  expect(await picture(page)).toEqual({ current: 'simple', passes: 0 });
  await wait(page, 300);

  await page.reload();
  await page.waitForFunction(() => window.__engine?.app);
  expect(await picture(page)).toEqual({ current: 'simple', passes: 0 });
  await page.getByRole('tab', { name: /World/ }).click();
  await expect(page.getByRole('button', { name: /Simple/ })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /Rich/ }).click();
  expect(await picture(page)).toEqual({ current: 'rich', passes: 1 });
  expect(errors).toEqual([]);
});

test('in VR the picture is simple, and rich again afterwards', async ({ page }) => {
  const errors = await openEditor(page);
  expect((await picture(page)).current).toBe('rich');
  await page.evaluate(() => window.__engine.handleXRStart());
  expect(await picture(page)).toEqual({ current: 'simple', passes: 0 });
  await wait(page, 300);
  await page.evaluate(() => window.__engine.handleXREnd());
  expect(await picture(page)).toEqual({ current: 'rich', passes: 1 });
  await wait(page, 300);
  expect(errors).toEqual([]);
});

test('the VR viewer opens a published world', async ({ page, request }) => {
  const scene = JSON.parse(await (await import('node:fs/promises')).readFile('shared/scene/starters/snow-day.world.json', 'utf8'));
  const res = await request.post('/api/scenes', { data: scene });
  expect(res.status()).toBe(201);
  const { viewPath } = await res.json();

  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.location().url.endsWith('/favicon.ico')) errors.push(msg.text());
  });
  await page.goto(viewPath);
  await expect(page.getByText('Snow day')).toBeVisible();
  await wait(page, 1500);
  expect(errors).toEqual([]);
});

// ---- Characters learn to move by themselves ----

test('a character added to the world learns to move by itself', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const tall = await heightOf(page, man);
  await page.evaluate((id) => window.__engine.setActivePlayer(id), man);

  await movesBy(page, man);
  expect(await page.evaluate((id) => window.__engine.entities.get(id).name, man)).toBe('Man');
  expect(await heightOf(page, man)).toBeCloseTo(tall, 1);
  expect(await page.evaluate(() => window.__engine.activePlayerId)).toBe(man);
  // Adding him is one step; learning to move isn't another.
  await wait(page, 600);
  expect(await page.evaluate(() => window.__engine.history.undo.length)).toBe(1);
  await page.evaluate(() => window.__engine.clearActivePlayer());
  await page.keyboard.press('Control+z');
  await undoSteps(page, 0);
  expect(await page.evaluate(() => window.__engine.listEntities())).toEqual([]);
  expect(errors).toEqual([]);
});

test('the same character is only rigged once, and the Guide can still talk', async ({ page }) => {
  const errors = await openEditor(page);
  const first = await addFromLibrary(page, 'Man');
  const guide = await addFromLibrary(page, 'Guide'); // the same model file as the Man
  const [a, b] = await Promise.all([movesBy(page, first), movesBy(page, guide)]);
  expect(b).toBe(a);
  expect(await page.evaluate((id) => window.__engine.entities.get(id).interactable?.label, guide)).toBe('Talk to the guide');
  expect(errors).toEqual([]);
});

test('a car is not turned into a character', async ({ page }) => {
  const errors = await openEditor(page);
  const car = await addFromLibrary(page, 'Car');
  await wait(page, 3000);
  expect(await page.evaluate((id) => {
    const r = window.__engine.entities.get(id);
    return { moves: !!r.animation, source: r.assetRef.source };
  }, car)).toEqual({ moves: false, source: 'builtin' });
  expect(errors).toEqual([]);
});

// ---- Placing things ----

/** A world point (or a thing's top middle) as a page position for the mouse. */
async function onScreen(page, point) {
  return page.evaluate((point) => {
    const e = window.__engine;
    let p;
    if (typeof point === 'string') {
      const box = e.getWorldAabb(e.entities.get(point).entity);
      p = new box.center.constructor(box.center.x, box.center.y + box.halfExtents.y * 0.98, box.center.z);
    } else {
      p = new (e.camera.getPosition().constructor)(...point);
    }
    const s = e.camera.camera.worldToScreen(p);
    const rect = e.canvas.getBoundingClientRect();
    return { x: rect.left + s.x, y: rect.top + s.y };
  }, point);
}

/** Bottom and top of a thing, and where it is. */
const extent = (page, id) =>
  page.evaluate((id) => {
    const e = window.__engine;
    const r = e.entities.get(id);
    const b = e.getWorldAabb(r.entity);
    return { bottom: b.center.y - b.halfExtents.y, top: b.center.y + b.halfExtents.y, x: b.center.x, z: b.center.z, yaw: r.rotation[1], level: r.scaleLevel };
  }, id);

/** Looks down at the middle of the world from a little way off, so tests know where things are on screen. */
const lookAtMiddle = (page) =>
  page.evaluate(() => {
    const e = window.__engine;
    e.orbit.yaw = 0;
    e.orbit.pitch = -35;
    e.orbit.dist = 9;
    e.insideTarget = null;
    e.orbitTarget.set(0, 0.5, 0);
    e.updateCamera();
  });

test('a thing dragged over another one stands on top of it', async ({ page }) => {
  const errors = await openEditor(page);
  const car = await addFromLibrary(page, 'Car');
  const man = await addFromLibrary(page, 'Man');
  await page.evaluate(({ car, man }) => {
    const e = window.__engine;
    e.setEntityScaleLevel(car, 30); // a big car, easy to hit
    e.setEntityPosition(car, [0, 0, 0]);
    e.dropToGround(car);
    e.setEntityPosition(man, [-2, 0, 3]);
    e.dropToGround(man);
    e.selectEntity(null);
  }, { car, man });
  await lookAtMiddle(page);
  await wait(page, 300);

  const from = await onScreen(page, man);
  const to = await onScreen(page, car);
  const carTop = (await extent(page, car)).top;
  await page.mouse.move(from.x, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();

  const after = await extent(page, man);
  expect(after.bottom).toBeGreaterThan(0.3); // up off the ground
  expect(after.bottom).toBeLessThan(carTop + 0.05); // on the car, not floating above it
  expect(errors).toEqual([]);
});

test('the ring turns the selected thing and the knob resizes it from its feet', async ({ page }) => {
  const errors = await openEditor(page);
  const car = await addFromLibrary(page, 'Car');
  await page.evaluate((id) => {
    const e = window.__engine;
    e.setEntityPosition(id, [0, 0, 0]);
    e.dropToGround(id);
    e.setEntityRotation(id, [0, 0, 0]);
    e.selectEntity(id);
  }, car);
  await lookAtMiddle(page);
  await wait(page, 300);
  const before = await extent(page, car);

  // Turn: grab the knob on the ring and take it a quarter of the way round.
  const layout = await page.evaluate(() => {
    const l = window.__engine.handleLayout();
    return { c: [l.center.x, l.base, l.center.z], r: l.radius, knob: [l.turnKnob.x, l.turnKnob.y, l.turnKnob.z] };
  });
  const knob = await onScreen(page, layout.knob);
  const quarter = await onScreen(page, [layout.c[0] + layout.r, layout.c[1], layout.c[2]]);
  await page.mouse.move(knob.x, knob.y);
  await page.mouse.down();
  await page.mouse.move(quarter.x, quarter.y, { steps: 10 });
  await page.mouse.up();
  const turned = await extent(page, car);
  expect(turned.yaw % 15).toBe(0);
  expect(Math.abs(((turned.yaw - before.yaw + 540) % 360) - 180)).toBeCloseTo(90, -1);

  // Resize: pull the size knob away from the middle.
  const sizeKnob = await onScreen(page, await page.evaluate(() => {
    const k = window.__engine.handleLayout().sizeKnob;
    return [k.x, k.y, k.z];
  }));
  const middle = await onScreen(page, layout.c);
  await page.mouse.move(sizeKnob.x, sizeKnob.y);
  await page.mouse.down();
  await page.mouse.move(sizeKnob.x + (sizeKnob.x - middle.x), sizeKnob.y + (sizeKnob.y - middle.y), { steps: 10 });
  await page.mouse.up();
  const bigger = await extent(page, car);
  expect(bigger.level).toBeGreaterThan(before.level + 10);
  expect(bigger.bottom).toBeCloseTo(before.bottom, 2);
  expect(bigger.top - bigger.bottom).toBeGreaterThan((before.top - before.bottom) * 1.3);

  // All of that is two undo steps.
  await undoSteps(page, 3);
  expect(errors).toEqual([]);
});

test('dragging a card shows where it will land, and it lands there', async ({ page }) => {
  const errors = await openEditor(page);
  const car = await addFromLibrary(page, 'Car');
  await page.evaluate((id) => {
    const e = window.__engine;
    e.setEntityScaleLevel(id, 30);
    e.setEntityPosition(id, [0, 0, 0]);
    e.dropToGround(id);
    e.selectEntity(null);
  }, car);
  await lookAtMiddle(page);
  await wait(page, 300);
  const carTop = (await extent(page, car)).top;
  const target = await onScreen(page, car);

  const card = page.getByTitle('Drag onto the scene, or click to add "Fox"');
  const cardBox = await card.boundingBox();
  await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x - 40, target.y, { steps: 8 });
  await page.mouse.move(target.x, target.y, { steps: 4 });
  await page.waitForFunction(() => window.__engine.dropPreview?.entity?.enabled);
  const ghost = await page.evaluate(() => {
    const e = window.__engine;
    const b = e.boxOf(e.dropPreview.entity);
    return { feet: b.center.y - b.halfExtents.y, height: b.halfExtents.y * 2 };
  });
  expect(ghost.feet).toBeGreaterThan(0.3); // on the car

  const before = await page.evaluate(() => window.__engine.listEntities());
  await page.mouse.up();
  const fox = (await page.waitForFunction((before) => window.__engine.listEntities().find((id) => !before.includes(id)), before)).jsonValue();
  const id = await fox;
  await page.waitForFunction(() => !(window.__engine.pendingLoads > 0));
  expect(await page.evaluate(() => window.__engine.dropPreview?.entity ?? null)).toBeNull();
  const landed = await extent(page, id);
  expect(landed.top - landed.bottom).toBeCloseTo(ghost.height, 1); // the preview was the right size
  expect(landed.bottom).toBeGreaterThan(0.3);
  expect(landed.bottom).toBeLessThan(carTop + 0.05);
  expect(errors).toEqual([]);
});

test('clicking a card twice puts two things side by side, not on top of each other', async ({ page }) => {
  const errors = await openEditor(page);
  const a = await addFromLibrary(page, 'Car');
  const b = await addFromLibrary(page, 'Car');
  const [ea, eb] = [await extent(page, a), await extent(page, b)];
  expect(eb.bottom).toBeLessThan(0.05);
  expect(Math.hypot(ea.x - eb.x, ea.z - eb.z)).toBeGreaterThan(0.5);
  expect(errors).toEqual([]);
});

test('the panel only offers "walks about by itself", and only for things that move', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  await movesBy(page, man);
  await page.evaluate((id) => window.__engine.selectEntity(id), man);
  await page.getByRole('tab', { name: /Things/ }).click();
  await expect(page.getByRole('checkbox', { name: /Walks about by itself/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Make it move/ })).toHaveCount(0);

  const car = await addFromLibrary(page, 'Car');
  await page.evaluate((id) => window.__engine.selectEntity(id), car);
  await expect(page.getByRole('checkbox', { name: /Walks about by itself/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Make it move/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('still characters in a world that is opened learn to move', async ({ page }) => {
  const scene = JSON.parse(await (await import('node:fs/promises')).readFile('shared/scene/starters/snow-day.world.json', 'utf8'));
  await page.addInitScript((scene) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('vr-world-builder.autosave', JSON.stringify({ savedAt: new Date().toISOString(), scene }));
      sessionStorage.setItem('seeded', '1');
    }
  }, scene);
  const errors = await openEditor(page);
  await page.getByRole('button', { name: 'Carry on' }).click();
  const man = await page.waitForFunction(() =>
    window.__engine.listEntities().find((id) => window.__engine.entities.get(id).name === 'Man') || null
  ).then((h) => h.jsonValue());
  await movesBy(page, man);
  expect(errors).toEqual([]);
});

test('the Super Human from the library learns to walk', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await openEditor(page);
  const hero = await addFromLibrary(page, 'Super Human');
  await movesBy(page, hero);
  expect(await page.evaluate((id) => window.__engine.entities.get(id).animation.names, hero)).toEqual(
    expect.arrayContaining(['Idle', 'Walk', 'Run', 'Jump'])
  );
  // About as tall as the Man.
  const tall = await heightOf(page, hero);
  expect(tall).toBeGreaterThan(1.2);
  expect(tall).toBeLessThan(1.8);
  expect(errors).toEqual([]);
});

test('a long Things list scrolls in its own box, so the panel does not stretch', async ({ page }) => {
  const errors = await openEditor(page);
  await page.evaluate(async () => {
    const e = window.__engine;
    for (let i = 0; i < 14; i++) {
      await e.loadGlbAsset(`fox_${i}`, '/assets/objects/fox.glb', [i * 2 - 14, 0, -6], { name: `Fox ${i + 1}`, autoSelect: false });
    }
    e.selectEntity(null);
  });
  await page.getByRole('tab', { name: /Things/ }).click();
  const list = page.getByTestId('things-list');
  await expect(list).toContainText('Fox 14');
  const box = await list.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
  expect(box.client).toBeLessThanOrEqual(300);
  expect(box.scroll).toBeGreaterThan(box.client); // it scrolls
  // The tips under the list are still on screen without scrolling the panel.
  await expect(page.getByText('Scroll to zoom')).toBeInViewport();
  // The library's cards have their own box too.
  const cards = await page.getByTestId('library-cards').evaluate((el) => getComputedStyle(el).overflowY);
  expect(cards).toBe('auto');
  expect(errors).toEqual([]);
});

test('in Eyes view you look out of the character, not at the inside of its head', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  await movesBy(page, man);
  const drawn = () =>
    page.evaluate((id) => window.__engine.entities.get(id).entity.findComponents('render').some((r) => r.meshInstances.some((mi) => mi.visible)), man);
  await page.getByRole('tab', { name: /Player/ }).click();
  await page.locator('select').last().selectOption(man);
  await page.getByRole('button', { name: 'Eyes' }).click();
  await wait(page, 200);
  expect(await drawn()).toBe(false);
  // Back again in the other views, and when you stop being it.
  await page.getByRole('button', { name: 'Behind' }).click();
  await wait(page, 200);
  expect(await drawn()).toBe(true);
  await page.getByRole('button', { name: 'Eyes' }).click();
  await wait(page, 200);
  await page.getByRole('button', { name: /Stop being/ }).click();
  await wait(page, 200);
  expect(await drawn()).toBe(true);
  expect(errors).toEqual([]);
});

// ---- Loading feedback ----

test('a big model shows how much has downloaded, then the panel goes', async ({ page, context }) => {
  test.setTimeout(120_000);
  const errors = await openEditor(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 3 * 1024 * 1024, uploadThroughput: 1e6 });

  await page.getByTitle('Drag onto the scene, or click to add "Super Human"').click();
  const panel = page.getByRole('status', { name: 'Loading' });
  await expect(panel).toContainText('Super Human');
  await expect(panel).toContainText(/Downloading \d+%/);
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await expect(panel).toBeHidden({ timeout: 90_000 }); // downloaded, set up, and learned to move
  expect(errors).toEqual([]);
});

test('making a model shows its steps and how long it has taken', async ({ page }) => {
  const errors = await openEditor(page);
  await page.getByRole('tab', { name: /Make/ }).click();
  const practice = page.getByRole('button', { name: 'Practice' });
  test.skip(!(await practice.isEnabled()), 'the server running already has practice mode off');
  await practice.click();
  await page.getByRole('textbox').last().fill('a red rocket');
  await page.getByRole('button', { name: 'Make it!' }).click();
  const progress = page.getByTestId('making-progress');
  await expect(progress).toContainText('Drawing a picture');
  await expect(progress).toContainText('Building it in 3D');
  await expect(progress).toContainText(/\d:\d\d/);
  await expect(progress).toContainText('✓'); // a step done
  await expect(progress).toBeHidden({ timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('every person and place in the library loads without errors', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = await openEditor(page);
  const people = ['Woman in purple', 'Woman in white', 'Woman in check', 'Woman in hijab', 'Woman in red', 'Young man', 'Old man'];
  for (const name of people) {
    const id = await addFromLibrary(page, name);
    // Shrunk to the usual size and standing on the ground, upright.
    expect(await heightOf(page, id)).toBeCloseTo(1.5, 1);
    expect((await positionOf(page, id))[1]).toBeCloseTo(0, 1);
  }
  await page.getByRole('button', { name: /Places/ }).first().click();
  for (const name of ['Park', 'Farm', 'Apartment', 'Skatepark', 'Campsite']) {
    const id = await addFromLibrary(page, name);
    // You arrive standing on its floor, not in the air above it.
    await page.waitForFunction((id) => window.__engine.entities.get(id)?.collision?.cols && !window.__engine.pendingView, id, { timeout: 120_000 });
    const eye = await page.evaluate(() => window.__engine.insideTarget.y);
    expect(eye).toBeLessThan(20);
    await page.evaluate((id) => window.__engine.removeEntity(id), id);
  }
  expect(errors).toEqual([]);
});
