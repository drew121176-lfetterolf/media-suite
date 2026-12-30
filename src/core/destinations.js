'use strict';
const fs = require('fs');
const path = require('path');
const { normalizeDestinationPath } = require('./destination-path');

const VIDEOS_ROOT = '/media/Media/Videos';
const MUSIC_LIBRARY_ROOT = '/media/Media/Music';
const COMICS_LIBRARY_ROOT = '/media/Comics';

const KNOWN_VIDEO_FOLDERS = [
  'Anime Movies',
  'Anime TV',
  'DC Movies',
  'Kids Movies',
  'Kids TV',
  'Lawrence TV',
  'Marvels Movies',
  'Movies',
  'TV',
  'Workout'
];

const IGNORED_FOLDERS = new Set(['friends', 'toni', 'tony', 'files to edit']);

const DEFAULT_STAGING_PATHS = {
  movies: '/media/Video Editing/Needs To Be Edited/_Movie',
  tv: '/media/Video Editing/Needs To Be Edited/_TV',
  anime: '/media/Video Editing/Needs To Be Edited/_TV',
  animeMovies: '/media/Video Editing/Needs To Be Edited/_Movie',
  music: '/media/Video Editing/Needs To Be Edited/_Music',
  comics: '/media/Video Editing/Needs To Be Edited/_Comics'
};

const DEFAULT_LIBRARY_PATHS = {
  movies: '/media/Media/Videos/Movies',
  tv: '/media/Media/Videos/TV',
  anime: '/media/Media/Videos/Anime TV',
  animeMovies: '/media/Media/Videos/Anime Movies',
  music: '/media/Media/Music',
  comics: '/media/Comics'
};

const DC_RX = /\b(batman|superman|wonder\s*woman|aquaman|justice\s*league|joker|harley\s*quinn|suicide\s*squad|the\s*flash|shazam|black\s*adam|green\s*lantern|blue\s*beetle|dc\s*comics|gotham|dark\s*knight|man\s*of\s*steel|peacemaker)\b/i;
const MARVEL_RX = /\b(avengers|iron\s*man|captain\s*america|thor|hulk|black\s*widow|spider[-\s]?man|doctor\s*strange|black\s*panther|guardians\s*of\s*the\s*galaxy|ant[-\s]?man|deadpool|wolverine|x[-\s]?men|venom|shang[-\s]?chi|eternals|marvel|fantastic\s*four|captain\s*marvel|thunderbolts)\b/i;
const WORKOUT_RX = /\b(workout|p90x|insanity|pilates|yoga|hiit|cardio|fitness|peloton|beachbody|t25|body\s*beast)\b/i;
const KIDS_RATINGS = new Set(['G', 'TV-Y', 'TV-Y7', 'TV-G', 'PG']);

function normalizeKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\s*\[\d{4}\]\s*/g, ' ')
    .replace(/\s*\(\d{4}\)\s*/g, ' ')
    .replace(/\s*\{tmdb-\d+\}\s*/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function listVideoLibraryFolders(videosRoot = VIDEOS_ROOT) {
  const seen = new Map();
  for (const f of KNOWN_VIDEO_FOLDERS) {
    seen.set(f.toLowerCase(), { name: f, path: path.posix.join(videosRoot, f) });
  }
  try {
    if (fs.existsSync(videosRoot)) {
      for (const e of fs.readdirSync(videosRoot, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const low = e.name.toLowerCase();
        if (IGNORED_FOLDERS.has(low) || e.name.startsWith('.')) continue;
        if (!seen.has(low)) {
          seen.set(low, { name: e.name, path: path.posix.join(videosRoot, e.name) });
        }
      }
    }
  } catch {}
  return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
}

class LocationMemory {
  constructor(configDir) {
    this.filePath = path.join(configDir, 'library-locations.json');
    this.map = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {}
    return {};
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.map, null, 2));
    } catch {}
  }

  remember(title, folderPath, tab) {
    const k = normalizeKey(title);
    if (!k || !folderPath) return;
    this.map[k] = { folderPath, tab: tab || '', updatedAt: new Date().toISOString() };
    this._save();
  }

  lookup(title, videosRoot = VIDEOS_ROOT) {
    const k = normalizeKey(title);
    if (!k) return null;
    if (this.map[k] && this.map[k].folderPath) {
      return { folderPath: this.map[k].folderPath, source: 'memory' };
    }
    // Also check existing folders on disk across all non-ignored Videos library folders
    const folders = listVideoLibraryFolders(videosRoot);
    for (const f of folders) {
      try {
        if (!fs.existsSync(f.path)) continue;
        for (const e of fs.readdirSync(f.path, { withFileTypes: true })) {
          if (!e.isDirectory()) continue;
          if (normalizeKey(e.name) === k) {
            this.remember(title, f.path, '');
            return { folderPath: f.path, source: 'disk' };
          }
        }
      } catch {}
    }
    return null;
  }

  exportAll() {
    return structuredClone(this.map);
  }

  importAll(data) {
    if (data && typeof data === 'object') {
      this.map = { ...this.map, ...data };
      this._save();
    }
  }
}

/**
 * Suggest a library folder for a brand-new title.
 * NEVER auto-suggests Lawrence TV!
 */
function suggestLibraryFolder(tab, meta = {}, videosRoot = VIDEOS_ROOT) {
  if (tab === 'music') {
    return { folderName: 'Music', folderPath: MUSIC_LIBRARY_ROOT, reason: 'Music library', needsConfirm: false };
  }
  if (tab === 'comics') {
    return { folderName: 'Comics', folderPath: COMICS_LIBRARY_ROOT, reason: 'Comics library', needsConfirm: false };
  }

  const title = String(meta.title || meta.series || '');
  const rating = String(meta.certification || meta.rating || '').toUpperCase().trim();
  const genres = (Array.isArray(meta.genres) ? meta.genres : []).map(g => String(g).toLowerCase());
  const studios = String(meta.studio || meta.studios || '');
  const arrHint = String(meta.rootFolderHint || '');

  // If *arr gave a non-Lawrence root folder hint, honor it
  if (arrHint) {
    const hintBase = path.posix.basename(arrHint.replace(/\\/g, '/').replace(/\/+$/, ''));
    if (hintBase && !IGNORED_FOLDERS.has(hintBase.toLowerCase()) && hintBase.toLowerCase() !== 'lawrence tv') {
      const match = KNOWN_VIDEO_FOLDERS.find(f => f.toLowerCase() === hintBase.toLowerCase());
      if (match) {
        return { folderName: match, folderPath: path.posix.join(videosRoot, match), reason: 'Matched from *arr root folder', needsConfirm: true };
      }
    }
  }

  if (tab === 'anime') {
    return { folderName: 'Anime TV', folderPath: path.posix.join(videosRoot, 'Anime TV'), reason: 'Anime TV tab', needsConfirm: true };
  }
  if (tab === 'animeMovies') {
    return { folderName: 'Anime Movies', folderPath: path.posix.join(videosRoot, 'Anime Movies'), reason: 'Anime Movies tab', needsConfirm: true };
  }

  if (WORKOUT_RX.test(title)) {
    return { folderName: 'Workout', folderPath: path.posix.join(videosRoot, 'Workout'), reason: 'Workout keyword', needsConfirm: true };
  }

  const isMovie = tab === 'movies';
  if (isMovie) {
    if (DC_RX.test(title) || /\bdc\b|dc entertainment|dc studios/i.test(studios)) {
      return { folderName: 'DC Movies', folderPath: path.posix.join(videosRoot, 'DC Movies'), reason: 'DC title/studio', needsConfirm: true };
    }
    if (MARVEL_RX.test(title) || /marvel/i.test(studios)) {
      return { folderName: 'Marvels Movies', folderPath: path.posix.join(videosRoot, 'Marvels Movies'), reason: 'Marvel title/studio', needsConfirm: true };
    }
    if (KIDS_RATINGS.has(rating) || (genres.includes('family') && genres.includes('animation'))) {
      return { folderName: 'Kids Movies', folderPath: path.posix.join(videosRoot, 'Kids Movies'), reason: 'Kids rating/genre', needsConfirm: true };
    }
    return { folderName: 'Movies', folderPath: path.posix.join(videosRoot, 'Movies'), reason: 'Default movies library', needsConfirm: true };
  }

  // TV
  if (KIDS_RATINGS.has(rating) || (genres.includes('family') && genres.includes('animation'))) {
    return { folderName: 'Kids TV', folderPath: path.posix.join(videosRoot, 'Kids TV'), reason: 'Kids rating/genre', needsConfirm: true };
  }
  return { folderName: 'TV', folderPath: path.posix.join(videosRoot, 'TV'), reason: 'Default TV library', needsConfirm: true };
}

/**
 * Resolve the effective destination root for a tab & item.
 * Respects per-tab outputMode ('staging' default vs 'library'), explicit manual override,
 * existing-location memory, and smart suggestion.
 */
function resolveDestinationRaw(tab, settings, meta = {}, locationMemory = null) {
  const outputMode = (settings.outputMode && settings.outputMode[tab]) || 'staging';
  if (meta.manualDestRoot) {
    return {
      mode: outputMode,
      destRoot: meta.manualDestRoot,
      folderName: path.posix.basename(meta.manualDestRoot),
      reason: 'Manually selected',
      needsConfirm: false
    };
  }
  if (outputMode === 'staging') {
    const destRoot = (settings.stagingPaths && settings.stagingPaths[tab]) || DEFAULT_STAGING_PATHS[tab] || DEFAULT_STAGING_PATHS.movies;
    return {
      mode: 'staging',
      destRoot,
      folderName: path.posix.basename(destRoot),
      reason: 'Staging folder',
      needsConfirm: false
    };
  }

  // Library mode
  const videosRoot = (settings.libraryVideosRoot) || VIDEOS_ROOT;
  const title = meta.series || meta.title || '';
  if (locationMemory && title && tab !== 'music' && tab !== 'comics') {
    const existing = locationMemory.lookup(title, videosRoot);
    if (existing) {
      return {
        mode: 'library',
        destRoot: existing.folderPath,
        folderName: path.posix.basename(existing.folderPath),
        reason: existing.source === 'memory' ? 'Remembered library folder' : 'Already exists in library',
        needsConfirm: false
      };
    }
  }
  const suggested = suggestLibraryFolder(tab, meta, videosRoot);
  return {
    mode: 'library',
    destRoot: suggested.folderPath,
    folderName: suggested.folderName,
    reason: suggested.reason,
    needsConfirm: suggested.needsConfirm
  };
}


function normalizedDestination(info, mediaRoot) {
  const destRoot = normalizeDestinationPath(info.destRoot, mediaRoot);
  if (destRoot === info.destRoot) return info;
  return { ...info, destRoot, folderName: path.posix.basename(destRoot) };
}

function resolveDestination(tab, settings, meta = {}, locationMemory = null, mediaRoot) {
  return normalizedDestination(resolveDestinationRaw(tab, settings, meta, locationMemory), mediaRoot);
}

function resolveEffectiveDest(tab, settings, meta = {}, locationMemory = null, mediaRoot) {
  const outputMode = (settings.outputMode && settings.outputMode[tab]) || 'staging';
  const customDest = settings.destinations && settings.destinations[tab];
  const defaultLib = DEFAULT_LIBRARY_PATHS[tab];
  const stagingPath = (settings.stagingPaths && settings.stagingPaths[tab]) || DEFAULT_STAGING_PATHS[tab];
  // Legacy compatibility: if caller explicitly overrode destinations[tab] away from default library
  // while leaving stagingPaths[tab] at default, honor their explicit destinations[tab].
  if (!meta.manualDestRoot && outputMode === 'staging' && customDest &&
      normalizeDestinationPath(customDest, mediaRoot) !== normalizeDestinationPath(defaultLib, mediaRoot) &&
      normalizeDestinationPath(stagingPath, mediaRoot) === normalizeDestinationPath(DEFAULT_STAGING_PATHS[tab], mediaRoot)) {
    return normalizedDestination({ mode: 'staging', destRoot: customDest, folderName: path.posix.basename(customDest), reason: 'Custom destination', needsConfirm: false }, mediaRoot);
  }
  return resolveDestination(tab, settings, meta, locationMemory, mediaRoot);
}


module.exports = {
  resolveEffectiveDest,
  VIDEOS_ROOT,
  MUSIC_LIBRARY_ROOT,
  COMICS_LIBRARY_ROOT,
  KNOWN_VIDEO_FOLDERS,
  IGNORED_FOLDERS,
  DEFAULT_STAGING_PATHS,
  DEFAULT_LIBRARY_PATHS,
  listVideoLibraryFolders,
  LocationMemory,
  suggestLibraryFolder,
  resolveDestination,
  normalizeKey
};
