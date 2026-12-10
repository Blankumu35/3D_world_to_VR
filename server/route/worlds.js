// "My worlds": saved worlds, for the Open world dialog (see worlds/store.js).
//
//   GET    /api/worlds        -> { items: [{ id, title, thumbnail, objectCount, source, createdAt, updatedAt }] }
//   GET    /api/worlds/:id    -> { world: { ...summary, scene } }
//   POST   /api/worlds        { id?, scene, thumbnail? } -> { world: summary }
//                             saves over the world with that id, or adds a new one
//   DELETE /api/worlds/:id    -> 204
//
// Scenes are checked against the scene schema before saving, the same check
// publishing uses.

import express from 'express';
import { validateScene } from '../../shared/scene/validateScene.js';
import { getWorldStore, isWorldId } from '../worlds/store.js';

const router = express.Router();
const store = () => getWorldStore(validateScene);

// A small JPEG/PNG picture of the world, as a data: URL; anything else is dropped.
const MAX_THUMBNAIL = 300 * 1024;
function cleanThumbnail(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_THUMBNAIL) return null;
  return /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(raw) ? raw : null;
}

router.get('/', async (req, res, next) => {
  try {
    res.json({ items: await (await store()).list() });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const world = isWorldId(req.params.id) ? await (await store()).get(req.params.id) : null;
    if (!world) return res.status(404).json({ error: 'That world has been deleted or never existed.' });
    res.json({ world });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const { id, scene, thumbnail } = req.body || {};
    const check = validateScene(scene);
    if (!check.ok) return res.status(400).json({ error: 'This world could not be saved.', details: check.errors });
    const world = await (await store()).save({
      id: isWorldId(id) ? id : null,
      scene,
      thumbnail: cleanThumbnail(thumbnail),
      source: req.body?.source === 'file' ? 'file' : null
    });
    res.status(id && world.id === id ? 200 : 201).json({ world });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    if (!isWorldId(req.params.id) || !(await (await store()).remove(req.params.id))) {
      return res.status(404).json({ error: 'That world has already been deleted.' });
    }
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
