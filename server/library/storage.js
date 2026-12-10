// "My things": models the user kept in the left-hand library, and objects
// they saved from the world with their size and turn.
//
// Every entry has a <id>.json metadata file in server/data/uploads:
//   { id, name, type, model: { source, id }, preset, bytes, createdAt }
//
// `model` says which file to load, using the same refs as scene files:
//   - { source: 'upload', id }: a .glb stored here as <id>.glb (an uploaded
//     model, or one from the computer saved from the world)
//   - { source: 'builtin' | 'generated', id }: an existing model; saving a
//     resized library car or AI model doesn't copy the file
// `preset` (or null) is how it looked when saved:
//   { baseScale, scaleLevel, rotation: [x, y, z] }, applied when it's added again.
//
// Removing an entry only hides it from the panel (`removed: true`); any
// .glb stays, so saved and published worlds that use it keep working.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { assertGlb, isAssetId, GENERATED_DIR } from '../generate/storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const UPLOADS_DIR = path.resolve(__dirname, '..', 'data', 'uploads');

// Must fit the asset id pattern in shared/scene/scene.schema.json.
const UPLOAD_ID_PATTERN = /^upl_[A-Za-z0-9]{16}$/;
const REF_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const TYPES = new Set(['object', 'environment']);
const MAX_NAME = 40;

export function isUploadId(id) {
  return UPLOAD_ID_PATTERN.test(String(id || ''));
}

function newUploadId() {
  return 'upl_' + crypto.randomBytes(12).toString('base64url').replace(/[-_]/g, 'x').slice(0, 16);
}

/** "my_cool-house.GLB" -> "my cool house". Falls back to "My model". */
export function cleanName(raw) {
  const name = String(raw || '')
    .replace(/\.(glb|gltf)$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/[^\p{L}\p{N} '().,!&]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name) return 'My model';
  return name.length > MAX_NAME ? name.slice(0, MAX_NAME - 1) + '…' : name;
}

export function cleanType(raw) {
  return TYPES.has(raw) ? raw : null;
}

/**
 * Size and turn to re-apply, or null. Anything malformed is dropped rather
 * than rejected: the model itself is still worth keeping.
 */
export function cleanPreset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { baseScale, scaleLevel, rotation } = raw;
  const finite = (n) => typeof n === 'number' && Number.isFinite(n);
  if (!finite(baseScale) || baseScale <= 0 || baseScale > 1e4) return null;
  if (!finite(scaleLevel) || scaleLevel < -100 || scaleLevel > 100) return null;
  if (!Array.isArray(rotation) || rotation.length !== 3 || !rotation.every(finite)) return null;
  const round = (n) => Math.round(n * 1e4) / 1e4;
  return {
    baseScale,
    scaleLevel: round(scaleLevel),
    rotation: rotation.map((d) => round(((d % 360) + 360) % 360))
  };
}

const exists = (file) => fs.access(file).then(() => true, () => false);

/** A { source, id } ref to an existing model, checked; or null. */
export async function cleanModelRef(raw) {
  const source = raw?.source;
  const id = String(raw?.id || '');
  if (!REF_ID_PATTERN.test(id)) return null;
  // Built-in ids live in the front end's AssetLibrary.js; the pattern is all
  // the server can check. A wrong one just fails to load, with a message.
  if (source === 'builtin') return { source, id };
  if (source === 'generated' && isAssetId(id) && (await exists(path.join(GENERATED_DIR, `${id}.glb`)))) {
    return { source, id };
  }
  if (source === 'upload' && isUploadId(id) && (await exists(path.join(UPLOADS_DIR, `${id}.glb`)))) {
    return { source, id };
  }
  return null;
}

const metaPath = (id) => path.join(UPLOADS_DIR, `${id}.json`);

async function readMeta(id) {
  if (!isUploadId(id)) return null;
  try {
    const record = JSON.parse(await fs.readFile(metaPath(id), 'utf8'));
    // Entries kept before presets existed were always their own .glb.
    record.model ||= { source: 'upload', id: record.id };
    record.preset ??= null;
    return record;
  } catch {
    return null;
  }
}

async function writeMeta(record) {
  await fs.mkdir(UPLOADS_DIR, { recursive: true });
  await fs.writeFile(metaPath(record.id), JSON.stringify(record, null, 2));
}

/** Checks and stores a .glb, returning its metadata record. */
export async function saveUpload(buffer, { name, type, preset = null }) {
  assertGlb(buffer); // "glTF" magic, version 2, size cap
  await fs.mkdir(UPLOADS_DIR, { recursive: true });
  const id = newUploadId();
  await fs.writeFile(path.join(UPLOADS_DIR, `${id}.glb`), buffer);
  const record = {
    id,
    name: cleanName(name),
    type,
    model: { source: 'upload', id },
    preset: cleanPreset(preset),
    bytes: buffer.length,
    createdAt: new Date().toISOString()
  };
  await writeMeta(record);
  return record;
}

/** Saves an entry that points at an existing model (no file copied). */
export async function saveLink({ name, type, model, preset = null }) {
  const record = {
    id: newUploadId(),
    name: cleanName(name),
    type,
    model,
    preset: cleanPreset(preset),
    createdAt: new Date().toISOString()
  };
  await writeMeta(record);
  return record;
}

/** Entries still shown in the panel, newest first. */
export async function listUploads() {
  let names;
  try {
    names = await fs.readdir(UPLOADS_DIR);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const records = await Promise.all(
    names.filter((n) => n.endsWith('.json')).map((n) => readMeta(n.slice(0, -5)))
  );
  return records
    .filter((r) => r && !r.removed)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** Renames an entry and/or replaces its preset. Null if not found. */
export async function updateUpload(id, { name, preset } = {}) {
  const record = await readMeta(id);
  if (!record || record.removed) return null;
  if (name !== undefined) record.name = cleanName(name);
  if (preset !== undefined) record.preset = cleanPreset(preset);
  await writeMeta(record);
  return record;
}

/** Hides an entry from the panel. Any file stays for existing worlds. */
export async function removeUpload(id) {
  const record = await readMeta(id);
  if (!record) return false;
  record.removed = true;
  record.removedAt = new Date().toISOString();
  await writeMeta(record);
  return true;
}
