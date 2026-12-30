'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const { createApp } = require('../src/server');
const { testService, SERVICES } = require('../src/core/key-test');

const root = path.join(__dirname, '..');
const publicDir = path.join(root, 'public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const scripts = Object.fromEntries(fs.readdirSync(publicDir).filter(f => f.endsWith('.js'))
  .map(f => [f, fs.readFileSync(path.join(publicDir, f), 'utf8')]));
const services = Object.keys(SERVICES);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function calls(src) {
  const out = [];
  const re = /(?:(?<![\w$.])\$|getElementById|MediaSuiteDOM\.(?:byId|query|queryAll)|querySelector|querySelectorAll|\.closest|setPill|svcPill)\s*\(/g;
  for (const m of src.matchAll(re)) {
    let i = m.index + m[0].length, depth = 1, quote = null, arg = '';
    for (; i < src.length && depth; i++) {
      const c = src[i];
      if (quote) {
        arg += c;
        if (c === '\\') { arg += src[++i] || ''; continue; }
        if (c === quote) quote = null;
        continue;
      }
      if (c === "'" || c === '"' || c.charCodeAt(0) === 96) { quote = c; arg += c; continue; }
      if (c === '(' || c === '[' || c === '{') depth++;
      if (c === ')' || c === ']' || c === '}') depth--;
      if (!depth || (depth === 1 && c === ',')) break;
      arg += c;
    }
    out.push({ fn: m[0].replace(/\s*\($/, ''), arg: arg.trim(), line: src.slice(0, m.index).split('\n').length });
  }
  return out;
}

function audit(page, files) {
  const problems = [];
  const idList = [...page.replace(/<!--[\s\S]*?-->/g, '').matchAll(/\bid\s*=\s*["']([^"']+)["']/g)].map(m => m[1]);
  const ids = new Set(idList);
  const duplicates = idList.filter((id, i) => idList.indexOf(id) !== i);
  for (const id of new Set(duplicates)) problems.push('Duplicate id: ' + id);
  const generated = Object.values(files).join('\n');
  const all = page + '\n' + generated;
  const generatedIds = new Set([...generated.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)].map(m => m[1]));
  const tabs = require('../src/core/template-preview').TABS;
  const tabMatch = (files['app.js'] || '').match(/const TABS = (\{[^\n]+\});/);
  const tabNames = tabMatch ? vm.runInNewContext('(' + tabMatch[1] + ')') : {};

  const needId = (id, where) => {
    if (!ids.has(id) && !generatedIds.has(id)) problems.push(where + ': missing id ' + id);
  };
  const needSelector = (sel, where) => {
    const rest = sel.replace(/\[[^\]]+\]/g, attr => {
      const m = attr.match(/^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]$/);
      if (!m) { problems.push(where + ': unsupported selector ' + attr); return ''; }
      const name = m[1], val = m[2];
      const attrRe = new RegExp('(?:^|[\\s<])' + name + '(?=[\\s=>/])');
      if (!attrRe.test(all)) problems.push(where + ': missing attribute ' + name);
      if (val !== undefined && !all.includes(name + '="' + val + '"') && !all.includes(name + "='" + val + "'"))
        problems.push(where + ': missing attribute ' + attr);
      return '';
    });
    for (const m of rest.matchAll(/#([\w-]+)/g)) needId(m[1], where);
    const classes = new Set([...all.matchAll(/\bclass\s*=\s*["']([^"']*)["']/g)].flatMap(m => m[1].split(/\s+/)));
    for (const m of rest.matchAll(/\.([\w-]+)/g)) if (!classes.has(m[1])) problems.push(where + ': missing class ' + m[1]);
    for (const tag of rest.replace(/[.#][\w-]+/g, '').matchAll(/\b([a-zA-Z][\w-]*)\b/g)) {
      const t = new RegExp('<' + tag[1] + '(?:[\\s>/]|$)');
      if (!t.test(all) && !generated.includes("createElement('" + tag[1] + "')")) problems.push(where + ': missing tag ' + tag[1]);
    }
  };

  for (const [file, src] of Object.entries(files)) {
    for (const c of calls(src)) {
      const where = file + ':' + c.line;
      const isId = ['$', 'getElementById', 'MediaSuiteDOM.byId', 'setPill', 'svcPill'].includes(c.fn);
      const before = src.split('\n')[c.line - 1] || '';
      if (new RegExp('function\\s+' + c.fn.replace(/\W/g, '') + '\\s*\\(').test(before)) continue;
      const q = c.arg[0];
      const literal = (q === "'" || q === '"' || q.charCodeAt(0) === 96) && c.arg.at(-1) === q && !c.arg.slice(1, -1).includes(q);
      if (literal && !c.arg.includes('\u0024{')) {
        const value = c.arg.slice(1, -1);
        if (isId) needId(value, where); else needSelector(value, where);
        continue;
      }

      // Computed lookups are expanded explicitly. New unknown expressions fail the audit.
      const arg = c.arg;
      if (file === 'dom-safe.js' || ((file === 'app.js' || file === 'v103.js') && arg === 'id' && c.fn === 'MediaSuiteDOM.byId')) continue;
      if (arg === 'id' && file === 'app.js' && before.includes('const el = $(id)')) {
        for (const id of [...src.matchAll(/svcPill\('([^']+)'/g)]) needId(id[1], where);
        continue;
      }
      if (arg === 'id' && file === 'app.js' && c.fn === '$' && before.includes("$(id).addEventListener")) {
        const line = src.split('\n').slice(Math.max(0, c.line - 3), c.line - 1).join('\n');
        for (const m of line.matchAll(/'([^']+)'/g)) needId(m[1], where);
        continue;
      }
      if (arg === 'id' && file === 'v103.js') {
        for (const m of generated.matchAll(/setPill\('([^']+)'/g)) needId(m[1], where);
        continue;
      }
      if (arg === "'res-' + service") {
        for (const s of services) if (!ids.has('res-' + s)) problems.push(where + ': missing id res-' + s);
        continue;
      }
      if (arg === "'setDest' + TABS[t][0]" || arg === "'setTpl' + TABS[t][0]") {
        const prefix = arg.includes('setDest') ? 'setDest' : 'setTpl';
        for (const t of tabs) needId(prefix + tabNames[t][0], where);
        continue;
      }
      const tab = arg.match(/^'(dprev-|tprev-|key-)' \+ t$/);
      if (tab) { for (const t of tabs) needId(tab[1] + t, where); continue; }
      const dyn = arg.match(/^'([srl](?:Root|Prof)_)' \+ i$/);
      if (dyn) {
        if (!generated.includes('id="' + dyn[1] + '\u0024{idx}"')) problems.push(where + ': no generated id for ' + dyn[1]);
        continue;
      }
      if (arg === 'map[name]') {
        const m = src.match(/const map = (\{[^\n]+\});/);
        if (!m) problems.push(where + ': unknown view map');
        else for (const id of Object.values(vm.runInNewContext('(' + m[1] + ')'))) needId(id, where);
        continue;
      }
      if (arg === 'b.dataset.copy') {
        for (const m of all.matchAll(/data-copy="([^"]+)"/g)) needId(m[1], where);
        continue;
      }
      if (arg.includes('data-arr-tab=') && arg.includes('\u0024{name}')) {
        for (const s of ['sonarr', 'radarr', 'lidarr', 'downloads']) needSelector('[data-arr-tab="' + s + '"]', where);
        continue;
      }
      if (arg.includes('[data-') && arg.includes('\u0024{app}-sub]')) {
        for (const s of ['sonarr', 'radarr', 'lidarr']) needSelector('[data-' + s + '-sub]', where);
        continue;
      }
      problems.push(where + ': unchecked dynamic lookup ' + c.fn + '(' + arg + ')');
    }
  }
  const buttons = [...page.matchAll(/<button\b[^>]*\bdata-test="([^"]+)"[^>]*>/g)].map(m => m[1]);
  for (const s of buttons) if (!ids.has('res-' + s)) problems.push('Test button ' + s + ' has no result element');
  for (const s of services) if (!buttons.includes(s)) problems.push('No Test button for ' + s);
  return problems;
}

test('frontend audit: every DOM lookup resolves to index.html or generated markup', () => {
  assert.deepEqual(audit(html, scripts), []);
  const loaded = [...html.matchAll(/<script\s+src="\/([^"?]+)(?:\?[^"]*)?"/g)].map(m => m[1]);
  assert.deepEqual(loaded, ['dom-safe.js', 'settings-protection.js', 'app.js', 'v103.js', 'key-import.js', 'connection-status.js']);
  for (const f of loaded) assert.ok(scripts[f], f + ' exists');
});

test('frontend audit fails when an id or selector target is removed', () => {
  const broken = html.replace('id="res-ollama"', 'id="removed-ollama"');
  assert.ok(audit(broken, scripts).some(p => p.includes('res-ollama')));
  const brokenJs = { ...scripts, 'extra.js': "$('doesNotExist'); document.querySelector('.does-not-exist'); $(unknown);" };
  const p = audit(html, brokenJs).join('\n');
  assert.match(p, /doesNotExist/);
  assert.match(p, /does-not-exist/);
  assert.match(p, /unchecked dynamic lookup/);
});

const configFor = () => ({
  arr: Object.fromEntries(['sonarr', 'radarr', 'lidarr', 'prowlarr'].map(s => [s, { url: 'http://mock.test/' + s, apiKey: 'test-key' }])),
  deluge: { url: 'http://mock.test/deluge', password: 'test' },
  ollamaUrl: 'http://mock.test/ollama', ollamaModel: 'qwen2.5vl:3b', whisperUrl: 'http://mock.test/whisper',
  apiKeys: { tmdb: 'tmdb-test', acoustid: 'acoustid-test', comicvine: 'comicvine-test' },
  metronUser: 'test', metronPassword: 'test',
  plex: { url: 'http://mock.test/plex', token: 'test' }
});

function makeMock() {
  const state = { mode: 'success', calls: [] };
  state.fetch = async (input, opts = {}) => {
    const url = String(input instanceof URL ? input.href : input.url || input);
    state.calls.push(url);
    if (state.mode === 'network') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    if (state.mode === 'failure') return new Response(JSON.stringify({ error: 'Mock service rejected the request', message: 'Mock service rejected the request' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    const u = new URL(url);
    let data = {};
    if (u.pathname === '/deluge/json') {
      const b = JSON.parse(opts.body || '{}');
      const result = b.method === 'auth.login' ? true : b.method === 'daemon.info' ? '2.1.1' : { torrents: {} };
      return new Response(JSON.stringify({ id: b.id, result, error: null }), { status: 200, headers: { 'Content-Type': 'application/json', 'Set-Cookie': '_session_id=ok; Path=/' } });
    } else if (u.pathname.endsWith('/system/status')) data = { version: '1.0' };
    else if (/^\/(sonarr|radarr|lidarr|prowlarr)\//.test(u.pathname)) data = [];
    else if (u.pathname === '/ollama/api/tags') data = { models: [{ name: 'qwen2.5vl:3b' }] };
    else if (u.hostname === 'api.acoustid.org') data = { status: 'ok' };
    else if (u.hostname === 'comicvine.gamespot.com') data = { status_code: 1 };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return state;
}

test('backend connection tests identify every service on success and failure', async () => {
  const mock = makeMock();
  for (const mode of ['success', 'failure', 'network']) {
    mock.mode = mode;
    for (const s of services) {
      const r = await testService(s, configFor(), mock.fetch);
      assert.equal(r.service, s);
      assert.equal(r.label, SERVICES[s]);
      assert.equal(r.ok, mode === 'success', s + ' ' + mode + ': ' + r.message);
      assert.ok(r.message);
    }
  }
  for (const s of services) {
    const r = await testService(s, {}, mock.fetch);
    assert.equal(r.service, s);
    assert.equal(r.ok, false);
  }
});

// Dependency-free fallback exercises the registered button handlers even without Chrome.
function handlerEnvironment() {
  const elements = new Map();
  class El {
    constructor(tag = 'div') { this.tag = tag; this.children = []; this.listeners = {}; this.dataset = {}; this.className = ''; this.textContent = ''; this._id = ''; }
    set id(v) { this._id = v; if (this.attached) elements.set(v, this); }
    get id() { return this._id; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    async click() { await Promise.all((this.listeners.click || []).map(fn => fn({ target: this }))); }
    appendChild(el) { this.children.push(el); el.attached = true; if (el._id) elements.set(el._id, el); return el; }
    closest(sel) { return sel === '.field' ? this.parentElement : null; }
  }
  const add = id => { const el = new El(); elements.set(id, el); el.attached = true; el.id = id; return el; };
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) add(m[1]);
  const buttons = services.map(s => {
    const b = new El('button'); b.dataset.test = s;
    b.parentElement = new El();
    return b;
  });
  const document = {
    getElementById: id => elements.get(id) || null,
    createElement: tag => new El(tag),
    querySelector: () => null,
    querySelectorAll: sel => sel === '[data-test]' ? buttons : []
  };
  const mock = makeMock();
  const ctx = { document, window: {}, console, requests: [], mode: 'normal' };
  let api = async (url, opts) => {
    ctx.requests.push({ url, ...opts });
    const { service, settings } = opts.body;
    if (ctx.mode === 'error') throw new Error('Mock request failed');
    if (service === 'all') return { results: await Promise.all(services.map(s => testService(s, configFor(), mock.fetch))) };
    const r = await testService(service, configFor(), mock.fetch);
    if (ctx.mode === 'legacy') { delete r.service; delete r.label; }
    return r;
  };
  ctx.window = ctx;
  ctx.api = api;
  ctx.liveKeys = () => configFor();
  ctx.loadStatus = async () => { ctx.statusLoads = (ctx.statusLoads || 0) + 1; };
  ctx.toasts = [];
  ctx.toast = m => ctx.toasts.push(m);
  vm.createContext(ctx);
  vm.runInContext(scripts['dom-safe.js'], ctx);
  const start = scripts['app.js'].indexOf('  function testButton(');
  const end = scripts['app.js'].indexOf('  const destEl =', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext("const $ = id => window.MediaSuiteDOM.byId(id);\n" + scripts['app.js'].slice(start, end), ctx);
  return { ctx, elements, buttons, mock };
}

test('each registered Test button and Test All handles mocked fetch results', async () => {
  const e = handlerEnvironment();
  for (const mode of ['success', 'failure', 'network']) {
    e.mock.mode = mode;
    for (const b of e.buttons) {
      const before = e.ctx.requests.length;
      await b.click();
      assert.equal(e.ctx.requests.length, before + 1);
      assert.equal(e.ctx.requests.at(-1).body.service, b.dataset.test);
      const out = e.elements.get('res-' + b.dataset.test);
      assert.equal(out.className, 'test-result ' + (mode === 'success' ? 'good' : 'bad'), out.textContent);
      assert.ok(out.textContent.startsWith(mode === 'success' ? '✔ ' : '✘ '), out.textContent);
      assert.doesNotMatch(out.textContent, /Cannot set|undefined|null/);
    }
    await e.elements.get('btnTestAll').click();
    for (const s of services) assert.equal(e.elements.get('res-' + s).className, 'test-result ' + (mode === 'success' ? 'good' : 'bad'));
  }
  e.mock.mode = 'success';
  e.ctx.mode = 'legacy';
  for (const b of e.buttons) {
    await b.click();
    assert.equal(e.elements.get('res-' + b.dataset.test).className, 'test-result good');
  }
  e.ctx.mode = 'error';
  for (const b of e.buttons) {
    await b.click();
    assert.match(e.elements.get('res-' + b.dataset.test).textContent, /Mock request failed/);
  }
  e.ctx.mode = 'normal';
  for (const b of e.buttons) {
    e.elements.delete('res-' + b.dataset.test);
    const before = e.ctx.requests.length;
    await b.click();
    assert.equal(e.ctx.requests.length, before + 1);
    assert.equal(e.elements.get('res-' + b.dataset.test).className, 'test-result good');
  }
  const missing = e.ctx.window.MediaSuiteDOM.byId('absent');
  missing.className = 'x';
  missing.textContent = 'x';
  assert.equal(missing.value, '');
});

function findChrome() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
  return candidates.find(p => fs.existsSync(p));
}

test('headless Chrome: full Settings page shows success and failure for every Test button', { timeout: 90000 }, async t => {
  const chrome = findChrome();
  if (!chrome || typeof WebSocket === 'undefined') { t.skip('Chrome or WebSocket is unavailable'); return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-settings-'));
  const configDir = path.join(tmp, 'config'), mediaRoot = path.join(tmp, 'media'), profile = path.join(tmp, 'chrome');
  fs.mkdirSync(configDir); fs.mkdirSync(mediaRoot);
  const mock = makeMock();
  const app = createApp({ configDir, mediaRoot, fetchFn: mock.fetch, skipConnectivity: true, docker: { socketPath: path.join(tmp, 'none.sock') } });
  let proc, ws;
  try {
    app.config.update(configFor());
    await new Promise(r => app.server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + app.server.address().port;
    const helper = await fetch(base + '/dom-safe.js');
    assert.equal(helper.status, 200);
    assert.equal(helper.headers.get('cache-control'), 'no-cache');

    proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1280,1000', 'about:blank'], { stdio: 'ignore' });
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
    await send('Page.navigate', { url: base + '/' });
    for (let i = 0; i < 100; i++) {
      if (await evaluate("document.readyState === 'complete' && document.getElementById('setOllamaUrl')?.value === 'http://mock.test/ollama' && document.getElementById('setSonarrUrl')?.value === 'http://mock.test/sonarr'")) break;
      await sleep(100);
    }
    await evaluate("document.getElementById('btnViewSettings').click()");
    await evaluate("window.__testCalls=[]; const originalFetch=window.fetch; window.fetch=(url,opts)=>{if(String(url)==='/api/test-key') window.__testCalls.push(JSON.parse(opts.body)); return originalFetch(url,opts);};");

    const click = async (service) => {
      const selector = service === 'all' ? '#btnTestAll' : '[data-test="' + service + '"]';
      return evaluate("(async()=>{const s=" + JSON.stringify(service) + ";const list=s==='all'?" + JSON.stringify(services) + ":[s];" +
        "for(const x of list){const el=document.getElementById('res-'+x);if(el){el.textContent='';el.className='test-result';}}" +
        "const before=window.__testCalls.length; const b=document.querySelector(" + JSON.stringify(selector) + ");" +
        "b.scrollIntoView({block:'center'}); b.click();" +
        "for(let i=0;i<100;i++){if(window.__testCalls.length>before && list.every(x=>{const e=document.getElementById('res-'+x);return e&&(e.classList.contains('good')||e.classList.contains('bad'));}))break;await new Promise(r=>setTimeout(r,30));}" +
        "return {calls:window.__testCalls.slice(before),results:Object.fromEntries(list.map(x=>{const e=document.getElementById('res-'+x);return [x,e?{text:e.textContent,cls:e.className,visible:!!(e.offsetWidth||e.offsetHeight||e.getClientRects().length)}:null];}))};})()");
    };
    const report = [];
    for (const mode of ['success', 'failure', 'network']) {
      mock.mode = mode;
      for (const s of [...services, 'all']) {
        const r = await click(s);
        assert.equal(r.calls.length, 1, s + ' should send exactly one request');
        assert.equal(r.calls[0].service, s);
        for (const [name, out] of Object.entries(r.results)) {
          assert.ok(out, name + ' result exists');
          assert.equal(out.cls, 'test-result ' + (mode === 'success' ? 'good' : 'bad'), mode + ' ' + s + ' ' + name + ': ' + out.text);
          assert.ok(out.text.startsWith(mode === 'success' ? '✔ ' : '✘ '), out.text);
          assert.doesNotMatch(out.text, /Cannot set properties|undefined|TypeError/);
          assert.ok(out.visible, name + ' result is visible');
          report.push({ mode, button: s, service: name, text: out.text });
        }
      }
      if (process.env.MEDIA_SUITE_SCREENSHOT_DIR && mode !== 'network') {
        fs.mkdirSync(process.env.MEDIA_SUITE_SCREENSHOT_DIR, { recursive: true });
        await evaluate("document.getElementById('setOllamaUrl').scrollIntoView({block:'start'})");
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(process.env.MEDIA_SUITE_SCREENSHOT_DIR, 'settings-' + mode + '.png'), Buffer.from(shot.data, 'base64'));
      }
    }

    // Unsaved form changes are sent with the test.
    mock.mode = 'success';
    await evaluate("document.getElementById('setSonarrUrl').value='http://mock.test/sonarr/unsaved'");
    const unsaved = await click('sonarr');
    assert.equal(unsaved.calls[0].settings.arr.sonarr.url, 'http://mock.test/sonarr/unsaved');
    await evaluate("document.getElementById('setSonarrUrl').value='http://mock.test/sonarr'");

    // Simulate an older response without service metadata and a missing result element.
    await evaluate("(()=>{const f=window.fetch;window.fetch=async(url,opts)=>{const r=await f(url,opts);if(String(url)!=='/api/test-key')return r;const d=await r.json();delete d.service;delete d.label;return new Response(JSON.stringify(d),{status:r.status,headers:{'Content-Type':'application/json'}});};document.getElementById('res-whisper').remove();})()");
    for (const s of ['ollama', 'whisper']) {
      const r = await click(s);
      assert.equal(r.calls.length, 1);
      assert.equal(r.results[s].cls, 'test-result good', r.results[s].text);
    }

    // The low-level HTTP failure path also shows a readable error.
    await evaluate("(()=>{const f=window.fetch;window.fetch=(url,opts)=>String(url)==='/api/test-key'?(window.__testCalls.push(JSON.parse(opts.body)),Promise.resolve(new Response(JSON.stringify({error:'Mock HTTP failure'}),{status:500,headers:{'Content-Type':'application/json'}}))):f(url,opts);})()");
    for (const s of services) {
      const r = await click(s);
      assert.equal(r.results[s].cls, 'test-result bad');
      assert.match(r.results[s].text, /Mock HTTP failure/);
    }
    assert.deepEqual(errors, []);
    if (process.env.MEDIA_SUITE_SCREENSHOT_DIR) fs.writeFileSync(path.join(process.env.MEDIA_SUITE_SCREENSHOT_DIR, 'results.json'), JSON.stringify(report, null, 2));
    t.diagnostic('Clicked all ' + services.length + ' Test buttons and Test All with success, service failure, and network failure; no browser exceptions.');
  } finally {
    try { if (ws) ws.close(); } catch {}
    if (proc) {
      const exited = new Promise(r => proc.once('exit', r));
      proc.kill('SIGTERM');
      await Promise.race([exited, sleep(2000)]);
      if (proc.exitCode === null) proc.kill('SIGKILL');
    }
    await app.close();
    await require('./helpers/cleanup').cleanupTemp(tmp);
  }
});
