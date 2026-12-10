// TRELLIS (Microsoft, MIT licence), run on Hugging Face. Free within
// your Hugging Face GPU quota; the open-source comparison in the report.
//
// Two Hugging Face services are used, both with your HF_TOKEN:
//
//   1. Text prompts only: a text-to-image model through Hugging Face
//      Inference Providers (default FLUX.1-schnell, Apache 2.0) draws a
//      picture of the object on a plain background. TRELLIS's best model
//      takes pictures, not text, and the text-only TRELLIS Spaces are
//      third-party copies (at least one uploads results to an unrelated
//      server), so text goes through a picture first. Tripo does the
//      same thing internally.
//
//   2. The official TRELLIS Space (trellis-community/TRELLIS) through the
//      Gradio client. Its /generate_and_extract_glb endpoint accepts an
//      image and returns the generated GLB in output slot 2.
//      ZeroGPU time is charged to the HF_TOKEN account (a few models a day
//      on a free account, many more on PRO).
//
// Spaces change without notice, so before each job this reads the
// Space's own API description (view_api) and fills in parameters by name.
// If an endpoint has gone, the error says which one.
//
// Settings (.env):
//   HF_TOKEN                    required (fine-grained, with "Make calls to
//                               Inference Providers" and access to public Spaces)
//   TRELLIS_SPACE               default trellis-community/TRELLIS
//   HF_TEXT_TO_IMAGE_MODEL      default black-forest-labs/FLUX.1-schnell
//   HF_TEXT_TO_IMAGE_PROVIDER   default auto
//   TRELLIS_TEXTURE_SIZE        default 1024
//   TRELLIS_MESH_SIMPLIFY       default 0.95 (higher = fewer triangles)

import { Client, handle_file } from '@gradio/client';
import { InferenceClient } from '@huggingface/inference';
import { download, assertGlb } from '../storage.js';
import { GenerationError, MESSAGES } from '../errors.js';

/** Wraps a child's prompt so the picture is easy to turn into 3D. */
export function picturePrompt(prompt) {
  return (
    `${prompt}. A single object on its own, a cute 3D toy model, whole object in view, ` +
    'centred, plain white background, soft even lighting, no text, no shadows on the background'
  );
}

/** Default text-to-image: Hugging Face Inference Providers. */
async function hfTextToImage({ prompt, token, model, provider, signal }) {
  const client = new InferenceClient(token);
  let blob;
  try {
    blob = await client.textToImage(
      { model, provider, inputs: picturePrompt(prompt) },
      { outputType: 'blob', signal }
    );
  } catch (err) {
    const detail = String(err?.message || err || 'Unknown Hugging Face error');
    if (/401|403|gated|access to this model|accept.*condition|unauthori[sz]ed/i.test(detail)) {
      throw new GenerationError(
        `Hugging Face text-to-image access was rejected: ${detail}`,
        'Hugging Face could not access the image model. Accept its access conditions and check that your token allows Inference Providers.'
      );
    }
    if (/402|429|quota|billing|credit|rate.?limit/i.test(detail)) {
      throw new GenerationError(
        `Hugging Face text-to-image quota/provider limit: ${detail}`,
        'Hugging Face has no image-generation credits remaining, so text-to-3D cannot start. Add Inference Provider credits or use Picture mode with an uploaded image.'
      );
    }
    throw new GenerationError(
      `Hugging Face text-to-image failed: ${detail}`,
      'Hugging Face could not draw the picture for that prompt. Check the server log for the image-maker error, then try again.'
    );
  }
  return { buffer: Buffer.from(await blob.arrayBuffer()), mimeType: blob.type || 'image/png' };
}

/** Turns a Gradio file result ({ url, path, ... } or a string) into a URL. */
function fileUrl(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  return value.url || value.path || null;
}

/** TRELLIS omits metallicFactor, whose glTF default makes its textures render dark without reflections. */
export function setDefaultMetalnessToZero(glb) {
  if (!Buffer.isBuffer(glb) || glb.toString('ascii', 0, 4) !== 'glTF' || glb.readUInt32LE(4) !== 2) {
    throw new Error('The provider did not send back a .glb model.');
  }

  const chunks = [];
  let jsonChunkIndex = -1;
  let offset = 12;
  while (offset + 8 <= glb.length) {
    const length = glb.readUInt32LE(offset);
    const type = glb.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > glb.length) throw new Error('The GLB contains an invalid chunk.');
    chunks.push({ type, data: glb.subarray(dataStart, dataEnd) });
    if (type === 0x4e4f534a) jsonChunkIndex = chunks.length - 1;
    offset = dataEnd;
  }

  if (offset !== glb.length || jsonChunkIndex < 0) throw new Error('The GLB has no valid JSON chunk.');
  const document = JSON.parse(chunks[jsonChunkIndex].data.toString('utf8').trim());
  let changed = false;
  for (const material of document.materials || []) {
    const pbr = material.pbrMetallicRoughness;
    if (pbr && pbr.metallicFactor === undefined) {
      pbr.metallicFactor = 0;
      changed = true;
    }
  }
  if (!changed) return glb;

  const json = Buffer.from(JSON.stringify(document));
  const padding = (4 - (json.length % 4)) % 4;
  chunks[jsonChunkIndex].data = Buffer.concat([json, Buffer.alloc(padding, 0x20)]);
  const totalLength = 12 + chunks.reduce((sum, chunk) => sum + 8 + chunk.data.length, 0);
  const output = Buffer.alloc(totalLength);
  output.write('glTF', 0, 'ascii');
  output.writeUInt32LE(2, 4);
  output.writeUInt32LE(totalLength, 8);
  offset = 12;
  for (const chunk of chunks) {
    output.writeUInt32LE(chunk.data.length, offset);
    output.writeUInt32LE(chunk.type, offset + 4);
    chunk.data.copy(output, offset + 8);
    offset += 8 + chunk.data.length;
  }
  return output;
}

/** Turns Gradio / ZeroGPU error text into something useful. */
function explain(err) {
  if (err instanceof GenerationError) return err;
  const text = String(err?.message || err || '');
  if (/quota|exceeded your gpu|zerogpu/i.test(text)) {
    return new GenerationError(`TRELLIS GPU quota: ${text}`, MESSAGES.quota);
  }
  if (/queue is full|too many requests|429/i.test(text)) {
    return new GenerationError(`TRELLIS busy: ${text}`, MESSAGES.busy);
  }
  if (/401|403|unauthori[sz]ed|invalid.*token/i.test(text)) {
    return new GenerationError(`Hugging Face rejected the token: ${text}`, MESSAGES.notConfigured);
  }
  if (/nsfw|safety|inappropriate|content.?polic/i.test(text)) {
    return new GenerationError(`Blocked by the picture model: ${text}`, MESSAGES.blocked);
  }
  return new GenerationError(`TRELLIS failed: ${text}`, MESSAGES.failed);
}

/**
 * @param {object} deps - replaceable for tests:
 *   connect(space, options) -> Gradio client; textToImage(args) -> { buffer, mimeType }
 */
export function createTrellisProvider(env = process.env, deps = {}) {
  const connect = deps.connect || ((space, options) => Client.connect(space, options));
  const textToImage = deps.textToImage || hfTextToImage;
  const token = () => env.HF_TOKEN;
  const space = () => {
    const configured = env.TRELLIS_SPACE;
    return !configured || configured === 'JeffreyXiang/TRELLIS'
      ? 'trellis-community/TRELLIS'
      : configured;
  };

  // Submit through Gradio's queue so queue position can be shown.
  async function runEndpoint(client, endpoint, payload, onQueue, signal) {
    if (typeof client.submit !== 'function') {
      return client.predict(endpoint, payload);
    }
    const job = client.submit(endpoint, payload);
    const stop = () => job.cancel?.();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      for await (const msg of job) {
        if (signal?.aborted) throw signal.reason || new Error('aborted');
        if (msg.type === 'status') {
          if (msg.stage === 'error') throw new Error(msg.message || `${endpoint} failed`);
          if (msg.stage === 'pending' && Number.isFinite(msg.position) && msg.position > 0) {
            await onQueue?.(msg.position);
          }
        } else if (msg.type === 'data') {
          return msg;
        }
      }
      throw new Error(`${endpoint} finished without a result`);
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  return {
    id: 'trellis',
    label: 'TRELLIS',
    description: 'Free, open-source (MIT). Slower; uses your Hugging Face GPU time.',
    supports: { text: true, image: true },
    concurrency: 1, // one ZeroGPU job per token at a time

    status() {
      return token()
        ? { available: true }
        : { available: false, reason: 'Add HF_TOKEN to .env to use TRELLIS.' };
    },

    async run({ mode, prompt, image }, report, signal) {
      if (!token()) throw new GenerationError('HF_TOKEN missing', MESSAGES.notConfigured);
      let client;
      try {
        // 1. Text -> picture
        let picture = image;
        if (mode === 'text') {
          await report({ stage: 'Drawing a picture', progress: 5 });
          const configuredProvider = env.HF_TEXT_TO_IMAGE_PROVIDER || 'nscale';
          picture = await textToImage({
            prompt,
            token: token(),
            model: env.HF_TEXT_TO_IMAGE_MODEL || 'black-forest-labs/FLUX.1-schnell',
            provider: configuredProvider === 'auto' ? 'nscale' : configuredProvider,
            signal
          });
          // Show the child the picture while the 3D part runs.
          await report({ stage: 'Picture ready', progress: 20, preview: picture });
        }

        // 2. Picture -> 3D on the TRELLIS Space
        await report({ stage: 'Connecting to TRELLIS', progress: 22 });
        client = await connect(space(), {
          token: token(),
          events: ['data', 'status']
        });
        const onQueue = (position) => report({ stage: `Waiting in line (number ${position})` });
        await report({ stage: 'Starting TRELLIS session', progress: 25 });
        await runEndpoint(client, '/start_session', {}, onQueue, signal);
        await report({ stage: 'Building in 3D', progress: 28 });
        const result = await runEndpoint(
          client,
          '/generate_and_extract_glb',
          {
            image: handle_file(new Blob([picture.buffer], { type: picture.mimeType || 'image/png' })),
            multiimages: [],
            seed: Math.floor(Math.random() * 2_147_483_647),
            ss_guidance_strength: 7.5,
            ss_sampling_steps: 12,
            slat_guidance_strength: 3,
            slat_sampling_steps: 12,
            multiimage_algo: 'stochastic',
            mesh_simplify: Number(env.TRELLIS_MESH_SIMPLIFY) || 0.95,
            texture_size: Number(env.TRELLIS_TEXTURE_SIZE) || 1024
          },
          onQueue,
          signal
        );
        const glbUrl = fileUrl(result?.data?.[2]);
        if (!glbUrl) throw new GenerationError('TRELLIS returned no model file', MESSAGES.failed);

        await report({ stage: 'Downloading', progress: 92 });
        const { buffer: downloadedGlb } = await download(glbUrl, {
          headers: { Authorization: `Bearer ${token()}` }
        });
        const glb = setDefaultMetalnessToZero(downloadedGlb);
        assertGlb(glb);
        return { glb, preview: mode === 'image' ? picture : null };
      } catch (err) {
        if (signal?.aborted) throw err;
        throw explain(err);
      } finally {
        try {
          client?.close?.();
        } catch {
          // already closed
        }
      }
    }
  };
}