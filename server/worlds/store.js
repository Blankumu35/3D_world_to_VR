// Saved worlds ("My worlds"): every world saved with "Save world", kept on
// this computer so the Open world dialog can list and reopen them.
//
// Storage: an SQLite database at server/data/worlds.db, using the sqlite
// module built into Node (22.5 or newer), so there is nothing to install.
// On an older Node, the same records are kept as one JSON file per world in
// server/data/worlds/ instead. Both give the same store interface:
//
//   list()                       -> [{ id, title, thumbnail, objectCount, source, createdAt, updatedAt }]
//   get(id)                      -> { ...that, scene } | null
//   save({ id?, scene, thumbnail?, source? }) -> the saved summary
//                                   (updates the world with that id if it exists, else adds one)
//   remove(id)                   -> true if it existed
//
// On start, worlds published to VR (server/data/scenes/<CODE>.json) are
// copied in once each, so worlds made before this existed show up too.
// Deleting an imported copy doesn't bring it back on the next start.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'worlds.db');
const JSON_DIR = path.join(DATA_DIR, 'worlds');
const PUBLISHED_DIR = path.join(DATA_DIR, 'scenes');

const ID_PATTERN = /^w_[A-Za-z0-9]{12}$/;

export function isWorldId(id) {
  return ID_PATTERN.test(String(id || ''));
}

function newId() {
  return 'w_' + crypto.randomBytes(12).toString('base64url').replace(/[-_]/g, 'x').slice(0, 12);
}

function summarise(scene) {
  return {
    title: String(scene?.meta?.title || 'My world').slice(0, 60),
    objectCount: Array.isArray(scene?.entities) ? scene.entities.length : 0
  };
}

// ---------------------------------------------------------------------------
// SQLite

function sqliteStore(DatabaseSync) {
  const db = new DatabaseSync(DB_FILE);
  db.exec(`
    CREATE TABLE IF NOT EXISTS worlds (
      id           TEXT PRIMARY KEY,
      title        TEXT NOT NULL,
      scene        TEXT NOT NULL,          -- the scene document, as JSON
      thumbnail    TEXT,                   -- small JPEG data: URL, or NULL
      object_count INTEGER NOT NULL DEFAULT 0,
      source       TEXT,                   -- e.g. 'published:CQU6FT', 'file'
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS worlds_updated ON worlds (updated_at DESC);
    CREATE TABLE IF NOT EXISTS imported (key TEXT PRIMARY KEY);
  `);

  const row = (r) =>
    r && {
      id: r.id,
      title: r.title,
      thumbnail: r.thumbnail || null,
      objectCount: r.object_count,
      source: r.source || null,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    };
  const q = {
    list: db.prepare('SELECT id, title, thumbnail, object_count, source, created_at, updated_at FROM worlds ORDER BY updated_at DESC'),
    get: db.prepare('SELECT * FROM worlds WHERE id = ?'),
    insert: db.prepare(
      'INSERT INTO worlds (id, title, scene, thumbnail, object_count, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ),
    update: db.prepare(
      'UPDATE worlds SET title = ?, scene = ?, thumbnail = COALESCE(?, thumbnail), object_count = ?, updated_at = ? WHERE id = ?'
    ),
    remove: db.prepare('DELETE FROM worlds WHERE id = ?'),
    wasImported: db.prepare('SELECT 1 FROM imported WHERE key = ?'),
    markImported: db.prepare('INSERT OR IGNORE INTO imported (key) VALUES (?)')
  };

  return {
    kind: 'sqlite',
    async list() {
      return q.list.all().map(row);
    },
    async get(id) {
      const r = q.get.get(id);
      return r ? { ...row(r), scene: JSON.parse(r.scene) } : null;
    },
    async save({ id, scene, thumbnail = null, source = null, createdAt = null }) {
      const now = new Date().toISOString();
      const { title, objectCount } = summarise(scene);
      const json = JSON.stringify(scene);
      if (id && q.get.get(id)) {
        q.update.run(title, json, thumbnail, objectCount, now, id);
        return row(q.get.get(id));
      }
      const newWorldId = newId();
      q.insert.run(newWorldId, title, json, thumbnail, objectCount, source, createdAt || now, now);
      return row(q.get.get(newWorldId));
    },
    async remove(id) {
      return q.remove.run(id).changes > 0;
    },
    async wasImported(key) {
      return !!q.wasImported.get(key);
    },
    async markImported(key) {
      q.markImported.run(key);
    }
  };
}

// ---------------------------------------------------------------------------
// JSON files (Node without node:sqlite)

function jsonStore() {
  const file = (id) => path.join(JSON_DIR, `${id}.json`);
  const importedFile = path.join(JSON_DIR, '_imported.json');
  const read = async (id) => {
    if (!isWorldId(id)) return null;
    try {
      return JSON.parse(await fs.readFile(file(id), 'utf8'));
    } catch {
      return null;
    }
  };
  const summary = ({ scene, ...rest }) => rest;
  const readImported = async () => {
    try {
      return new Set(JSON.parse(await fs.readFile(importedFile, 'utf8')));
    } catch {
      return new Set();
    }
  };

  return {
    kind: 'json',
    async list() {
      let names = [];
      try {
        names = await fs.readdir(JSON_DIR);
      } catch {
        return [];
      }
      const records = await Promise.all(names.filter((n) => n.startsWith('w_')).map((n) => read(n.slice(0, -5))));
      return records.filter(Boolean).map(summary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async get(id) {
      return read(id);
    },
    async save({ id, scene, thumbnail = null, source = null, createdAt = null }) {
      await fs.mkdir(JSON_DIR, { recursive: true });
      const now = new Date().toISOString();
      const existing = id ? await read(id) : null;
      const record = {
        id: existing ? existing.id : newId(),
        ...summarise(scene),
        thumbnail: thumbnail || existing?.thumbnail || null,
        source: existing ? existing.source : source,
        createdAt: existing ? existing.createdAt : createdAt || now,
        updatedAt: now,
        scene
      };
      await fs.writeFile(file(record.id), JSON.stringify(record));
      return summary(record);
    },
    async remove(id) {
      if (!isWorldId(id)) return false;
      try {
        await fs.unlink(file(id));
        return true;
      } catch {
        return false;
      }
    },
    async wasImported(key) {
      return (await readImported()).has(key);
    },
    async markImported(key) {
      await fs.mkdir(JSON_DIR, { recursive: true });
      const set = await readImported();
      set.add(key);
      await fs.writeFile(importedFile, JSON.stringify([...set]));
    }
  };
}

// ---------------------------------------------------------------------------

/** Copies each published world in once (see the top of this file). */
async function importPublished(store, validateScene) {
  let names = [];
  try {
    names = (await fs.readdir(PUBLISHED_DIR)).filter((n) => n.endsWith('.json'));
  } catch {
    return 0;
  }
  let added = 0;
  for (const name of names) {
    const key = `published:${name.slice(0, -5)}`;
    if (await store.wasImported(key)) continue;
    try {
      const record = JSON.parse(await fs.readFile(path.join(PUBLISHED_DIR, name), 'utf8'));
      if (validateScene(record.scene).ok) {
        await store.save({ scene: record.scene, source: key, createdAt: record.scene.meta?.createdAt || record.publishedAt });
        added++;
      }
    } catch {
      // unreadable file: skip it, but don't keep retrying it either
    }
    await store.markImported(key);
  }
  return added;
}

let storePromise = null;

/** The store, opened once. */
export function getWorldStore(validateScene) {
  storePromise ||= (async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    let store;
    try {
      const { DatabaseSync } = await import('node:sqlite');
      store = sqliteStore(DatabaseSync);
    } catch (err) {
      console.warn(`[worlds] SQLite not available (${err.message}); saving worlds as JSON files instead.`);
      store = jsonStore();
    }
    const added = await importPublished(store, validateScene);
    console.info(`[worlds] Saved worlds in ${store.kind === 'sqlite' ? DB_FILE : JSON_DIR}` + (added ? `; imported ${added} published world(s)` : ''));
    return store;
  })();
  return storePromise;
}
