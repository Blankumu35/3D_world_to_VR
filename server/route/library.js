// "My things": models kept in the left-hand library, and objects saved
// from the world with their size and turn (see library/storage.js).
//
//   GET    /api/library          -> { items: [{ id, name, type, model, preset, createdAt }] }
//   POST   /api/library          body: the raw .glb bytes
//                                 headers: X-Asset-Name (URI-encoded), X-Asset-Type: object|environment,
//                                          X-Asset-Preset (optional, URI-encoded JSON)
//                                 -> 201 { item }
//   POST   /api/library/link     { name, type, model: { source, id }, preset } -> 201 { item }
//                                 for objects whose model is already stored (built-in,
//                                 generated or kept), so nothing is uploaded again
//   PATCH  /api/library/:id      { name?, preset? } -> { item }
//   DELETE /api/library/:id      -> 204 (hidden from the panel; file kept)
//
// The .glb is sent as the raw request body rather than JSON/base64, so a
// 20 MB model isn't inflated by a third on the way.

import express from 'express';
import { MAX_MODEL_BYTES } from '../generate/storage.js';
import {
  saveUpload,
  saveLink,
  listUploads,
  updateUpload,
  removeUpload,
  isUploadId,
  cleanType,
  cleanModelRef
} from '../library/storage.js';

const router = express.Router();

const toItem = (r) => ({
  id: r.id,
  name: r.name,
  type: r.type,
  model: r.model,
  preset: r.preset,
  bytes: r.bytes ?? null,
  createdAt: r.createdAt
});

const notFound = (res) => res.status(404).json({ error: 'That model is not in My things.' });

/** Reads a URI-encoded header; '' if missing or badly encoded. */
function header(req, name) {
  try {
    return decodeURIComponent(req.get(name) || '');
  } catch {
    return '';
  }
}

router.get('/', async (req, res, next) => {
  try {
    res.json({ items: (await listUploads()).map(toItem) });
  } catch (err) {
    next(err);
  }
});

router.post('/link', async (req, res, next) => {
  try {
    const type = cleanType(req.body?.type);
    if (!type) return res.status(400).json({ error: 'Say whether this is an object or an environment.' });
    const model = await cleanModelRef(req.body?.model);
    if (!model) return res.status(400).json({ error: 'That model could not be found, so it was not saved.' });
    const record = await saveLink({ name: req.body?.name, type, model, preset: req.body?.preset });
    res.status(201).json({ item: toItem(record) });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/',
  express.raw({ type: () => true, limit: MAX_MODEL_BYTES }),
  async (req, res, next) => {
    try {
      const type = cleanType(req.get('X-Asset-Type'));
      if (!type) return res.status(400).json({ error: 'Say whether this is an object or an environment.' });

      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(400).json({ error: 'No model was sent.' });
      }

      let preset = null;
      try {
        preset = JSON.parse(header(req, 'X-Asset-Preset') || 'null');
      } catch {
        // ignore a malformed preset; the model is still kept
      }

      let record;
      try {
        record = await saveUpload(req.body, { name: header(req, 'X-Asset-Name'), type, preset });
      } catch {
        // assertGlb rejected it: empty, too big, or not a .glb
        return res.status(400).json({ error: 'Only .glb model files (under 60 MB) can be kept.' });
      }
      res.status(201).json({ item: toItem(record) });
    } catch (err) {
      next(err);
    }
  }
);

router.patch('/:id', async (req, res, next) => {
  try {
    if (!isUploadId(req.params.id)) return notFound(res);
    const { name, preset } = req.body || {};
    const record = await updateUpload(req.params.id, { name, preset });
    if (!record) return notFound(res);
    res.json({ item: toItem(record) });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    if (!isUploadId(req.params.id) || !(await removeUpload(req.params.id))) return notFound(res);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
