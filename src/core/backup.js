'use strict';
const fs = require('fs');
const path = require('path');
const { migrateTransferSettings, logTransferMigration } = require('./transfer-mode');
const S = require('./settings-secrets');

const DEFAULT_BACKUP_DIR = '/media/appdata/media-suite-backups';
const BACKUP_PREFIX = 'media-suite-backup-';

function stripSecrets(settings) {
  const s = structuredClone(settings || {});
  if (s.apiKeys) {
    for (const k of Object.keys(s.apiKeys)) s.apiKeys[k] = '';
  }
  if (s.metronPassword !== undefined) s.metronPassword = '';
  if (s.plex && s.plex.token !== undefined) s.plex.token = '';
  if (s.arr) {
    for (const app of ['sonarr', 'radarr', 'lidarr', 'prowlarr']) {
      if (s.arr[app] && s.arr[app].apiKey !== undefined) s.arr[app].apiKey = '';
    }
  }
  if (s.deluge && s.deluge.password !== undefined) s.deluge.password = '';
  return s;
}

function preserveExistingSecrets(restored, current) {
  const out = structuredClone(restored || {});
  const cur = current || {};
  if (cur.apiKeys) {
    out.apiKeys = out.apiKeys || {};
    for (const [k, v] of Object.entries(cur.apiKeys)) {
      if (!out.apiKeys[k] && v) out.apiKeys[k] = v;
    }
  }
  if (!out.metronPassword && cur.metronPassword) out.metronPassword = cur.metronPassword;
  if (cur.plex && cur.plex.token && (!out.plex || !out.plex.token)) {
    out.plex = out.plex || {};
    out.plex.token = cur.plex.token;
  }
  if (cur.arr) {
    out.arr = out.arr || {};
    for (const app of ['sonarr', 'radarr', 'lidarr', 'prowlarr']) {
      if (cur.arr[app] && cur.arr[app].apiKey && (!out.arr[app] || !out.arr[app].apiKey)) {
        out.arr[app] = out.arr[app] || {};
        out.arr[app].apiKey = cur.arr[app].apiKey;
      }
    }
  }
  if (cur.deluge && cur.deluge.password && (!out.deluge || !out.deluge.password)) {
    out.deluge = out.deluge || {};
    out.deluge.password = cur.deluge.password;
  }
  return out;
}

function formatBackupStamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

class BackupManager {
  constructor({ configStore, rules, locationMemory, version = '1.0.3' }) {
    this.configStore = configStore;
    this.rules = rules;
    this.locationMemory = locationMemory;
    this.version = version;
    this._timer = null;
  }

  getBackupDir(overrideDir) {
    const s = this.configStore.get();
    return overrideDir || (s.backup && s.backup.dir) || DEFAULT_BACKUP_DIR;
  }

  backupNow(opts = {}) {
    const s = this.configStore.get();
    const bcfg = s.backup || {};
    const dir = this.getBackupDir(opts.dir);
    const includeApiKeys = opts.includeApiKeys !== undefined ? Boolean(opts.includeApiKeys) : (bcfg.includeApiKeys !== false);
    const includeGcdDb = opts.includeGcdDb !== undefined ? Boolean(opts.includeGcdDb) : Boolean(bcfg.includeGcdDb);

    fs.mkdirSync(dir, { recursive: true });
    const now = opts.now instanceof Date ? opts.now : new Date();
    let filename = `${BACKUP_PREFIX}${formatBackupStamp(now)}.json`;
    const originalStem = filename.slice(0, -5);
    for (let i = 1; fs.existsSync(path.join(dir, filename)); i++) filename = originalStem + '-' + i + '.json';
    const filePath = path.join(dir, filename);

    const payload = {
      format: 'media-suite-backup',
      schemaVersion: 1,
      appVersion: this.version,
      createdAt: now.toISOString(),
      includeApiKeys,
      includeGcdDb: false, // GCD database is excluded by default
      settings: includeApiKeys ? structuredClone(s) : stripSecrets(s),
      learnedRules: this.rules ? this.rules.list() : [],
      libraryLocations: this.locationMemory ? this.locationMemory.exportAll() : {}
    };

    if (includeGcdDb) {
      const gcdPath = s.gcdDbPath || path.join(this.configStore.configDir, 'gcd.db');
      if (fs.existsSync(gcdPath)) {
        const gcdBackupPath = filePath.replace(/\.json$/, '.gcd.db');
        fs.copyFileSync(gcdPath, gcdBackupPath);
        payload.includeGcdDb = true;
        payload.gcdBackupFile = path.basename(gcdBackupPath);
      }
    }

    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
    const stat = fs.statSync(filePath);

    const keepDays = opts.keepDays !== undefined ? opts.keepDays : bcfg.keepDays;
    const pruned = this.pruneBackups(dir, keepDays, now);

    return {
      ok: true,
      filename,
      filePath,
      size: stat.size,
      createdAt: payload.createdAt,
      includeApiKeys,
      includeGcdDb: payload.includeGcdDb,
      pruned
    };
  }

  pruneBackups(dir, keepDays = 7, now = new Date()) {
    if (keepDays === 'forever' || keepDays === 0 || keepDays === '0' || keepDays === null || keepDays === undefined) {
      return [];
    }
    const days = Number(keepDays);
    if (!Number.isFinite(days) || days <= 0) return [];
    if (!fs.existsSync(dir)) return [];

    const cutoffMs = now.getTime() - days * 24 * 60 * 60 * 1000;
    const removed = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(BACKUP_PREFIX) || !name.endsWith('.json')) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoffMs) {
          // Keep expired backups when they are the only copy of currently missing credentials.
          const current = this.configStore.get();
          let oldSettings = null;
          try { oldSettings = JSON.parse(fs.readFileSync(full, 'utf8')).settings; } catch {}
          if (S.isObject(current) && S.isObject(oldSettings)) {
            const cleared = S.isObject(current.clearedCredentials) ? current.clearedCredentials : {};
            const missing = [...S.collectSecrets(oldSettings)].filter(([field, entry]) =>
              S.usable(entry.value) && !S.hasValue(S.getAt(current, entry.path)) && !S.own(cleared, field));
            const alternatives = this.configStore.recoveryCandidates().filter(c =>
              c.filePath !== path.resolve(full) && c.mtimeMs >= cutoffMs);
            const onlyCopy = missing.some(([, entry]) =>
              !alternatives.some(c => S.getAt(c.settings, entry.path) === entry.value));
            if (onlyCopy) continue;
          }
          fs.unlinkSync(full);
          removed.push(name);
          const gcdCompanion = full.replace(/\.json$/, '.gcd.db');
          if (fs.existsSync(gcdCompanion)) fs.unlinkSync(gcdCompanion);
        }
      } catch {}
    }
    return removed;
  }

  listBackups(overrideDir) {
    const dir = this.getBackupDir(overrideDir);
    if (!fs.existsSync(dir)) return { dir, backups: [] };
    const backups = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(BACKUP_PREFIX) || !name.endsWith('.json')) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        let meta = {};
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          meta = {
            appVersion: parsed.appVersion || '',
            createdAt: parsed.createdAt || st.mtime.toISOString(),
            includeApiKeys: parsed.includeApiKeys !== false,
            includeGcdDb: Boolean(parsed.includeGcdDb)
          };
        } catch {}
        backups.push({
          filename: name,
          filePath: full,
          size: st.size,
          mtime: st.mtime.toISOString(),
          ...meta
        });
      } catch {}
    }
    backups.sort((a, b) => String(b.createdAt || b.mtime).localeCompare(String(a.createdAt || a.mtime)));
    return { dir, backups };
  }

  restoreBackup(filePath) {
    if (!filePath || !fs.existsSync(filePath)) {
      throw new Error('Backup file not found: ' + filePath);
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('Backup file is not valid JSON');
    }
    return this.restoreData(parsed, filePath);
  }

  restoreData(parsed, filePath = 'uploaded backup') {
    if (!S.isObject(parsed) || parsed.format !== 'media-suite-backup' || !S.isObject(parsed.settings)) {
      throw S.bad('Not a valid Media Suite backup file');
    }
    // Reject damaged sections before changing anything.
    const defaults = require('./config').DEFAULT_SETTINGS;
    for (const [key, value] of Object.entries(defaults)) {
      if (S.isObject(value) && S.own(parsed.settings, key) && parsed.settings[key] !== null && !S.isObject(parsed.settings[key])) {
        throw S.bad('Invalid backup: settings.' + key + ' must be an object');
      }
    }
    if (parsed.learnedRules !== undefined) {
      if (!Array.isArray(parsed.learnedRules)) throw S.bad('Invalid backup: learnedRules must be a list');
      for (const r of parsed.learnedRules) {
        if (!S.isObject(r) || !r.tab || (!r.pattern && !r.key) || !S.isObject(r.mapping)) {
          throw S.bad('Invalid backup: learnedRules contains an invalid entry');
        }
      }
    }
    if (parsed.libraryLocations !== undefined && !S.isObject(parsed.libraryLocations)) {
      throw S.bad('Invalid backup: libraryLocations must be an object');
    }

    const incomingSecrets = S.collectSecrets(parsed.settings);
    if (parsed.includeApiKeys !== false) {
      const invalid = [];
      for (const [name, entry] of incomingSecrets) {
        const v = entry.value;
        if (typeof v === 'string' && v.trim() !== '' && !S.usable(v)) invalid.push(name);
        else if (v !== undefined && v !== null && typeof v !== 'string') invalid.push(name);
      }
      if (invalid.length) {
        throw S.bad('Backup was not restored because these credentials are invalid or masked: ' + invalid.join(', '));
      }
    }

    const current = this.configStore.get();
    let nextSettings;
    if (parsed.includeApiKeys === false) {
      nextSettings = preserveExistingSecrets(parsed.settings, current);
      // A backup marked as excluding keys must not supply credentials.
      for (const [name, entry] of S.collectSecrets(nextSettings)) {
        const existing = S.getAt(current, entry.path);
        S.setAt(nextSettings, entry.path, S.hasValue(existing) ? existing : '');
      }
    } else {
      nextSettings = structuredClone(parsed.settings);
    }

    // A partial backup that omits Transfer Mode keeps the user's current choice.
    if (!S.own(nextSettings, 'mode') && nextSettings.transferModeMigratedV103 !== true) {
      nextSettings.transferModeMigratedV103 = true;
    }
    const migration = migrateTransferSettings(nextSettings);
    const saved = this.configStore.saveWithBackup(migration.settings, 'before-backup-restore', {
      upgradeLegacyTemplates: (Number(parsed.settings.settingsVersion) || 0) < 5
    });
    if (migration.migrated) logTransferMigration(migration.changed, 'restored backup');

    const disk = this.configStore.readDisk();
    if (!disk) throw S.bad('Could not verify the restored settings.', 500);
    if (parsed.includeApiKeys !== false) {
      const missing = [];
      for (const [name, entry] of incomingSecrets) {
        if (S.usable(entry.value) && S.getAt(disk.data, entry.path) !== entry.value) missing.push(name);
      }
      if (missing.length) throw S.bad('Could not verify restored credentials: ' + missing.join(', '), 500);
    }

    try {
      if (this.rules && Array.isArray(parsed.learnedRules)) {
        if (typeof this.rules.replaceAll === 'function') this.rules.replaceAll(parsed.learnedRules);
      }
      if (this.locationMemory && parsed.libraryLocations && typeof parsed.libraryLocations === 'object') {
        this.locationMemory.importAll(parsed.libraryLocations);
      }
    } catch (err) {
      throw S.bad('Settings were restored, but learned matches or library locations could not be restored: ' + err.message, 500);
    }

    return {
      ok: true,
      restoredFrom: filePath,
      appVersion: parsed.appVersion || '',
      createdAt: parsed.createdAt || '',
      includeApiKeys: parsed.includeApiKeys !== false,
      settings: saved
    };
  }

  startScheduler() {
    this.stopScheduler();
    // Check once per hour whether a nightly backup is due (>= 23h since last)
    this._timer = setInterval(() => {
      try {
        const s = this.configStore.get();
        if (!s.backup || !s.backup.autoEnabled) return;
        const { backups } = this.listBackups();
        const latest = backups[0];
        const ageMs = latest ? (Date.now() - new Date(latest.createdAt || latest.mtime).getTime()) : Infinity;
        if (ageMs >= 23 * 60 * 60 * 1000) {
          this.backupNow();
        }
      } catch {}
    }, 60 * 60 * 1000);
    if (this._timer.unref) this._timer.unref();
  }

  stopScheduler() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}

module.exports = {
  DEFAULT_BACKUP_DIR,
  BACKUP_PREFIX,
  stripSecrets,
  preserveExistingSecrets,
  BackupManager
};
