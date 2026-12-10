// "My worlds": worlds saved on the world server (server/route/worlds.js),
// listed by the Open world dialog.

const NO_SERVER = 'The world server is not running. Start it with "npm run server".';

async function request(url, options, fallback) {
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error(NO_SERVER);
  }
  if (res.status === 204) return null;
  let body = null;
  try {
    body = await res.json();
  } catch {
    // the Vite proxy's error page when the server is down
  }
  if (!res.ok) {
    if (!body && res.status >= 500) throw new Error(NO_SERVER);
    throw new Error(body?.error || fallback);
  }
  return body;
}

/** @returns {Promise<Array<{ id, title, thumbnail, objectCount, source, createdAt, updatedAt }>>} newest first */
export async function listWorlds() {
  return (await request('/api/worlds', undefined, 'Could not load your worlds.')).items;
}

/** @returns {Promise<{ id, title, scene, ... }>} */
export async function getWorld(id) {
  return (await request(`/api/worlds/${encodeURIComponent(id)}`, undefined, 'Could not open that world.')).world;
}

/**
 * Saves a world. With the id of a saved world it's updated; without one
 * (or if that world was deleted) it's added as new. Returns the summary,
 * whose id to use for the next save.
 */
export async function saveWorld({ id = null, scene, thumbnail = null, source = null }) {
  const body = await request(
    '/api/worlds',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, scene, thumbnail, source }) },
    'This world could not be saved.'
  );
  return body.world;
}

export async function deleteWorld(id) {
  await request(`/api/worlds/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'Could not delete that world.');
}

// Which saved world is on screen, so "Save world" updates it rather than
// adding a copy. Kept in this browser so it survives a reload (with the
// autosave).
const CURRENT_KEY = 'vr-world-builder.current-world-id';

export function readCurrentWorldId() {
  try {
    return localStorage.getItem(CURRENT_KEY) || null;
  } catch {
    return null;
  }
}

export function writeCurrentWorldId(id) {
  try {
    if (id) localStorage.setItem(CURRENT_KEY, id);
    else localStorage.removeItem(CURRENT_KEY);
  } catch {
    // storage blocked: the next save just adds a new world
  }
}
