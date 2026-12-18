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
  // The card may be on another library tab (Objects, Living, Places).
  const card = page.getByTitle(`Drag onto the scene, or click to add "${name}"`);
  for (const tab of [/Objects/, /Living/, /Places/]) {
    if (await card.count()) break;
    await page.getByRole('button', { name: tab }).first().click();
  }
  await card.click();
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

  await page.getByRole('button', { name: /Living/ }).first().click();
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

  await page.getByRole('button', { name: /Living/ }).first().click();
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

test('with the side panels open the camera sees as far to the sides as with them hidden', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const errors = await openEditor(page);
  const view = () => page.evaluate(() => {
    const e = window.__engine;
    const aspect = e.canvas.clientWidth / e.canvas.clientHeight;
    const v = (e.camera.camera.fov * Math.PI) / 180;
    return { fov: e.camera.camera.fov, across: (2 * Math.atan(Math.tan(v / 2) * aspect) * 180) / Math.PI };
  });
  const open = await view();
  // Both panels open: the 3D view is narrow, so the angle opens up...
  expect(open.fov).toBeGreaterThan(50);
  // ...and hidden, it's the usual 45 degrees on a wide view.
  await page.getByRole('button', { name: 'Hide this panel' }).first().click();
  await page.getByRole('button', { name: 'Hide this panel' }).first().click();
  await page.waitForTimeout(500);
  const hidden = await view();
  expect(hidden.fov).toBeCloseTo(45, 0);
  // Side to side, the narrow view still shows nearly as much.
  expect(open.across).toBeGreaterThan(hidden.across * 0.85);
  expect(errors).toEqual([]);
});

// ---- How heavy the world is for a headset ----

test('the headset meter goes from light to too heavy, and names the heaviest thing', async ({ page }) => {
  const errors = await openEditor(page);
  const meter = page.getByTestId('weight-meter');
  await expect(meter).toHaveAttribute('data-level', 'light');
  await expect(meter).toContainText('Light');
  await page.getByRole('button', { name: /Places/ }).first().click();
  await addFromLibrary(page, 'City');
  await expect(meter).toHaveAttribute('data-level', 'tooHeavy', { timeout: 30_000 });
  await meter.click();
  const details = page.getByRole('dialog', { name: 'World weight' });
  await expect(details).toContainText('Heaviest things');
  await expect(details).toContainText('City');
  expect(errors).toEqual([]);
});

// ---- "When ..., do ..." behaviours ----

const rulesOf = (page, id) => page.evaluate((id) => window.__engine.getTransform(id).behaviours, id);
const turnOf = (page, id) => page.evaluate((id) => {
  const q = window.__engine.entities.get(id).entity.getLocalRotation();
  return Math.round(q.y * 1000) / 1000;
}, id);

test('a thing can be given a rule in the panel, and it is saved, undone and copied', async ({ page }) => {
  const errors = await openEditor(page);
  const car = await addFromLibrary(page, 'Car');
  await page.evaluate((id) => window.__engine.selectEntity(id), car);
  const panel = page.getByTestId('behaviours');
  await panel.getByRole('button', { name: '+ Add a rule' }).click();
  const rule = panel.getByTestId('behaviour-rule').first();
  await rule.getByLabel('When').selectOption('every');
  await rule.getByLabel('Seconds').fill('2');
  await rule.getByLabel('Do').selectOption('sound');
  await rule.getByLabel('Sound').selectOption('horn');
  expect(await rulesOf(page, car)).toEqual([{ when: 'every', do: 'sound', seconds: 2, sound: 'horn' }]);

  // Saved with the world.
  const { scene: saved } = await page.evaluate(() => window.__engine.serializeScene({ title: 'Test' }));
  expect(saved.entities.find((e) => e.name === 'Car').behaviours).toEqual([{ when: 'every', do: 'sound', seconds: 2, sound: 'horn' }]);

  // Undo takes the rule away again (it waits for the world to settle first).
  await wait(page, 1200);
  // Quick edits can be one undo step; undo until the rule has gone.
  let undos = 0;
  while ((await rulesOf(page, car)).length && undos < 6) {
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    undos += 1;
    await wait(page, 300);
  }
  expect(await rulesOf(page, car)).toEqual([]);
  for (let i = 0; i < undos; i++) await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(() => rulesOf(page, car)).toEqual([{ when: 'every', do: 'sound', seconds: 2, sound: 'horn' }]);

  // A copy brings its rules with it.
  const copy = await page.evaluate((id) => window.__engine.duplicateEntity(id), car);
  expect(await rulesOf(page, copy)).toEqual([{ when: 'every', do: 'sound', seconds: 2, sound: 'horn' }]);
  expect(errors).toEqual([]);
});

test('rules run while playing, and stopping puts everything back', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const car = await addFromLibrary(page, 'Car');
  await page.evaluate((id) => window.__engine.setBehaviours(id, [
    { when: 'start', do: 'toggle' },
    { when: 'every', do: 'spin', seconds: 1 }
  ]), car);
  const restTurn = await turnOf(page, car);
  const restSpot = await positionOf(page, car);

  // Not playing: nothing happens.
  await wait(page, 1500);
  expect(await page.evaluate((id) => window.__engine.entities.get(id).entity.enabled, car)).toBe(true);

  // Playing: it hides at the start, and turns every second.
  await page.evaluate((id) => window.__engine.setActivePlayer(id), man);
  await expect.poll(() => page.evaluate((id) => window.__engine.entities.get(id).entity.enabled, car)).toBe(false);
  await page.evaluate((id) => window.__engine.tryBehaviour(id, { when: 'start', do: 'toggle' }), car); // show it again
  await expect.poll(() => turnOf(page, car), { timeout: 5000 }).not.toBe(restTurn);

  // Stop: back where it was, the way it was facing, and showing.
  await page.evaluate(() => window.__engine.clearActivePlayer());
  await wait(page, 200);
  expect(await page.evaluate((id) => window.__engine.entities.get(id).entity.enabled, car)).toBe(true);
  expect(await turnOf(page, car)).toBe(restTurn);
  expect(distance(await positionOf(page, car), restSpot)).toBeLessThan(0.01);
  expect(errors).toEqual([]);
});

test('"comes near" and "say" put a speech bubble over the thing', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const fox = await addFromLibrary(page, 'Fox');
  await page.evaluate((id) => window.__engine.setBehaviours(id, [{ when: 'near', do: 'say', text: 'Hello there!' }]), fox);
  const bubbles = () => page.evaluate(() => window.__engine.behaviourRunner.bubbles.length);
  // Far away: no bubble. Then the man is put right next to the fox.
  await page.evaluate(({ man, fox }) => {
    const e = window.__engine;
    const f = e.entities.get(fox).entity.getPosition();
    e.entities.get(man).entity.setPosition(f.x + 12, f.y, f.z);
    e.setActivePlayer(man);
  }, { man, fox });
  await wait(page, 300);
  expect(await bubbles()).toBe(0);
  await page.evaluate(({ man, fox }) => {
    const e = window.__engine;
    const f = e.entities.get(fox).entity.getPosition();
    e.entities.get(man).entity.setPosition(f.x + 1, f.y, f.z);
  }, { man, fox });
  await expect.poll(bubbles).toBe(1);
  expect(errors).toEqual([]);
});

test('rules run in the VR viewer too', async ({ page, request }) => {
  const scene = JSON.parse(await (await import('node:fs/promises')).readFile('shared/scene/starters/snow-day.world.json', 'utf8'));
  const target = scene.entities.find((e) => e.type === 'object');
  target.behaviours = [{ when: 'start', do: 'toggle' }];
  const res = await request.post('/api/scenes', { data: scene });
  expect(res.status()).toBe(201);
  const { viewPath } = await res.json();
  await page.goto(viewPath);
  await page.waitForFunction((id) => window.__engine?.entities.get(id), target.id, { timeout: 60_000 });
  await expect.poll(() => page.evaluate((id) => window.__engine.entities.get(id).entity.enabled, target.id)).toBe(false);
});

// ---- Physics: things that can be pushed, and bouncy things ----

test('a pushable box falls, is pushed by the player, and goes back when play stops', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const car = await addFromLibrary(page, 'Car');
  // A toy-sized car (light enough to kick), lifted into the air and pushable.
  await page.evaluate((id) => {
    const e = window.__engine;
    e.setEntityScaleLevel(id, e.factorToLevel ? e.factorToLevel(0.25) : -60);
    const p = e.entities.get(id).entity.getPosition();
    e.entities.get(id).entity.setPosition(p.x + 4, 3, p.z);
    e.setPhysics(id, 'push');
  }, car);
  await page.locator('[data-testid="physics"]').count(); // (panel may not be open)
  const start = await positionOf(page, car);
  await page.evaluate((id) => window.__engine.setActivePlayer(id), man);
  // It falls to the ground once physics has loaded.
  await expect.poll(async () => (await positionOf(page, car))[1], { timeout: 30_000 }).toBeLessThan(1);
  // Clicking it flicks it away (once it has landed).
  await wait(page, 1000);
  const before = await positionOf(page, car);
  await page.evaluate((id) => window.__engine.behaviourRunner.click(id), car);
  await expect.poll(async () => distance(await positionOf(page, car), before), { timeout: 10_000 }).toBeGreaterThan(0.5);
  // Stop: back in the air where it was put.
  await page.evaluate(() => window.__engine.clearActivePlayer());
  await wait(page, 200);
  const back = await positionOf(page, car);
  expect(distance(back, start)).toBeLessThan(0.01);
  expect(back[1]).toBeCloseTo(start[1], 2);
  // Saved with the world.
  const { scene } = await page.evaluate(() => window.__engine.serializeScene({ title: 'Test' }));
  expect(scene.entities.find((e) => e.name === 'Car').physics).toBe('push');
  expect(errors).toEqual([]);
});

test('"something hits it": a bouncy ball dropped on a thing makes it speak', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const fox = await addFromLibrary(page, 'Fox');
  const ball = await addFromLibrary(page, 'Robot');
  await page.evaluate(({ fox, ball, man }) => {
    const e = window.__engine;
    const f = e.entities.get(fox).entity.getPosition();
    e.entities.get(ball).entity.setPosition(f.x, f.y + 4, f.z);
    e.setPhysics(ball, 'bouncy');
    e.setBehaviours(fox, [{ when: 'hit', do: 'say', text: 'Ouch!' }]);
    const m = e.entities.get(man).entity.getPosition();
    e.entities.get(man).entity.setPosition(m.x + 15, m.y, m.z);
    e.setActivePlayer(man);
  }, { fox, ball, man });
  await expect.poll(() => page.evaluate(() => window.__engine.behaviourRunner.bubbles.length), { timeout: 30_000 }).toBe(1);
  expect(errors).toEqual([]);
});

test('"it\'s clicked" fires when a thing is clicked while playing, instead of selecting it', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const fox = await addFromLibrary(page, 'Fox');
  await page.evaluate(({ fox, man }) => {
    const e = window.__engine;
    e.setBehaviours(fox, [{ when: 'click', do: 'grow' }]);
    e.setActivePlayer(man);
    e.selectEntity(null);
  }, { fox, man });
  await wait(page, 300);
  // Click the middle of the fox on screen.
  const spot = await page.evaluate((id) => {
    const e = window.__engine;
    const c = e.getWorldAabb(e.entities.get(id).entity).center;
    const s = e.camera.camera.worldToScreen(c);
    const r = e.canvas.getBoundingClientRect();
    return { x: r.left + s.x, y: r.top + s.y };
  }, fox);
  const scale = () => page.evaluate((id) => window.__engine.entities.get(id).entity.getLocalScale().x, fox);
  const rest = await scale();
  await page.mouse.click(spot.x, spot.y);
  await expect.poll(scale, { timeout: 3000 }).toBeGreaterThan(rest * 1.1);
  await expect.poll(scale, { timeout: 3000 }).toBeCloseTo(rest, 4);
  expect(await page.evaluate(() => window.__engine.selectedId)).not.toBe(fox);
  expect(errors).toEqual([]);
});

test('"follow the player" walks after the player, and goes back when play stops', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const fox = await addFromLibrary(page, 'Fox');
  await page.evaluate(({ fox, man }) => {
    const e = window.__engine;
    const f = e.entities.get(fox).entity.getPosition();
    e.entities.get(man).entity.setPosition(f.x + 8, f.y, f.z);
    e.setBehaviours(fox, [{ when: 'start', do: 'follow' }]);
  }, { fox, man });
  const start = await positionOf(page, fox);
  await page.evaluate((id) => window.__engine.setActivePlayer(id), man);
  await expect.poll(async () => distance(await positionOf(page, fox), start), { timeout: 5000 }).toBeGreaterThan(2);
  await page.evaluate(() => window.__engine.clearActivePlayer());
  await wait(page, 200);
  expect(distance(await positionOf(page, fox), start)).toBeLessThan(0.01);
  expect(errors).toEqual([]);
});

// ---- People and animals ----

test('people and animals have their own library tab and group in the Things list', async ({ page }) => {
  const errors = await openEditor(page);
  await page.getByRole('button', { name: /Living/ }).first().click();
  await expect(page.getByTitle('Drag onto the scene, or click to add "Fox"')).toBeVisible();
  await expect(page.getByTitle('Drag onto the scene, or click to add "Car"')).toHaveCount(0);
  await addFromLibrary(page, 'Fox');
  await page.getByRole('button', { name: /Objects/ }).first().click();
  await addFromLibrary(page, 'Car');
  await page.evaluate(() => window.__engine.selectEntity(null));
  await page.getByRole('tab', { name: /Things/ }).click();
  const list = page.getByTestId('things-list');
  await expect(list).toContainText('People & animals (1)');
  await expect(list).toContainText('Objects (1)');
  expect(errors).toEqual([]);
});

const uprightness = (page, id) => page.evaluate((id) => {
  const e = window.__engine;
  return e.entities.get(id).entity.up.y;
}, id);

test('a person knocked over gets back up; a car knocked over stays down', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await openEditor(page);
  const fox = await addFromLibrary(page, 'Fox');
  await page.getByRole('button', { name: /Living/ }).first().click();
  const man = await addFromLibrary(page, 'Man');
  await page.getByRole('button', { name: /Objects/ }).first().click();
  const car = await addFromLibrary(page, 'Car');
  await page.evaluate(({ man, car, fox }) => {
    const e = window.__engine;
    e.entities.get(man).entity.setPosition(-4, 0, -4);
    e.entities.get(car).entity.setPosition(4, 0, -4);
    e.entities.get(fox).entity.setPosition(0, 0, 8);
    e.setPhysics(man, 'push');
    e.setPhysics(car, 'push');
    e.setActivePlayer(fox);
  }, { man, car, fox });
  await page.waitForFunction(() => window.__engine.behaviourRunner.physics.world, null, { timeout: 30_000 });
  // Knock both flat on their sides.
  await page.evaluate(({ man, car }) => {
    const ph = window.__engine.behaviourRunner.physics;
    for (const id of [man, car]) {
      const b = ph.bodies.get(id);
      const s = Math.SQRT1_2;
      b.body.setRotation({ x: 0, y: 0, z: s, w: s }, true);
      const t = b.body.translation();
      b.body.setTranslation({ x: t.x, y: 0.6, z: t.z }, true);
    }
  }, { man, car });
  await wait(page, 600);
  expect(await uprightness(page, man)).toBeLessThan(0.5);
  // The man gets up within a few seconds; the car is still on its side.
  await expect.poll(() => uprightness(page, man), { timeout: 8000 }).toBeGreaterThan(0.95);
  expect(await uprightness(page, car)).toBeLessThan(0.5);
  expect(errors).toEqual([]);
});

test('characters walk and drive up the skatepark ramp without jumping, but walls still stop them', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = await openEditor(page);
  await page.getByRole('button', { name: /Places/ }).first().click();
  const park = await addFromLibrary(page, 'Skatepark');
  await page.waitForFunction((id) => window.__engine.entities.get(id).collision?.cols, park, { timeout: 120_000 });
  // The kicker ramp: at (-8.35, -4.85) its floor rises 0.88 m over 2 m going +x.
  await page.getByRole('button', { name: /Living/ }).first().click();
  const man = await addFromLibrary(page, 'Man');
  const climb = (id) => page.evaluate(async (id) => {
    const e = window.__engine;
    const y0 = e.entities.get(id).entity.getPosition().y;
    let top = y0;
    e.setMoveInput({ forward: true });
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 100));
      top = Math.max(top, e.entities.get(id).entity.getPosition().y);
    }
    e.setMoveInput({ forward: false });
    return top - y0;
  }, id);
  await page.evaluate((id) => {
    const e = window.__engine;
    e.entities.get(id).entity.setPosition(-9.35, 1.8, -4.85);
    e.setEntityRotation(id, [0, 90, 0]);
    e.setActivePlayer(id);
  }, man);
  expect(await climb(man)).toBeGreaterThan(0.8);
  // A car (taller than a step, out in the open) is still a wall.
  await page.evaluate(() => window.__engine.clearActivePlayer());
  await page.getByRole('button', { name: /Objects/ }).first().click();
  const car = await addFromLibrary(page, 'Car');
  await page.evaluate(({ man, car }) => {
    const e = window.__engine;
    e.entities.get(car).entity.setPosition(6, 1.8, 8);
    e.entities.get(man).entity.setPosition(3, 1.8, 8);
    e.setEntityRotation(man, [0, 90, 0]);
    e.setActivePlayer(man);
  }, { man, car });
  await page.evaluate(async () => {
    const e = window.__engine;
    e.setMoveInput({ forward: true });
    await new Promise((r) => setTimeout(r, 3000));
    e.setMoveInput({ forward: false });
  });
  const box = await page.evaluate((id) => { const e = window.__engine; const b = e.getWorldAabb(e.entities.get(id).entity); return b.center.x - b.halfExtents.x; }, car);
  expect((await positionOf(page, man))[0]).toBeLessThan(box);
  expect(errors).toEqual([]);
});

test('momentum: the same kick sends a light thing much further than a heavy one', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await openEditor(page);
  const fox = await addFromLibrary(page, 'Fox');
  const big = await addFromLibrary(page, 'Car');
  const small = await addFromLibrary(page, 'Car');
  await page.evaluate(({ fox, big, small }) => {
    const e = window.__engine;
    e.setEntityScaleLevel(big, 60); // a full-size car (the library one is toy-sized)
    e.setEntityScaleLevel(small, -60); // a tiny toy car
    e.entities.get(big).entity.setPosition(-8, 0, -8);
    e.entities.get(small).entity.setPosition(6, 0, -6);
    e.entities.get(fox).entity.setPosition(0, 0, 8);
    e.setPhysics(big, 'push');
    e.setPhysics(small, 'push');
    e.setActivePlayer(fox);
  }, { fox, big, small });
  await page.waitForFunction(() => window.__engine.behaviourRunner.physics.world, null, { timeout: 30_000 });
  await wait(page, 1500); // settled on the ground
  const masses = await page.evaluate(({ big, small }) => {
    const ph = window.__engine.behaviourRunner.physics;
    return [ph.bodies.get(big).mass, ph.bodies.get(small).mass];
  }, { big, small });
  expect(masses[0]).toBeGreaterThan(masses[1] * 20);
  const before = [await positionOf(page, big), await positionOf(page, small)];
  await page.evaluate(({ big, small }) => {
    const ph = window.__engine.behaviourRunner.physics;
    ph.kick(big, { x: 0, z: -1 });
    ph.kick(small, { x: 0, z: -1 });
  }, { big, small });
  await wait(page, 2500);
  const movedBig = distance(await positionOf(page, big), before[0]);
  const movedSmall = distance(await positionOf(page, small), before[1]);
  expect(movedSmall).toBeGreaterThan(1);
  expect(movedSmall).toBeGreaterThan(movedBig * 5);
  expect(errors).toEqual([]);
});

test('momentum: walking into a light box pushes it; a heavy car stops the walker', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const toy = await addFromLibrary(page, 'Car');
  const car = await addFromLibrary(page, 'Car');
  await page.evaluate(({ man, toy, car }) => {
    const e = window.__engine;
    e.setEntityScaleLevel(toy, -60);
    e.setEntityScaleLevel(car, 60); // a full-size car (the library one is toy-sized)
    e.entities.get(man).entity.setPosition(0, 0, 0);
    e.entities.get(toy).entity.setPosition(0, 0, 1.2);
    e.entities.get(car).entity.setPosition(16, 0, 0);
    e.setPhysics(toy, 'push');
    e.setPhysics(car, 'push');
    e.setEntityRotation(man, [0, 0, 0]);
    e.setActivePlayer(man);
  }, { man, toy, car });
  await page.waitForFunction(() => window.__engine.behaviourRunner.physics.world, null, { timeout: 30_000 });
  await wait(page, 800);
  const walk = (ms) => page.evaluate(async (ms) => {
    const e = window.__engine;
    e.setMoveInput({ forward: true });
    await new Promise((r) => setTimeout(r, ms));
    e.setMoveInput({ forward: false });
  }, ms);
  // Into the toy car (+z): it gets pushed along ahead.
  const toyStart = await positionOf(page, toy);
  await walk(3000);
  expect((await positionOf(page, toy))[2] - toyStart[2]).toBeGreaterThan(1);
  // Into the real car (+x): it hardly moves, and the man stops at it.
  await page.evaluate(({ man }) => {
    const e = window.__engine;
    e.entities.get(man).entity.setPosition(5, 0, 0);
    e.setEntityRotation(man, [0, 90, 0]);
  }, { man });
  const carStart = await positionOf(page, car);
  await walk(3000);
  expect(distance(await positionOf(page, car), carStart)).toBeLessThan(0.3);
  const front = await page.evaluate((id) => { const e = window.__engine; const b = e.getWorldAabb(e.entities.get(id).entity); return b.center.x - b.halfExtents.x; }, car);
  expect((await positionOf(page, man))[0]).toBeLessThan(front);
  expect(errors).toEqual([]);
});

test('momentum: a car being driven sends a light ball flying', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const car = await addFromLibrary(page, 'Car');
  const ball = await addFromLibrary(page, 'Fox');
  await page.evaluate(({ man, car, ball }) => {
    const e = window.__engine;
    e.setEntityRotation(car, [0, 0, 0]);
    e.entities.get(car).entity.setPosition(0, 0, 0);
    e.entities.get(man).entity.setPosition(1.5, 0, 0);
    e.entities.get(ball).entity.setPosition(0, 0, 5);
    e.setEntityScaleLevel(ball, -40);
    e.setPhysics(ball, 'bouncy');
    e.setActivePlayer(man);
  }, { man, car, ball });
  await page.waitForFunction(() => window.__engine.behaviourRunner.physics.world, null, { timeout: 30_000 });
  await wait(page, 800);
  const forward = await page.evaluate((car) => {
    const e = window.__engine;
    e.enterVehicle(car);
    const f = e.vehicleShape(e.entities.get(car)).forward;
    return [f.x, f.z];
  }, car);
  // Point the ball in front of the car, whichever way the model faces.
  await page.evaluate(({ ball, forward }) => {
    window.__engine.behaviourRunner.physics.bodies.get(ball).body.setTranslation({ x: forward[0] * 5, y: 0.5, z: forward[1] * 5 }, true);
  }, { ball, forward });
  await wait(page, 600);
  const start = await positionOf(page, ball);
  // Drive until the car is well past where the ball was (a slow machine
  // runs fewer frames a second, so go by distance, not time).
  await page.evaluate(async ({ car, forward }) => {
    const e = window.__engine;
    e.setMoveInput({ forward: true });
    const t0 = performance.now();
    while (performance.now() - t0 < 20000) {
      const p = e.entities.get(car).entity.getPosition();
      if (p.x * forward[0] + p.z * forward[1] > 9) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    e.setMoveInput({ forward: false });
  }, { car, forward });
  expect(distance(await positionOf(page, ball), start)).toBeGreaterThan(3);
  expect(errors).toEqual([]);
});

// ---- More behaviours: signals, points, trampolines, jumps ----

/** Records every rule that fires: [{ id, when, do }]. */
const recordFired = (page) => page.evaluate(() => {
  window.__fired = [];
  window.__engine.onBehaviourFired = (id, rule) => window.__fired.push({ id, when: rule.when, do: rule.do });
});
const fired = (page) => page.evaluate(() => window.__fired);

test('a signal sent by one thing sets off another', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const button = await addFromLibrary(page, 'Fox');
  const door = await addFromLibrary(page, 'Car');
  await page.evaluate(({ man, button, door }) => {
    const e = window.__engine;
    e.setBehaviours(button, [{ when: 'click', do: 'signal', signal: 'red' }]);
    e.setBehaviours(door, [{ when: 'signal', do: 'toggle', signal: 'red' }, { when: 'signal', do: 'spin', signal: 'blue' }]);
    e.setActivePlayer(man);
  }, { man, button, door });
  await wait(page, 300);
  expect(await page.evaluate((id) => window.__engine.entities.get(id).entity.enabled, door)).toBe(true);
  await page.evaluate((id) => window.__engine.behaviourRunner.click(id), button);
  await expect.poll(() => page.evaluate((id) => window.__engine.entities.get(id).entity.enabled, door)).toBe(false);
  expect(errors).toEqual([]);
});

test('collecting things adds points, and stopping play resets the score', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const coin = await addFromLibrary(page, 'Fox');
  await page.evaluate(({ man, coin }) => {
    const e = window.__engine;
    e.setBehaviours(coin, [{ when: 'touch', do: 'collect' }]);
    const c = e.entities.get(coin).entity.getPosition();
    e.entities.get(man).entity.setPosition(c.x + 6, 0, c.z);
    e.setActivePlayer(man);
  }, { man, coin });
  await wait(page, 300);
  expect(await page.evaluate(() => window.__engine.behaviourRunner.score)).toBe(0);
  // Walk the man onto it.
  await page.evaluate(({ man, coin }) => {
    const e = window.__engine;
    const c = e.entities.get(coin).entity.getPosition();
    e.entities.get(man).entity.setPosition(c.x, 0, c.z);
  }, { man, coin });
  await expect.poll(() => page.evaluate(() => window.__engine.behaviourRunner.score)).toBe(1);
  expect(await page.evaluate((id) => window.__engine.entities.get(id).entity.enabled, coin)).toBe(false);
  expect(await page.evaluate(() => !!window.__engine.behaviourRunner.scorePanel)).toBe(true);
  await page.evaluate(() => window.__engine.clearActivePlayer());
  await wait(page, 200);
  expect(await page.evaluate(() => window.__engine.behaviourRunner.score)).toBe(0);
  expect(await page.evaluate((id) => window.__engine.entities.get(id).entity.enabled, coin)).toBe(true);
  expect(errors).toEqual([]);
});

test('a trampoline: bumping into it bounces the player up, again and again', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const pad = await addFromLibrary(page, 'Car');
  await recordFired(page);
  await page.evaluate(({ man, pad }) => {
    const e = window.__engine;
    e.setBehaviours(pad, [{ when: 'touch', do: 'bounce' }]);
    const b = e.getWorldAabb(e.entities.get(pad).entity);
    e.entities.get(man).entity.setPosition(b.center.x, b.center.y + b.halfExtents.y, b.center.z);
    e.setActivePlayer(man);
  }, { man, pad });
  let top = 0;
  for (let i = 0; i < 40; i++) {
    await wait(page, 150);
    top = Math.max(top, (await positionOf(page, man))[1]);
  }
  expect(top).toBeGreaterThan(3);
  expect((await fired(page)).filter((f) => f.do === 'bounce').length).toBeGreaterThan(1);
  expect(errors).toEqual([]);
});

test('"the player jumps", "walks away" and "now and then" fire', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const fox = await addFromLibrary(page, 'Fox');
  await recordFired(page);
  await page.evaluate(({ man, fox }) => {
    const e = window.__engine;
    e.setBehaviours(fox, [{ when: 'jump', do: 'hop' }, { when: 'far', do: 'say', text: 'Bye!' }, { when: 'random', do: 'shake' }]);
    const f = e.entities.get(fox).entity.getPosition();
    e.entities.get(man).entity.setPosition(f.x + 1, 0, f.z);
    e.setActivePlayer(man);
  }, { man, fox });
  await wait(page, 500);
  await page.evaluate(() => window.__engine.jump?.() ?? window.__engine.setMoveInput({ jump: true }));
  await wait(page, 300);
  await page.evaluate(() => window.__engine.setMoveInput({ jump: false }));
  await expect.poll(async () => (await fired(page)).some((f) => f.when === 'jump'), { timeout: 5000 }).toBe(true);
  // Walk away (put far off): "Bye!"
  await page.evaluate(({ man, fox }) => {
    const e = window.__engine;
    const f = e.entities.get(fox).entity.getPosition();
    e.entities.get(man).entity.setPosition(f.x + 10, 0, f.z);
  }, { man, fox });
  await expect.poll(async () => (await fired(page)).some((f) => f.when === 'far')).toBe(true);
  await expect.poll(async () => (await fired(page)).some((f) => f.when === 'random'), { timeout: 12_000 }).toBe(true);
  expect(errors).toEqual([]);
});

test('every new action can be tried in the editor, and things are put back afterwards', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = await openEditor(page);
  const fox = await addFromLibrary(page, 'Fox');
  const start = await positionOf(page, fox);
  for (const what of ['dance', 'shake', 'wander', 'glow', 'colour', 'collect', 'signal', 'bounce']) {
    const ok = await page.evaluate(({ id, what }) => window.__engine.tryBehaviour(id, { when: 'click', do: what, signal: 'green' }), { id: fox, what });
    expect(ok).toBe(true);
  }
  // The panel lists actions in groups and asks which signal.
  await page.evaluate((id) => {
    const e = window.__engine;
    e.setBehaviours(id, [{ when: 'signal', do: 'signal', signal: 'blue' }]);
    e.selectEntity(id);
  }, fox);
  const rule = page.getByTestId('behaviour-rule').first();
  await expect(rule.getByLabel('Which signal it listens for')).toHaveValue('blue');
  await expect(rule.getByLabel('Which signal it sends')).toHaveValue('blue');
  expect(await rule.getByLabel('Do').locator('optgroup').count()).toBeGreaterThan(2);
  // After the previews (wandering lasts a few seconds), it's back as it was.
  await wait(page, 7000);
  expect(distance(await positionOf(page, fox), start)).toBeLessThan(0.01);
  expect(await page.evaluate((id) => window.__engine.entities.get(id).entity.enabled, fox)).toBe(true);
  expect(await page.evaluate(() => window.__engine.behaviourRunner.recoloured.size)).toBe(0);
  expect(errors).toEqual([]);
});

// ---- Superpowers ----

test('the Super Human comes with powers; they are picked in the Player tab, saved and undone', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = await openEditor(page);
  const hero = await addFromLibrary(page, 'Super Human');
  expect(await page.evaluate((id) => window.__engine.getPowers(id), hero)).toEqual(['fly', 'jump', 'strength']);
  const man = await addFromLibrary(page, 'Man');
  expect(await page.evaluate((id) => window.__engine.getPowers(id), man)).toEqual([]);
  await page.evaluate((id) => window.__engine.setActivePlayer(id), man);
  await page.getByRole('tab', { name: /Player/ }).click().catch(() => {});
  const group = page.getByRole('group', { name: 'Superpowers' });
  await group.getByRole('button', { name: /Dash/ }).click();
  await group.getByRole('button', { name: /Invisible/ }).click();
  await expect(group.getByRole('button', { name: /Dash/ })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate((id) => window.__engine.getPowers(id), man)).toEqual(['dash', 'invisible']);
  // The keys show up in the hints.
  await expect(page.getByText('dash', { exact: true })).toBeVisible();
  const { scene } = await page.evaluate(() => window.__engine.serializeScene({ title: 'Test' }));
  expect(scene.entities.find((e) => e.name === 'Man').powers).toEqual(['dash', 'invisible']);
  expect(scene.entities.find((e) => e.name === 'Super Human').powers).toEqual(['fly', 'jump', 'strength']);
  // Undo takes them off again (quick edits can be one undo step).
  await page.evaluate(() => window.__engine.clearActivePlayer());
  await wait(page, 1200);
  let undos = 0;
  while ((await page.evaluate((id) => window.__engine.getPowers(id), man)).length && undos < 6) {
    await page.keyboard.press('Control+z');
    await wait(page, 300);
    undos += 1;
  }
  expect(await page.evaluate((id) => window.__engine.getPowers(id), man)).toEqual([]);
  expect(await page.evaluate((id) => window.__engine.entities.has(id), man)).toBe(true);
  expect(errors).toEqual([]);
});

test('flying: Space goes up, letting go hovers, C comes back down to land', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  await page.evaluate((id) => {
    const e = window.__engine;
    e.entities.get(id).entity.setPosition(0, 0, 0);
    e.setPowers(id, ['fly']);
    e.setActivePlayer(id);
  }, man);
  await wait(page, 300);
  const ground = (await positionOf(page, man))[1];
  const hold = (key, ms) => page.evaluate(async ({ key, ms }) => {
    const e = window.__engine;
    e.setMoveInput({ [key]: true });
    await new Promise((r) => setTimeout(r, ms));
    e.setMoveInput({ [key]: false });
  }, { key, ms });
  await hold('jump', 1200);
  const up = (await positionOf(page, man))[1];
  expect(up - ground).toBeGreaterThan(1.5);
  await wait(page, 800);
  expect(Math.abs((await positionOf(page, man))[1] - up)).toBeLessThan(0.3); // hovering
  // Flies forward too.
  const before = await positionOf(page, man);
  await hold('forward', 800);
  expect(distance(await positionOf(page, man), before)).toBeGreaterThan(0.4);
  await hold('descend', 3000);
  expect(Math.abs((await positionOf(page, man))[1] - ground)).toBeLessThan(0.1);
  expect(await page.evaluate(() => window.__engine.flying)).toBe(false);
  expect(errors).toEqual([]);
});

test('super jump, super speed and dash take the character much further', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  await page.evaluate((id) => {
    const e = window.__engine;
    e.entities.get(id).entity.setPosition(0, 0, 0);
    e.setEntityRotation(id, [0, 0, 0]);
    e.setActivePlayer(id);
  }, man);
  await wait(page, 300);
  const peak = () => page.evaluate(async (id) => {
    const e = window.__engine;
    const y0 = e.entities.get(id).entity.getPosition().y;
    let top = y0;
    e.setMoveInput({ jump: true });
    const t0 = performance.now();
    while (performance.now() - t0 < 2200) {
      await new Promise((r) => requestAnimationFrame(r));
      top = Math.max(top, e.entities.get(id).entity.getPosition().y);
    }
    e.setMoveInput({ jump: false });
    await new Promise((r) => setTimeout(r, 2500));
    return top - y0;
  }, man);
  const normal = await peak();
  await page.evaluate((id) => window.__engine.setPowers(id, ['jump']), man);
  const superJump = await peak();
  expect(superJump).toBeGreaterThan(normal * 2.5);
  expect(superJump).toBeGreaterThan(10);

  const walk = () => page.evaluate(async (id) => {
    const e = window.__engine;
    e.entities.get(id).entity.setPosition(0, 0, -20);
    await new Promise((r) => setTimeout(r, 200));
    e.setMoveInput({ forward: true });
    await new Promise((r) => setTimeout(r, 1000));
    e.setMoveInput({ forward: false });
    await new Promise((r) => setTimeout(r, 600));
    return e.entities.get(id).entity.getPosition().z + 20;
  }, man);
  const slow = await walk();
  await page.evaluate((id) => window.__engine.setPowers(id, ['speed']), man);
  const fast = await walk();
  expect(fast).toBeGreaterThan(slow * 2);

  // Dash: Q shoots it about 6 m forward; without the power Q does nothing.
  await page.evaluate((id) => window.__engine.setPowers(id, []), man);
  const dashBy = () => page.evaluate(async (id) => {
    const e = window.__engine;
    e.entities.get(id).entity.setPosition(0, 0, 0);
    await new Promise((r) => setTimeout(r, 100));
    e.setMoveInput({ dash: true });
    e.setMoveInput({ dash: false });
    await new Promise((r) => setTimeout(r, 100));
    return e.entities.get(id).entity.getPosition().z;
  }, man);
  expect(Math.abs(await dashBy())).toBeLessThan(0.1);
  await page.evaluate((id) => window.__engine.setPowers(id, ['dash']), man);
  expect(await dashBy()).toBeGreaterThan(5);
  expect(errors).toEqual([]);
});

test('super strength pushes a full-size car; a force blast throws things away', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const car = await addFromLibrary(page, 'Car');
  const box = await addFromLibrary(page, 'Car');
  await page.evaluate(({ man, car, box }) => {
    const e = window.__engine;
    e.setEntityScaleLevel(car, 60);
    e.setEntityScaleLevel(box, -60);
    e.entities.get(man).entity.setPosition(5, 0, 0);
    e.setEntityRotation(man, [0, 90, 0]);
    e.entities.get(car).entity.setPosition(16, 0, 0);
    e.entities.get(box).entity.setPosition(-10, 0, 10);
    e.setPhysics(car, 'push');
    e.setPhysics(box, 'push');
    e.setPowers(man, ['strength', 'blast']);
    e.setActivePlayer(man);
  }, { man, car, box });
  await page.waitForFunction(() => window.__engine.behaviourRunner.physics.world, null, { timeout: 30_000 });
  await wait(page, 800);
  expect(await page.evaluate((id) => window.__engine.behaviourRunner.physics.isHeavy(id), car)).toBe(false);
  // Start just in front of the car, then walk into it.
  await page.evaluate(({ man, car }) => {
    const e = window.__engine;
    const b = e.getWorldAabb(e.entities.get(car).entity);
    e.entities.get(man).entity.setPosition(b.center.x - b.halfExtents.x - 1, 0, b.center.z);
  }, { man, car });
  await wait(page, 300);
  const carStart = await positionOf(page, car);
  await page.evaluate(async () => {
    const e = window.__engine;
    e.setMoveInput({ forward: true });
    await new Promise((r) => setTimeout(r, 3500));
    e.setMoveInput({ forward: false });
  });
  expect((await positionOf(page, car))[0] - carStart[0]).toBeGreaterThan(1);

  // Blast: the small thing next to it flies away from it.
  await page.evaluate(({ man, box }) => {
    const e = window.__engine;
    const b = e.entities.get(box).entity.getPosition();
    e.entities.get(man).entity.setPosition(b.x + 1.5, 0, b.z);
  }, { man, box });
  await wait(page, 300);
  const boxStart = await positionOf(page, box);
  await page.evaluate(() => { const e = window.__engine; e.setMoveInput({ blast: true }); e.setMoveInput({ blast: false }); });
  await wait(page, 1500);
  const boxEnd = await positionOf(page, box);
  expect(boxStart[0] - boxEnd[0]).toBeGreaterThan(2); // away from the man, who is on its +x side
  expect(errors).toEqual([]);
});

test('invisible: see-through, and "follow the player" stops noticing you', async ({ page }) => {
  const errors = await openEditor(page);
  const man = await addFromLibrary(page, 'Man');
  const fox = await addFromLibrary(page, 'Fox');
  await page.evaluate(({ fox, man }) => {
    const e = window.__engine;
    const f = e.entities.get(fox).entity.getPosition();
    e.entities.get(man).entity.setPosition(f.x + 8, f.y, f.z);
    e.setBehaviours(fox, [{ when: 'start', do: 'follow' }]);
    e.setPowers(man, ['invisible']);
  }, { fox, man });
  const start = await positionOf(page, fox);
  await page.evaluate((id) => window.__engine.setActivePlayer(id), man);
  await wait(page, 2000);
  expect(distance(await positionOf(page, fox), start)).toBeLessThan(0.2);
  const opacity = await page.evaluate((id) => {
    const r = window.__engine.entities.get(id);
    return r.entity.findComponents('render')[0].meshInstances[0].material.opacity;
  }, man);
  expect(opacity).toBeLessThan(0.5);
  // Turning it off: seen again, and solid again.
  await page.evaluate((id) => window.__engine.setPowers(id, []), man);
  await expect.poll(async () => distance(await positionOf(page, fox), start), { timeout: 5000 }).toBeGreaterThan(1);
  const solid = await page.evaluate((id) => {
    const r = window.__engine.entities.get(id);
    return r.entity.findComponents('render')[0].meshInstances[0].material.opacity;
  }, man);
  expect(solid).toBe(1);
  expect(errors).toEqual([]);
});
