'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { ConfigStore } = require('./core/config');
const { SuiteCache } = require('./core/cache');
const { GpuQueue, AiClient, checkConnectivity } = require('./core/ai-queue');
const { applyRenamePlan, undoBatch, refreshPlexLibrary } = require('./core/file-ops');
const { scanCbrFolder, convertCbrBatch } = require('./core/cbr-converter');
const { scanDuplicates } = require('./core/duplicates');
const { writeAudioTags } = require('./core/media-probe');

const Movies = require('./tabs/movies');
const Tv = require('./tabs/tv');
const Anime = require('./tabs/anime');
const Music = require('./tabs/music');
const { ComicScanner, buildComicDest } = require('./tabs/comics');
const Archive = require('./comics/archive');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp'
};

function readJsonBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let len = 0;
    req.on('data', c => {
      len += c.length;
      if (len > maxBytes) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const buf = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length });
  res.end(buf);
}

function recalcDest(item, candidate, settings) {
  if (item.tab === 'movies') return Movies.buildMovieDest(candidate, item.parsed, item.probe || {}, settings);
  if (item.tab === 'tv') return Tv.buildTvDest(candidate, item.parsed, item.probe || {}, settings);
  if (item.tab === 'anime') return Anime.buildAnimeDest(candidate, item.parsed, item.probe || {}, settings);
  if (item.tab === 'music') return Music.buildMusicDest(candidate, item.parsed, settings);
  if (item.tab === 'comics') return buildComicDest(candidate, item.srcPath, settings);
  return item.destPath;
}

function createApp(opts = {}) {
  const configDir = opts.configDir || process.env.CONFIG_DIR || '/config';
  const mediaRoot = opts.mediaRoot || process.env.MEDIA_ROOT || '/media';
  const publicDir = opts.publicDir || path.join(__dirname, '..', 'public');
  const fetchFn = opts.fetchFn || fetch;

  const config = new ConfigStore(configDir);
  const cache = new SuiteCache(configDir);
  const gpuQueue = new GpuQueue();
  const ai = new AiClient(gpuQueue, fetchFn);
  const comicScanner = new ComicScanner(configDir);

  const scanStore = new Map(); // itemId -> item
  const cbrJobs = new Map();   // jobId -> job state

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://localhost');
      const pathname = u.pathname;

      // Static icon & public files
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html' || pathname === '/style.css' || pathname === '/app.js' || pathname === '/icon.png')) {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        let filePath = path.join(publicDir, rel);
        if (rel === 'icon.png' && !fs.existsSync(filePath)) {
          filePath = path.join(__dirname, '..', 'icon.png');
        }
        if (!fs.existsSync(filePath)) { res.writeHead(404); res.end('Not Found'); return; }
        const ext = path.extname(filePath).toLowerCase();
        const data = fs.readFileSync(filePath);
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': data.length });
        res.end(data);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, version: '1.0.1', mediaRoot, configDir });
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        const settings = config.get();
        const conn = opts.skipConnectivity ? { ollama: { ok: false, url: settings.ollamaUrl, model: settings.ollamaModel }, whisper: { ok: false, url: settings.whisperUrl } } : await checkConnectivity(settings, fetchFn);
        return sendJson(res, 200, {
          version: '1.0.1',
          gpuQueue: gpuQueue.status(settings),
          connectivity: conn,
          gcd: comicScanner.getGcdStats()
        });
      }

      if (req.method === 'GET' && pathname === '/api/settings') {
        return sendJson(res, 200, config.get());
      }

      if (req.method === 'POST' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const updated = config.update(body);
        return sendJson(res, 200, updated);
      }

      if (req.method === 'GET' && pathname === '/api/browse') {
        const reqPath = u.searchParams.get('path') || mediaRoot;
        const resolved = path.resolve(reqPath);
        if (!fs.existsSync(resolved)) return sendJson(res, 404, { error: 'Path not found' });
        const dirs = [];
        try {
          for (const e of fs.readdirSync(resolved, { withFileTypes: true })) {
            if (e.isDirectory() && !e.name.startsWith('.')) {
              dirs.push({ name: e.name, path: path.join(resolved, e.name) });
            }
          }
        } catch {}
        dirs.sort((a, b) => a.name.localeCompare(b.name));
        return sendJson(res, 200, { path: resolved, parent: path.dirname(resolved), dirs });
      }

      if (req.method === 'POST' && pathname === '/api/scan') {
        const body = await readJsonBody(req);
        const tab = body.tab || 'movies';
        const folderPath = body.path || mediaRoot;
        const useAi = !!body.useAi;
        const settings = config.get();
        if (!fs.existsSync(folderPath)) return sendJson(res, 400, { error: 'Folder not found: ' + folderPath });

        let items = [];
        if (tab === 'movies') items = await Movies.scanMovies(folderPath, settings, { cache, ai, fetchFn, useAi });
        else if (tab === 'tv') items = await Tv.scanTv(folderPath, settings, { cache, ai, fetchFn, useAi });
        else if (tab === 'anime') items = await Anime.scanAnime(folderPath, settings, { cache, ai, fetchFn, useAi });
        else if (tab === 'music') items = await Music.scanMusic(folderPath, settings, { cache, ai, fetchFn });
        else if (tab === 'comics') items = await comicScanner.scan(folderPath, settings, { cache, ai, useAi });
        else return sendJson(res, 400, { error: 'Unknown tab: ' + tab });

        for (const it of items) scanStore.set(it.id, it);
        return sendJson(res, 200, { tab, path: folderPath, count: items.length, items });
      }

      if (req.method === 'POST' && pathname === '/api/override') {
        const body = await readJsonBody(req);
        const item = scanStore.get(body.itemId);
        if (!item) return sendJson(res, 404, { error: 'Item not found in current scan' });
        const idx = Number(body.candidateIndex);
        if (!Number.isInteger(idx) || idx < 0 || idx >= item.candidates.length) {
          return sendJson(res, 400, { error: 'Invalid candidateIndex' });
        }
        const settings = config.get();
        const candidate = item.candidates[idx];
        item.pickedIndex = idx;
        item.destPath = recalcDest(item, candidate, settings);
        item.confidence = 'green';
        item.approved = true;
        item.manualOverride = true;
        item.ollamaReason = `Manually selected candidate #${idx + 1}: ${candidate.label || candidate.title || candidate.series}`;
        scanStore.set(item.id, item);
        return sendJson(res, 200, { item });
      }

      if (req.method === 'POST' && pathname === '/api/deep-sample') {
        const body = await readJsonBody(req);
        const item = scanStore.get(body.itemId);
        if (!item) return sendJson(res, 404, { error: 'Item not found in current scan' });
        const settings = config.get();
        let updated = item;
        if (item.tab === 'movies') updated = await Movies.deepSampleMovie(item, settings, { ai });
        else if (item.tab === 'tv') updated = await Tv.deepSampleTv(item, settings, { ai });
        else if (item.tab === 'anime') updated = await Anime.deepSampleAnime(item, settings, { ai });
        else if (item.tab === 'music') updated = await Music.deepSampleMusic(item, settings, { ai });
        else if (item.tab === 'comics') updated = await comicScanner.deepSample(item, settings, { ai });
        scanStore.set(updated.id, updated);
        return sendJson(res, 200, { item: updated });
      }

      if (req.method === 'POST' && pathname === '/api/apply') {
        const body = await readJsonBody(req);
        const settings = config.get();
        const tab = body.tab || 'movies';
        let items = [];
        if (Array.isArray(body.itemIds)) {
          items = body.itemIds.map(id => scanStore.get(id)).filter(Boolean);
        } else if (Array.isArray(body.items)) {
          items = body.items;
        }
        // Only apply Green or explicitly approved items
        const ready = items.filter(it => it.confidence === 'green' || it.approved);
        const result = applyRenamePlan(ready, settings, cache, tab, body.stopRoot || mediaRoot);

        // Post-rename metadata writes (ComicInfo.xml / audio tags)
        for (const op of result.operations) {
          const orig = ready.find(i => i.srcPath === op.srcPath);
          const cand = orig && orig.candidates && orig.candidates[orig.pickedIndex || 0];
          if (tab === 'comics' && cand) {
            await comicScanner.writeComicInfoIfEnabled(op.destPath, cand, settings);
          } else if (tab === 'music' && cand && settings.writeAudioTags) {
            await writeAudioTags(op.destPath, {
              artist: cand.artist,
              album: cand.album,
              title: cand.title,
              date: cand.year
            });
          }
        }
        const plex = await refreshPlexLibrary(settings, tab, fetchFn);
        return sendJson(res, 200, { ...result, plex });
      }

      if (req.method === 'GET' && pathname === '/api/undo') {
        return sendJson(res, 200, { batches: cache.listUndoBatches(50) });
      }

      if (req.method === 'POST' && pathname.startsWith('/api/undo/')) {
        const batchId = decodeURIComponent(pathname.slice('/api/undo/'.length));
        const resUndo = undoBatch(batchId, cache);
        return sendJson(res, 200, resUndo);
      }

      if (req.method === 'POST' && pathname === '/api/cbr/scan') {
        const body = await readJsonBody(req);
        const folderPath = body.path || path.join(mediaRoot, 'Comics');
        if (!fs.existsSync(folderPath)) return sendJson(res, 400, { error: 'Folder not found: ' + folderPath });
        const files = scanCbrFolder(folderPath);
        return sendJson(res, 200, { path: folderPath, count: files.length, files });
      }

      if (req.method === 'POST' && pathname === '/api/cbr/convert') {
        const body = await readJsonBody(req);
        const settings = config.get();
        const files = Array.isArray(body.files) ? body.files : [];
        const backupMode = body.backupMode || settings.cbrBackupMode || 'delete';
        const backupDir = body.backupDir || settings.cbrBackupDir || '/media/_CBR_Backup';
        const jobId = 'cbr-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');
        const job = { id: jobId, status: 'running', done: 0, total: files.length, lastFile: '', result: null };
        cbrJobs.set(jobId, job);

        if (body.sync) {
          const result = await convertCbrBatch(files, { backupMode, backupDir }, p => {
            job.done = p.done; job.lastFile = p.lastFile;
          });
          job.status = 'done';
          job.result = result;
          return sendJson(res, 200, job);
        }

        convertCbrBatch(files, { backupMode, backupDir }, p => {
          job.done = p.done; job.lastFile = p.lastFile;
        }).then(result => {
          job.status = 'done'; job.result = result;
        }).catch(err => {
          job.status = 'error'; job.error = err.message;
        });
        return sendJson(res, 202, job);
      }

      if (req.method === 'GET' && pathname.startsWith('/api/cbr/job/')) {
        const id = decodeURIComponent(pathname.slice('/api/cbr/job/'.length));
        const job = cbrJobs.get(id);
        if (!job) return sendJson(res, 404, { error: 'Job not found' });
        return sendJson(res, 200, job);
      }

      if (req.method === 'POST' && pathname === '/api/duplicates/scan') {
        const body = await readJsonBody(req);
        const tab = body.tab || 'movies';
        const folderPath = body.path || mediaRoot;
        if (!fs.existsSync(folderPath)) return sendJson(res, 400, { error: 'Folder not found: ' + folderPath });
        const groups = await scanDuplicates(tab, folderPath);
        return sendJson(res, 200, { tab, path: folderPath, count: groups.length, groups });
      }

      if (req.method === 'POST' && pathname === '/api/duplicates/delete') {
        const body = await readJsonBody(req);
        const targets = Array.isArray(body.paths) ? body.paths : [];
        const deleted = [];
        const errors = [];
        for (const p of targets) {
          try {
            if (fs.existsSync(p) && fs.statSync(p).isFile()) {
              fs.unlinkSync(p);
              deleted.push(p);
            }
          } catch (err) {
            errors.push({ path: p, error: err.message });
          }
        }
        return sendJson(res, 200, { deleted, errors });
      }

      if (req.method === 'GET' && pathname === '/api/artwork') {
        const target = u.searchParams.get('path') || '';
        if (!target || !fs.existsSync(target)) { res.writeHead(404); res.end('Not Found'); return; }
        if (/\.(cbz|cbr)$/i.test(target) && typeof Archive.extractCover === 'function') {
          try {
            const cov = await Archive.extractCover(target);
            if (cov && cov.buffer) {
              res.writeHead(200, { 'Content-Type': cov.mimeType || 'image/jpeg', 'Content-Length': cov.buffer.length });
              res.end(cov.buffer);
              return;
            }
          } catch {}
        }
        const ext = path.extname(target).toLowerCase();
        if (MIME[ext] && MIME[ext].startsWith('image/')) {
          const data = fs.readFileSync(target);
          res.writeHead(200, { 'Content-Type': MIME[ext], 'Content-Length': data.length });
          res.end(data);
          return;
        }
        res.writeHead(404);
        res.end('No artwork');
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      sendJson(res, 500, { error: err.message || 'Internal Server Error' });
    }
  });

  return {
    server,
    config,
    cache,
    gpuQueue,
    ai,
    scanStore,
    close() {
      cache.close();
      return new Promise(resolve => server.close(resolve));
    }
  };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 8788);
  const HOST = process.env.HOST || '0.0.0.0';
  const app = createApp();
  app.server.listen(PORT, HOST, () => {
    console.log(`[Media Suite v1.0.1] Listening on http://${HOST}:${PORT}`);
  });
}

module.exports = { createApp };
