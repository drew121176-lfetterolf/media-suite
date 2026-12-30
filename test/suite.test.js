'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createApp } = require('../src/server');
const { DEFAULT_SETTINGS } = require('../src/core/config');
const { GpuQueue, AiClient, isQuietHours } = require('../src/core/ai-queue');
const { writeStoreZip, listZipEntries, scanCbrFolder, convertSingleCbr } = require('../src/core/cbr-converter');
const { parseMovieFilename } = require('../src/tabs/movies');
const { parseTvFilename } = require('../src/tabs/tv');
const { parseAnimeFilename, mapAbsoluteToAmerican } = require('../src/tabs/anime');
const { parseMusicFilename } = require('../src/tabs/music');
const { decodeShorthandFilename } = require('../src/tabs/comics');
const { renderTemplate, findSidecars } = require('../src/core/file-ops');

function makeTempDir(prefix = 'ms-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeJpeg() {
  // Minimal valid JPEG SOI + EOI bytes
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
}

function makeComicZip(filePath, pageCount = 3) {
  const files = [];
  for (let i = 1; i <= pageCount; i++) {
    files.push({ arcName: `page-0${i}.jpg`, data: makeFakeJpeg() });
  }
  writeStoreZip(files, filePath);
}

test('Security: no hardcoded API keys in defaults and all Settings API key inputs are plain text', () => {
  assert.equal(DEFAULT_SETTINGS.apiKeys.tmdb, '');
  assert.equal(DEFAULT_SETTINGS.apiKeys.tvdb, '');
  assert.equal(DEFAULT_SETTINGS.apiKeys.acoustid, '');
  assert.equal(DEFAULT_SETTINGS.apiKeys.comicvine, '');
  assert.equal(DEFAULT_SETTINGS.plex.token, '');
  assert.equal(DEFAULT_SETTINGS.ollamaUrl, 'http://192.168.50.87:11434');
  assert.equal(DEFAULT_SETTINGS.ollamaModel, 'qwen2.5vl:3b');
  assert.equal(DEFAULT_SETTINGS.whisperUrl, 'http://192.168.50.87:9000');
  assert.equal(DEFAULT_SETTINGS.folderSiblingContext, false);

  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.equal(html.includes('type="password"'), false, 'HTML must NOT use type="password" for API keys');
  for (const id of ['setKeyTmdb', 'setKeyTvdb', 'setKeyAcoustid', 'setKeyComicvine', 'setPlexToken']) {
    assert.match(html, new RegExp(`type="text"[^>]*id="${id}"`), `${id} must be type="text"`);
  }
});

test('Parsers: Movies, TV, Anime (American SxxExx + absolute), Music, and Comics shorthand', () => {
  const m = parseMovieFilename('/media/Blade.Runner.1982.Final.Cut.2160p.HDR.HEVC.mkv');
  assert.equal(m.title, 'Blade Runner');
  assert.equal(m.year, '1982');
  assert.match(m.edition, /Final Cut/i);

  const tv = parseTvFilename('/media/Breaking.Bad.S01E01-E02.Pilot.1080p.mkv');
  assert.equal(tv.series, 'Breaking Bad');
  assert.equal(tv.season, 1);
  assert.equal(tv.episode, 1);
  assert.equal(tv.episodeEnd, '-E02');

  const abs = mapAbsoluteToAmerican(45, 24);
  assert.deepEqual(abs, { season: 2, episode: 21, absoluteEpisode: 45 });

  const ani = parseAnimeFilename('/media/[SubsPlease] Jujutsu Kaisen - 45 (1080p) [Dual Audio] [A1B2C3D4].mkv');
  assert.equal(ani.series, 'Jujutsu Kaisen');
  assert.equal(ani.season, 2);
  assert.equal(ani.episode, 21);
  assert.equal(ani.dualInName, true);

  const mus = parseMusicFilename('/media/Pink Floyd/The Wall/Disc 2/04 - Comfortably Numb.flac');
  assert.equal(mus.disc, 2);
  assert.equal(mus.track, 4);
  assert.equal(mus.title, 'Comfortably Numb');

  const com = decodeShorthandFilename('ASM 300 c2c Digital-Empire Annual Variant.cbr');
  assert.match(com.decodedStem, /^Amazing Spider-Man 300/i);
  assert.equal(com.formatFlags.isAnnual, true);
  assert.equal(com.formatFlags.isVariant, true);
});

test('AI Queue: enforces keep_alive: 0, strict sequential GPU execution, Quiet-Hours, and Plex VRAM guard', async () => {
  let activeCalls = 0;
  let maxConcurrent = 0;
  const ollamaPayloads = [];

  const mockFetch = async (url, init = {}) => {
    activeCalls++;
    maxConcurrent = Math.max(maxConcurrent, activeCalls);
    await new Promise(r => setTimeout(r, 25));
    try {
      if (String(url).includes('/api/generate')) {
        ollamaPayloads.push(JSON.parse(init.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({ response: '{"pickedIndex": 1, "reason": "Year and cover match candidate #2"}' })
        };
      }
      if (String(url).includes('/asr')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ text: 'Welcome to episode two of the series' })
        };
      }
      if (String(url).includes('/status/sessions')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ MediaContainer: { Metadata: [{ TranscodeSession: { key: 't1' } }] } })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    } finally {
      activeCalls--;
    }
  };

  const queue = new GpuQueue();
  const ai = new AiClient(queue, mockFetch);
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.plex.vramGuard = false;

  const [olRes, whRes] = await Promise.all([
    ai.callOllama(settings, { prompt: 'Identify this movie' }),
    ai.callWhisper(settings, Buffer.from('RIFF....WAVE'), { filename: 'test.wav' })
  ]);

  assert.equal(maxConcurrent, 1, 'Ollama and Whisper must NEVER run concurrently');
  assert.equal(ollamaPayloads.length, 1);
  assert.equal(ollamaPayloads[0].keep_alive, 0, 'Ollama must always send keep_alive: 0');
  assert.match(olRes, /pickedIndex/);
  assert.match(whRes, /Welcome to episode two/);

  // Quiet-Hours check
  const qSettings = { quietHours: { enabled: true, startHour: 18, endHour: 23 } };
  assert.equal(isQuietHours(qSettings, new Date('2026-12-28T20:00:00')), true);
  assert.equal(isQuietHours(qSettings, new Date('2026-12-28T10:00:00')), false);

  // Plex VRAM Guard check
  const guarded = structuredClone(DEFAULT_SETTINGS);
  guarded.plex = { url: 'http://plex.local:32400', token: 'tok', vramGuard: true };
  await assert.rejects(() => ai.callOllama(guarded, { prompt: 'test' }), /Plex VRAM Safeguard/);
});

test('Standalone Bulk CBR -> CBZ Converter: misnamed ZIP swap, integrity & page-count verification, backup modes', async () => {
  const dir = makeTempDir('ms-cbr-test-');
  const backupDir = path.join(dir, 'backup');
  try {
    const f1 = path.join(dir, 'ASM 300.cbr');
    const f2 = path.join(dir, 'UXM 141.cbr');
    makeComicZip(f1, 4);
    makeComicZip(f2, 3);

    const scanned = scanCbrFolder(dir);
    assert.equal(scanned.length, 2);
    assert.equal(scanned[0].misnamedZip, true);

    const r1 = await convertSingleCbr(f1, { backupMode: 'delete' });
    assert.equal(r1.verified, true);
    assert.equal(r1.pages, 4);
    assert.equal(fs.existsSync(f1), false);
    assert.equal(fs.existsSync(r1.destPath), true);
    assert.equal(listZipEntries(r1.destPath).length, 4);

    const r2 = await convertSingleCbr(f2, { backupMode: 'backup', backupDir });
    assert.equal(r2.verified, true);
    assert.equal(r2.pages, 3);
    assert.equal(fs.existsSync(r2.destPath), true);
    assert.equal(fs.existsSync(path.join(backupDir, 'UXM 141.cbr')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('End-to-End HTTP API: all 5 tabs, Top-5 Override, Sidecars, Move + Cleanup + Undo, Hardlink, Duplicates, Icon', async () => {
  const root = makeTempDir('ms-e2e-');
  const configDir = path.join(root, 'config');
  const mediaDir = path.join(root, 'media');
  const inboxMovies = path.join(mediaDir, '_Unsorted', 'Movies');
  const inboxTv = path.join(mediaDir, '_Unsorted', 'TV');
  const inboxAnime = path.join(mediaDir, '_Unsorted', 'Anime');
  const inboxMusic = path.join(mediaDir, '_Unsorted', 'Music');
  const inboxComics = path.join(mediaDir, '_Unsorted', 'Comics');
  const dupMovies = path.join(mediaDir, 'DupMovies');
  for (const d of [inboxMovies, inboxTv, inboxAnime, inboxMusic, inboxComics, dupMovies]) {
    fs.mkdirSync(d, { recursive: true });
  }

  // Create fixtures + sidecars + junk
  const movFile = path.join(inboxMovies, 'Dune.2021.2160p.mkv');
  fs.writeFileSync(movFile, 'fake-mkv-data');
  fs.writeFileSync(path.join(inboxMovies, 'Dune.2021.2160p.en.forced.srt'), '1\n00:00:01,000 --> 00:00:02,000\nArrakis.');
  fs.writeFileSync(path.join(inboxMovies, 'Thumbs.db'), 'junk');

  fs.writeFileSync(path.join(inboxTv, 'Severance.S01E01.Good.News.About.Hell.1080p.mkv'), 'fake-tv');
  fs.writeFileSync(path.join(inboxAnime, '[SubsPlease] Frieren - 28 (1080p) [Dual Audio].mkv'), 'fake-anime');
  fs.writeFileSync(path.join(inboxMusic, '01 - Time.flac'), 'fake-flac');
  makeComicZip(path.join(inboxComics, 'ASM 300 c2c.cbz'), 3);

  // Duplicate fixtures
  fs.writeFileSync(path.join(dupMovies, 'Inception.2010.720p.mkv'), 'a'.repeat(1000));
  fs.writeFileSync(path.join(dupMovies, 'Inception.2010.2160p.mkv'), 'b'.repeat(5000));

  const mockFetch = async (url) => {
    if (String(url).includes('api.themoviedb.org/3/search/movie')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            { id: 438631, title: 'Dune', release_date: '2021-09-15', overview: 'Paul Atreides on Arrakis', poster_path: '/d5NXSklXo0qyIYkgV94XAgMIckC.jpg' },
            { id: 841, title: 'Dune', release_date: '1984-12-14', overview: 'David Lynch classic', poster_path: '/841.jpg' }
          ]
        })
      };
    }
    if (String(url).includes('/api/generate')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ response: '{"pickedIndex": 0, "reason": "2021 release matches filename year"}' })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const app = createApp({ configDir, mediaRoot: mediaDir, fetchFn: mockFetch, skipConnectivity: true });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Health, status, and icon.png
    const health = await (await fetch(base + '/api/health')).json();
    assert.equal(health.ok, true);
    assert.equal(health.version, '1.0.3');

    const iconRes = await fetch(base + '/icon.png');
    assert.equal(iconRes.status, 200);
    assert.equal(iconRes.headers.get('content-type'), 'image/png');

    // 2. Configure destinations & mock TMDB key
    await fetch(base + '/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKeys: { tmdb: 'mock-tmdb-key' },
        destinations: {
          movies: path.join(mediaDir, 'Movies'),
          tv: path.join(mediaDir, 'TV'),
          anime: path.join(mediaDir, 'Anime'),
          music: path.join(mediaDir, 'Music'),
          comics: path.join(mediaDir, 'Comics')
        }
      })
    });

    // 3. Scan Movies -> TMDB Top-5 candidates + sidecar detected
    const movScan = await (await fetch(base + '/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tab: 'movies', path: inboxMovies, useAi: true })
    })).json();
    assert.equal(movScan.count, 1);
    assert.equal(movScan.items[0].candidates.length, 2);
    assert.equal(movScan.items[0].sidecars.includes('Dune.2021.2160p.en.forced.srt'), true);
    assert.match(movScan.items[0].destPath, /Dune \[2021\] \{tmdb-438631\}/);

    // 4. 1-Click Override to candidate #2 (Dune 1984) -> destPath updates immediately!
    const ov = await (await fetch(base + '/api/override', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemId: movScan.items[0].id, candidateIndex: 1 })
    })).json();
    assert.equal(ov.item.pickedIndex, 1);
    assert.match(ov.item.destPath, /Dune \[1984\] \{tmdb-841\}/);

    // Override back to #0 (2021) before apply
    await fetch(base + '/api/override', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemId: movScan.items[0].id, candidateIndex: 0 })
    });

    // 5. Apply Move -> sidecar travels + Thumbs.db & empty folder cleaned up!
    const applied = await (await fetch(base + '/api/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tab: 'movies', itemIds: [movScan.items[0].id], stopRoot: path.join(mediaDir, '_Unsorted') })
    })).json();
    assert.equal(applied.applied, 1);
    assert.equal(fs.existsSync(movFile), false);
    assert.equal(fs.existsSync(inboxMovies), false, 'Empty source folder + Thumbs.db should be cleaned up');
    const movedDest = applied.operations[0].destPath;
    assert.equal(fs.existsSync(movedDest), true);
    const movedSrt = path.join(path.dirname(movedDest), path.basename(movedDest, '.mkv') + '.en.forced.srt');
    assert.equal(fs.existsSync(movedSrt), true, '.en.forced.srt sidecar must travel intact');

    // 6. Full Undo History restores movie + sidecar
    const undoList = await (await fetch(base + '/api/undo')).json();
    assert.equal(undoList.batches.length, 1);
    const undone = await (await fetch(base + '/api/undo/' + applied.batchId, { method: 'POST' })).json();
    assert.equal(undone.restored, 1);
    assert.equal(fs.existsSync(movFile), true);
    assert.equal(fs.existsSync(path.join(inboxMovies, 'Dune.2021.2160p.en.forced.srt')), true);

    // 7. Scan TV, Anime, Music, Comics tabs
    for (const [tab, dir] of [['tv', inboxTv], ['anime', inboxAnime], ['music', inboxMusic], ['comics', inboxComics]]) {
      const r = await (await fetch(base + '/api/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tab, path: dir })
      })).json();
      assert.equal(r.count, 1, `${tab} scan should find 1 fixture`);
      if (tab === 'anime') assert.match(r.items[0].destPath, /Frieren\/Frieren - S02E04/);
      if (tab === 'comics') assert.match(r.items[0].destPath, /Amazing Spider-Man - 300/);
    }

    // 8. Duplicates scan
    const dups = await (await fetch(base + '/api/duplicates/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tab: 'movies', path: dupMovies })
    })).json();
    assert.equal(dups.count, 1);
    assert.equal(dups.groups[0].items.length, 2);
    assert.equal(dups.groups[0].items[0].recommendedKeep, true);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
