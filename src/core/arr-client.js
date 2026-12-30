'use strict';
const fs = require('fs');
const path = require('path');
const { detectSourceFromText } = require('./quality');

const API_VER = {
  sonarr: 'v3',
  radarr: 'v3',
  lidarr: 'v1',
  prowlarr: 'v1'
};

function cleanBase(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function normName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

class ArrClient {
  constructor({ configDir, fetchFn = fetch, timeoutMs = 12000 } = {}) {
    this.configDir = configDir || '';
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
    this.webhookFile = this.configDir ? path.join(this.configDir, 'arr-webhooks.json') : '';
    this.events = this._loadEvents();
  }

  _loadEvents() {
    try {
      if (this.webhookFile && fs.existsSync(this.webhookFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.webhookFile, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  }

  _saveEvents() {
    if (!this.webhookFile) return;
    try {
      fs.mkdirSync(path.dirname(this.webhookFile), { recursive: true });
      fs.writeFileSync(this.webhookFile, JSON.stringify(this.events.slice(-300), null, 2));
    } catch {}
  }

  recordWebhook(app, payload = {}) {
    const entry = {
      app: String(app || '').toLowerCase(),
      eventType: String(payload.eventType || 'Unknown'),
      downloadId: String(payload.downloadId || '').toUpperCase(),
      receivedAt: new Date().toISOString(),
      releaseTitle: (payload.release && payload.release.releaseTitle) || payload.releaseTitle || '',
      quality: (payload.release && payload.release.quality) || (payload.episodeFile && payload.episodeFile.quality) || (payload.movieFile && payload.movieFile.quality) || '',
      series: payload.series ? {
        id: payload.series.id,
        title: payload.series.title,
        tvdbId: payload.series.tvdbId,
        path: payload.series.path,
        rootFolderPath: payload.series.rootFolderPath || (payload.series.path ? path.posix.dirname(payload.series.path) : '')
      } : null,
      episodes: Array.isArray(payload.episodes) ? payload.episodes.map(e => ({
        seasonNumber: e.seasonNumber,
        episodeNumber: e.episodeNumber,
        title: e.title
      })) : [],
      movie: payload.movie ? {
        id: payload.movie.id,
        title: payload.movie.title,
        year: payload.movie.year,
        tmdbId: payload.movie.tmdbId,
        imdbId: payload.movie.imdbId,
        folderPath: payload.movie.folderPath,
        rootFolderPath: payload.movie.rootFolderPath || (payload.movie.folderPath ? path.posix.dirname(payload.movie.folderPath) : '')
      } : null,
      artist: payload.artist ? {
        id: payload.artist.id,
        name: payload.artist.name,
        mbId: payload.artist.mbId || payload.artist.foreignArtistId,
        path: payload.artist.path
      } : null,
      albums: Array.isArray(payload.albums) ? payload.albums.map(a => ({
        id: a.id,
        title: a.title,
        releaseDate: a.releaseDate,
        mbId: a.foreignAlbumId || a.mbId
      })) : []
    };
    this.events.push(entry);
    if (this.events.length > 300) this.events = this.events.slice(-300);
    this._saveEvents();
    return entry;
  }

  getRecentWebhooks(app, limit = 50) {
    const list = app ? this.events.filter(e => e.app === app) : this.events;
    return list.slice(-limit).reverse();
  }

  async _req(app, cfg, endpoint, opts = {}) {
    const base = cleanBase(cfg && cfg.url);
    const apiKey = String((cfg && cfg.apiKey) || '').trim();
    if (!base) throw new Error(`${app} URL is not configured`);
    if (!apiKey) throw new Error(`${app} API key is not configured`);
    const ver = API_VER[app] || 'v3';
    const url = `${base}/api/${ver}${endpoint.startsWith('/') ? endpoint : '/' + endpoint}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(url, {
        method: opts.method || 'GET',
        headers: {
          'X-Api-Key': apiKey,
          'Accept': 'application/json',
          ...(opts.body ? { 'Content-Type': 'application/json' } : {})
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: ctrl.signal
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (!res.ok) {
        const msg = (data && typeof data === 'object' && (data.message || data.error)) || `HTTP ${res.status}`;
        throw new Error(`${app} ${msg}`);
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(app, cfg) {
    try {
      const status = await this._req(app, cfg, '/system/status');
      let countLabel = '';
      try {
        if (app === 'sonarr') {
          const list = await this._req(app, cfg, '/series');
          countLabel = Array.isArray(list) ? ` · ${list.length} series` : '';
        } else if (app === 'radarr') {
          const list = await this._req(app, cfg, '/movie');
          countLabel = Array.isArray(list) ? ` · ${list.length} movies` : '';
        } else if (app === 'lidarr') {
          const list = await this._req(app, cfg, '/artist');
          countLabel = Array.isArray(list) ? ` · ${list.length} artists` : '';
        } else if (app === 'prowlarr') {
          const list = await this._req(app, cfg, '/indexer');
          countLabel = Array.isArray(list) ? ` · ${list.length} indexers` : '';
        }
      } catch {}
      const ver = status && status.version ? `v${status.version}` : 'Connected';
      return { ok: true, version: status && status.version, message: `Connected · ${app[0].toUpperCase() + app.slice(1)} ${ver}${countLabel}` };
    } catch (e) {
      return { ok: false, message: e.message || 'Connection failed' };
    }
  }

  // --- SONARR ---
  async getSonarrOverview(cfg) {
    const start = new Date().toISOString().slice(0, 10);
    const end = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    const [status, queueRes, calendar, series, rootFolders, qualityProfiles] = await Promise.all([
      this._req('sonarr', cfg, '/system/status'),
      this._req('sonarr', cfg, '/queue?page=1&pageSize=50&includeSeries=true&includeEpisode=true'),
      this._req('sonarr', cfg, `/calendar?start=${start}&end=${end}&includeSeries=true`).catch(() => []),
      this._req('sonarr', cfg, '/series').catch(() => []),
      this._req('sonarr', cfg, '/rootfolder').catch(() => []),
      this._req('sonarr', cfg, '/qualityprofile').catch(() => [])
    ]);
    const records = Array.isArray(queueRes) ? queueRes : ((queueRes && queueRes.records) || []);
    const needsAttention = records.filter(r =>
      String(r.trackedDownloadState || '').toLowerCase().includes('import') &&
      (String(r.trackedDownloadStatus || '').toLowerCase() === 'warning' || String(r.trackedDownloadStatus || '').toLowerCase() === 'error' || (Array.isArray(r.statusMessages) && r.statusMessages.length > 0))
    );
    return {
      ok: true,
      version: status && status.version,
      seriesCount: Array.isArray(series) ? series.length : 0,
      queue: records,
      needsAttention,
      calendar: Array.isArray(calendar) ? calendar : [],
      library: Array.isArray(series) ? series : [],
      rootFolders: Array.isArray(rootFolders) ? rootFolders : [],
      qualityProfiles: Array.isArray(qualityProfiles) ? qualityProfiles : []
    };
  }

  async lookupSonarr(cfg, term) {
    return this._req('sonarr', cfg, '/series/lookup?term=' + encodeURIComponent(term || ''));
  }

  async addSonarrSeries(cfg, payload) {
    return this._req('sonarr', cfg, '/series', { method: 'POST', body: payload });
  }

  async triggerSonarrRescan(cfg, seriesId) {
    const body = seriesId ? { name: 'RescanSeries', seriesId } : { name: 'RescanSeries' };
    return this._req('sonarr', cfg, '/command', { method: 'POST', body });
  }

  async getSonarrHistory(cfg, pageSize = 50) {
    const res = await this._req('sonarr', cfg, `/history?page=1&pageSize=${pageSize}&sortKey=date&sortDirection=descending&includeSeries=true&includeEpisode=true`);
    return Array.isArray(res) ? res : ((res && res.records) || []);
  }

  // --- RADARR ---
  async getRadarrOverview(cfg) {
    const start = new Date().toISOString().slice(0, 10);
    const end = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const [status, queueRes, calendar, movies, rootFolders, qualityProfiles] = await Promise.all([
      this._req('radarr', cfg, '/system/status'),
      this._req('radarr', cfg, '/queue?page=1&pageSize=50&includeMovie=true'),
      this._req('radarr', cfg, `/calendar?start=${start}&end=${end}`).catch(() => []),
      this._req('radarr', cfg, '/movie').catch(() => []),
      this._req('radarr', cfg, '/rootfolder').catch(() => []),
      this._req('radarr', cfg, '/qualityprofile').catch(() => [])
    ]);
    const records = Array.isArray(queueRes) ? queueRes : ((queueRes && queueRes.records) || []);
    const needsAttention = records.filter(r =>
      String(r.trackedDownloadState || '').toLowerCase().includes('import') &&
      (String(r.trackedDownloadStatus || '').toLowerCase() === 'warning' || String(r.trackedDownloadStatus || '').toLowerCase() === 'error' || (Array.isArray(r.statusMessages) && r.statusMessages.length > 0))
    );
    return {
      ok: true,
      version: status && status.version,
      movieCount: Array.isArray(movies) ? movies.length : 0,
      queue: records,
      needsAttention,
      calendar: Array.isArray(calendar) ? calendar : [],
      library: Array.isArray(movies) ? movies : [],
      rootFolders: Array.isArray(rootFolders) ? rootFolders : [],
      qualityProfiles: Array.isArray(qualityProfiles) ? qualityProfiles : []
    };
  }

  async lookupRadarr(cfg, term) {
    return this._req('radarr', cfg, '/movie/lookup?term=' + encodeURIComponent(term || ''));
  }

  async addRadarrMovie(cfg, payload) {
    return this._req('radarr', cfg, '/movie', { method: 'POST', body: payload });
  }

  async triggerRadarrRescan(cfg, movieId) {
    const body = movieId ? { name: 'RefreshMovie', movieIds: [movieId] } : { name: 'RefreshMovie' };
    return this._req('radarr', cfg, '/command', { method: 'POST', body });
  }

  async getRadarrHistory(cfg, pageSize = 50) {
    const res = await this._req('radarr', cfg, `/history?page=1&pageSize=${pageSize}&sortKey=date&sortDirection=descending&includeMovie=true`);
    return Array.isArray(res) ? res : ((res && res.records) || []);
  }

  // --- LIDARR ---
  async getLidarrOverview(cfg) {
    const start = new Date().toISOString().slice(0, 10);
    const end = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const [status, queueRes, calendar, artists, rootFolders, qualityProfiles] = await Promise.all([
      this._req('lidarr', cfg, '/system/status'),
      this._req('lidarr', cfg, '/queue?page=1&pageSize=50&includeArtist=true&includeAlbum=true'),
      this._req('lidarr', cfg, `/calendar?start=${start}&end=${end}&includeArtist=true`).catch(() => []),
      this._req('lidarr', cfg, '/artist').catch(() => []),
      this._req('lidarr', cfg, '/rootfolder').catch(() => []),
      this._req('lidarr', cfg, '/qualityprofile').catch(() => [])
    ]);
    const records = Array.isArray(queueRes) ? queueRes : ((queueRes && queueRes.records) || []);
    const needsAttention = records.filter(r =>
      String(r.trackedDownloadState || '').toLowerCase().includes('import') &&
      (String(r.trackedDownloadStatus || '').toLowerCase() === 'warning' || String(r.trackedDownloadStatus || '').toLowerCase() === 'error' || (Array.isArray(r.statusMessages) && r.statusMessages.length > 0))
    );
    return {
      ok: true,
      version: status && status.version,
      artistCount: Array.isArray(artists) ? artists.length : 0,
      queue: records,
      needsAttention,
      calendar: Array.isArray(calendar) ? calendar : [],
      library: Array.isArray(artists) ? artists : [],
      rootFolders: Array.isArray(rootFolders) ? rootFolders : [],
      qualityProfiles: Array.isArray(qualityProfiles) ? qualityProfiles : []
    };
  }

  async lookupLidarr(cfg, term) {
    return this._req('lidarr', cfg, '/artist/lookup?term=' + encodeURIComponent(term || ''));
  }

  async addLidarrArtist(cfg, payload) {
    return this._req('lidarr', cfg, '/artist', { method: 'POST', body: payload });
  }

  async triggerLidarrRescan(cfg, artistId) {
    const body = artistId ? { name: 'RefreshArtist', artistId } : { name: 'RefreshArtist' };
    return this._req('lidarr', cfg, '/command', { method: 'POST', body });
  }

  async getLidarrHistory(cfg, pageSize = 50) {
    const res = await this._req('lidarr', cfg, `/history?page=1&pageSize=${pageSize}&sortKey=date&sortDirection=descending&includeArtist=true&includeAlbum=true`);
    return Array.isArray(res) ? res : ((res && res.records) || []);
  }

  // --- PROWLARR ---
  async getProwlarrHealth(cfg) {
    const [status, indexers, indexerStatuses, health] = await Promise.all([
      this._req('prowlarr', cfg, '/system/status'),
      this._req('prowlarr', cfg, '/indexer').catch(() => []),
      this._req('prowlarr', cfg, '/indexerstatus').catch(() => []),
      this._req('prowlarr', cfg, '/health').catch(() => [])
    ]);
    const idxList = Array.isArray(indexers) ? indexers : [];
    const enabled = idxList.filter(i => i.enable !== false);
    const failedIds = new Set((Array.isArray(indexerStatuses) ? indexerStatuses : []).map(s => s.indexerId));
    const failing = enabled.filter(i => failedIds.has(i.id)).map(i => ({ id: i.id, name: i.name }));
    return {
      ok: true,
      url: cleanBase(cfg && cfg.url),
      version: status && status.version,
      totalIndexers: idxList.length,
      enabledIndexers: enabled.length,
      healthyIndexers: Math.max(0, enabled.length - failing.length),
      failingIndexers: failing,
      healthWarnings: Array.isArray(health) ? health : []
    };
  }

  // --- IDENTIFICATION ONLY (never uses *arr naming!) ---
  async buildIdentificationIndex(arrSettings = {}) {
    const index = { byDownloadId: new Map(), byTitle: [], sonarr: [], radarr: [], lidarr: [] };

    // 1. Seed from recorded webhooks first
    for (const ev of this.events) {
      const rec = this._webhookToMatch(ev);
      if (!rec) continue;
      if (rec.downloadId) index.byDownloadId.set(rec.downloadId.toUpperCase(), rec);
      if (rec.releaseTitle) index.byTitle.push(rec);
    }

    // 2. Pull live queues & recent history from configured *arr apps
    const tasks = [];
    if (arrSettings.sonarr && arrSettings.sonarr.url && arrSettings.sonarr.apiKey) {
      tasks.push((async () => {
        try {
          const [q, h] = await Promise.all([
            this._req('sonarr', arrSettings.sonarr, '/queue?page=1&pageSize=100&includeSeries=true&includeEpisode=true').catch(() => ({ records: [] })),
            this.getSonarrHistory(arrSettings.sonarr, 100).catch(() => [])
          ]);
          const qRecs = Array.isArray(q) ? q : ((q && q.records) || []);
          for (const r of [...qRecs, ...h]) {
            const m = this._sonarrRecordToMatch(r);
            if (!m) continue;
            index.sonarr.push(m);
            if (m.downloadId) index.byDownloadId.set(m.downloadId.toUpperCase(), m);
            if (m.releaseTitle) index.byTitle.push(m);
          }
        } catch {}
      })());
    }
    if (arrSettings.radarr && arrSettings.radarr.url && arrSettings.radarr.apiKey) {
      tasks.push((async () => {
        try {
          const [q, h] = await Promise.all([
            this._req('radarr', arrSettings.radarr, '/queue?page=1&pageSize=100&includeMovie=true').catch(() => ({ records: [] })),
            this.getRadarrHistory(arrSettings.radarr, 100).catch(() => [])
          ]);
          const qRecs = Array.isArray(q) ? q : ((q && q.records) || []);
          for (const r of [...qRecs, ...h]) {
            const m = this._radarrRecordToMatch(r);
            if (!m) continue;
            index.radarr.push(m);
            if (m.downloadId) index.byDownloadId.set(m.downloadId.toUpperCase(), m);
            if (m.releaseTitle) index.byTitle.push(m);
          }
        } catch {}
      })());
    }
    if (arrSettings.lidarr && arrSettings.lidarr.url && arrSettings.lidarr.apiKey) {
      tasks.push((async () => {
        try {
          const [q, h] = await Promise.all([
            this._req('lidarr', arrSettings.lidarr, '/queue?page=1&pageSize=100&includeArtist=true&includeAlbum=true').catch(() => ({ records: [] })),
            this.getLidarrHistory(arrSettings.lidarr, 100).catch(() => [])
          ]);
          const qRecs = Array.isArray(q) ? q : ((q && q.records) || []);
          for (const r of [...qRecs, ...h]) {
            const m = this._lidarrRecordToMatch(r);
            if (!m) continue;
            index.lidarr.push(m);
            if (m.downloadId) index.byDownloadId.set(m.downloadId.toUpperCase(), m);
            if (m.releaseTitle) index.byTitle.push(m);
          }
        } catch {}
      })());
    }
    await Promise.all(tasks);
    return index;
  }

  _webhookToMatch(ev) {
    if (ev.app === 'sonarr' && ev.series) {
      const ep0 = ev.episodes && ev.episodes[0];
      const epLast = ev.episodes && ev.episodes.length > 1 ? ev.episodes[ev.episodes.length - 1] : null;
      return {
        app: 'sonarr',
        downloadId: ev.downloadId,
        releaseTitle: ev.releaseTitle,
        source: detectSourceFromText(ev.quality || ev.releaseTitle),
        seriesId: ev.series.id,
        series: ev.series.title,
        tvdbId: ev.series.tvdbId,
        season: ep0 ? ep0.seasonNumber : 1,
        episode: ep0 ? ep0.episodeNumber : 1,
        episodeEnd: epLast ? '-E' + String(epLast.episodeNumber).padStart(2, '0') : '',
        epTitle: ep0 ? ep0.title : '',
        rootFolderHint: ev.series.rootFolderPath || ''
      };
    }
    if (ev.app === 'radarr' && ev.movie) {
      return {
        app: 'radarr',
        downloadId: ev.downloadId,
        releaseTitle: ev.releaseTitle,
        source: detectSourceFromText(ev.quality || ev.releaseTitle),
        movieId: ev.movie.id,
        title: ev.movie.title,
        year: ev.movie.year ? String(ev.movie.year) : '',
        tmdbId: ev.movie.tmdbId,
        rootFolderHint: ev.movie.rootFolderPath || ''
      };
    }
    if (ev.app === 'lidarr' && ev.artist) {
      const alb = ev.albums && ev.albums[0];
      return {
        app: 'lidarr',
        downloadId: ev.downloadId,
        releaseTitle: ev.releaseTitle,
        artistId: ev.artist.id,
        artist: ev.artist.name,
        album: alb ? alb.title : '',
        year: alb && alb.releaseDate ? String(alb.releaseDate).slice(0, 4) : '',
        musicBrainzId: (alb && alb.mbId) || ev.artist.mbId || ''
      };
    }
    return null;
  }

  _sonarrRecordToMatch(r) {
    if (!r || !r.series) return null;
    const ep = r.episode || {};
    const qName = r.quality && r.quality.quality && r.quality.quality.name;
    const rootHint = r.series.rootFolderPath || (r.series.path ? path.posix.dirname(r.series.path) : '');
    return {
      app: 'sonarr',
      downloadId: String(r.downloadId || '').toUpperCase(),
      releaseTitle: String(r.title || r.sourceTitle || ''),
      source: detectSourceFromText(qName || r.title || r.sourceTitle),
      seriesId: r.series.id || r.seriesId,
      series: r.series.title || '',
      year: r.series.year ? String(r.series.year) : '',
      tvdbId: r.series.tvdbId || '',
      season: ep.seasonNumber !== undefined ? ep.seasonNumber : 1,
      episode: ep.episodeNumber !== undefined ? ep.episodeNumber : 1,
      episodeEnd: '',
      epTitle: ep.title || '',
      rootFolderHint: rootHint
    };
  }

  _radarrRecordToMatch(r) {
    if (!r || !r.movie) return null;
    const qName = r.quality && r.quality.quality && r.quality.quality.name;
    const rootHint = r.movie.rootFolderPath || (r.movie.path ? path.posix.dirname(r.movie.path) : '');
    return {
      app: 'radarr',
      downloadId: String(r.downloadId || '').toUpperCase(),
      releaseTitle: String(r.title || r.sourceTitle || ''),
      source: detectSourceFromText(qName || r.title || r.sourceTitle),
      movieId: r.movie.id || r.movieId,
      title: r.movie.title || '',
      year: r.movie.year ? String(r.movie.year) : '',
      tmdbId: r.movie.tmdbId || '',
      rootFolderHint: rootHint
    };
  }

  _lidarrRecordToMatch(r) {
    if (!r || !r.artist) return null;
    const alb = r.album || {};
    return {
      app: 'lidarr',
      downloadId: String(r.downloadId || '').toUpperCase(),
      releaseTitle: String(r.title || r.sourceTitle || ''),
      artistId: r.artist.id || r.artistId,
      artist: r.artist.artistName || r.artist.name || '',
      album: alb.title || '',
      year: alb.releaseDate ? String(alb.releaseDate).slice(0, 4) : '',
      musicBrainzId: alb.foreignAlbumId || r.artist.foreignArtistId || ''
    };
  }

  matchFromIndex(index, { downloadId, filePath, torrentName } = {}) {
    if (!index) return null;
    if (downloadId) {
      const hit = index.byDownloadId.get(String(downloadId).toUpperCase());
      if (hit) return hit;
    }
    const candidates = [torrentName, filePath ? path.basename(filePath, path.extname(filePath)) : '', filePath ? path.basename(path.dirname(filePath)) : '']
      .map(normName)
      .filter(Boolean);
    for (const c of candidates) {
      for (const item of index.byTitle) {
        const rn = normName(item.releaseTitle);
        if (rn && (rn === c || rn.includes(c) || c.includes(rn))) {
          return item;
        }
      }
    }
    return null;
  }
}

module.exports = { ArrClient, API_VER };
