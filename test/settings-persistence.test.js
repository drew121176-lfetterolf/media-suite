'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { createApp } = require('../src/server');
const { ConfigStore } = require('../src/core/config');
const { BackupManager } = require('../src/core/backup');
const browser = require('./helpers/settings-browser');

const root = path.join(__dirname, '..');
const versions = ['v1.0.2', 'v1.0.3-beta.1', 'v1.0.3-beta.2', 'v1.0.3-beta.3'];
const chrome = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .concat(process.env.CHROME_PATH ? [process.env.CHROME_PATH] : []).find(p => fs.existsSync(p));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-persist-'));
  const configDir = path.join(dir, 'config');
  const backupDir = path.join(dir, 'backups');
  const mediaRoot = path.join(dir, 'media');
  fs.mkdirSync(configDir);
  fs.mkdirSync(backupDir);
  fs.mkdirSync(mediaRoot);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const file = path.join(configDir, 'settings.json');
  return {
    dir, configDir, backupDir, mediaRoot, file,
    read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    write: data => fs.writeFileSync(file, JSON.stringify(data, null, 2)),
    snapshots: () => {
      const d = path.join(configDir, 'settings-backups');
      return fs.existsSync(d) ? fs.readdirSync(d).map(n => path.join(d, n)) : [];
    }
  };
}

function oldSettings(f, version) {
  const s = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'settings-' + version + '.json'), 'utf8'));
  s.backup = { ...(s.backup || {}), dir: f.backupDir, autoEnabled: false };
  return s;
}

function assertCredentials(actual, expected = browser.credentials()) {
  for (const p of Object.values(browser.fields)) {
    assert.equal(browser.get(actual, p), browser.get(expected, p), p.join('.'));
  }
}

function blankCredentials(value = '') {
  const s = browser.credentials();
  for (const p of Object.values(browser.fields)) {
    let cur = s;
    for (let i = 0; i < p.length - 1; i++) cur = cur[p[i]];
    cur[p[p.length - 1]] = value;
  }
  return s;
}

async function serve(t, f) {
  const app = createApp({
    configDir: f.configDir, mediaRoot: f.mediaRoot, skipConnectivity: true,
    fetchFn: async () => { throw new Error('offline test'); },
    docker: { socketPath: path.join(f.dir, 'none.sock') }
  });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(async () => { await app.close(); });
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const call = async (url, body) => {
    const res = await fetch(base + url, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    return { status: res.status, data: await res.json() };
  };
  return { app, call, base };
}

for (const version of versions) {
  test('settings upgrade from ' + version + ': every credential and custom field survives with a pre-migration backup', t => {
    const f = fixture(t);
    const saved = oldSettings(f, version);
    saved.namingMode = 'manual';
    saved.templates.animeTv = saved.templates.anime;
    f.write(saved);
    fs.chmodSync(f.file, 0o640);
    const original = fs.readFileSync(f.file, 'utf8');

    const c = new ConfigStore(f.configDir);
    assertCredentials(c.get());
    assertCredentials(f.read());
    assert.equal(f.read().settingsVersion, 5);
    assert.equal(f.read().transferModeMigratedV103, true);
    assert.deepEqual(f.read().customFutureSetting, saved.customFutureSetting);
    assert.equal(f.read().namingMode, 'manual');
    const legacyAnime = '{series} ({year})/Season {season2}/{series} - S{season2}E{episode2}{episodeEnd} - {epTitle}{audioTag}{subTag}{specTag}.{ext}';
    assert.equal(f.read().templates.animeTv, saved.templates.animeTv === legacyAnime ? require('../src/core/config').DEFAULT_SETTINGS.templates.anime : saved.templates.animeTv);
    assert.equal(f.read().templates.tv, saved.templates.tv);
    assert.equal(fs.statSync(f.file).mode & 0o777, 0o640);

    const backups = f.snapshots();
    assert.equal(backups.length, 1);
    assert.match(path.basename(backups[0]), /^settings-[0-9]{4}-[0-9]{2}-[0-9]{2}T.+before-migration.+\.json$/);
    assert.equal(fs.readFileSync(backups[0], 'utf8'), original);

    c.update({ cleanupJunkFiles: false });
    const restarted = new ConfigStore(f.configDir);
    assertCredentials(restarted.get());
    assertCredentials(f.read());
    assert.equal(f.snapshots().length, 1, 'restart does not repeat the migration');
  });
}

test('settings save: untouched, blank, null, and masked credentials preserve saved values', async t => {
  const f = fixture(t);
  f.write(oldSettings(f, 'v1.0.3-beta.3'));
  const { call } = await serve(t, f);
  const loaded = await call('/api/settings');
  assert.equal((await call('/api/settings', loaded.data)).status, 200);
  assertCredentials(f.read());
  assert.equal((await call('/api/settings', { cleanupJunkFiles: true })).status, 200);
  assertCredentials(f.read());

  for (const value of ['', '   ', null, '********', '••••••••', '[REDACTED]', 'abcd****', false]) {
    const r = await call('/api/settings', blankCredentials(value));
    assert.equal(r.status, 200);
    assertCredentials(r.data);
    assertCredentials(f.read());
  }
  for (const section of ['apiKeys', 'plex', 'arr', 'deluge']) {
    await call('/api/settings', { [section]: null });
    assertCredentials(f.read());
  }
  await call('/api/settings', { arr: { sonarr: null }, metronPassword: {} });
  assertCredentials(f.read());
  assertCredentials(new ConfigStore(f.configDir).get());

  const changed = await call('/api/settings', { apiKeys: { tmdb: 'replacement-tmdb' } });
  assert.equal(changed.data.apiKeys.tmdb, 'replacement-tmdb');
  assert.equal(f.read().plex.token, 'test-plex');
});

test('settings clear: only an explicit confirmed action removes a credential', async t => {
  const f = fixture(t);
  f.write(oldSettings(f, 'v1.0.3-beta.3'));
  const { app, call } = await serve(t, f);
  assert.equal((await call('/api/settings/clear-secret', { field: 'apiKeys.tmdb' })).status, 400);
  assert.equal((await call('/api/settings/clear-secret', { field: 'ollamaUrl', confirm: true })).status, 400);
  assertCredentials(f.read());

  const cleared = await call('/api/settings/clear-secret', { field: 'apiKeys.tmdb', confirm: true });
  assert.equal(cleared.status, 200);
  const expected = browser.credentials();
  expected.apiKeys.tmdb = '';
  assertCredentials(f.read(), expected);
  assert.equal(app.config.recoveryStatus().missingFields.length, 0, 'intentional clearing does not trigger a recovery warning');
  assert.ok(f.snapshots().some(p => p.includes('before-clear') && JSON.parse(fs.readFileSync(p, 'utf8')).apiKeys.tmdb === 'test-tmdb'));

  await call('/api/settings', { apiKeys: { tmdb: 'new-tmdb' } });
  assert.equal(f.read().apiKeys.tmdb, 'new-tmdb');
  assert.equal(f.read().clearedCredentials, undefined);
});

test('settings migration: failed backup or failed write leaves the original file intact', t => {
  const f = fixture(t);
  f.write(oldSettings(f, 'v1.0.3-beta.2'));
  const original = fs.readFileSync(f.file, 'utf8');
  const blocked = path.join(f.configDir, 'settings-backups');
  fs.writeFileSync(blocked, 'not a directory');
  const errors = [];
  t.mock.method(console, 'error', (...args) => errors.push(args.join(' ')));

  const c = new ConfigStore(f.configDir);
  assertCredentials(c.get());
  assert.equal(fs.readFileSync(f.file, 'utf8'), original);
  assert.throws(() => c.save({ cleanupJunkFiles: false }), /back up settings/);
  assert.equal(fs.readFileSync(f.file, 'utf8'), original);
  assert.equal(c.get().cleanupJunkFiles, true, 'failed save does not change in-memory state');

  fs.unlinkSync(blocked);
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', function (from, to) {
    if (String(to) === f.file) throw Object.assign(new Error('simulated write failure'), { code: 'EACCES' });
    return rename.call(fs, from, to);
  });
  assert.throws(() => c.save({ cleanupJunkFiles: false }), /Could not save settings/);
  assert.equal(fs.readFileSync(f.file, 'utf8'), original);
  assert.deepEqual(fs.readdirSync(f.configDir).filter(n => n.includes('.ms-tmp-')), []);
  mock.mock.restore();

  c.save({ cleanupJunkFiles: false });
  assertCredentials(f.read());
  assert.equal(f.read().cleanupJunkFiles, false);
  assert.ok(errors.length > 0);
});

test('settings startup: corrupt file is never overwritten and can recover from backup', t => {
  const f = fixture(t);
  f.write(oldSettings(f, 'v1.0.3-beta.2'));
  new ConfigStore(f.configDir);
  fs.writeFileSync(f.file, '{broken');
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  const c = new ConfigStore(f.configDir);
  assert.equal(fs.readFileSync(f.file, 'utf8'), '{broken');
  assert.throws(() => c.save({ cleanupJunkFiles: false }), /cannot be read/);
  assert.equal(fs.readFileSync(f.file, 'utf8'), '{broken');
  assert.equal(c.checkOnStartup().missingFields.length, 12);
  c.restoreMissingSecrets();
  assertCredentials(f.read());
  assert.ok(f.snapshots().some(p => fs.readFileSync(p, 'utf8') === '{broken'));
});

test('settings recovery: warns at startup and restores only missing keys from existing automatic backups', async t => {
  const f = fixture(t);
  const saved = oldSettings(f, 'v1.0.3-beta.3');
  const backupFile = path.join(f.backupDir, 'media-suite-backup-2026-12-29_23-00-00.json');
  fs.writeFileSync(backupFile, JSON.stringify({
    format: 'media-suite-backup', schemaVersion: 1, createdAt: new Date().toISOString(),
    includeApiKeys: true, settings: saved
  }));
  const wiped = { ...saved, ...blankCredentials() };
  wiped.apiKeys = { ...wiped.apiKeys, tmdb: 'newer-tmdb' };
  wiped.ollamaModel = 'current-model';
  f.write(wiped);
  const { app, call } = await serve(t, f);
  const before = fs.readFileSync(f.file, 'utf8');
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  app.config.checkOnStartup();
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0].includes('test-plex'), 'warning does not log secret values');
  assert.equal(fs.readFileSync(f.file, 'utf8'), before);

  const status = await call('/api/settings/recovery');
  assert.equal(status.data.missingFields.length, 11);
  assert.ok(!JSON.stringify(status.data).includes('test-metron-password'));
  assert.equal((await call('/api/settings/recovery', { backupId: '../../etc/passwd' })).status, 404);

  // Automatic retention must keep a backup that is still needed for recovery.
  const old = new Date(Date.now() - 10 * 86400000);
  fs.utimesSync(backupFile, old, old);
  const manager = new BackupManager({ configStore: app.config });
  manager.pruneBackups(f.backupDir, 7);
  // The upgrade itself also created a snapshot, which still contains the old keys.

  const restored = await call('/api/settings/recovery', {});
  assert.equal(restored.status, 200);
  assert.equal(restored.data.restored.length, 11);
  const expected = browser.credentials();
  expected.apiKeys.tmdb = 'newer-tmdb';
  assertCredentials(f.read(), expected);
  assert.equal(f.read().ollamaModel, 'current-model');
  assert.equal((await call('/api/settings/recovery')).data.warning, false);
});

test('settings restore and pruning: redacted backups cannot erase keys or remove the last recovery copy', t => {
  const f = fixture(t);
  f.write(oldSettings(f, 'v1.0.3-beta.3'));
  const c = new ConfigStore(f.configDir);
  const manager = new BackupManager({ configStore: c });
  const good = manager.backupNow({ includeApiKeys: true });
  const redacted = manager.backupNow({ includeApiKeys: false });
  assert.notEqual(good.filename, redacted.filename);
  manager.restoreBackup(redacted.filePath);
  assertCredentials(f.read());

  for (const p of f.snapshots()) fs.unlinkSync(p);
  f.write({ ...f.read(), ...blankCredentials() });
  const lost = new ConfigStore(f.configDir);
  const bm = new BackupManager({ configStore: lost });
  const old = new Date(Date.now() - 10 * 86400000);
  fs.utimesSync(good.filePath, old, old);
  bm.pruneBackups(f.backupDir, 7);
  assert.ok(fs.existsSync(good.filePath));
});

test('settings environment: container variables do not override saved settings', async t => {
  const f = fixture(t);
  f.write(oldSettings(f, 'v1.0.3-beta.3'));
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env, CONFIG_DIR: f.configDir, MEDIA_ROOT: f.mediaRoot, PORT: '0', HOST: '127.0.0.1',
      OLLAMA_URL: 'http://127.0.0.1:1/env-ollama', OLLAMA_MODEL: 'env-model',
      WHISPER_URL: 'http://127.0.0.1:1/env-whisper', UMASK: '000'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error('Server did not start: ' + out)), 10000);
      child.stdout.on('data', d => {
        out += d;
        if (out.includes('Listening on')) { clearTimeout(timer); resolve(); }
      });
      child.stderr.on('data', d => { out += d; });
      child.on('exit', code => { clearTimeout(timer); reject(new Error('Server exited ' + code + ': ' + out)); });
    });
    const disk = f.read();
    assertCredentials(disk);
    assert.equal(disk.ollamaUrl, 'http://custom-ollama:11434');
    assert.equal(disk.ollamaModel, 'custom-model');
    assert.equal(disk.whisperUrl, 'http://custom-whisper:9000');
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise(r => child.once('exit', r));
      child.kill('SIGTERM');
      await exited;
    }
  }
});

test('headless Chrome: Settings keeps untouched credentials, supports explicit clearing, and blocks saves before loading', { timeout: 60000 }, async t => {
  if (!chrome || typeof WebSocket === 'undefined') { t.skip('Chrome unavailable'); return; }
  const f = fixture(t);
  const b = await browser.start(root, oldSettings(f, 'v1.0.3-beta.3'));
  try {
    b.evaluate && await b.evaluate('window.confirm = () => true');
    const initial = await b.values();
    for (const [id, p] of Object.entries(browser.fields)) assert.equal(initial[id], browser.get(browser.credentials(), p), id);

    await b.evaluate("document.querySelector('#viewSettings [data-save]').click()");
    await browser.sleep(800);
    assertCredentials(b.disk());

    // Even if the browser or an older form submits blank fields, saved credentials remain.
    await b.evaluate(JSON.stringify(Object.keys(browser.fields)) + ".forEach(id => { document.getElementById(id) && (document.getElementById(id).value = ''); })");
    await b.evaluate("document.querySelector('#viewSettings [data-save]').click()");
    await browser.sleep(800);
    assertCredentials(b.disk());
    await b.evaluate("document.getElementById('btnSaveSettings').click()");
    await browser.sleep(800);
    assertCredentials(b.disk());

    await b.open();
    await b.evaluate("document.getElementById('setKeyTmdb').value = 'changed-in-browser'; document.getElementById('btnSaveSettings').click()");
    await browser.sleep(800);
    assert.equal(b.disk().apiKeys.tmdb, 'changed-in-browser');

    await b.evaluate("window.confirm = () => false; [...document.querySelectorAll('[data-clear-secret]')].find(x => x.dataset.clearSecret === 'setPlexToken').click()");
    await browser.sleep(200);
    assert.equal(b.disk().plex.token, 'test-plex');
    await b.evaluate("window.confirm = () => true; [...document.querySelectorAll('[data-clear-secret]')].find(x => x.dataset.clearSecret === 'setPlexToken').click()");
    await browser.sleep(300);
    assert.equal(b.disk().plex.token, '');
    await b.evaluate("document.getElementById('btnSaveSettings').click()");
    await browser.sleep(800);
    assert.equal(b.disk().plex.token, '', 'later save does not undo an explicit clear');
    assert.equal(b.disk().metronPassword, 'test-metron-password');

    if (process.env.MEDIA_SUITE_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.MEDIA_SUITE_SCREENSHOT_DIR, { recursive: true });
      await b.evaluate("document.getElementById('setKeyTmdb').scrollIntoView({block:'center'})");
      const shot = await b.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(process.env.MEDIA_SUITE_SCREENSHOT_DIR, 'settings-preserved.png'), Buffer.from(shot.data, 'base64'));
    }
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }

  const failed = await browser.start(root, oldSettings(f, 'v1.0.3-beta.3'), {
    init: "const originalFetch=window.fetch;window.fetch=async(u,o)=>{if(String(u)==='/api/settings'&&(!o||!o.method||o.method==='GET'))throw new Error('simulated load failure');return originalFetch(u,o);};"
  });
  try {
    const before = fs.readFileSync(failed.file, 'utf8');
    await failed.evaluate("document.getElementById('btnSaveSettings').click()");
    await failed.evaluate("document.querySelector('#viewSettings [data-save]').click()");
    await browser.sleep(600);
    assertCredentials(failed.disk());
    assert.equal(fs.readFileSync(failed.file, 'utf8'), before);
    assert.equal(await failed.evaluate("!document.getElementById('settingsLoadWarning').classList.contains('hidden')"), true);

    await failed.evaluate("document.getElementById('btnReloadSettings').click()");
    await browser.sleep(100);
    // The injected failure remains active; direct API saving is covered separately.
    assertCredentials(failed.disk());
  } finally {
    await failed.close();
  }
});

test('headless Chrome: Settings shows missing-key warning and restores keys in one click', { timeout: 60000 }, async t => {
  if (!chrome || typeof WebSocket === 'undefined') { t.skip('Chrome unavailable'); return; }
  const f = fixture(t);
  const saved = oldSettings(f, 'v1.0.3-beta.3');
  const wiped = { ...saved, ...blankCredentials() };
  delete wiped.backup;
  const b = await browser.start(root, wiped, {
    before: ({ backupDir }) => {
      fs.mkdirSync(backupDir, { recursive: true });
      fs.writeFileSync(path.join(backupDir, 'media-suite-backup-previous.json'), JSON.stringify({
        format: 'media-suite-backup', createdAt: new Date().toISOString(), includeApiKeys: true, settings: saved
      }));
    }
  });
  try {
    assert.equal(b.count(), 0, 'startup warning does not automatically change settings');
    await b.evaluate("window.MediaSuiteProtection.refreshRecovery()");
    assert.equal(await b.evaluate("!document.getElementById('settingsRecovery').classList.contains('hidden')"), true);
    assert.match(await b.evaluate("document.getElementById('settingsRecovery').textContent"), /Some saved keys or passwords are missing/);
    if (process.env.MEDIA_SUITE_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.MEDIA_SUITE_SCREENSHOT_DIR, { recursive: true });
      await b.evaluate("document.getElementById('settingsRecovery').scrollIntoView({block:'start'})");
      const shot = await b.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(process.env.MEDIA_SUITE_SCREENSHOT_DIR, 'settings-recovery.png'), Buffer.from(shot.data, 'base64'));
    }
    await b.evaluate("document.getElementById('btnRestoreMissingSecrets').click()");
    for (let i = 0; i < 50 && b.count() !== 12; i++) await browser.sleep(50);
    await browser.sleep(300);
    assertCredentials(b.disk());
    const values = await b.values();
    for (const [id, p] of Object.entries(browser.fields)) assert.equal(values[id], browser.get(browser.credentials(), p), id);
    assert.equal(await b.evaluate("document.getElementById('settingsRecovery').classList.contains('hidden')"), true);
    await b.evaluate("document.getElementById('btnSaveSettings').click()");
    await browser.sleep(700);
    assertCredentials(b.disk());
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});
