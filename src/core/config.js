'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = {
  ollamaUrl: process.env.OLLAMA_URL || 'http://192.168.50.87:11434',
  ollamaModel: process.env.OLLAMA_MODEL || 'qwen2.5vl:3b',
  ollamaNumCtx: process.env.OLLAMA_NUM_CTX || '', // optional; empty = don't send options.num_ctx
  whisperUrl: process.env.WHISPER_URL || 'http://192.168.50.87:9000',
  apiKeys: {
    tmdb: '',
    tvdb: '',
    acoustid: '',
    comicvine: ''
  },
  plex: {
    url: '',
    token: '',
    autoRefresh: false,
    vramGuard: true,
    sections: { movies: '', tv: '', anime: '', music: '', comics: '' }
  },
  quietHours: {
    enabled: false,
    startHour: 18,
    endHour: 23
  },
  mode: 'move', // 'move' | 'hardlink'
  cleanupEmptyFolders: true,
  cleanupJunkFiles: true,
  junkFilenames: ['Thumbs.db', '.DS_Store', 'desktop.ini', 'sample.mkv'],
  folderSiblingContext: false,
  folderAlbumLock: false,
  folderSeriesLock: false,
  comicBarcodeScan: true,
  writeComicInfo: true,
  writeAudioTags: false,
  cbrBackupMode: 'delete', // 'delete' | 'keep' | 'backup'
  cbrBackupDir: '/media/_CBR_Backup',
  destinations: {
    movies: '/media/Movies',
    tv: '/media/TV',
    anime: '/media/Anime',
    music: '/media/Music',
    comics: '/media/Comics'
  },
  templates: {
    movies: '{title} ({year}){tmdbTag}/{title} ({year}){editionTag}{specTag}.{ext}',
    tv: '{series} ({year})/Season {season2}/{series} - S{season2}E{episode2}{episodeEnd} - {epTitle}{specTag}.{ext}',
    anime: '{series} ({year})/Season {season2}/{series} - S{season2}E{episode2}{episodeEnd} - {epTitle}{audioTag}{subTag}{specTag}.{ext}',
    music: '{artist}/{album} ({year})/{discDir}{track2} - {title}.{ext}',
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

class ConfigStore {
  constructor(configDir) {
    this.configDir = configDir || process.env.CONFIG_DIR || '/config';
    this.filePath = path.join(this.configDir, 'settings.json');
    fs.mkdirSync(this.configDir, { recursive: true });
    this.settings = this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        return deepMerge(structuredClone(DEFAULT_SETTINGS), raw);
      }
    } catch {}
    return structuredClone(DEFAULT_SETTINGS);
  }

  get() {
    return this.settings;
  }

  update(patch) {
    this.settings = deepMerge(this.settings, patch);
    fs.mkdirSync(this.configDir, { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.settings, null, 2), 'utf8');
    return this.settings;
  }
}

module.exports = { DEFAULT_SETTINGS, ConfigStore, deepMerge };
