'use strict';
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { DEFAULT_PATH_MAPPINGS } = require('./path-map');
const { DEFAULT_STAGING_PATHS, DEFAULT_LIBRARY_PATHS, VIDEOS_ROOT } = require('./destinations');
const { DEFAULT_BACKUP_DIR } = require('./backup');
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

function deepMerge(target, source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return target;
  const out = Array.isArray(target) ? [...target] : { ...target };
  for (const [k, v] of Object.entries(source)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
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
    if (group && typeof group === 'object' && group.animeTv !== undefined) {
      if (group.anime === undefined) group.anime = group.animeTv;
      delete group.animeTv;
    }
  }
  // Drop any legacy "follow *arr naming" setting; Media Suite always owns naming
  if (out.namingMode !== undefined) delete out.namingMode;
  if (out.arrOptions && out.arrOptions.followArrNaming !== undefined) delete out.arrOptions.followArrNaming;
  return out;
}

class ConfigStore {
  constructor(configDir) {
    this.configDir = configDir || process.env.CONFIG_DIR || '/config';
    this.filePath = path.join(this.configDir, 'settings.json');
    fs.mkdirSync(this.configDir, { recursive: true });
    this.settings = this.load();
  }

  load() {
    let raw;
    try {
      if (!fs.existsSync(this.filePath)) return this.defaults();
      raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return this.defaults();
    } catch {
      return this.defaults();
    }
    const migration = migrateTransferSettings(raw);
    let merged;
    try {
      merged = deepMerge(structuredClone(DEFAULT_SETTINGS), migrateSettings(migration.settings));
    } catch {
      return this.defaults();
    }
    merged.settingsVersion = 3;
    if (migration.migrated) {
      // Persist only the migration fields so all other saved settings remain unchanged.
      const tmp = this.filePath + '.ms-tmp-' + crypto.randomBytes(4).toString('hex');
      try {
        const permissions = fs.statSync(this.filePath).mode & 0o777;
        fs.writeFileSync(tmp, JSON.stringify(migration.settings, null, 2), { encoding: 'utf8', mode: permissions });
        fs.chmodSync(tmp, permissions);
        fs.renameSync(tmp, this.filePath);
      } catch (err) {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
        console.error('[Media Suite] Could not save Transfer Mode migration: ' + err.message);
      }
      logTransferMigration(migration.changed);
    }
    return merged;
  }

  defaults() {
    return { ...structuredClone(DEFAULT_SETTINGS), settingsVersion: 3, [MIGRATION_FLAG]: true };
  }

  get() {
    return this.settings;
  }

  update(patch) {
    return this.save(patch);
  }

  save(patch) {
    const cleaned = migrateSettings(patch);
    // The migration marker belongs to the server; saving settings cannot reset it.
    delete cleaned[MIGRATION_FLAG];
    if (Object.prototype.hasOwnProperty.call(cleaned, 'mode')) {
      cleaned.mode = normalizeTransferMode(cleaned.mode);
    }
    this.settings = deepMerge(this.settings, cleaned);
    this.settings.settingsVersion = 3;
    this.settings[MIGRATION_FLAG] = true;
    fs.mkdirSync(this.configDir, { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.settings, null, 2), 'utf8');
    return this.settings;
  }
}

module.exports = { DEFAULT_SETTINGS, ConfigStore, deepMerge, migrateSettings };
