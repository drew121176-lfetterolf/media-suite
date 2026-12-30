'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApp } = require('../src/server');
const { cleanupTemp } = require('./helpers/cleanup');
const browser = require('./helpers/settings-browser');

const keys = ['sonarr', 'radarr', 'lidarr', 'deluge', 'prowlarr'];
const names = { sonarr: 'Sonarr', radarr: 'Radarr', lidarr: 'Lidarr', deluge: 'Deluge', prowlarr: 'Prowlarr' };
const versions = { sonarr: '4.0.14.2939', radarr: '5.14.0.9383', lidarr: '2.0.4.4804', prowlarr: '1.28.2.4885' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function mockServices() {
  const m = { modes: Object.fromEntries(keys.map(k => [k, 'ok'])), calls: [], expireDeluge: false };
  m.server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const u = new URL(req.url, 'http://localhost');
    const k = u.pathname.split('/')[1];
    const body = raw ? JSON.parse(raw) : null;
    m.calls.push({ k, path: u.pathname, method: req.method, key: req.headers['x-api-key'], body, cookie: req.headers.cookie });
    const send = (status, data, headers = {}) => {
      if (res.destroyed) return;
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(typeof data === 'string' ? data : JSON.stringify(data));
    };
    const mode = m.modes[k];
    if (mode === 'hang') return;
    if (mode === 'fail') return send(500, { message: 'offline' });
    if (mode === 'html') return send(200, '<html>not an API</html>');
    if (k === 'deluge' && u.pathname === '/deluge/json') {
      if (body.method === 'auth.login') {
        const ok = body.params[0] === 'secret-deluge';
        return send(200, { id: body.id, result: ok, error: null }, ok ? { 'Set-Cookie': '_session_id=mock-session; Path=/' } : {});
      }
      if (m.expireDeluge) {
        m.expireDeluge = false;
        return send(200, { id: body.id, result: null, error: { code: 1, message: 'Not authenticated' } });
      }
      if (req.headers.cookie !== '_session_id=mock-session') return send(200, { id: body.id, result: null, error: { code: 1, message: 'Not authenticated' } });
      if (body.method === 'web.connected') return send(200, { id: body.id, result: mode !== 'disconnected', error: null });
      if (body.method === 'daemon.info') return send(200, { id: body.id, result: '2.1.1', error: null });
      return send(200, { id: body.id, result: { torrents: {} }, error: null });
    }
    if (!keys.includes(k)) return send(404, {});
    if (req.headers['x-api-key'] !== 'secret-' + k) return send(401, { message: 'Unauthorized' });
    const api = k === 'sonarr' || k === 'radarr' ? 'v3' : 'v1';
    if (u.pathname === '/' + k + '/api/' + api + '/system/status') {
      return send(200, { appName: mode === 'wrong-app' ? 'Other' : names[k], version: versions[k] });
    }
    return send(200, []);
  });
  await new Promise(r => m.server.listen(0, '127.0.0.1', r));
  m.base = 'http://127.0.0.1:' + m.server.address().port;
  m.settings = enabled => {
    const s = { arr: {} };
    for (const k of keys) {
      const on = !enabled || enabled.includes(k);
      const url = m.base + '/' + k;
      if (k === 'deluge') s.deluge = { url, password: on ? 'secret-deluge' : '' };
      else s.arr[k] = { url, apiKey: on ? 'secret-' + k : '' };
    }
    return s;
  };
  m.close = () => new Promise(r => { m.server.close(r); m.server.closeAllConnections(); });
  return m;
}

async function fixture(t, enabled, extra = {}) {
  const m = await mockServices();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-status-'));
  const configDir = path.join(tmp, 'config'), mediaRoot = path.join(tmp, 'media');
  fs.mkdirSync(configDir); fs.mkdirSync(mediaRoot);
  const initial = enabled === undefined ? {} : m.settings(enabled);
  const file = path.join(configDir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ ...initial, backup: { dir: path.join(tmp, 'backups'), autoEnabled: false } }));
  const app = createApp({
    configDir, mediaRoot, skipConnectivity: true, connectionTimeoutMs: 250,
    fetchFn: extra.fetchFn || fetch, docker: { socketPath: path.join(tmp, 'none.sock') }
  });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const call = async (url = '/api/status/connections', body) => {
    const res = await fetch(base + url, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  t.after(async () => {
    app.server.closeAllConnections();
    await app.close();
    await m.close();
    await cleanupTemp(tmp);
  });
  return { m, app, call, file, disk: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

test('connection status: all saved services use cheap read-only checks', async t => {
  const f = await fixture(t, null);
  const before = fs.readFileSync(f.file, 'utf8');
  const { connections: c } = await f.call();
  for (const k of keys) {
    assert.equal(c[k].state, 'connected', k);
    assert.equal(c[k].ok, true);
    if (k !== 'deluge') {
      const calls = f.m.calls.filter(x => x.k === k);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].path, '/' + k + '/api/' + (k === 'sonarr' || k === 'radarr' ? 'v3' : 'v1') + '/system/status');
      assert.equal(calls[0].key, 'secret-' + k);
      assert.match(c[k].label, /^v\d/);
    }
  }
  assert.deepEqual(f.m.calls.filter(x => x.k === 'deluge').map(x => x.body.method), ['auth.login', 'web.connected']);
  assert.equal(c.deluge.label, 'Connected');
  assert.equal(fs.readFileSync(f.file, 'utf8'), before);
  for (const k of keys) assert.ok(!JSON.stringify(c).includes('secret-' + k));

  f.m.calls.length = 0;
  f.m.expireDeluge = true;
  await f.call();
  assert.deepEqual(f.m.calls.filter(x => x.k === 'deluge').map(x => x.body.method), ['web.connected', 'auth.login', 'web.connected']);
});

test('connection status: unconfigured default services stay unconfigured and make no requests', async t => {
  const f = await fixture(t, undefined);
  const { connections } = await f.call();
  for (const k of keys) {
    assert.equal(connections[k].state, 'unconfigured');
    assert.equal(connections[k].configured, false);
  }
  assert.equal(f.m.calls.length, 0);
});

test('connection status: rejected credentials and service failures are errors, not unconfigured', async t => {
  const f = await fixture(t, null);
  await f.call('/api/settings', { arr: { sonarr: { apiKey: 'wrong-sonarr-key' } }, deluge: { password: 'wrong-deluge-password' } });
  f.m.modes.radarr = 'fail';
  f.m.modes.lidarr = 'html';
  f.m.modes.prowlarr = 'wrong-app';
  const { connections: c } = await f.call();
  for (const k of keys) {
    assert.equal(c[k].state, 'error', k);
    assert.ok(c[k].error);
  }
  assert.match(c.sonarr.error, /401/);
  assert.match(c.deluge.error, /password rejected/);
  assert.match(c.radarr.error, /500/);
  assert.match(c.lidarr.error, /unexpected response/);
  assert.match(c.prowlarr.error, /not Prowlarr/);

  await f.call('/api/settings', { arr: { sonarr: { url: '' } }, deluge: { password: 'secret-deluge' } });
  f.m.modes.deluge = 'disconnected';
  const again = (await f.call()).connections;
  assert.equal(again.sonarr.state, 'error');
  assert.match(again.sonarr.error, /URL is missing/);
  assert.equal(again.deluge.state, 'error');
  assert.match(again.deluge.error, /daemon/);

  await f.call('/api/settings/clear-secret', { field: 'arr.radarr.apiKey', confirm: true });
  assert.equal((await f.call()).connections.radarr.state, 'unconfigured');
  await f.call('/api/settings', { arr: { lidarr: { apiKey: '' } }, deluge: { password: '' } });
  assert.equal(f.disk().arr.lidarr.apiKey, 'secret-lidarr');
  assert.equal(f.disk().deluge.password, 'secret-deluge');
  assert.equal((await f.call()).connections.lidarr.state, 'error');
});

test('connection status: hanging service times out without blocking other services', async t => {
  const f = await fixture(t, ['sonarr', 'radarr', 'deluge']);
  f.m.modes.deluge = 'hang';
  const start = Date.now();
  const { connections: c } = await f.call();
  assert.ok(Date.now() - start < 2000);
  assert.equal(c.sonarr.state, 'connected');
  assert.equal(c.radarr.state, 'connected');
  assert.equal(c.deluge.state, 'error');
  assert.match(c.deluge.error, /did not respond/);
  assert.equal(c.lidarr.state, 'unconfigured');
  assert.equal(c.prowlarr.state, 'unconfigured');
});

test('connection status: unsaved test values can be checked without saving or losing credentials', async t => {
  const f = await fixture(t, ['sonarr']);
  const before = fs.readFileSync(f.file, 'utf8');
  const draft = (await f.call('/api/status/connections', {
    service: 'radarr', settings: { arr: { radarr: { apiKey: 'secret-radarr' }, sonarr: { apiKey: '' } } }
  })).connections;
  assert.equal(draft.radarr.state, 'connected');
  assert.equal(draft.radarr.unsaved, true);
  assert.equal(draft.sonarr.state, 'connected');
  assert.equal((await f.call()).connections.radarr.state, 'unconfigured');
  assert.equal(fs.readFileSync(f.file, 'utf8'), before);
});

test('connection status: network errors are reported as errors and secrets are redacted', async t => {
  const f = await fixture(t, ['sonarr'], { fetchFn: async () => { throw new Error('Unexpected failure secret-sonarr'); } });
  const c = (await f.call()).connections;
  assert.equal(c.sonarr.state, 'error');
  assert.ok(!c.sonarr.error.includes('secret-sonarr'));
});

const chrome = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => p && fs.existsSync(p));

test('headless Chrome: header shows green, red and gray and refreshes after save, test and timer', { timeout: 60000 }, async t => {
  if (!chrome || typeof WebSocket === 'undefined') { t.skip('Chrome unavailable'); return; }
  const m = await mockServices();
  let b;
  t.after(async () => {
    try { if (b) { b.app.server.closeAllConnections(); await b.close(); } }
    finally { await m.close(); }
  });
  m.modes.radarr = 'fail';
  m.modes.deluge = 'disconnected';
  const init = [
    'window.__intervals = window.__intervals || {};',
    'const originalInterval = window.setInterval;',
    'window.setInterval = function(fn, ms, ...args) { if (ms === 60000) window.__intervals[ms] = fn; return originalInterval.call(window, fn, ms, ...args); };',
    'window.__statusRequests = 0;',
    'const originalFetch = window.fetch;',
    'window.fetch = function(url, opts) { if (String(url) === "/api/status/connections") window.__statusRequests++; return originalFetch.call(window, url, opts); };'
  ].join('\n');
  b = await browser.start(path.join(__dirname, '..'), m.settings(['sonarr', 'radarr', 'lidarr', 'deluge']), { fetchFn: fetch, connectionTimeoutMs: 1000, init });
  const ev = b.evaluate;
  const state = k => ev("document.getElementById('pill" + names[k] + "').dataset.state");
  const wait = async (fn, message) => {
    for (let i = 0; i < 100; i++) {
      if (await fn()) return;
      await sleep(50);
    }
    throw new Error('Timed out waiting for ' + message);
  };
  const expect = (k, s) => wait(async () => (await state(k)) === s, k + ' ' + s);
  const click = selector => ev("document.querySelector(" + JSON.stringify(selector) + ").click()");
  const visible = id => ev("!document.getElementById('" + id + "').classList.contains('hidden')");

  await expect('sonarr', 'connected');
  await expect('radarr', 'error');
  await expect('lidarr', 'connected');
  await expect('deluge', 'error');
  await expect('prowlarr', 'unconfigured');
  const visual = await ev("Object.fromEntries(['Sonarr','Radarr','Prowlarr'].map(n => { const p=document.getElementById('pill'+n); return [n,{cls:p.className,text:p.textContent,title:p.title,color:getComputedStyle(p).color}]; }))");
  assert.equal(visual.Sonarr.text, 'Sonarr: v4.0.14');
  assert.equal(visual.Sonarr.color, 'rgb(52, 211, 153)');
  assert.equal(visual.Radarr.color, 'rgb(248, 113, 113)');
  assert.match(visual.Radarr.title, /HTTP 500/);
  assert.equal(visual.Prowlarr.text, 'Prowlarr');
  assert.notEqual(visual.Prowlarr.color, visual.Sonarr.color);
  assert.notEqual(visual.Prowlarr.color, visual.Radarr.color);

  if (process.env.MEDIA_SUITE_HEADER_SCREENSHOT) {
    await click('[data-tab="movies"]');
    await ev("document.getElementById('pillRadarr').scrollIntoView()");
    await b.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 500, deviceScaleFactor: 1, mobile: false });
    await sleep(150);
    const shot = await b.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1440, height: 220, scale: 1 } });
    fs.mkdirSync(path.dirname(process.env.MEDIA_SUITE_HEADER_SCREENSHOT), { recursive: true });
    fs.writeFileSync(process.env.MEDIA_SUITE_HEADER_SCREENSHOT, Buffer.from(shot.data, 'base64'));
  }

  // Green opens the app; red shows its error and opens the corresponding settings.
  await click('#pillSonarr');
  assert.equal(await visible('viewSonarr'), true);
  await sleep(150);
  assert.equal(await state('sonarr'), 'connected');
  await click('#pillRadarr');
  assert.equal(await visible('viewSettings'), true);
  assert.equal(await visible('viewSonarr'), false);
  assert.match(await ev("document.getElementById('connectionStatusNotice').textContent"), /Radarr.*HTTP 500/);
  assert.equal(await visible('connectionStatusNotice'), true);
  await click('#pillProwlarr');
  assert.equal(await visible('viewSettings'), true);
  assert.equal(await ev("document.getElementById('setProwlarrUrl').closest('.conn-card').classList.contains('connection-focus')"), true);

  // Saving a new key updates the header immediately; blank fields preserve other keys.
  await ev("document.getElementById('setProwlarrKey').value='secret-prowlarr'; document.getElementById('setSonarrKey').value=''; 0");
  await click('[data-save]');
  await expect('prowlarr', 'connected');
  assert.equal(b.disk().arr.sonarr.apiKey, 'secret-sonarr');
  assert.equal(b.disk().deluge.password, 'secret-deluge');

  await click('#pillDeluge');
  m.modes.deluge = 'ok';
  m.modes.radarr = 'ok';
  await click('[data-test="radarr"]');
  await expect('radarr', 'connected');
  await expect('deluge', 'connected');

  await click('#pillDeluge');
  assert.equal(await visible('viewDownloads'), true);
  await click('#pillProwlarr');
  assert.equal(await visible('viewDownloads'), true);

  // Keyboard activation and clearing a credential with confirmation.
  await ev("document.getElementById('pillLidarr').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
  assert.equal(await visible('viewLidarr'), true);

  // Unsaved test values are reflected without writing settings.
  await click('#btnViewSettings');
  await ev("document.getElementById('setLidarrKey').value='wrong-lidarr'; 0");
  await click('[data-test="lidarr"]');
  await expect('lidarr', 'error');
  assert.match(await ev("document.getElementById('pillLidarr').textContent"), /unsaved/);
  assert.equal(b.disk().arr.lidarr.apiKey, 'secret-lidarr');
  await ev("document.getElementById('setLidarrKey').value='secret-lidarr'; 0");

  await ev("window.confirm=()=>true; 0");
  await click('[data-clear-secret="setProwlarrKey"]');
  await expect('prowlarr', 'unconfigured');
  await expect('lidarr', 'connected');

  assert.equal(await ev("typeof window.__intervals[60000]"), 'function');
  m.modes.sonarr = 'fail';
  await ev("window.__intervals[60000](); 0");
  await expect('sonarr', 'error');

  // A saved connection is restored on reload and remains saved.
  m.modes.sonarr = 'ok';
  await b.open();
  await expect('sonarr', 'connected');
  assert.equal(b.disk().arr.lidarr.apiKey, 'secret-lidarr');
  assert.deepEqual(b.errors, []);
});
