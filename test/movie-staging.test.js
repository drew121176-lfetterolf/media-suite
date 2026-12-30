'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../src/server');
const { DEFAULT_SETTINGS, ConfigStore } = require('../src/core/config');
const { resolveEffectiveDest, DEFAULT_STAGING_PATHS } = require('../src/core/destinations');
const { normalizeDestinationPath } = require('../src/core/destination-path');
const { formatRenameDate, sha256File, renderTemplate } = require('../src/core/file-ops');
const Movies = require('../src/tabs/movies');
const { probeMedia } = require('../src/core/media-probe');
const H = require('./helpers/movie-staging');

async function setup(t, custom = true) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-staging-'));
  const configDir = path.join(tmp, 'config');
  const mediaRoot = path.join(tmp, 'media');
  fs.mkdirSync(configDir);
  fs.mkdirSync(mediaRoot);
  const scan = H.populate(mediaRoot);
  const settings = H.initial(path.join(tmp, 'backups'));
  if (!custom) {
    settings.destinations = { ...DEFAULT_SETTINGS.destinations };
    settings.stagingPaths = { ...DEFAULT_STAGING_PATHS, movies: H.LEGACY_DEST };
  }
  const file = path.join(configDir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify(settings));
  const app = createApp({ configDir, mediaRoot, fetchFn: H.fetchFn, skipConnectivity: true, docker: { socketPath: path.join(tmp, 'none.sock') } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    app.server.closeAllConnections();
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const call = async (route, body) => {
    const res = await fetch(base + route, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  return { tmp, configDir, mediaRoot, scan, settings, file, app, call };
}

function assertOutput(actual, root, folder, name) {
  const prefix = path.join(root, 'Video Editing', 'Needs To Be Edited', '_Movie', folder, name + ' [');
  assert.ok(actual.startsWith(prefix), actual);
  assert.match(actual.slice(prefix.length), /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}\]\.mkv$/);
  assert.ok(!actual.includes('\\'));
}
const DF = 'Digger [2026] {tmdb-1248832}';
const DN = 'Digger [2026] [EN] [2160p WEB-DL x265 HDR AC3 5.1]';
const HF = H.HUNGER_TITLE + ' [2026] {tmdb-1002}';
const HN = H.HUNGER_TITLE + ' [2026] [EN] [2160p WEB-DL x265 DDP 5.1]';

for (const custom of [true, false]) {
  test('movie staging: real Safe Move from legacy ' + (custom ? 'destination' : 'staging path') + ' settings', async t => {
    const f = await setup(t, custom);
    const saved = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    assert.equal(saved.templates.movies, DEFAULT_SETTINGS.templates.movies);
    assert.equal(saved.apiKeys.tmdb, 'test-tmdb');
    assert.equal(saved.metronPassword, 'test-password');
    assert.equal(saved.mode, 'move');
    assert.equal(custom ? saved.destinations.movies : saved.stagingPaths.movies, DEFAULT_STAGING_PATHS.movies);

    const dsrc = path.join(f.scan, H.DIGGER), hsrc = path.join(f.scan, H.HUNGER);
    const dhash = sha256File(dsrc), hhash = sha256File(hsrc);
    const subtitle = dsrc.replace(/\.mkv$/, '.en.srt');
    fs.writeFileSync(subtitle, 'subtitle');

    const scan = await f.call('/api/scan', { tab: 'movies', path: f.scan });
    assert.equal(scan.items.length, 2);
    const d = scan.items.find(i => i.filename === H.DIGGER);
    const h = scan.items.find(i => i.filename === H.HUNGER);
    assert.equal(d.confidence, 'green');
    assertOutput(d.destPath, f.mediaRoot, DF, DN);
    assertOutput(h.destPath, f.mediaRoot, HF, HN);
    assert.equal(h.probe.audioTag, '');

    H.markYellow(f.app);
    const yellow = await f.call('/api/apply', { tab: 'movies', itemIds: [h.id] });
    assert.equal(yellow.applied, 0);
    assert.equal(yellow.errors.length, 1);
    assert.match(yellow.errors[0].error, /Needs confirmation/);
    assert.ok(fs.existsSync(hsrc));

    const first = await f.call('/api/apply', { tab: 'movies', itemIds: [d.id], stopRoot: f.scan });
    assert.equal(first.applied, 1, JSON.stringify(first.errors));
    assert.deepEqual(first.errors, []);
    assert.equal(first.operations[0].mode, 'move');
    assert.equal(fs.existsSync(dsrc), false);
    assert.equal(fs.existsSync(subtitle), false);
    assert.equal(sha256File(first.operations[0].destPath), dhash);
    assert.equal(fs.readFileSync(first.operations[0].destPath.replace(/\.mkv$/, '.en.srt'), 'utf8'), 'subtitle');

    const confirmed = await f.call('/api/override', { itemId: h.id, candidateIndex: 0 });
    assert.equal(confirmed.item.approved, true);
    assertOutput(confirmed.item.destPath, f.mediaRoot, HF, HN);

    const second = await f.call('/api/apply', { tab: 'movies', itemIds: [h.id], stopRoot: f.scan });
    assert.equal(second.applied, 1, JSON.stringify(second.errors));
    assert.equal(second.operations[0].mode, 'move');
    assert.equal(fs.existsSync(hsrc), false);
    assert.equal(sha256File(second.operations[0].destPath), hhash);
    assertOutput(second.operations[0].destPath, f.mediaRoot, HF, HN);

    // A remembered match must retain the source tag as well.
    fs.copyFileSync(second.operations[0].destPath, hsrc);
    const rescanned = await f.call('/api/scan', { tab: 'movies', path: f.scan });
    const learned = rescanned.items.find(i => i.srcPath === hsrc);
    assert.ok(learned.learned);
    assertOutput(learned.destPath, f.mediaRoot, HF, HN);
    fs.unlinkSync(hsrc);

    const undone = await f.call('/api/undo/' + first.batchId, {});
    assert.equal(undone.restored, 1);
    assert.equal(sha256File(dsrc), dhash);
  });
}

test('staging paths resolve to the production media mount for every tab', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-paths-'));
  try {
    const scan = H.populate(tmp);
    const settings = structuredClone(DEFAULT_SETTINGS);
    for (const [tab, expected] of Object.entries(DEFAULT_STAGING_PATHS)) {
      settings.stagingPaths[tab] = expected.slice('/media/'.length).replace(/\//g, '\\');
      assert.equal(resolveEffectiveDest(tab, settings).destRoot, expected);
    }
    assert.equal(normalizeDestinationPath('/mnt/user/Video Editing/Needs To Be Edited/_Movie'), DEFAULT_STAGING_PATHS.movies);
    assert.equal(normalizeDestinationPath('Z:\\user\\Video Editing\\Needs To Be Edited\\_TV'), DEFAULT_STAGING_PATHS.tv);
    assert.equal(normalizeDestinationPath('_Music'), DEFAULT_STAGING_PATHS.music);
    assert.equal(normalizeDestinationPath('_Comics'), DEFAULT_STAGING_PATHS.comics);

    const src = path.join(scan, H.DIGGER);
    const probe = await probeMedia(src);
    const now = new Date(2026, 11, 30, 10, 20);
    const parsed = Movies.parseMovieFilename(src);
    const candidate = { id: '1248832', title: 'Digger', year: '2026' };
    assert.equal(Movies.buildMovieDest(candidate, parsed, probe, settings, { srcPath: src, now }),
      '/media/Video Editing/Needs To Be Edited/_Movie/Digger [2026] {tmdb-1248832}/Digger [2026] [EN] [2160p WEB-DL x265 HDR AC3 5.1] [2026-12-30 10-20].mkv');
    assert.equal(Movies.buildMovieDest({ ...candidate, edition: 'Extended' }, parsed,
      { ...probe, hdr: 'DV', audioLangs: ['EN', 'JA'] }, settings, { srcPath: src, now }),
      '/media/Video Editing/Needs To Be Edited/_Movie/Digger [2026] {tmdb-1248832}/Digger [2026] {Extended} [EN, JA] [2160p WEB-DL x265 DV AC3 5.1] [2026-12-30 10-20].mkv');
    assert.equal(renderTemplate('{n} [{y}]\\{n} [{y}].{ext}', { title: 'Digger', year: '2026', ext: 'mkv' }),
      'Digger [2026]/Digger [2026].mkv');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('apply normalizes previously scanned destinations and reports each failure', async t => {
  const f = await setup(t);
  const scan = await f.call('/api/scan', { tab: 'movies', path: f.scan });
  const d = f.app.scanStore.get(scan.items.find(i => i.filename === H.DIGGER).id);
  const h = f.app.scanStore.get(scan.items.find(i => i.filename === H.HUNGER).id);
  d.destPath = ['Video Editing', 'Needs To Be Edited', '_Movie', DF, DN + ' [' + formatRenameDate() + '].mkv'].join('\\');
  fs.unlinkSync(h.srcPath);
  const result = await f.call('/api/apply', { tab: 'movies', itemIds: [d.id, h.id, 'missing-id'] });
  assert.equal(result.applied, 1);
  assertOutput(result.operations[0].destPath, f.mediaRoot, DF, DN);
  assert.ok(fs.existsSync(result.operations[0].destPath));
  assert.equal(result.errors.length, 2);
  assert.ok(result.errors.some(e => e.srcPath === h.srcPath && /Source file not found/.test(e.error)));
  assert.ok(result.errors.some(e => e.itemId === 'missing-id'));

  const dest = result.operations[0].destPath;
  const again = await f.call('/api/apply', {
    tab: 'movies', items: [{ srcPath: dest, destPath: '../outside.mkv', confidence: 'green' }]
  });
  assert.equal(again.applied, 0);
  assert.match(again.errors[0].error, /Invalid destination/);
  assert.ok(fs.existsSync(dest));
});

test('naming migration preserves custom templates and intentional later choices', async t => {
  const f = await setup(t);
  fs.writeFileSync(f.file, JSON.stringify({ ...f.settings, templates: { movies: 'Custom\\{title}.{ext}' } }));
  const c = new ConfigStore(f.configDir);
  assert.equal(c.get().templates.movies, 'Custom/{title}.{ext}');
  c.update({ templates: { movies: H.LEGACY_TEMPLATE } });
  assert.equal(new ConfigStore(f.configDir).get().templates.movies, H.LEGACY_TEMPLATE);
});
