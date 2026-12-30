'use strict';
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { DEFAULT_PATH_MAPPINGS } = require('./path-map');
const { DEFAULT_STAGING_PATHS, DEFAULT_LIBRARY_PATHS, VIDEOS_ROOT } = require('./destinations');
const { normalizeSeparators, normalizeDestinationPath } = require('./destination-path');
const { DEFAULT_BACKUP_DIR, BACKUP_PREFIX } = require('./backup');
const S = require('./settings-secrets');
const { normalizeTransferMode, migrateTransferSettings, logTransferMigration, MIGRATION_FLAG } = require('./transfer-mode');

const DEFAULT_SETTINGS = {
  ollamaUrl: process.env.OLLAMA_URL || 'http://192.168.50.87:11434',
  ollamaModel: process.env.OLLAMA_MODEL || 'qwen2.5vl:3b',
  ollamaNumCtx: process.env.OLLAMA_NUM_CTX || '',
  whisperUrl: process.env.WHISPER_URL || 'http://192.168.50.87:9000',
  apiKeys: {
    tmdb: '',
    tvdb: '',
    acoustid: '',
    comicvine: ''
  },
  metronUser: '',
  metronPassword: '',
  writeMetronInfo: true,
  grayvenFallback: false,
  arr: {
    sonarr: { url: 'http://192.168.50.87:8989', apiKey: '' },
    radarr: { url: 'http://192.168.50.87:7878', apiKey: '' },
    lidarr: { url: 'http://192.168.50.87:8686', apiKey: '' },
    prowlarr: { url: 'http://192.168.50.87:9696', apiKey: '' }
  },
  arrOptions: {
    identifyFromArr: true,
    readQueuesAndHistory: true,
    acceptWebhooks: true,
    showMatchedBadge: true,
    triggerRescanAfterMove: true,
    aiCheckUnableToImport: true,
    askBeforeSendingMatch: true
  },
  deluge: {
    url: 'http://192.168.50.87:8112',
    password: '',
    onlyProcessCompleted: true,
    autoCheck: true,
    checkIntervalMin: 5,
    autoAddReady: true,
    autoRenameGreen: false
  },
  pathMappings: structuredClone(DEFAULT_PATH_MAPPINGS),
  qualityProtection: {
    enabled: true,
    holdingDir: '/media/Video Editing/Needs To Be Edited/_Holding',
    recycleDir: '/media/Video Editing/Needs To Be Edited/_Recycle'
  },
  backup: {
    dir: DEFAULT_BACKUP_DIR,
    autoEnabled: true,
    keepDays: 7,
    includeApiKeys: true,
    includeGcdDb: false
  },
  animeTitleLanguage: 'english',
  learnMatches: true,
  freeLookups: true,
  gcdDbPath: '',
  gcdImportDir: '',
  dockerAutoStart: {
    enabled: true,
    stopOnExit: false,
    containers: 'ollama, Whisper-asr'
  },
  plex: {
    url: '',
    token: '',
    autoRefresh: false,
    vramGuard: true,
    sections: { movies: '', tv: '', anime: '', animeMovies: '', music: '', comics: '' }
  },
  quietHours: {
    enabled: false,
    startHour: 18,
    endHour: 23
  },
  mode: 'move', // 'move' = default MOVE (copy -> verify size & checksum -> delete); 'hardlink' optional and OFF by default
  cleanupEmptyFolders: true,
  cleanupJunkFiles: true,
  junkFilenames: ['Thumbs.db', '.DS_Store', 'desktop.ini', 'sample.mkv'],
  folderSiblingContext: false,
  folderAlbumLock: false,
  folderSeriesLock: false,
  comicBarcodeScan: true,
  writeComicInfo: true,
  writeAudioTags: false,
  cbrBackupMode: 'delete',
  cbrBackupDir: '/media/_CBR_Backup',
  outputMode: {
    movies: 'staging',
    tv: 'staging',
    anime: 'staging',
    animeMovies: 'staging',
    music: 'staging',
    comics: 'staging'
  },
  stagingPaths: { ...DEFAULT_STAGING_PATHS },
  libraryVideosRoot: VIDEOS_ROOT,
  destinations: { ...DEFAULT_LIBRARY_PATHS },
  templates: {
    movies: '{title} [{year}]{tmdbTag}/{title} [{year}]{editionTag}{audioLangTag}{videoTag} [{dt}].{ext}',
    tv: '{series}/{series} - {s00e00} - {epTitle}{audioLangTag}{videoTag} [{dt}].{ext}',
    anime: '{series}/{series} - {s00e00} - {epTitle}{audioLangTag}{videoTag} [{dt}].{ext}',
    animeMovies: '{title} [{year}]{tmdbTag}/{title} [{year}]{editionTag}{audioLangTag}{videoTag} [{dt}].{ext}',
    music: '{artist}/{album}/{title} [{year}]{khzTag}.{ext}',
    comics: '{series} - {issue} ({publisher}) - {date}.{ext}'
  }
};

const SETTINGS_VERSION = 5;

// Previous built-in defaults. Custom templates are preserved.
const LEGACY_VIDEO_TEMPLATES = {
  movies: '{title} ({year}){tmdbTag}/{title} ({year}){editionTag}{specTag}.{ext}',
  tv: '{series} ({year})/Season {season2}/{series} - S{season2}E{episode2}{episodeEnd} - {epTitle}{specTag}.{ext}',
  anime: '{series} ({year})/Season {season2}/{series} - S{season2}E{episode2}{episodeEnd} - {epTitle}{audioTag}{subTag}{specTag}.{ext}',
  animeMovies: '{title} ({year})/{title} ({year}){audioTag}{specTag}.{ext}'
};

function migrateNamingAndPaths(input, upgradeTemplates) {
  const out = { ...input };
  for (const group of ['templates', 'stagingPaths', 'destinations']) {
    if (!S.isObject(out[group])) continue;
    out[group] = { ...out[group] };
    for (const [tab, value] of Object.entries(out[group])) {
      if (typeof value !== 'string' || !value) continue;
      if (group === 'templates') {
        let t = normalizeSeparators(value);
        const key = tab === 'animeTv' ? 'anime' : tab;
        if (upgradeTemplates && LEGACY_VIDEO_TEMPLATES[key] === t) t = DEFAULT_SETTINGS.templates[key];
        out[group][tab] = t;
      } else {
        out[group][tab] = normalizeDestinationPath(value);
      }
    }
  }
  return out;
}

function deepMerge(target, source) {
  if (!S.isObject(source)) return target;
  const out = Array.isArray(target) ? [...target] : { ...target };
  for (const [k, v] of Object.entries(source)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (S.isObject(v) && S.isObject(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function migrateSettings(raw) {
  const out = structuredClone(raw && typeof raw === 'object' ? raw : {});
  for (const group of [out.destinations, out.templates, out.outputMode, out.stagingPaths, out.plex && out.plex.sections]) {
    if (S.isObject(group) && group.animeTv !== undefined) {
      // Keep the legacy field as well; migrations never discard saved data.
      if (group.anime === undefined) group.anime = structuredClone(group.animeTv);
    }
  }
  // Retained namingMode fields are inert: Media Suite always owns naming.
  return out;
}

function withDefaults(raw) {
  const saved = migrateSettings(raw);
  // A damaged or legacy section must not make later reads crash, but saved secrets are kept.
  let merged = deepMerge(structuredClone(DEFAULT_SETTINGS), saved);
  merged = migrateNamingAndPaths(merged, (Number(saved.settingsVersion) || 0) < 5);
  merged.settingsVersion = Math.max(SETTINGS_VERSION, Number(saved.settingsVersion) || 0);
  return merged;
}

function preserveMigrationSecrets(before, after) {
  const out = after;
  for (const [, entry] of S.collectSecrets(before)) {
    if (!S.hasValue(entry.value)) continue;
    if (!S.hasValue(S.getAt(out, entry.path))) S.setAt(out, entry.path, entry.value);
  }
  return out;
}

class ConfigStore {
  constructor(configDir) {
    this.configDir = configDir || process.env.CONFIG_DIR || '/config';
    this.filePath = path.join(this.configDir, 'settings.json');
    this.snapshotDir = path.join(this.configDir, 'settings-backups');
    this.loadError = null;
    this.migrationPending = false;
    this.migrationReason = 'migration';
    fs.mkdirSync(this.configDir, { recursive: true });
    this.settings = this.load();
  }

  readDisk() {
    let bytes;
    try {
      bytes = fs.readFileSync(this.filePath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        // A broken symbolic link is not a fresh install.
        try {
          if (fs.lstatSync(this.filePath).isSymbolicLink()) throw new Error('settings.json is a broken symbolic link');
        } catch (e) {
          if (e.code !== 'ENOENT') throw e;
        }
        return null;
      }
      throw err;
    }
    const data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    if (!S.isObject(data)) throw new Error('settings.json does not contain a settings object');
    return { bytes, data };
  }

  uniqueName(reason) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return 'settings-' + stamp + '-' + reason + '-' + crypto.randomBytes(4).toString('hex') + '.json';
  }

  writeAtomic(target, bytes, reference = target) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    let existing = null;
    try { existing = fs.statSync(reference); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    const tmp = target + '.ms-tmp-' + crypto.randomBytes(6).toString('hex');
    let fd;
    try {
      const mode = existing ? (existing.mode & 0o777) : 0o666;
      fd = fs.openSync(tmp, 'wx', mode);
      fs.writeFileSync(fd, bytes);
      if (existing) {
        fs.fchmodSync(fd, mode);
        if (typeof process.getuid === 'function' && process.getuid() === 0) {
          fs.fchownSync(fd, existing.uid, existing.gid);
        }
      }
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(tmp, target);
      try {
        const dir = fs.openSync(path.dirname(target), 'r');
        try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
      } catch {}
    } catch (err) {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  backupCurrent(reason = 'migration') {
    let bytes;
    try {
      bytes = fs.readFileSync(this.filePath);
    } catch (err) {
      if (err.code === 'ENOENT') {
        this.readDisk(); // Reject a dangling symbolic link.
        return null;
      }
      throw S.bad('Could not read settings to create a backup. Nothing was changed: ' + err.message, 500);
    }
    try {
      const file = path.join(this.snapshotDir, this.uniqueName(reason));
      this.writeAtomic(file, bytes, this.filePath);
      if (!fs.readFileSync(file).equals(bytes)) throw new Error('Backup verification failed');
      return file;
    } catch (err) {
      throw S.bad('Could not back up settings. Nothing was changed: ' + err.message, 500);
    }
  }

  writeSettings(settings) {
    let target = this.filePath;
    try {
      if (fs.lstatSync(target).isSymbolicLink()) target = fs.realpathSync(target);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    try {
      this.writeAtomic(target, Buffer.from(JSON.stringify(settings, null, 2), 'utf8'));
    } catch (err) {
      console.error('[Media Suite] Could not save settings: ' + err.message);
      throw S.bad('Could not save settings: ' + err.message, 500);
    }
  }

  load() {
    let disk;
    try {
      disk = this.readDisk();
    } catch (err) {
      this.loadError = err;
      console.error('[Media Suite] Could not read ' + this.filePath + '. The file was left unchanged and saving is blocked: ' + err.message);
      return this.defaults();
    }
    if (!disk) return this.defaults();
    const raw = disk.data;
    const migration = migrateTransferSettings(raw);
    let merged;
    try {
      merged = preserveMigrationSecrets(raw, withDefaults(migration.settings));
    } catch (err) {
      this.loadError = err;
      console.error('[Media Suite] Could not migrate settings. The file was left unchanged: ' + err.message);
      return this.defaults();
    }
    this.loadError = null;
    const schemaChanged = (Number(raw.settingsVersion) || 0) < SETTINGS_VERSION;
    if (migration.migrated || schemaChanged) {
      this.migrationPending = true;
      this.migrationReason = 'before-migration';
      try {
        this.backupCurrent(this.migrationReason);
        this.writeSettings(merged);
        this.migrationPending = false;
        logTransferMigration(migration.changed);
      } catch (err) {
        console.error('[Media Suite] Could not save settings migration; saved settings remain in memory: ' + err.message);
      }
    }
    return merged;
  }

  defaults() {
    return { ...structuredClone(DEFAULT_SETTINGS), settingsVersion: SETTINGS_VERSION, [MIGRATION_FLAG]: true };
  }

  get() {
    return this.settings;
  }

  update(patch) {
    return this.save(patch);
  }

  currentForWrite() {
    let disk;
    try {
      disk = this.readDisk();
    } catch (err) {
      this.loadError = err;
      throw S.bad('Settings were not saved because the existing settings file cannot be read. It was left unchanged: ' + err.message, 409);
    }
    if (!disk) {
      if (this.loadError) {
        throw S.bad('Settings were not saved because the settings file was unreadable at startup. Restore missing keys from a backup or repair the file first.', 409);
      }
      return { disk: null, settings: structuredClone(this.settings) };
    }
    // Use the latest disk contents so unknown fields and externally saved credentials survive.
    const migration = migrateTransferSettings(disk.data);
    const settings = preserveMigrationSecrets(disk.data, withDefaults(migration.settings));
    if ((Number(disk.data.settingsVersion) || 0) < SETTINGS_VERSION || migration.migrated) {
      this.migrationPending = true;
    }
    this.loadError = null;
    return { disk, settings };
  }

  commit(next, { backupReason = null } = {}) {
    if (this.migrationPending) {
      this.backupCurrent('before-migration');
    } else if (backupReason) {
      this.backupCurrent(backupReason);
    }
    next.settingsVersion = Math.max(SETTINGS_VERSION, Number(next.settingsVersion) || 0);
    next[MIGRATION_FLAG] = true;
    this.writeSettings(next);
    try {
      const disk = this.readDisk();
      if (!disk || JSON.stringify(disk.data) !== JSON.stringify(next)) throw new Error('The settings file does not match the saved data');
    } catch (err) {
      throw S.bad('Could not verify saved settings on disk: ' + err.message, 500);
    }
    this.settings = next;
    this.migrationPending = false;
    this.loadError = null;
    return this.settings;
  }

  save(patch, { upgradeLegacyTemplates = false } = {}) {
    if (!S.isObject(patch)) throw S.bad('Settings must be a JSON object');
    const { settings: current } = this.currentForWrite();
    const cleaned = migrateSettings(patch);
    // Server-owned migration and clearing records cannot be changed by a client save.
    delete cleaned[MIGRATION_FLAG];
    delete cleaned.settingsVersion;
    delete cleaned.clearedCredentials;
    if (S.own(cleaned, 'mode')) cleaned.mode = normalizeTransferMode(cleaned.mode);

    const protectedPatch = S.protectPatch(cleaned, current, DEFAULT_SETTINGS);
    let next = deepMerge(current, protectedPatch);
    if (S.isObject(cleaned.templates) || S.isObject(cleaned.stagingPaths) || S.isObject(cleaned.destinations)) {
      next = migrateNamingAndPaths(next, upgradeLegacyTemplates);
    }
    let replaced = false;
    for (const [name, entry] of S.collectSecrets(current)) {
      const now = S.getAt(next, entry.path);
      if (S.hasValue(entry.value) && !S.hasValue(now)) {
        // Defensive guarantee: ordinary saves never remove a credential.
        S.setAt(next, entry.path, entry.value);
      } else if (S.hasValue(entry.value) && now !== entry.value) {
        replaced = true;
      }
    }
    if (S.isObject(next.clearedCredentials)) {
      for (const [name, entry] of S.collectSecrets(next)) {
        if (S.hasValue(entry.value)) delete next.clearedCredentials[name];
      }
      if (!Object.keys(next.clearedCredentials).length) delete next.clearedCredentials;
    }
    const options = this._nextBackupReason || (replaced ? 'before-key-change' : null);
    return this.commit(next, { backupReason: options });
  }

  saveWithBackup(patch, reason, options = {}) {
    this._nextBackupReason = reason;
    try { return this.save(patch, options); }
    finally { this._nextBackupReason = null; }
  }

  clearSecret(field) {
    const { settings } = this.currentForWrite();
    const known = S.collectSecrets(settings);
    for (const [name, entry] of S.collectSecrets(DEFAULT_SETTINGS)) {
      if (!known.has(name)) known.set(name, entry);
    }
    if (typeof field !== 'string' || !known.has(field)) throw S.bad('Unknown key or password field');
    const entry = known.get(field);
    S.setAt(settings, entry.path, '');
    settings.clearedCredentials = S.isObject(settings.clearedCredentials) ? settings.clearedCredentials : {};
    settings.clearedCredentials[field] = new Date().toISOString();
    return this.commit(settings, { backupReason: 'before-clear' });
  }

  recoveryCandidates() {
    const dirs = new Set([this.snapshotDir, this.configDir, path.join(this.configDir, 'backups')]);
    const configured = S.isObject(this.settings.backup) ? this.settings.backup.dir : '';
    if (typeof configured === 'string' && configured) dirs.add(configured);
    dirs.add(DEFAULT_BACKUP_DIR);
    const found = [];
    const seen = new Set();
    for (const dir of dirs) {
      let names;
      try { names = fs.readdirSync(dir); } catch { continue; }
      for (const name of names) {
        const file = path.resolve(dir, name);
        if (file === path.resolve(this.filePath) || seen.has(file)) continue;
        const local = dir === this.snapshotDir;
        const legacy = dir === this.configDir && (
          name.startsWith('settings.json.') || name.startsWith('settings-') || name === 'settings.bak'
        );
        const regular = name.startsWith(BACKUP_PREFIX) && name.endsWith('.json');
        if (!local && !legacy && !regular) continue;
        if (local && !name.endsWith('.json')) continue;
        if (name.includes('.ms-tmp-') && local) continue;
        try {
          const st = fs.lstatSync(file);
          if (!st.isFile() || st.size > 20 * 1024 * 1024) continue;
          const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
          if (!S.isObject(parsed)) continue;
          let settings;
          if (parsed.format === 'media-suite-backup') settings = parsed.settings;
          else if (local || legacy) settings = parsed;
          if (!S.isObject(settings)) continue;
          seen.add(file);
          const created = Date.parse(parsed.createdAt || '');
          found.push({
            id: crypto.createHash('sha256').update(file).digest('hex'),
            filePath: file,
            filename: name,
            createdAt: new Date(Number.isFinite(created) ? created : st.mtimeMs).toISOString(),
            mtimeMs: st.mtimeMs,
            settings
          });
        } catch {}
      }
    }
    found.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.mtimeMs - a.mtimeMs);
    return found;
  }

  recoveryStatus() {
    let current = this.settings;
    let readWarning = this.loadError ? String(this.loadError.message || this.loadError) : '';
    try {
      const disk = this.readDisk();
      if (disk) current = disk.data;
      else if (!readWarning) {
        // The live settings may still be available in memory.
      }
    } catch (err) {
      readWarning = err.message;
    }
    const candidates = this.recoveryCandidates();
    const cleared = S.isObject(current.clearedCredentials) ? current.clearedCredentials : {};
    const missing = new Map();
    const recentCutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    // Prefer backups from the last 30 days, then fall back to older backups if necessary.
    for (const c of candidates) {
      c.recent = Date.parse(c.createdAt) >= recentCutoff;
    }
    candidates.sort((a, b) => Number(b.recent) - Number(a.recent));

    const backups = [];
    for (const c of candidates) {
      const available = [];
      for (const [name, entry] of S.collectSecrets(c.settings)) {
        if (!S.usable(entry.value)) continue;
        const now = S.getAt(current, entry.path);
        if (S.hasValue(now)) continue;
        if (S.own(cleared, name)) continue;
        available.push(name);
        if (!missing.has(name)) missing.set(name, { name, path: entry.path, value: entry.value, backupId: c.id });
      }
      if (available.length) {
        backups.push({ id: c.id, filename: c.filename, filePath: c.filePath, createdAt: c.createdAt, fields: available });
      }
    }
    return {
      warning: missing.size > 0 || Boolean(readWarning),
      missingFields: [...missing.keys()],
      backups,
      error: readWarning ? 'The settings file could not be read. It has not been erased: ' + readWarning : ''
    };
  }

  restoreMissingSecrets(backupId) {
    const status = this.recoveryStatus();
    const candidates = this.recoveryCandidates();
    let selected = candidates;
    if (backupId) {
      selected = candidates.filter(c => c.id === backupId);
      if (!selected.length) throw S.bad('Backup not found', 404);
    }
    let disk = null;
    let corrupt = false;
    try { disk = this.readDisk(); }
    catch (err) {
      if (err instanceof SyntaxError || /does not contain a settings object/.test(err.message)) corrupt = true;
      else throw S.bad('Could not read the settings file. Nothing was changed: ' + err.message, 409);
    }

    let next;
    if (disk) {
      const migration = migrateTransferSettings(disk.data);
      next = withDefaults(migration.settings);
    } else {
      next = structuredClone(this.loadError ? this.defaults() : this.settings);
    }
    const cleared = S.isObject(next.clearedCredentials) ? next.clearedCredentials : {};
    selected.sort((a, b) => Number(Date.parse(b.createdAt) >= Date.now() - 30 * 86400000) - Number(Date.parse(a.createdAt) >= Date.now() - 30 * 86400000));

    // If the main file was damaged, recover other settings too, from the newest backup.
    if (corrupt && selected.length) {
      const preferred = selected.find(c => status.backups.some(b => b.id === c.id)) || selected[0];
      next = withDefaults(migrateTransferSettings(preferred.settings).settings);
    }

    const restored = [];
    for (const c of selected) {
      for (const [name, entry] of S.collectSecrets(c.settings)) {
        if (!S.usable(entry.value) || S.own(cleared, name)) continue;
        if (!S.hasValue(S.getAt(next, entry.path))) {
          S.setAt(next, entry.path, entry.value);
          restored.push(name);
        }
      }
    }
    if (corrupt) {
      for (const [, entry] of S.collectSecrets(selected[0] ? selected[0].settings : {})) {
        if (S.usable(entry.value) && !restored.includes(entry.path.join('.'))) restored.push(entry.path.join('.'));
      }
    }
    if (!restored.length) return { ok: true, restored: [], settings: this.settings };
    this.backupCurrent('before-restore');
    // A successful explicit recovery replaces a damaged file only after the backup above.
    this.migrationPending = false;
    this.commit(next);
    return { ok: true, restored, settings: this.settings };
  }

  checkOnStartup() {
    try {
      const status = this.recoveryStatus();
      if (status.missingFields.length) {
        console.warn('[Media Suite] WARNING: Some saved keys or passwords are missing (' + status.missingFields.join(', ') +
          '), but a backup still has them. Nothing was erased. Open Settings to restore them.');
      }
      return status;
    } catch (err) {
      console.warn('[Media Suite] Could not check settings backups: ' + err.message);
      return null;
    }
  }
}

module.exports = { DEFAULT_SETTINGS, ConfigStore, deepMerge, migrateSettings, SETTINGS_VERSION };
