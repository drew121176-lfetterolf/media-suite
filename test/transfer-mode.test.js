'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { createApp } = require('../src/server');
const { ConfigStore, DEFAULT_SETTINGS } = require('../src/core/config');
const { BackupManager } = require('../src/core/backup');
const { SuiteCache } = require('../src/core/cache');
const { moveOrLink, applyRenamePlan, undoBatch } = require('../src/core/file-ops');
const { convertSingleCbr, writeStoreZip } = require('../src/core/cbr-converter');

const sleep = ms => new Promise(r => setTimeout(r, ms));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-transfer-'));
  const media = path.join(root, 'media');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(media); fs.mkdirSync(configDir);
  const cleanups = [];
  t.after(async () => {
    t.mock.restoreAll();
    for (const fn of cleanups.reverse()) await fn();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const put = (rel, content = 'original media content') => {
    const p = path.join(media, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    return p;
  };
  const at = rel => path.join(media, rel);
  return { root, media, configDir, put, at, cleanups };
}

function spyFs(t) {
  const calls = { copy: [], rename: [], link: [] };
  for (const [key, fn] of [['copy', 'copyFileSync'], ['rename', 'renameSync'], ['link', 'linkSync']]) {
    const original = fs[fn];
    t.mock.method(fs, fn, function (a, b, ...rest) {
      calls[key].push([String(a), String(b)]);
      return original.call(fs, a, b, ...rest);
    });
  }
  return calls;
}
function clear(calls) { calls.copy.length = 0; calls.rename.length = 0; calls.link.length = 0; }

function exdev() {
  return Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
}

test('transfer migration: old defaults switch once to Safe Move and preserve every other setting', t => {
  for (const [version, mode] of [[2, 'move'], [3, 'move'], [2, 'atomic'], [2, 'rename'], [3, 'rename']]) {
    const f = fixture(t);
    const file = path.join(f.configDir, 'settings.json');
    const saved = {
      settingsVersion: version,
      mode,
      cleanupEmptyFolders: false,
      cleanupJunkFiles: false,
      writeComicInfo: false,
      apiKeys: { tmdb: 'test-key' },
      templates: { tv: 'custom/{series}.{ext}' },
      customSetting: { keep: ['a', 'b'] },
      outputMode: { tv: 'library' }
    };
    fs.writeFileSync(file, JSON.stringify(saved));
    const logs = [];
    const log = t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
    const first = new ConfigStore(f.configDir);
    assert.equal(first.get().mode, 'move');
    const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(disk.settingsVersion, 4);
    assert.equal(disk.mode, 'move');
    assert.equal(disk.transferModeMigratedV103, true);
    for (const key of ['cleanupEmptyFolders', 'cleanupJunkFiles', 'writeComicInfo', 'customSetting']) {
      assert.deepEqual(disk[key], saved[key]);
    }
    assert.equal(disk.apiKeys.tmdb, 'test-key');
    assert.equal(disk.templates.tv, 'custom/{series}.{ext}');
    assert.equal(disk.outputMode.tv, 'library');
    const backups = fs.readdirSync(path.join(f.configDir, 'settings-backups'));
    assert.equal(backups.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.configDir, 'settings-backups', backups[0]), 'utf8')), saved);
    new ConfigStore(f.configDir);
    assert.equal(logs.filter(l => l.includes('Transfer Mode')).length, 1);

    // A deliberate choice of the legacy option after migration must survive restarts.
    first.update({ mode: 'atomic', transferModeMigratedV103: false });
    const restarted = new ConfigStore(f.configDir);
    assert.equal(restarted.get().mode, 'atomic');
    assert.equal(restarted.get().transferModeMigratedV103, true);
    assert.equal(logs.filter(l => l.includes('Transfer Mode')).length, 1);
    log.mock.restore();
  }
});

test('transfer migration: existing Hardlink choice is preserved; fresh installs default to Safe Move', t => {
  const f = fixture(t);
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  assert.equal(DEFAULT_SETTINGS.mode, 'move');
  const fresh = new ConfigStore(f.configDir);
  assert.equal(fresh.get().mode, 'move');
  fresh.save({});
  fresh.update({ mode: 'atomic' });
  assert.equal(new ConfigStore(f.configDir).get().mode, 'atomic');

  fs.writeFileSync(path.join(f.configDir, 'settings.json'), JSON.stringify({ settingsVersion: 2, mode: 'hardlink', learnMatches: false }));
  const linked = new ConfigStore(f.configDir);
  assert.equal(linked.get().mode, 'hardlink');
  assert.equal(linked.get().learnMatches, false);
  assert.equal(new ConfigStore(f.configDir).get().mode, 'hardlink');
  assert.equal(logs.filter(l => l.includes('Transfer Mode')).length, 0);
});

test('transfer migration: restoring an old backup migrates its mode; current backups keep legacy choice', t => {
  const f = fixture(t);
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  const configStore = new ConfigStore(f.configDir);
  const manager = new BackupManager({ configStore });
  const file = path.join(f.root, 'backup.json');
  fs.writeFileSync(file, JSON.stringify({
    format: 'media-suite-backup', includeApiKeys: true,
    settings: { mode: 'atomic', cleanupJunkFiles: false }
  }));
  manager.restoreBackup(file);
  assert.equal(configStore.get().mode, 'move');
  assert.equal(configStore.get().cleanupJunkFiles, false);
  assert.equal(logs.filter(l => l.includes('Transfer Mode')).length, 1);

  fs.writeFileSync(file, JSON.stringify({
    format: 'media-suite-backup', includeApiKeys: true,
    settings: { mode: 'atomic', transferModeMigratedV103: true }
  }));
  manager.restoreBackup(file);
  assert.equal(configStore.get().mode, 'atomic');
  assert.equal(logs.filter(l => l.includes('Transfer Mode')).length, 1);
});

test('Transfer Mode dropdown lists Safe Move, optional Hardlink, and Legacy Atomic Move', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const select = html.match(/<select id="setMode"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(select);
  const options = [...select[1].matchAll(/<option value="([^"]+)"([^>]*)>([^<]*)<\/option>/g)]
    .map(m => ({ value: m[1], attrs: m[2], label: m[3] }));
  assert.deepEqual(options.map(o => o.value), ['move', 'hardlink', 'atomic']);
  assert.equal(options[0].label, 'Safe Move (copy, verify, delete; recommended)');
  assert.match(options[0].attrs, /selected/);
  assert.match(options[1].label, /Hardlink \(optional/);
  assert.doesNotMatch(options[1].attrs, /selected/);
  assert.match(options[2].label, /Legacy Atomic Move/);
  assert.doesNotMatch(select[1], /instant on single \/media mount/);
});

function assertTransfer(calls, src, dest, expected) {
  const copied = calls.copy.some(([a]) => a === src);
  const linked = calls.link.some(([a]) => a === src);
  const renamed = calls.rename.some(([a, b]) => a === src && b === dest);
  if (expected === 'move') {
    assert.ok(copied, 'safe move copies ' + src);
    assert.equal(fs.existsSync(src), false);
  } else if (expected === 'atomic') {
    assert.ok(renamed, 'legacy move renames ' + src);
    assert.equal(copied, false);
    assert.equal(fs.existsSync(src), false);
  } else if (expected === 'copy') {
    assert.ok(copied, 'hardlink fallback copies ' + src);
    assert.equal(linked, false);
  } else if (expected === 'hardlink') {
    assert.ok(linked, 'hardlink links ' + src);
    assert.equal(copied, false);
  }
  assert.ok(fs.existsSync(dest));
}

test('backend honors every Transfer Mode for all six tabs, sidecars, holding, recycling, and undo', t => {
  const calls = spyFs(t);
  for (const mode of ['move', 'hardlink', 'atomic']) {
    for (const tab of ['movies', 'tv', 'anime', 'animeMovies', 'music', 'comics']) {
      const f = fixture(t);
      const cache = new SuiteCache(f.configDir);
      f.cleanups.push(() => cache.close());
      const settings = {
        mode, cleanupEmptyFolders: false, cleanupJunkFiles: false,
        qualityProtection: { enabled: true, holdingDir: f.at('Media/Holding'), recycleDir: f.at('Media/Recycle') }
      };
      const opts = { mediaRoot: f.media };
      const src = f.put('Media/in/file.mkv', 'middle-quality');
      const sub = f.put('Media/in/file.en.srt', 'subtitle');
      const dest = f.at(tab === 'music' ? 'Media/out/file [1080p].mp3' : 'Media/out/file [1080p].mkv');

      clear(calls);
      let r = applyRenamePlan([{ srcPath: src, destPath: dest, probe: { vf: '1080p' } }], settings, cache, tab, f.media, opts);
      assert.deepEqual(r.errors, []);
      assert.equal(r.operations[0].mode, mode);
      assertTransfer(calls, src, dest, mode);
      assert.equal(r.operations[0].sidecars[0].mode, mode);
      assertTransfer(calls, sub, f.at('Media/out/file [1080p].en.srt'), mode);

      const low = f.put('Media/in/low.mkv', 'low');
      clear(calls);
      r = applyRenamePlan([{ srcPath: low, destPath: dest, probe: tab === 'music' ? { ext: 'unknown' } : { vf: '720p' } }], settings, cache, tab, f.media, opts);
      assert.deepEqual(r.errors, []);
      assert.equal(r.held.length, 1);
      assert.equal(r.operations[0].mode, mode);
      assertTransfer(calls, low, r.held[0].holdDest, mode);

      const high = f.put('Media/in/high.mkv', 'high-quality');
      clear(calls);
      r = applyRenamePlan([{ srcPath: high, destPath: dest, probe: tab === 'music' ? { ext: 'flac', bitrate: 1000 } : { vf: '2160p' } }], settings, cache, tab, f.media, opts);
      assert.deepEqual(r.errors, []);
      assert.equal(r.upgraded.length, 1);
      const recycled = r.upgraded[0].recycledTo;
      if (mode === 'move') {
        assert.ok(calls.copy.some(([a, b]) => a === dest && b.startsWith(recycled + '.ms-tmp-')));
      } else if (mode === 'atomic') {
        assert.ok(calls.rename.some(([a, b]) => a === dest && b === recycled));
      } else {
        assert.ok(calls.link.some(([a, b]) => a === dest && b === recycled));
      }
      assert.ok(fs.existsSync(recycled));
      assertTransfer(calls, high, dest, mode);
      assert.equal(fs.readFileSync(recycled, 'utf8'), 'middle-quality');
      assert.equal(fs.readFileSync(dest, 'utf8'), 'high-quality');

      clear(calls);
      const undone = undoBatch(r.batchId, cache, settings, opts);
      assert.deepEqual(undone.errors, []);
      assert.equal(fs.readFileSync(dest, 'utf8'), 'middle-quality');
      assert.equal(fs.readFileSync(high, 'utf8'), 'high-quality');
      if (mode === 'atomic') assert.ok(calls.rename.some(([a, b]) => a === dest && b === high));
      if (mode === 'move') assert.ok(calls.copy.some(([a]) => a === dest));
    }
  }
});

async function startApp(f, extra = {}) {
  const app = createApp({
    configDir: f.configDir, mediaRoot: f.media, skipConnectivity: true,
    fetchFn: async () => { throw new Error('offline test'); },
    docker: { socketPath: path.join(f.root, 'none.sock') }, ...extra
  });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  f.cleanups.push(async () => {
    app.server.closeAllConnections();
    await app.close();
  });
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const call = async (url, body) => {
    const r = await fetch(base + url, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal(r.status, 200);
    return r.json();
  };
  return { app, base, call };
}

test('HTTP apply uses the saved Transfer Mode for Deluge-origin files and custom shares', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.configDir, 'settings.json'), JSON.stringify({ settingsVersion: 3, mode: 'move' }));
  t.mock.method(console, 'log', () => {});
  const { call } = await startApp(f);
  assert.equal((await call('/api/settings')).mode, 'move');
  const calls = spyFs(t);
  let n = 0;
  for (const mode of ['move', 'hardlink', 'atomic']) {
    await call('/api/settings', { mode, cleanupEmptyFolders: false, cleanupJunkFiles: false });
    for (const cross of [true, false]) {
      n++;
      const src = f.put('DelugeVPN/item-' + n + '.mkv', 'download ' + n);
      const dest = f.at((cross ? 'Video Editing/Needs To Be Edited/_TV' : 'DelugeVPN/sorted') + '/item-' + n + '.mkv');
      clear(calls);
      const r = await call('/api/apply', {
        tab: 'tv', items: [{ srcPath: src, destPath: dest, confidence: 'green' }]
      });
      assert.deepEqual(r.errors, []);
      const expected = cross && mode === 'atomic' ? 'move' : cross && mode === 'hardlink' ? 'copy' : mode;
      assert.equal(r.operations[0].mode, expected);
      assertTransfer(calls, src, dest, expected);
      assert.equal(fs.readFileSync(dest, 'utf8'), 'download ' + n);
      assert.equal(fs.existsSync(src), mode === 'hardlink');
    }
  }
});

test('legacy Atomic Move falls back to verified Safe Move under separate /media shares', t => {
  const f = fixture(t);
  // Redirect /media filesystem calls to a temporary tree without requiring access to the real mount.
  const map = p => typeof p === 'string' && (p === '/media' || p.startsWith('/media/'))
    ? f.media + p.slice('/media'.length) : p;
  for (const name of ['mkdirSync', 'statSync', 'lstatSync', 'unlinkSync', 'existsSync', 'openSync', 'readdirSync', 'realpathSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (p, ...rest) => {
      const result = original(map(p), ...rest);
      if (name === 'realpathSync' && typeof p === 'string' && (p === '/media' || p.startsWith('/media/'))) return p;
      return result;
    });
  }
  for (const name of ['copyFileSync', 'renameSync', 'linkSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (a, b, ...rest) => original(map(a), map(b), ...rest));
  }
  const calls = spyFs(t);
  f.put('DelugeVPN/a.mkv', 'aaa');
  const src = '/media/DelugeVPN/a.mkv';
  const dest = '/media/Video Editing/Needs To Be Edited/_TV/a.mkv';
  const r = moveOrLink(src, dest, 'atomic');
  assert.equal(r.actualMode, 'move');
  assert.equal(r.fallback, true);
  assert.equal(calls.rename.some(([a, b]) => a === src && b === dest), false);
  assert.equal(fs.readFileSync(f.at('Video Editing/Needs To Be Edited/_TV/a.mkv'), 'utf8'), 'aaa');

  const same = '/media/Video Editing/Done/a.mkv';
  clear(calls);
  assert.equal(moveOrLink(dest, same, 'atomic').actualMode, 'atomic');
  assert.equal(calls.copy.length, 0);

  const library = '/media/Media/Videos/TV/a.mkv';
  clear(calls);
  assert.equal(moveOrLink(same, library, 'atomic').actualMode, 'move');
  assert.ok(calls.copy.length > 0);

  // Quality protection also uses the fallback for holding and recycling.
  f.put('Media/Videos/TV/existing [1080p].mkv', 'existing');
  f.put('DelugeVPN/low.mkv', 'low');
  f.put('DelugeVPN/high.mkv', 'high');
  const settings = {
    mode: 'atomic',
    qualityProtection: {
      enabled: true,
      holdingDir: '/media/Video Editing/Needs To Be Edited/_Holding',
      recycleDir: '/media/Video Editing/Needs To Be Edited/_Recycle'
    }
  };
  const existing = '/media/Media/Videos/TV/existing [1080p].mkv';
  clear(calls);
  const low = applyRenamePlan([{ srcPath: '/media/DelugeVPN/low.mkv', destPath: existing, probe: { vf: '720p' } }], settings, null, 'tv');
  assert.deepEqual(low.errors, []);
  assert.equal(low.held.length, 1);
  assert.equal(low.operations[0].mode, 'move');
  assert.ok(calls.copy.some(([a]) => a === '/media/DelugeVPN/low.mkv'));

  clear(calls);
  const high = applyRenamePlan([{ srcPath: '/media/DelugeVPN/high.mkv', destPath: existing, probe: { vf: '2160p' } }], settings, null, 'tv');
  assert.deepEqual(high.errors, []);
  assert.equal(high.upgraded.length, 1);
  assert.equal(high.operations[0].mode, 'move');
  assert.equal(high.operations[0].recycledExisting.mode, 'move');
  assert.ok(calls.copy.some(([a]) => a === existing));
  assert.equal(fs.readFileSync(f.at('Media/Videos/TV/existing [1080p].mkv'), 'utf8'), 'high');
});

test('legacy Atomic Move: EXDEV falls back to Safe Move and failed verification keeps the original', t => {
  const f = fixture(t);
  const src = f.put('Media/in/a.mkv', 'abcdef');
  const dest = f.at('Media/out/a.mkv');
  const original = fs.renameSync;
  let fail = 'EXDEV';
  t.mock.method(fs, 'renameSync', (a, b) => {
    if (a === src && b === dest && fail) {
      if (fail === 'EXDEV') throw exdev();
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    }
    return original(a, b);
  });

  assert.throws(() => moveOrLink(src, dest, 'atomic', {
    mediaRoot: f.media,
    copyFn: (_s, tmp) => fs.writeFileSync(tmp, 'XXXXXX')
  }), /Checksum verification failed/);
  assert.equal(fs.readFileSync(src, 'utf8'), 'abcdef');
  assert.equal(fs.existsSync(dest), false);
  assert.deepEqual(fs.readdirSync(path.dirname(dest)), []);

  fail = 'EACCES';
  assert.throws(() => moveOrLink(src, dest, 'atomic', { mediaRoot: f.media }), /permission denied/);
  assert.equal(fs.readFileSync(src, 'utf8'), 'abcdef');

  fail = 'EXDEV';
  const r = moveOrLink(src, dest, 'atomic', { mediaRoot: f.media });
  assert.equal(r.actualMode, 'move');
  assert.equal(r.fallbackReason, 'EXDEV');
  assert.equal(fs.existsSync(src), false);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'abcdef');
});

test('failed quality upgrade restores the previous file from Recycle', t => {
  const f = fixture(t);
  const src = f.put('DelugeVPN/high.mkv', 'high');
  const dest = f.put('Media/movie.mkv', 'existing');
  const settings = {
    mode: 'move',
    qualityProtection: { enabled: true, holdingDir: f.at('Video Editing/_Holding'), recycleDir: f.at('Video Editing/_Recycle') }
  };
  const original = fs.copyFileSync;
  t.mock.method(fs, 'copyFileSync', (a, b, ...rest) => {
    if (a === src) throw new Error('simulated copy failure');
    return original(a, b, ...rest);
  });
  const r = applyRenamePlan([{ srcPath: src, destPath: dest, probe: { vf: '2160p' } }], settings, null, 'movies', f.media, { mediaRoot: f.media });
  assert.equal(r.errors.length, 1);
  assert.equal(r.upgraded.length, 0);
  assert.equal(fs.readFileSync(src, 'utf8'), 'high');
  assert.equal(fs.readFileSync(dest, 'utf8'), 'existing');
  assert.deepEqual(fs.readdirSync(f.at('Video Editing/_Recycle')), []);
});

test('CBR conversion uses Safe Move or selected legacy mode for original archives and backups', async t => {
  const f = fixture(t);
  const calls = spyFs(t);
  for (const mode of ['move', 'atomic']) {
    const src = f.put('Comics/cross-' + mode + '.cbr');
    writeStoreZip([{ arcName: '001.jpg', data: Buffer.from('image') }], src);
    const localBackup = f.at('ComicBackups/' + mode);
    clear(calls);
    await convertSingleCbr(src, { backupMode: 'backup', backupDir: localBackup, transferMode: mode, mediaRoot: f.media });
    assertTransfer(calls, src, path.join(localBackup, path.basename(src)), 'move');

    const swap = f.put('Comics/swap-' + mode + '.cbr');
    writeStoreZip([{ arcName: '001.jpg', data: Buffer.from('image') }], swap);
    clear(calls);
    await convertSingleCbr(swap, { backupMode: 'delete', transferMode: mode, mediaRoot: f.media });
    assertTransfer(calls, swap, swap.replace(/\.cbr$/, '.cbz'), mode);
  }
});

test('headless Chrome: migrated Transfer Mode dropdown saves and reloads every selection', { timeout: 60000 }, async t => {
  const chrome = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => p && fs.existsSync(p));
  if (!chrome || typeof WebSocket === 'undefined') { t.skip('Chrome or WebSocket is unavailable'); return; }
  const f = fixture(t);
  fs.writeFileSync(path.join(f.configDir, 'settings.json'), JSON.stringify({
    settingsVersion: 3, mode: 'move', ollamaUrl: 'http://mock.test/ollama'
  }));
  const { app, base } = await startApp(f);
  const profile = path.join(f.root, 'chrome');
  let proc, ws;
  try {
    proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1400,1000', '--force-device-scale-factor=1', 'about:blank'], { stdio: 'ignore' });
    let port;
    for (let i = 0; i < 100 && !port; i++) {
      try { port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch {}
      if (!port) await sleep(100);
    }
    assert.ok(port, 'Chrome started');
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
    ws = new WebSocket(targets.find(x => x.type === 'page').webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 0;
    const pending = new Map(), errors = [];
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    };
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
    const open = async () => {
      await send('Page.navigate', { url: 'about:blank' });
      await send('Page.navigate', { url: base + '/' });
      for (let i = 0; i < 100; i++) {
        try {
          if (await evaluate("document.readyState === 'complete' && document.getElementById('setOllamaUrl')?.value === 'http://mock.test/ollama' && !!window.MediaSuiteSyncTransferMode")) break;
        } catch {}
        await sleep(100);
      }
      await evaluate("document.getElementById('btnViewSettings').click()");
      await sleep(400);
    };
    await open();
    const initial = await evaluate("(()=>{const s=document.getElementById('setMode');return {value:s.value,options:[...s.options].map(o=>({value:o.value,label:o.textContent}))};})()");
    assert.equal(initial.value, 'move');
    assert.deepEqual(initial.options.map(o => o.value), ['move', 'hardlink', 'atomic']);

    if (process.env.MEDIA_SUITE_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.MEDIA_SUITE_SCREENSHOT_DIR, { recursive: true });
      const capture = async name => {
        const clip = await evaluate("(async()=>{const e=document.getElementById('setMode').closest('.settings-box');e.scrollIntoView({block:'center'});await new Promise(r=>setTimeout(r,100));const r=e.getBoundingClientRect();return {x:r.x+window.scrollX,y:r.y+window.scrollY,width:r.width,height:r.height,scale:1.5};})()");
        const shot = await send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true });
        fs.writeFileSync(path.join(process.env.MEDIA_SUITE_SCREENSHOT_DIR, name), Buffer.from(shot.data, 'base64'));
      };
      await capture('transfer-mode-settings.png');
      // Show all available choices in a second screenshot.
      await evaluate("document.getElementById('setMode').size=3");
      await capture('transfer-mode-options.png');
      await evaluate("document.getElementById('setMode').size=0");
    }

    for (const mode of ['hardlink', 'atomic', 'move']) {
      const result = await evaluate("(async()=>{const s=document.getElementById('setMode');s.value=" + JSON.stringify(mode) + ";s.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#viewSettings [data-save]').click();for(let i=0;i<50;i++){await new Promise(r=>setTimeout(r,50));const d=await (await fetch('/api/settings')).json();if(d.mode===" + JSON.stringify(mode) + ")break;}await new Promise(r=>setTimeout(r,250));return document.querySelector('input[name=dlMode]:checked')?.value;})()");
      assert.equal(result, mode);
      assert.equal(app.config.get().mode, mode);
      await open();
      assert.equal(await evaluate("document.getElementById('setMode').value"), mode);
    }

    // Downloads controls also update the Settings dropdown.
    await evaluate("(async()=>{const r=document.getElementById('dlModeAtomic');r.checked=true;r.dispatchEvent(new Event('change',{bubbles:true}));for(let i=0;i<50;i++){await new Promise(r=>setTimeout(r,40));if(document.getElementById('setMode').value==='atomic')break;}})()");
    assert.equal(app.config.get().mode, 'atomic');
    assert.equal(await evaluate("document.getElementById('setMode').value"), 'atomic');
    assert.deepEqual(errors, []);
  } finally {
    try { if (ws) ws.close(); } catch {}
    if (proc) {
      const exited = new Promise(r => proc.once('exit', r));
      proc.kill('SIGTERM');
      await Promise.race([exited, sleep(2000)]);
      if (proc.exitCode === null) proc.kill('SIGKILL');
    }
  }
});
