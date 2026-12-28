'use strict';
const fs = require('fs');
const path = require('path');

let _DatabaseSync = null;
function getDatabaseSync() {
  if (!_DatabaseSync) {
    const sqlite = require('node:sqlite');
    _DatabaseSync = sqlite.DatabaseSync;
  }
  return _DatabaseSync;
}

class SuiteCache {
  constructor(configDir) {
    this.configDir = configDir || process.env.CONFIG_DIR || '/config';
    fs.mkdirSync(this.configDir, { recursive: true });
    this.dbPath = path.join(this.configDir, 'cache.db');
    const DatabaseSync = getDatabaseSync();
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS api_cache (
        cache_key TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS undo_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        batch_id TEXT UNIQUE NOT NULL,
        tab TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        summary TEXT NOT NULL,
        operations_json TEXT NOT NULL,
        undone INTEGER NOT NULL DEFAULT 0
      );
    `);
    this._lastCall = new Map();
  }

  get(key) {
    const row = this.db.prepare('SELECT payload, expires_at FROM api_cache WHERE cache_key = ?').get(key);
    if (!row) return null;
    if (row.expires_at < Date.now()) {
      this.db.prepare('DELETE FROM api_cache WHERE cache_key = ?').run(key);
      return null;
    }
    try { return JSON.parse(row.payload); } catch { return null; }
  }

  set(key, provider, payload, ttlMs = 14 * 24 * 60 * 60 * 1000) {
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO api_cache (cache_key, provider, payload, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        payload = excluded.payload,
        created_at = excluded.created_at,
        expires_at = excluded.expires_at
    `).run(key, provider, JSON.stringify(payload), now, now + ttlMs);
  }

  async rateLimit(provider, minIntervalMs = 280) {
    const last = this._lastCall.get(provider) || 0;
    const wait = minIntervalMs - (Date.now() - last);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    this._lastCall.set(provider, Date.now());
  }

  recordUndoBatch(batchId, tab, summary, operations) {
    this.db.prepare(`
      INSERT INTO undo_history (batch_id, tab, created_at, summary, operations_json, undone)
      VALUES (?, ?, ?, ?, ?, 0)
    `).run(batchId, tab, Date.now(), summary, JSON.stringify(operations));
  }

  listUndoBatches(limit = 50) {
    return this.db.prepare(`
      SELECT batch_id, tab, created_at, summary, operations_json, undone
      FROM undo_history
      ORDER BY created_at DESC
      LIMIT ?
    `).all(limit).map(r => ({
      batchId: r.batch_id,
      tab: r.tab,
      createdAt: r.created_at,
      summary: r.summary,
      operations: JSON.parse(r.operations_json),
      undone: !!r.undone
    }));
  }

  getUndoBatch(batchId) {
    const r = this.db.prepare('SELECT * FROM undo_history WHERE batch_id = ?').get(batchId);
    if (!r) return null;
    return {
      batchId: r.batch_id,
      tab: r.tab,
      createdAt: r.created_at,
      summary: r.summary,
      operations: JSON.parse(r.operations_json),
      undone: !!r.undone
    };
  }

  markUndone(batchId) {
    this.db.prepare('UPDATE undo_history SET undone = 1 WHERE batch_id = ?').run(batchId);
  }

  close() {
    try { this.db.close(); } catch {}
  }
}

module.exports = { SuiteCache };
