'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const { createApp } = require('../src/server');
const { DEFAULT_SETTINGS, ConfigStore } = require('../src/core/config');
const { mapPath, reverseMapPath, DEFAULT_PATH_MAPPINGS } = require('../src/core/path-map');
const { compareQuality, scoreVideo, scoreMusic, detectSourceFromText } = require('../src/core/quality');
const { safeMoveFile, applyRenamePlan, undoBatch, renderTemplate, buildAudioLangTag, buildVideoTag } = require('../src/core/file-ops');
const { listVideoLibraryFolders, LocationMemory, suggestLibraryFolder, resolveDestination } = require('../src/core/destinations');
const { BackupManager } = require('../src/core/backup');
const { MetronClient } = require('../src/comics/metron');
const { buildMetronInfoXml, writeMetronInfoToCbz } = require('../src/comics/metroninfo-writer');
const { searchGrayvenOnline } = require('../src/comics/grayven');
const { writeStoreZip } = require('../src/core/cbr-converter');
const Movies = require('../src/tabs/movies');
const Tv = require('../src/tabs/tv');
const Anime = require('../src/tabs/anime');
const AnimeMovies = require('../src/tabs/anime-movies');
const Music = require('../src/tabs/music');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ms103-'));
const fixedNow = new Date(2026, 11, 29, 21, 45, 0);

// 1. Naming templates unit tests (FileBot defaults + approved extras, NO season folders, NO 10-bit, NO subs)
test('v1.0.3: naming templates produce exact FileBot outputs for every tab (no season folders, no 10-bit, no subs)', () => {
  const s = structuredClone(DEFAULT_SETTINGS);

  // TV single episode
  const tvDest = Tv.buildTvDest(
    { series: 'Severance', year: '2022', season: 2, episode: 7, epTitle: 'Chikhai Bardo', sourceTag: 'WEB-DL' },
    { series: 'Severance', season: 2, episode: 7, episodeEnd: '', epTitle: 'Chikhai Bardo', ext: 'mkv' },
    { vf: '1080p', vc: 'x264', hdr: '', audioFormat: 'DDP 5.1', audioLangs: ['EN'] },
    s,
    { now: fixedNow }
  );
  assert.equal(
    tvDest,
    '/media/Video Editing/Needs To Be Edited/_TV/Severance/Severance - S02E07 - Chikhai Bardo [EN] [1080p WEB-DL x264 DDP 5.1] [2026-12-29 21-45].mkv'
  );
  assert.ok(!tvDest.includes('Season '), 'TV must NOT have season folders');

  // TV multi-episode (S01E01-E02)
  const tvMulti = Tv.buildTvDest(
    { series: 'The Bear', year: '2022', season: 1, episode: 1, episodeEnd: '-E02', epTitle: 'System', sourceTag: 'WEB-DL' },
    { series: 'The Bear', season: 1, episode: 1, episodeEnd: '-E02', epTitle: 'System', ext: 'mkv' },
    { vf: '1080p', vc: 'x265', hdr: 'Dolby Vision', audioFormat: 'DDP 5.1', audioLangs: ['EN'] },
    s,
    { now: fixedNow }
  );
  assert.equal(
    tvMulti,
    '/media/Video Editing/Needs To Be Edited/_TV/The Bear/The Bear - S01E01-E02 - System [EN] [1080p WEB-DL x265 DV DDP 5.1] [2026-12-29 21-45].mkv'
  );

  // Anime TV (stages in _TV, no season folders, [EN, JA], no sub tag, no 10bit)
  const animeDest = Anime.buildAnimeDest(
    { series: 'Demon Slayer', year: '2019', season: 1, episode: 1, epTitle: 'Cruelty', sourceTag: 'BluRay' },
    { series: 'Demon Slayer', season: 1, episode: 1, episodeEnd: '', epTitle: 'Cruelty', ext: 'mkv' },
    { vf: '1080p', vc: 'x265', hdr: '', audioFormat: 'DDP 5.1', audioLangs: ['EN', 'JA'], subLangs: ['EN'] },
    s,
    { now: fixedNow }
  );
  assert.equal(
    animeDest,
    '/media/Video Editing/Needs To Be Edited/_TV/Demon Slayer/Demon Slayer - S01E01 - Cruelty [EN, JA] [1080p BluRay x265 DDP 5.1] [2026-12-29 21-45].mkv'
  );
  assert.ok(!animeDest.includes('Subs') && !animeDest.includes('10bit') && !animeDest.includes('Season '));

  // Movie (tmdb-ID on folder ONLY, edition on file, Dolby Vision -> DV)
  const movDest = Movies.buildMovieDest(
    { id: '27205', tmdbId: '27205', source: 'TMDB', title: 'Inception', year: '2010', edition: 'Extended', sourceTag: 'BluRay' },
    { title: 'Inception', year: '2010', edition: 'Extended', ext: 'mkv' },
    { vf: '2160p', vc: 'x265', hdr: 'Dolby Vision', audioFormat: 'TrueHD Atmos', audioLangs: ['EN'] },
    s,
    { now: fixedNow }
  );
  assert.equal(
    movDest,
    '/media/Video Editing/Needs To Be Edited/_Movie/Inception [2010] {tmdb-27205}/Inception [2010] {Extended} [EN] [2160p BluRay x265 DV TrueHD Atmos] [2026-12-29 21-45].mkv'
  );
  assert.ok(!path.basename(movDest).includes('tmdb-'), 'tmdb-ID must be on movie folder ONLY');

  // Anime Movie (stages in _Movie)
  const aniMovDest = AnimeMovies.buildAnimeMovieDest(
    { id: '129', tmdbId: '129', source: 'TMDB', title: 'Spirited Away', year: '2001', sourceTag: 'BluRay' },
    { title: 'Spirited Away', year: '2001', edition: '', ext: 'mkv' },
    { vf: '1080p', vc: 'x265', hdr: '', audioFormat: 'DTS-HD MA 5.1', audioLangs: ['EN', 'JA'] },
    s,
    { now: fixedNow }
  );
  assert.equal(
    aniMovDest,
    '/media/Video Editing/Needs To Be Edited/_Movie/Spirited Away [2001] {tmdb-129}/Spirited Away [2001] [EN, JA] [1080p BluRay x265 DTS-HD MA 5.1] [2026-12-29 21-45].mkv'
  );

  // Music ({artist}/{album}/{title} [{year}] [{khz}])
  const musDest = Music.buildMusicDest(
    { artist: 'Kendrick Lamar', album: 'GNX', year: '2024', title: 'squabble up', track: 2, disc: 0 },
    { ext: 'flac' },
    s,
    { sampleRateKhz: '44.1kHz' }
  );
  assert.equal(
    musDest,
    '/media/Video Editing/Needs To Be Edited/_Music/Kendrick Lamar/GNX/squabble up [2024] [44.1kHz].flac'
  );
});

// 2. Quality comparison unit tests
test('v1.0.3: quality comparison protects better video and music files', () => {
  const vHigh = { vf: '2160p', source: 'BluRay', vc: 'x265', hdr: 'DV', audioFormat: 'TrueHD Atmos', bitrate: 25000000 };
  const vMid = { vf: '1080p', source: 'WEB-DL', vc: 'x264', hdr: '', audioFormat: 'DDP 5.1', bitrate: 6000000 };
  const vLow = { vf: '720p', source: 'HDTV', vc: 'x264', hdr: '', audioFormat: 'AAC 2.0', bitrate: 2000000 };

  assert.equal(compareQuality(vHigh, vMid, 'video').decision, 'upgrade');
  assert.equal(compareQuality(vLow, vMid, 'video').decision, 'reject');
  assert.equal(compareQuality(vMid, vHigh, 'video').decision, 'reject');
  assert.ok(scoreVideo(vHigh).total > scoreVideo(vMid).total && scoreVideo(vMid).total > scoreVideo(vLow).total);

  const mFlac96 = { ext: 'flac', sampleRateKhz: 96, bitrate: 2800 };
  const mFlac44 = { ext: 'flac', sampleRateKhz: 44.1, bitrate: 1000 };
  const mMp3 = { ext: 'mp3', sampleRateKhz: 44.1, bitrate: 320 };
  assert.equal(compareQuality(mFlac96, mFlac44, 'music').decision, 'upgrade');
  assert.equal(compareQuality(mMp3, mFlac44, 'music').decision, 'reject');
  assert.ok(scoreMusic(mFlac96).total > scoreMusic(mFlac44).total && scoreMusic(mFlac44).total > scoreMusic(mMp3).total);
});

// 3. Path mapping unit tests
test('v1.0.3: path mapping maps Deluge /data, /data2, and custom rules accurately', () => {
  assert.equal(
    mapPath('/data2/Done/Severance.S02E07.mkv', DEFAULT_PATH_MAPPINGS),
    '/media/Video Editing/Needs To Be Edited/Done/Severance.S02E07.mkv'
  );
  assert.equal(
    mapPath('/data/incomplete/Movie.mkv', DEFAULT_PATH_MAPPINGS),
    '/mnt/user/DelugeVPN/incomplete/Movie.mkv'
  );
  assert.equal(
    mapPath('/data/incomplete/Movie.mkv', DEFAULT_PATH_MAPPINGS, { toContainer: true }),
    '/media/DelugeVPN/incomplete/Movie.mkv'
  );
  assert.equal(
    reverseMapPath('/media/Video Editing/Needs To Be Edited/Done/Show.mkv', DEFAULT_PATH_MAPPINGS),
    '/data2/Done/Show.mkv'
  );
  const custom = [{ from: '/custom-dl', to: '/media/CustomShare' }];
  assert.equal(mapPath('/custom-dl/a/b.mkv', custom), '/media/CustomShare/a/b.mkv');
});

// 4. Safe Move (copy -> verify size & checksum -> delete) + failure rollback + Quality Protection end-to-end
test('v1.0.3: safeMoveFile verifies size & SHA-256 checksum, rolls back on failure, and quality protection holds/recycles', () => {
  const root = tmp();
  try {
    const src = path.join(root, 'incoming.mkv');
    const dest = path.join(root, 'out', 'final.mkv');
    fs.writeFileSync(src, 'exact-video-bytes-1234567890');

    // Failure case 1: size mismatch keeps original and cleans temp
    assert.throws(() => safeMoveFile(src, dest, {
      copyFn: (_s, tmpD) => fs.writeFileSync(tmpD, 'truncated')
    }), /Size verification failed/);
    assert.ok(fs.existsSync(src), 'Source MUST stay intact on size mismatch');
    assert.ok(!fs.existsSync(dest), 'Dest MUST not exist on size mismatch');

    // Failure case 2: checksum mismatch keeps original and cleans temp
    assert.throws(() => safeMoveFile(src, dest, {
      copyFn: (_s, tmpD) => fs.writeFileSync(tmpD, 'XXXXX-video-bytes-1234567890')
    }), /Checksum verification failed/);
    assert.ok(fs.existsSync(src), 'Source MUST stay intact on checksum mismatch');
    assert.ok(!fs.existsSync(dest));

    // Success case: copy -> verify -> rename -> delete source
    const okRes = safeMoveFile(src, dest);
    assert.equal(okRes.changed, true);
    assert.equal(okRes.actualMode, 'move');
    assert.ok(!fs.existsSync(src));
    assert.equal(fs.readFileSync(dest, 'utf8'), 'exact-video-bytes-1234567890');

    // Quality Protection: lower-quality file goes to _Holding, higher-quality recycles existing to _Recycle
    const holdDir = path.join(root, '_Holding');
    const recycleDir = path.join(root, '_Recycle');
    const existing = path.join(root, 'lib', 'Movie [2024] [1080p BluRay x265 DDP 5.1].mkv');
    fs.mkdirSync(path.dirname(existing), { recursive: true });
    fs.writeFileSync(existing, 'existing-1080p-bluray');

    const lowerIn = path.join(root, 'dl', 'Movie.2024.720p.HDTV.x264.mkv');
    fs.mkdirSync(path.dirname(lowerIn), { recursive: true });
    fs.writeFileSync(lowerIn, 'lower-720p-hdtv');

    const qpSettings = {
      mode: 'move',
      qualityProtection: { enabled: true, holdingDir: holdDir, recycleDir }
    };
    const rReject = applyRenamePlan([{ srcPath: lowerIn, destPath: existing, probe: { vf: '720p', vc: 'x264' }, source: 'HDTV' }], qpSettings, null, 'movies', root);
    assert.equal(rReject.held.length, 1);
    assert.equal(fs.readFileSync(existing, 'utf8'), 'existing-1080p-bluray', 'Existing better file must NOT be overwritten');
    assert.ok(fs.existsSync(rReject.held[0].holdDest), 'Lower-quality file moved to holding folder');

    const higherIn = path.join(root, 'dl', 'Movie.2024.2160p.BluRay.x265.DV.TrueHD.Atmos.mkv');
    fs.writeFileSync(higherIn, 'upgrade-4k-dv-atmos');
    const rUpgrade = applyRenamePlan([{ srcPath: higherIn, destPath: existing, probe: { vf: '2160p', vc: 'x265', hdr: 'DV', audioFormat: 'TrueHD Atmos' }, source: 'BluRay' }], qpSettings, null, 'movies', root);
    assert.equal(rUpgrade.upgraded.length, 1);
    assert.equal(fs.readFileSync(existing, 'utf8'), 'upgrade-4k-dv-atmos');
    assert.equal(fs.readFileSync(rUpgrade.upgraded[0].recycledTo, 'utf8'), 'existing-1080p-bluray');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// 5. Destinations: Staging default, Library folders (ignoring Friends/Toni/Files to Edit), Location Memory, NEVER auto-suggest Lawrence TV
test('v1.0.3: destinations default to Staging, ignore excluded folders, remember locations, and never auto-suggest Lawrence TV', () => {
  const root = tmp();
  try {
    const videosRoot = path.join(root, 'Videos');
    for (const f of ['TV', 'Kids TV', 'Lawrence TV', 'Movies', 'DC Movies', 'Marvels Movies', 'Friends', 'Toni', 'Files to Edit']) {
      fs.mkdirSync(path.join(videosRoot, f), { recursive: true });
    }
    const folders = listVideoLibraryFolders(videosRoot).map(x => x.name);
    assert.ok(folders.includes('Lawrence TV'));
    assert.ok(folders.includes('DC Movies'));
    assert.ok(folders.includes('Marvels Movies'));
    assert.ok(!folders.includes('Friends') && !folders.includes('Toni') && !folders.includes('Files to Edit'));

    // Smart suggestions
    assert.equal(suggestLibraryFolder('movies', { title: 'The Dark Knight' }, videosRoot).folderName, 'DC Movies');
    assert.equal(suggestLibraryFolder('movies', { title: 'Avengers Endgame' }, videosRoot).folderName, 'Marvels Movies');
    assert.equal(suggestLibraryFolder('movies', { title: 'Toy Story', certification: 'G' }, videosRoot).folderName, 'Kids Movies');
    assert.equal(suggestLibraryFolder('tv', { series: 'Lawrence Personal Show' }, videosRoot).folderName, 'TV');
    // NEVER auto-suggest Lawrence TV even with a hint
    assert.notEqual(suggestLibraryFolder('tv', { series: 'Anything', rootFolderHint: '/media/Media/Videos/Lawrence TV' }, videosRoot).folderName, 'Lawrence TV');

    // Existing-location memory DOES route to Lawrence TV once a show lives there
    const mem = new LocationMemory(path.join(root, 'cfg'));
    fs.mkdirSync(path.join(videosRoot, 'Lawrence TV', 'My Personal Show'), { recursive: true });
    const libSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      libraryVideosRoot: videosRoot,
      outputMode: { ...DEFAULT_SETTINGS.outputMode, tv: 'library' }
    };
    const resolved = resolveDestination('tv', libSettings, { series: 'My Personal Show' }, mem);
    assert.equal(resolved.folderName, 'Lawrence TV');
    assert.equal(resolved.needsConfirm, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// 6. Settings Backup & Restore (API keys toggle, GCD excluded by default, prune keepDays vs Forever)
test('v1.0.3: backup and restore honors API keys toggle, excludes GCD db by default, and prunes by keepDays', () => {
  const root = tmp();
  try {
    const cfgDir = path.join(root, 'cfg');
    const bkpDir = path.join(root, 'backups');
    const configStore = new ConfigStore(cfgDir);
    configStore.update({
      apiKeys: { tmdb: 'secret-tmdb-key' },
      arr: { sonarr: { url: 'http://192.168.50.87:8989', apiKey: 'secret-sonarr-key' } },
      backup: { dir: bkpDir, keepDays: 7, includeApiKeys: true, includeGcdDb: false }
    });
    const mem = new LocationMemory(cfgDir);
    mem.remember('Severance', '/media/Media/Videos/Lawrence TV', 'tv');
    const bm = new BackupManager({ configStore, locationMemory: mem, version: '1.0.3' });

    // Backup WITH API keys
    const b1 = bm.backupNow({ now: new Date('2026-12-20T03:00:00Z') });
    assert.equal(b1.includeApiKeys, true);
    assert.equal(b1.includeGcdDb, false);
    const parsed1 = JSON.parse(fs.readFileSync(b1.filePath, 'utf8'));
    assert.equal(parsed1.settings.apiKeys.tmdb, 'secret-tmdb-key');
    assert.equal(parsed1.settings.arr.sonarr.apiKey, 'secret-sonarr-key');

    // Make b1 mtime 10 days old so pruning with keepDays=7 removes it
    const oldTime = new Date(Date.now() - 10 * 86400000);
    fs.utimesSync(b1.filePath, oldTime, oldTime);

    // Backup WITHOUT API keys + keepDays='forever' does NOT prune b1
    const b2 = bm.backupNow({ includeApiKeys: false, keepDays: 'forever', now: new Date('2026-12-29T03:00:00Z') });
    assert.equal(b2.pruned.length, 0);
    const parsed2 = JSON.parse(fs.readFileSync(b2.filePath, 'utf8'));
    assert.equal(parsed2.settings.apiKeys.tmdb, '');
    assert.equal(parsed2.settings.arr.sonarr.apiKey, '');

    // Restore from stripped backup preserves existing API keys!
    configStore.update({ animeTitleLanguage: 'romaji' });
    const restored = bm.restoreBackup(b2.filePath);
    assert.equal(restored.ok, true);
    assert.equal(configStore.get().apiKeys.tmdb, 'secret-tmdb-key', 'Existing secrets preserved when backup omitted keys');

    // Pruning with keepDays=7 removes the 10-day-old backup
    const pruned = bm.pruneBackups(bkpDir, 7);
    assert.equal(pruned.length, 1);
    assert.equal(pruned[0], b1.filename);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// 7. Metron best practices + MetronInfo.xml alongside ComicInfo.xml + Grayven optional fallback
test('v1.0.3: Metron client honors Basic auth, rate limits, 429 Retry-After, 5xx backoff, no 404 retry, and MetronInfo.xml', async () => {
  const root = tmp();
  try {
    const calls = [];
    let attempt429 = 0;
    const mockFetch = async (url, init) => {
      calls.push({ url: String(url), auth: init.headers.Authorization });
      if (String(url).includes('series_name=Batman')) {
        attempt429++;
        if (attempt429 === 1) {
          return new Response('rate limited', { status: 429, headers: { 'retry-after': '1', 'x-ratelimit-remaining': '0' } });
        }
        return new Response(JSON.stringify({ results: [{ id: 999, number: '1', series: { name: 'Batman' } }] }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '18' }
        });
      }
      if (String(url).includes('/issue/404/')) {
        return new Response('not found', { status: 404 });
      }
      if (String(url).includes('modified_gt=')) {
        return new Response(JSON.stringify({ results: [{ id: 500 }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    };

    const mc = new MetronClient({
      username: 'lawrence', password: 'secret',
      fetchFn: mockFetch,
      stateFile: path.join(root, 'metron-rate.json'),
      paceMs: 5
    });

    const hits = await mc.searchIssues({ seriesName: 'Batman', number: '1', seriesYearBegan: '2016' });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].id, 999);
    assert.ok(calls[0].auth.startsWith('Basic '));
    assert.ok(calls[0].url.includes('series_name=Batman') && calls[0].url.includes('number=1') && calls[0].url.includes('series_year_began=2016'));
    assert.equal(attempt429, 2, 'Should retry once after 429');

    // 404 must NOT be retried
    const before404 = calls.length;
    await assert.rejects(() => mc.getIssueById(404), /HTTP 404/);
    assert.equal(calls.length, before404 + 1, '404 must not retry');

    // Incremental sync with modified_gt
    const mod = await mc.getModifiedIssuesSince('2026-12-01T00:00:00Z');
    assert.equal(mod.length, 1);

    // MetronInfo.xml writing into CBZ
    const cbzPath = path.join(root, 'Batman 001.cbz');
    writeStoreZip([{ arcName: '001.jpg', data: Buffer.from('fake-jpg') }], cbzPath);
    const wr = await writeMetronInfoToCbz(cbzPath, { series: 'Batman', issue: '001', publisher: 'DC', metronId: '999', coverDate: '2016-08' });
    assert.equal(wr.ok, true);
    assert.ok(wr.xml.includes('<MetronInfo') && wr.xml.includes('<ID source="Metron" primary="true">999</ID>'));

    // Grayven optional online fallback
    const gDisabled = await searchGrayvenOnline({ seriesName: 'Batman', enabled: false });
    assert.equal(gDisabled.length, 0);
    const gHits = await searchGrayvenOnline({
      seriesName: 'Batman', number: '1', enabled: true,
      fetchFn: async () => new Response(JSON.stringify({ results: [{ id: 42, name: 'Batman', year_began: 2016, publisher: 'DC' }] }), { status: 200 })
    });
    assert.equal(gHits.length, 1);
    assert.equal(gHits[0].source, 'Grayven (GCD Online)');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// 8. Integration test: real HTTP mock servers for Sonarr, Radarr, Lidarr, Prowlarr & Deluge + End-to-End Media Suite flow
test('v1.0.3: integration with Sonarr, Radarr, Lidarr, Prowlarr, and Deluge APIs + webhooks + rescan', async () => {
  const root = tmp();
  const rescanCalls = [];

  // Spin up a real local HTTP server mocking all 5 services' documented API schemas
  const mockServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      const body = bodyStr ? (() => { try { return JSON.parse(bodyStr); } catch { return {}; } })() : {};
      const u = new URL(req.url, 'http://127.0.0.1');
      const p = u.pathname;
      const send = (obj, code = 200, extraHeaders = {}) => {
        res.writeHead(code, { 'Content-Type': 'application/json', ...extraHeaders });
        res.end(JSON.stringify(obj));
      };

      // Deluge JSON-RPC
      if (p === '/deluge/json' && req.method === 'POST') {
        if (body.method === 'auth.login') {
          return send({ id: body.id, result: body.params[0] === 'deluge-pass', error: null }, 200, { 'Set-Cookie': '_session_id=abc123; Path=/' });
        }
        if (body.method === 'daemon.info') return send({ id: body.id, result: '2.1.1', error: null });
        if (body.method === 'web.update_ui') {
          return send({
            id: body.id,
            result: {
              torrents: {
                'AABBCC11': {
                  name: 'Severance.S02E07.1080p.WEB-DL.x264-GRP',
                  state: 'Paused', progress: 100, is_finished: true,
                  save_path: '/data/incomplete', move_completed_path: '/data2/Done',
                  total_size: 3200000000, eta: 0, ratio: 0.0, label: ''
                },
                'DDEEFF22': {
                  name: 'The.Bear.S04E02.720p.HDTV-GRP',
                  state: 'Downloading', progress: 64, is_finished: false,
                  save_path: '/data/incomplete', move_completed_path: '/data2/Done',
                  total_size: 1200000000, eta: 480, ratio: 0.0, label: ''
                }
              }
            },
            error: null
          });
        }
      }

      // Check X-Api-Key for *arr endpoints
      if (req.headers['x-api-key'] !== 'arr-test-key') return send({ message: 'Unauthorized' }, 401);

      // Sonarr
      if (p.startsWith('/sonarr/api/v3/')) {
        const ep = p.slice('/sonarr/api/v3'.length);
        if (ep === '/system/status') return send({ version: '4.0.11' });
        if (ep === '/series' && req.method === 'GET') return send([{ id: 10, title: 'Severance', year: 2022, tvdbId: 371980, path: '/media/Media/Videos/TV/Severance', rootFolderPath: '/media/Media/Videos/TV' }]);
        if (ep === '/series' && req.method === 'POST') return send({ id: 11, ...body });
        if (ep === '/series/lookup') return send([{ title: 'Slow Horses', year: 2022, tvdbId: 396200 }]);
        if (ep === '/queue') return send({ records: [{ id: 1, downloadId: 'AABBCC11', title: 'Severance.S02E07.1080p.WEB-DL.x264-GRP', series: { id: 10, title: 'Severance', year: 2022, tvdbId: 371980, rootFolderPath: '/media/Media/Videos/TV' }, episode: { seasonNumber: 2, episodeNumber: 7, title: 'Chikhai Bardo' }, quality: { quality: { name: 'WEBDL-1080p' } } }] });
        if (ep === '/history') return send({ records: [] });
        if (ep === '/calendar') return send([]);
        if (ep === '/rootfolder') return send([{ id: 1, path: '/media/Media/Videos/TV' }, { id: 2, path: '/media/Media/Videos/Anime TV' }]);
        if (ep === '/qualityprofile') return send([{ id: 1, name: 'Any' }]);
        if (ep === '/command' && req.method === 'POST') { rescanCalls.push({ app: 'sonarr', body }); return send({ id: 100, name: body.name }); }
      }

      // Radarr
      if (p.startsWith('/radarr/api/v3/')) {
        const ep = p.slice('/radarr/api/v3'.length);
        if (ep === '/system/status') return send({ version: '5.14.0' });
        if (ep === '/movie' && req.method === 'GET') return send([{ id: 20, title: 'Dune: Part Two', year: 2024, tmdbId: 693134, rootFolderPath: '/media/Media/Videos/Movies' }]);
        if (ep === '/movie/lookup') return send([{ title: 'Dune', year: 2021, tmdbId: 438631 }]);
        if (ep === '/queue' || ep === '/history') return send({ records: [] });
        if (ep === '/calendar' || ep === '/rootfolder' || ep === '/qualityprofile') return send([]);
        if (ep === '/command' && req.method === 'POST') { rescanCalls.push({ app: 'radarr', body }); return send({ id: 101, name: body.name }); }
      }

      // Lidarr
      if (p.startsWith('/lidarr/api/v1/')) {
        const ep = p.slice('/lidarr/api/v1'.length);
        if (ep === '/system/status') return send({ version: '2.6.0' });
        if (ep === '/artist') return send([{ id: 30, artistName: 'Kendrick Lamar', foreignArtistId: 'mb-1' }]);
        if (ep === '/queue' || ep === '/history') return send({ records: [] });
        if (ep === '/calendar' || ep === '/rootfolder' || ep === '/qualityprofile') return send([]);
        if (ep === '/command' && req.method === 'POST') { rescanCalls.push({ app: 'lidarr', body }); return send({ id: 102, name: body.name }); }
      }

      // Prowlarr
      if (p.startsWith('/prowlarr/api/v1/')) {
        const ep = p.slice('/prowlarr/api/v1'.length);
        if (ep === '/system/status') return send({ version: '1.28.0' });
        if (ep === '/indexer') return send([{ id: 1, name: '1337x', enable: true }, { id: 2, name: 'Nyaa', enable: true }, { id: 3, name: 'BadSite', enable: true }]);
        if (ep === '/indexerstatus') return send([{ indexerId: 3 }]);
        if (ep === '/health') return send([]);
      }

      send({ error: 'unhandled ' + p }, 404);
    });
  });

  await new Promise(r => mockServer.listen(0, '127.0.0.1', r));
  const mBase = 'http://127.0.0.1:' + mockServer.address().port;

  const configDir = path.join(root, 'config');
  const mediaRoot = path.join(root, 'media');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(mediaRoot, { recursive: true });
  const app = createApp({ configDir, mediaRoot, skipConnectivity: false, docker: { socketPath: path.join(root, 'none.sock') } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const call = async (p, body) => {
    const r = await fetch(base + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    return { status: r.status, ...(await r.json()) };
  };

  try {
    // Save connections
    const stagingTv = path.join(mediaRoot, '_TV');
    await call('/api/settings', {
      arr: {
        sonarr: { url: mBase + '/sonarr', apiKey: 'arr-test-key' },
        radarr: { url: mBase + '/radarr', apiKey: 'arr-test-key' },
        lidarr: { url: mBase + '/lidarr', apiKey: 'arr-test-key' },
        prowlarr: { url: mBase + '/prowlarr', apiKey: 'arr-test-key' }
      },
      deluge: { url: mBase + '/deluge', password: 'deluge-pass' },
      stagingPaths: { tv: stagingTv }
    });

    // Test all 5 connections
    for (const svc of ['sonarr', 'radarr', 'lidarr', 'prowlarr', 'deluge']) {
      const t = await call('/api/test-key', { service: svc });
      assert.equal(t.ok, true, svc + ' failed: ' + t.message);
    }

    // Webhook grab event
    const wh = await call('/api/webhook/sonarr', {
      eventType: 'Grab',
      downloadId: 'AABBCC11',
      release: { releaseTitle: 'Severance.S02E07.1080p.WEB-DL.x264-GRP', quality: 'WEBDL-1080p' },
      series: { id: 10, title: 'Severance', tvdbId: 371980, rootFolderPath: '/media/Media/Videos/TV' },
      episodes: [{ seasonNumber: 2, episodeNumber: 7, title: 'Chikhai Bardo' }]
    });
    assert.equal(wh.ok, true);

    // Deluge torrents + Prowlarr health card
    const dl = await call('/api/deluge/torrents');
    assert.equal(dl.ok, true);
    assert.equal(dl.torrents.length, 2);
    const completed = dl.torrents.find(t => t.id === 'AABBCC11');
    const downloading = dl.torrents.find(t => t.id === 'DDEEFF22');
    assert.equal(completed.ready, true, 'Paused 100% torrent must be ready');
    assert.equal(completed.sourceApp, 'sonarr', 'Source app identified via Sonarr queue/downloadId even with blank Deluge label!');
    assert.equal(completed.mappedPath, '/media/Video Editing/Needs To Be Edited/Done');
    assert.equal(downloading.ready, false, '64% downloading torrent must NOT be processed');
    assert.equal(dl.prowlarr.healthyIndexers, 2);
    assert.equal(dl.prowlarr.failingIndexers.length, 1);

    // End-to-end scan -> Sonarr exact identification -> Media Suite FileBot naming -> safe move -> Sonarr rescan!
    const doneDir = path.join(mediaRoot, 'Done');
    fs.mkdirSync(doneDir, { recursive: true });
    const epFile = path.join(doneDir, 'Severance.S02E07.1080p.WEB-DL.x264-GRP.mkv');
    fs.writeFileSync(epFile, 'real-episode-content-bytes');

    const scan = await call('/api/scan', { tab: 'tv', path: doneDir });
    assert.equal(scan.count, 1);
    assert.equal(scan.items[0].matchedByArr, 'sonarr');
    assert.match(scan.items[0].destPath, /_TV\/Severance\/Severance - S02E07 - Chikhai Bardo/);

    const applied = await call('/api/apply', { tab: 'tv', itemIds: [scan.items[0].id], stopRoot: mediaRoot });
    assert.equal(applied.applied, 1);
    assert.equal(fs.existsSync(epFile), false);
    assert.equal(fs.existsSync(applied.operations[0].destPath), true);
    assert.equal(applied.arrRescan.triggered, true);
    assert.equal(applied.arrRescan.app, 'sonarr');
    assert.ok(rescanCalls.some(c => c.app === 'sonarr' && c.body.name === 'RescanSeries'));
  } finally {
    await app.close();
    await new Promise(r => mockServer.close(r));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
