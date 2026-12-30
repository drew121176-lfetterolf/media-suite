'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');

const { createApp } = require('../src/server');
const { DEFAULT_SETTINGS, ConfigStore } = require('../src/core/config');
const { SuiteCache } = require('../src/core/cache');
const { tokensFor, previewTemplate, TABS } = require('../src/core/template-preview');
const { classifyAnimeFile } = require('../src/core/anime-kind');
const Free = require('../src/core/free-lookups');
const { DockerControl } = require('../src/core/docker-control');
const { writeStoreZip } = require('../src/core/cbr-converter');
const Anime = require('../src/tabs/anime');
const AnimeMovies = require('../src/tabs/anime-movies');
const Tv = require('../src/tabs/tv');
const { ComicScanner } = require('../src/tabs/comics');

Free.LIMITS.anilist = 0; Free.LIMITS.tvmaze = 0;
const fake = () => 'test-' + crypto.randomBytes(6).toString('hex');
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ms102-'));
const settings = () => structuredClone(DEFAULT_SETTINGS);

async function withApp(opts, fn) {
  const root = tmp(), configDir = path.join(root, 'config'), mediaRoot = path.join(root, 'media');
  fs.mkdirSync(configDir); fs.mkdirSync(mediaRoot);
  if (opts.before) opts.before({ configDir, mediaRoot, root });
  const app = createApp({ configDir, mediaRoot, skipConnectivity: true, comicPaceMs: 0, fetchFn: async () => json({}, 404), docker: { socketPath: path.join(root, 'none.sock') }, ...opts });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const call = async (p, body) => {
    const r = await fetch(base + p, body ? { method: 'POST', body: JSON.stringify(body) } : {});
    return { status: r.status, ...(await r.json()) };
  };
  try { await fn({ app, call, root, configDir, mediaRoot }); }
  finally { await app.close(); fs.rmSync(root, { recursive: true, force: true }); }
}

test('v1.0.2: test-key checks unsaved values and reports reasons', async () => {
  const good = fake();
  const fetchFn = async (url, init) => {
    url = String(url);
    const okKey = url.includes(good);
    if (url.includes('themoviedb')) return okKey ? json({ success: true }) : json({}, 401);
    if (url.includes('acoustid')) return okKey ? json({ status: 'ok' }) : json({ status: 'error', error: { message: 'invalid API key' } }, 400);
    if (url.includes('comicvine')) return okKey ? json({ status_code: 1 }) : json({ status_code: 100, error: 'Invalid API Key' }, 401);
    if (url.includes('metron')) return init.headers.Authorization === 'Basic ' + Buffer.from('u:' + good).toString('base64') ? json({ results: [] }) : json({ detail: 'nope' }, 401);
    if (url.includes('/library/sections')) return init.headers['X-Plex-Token'] === good ? json({ MediaContainer: { Directory: [{}] } }) : json({}, 401);
    if (url.includes('/api/tags')) return json({ models: [{ name: 'qwen2.5vl:3b' }] });
    if (url.includes('/docs')) throw new TypeError('fetch failed');
    return json({}, 404);
  };
  await withApp({ fetchFn }, async ({ call, app }) => {
    const s = { apiKeys: { tmdb: good, acoustid: good, comicvine: good }, metronUser: 'u', metronPassword: good, plex: { url: 'http://plex:32400', token: good } };
    const all = (await call('/api/test-key', { service: 'all', settings: s })).results;
    assert.equal(all.length, 12);
    const orig7 = new Set(['tmdb','acoustid','comicvine','metron','plex','ollama','whisper']);
    for (const r of all.filter(x => orig7.has(x.service))) assert.equal(r.ok, r.service !== 'whisper', r.service + ': ' + r.message);
    assert.equal(app.config.get().apiKeys.tmdb, '');
    const bad = await call('/api/test-key', { service: 'acoustid', settings: { apiKeys: { acoustid: fake() } } });
    assert.equal(bad.ok, false); assert.match(bad.message, /invalid API key/);
    assert.match((await call('/api/test-key', { service: 'ollama', settings: { ollamaModel: 'missing:1b' } })).message, /not installed/);
    assert.equal((await call('/api/test-key', { service: 'nope' })).status, 400);
  });
});

test('v1.0.2: token key and live preview', async () => {
  for (const t of TABS) {
    const toks = tokensFor(t);
    assert.ok(toks.length >= 8 && toks.every(x => x.description && x.example), t);
    const p = previewTemplate(t, DEFAULT_SETTINGS.templates[t], DEFAULT_SETTINGS.destinations[t]);
    assert.deepEqual(p.unknown, []); assert.deepEqual(p.warnings, []);
    assert.ok(p.path.startsWith(DEFAULT_SETTINGS.destinations[t] + '/'));
  }
  assert.match(previewTemplate('animeMovies', '', '/media/X').path, /\/media\/X\/Your Name \[2016\].*\/Your Name \[2016\] \[EN, JA\] \[1080p BluRay x265 DDP 5\.1\]/);
  const p = previewTemplate('anime', '{title} {s00e00} [{resolution}]{bogus}.{ext}', '/media/A');
  assert.deepEqual(p.unknown, ['{bogus}']);
  assert.equal(p.path, '/media/A/Hime-sama Goumon no Jikan desu S02E09 [1080p].mkv');
  await withApp({}, async ({ call }) => {
    assert.equal(Object.keys((await call('/api/templates/tokens')).tabs).length, 6);
    assert.deepEqual((await call('/api/templates/preview', { tab: 'tv', template: '{zzz}' })).unknown, ['{zzz}']);
  });
});

test('v1.0.2: browse and new folder stay inside the media root', async () => {
  await withApp({}, async ({ call, mediaRoot, root }) => {
    const made = await call('/api/browse/mkdir', { path: mediaRoot, name: 'New Stuff' });
    assert.ok(fs.statSync(path.join(mediaRoot, 'New Stuff')).isDirectory());
    assert.equal((await call('/api/browse?path=' + encodeURIComponent(made.path))).parent, mediaRoot);
    assert.equal((await call('/api/browse?path=' + encodeURIComponent(root))).status, 403);
    assert.equal((await call('/api/browse?path=' + encodeURIComponent(mediaRoot + '/../config'))).status, 403);
    assert.equal((await call('/api/browse/mkdir', { path: root, name: 'x' })).status, 403);
    assert.equal((await call('/api/browse/mkdir', { path: mediaRoot, name: '../x' })).status, 400);
    assert.equal((await call('/api/browse/mkdir', { path: mediaRoot, name: '..' })).status, 400);
    fs.symlinkSync(root, path.join(mediaRoot, 'escape'));
    assert.equal((await call('/api/browse/mkdir', { path: path.join(mediaRoot, 'escape'), name: 'x' })).status, 403);
    assert.equal(fs.existsSync(path.join(root, 'x')), false);
  });
});

const media = (id, romaji, english, year, episodes, extra = {}) => ({ id, type: 'ANIME', format: 'TV', episodes, startDate: { year }, title: { romaji, english, native: 'ネイティブ' }, synonyms: [], description: 'Desc', coverImage: { large: 'http://img/' + id }, relations: { edges: [] }, ...extra });
const s1 = media(1, 'Hoshi no Tabi', 'Star Journey', 2020, 12);
const s2 = media(2, 'Hoshi no Tabi 2nd Season', 'Star Journey Season 2', 2022, 12);
const lite = m => ({ ...m, relations: undefined });
s1.relations.edges.push({ relationType: 'SEQUEL', node: lite(s2) });
s2.relations.edges.push({ relationType: 'PREQUEL', node: lite(s1) });
const film = media(9, 'Kimi no Na wa.', 'Your Name', 2016, 1, { format: 'MOVIE' });
function anilistMock(log = []) {
  return async (url, init) => {
    url = String(url); log.push(url);
    if (url.includes('anilist')) {
      const { variables: v } = JSON.parse(init.body);
      if (v.id) return json({ data: { Media: [s1, s2].find(m => m.id === v.id) } });
      const q = v.search.toLowerCase();
      let list = /hoshi|star journey/.test(q) ? [s1, s2] : /kimi|your name/.test(q) ? [film] : [];
      list = list.filter(m => v.formats.includes(m.format));
      return json({ data: { Page: { media: list } } });
    }
    if (url.includes('search/movie')) return json({ results: [{ id: 77, title: 'Other Film', release_date: '2001-01-01' }] });
    if (url.includes('search/tv')) return json({ results: [] });
    if (url.includes('tvmaze.com/search')) return json([{ score: 1, show: { id: 5, name: 'Severance', premiered: '2022-02-18', summary: '<p>Work</p>', image: { medium: 'http://i' } } }]);
    if (url.includes('tvmaze.com/shows/5/episodes')) return json([{ season: 1, number: 2, name: 'Half Loop' }]);
    return json({}, 404);
  };
}
function folder(files) { const d = tmp(); for (const f of files) fs.writeFileSync(path.join(d, f), 'x'); return d; }

test('v1.0.2: AniList seasons, sequels, and cache; TVmaze fallback', async () => {
  Free.resetBackoff();
  const cache = new SuiteCache(tmp());
  const log = [];
  const d = folder(['[Grp] Hoshi no Tabi 2nd Season - 03 [1080p].mkv', '[Grp] Hoshi no Tabi - 14 [1080p].mkv']);
  const items = await Anime.scanAnime(d, settings(), { cache, fetchFn: anilistMock(log) });
  const a = items.find(i => i.filename.includes('2nd')), b = items.find(i => i.filename.includes('14'));
  assert.match(a.destPath, /Star Journey\/Star Journey - S02E03/);
  assert.match(b.destPath, /S02E02/);
  assert.equal(a.confidence, 'green'); assert.equal(a.candidates.length, 1);
  const n = log.length;
  const again = await Anime.scanAnime(d, { ...settings(), animeTitleLanguage: 'romaji' }, { cache, fetchFn: anilistMock(log) });
  assert.equal(log.length, n); assert.match(again[0].destPath, /Hoshi no Tabi\/Hoshi no Tabi - S02E/);
  // A sequel found directly walks back to the first season.
  const back = await Free.lookupAnilistTv({ series: 'Hoshi no Tabi', season: 1, episode: 1, absoluteEpisode: 13, hasExplicit: true }, settings(), null,
    async (u, i) => JSON.parse(i.body).variables.id ? json({ data: { Media: s1 } }) : json({ data: { Page: { media: [s2] } } }));
  assert.equal(back.candidates[0].year, '2020'); assert.equal(back.candidates[0].season, 2); assert.equal(back.candidates[0].episode, 1);

  const t = folder(['Severance.S01E02.1080p.mkv']);
  const st = settings(); st.apiKeys.tmdb = fake();
  const [tv] = await Tv.scanTv(t, st, { cache, fetchFn: anilistMock() });
  assert.equal(tv.candidates[0].source, 'TVmaze'); assert.equal(tv.candidates[0].subtitle, 'Work');
  assert.match(tv.destPath, /Severance\/Severance - S01E02 - Half Loop/);
  cache.close();
});

test('v1.0.2: Anime TV vs Anime Movies classification and settings migration', async () => {
  const kind = (f, dur = 0) => classifyAnimeFile(f, Anime.parseAnimeFilename(f), { duration: dur }).kind;
  assert.equal(kind('[G] Show - 05 [1080p].mkv'), 'episode');
  assert.equal(kind('Show.S01E02.mkv'), 'episode');
  assert.equal(kind('[G] Kimi no Na wa (2016) [1080p].mkv'), 'movie');
  assert.equal(kind('Something.mkv', 6000), 'movie');

  const d = folder(['[G] Kimi no Na wa (2016) [1080p] [Dual Audio].mkv', '[G] Hoshi no Tabi - 05.mkv', 'Other Film (2001).mkv']);
  const st = settings(); st.apiKeys.tmdb = fake();
  const items = await AnimeMovies.scanAnimeMovies(d, st, { fetchFn: anilistMock() });
  const m = items.find(i => i.filename.includes('Kimi'));
  assert.equal(m.confidence, 'green');
  assert.match(m.destPath, /Your Name \[2016\]\/Your Name \[2016\]/);
  assert.equal(items.find(i => i.filename.startsWith('Other')).candidates[0].source, 'TMDB');
  const ep = items.find(i => i.filename.includes('Hoshi'));
  assert.equal(ep.confidence, 'yellow'); assert.match(ep.ollamaReason, /Anime TV/);
  const tv = await Anime.scanAnime(d, st, { fetchFn: anilistMock() });
  const wrong = tv.find(i => i.filename.includes('Kimi'));
  assert.equal(wrong.confidence, 'yellow'); assert.match(wrong.ollamaReason, /Anime Movies/);

  const c = tmp();
  fs.writeFileSync(path.join(c, 'settings.json'), JSON.stringify({ destinations: { anime: '/media/Old' }, templates: { anime: '{series}.{ext}' } }));
  const got = new ConfigStore(c).get();
  assert.equal(got.destinations.anime, '/media/Old'); assert.equal(got.templates.anime, '{series}.{ext}');
  assert.equal(got.destinations.animeMovies, '/media/Media/Videos/Anime Movies'); assert.ok(got.settingsVersion >= 2);
});

test('v1.0.2: comics fall back from Comic Vine to Metron with Basic auth', async () => {
  const pass = fake(), seen = [];
  const fetchFn = async (url, init) => {
    url = String(url); seen.push(url);
    if (url.includes('comicvine')) return json({ status_code: 1, results: [] });
    assert.equal(init.headers.Authorization, 'Basic ' + Buffer.from('reader:' + pass).toString('base64'));
    if (/issue\/42/.test(url)) return json({ id: 42, publisher: { name: 'Marvel' } });
    return json({ results: [{ id: 42, number: '300', cover_date: '1988-05-01', series: { id: 7, name: 'Amazing Spider-Man', year_began: 1963 } }] });
  };
  const sc = new ComicScanner(tmp(), { fetchFn, paceMs: 0 });
  const st = settings(); st.apiKeys.comicvine = fake(); st.metronUser = 'reader'; st.metronPassword = pass;
  const hits = await sc.onlineLookup({ series: 'Amazing Spider-Man', issue: '300', publisher: '', date: '' }, st);
  assert.ok(seen[0].includes('comicvine'));
  assert.equal(hits[0].source, 'Metron'); assert.match(hits[0].meta.publisher, /Marvel/);
  assert.deepEqual(await sc.onlineLookup({ series: 'X', issue: '1' }, settings()), []);
});

function makeGcd(file, n) {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE gcd_publisher (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE gcd_series (id INTEGER PRIMARY KEY, name TEXT, publisher_id INT, year_began INT); CREATE TABLE gcd_issue (id INTEGER PRIMARY KEY, series_id INT, number TEXT, key_date TEXT);');
  db.exec("INSERT INTO gcd_publisher VALUES (1, 'Marvel')");
  for (let i = 1; i <= n; i++) db.exec("INSERT INTO gcd_series VALUES (" + i + ", 'Series " + i + "', 1, 1990); INSERT INTO gcd_issue VALUES (" + i + ", " + i + ", '1', '1990-01-01');");
  db.close();
}
function deflateZip(file, name, data) {
  writeStoreZip([{ arcName: name, data }], file);
  const z = fs.readFileSync(file), comp = zlib.deflateRawSync(data), nl = name.length;
  const lh = Buffer.from(z.subarray(0, 30 + nl)), rest = Buffer.from(z.subarray(30 + nl + data.length));
  lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18);
  rest.writeUInt16LE(8, 10); rest.writeUInt32LE(comp.length, 20);
  rest.writeUInt32LE(lh.length + comp.length, rest.length - 6);
  fs.writeFileSync(file, Buffer.concat([lh, comp, rest]));
}

test('v1.0.2: GCD import validates, swaps, keeps the filename, and rolls back', async () => {
  await withApp({ before: ({ configDir }) => makeGcd(path.join(configDir, 'gcd.db'), 1) }, async ({ app, call, configDir, mediaRoot }) => {
    assert.equal((await call('/api/status')).gcd.seriesCount, 1);
    const dl = path.join(mediaRoot, 'Downloads'); fs.mkdirSync(dl);
    const good = path.join(dl, '2026-12-15.db'); makeGcd(good, 3);
    const bad = path.join(dl, 'bad.db'); fs.writeFileSync(bad, 'not a database at all');
    const other = path.join(dl, 'other.db'); const o = new DatabaseSync(other); o.exec('CREATE TABLE t (a)'); o.close();
    const run = async (p, b) => { await call('/api/gcd/import/' + p, b); return app.gcdImport.pending; };

    assert.equal((await call('/api/browse?files=gcd&path=' + encodeURIComponent(dl))).files.length, 3);
    assert.equal((await run('check', { path: bad })).state, 'error');
    assert.match((await run('check', { path: other })).error, /gcd_series/);
    let j = await run('check', { path: good });
    assert.equal(j.state, 'ready'); assert.equal(j.incoming.seriesCount, 3); assert.equal(j.current.seriesCount, 1);
    // Failure during the switch keeps the old database.
    const real = app.comicScanner.switchGcd.bind(app.comicScanner);
    app.comicScanner.switchGcd = () => { throw new Error('boom'); };
    j = await run('replace', { id: j.id });
    assert.equal(j.state, 'error');
    assert.ok(fs.existsSync(path.join(configDir, 'gcd.db'))); assert.ok(!fs.existsSync(path.join(configDir, '2026-12-15.db')));
    assert.equal(app.comicScanner.getGcdStats().seriesCount, 1);
    app.comicScanner.switchGcd = real;

    j = await run('check', { path: good });
    j = await run('replace', { id: j.id });
    assert.equal(j.state, 'done');
    assert.equal(app.config.get().gcdDbPath, path.join(configDir, '2026-12-15.db'));
    assert.ok(!fs.existsSync(path.join(configDir, 'gcd.db'))); assert.ok(fs.existsSync(good));
    assert.equal((await call('/api/status')).gcd.statusText, 'GCD: 2026-12-15 (3 series)');
    assert.equal(app.comicScanner.gcd.search({ series: 'Series 2', issue: '1' })[0].series, 'Series 2');
    assert.equal((await call('/api/gcd/import')).startDir, dl);

    const inner = path.join(mediaRoot, 'inner.db'); makeGcd(inner, 5);
    const zip = path.join(dl, '2026-12-29.zip'); deflateZip(zip, '2026-12-29.db', fs.readFileSync(inner));
    j = await run('check', { path: zip });
    assert.equal(j.incoming.seriesCount, 5, j.error);
    j = await run('replace', { id: j.id });
    assert.equal(j.current.name, '2026-12-29.db');
    assert.ok(!fs.existsSync(path.join(configDir, '2026-12-15.db')));
    await call('/api/settings', { gcdDbPath: '/etc/passwd' });
    assert.equal(app.config.get().gcdDbPath, path.join(configDir, '2026-12-29.db'));
  });
});

test('v1.0.2: Docker control only touches allowlisted containers', async () => {
  const sock = path.join(tmp(), 'd.sock'), calls = [], running = new Set();
  const srv = http.createServer((req, res) => {
    calls.push(req.method + ' ' + req.url);
    const [, , name, act] = req.url.split('/');
    if (act === 'json') return res.end(JSON.stringify({ Id: 'abc' + name, Name: '/' + name, State: { Running: running.has(name) } }));
    if (act === 'start') running.add(name); else running.delete(name);
    res.statusCode = 204; res.end();
  });
  await new Promise(r => srv.listen(sock, r));
  try {
    const st = settings();
    const dc = new DockerControl({ socketPath: sock, getSettings: () => st, fetchFn: async () => json({}), pollMs: 5, selfId: 'self' });
    await assert.rejects(dc.start('plex'), /not on the allowed list/);
    await assert.rejects(dc.call('../ollama', 'start'), /not on the allowed list/);
    await assert.rejects(dc.call('ollama', 'remove'), /not allowed/);
    assert.equal(calls.length, 0);
    await dc.onStartup();
    assert.deepEqual([...running].sort(), ['Whisper-asr', 'ollama']);
    await dc.onShutdown(); assert.equal(running.size, 2);
    st.dockerAutoStart.stopOnExit = true;
    await dc.onShutdown(); assert.equal(running.size, 0);
    await withApp({ docker: { socketPath: sock } }, async ({ call }) => {
      assert.equal((await call('/api/docker/start', { container: 'plex' })).status, 403);
    });
  } finally { srv.close(); }
  await withApp({}, async ({ call }) => {
    const r = await call('/api/docker/start', { service: 'ollama' });
    assert.equal(r.status, 503); assert.match(r.error, /docker\.sock/);
  });
});

test('v1.0.2: learned matches come only from manual fixes', async () => {
  let lookups = 0;
  const fetchFn = async url => {
    if (String(url).includes('search/tv')) { lookups++; return json({ results: [{ id: 1, name: 'Wrong Show', first_air_date: '2001-01-01' }, { id: 2, name: 'Right Show', first_air_date: '2010-01-01' }] }); }
    return json({}, 404);
  };
  await withApp({ fetchFn }, async ({ call, mediaRoot }) => {
    await call('/api/settings', { apiKeys: { tmdb: fake() } });
    fs.writeFileSync(path.join(mediaRoot, 'Odd.Name.S01E01.1080p.mkv'), 'x');
    const scan = async () => (await call('/api/scan', { tab: 'tv', path: mediaRoot })).items;
    const [first] = await scan();
    assert.equal((await call('/api/learned')).rules.length, 0);
    const ov = await call('/api/override', { itemId: first.id, candidateIndex: 1 });
    assert.equal(ov.rule.pattern, 'odd name'); assert.equal(ov.rule.mapping.id, '2');

    fs.writeFileSync(path.join(mediaRoot, '[Grp] Odd Name S02E05 720p.mkv'), 'x');
    lookups = 0;
    const next = (await scan()).find(i => i.filename.includes('S02E05'));
    assert.equal(lookups, 0); assert.equal(next.confidence, 'green');
    assert.equal(next.ollamaReason, 'Learned from your earlier fix');
    assert.match(next.destPath, /Right Show\/Right Show - S02E/);

    const ed = await call('/api/manual-edit', { itemId: next.id, fields: { season: '3' } });
    assert.equal(ed.rule.mapping.seasonOffset, 1);
    assert.match((await scan()).find(i => i.filename.includes('S01E01')).destPath, /S02E01/);

    await call('/api/learned/delete', { id: ov.rule.id });
    assert.match((await scan())[0].destPath, /Wrong Show/);
    await call('/api/settings', { learnMatches: false });
    const [again] = await scan();
    assert.equal((await call('/api/override', { itemId: again.id, candidateIndex: 1 })).rule, null);
  });
});
