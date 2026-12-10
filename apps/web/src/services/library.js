// "My things": models the user chose to keep in the left-hand library, and
// objects saved from the world with their size and turn. They're stored on
// the server (server/route/library.js), so they stay after a reload. Each
// item has a `model` ref ({ source, id }, as in scene files) and an
// optional `preset` ({ baseScale, scaleLevel, rotation }).

const ID_PATTERN = /^upl_[A-Za-z0-9]{16}$/;

/** URL of a kept model, or null for an id that isn't one. */
export function uploadedModelUrl(id) {
  return ID_PATTERN.test(String(id || '')) ? `/api/uploads/${id}.glb` : null;
}

async function readError(res, fallback) {
  try {
    const body = await res.json();
    if (body?.error) return body.error;
  } catch {
    // not JSON (e.g. the Vite proxy's error page when the server is off)
  }
  if (res.status === 413) return 'That model is too big to keep.';
  if (res.status >= 500) return 'The world server is not running, so it could not be kept. Start it with "npm run server".';
  return fallback;
}

async function request(url, options, fallback) {
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error('The world server is not running. Start it with "npm run server".');
  }
  if (!res.ok) throw new Error(await readError(res, fallback));
  return res.status === 204 ? null : res.json();
}

/** @returns {Promise<Array<{ id, name, type, model, preset, createdAt }>>} */
export async function listLibrary() {
  const { items } = await request('/api/library', undefined, 'Could not load your saved models.');
  return items;
}

/**
 * Keeps a model in the library.
 * @param {Blob} blob   - the .glb file (a File from the picker, or a fetched Blob)
 * @param {{ name: string, type: 'object'|'environment', preset?: object|null }} info
 */
export async function keepInLibrary(blob, { name, type, preset = null }) {
  const { item } = await request(
    '/api/library',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'model/gltf-binary',
        'X-Asset-Name': encodeURIComponent(name || ''),
        'X-Asset-Type': type,
        ...(preset ? { 'X-Asset-Preset': encodeURIComponent(JSON.stringify(preset)) } : {})
      },
      body: blob
    },
    'This model could not be kept.'
  );
  return item;
}

/**
 * Saves an object whose model is already stored (built-in, generated or
 * kept) without uploading it again: just the name, model ref and preset.
 */
export async function saveLinkToLibrary({ name, type, model, preset = null }) {
  const { item } = await request(
    '/api/library/link',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, type, model, preset }) },
    'This could not be saved.'
  );
  return item;
}

/** @param {{ name?: string, preset?: object|null }} changes */
export async function updateInLibrary(id, changes) {
  const { item } = await request(
    `/api/library/${encodeURIComponent(id)}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) },
    'Could not change it.'
  );
  return item;
}

export async function removeFromLibrary(id) {
  await request(`/api/library/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'Could not remove it.');
}
