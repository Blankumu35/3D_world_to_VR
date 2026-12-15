// Text/picture-to-3D generation.
//
// Generation takes 10 seconds to several minutes, longer than a request
// should stay open, so it's a job API:
//
//   GET  /api/generate/providers   which makers are set up, and turns left
//   POST /api/generate             { provider, mode: 'text'|'image', prompt?, image? }
//                                  -> 202 { job }   (image is a data: URL)
//   GET  /api/generate/jobs/:id    -> { job }        poll every ~2 s
//   GET  /api/generate/models      every model made so far (newest first)
//   POST /api/generate/rig         { asset: { source, id }, name? } -> 202 { job }:
//                                  "make it move". Gives any .glb the server
//                                  has (built-in, uploaded to My things, or
//                                  made by any maker) a skeleton and
//                                  idle/walk/run/jump, here on the server for
//                                  free (generate/autoRig.js); the result is a
//                                  new generated model. { assetId } alone
//                                  still means a generated model.
//
// The finished model is served from /api/generated/<assetId>.glb (see
// server/index.js) and saved in scenes as { source: 'generated', id }.
// API keys stay on this server; the browser never sees them.

import express from 'express';
import { createTrellisProvider } from '../generate/providers/trellis.js';
import { createPracticeProvider } from '../generate/providers/practice.js';
import { checkPrompt } from '../generate/promptFilter.js';
import { cleanSessionId, takeTurn, limitsSummary } from '../generate/limits.js';
import { startJob, getJob, publicJob } from '../generate/jobs.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listModels, readModelMeta, isAssetId, GENERATED_DIR } from '../generate/storage.js';
import { UPLOADS_DIR, isUploadId } from '../library/storage.js';
import { getAssetById } from '../../apps/web/src/assets/AssetLibrary.js';
import crypto from 'node:crypto';
import { autoRig, RigError } from '../generate/autoRig.js';
import { GenerationError } from '../generate/errors.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'web', 'public');
const MAX_RIG_BYTES = 60 * 1024 * 1024; // as for generated models

// What a child sees when a model can't learn to move.
const RIG_MESSAGES = {
  'already moves': 'It can already move!',
  "can't tell where its legs are":
    "I couldn't find its legs. This works for characters standing on two legs, or animals on four, facing forwards.",
  default: "This one can't learn to move. Characters and animals with clear arms and legs work best."
};

// "Make it move", as a job like any other: free, and done on this server.
const autoRigger = {
  id: 'autorig',
  concurrency: 2,
  async run({ glb }, report) {
    await report({ stage: 'Finding its arms and legs', progress: 20 });
    try {
      const { glb: rigged } = await autoRig(glb);
      await report({ stage: 'Teaching it to move', progress: 80 });
      return { glb: rigged, preview: null, taskId: null };
    } catch (err) {
      if (err instanceof RigError) {
        throw new GenerationError(`autoRig: ${err.message}`, RIG_MESSAGES[err.message] || RIG_MESSAGES.default);
      }
      throw err;
    }
  }
};

/**
 * The .glb file behind a scene asset ref, or an error message. Only files
 * the server itself holds: built-in models, My things uploads, and
 * generated models.
 */
async function findModelFile(ref) {
  const { source, id } = ref || {};
  let file = null;
  let name = null;
  if (source === 'generated' && isAssetId(id)) {
    const meta = await readModelMeta(id);
    if (!meta) return { error: "That model can't be found." };
    if (meta.mode === 'rig') return { error: 'It can already move!' };
    file = path.join(GENERATED_DIR, `${id}.glb`);
    name = meta.name;
  } else if (source === 'upload' && isUploadId(id)) {
    file = path.join(UPLOADS_DIR, `${id}.glb`);
  } else if (source === 'builtin') {
    const url = getAssetById(String(id || ''))?.url || '';
    if (!/^\/assets\/[\w./-]+\.glb$/i.test(url) || url.includes('..')) {
      return { error: 'Only single-file .glb models can learn to move.' };
    }
    file = path.join(PUBLIC_DIR, url);
    name = getAssetById(id).name;
  } else {
    return { error: "That model can't be found." };
  }
  try {
    const stat = await fs.stat(file);
    if (stat.size > MAX_RIG_BYTES) return { error: 'That model is too big to learn to move.' };
    return { glb: await fs.readFile(file), name };
  } catch {
    return { error: "That model can't be found." };
  }
}

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const providers = [createTrellisProvider(), createPracticeProvider()];
const providerById = new Map(providers.map((p) => [p.id, p]));

const router = express.Router();

const sessionOf = (req) => cleanSessionId(req.get('X-Generation-Session'));

/** Decodes a data: URL and checks it really is a PNG, JPEG or WebP. */
function decodeImage(dataUrl) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!match) return null;
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) return null;
  const isPng = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
  const isWebp = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  const mimeType = isPng ? 'image/png' : isJpeg ? 'image/jpeg' : isWebp ? 'image/webp' : null;
  return mimeType ? { buffer, mimeType } : null;
}

router.get('/providers', (req, res) => {
  res.json({
    providers: providers.map((p) => ({
      id: p.id,
      label: p.label,
      description: p.description,
      supports: p.supports,
      ...p.status()
    })),
    limits: limitsSummary(sessionOf(req))
  });
});

router.post('/', (req, res) => {
  const { provider: providerId, mode } = req.body || {};
  const provider = providerById.get(providerId);
  if (!provider) return res.status(400).json({ error: 'Choose a maker.' });

  const status = provider.status();
  if (!status.available) return res.status(503).json({ error: status.reason });

  if (mode !== 'text' && mode !== 'image') return res.status(400).json({ error: 'Choose words or a picture.' });
  if (!provider.supports[mode]) return res.status(400).json({ error: `${provider.label} can't do that.` });

  // Prompt: required for text; optional for pictures (used as the name),
  // but checked either way because it is shown and saved.
  let prompt = '';
  if (mode === 'text' || req.body.prompt) {
    const check = checkPrompt(req.body.prompt);
    if (!check.ok) return res.status(400).json({ error: check.reason });
    prompt = check.prompt;
  }

  let image = null;
  if (mode === 'image') {
    image = decodeImage(req.body.image);
    if (!image) return res.status(400).json({ error: 'Choose a PNG, JPEG or WebP picture under 8 MB.' });
  }

  const sessionId = sessionOf(req);
  const refused = takeTurn(sessionId);
  if (refused) return res.status(429).json({ error: refused });

  const job = startJob(provider, { mode, prompt, image, sessionId });
  res.status(202).json({ job: publicJob(job), limits: limitsSummary(sessionId) });
});

// The editor asks for every character added to a world to be rigged, so
// the same model is rigged once: a finished rig is found again by the
// model file's contents (the Man and the Guide share one file), a rig still
// being made is shared, and a model that can't be rigged is remembered.
const rigging = new Map(); // file hash -> job id
const unriggable = new Map(); // file hash -> message for a child

async function findRigged(hash) {
  const models = await listModels();
  const found = models.find((m) => m.mode === 'rig' && m.rigOf?.hash === hash);
  if (!found) return null;
  try {
    await fs.access(path.join(GENERATED_DIR, `${found.id}.glb`));
    return found;
  } catch {
    return null;
  }
}

router.post('/rig', async (req, res, next) => {
  try {
    const ref = req.body?.asset || { source: 'generated', id: String(req.body?.assetId || '') };
    const model = await findModelFile(ref);
    if (model.error) return res.status(400).json({ error: model.error });
    const name = String(req.body?.name || model.name || 'My model').slice(0, 40);
    const hash = crypto.createHash('sha256').update(model.glb).digest('hex');

    if (unriggable.has(hash)) return res.status(400).json({ error: unriggable.get(hash) });
    const done = await findRigged(hash);
    if (done) {
      return res.json({
        job: { id: null, status: 'done', stage: 'Ready', progress: 100, mode: 'rig', name: done.name, assetId: done.id },
        limits: limitsSummary(sessionOf(req))
      });
    }
    const running = rigging.has(hash) && getJob(rigging.get(hash));
    if (running && running.status !== 'failed') {
      return res.status(202).json({ job: publicJob(running), limits: limitsSummary(sessionOf(req)) });
    }

    // Free and local, so it doesn't use up the AI maker's turns.
    const rigJob = {
      ...autoRigger,
      run: async (_input, report, signal) => {
        try {
          return await autoRigger.run(model, report, signal);
        } catch (err) {
          if (err.childMessage) unriggable.set(hash, err.childMessage);
          rigging.delete(hash);
          throw err;
        }
      }
    };
    const job = startJob(rigJob, {
      mode: 'rig',
      prompt: `${name} (moving)`,
      sessionId: null,
      meta: { rigOf: { source: ref.source, id: String(ref.id), hash } }
    });
    rigging.set(hash, job.id);
    res.status(202).json({ job: publicJob(job), limits: limitsSummary(sessionOf(req)) });
  } catch (err) {
    next(err);
  }
});

router.get('/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'That job has finished or never existed.' });
  res.json({ job: publicJob(job) });
});

router.get('/models', async (req, res, next) => {
  try {
    const models = await listModels();
    res.json({
      models: models.map((m) => ({
        id: m.id,
        name: m.name,
        provider: m.provider,
        mode: m.mode,
        url: `/api/generated/${m.id}.glb`,
        previewUrl: m.preview ? `/api/generated/${m.preview}` : null,
        createdAt: m.createdAt
      }))
    });
  } catch (err) {
    next(err);
  }
});

export default router;