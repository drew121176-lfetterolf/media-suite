'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { ConfigStore, deepMerge } = require('./core/config');
const { testService, SERVICES } = require('./core/key-test');
const { tokensFor, previewTemplate, TABS } = require('./core/template-preview');
const { resolveInside, createFolder } = require('./core/safe-path');
const { GcdImporter, IMPORT_RX } = require('./core/gcd-import');
const { DockerControl, parseAllowlist } = require('./core/docker-control');
const { LearnedRules, manualCandidate } = require('./core/learned-rules');
const VERSION = require('../package.json').version;
const { SuiteCache } = require('./core/cache');
const { GpuQueue, AiClient, checkConnectivity } = require('./core/ai-queue');
const { applyRenamePlan, undoBatch, refreshPlexLibrary } = require('./core/file-ops');
const { scanCbrFolder, convertCbrBatch } = require('./core/cbr-converter');
const { scanDuplicates } = require('./core/duplicates');
const { writeAudioTags } = require('./core/media-probe');

const Movies = require('./tabs/movies');
const Tv = require('./tabs/tv');
const Anime = require('./tabs/anime');
const AnimeMovies = require('./tabs/anime-movies');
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
  if (item.tab === 'animeMovies') return AnimeMovies.buildAnimeMovieDest(candidate, item.parsed, item.probe || {}, settings);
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
  const rules = new LearnedRules(cache.db);
  const gpuQueue = new GpuQueue();
  const ai = new AiClient(gpuQueue, fetchFn);
  const comicScanner = new ComicScanner(configDir, { gcdDbPath: config.get().gcdDbPath, fetchFn, paceMs: opts.comicPaceMs });
  const gcdImport = new GcdImporter({ configDir, mediaRoot, config, scanner: comicScanner });
  const docker = new DockerControl({ getSettings: () => config.get(), fetchFn, ...(opts.docker || {}) });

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
        return sendJson(res, 200, { ok: true, version: VERSION, mediaRoot, configDir });
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        const settings = config.get();
        const conn = opts.skipConnectivity ? { ollama: { ok: false, url: settings.ollamaUrl, model: settings.ollamaModel }, whisper: { ok: false, url: settings.whisperUrl } } : await checkConnectivity(settings, fetchFn);
        return sendJson(res, 200, {
          version: VERSION,
          docker: docker.status(),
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
        // The active GCD path is only changed by the importer.
        delete body.gcdDbPath; delete body.gcdImportDir;
        if (body.dockerAutoStart && body.dockerAutoStart.containers !== undefined) {
          const raw = String(body.dockerAutoStart.containers).split(',').map(x => x.trim()).filter(Boolean);
          const list = parseAllowlist(raw);
          if (list.length !== new Set(raw).size) return sendJson(res, 400, { error: 'Container names may only contain letters, numbers, dots, dashes, and underscores.' });
          body.dockerAutoStart.containers = list.join(', ');
        }
        const updated = config.update(body);
        return sendJson(res, 200, updated);
      }

      if (req.method === 'POST' && pathname === '/api/test-key') {
        const body = await readJsonBody(req);
        const merged = deepMerge(config.get(), body.settings || {});
        if (body.service === 'all') {
          const results = await Promise.all(Object.keys(SERVICES).map(s => testService(s, merged, fetchFn)));
          return sendJson(res, 200, { results });
        }
        if (!Object.prototype.hasOwnProperty.call(SERVICES, body.service)) return sendJson(res, 400, { error: 'Unknown service' });
        return sendJson(res, 200, await testService(body.service, merged, fetchFn));
      }

      if (req.method === 'GET' && pathname === '/api/templates/tokens') {
        const tab = u.searchParams.get('tab');
        if (tab && !TABS.includes(tab)) return sendJson(res, 400, { error: 'Unknown tab' });
        if (tab) return sendJson(res, 200, { tab, tokens: tokensFor(tab) });
        return sendJson(res, 200, { tabs: Object.fromEntries(TABS.map(t => [t, tokensFor(t)])) });
      }

      if (req.method === 'POST' && pathname === '/api/templates/preview') {
        const body = await readJsonBody(req);
        if (!TABS.includes(body.tab)) return sendJson(res, 400, { error: 'Unknown tab' });
        return sendJson(res, 200, previewTemplate(body.tab, body.template, body.destination));
      }

      if (req.method === 'GET' && pathname === '/api/browse') {
        const reqPath = u.searchParams.get('path') || mediaRoot;
        const resolved = resolveInside(mediaRoot, reqPath);
        if (!fs.existsSync(resolved)) return sendJson(res, 404, { error: 'Path not found' });
        const withFiles = u.searchParams.get('files') === 'gcd';
        const dirs = [], files = [];
        try {
          for (const e of fs.readdirSync(resolved, { withFileTypes: true })) {
            if (e.name.startsWith('.')) continue;
            const p = path.join(resolved, e.name);
            if (e.isDirectory()) dirs.push({ name: e.name, path: p });
            else if (withFiles && e.isFile() && IMPORT_RX.test(e.name)) {
              let size = 0; try { size = fs.statSync(p).size; } catch {}
              files.push({ name: e.name, path: p, size });
            }
          }
        } catch {}
        dirs.sort((a, b) => a.name.localeCompare(b.name));
        files.sort((a, b) => a.name.localeCompare(b.name));
        const root = path.resolve(mediaRoot);
        return sendJson(res, 200, { path: resolved, root, parent: resolved === root ? root : path.dirname(resolved), atRoot: resolved === root, dirs, files });
      }

      if (req.method === 'POST' && pathname === '/api/browse/mkdir') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { path: createFolder(mediaRoot, body.path, body.name) });
      }

      if (req.method === 'GET' && pathname === '/api/gcd/import') {
        const last = config.get().gcdImportDir;
        let startDir = path.resolve(mediaRoot);
        try { if (last && fs.existsSync(resolveInside(mediaRoot, last))) startDir = last; } catch {}
        return sendJson(res, 200, { job: gcdImport.status(), current: comicScanner.getGcdStats(), startDir });
      }
      if (req.method === 'POST' && pathname === '/api/gcd/import/check') {
        const body = await readJsonBody(req);
        return sendJson(res, 202, { job: gcdImport.prepare(body.path) });
      }
      if (req.method === 'POST' && pathname === '/api/gcd/import/replace') {
        const body = await readJsonBody(req);
        return sendJson(res, 202, { job: gcdImport.replace(body.id) });
      }
      if (req.method === 'POST' && pathname === '/api/gcd/import/cancel') {
        gcdImport.cancel();
        return sendJson(res, 200, { job: gcdImport.status() });
      }

      if (req.method === 'POST' && pathname === '/api/docker/start') {
        const body = await readJsonBody(req);
        const map = docker.mapping();
        const name = body.container !== undefined ? body.container : (Object.prototype.hasOwnProperty.call(map, body.service) ? map[body.service] : '');
        if (!docker.allowlist().includes(name)) return sendJson(res, 403, { error: 'That container is not on the allowed list.' });
        const st = docker.status();
        if (!st.available) return sendJson(res, 503, { error: st.message });
        docker.start(name).catch(() => {});
        return sendJson(res, 202, { container: name, state: 'starting' });
      }

      if (req.method === 'POST' && pathname === '/api/scan') {
        const body = await readJsonBody(req);
        const tab = body.tab || 'movies';
        const folderPath = body.path || mediaRoot;
        const useAi = !!body.useAi;
        const settings = config.get();
        if (!fs.existsSync(folderPath)) return sendJson(res, 400, { error: 'Folder not found: ' + folderPath });

        let items = [];
        const learned = settings.learnMatches === false ? null : (t, p, f) => rules.find(t, p, f);
        if (tab === 'movies') items = await Movies.scanMovies(folderPath, settings, { cache, ai, fetchFn, useAi, learned });
        else if (tab === 'tv') items = await Tv.scanTv(folderPath, settings, { cache, ai, fetchFn, useAi, learned });
        else if (tab === 'anime') items = await Anime.scanAnime(folderPath, settings, { cache, ai, fetchFn, useAi, learned });
        else if (tab === 'animeMovies') items = await AnimeMovies.scanAnimeMovies(folderPath, settings, { cache, ai, fetchFn, useAi, learned });
        else if (tab === 'music') items = await Music.scanMusic(folderPath, settings, { cache, ai, fetchFn, learned });
        else if (tab === 'comics') items = await comicScanner.scan(folderPath, settings, { cache, ai, useAi, learned });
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
        const rule = settings.learnMatches === false ? null : rules.learn(item, candidate);
        return sendJson(res, 200, { item, rule });
      }

      if (req.method === 'POST' && pathname === '/api/manual-edit') {
        const body = await readJsonBody(req);
        const item = scanStore.get(body.itemId);
        if (!item) return sendJson(res, 404, { error: 'Item not found in current scan' });
        const settings = config.get();
        let candidate;
        try { candidate = manualCandidate(item, body.fields || {}); } catch (e) { return sendJson(res, 400, { error: e.message }); }
        item.candidates = [candidate, ...item.candidates].slice(0, 5);
        Object.assign(item, { pickedIndex: 0, destPath: recalcDest(item, candidate, settings), confidence: 'green', approved: true, manualOverride: true, ollamaReason: 'Edited by hand: ' + candidate.label });
        const rule = settings.learnMatches === false ? null : rules.learn(item, candidate);
        return sendJson(res, 200, { item, rule });
      }

      if (req.method === 'GET' && pathname === '/api/learned') return sendJson(res, 200, { rules: rules.list() });
      if (req.method === 'POST' && pathname === '/api/learned/delete') {
        const body = await readJsonBody(req);
        if (!rules.remove(body.id)) return sendJson(res, 404, { error: 'Rule not found' });
        return sendJson(res, 200, { rules: rules.list() });
      }
      if (req.method === 'POST' && pathname === '/api/learned/clear') {
        rules.clear();
        return sendJson(res, 200, { rules: [] });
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
        else if (item.tab === 'animeMovies') updated = await AnimeMovies.deepSampleAnimeMovie(item, settings, { ai });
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
      sendJson(res, err.status || 500, { error: err.message || 'Internal Server Error' });
    }
  });

  return {
    server,
    config,
    cache,
    gpuQueue,
    ai,
    scanStore,
    comicScanner,
    gcdImport,
    docker,
    close() {
      comicScanner.closeGcd();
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
    console.log(`[Media Suite v${VERSION}] Listening on http://${HOST}:${PORT}`);
    app.docker.onStartup().catch(e => console.log('[docker] ' + e.message));
  });
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), 8000).unref();
    app.docker.onShutdown().catch(() => {}).finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { createApp };
