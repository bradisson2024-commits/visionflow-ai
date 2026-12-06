import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'visionflow.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, pass TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, niche TEXT, style_id TEXT NOT NULL, voice TEXT NOT NULL, speed REAL NOT NULL DEFAULT 1,
  scene_seconds REAL NOT NULL DEFAULT 6, format TEXT NOT NULL DEFAULT '16:9', settings TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, channel_id TEXT,
  title TEXT NOT NULL, niche TEXT, topic TEXT NOT NULL, style_id TEXT NOT NULL, format TEXT NOT NULL,
  duration INTEGER NOT NULL, scene_seconds REAL NOT NULL, voice TEXT NOT NULL, speed REAL NOT NULL,
  character TEXT, seed INTEGER NOT NULL, montage TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL,
  error TEXT, video_path TEXT, video_key TEXT, timings TEXT NOT NULL DEFAULT '{}', source TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS scenes (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL, part TEXT, narration TEXT NOT NULL, visual TEXT, prompt TEXT NOT NULL,
  est_seconds REAL, min_seconds REAL,
  image_path TEXT, image_key TEXT, image_status TEXT NOT NULL DEFAULT 'pending', image_error TEXT, image_ms INTEGER,
  image_custom INTEGER NOT NULL DEFAULT 0, variant INTEGER NOT NULL DEFAULT 0, image_provider TEXT,
  audio_path TEXT, audio_key TEXT, audio_status TEXT NOT NULL DEFAULT 'pending', audio_error TEXT, audio_ms INTEGER,
  audio_samples INTEGER,
  seg_path TEXT, seg_key TEXT
);
CREATE INDEX IF NOT EXISTS scenes_project ON scenes(project_id, idx);
CREATE TABLE IF NOT EXISTS analyses (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL, result TEXT, error TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cache (k TEXT PRIMARY KEY, v TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS usage (
  day TEXT NOT NULL, kind TEXT NOT NULL, provider TEXT NOT NULL, count INTEGER NOT NULL, cost REAL NOT NULL,
  PRIMARY KEY (day, kind, provider)
);
`);

// Migraciones aditivas (columnas nuevas en bases ya existentes)
for (const [t, c] of [['projects', 'seo TEXT'], ['projects', "thumbs TEXT NOT NULL DEFAULT '[]'"]]) {
  try { db.exec(`ALTER TABLE ${t} ADD COLUMN ${c}`); } catch { /* ya existe */ }
}

export const uid = (p = '') => p + crypto.randomBytes(9).toString('base64url');
export const now = () => Date.now();
export const hash = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);

export function cacheGet(k) {
  const r = db.prepare('SELECT v, expires FROM cache WHERE k = ?').get(k);
  if (!r || r.expires < now()) return null;
  return JSON.parse(r.v);
}
export function cacheSet(k, v, ttlMs) {
  db.prepare('INSERT OR REPLACE INTO cache (k, v, expires) VALUES (?, ?, ?)').run(k, JSON.stringify(v), now() + ttlMs);
}

/** Contabiliza uso real y coste estimado (USD) por proveedor. */
export function trackUsage(kind, provider, cost = 0, count = 1) {
  const day = new Date().toISOString().slice(0, 10);
  db.prepare(`INSERT INTO usage (day, kind, provider, count, cost) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(day, kind, provider) DO UPDATE SET count = count + excluded.count, cost = cost + excluded.cost`)
    .run(day, kind, provider, count, cost);
}

export const userDir = (...p) => {
  const d = path.join(config.dataDir, ...p);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
