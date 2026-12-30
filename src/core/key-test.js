'use strict';
const { readErrorDetail } = require('./ai-queue');
const { ArrClient } = require('./arr-client');
const { DelugeClient } = require('./deluge-client');

const SERVICES = {
  tmdb: 'TMDB', acoustid: 'AcoustID', comicvine: 'Comic Vine', metron: 'Metron',
  plex: 'Plex', ollama: 'Ollama', whisper: 'Whisper',
  sonarr: 'Sonarr', radarr: 'Radarr', lidarr: 'Lidarr', prowlarr: 'Prowlarr', deluge: 'Deluge'
};
const UA = 'MediaSuite/1.0.3 (personal media organizer)';

function httpBase(u) {
  const s = String(u || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+/i.test(s)) throw new Error('Enter a URL that starts with http://');
  return s;
}
async function body(res) { try { return await res.json(); } catch { return {}; } }
async function fail(res, fallback) {
  const d = await readErrorDetail(res);
  return { ok: false, message: (fallback || 'HTTP ' + res.status) + (d && !/^</.test(d) ? ': ' + d : '') };
}
const ok = message => ({ ok: true, message });
const no = message => ({ ok: false, message });

const CHECKS = {
  async tmdb(s, get) {
    const key = String((s.apiKeys || {}).tmdb || '').trim();
    if (!key) return no('No key entered');
    const bearer = key.startsWith('eyJ');
    const res = await get('https://api.themoviedb.org/3/authentication' + (bearer ? '' : '?api_key=' + encodeURIComponent(key)), bearer ? { Authorization: 'Bearer ' + key } : {});
    if (res.status === 401) return no('Invalid API key');
    return res.ok ? ok('Key works') : fail(res);
  },
  async acoustid(s, get) {
    const key = String((s.apiKeys || {}).acoustid || '').trim();
    if (!key) return no('No key entered');
    const res = await get('https://api.acoustid.org/v2/lookup?client=' + encodeURIComponent(key) + '&trackid=9ff43b6a-4f16-427c-93c2-92307ca505e0');
    const b = await body(res);
    if (res.ok && b.status === 'ok') return ok('Key works');
    return no((b.error && b.error.message) || 'HTTP ' + res.status);
  },
  async comicvine(s, get) {
    const key = String((s.apiKeys || {}).comicvine || '').trim();
    if (!key) return no('No key entered');
    const res = await get('https://comicvine.gamespot.com/api/types/?format=json&api_key=' + encodeURIComponent(key));
    const b = await body(res);
    if (res.ok && b.status_code === 1) return ok('Key works');
    return no(b.error || 'HTTP ' + res.status);
  },
  async metron(s, get) {
    const u = String(s.metronUser || '').trim(), p = String(s.metronPassword || '').trim();
    if (!u || !p) return no('Enter both Metron username and password');
    const auth = 'Basic ' + Buffer.from(u + ':' + p).toString('base64');
    const res = await get('https://metron.cloud/api/publisher/?page=1', { Authorization: auth });
    if (res.status === 401 || res.status === 403) return no('Invalid Metron username or password');
    if (res.status === 429) return no('Metron rate limited (20 req/min) — try again shortly');
    return res.ok ? ok('Connected to Metron (Basic auth)') : fail(res);
  },
  async plex(s, get) {
    const p = s.plex || {};
    if (!p.url) return no('No Plex URL entered');
    const base = httpBase(p.url);
    if (!p.token) return no('No Plex token entered');
    const res = await get(base + '/library/sections', { 'X-Plex-Token': p.token, Accept: 'application/json' });
    if (res.status === 401) return no('Invalid Plex token');
    return res.ok ? ok('Connected to Plex') : fail(res);
  },
  async ollama(s, get) {
    const base = httpBase(s.ollamaUrl);
    const res = await get(base + '/api/tags');
    if (!res.ok) return fail(res);
    const b = await body(res);
    const models = ((b && b.models) || []).map(m => m.name || m.model).filter(Boolean);
    const want = String(s.ollamaModel || '').trim();
    if (!want) return ok(`Connected (${models.length} models)`);
    const has = models.some(m => m === want || m === want + ':latest');
    return has ? ok(`Connected · ${want} ready`) : no(`Connected, but model "${want}" is not installed`);
  },
  async whisper(s, get) {
    const base = httpBase(s.whisperUrl);
    const res = await get(base + '/docs');
    return res.ok ? ok('Connected to Whisper') : fail(res);
  },
  async sonarr(s, _get, fetchFn) {
    const client = new ArrClient({ fetchFn });
    return client.testConnection('sonarr', (s.arr && s.arr.sonarr) || {});
  },
  async radarr(s, _get, fetchFn) {
    const client = new ArrClient({ fetchFn });
    return client.testConnection('radarr', (s.arr && s.arr.radarr) || {});
  },
  async lidarr(s, _get, fetchFn) {
    const client = new ArrClient({ fetchFn });
    return client.testConnection('lidarr', (s.arr && s.arr.lidarr) || {});
  },
  async prowlarr(s, _get, fetchFn) {
    const client = new ArrClient({ fetchFn });
    return client.testConnection('prowlarr', (s.arr && s.arr.prowlarr) || {});
  },
  async deluge(s, _get, fetchFn) {
    const client = new DelugeClient({ fetchFn });
    return client.testConnection(s.deluge || {});
  }
};

async function testServiceKey(service, settings, optsOrFetch = {}) {
  const fetchFn = typeof optsOrFetch === 'function' ? optsOrFetch : (optsOrFetch.fetchFn || fetch);
  const timeoutMs = (typeof optsOrFetch === 'object' && optsOrFetch && optsOrFetch.timeoutMs) || 8000;
  const result = r => {
    const out = { ...(r || no('No response from service')), service, label: SERVICES[service] || service };
    if (!out.ok && out.message === 'fetch failed') out.message = 'Could not connect. Check the URL and that the service is running.';
    return out;
  };
  const fn = Object.prototype.hasOwnProperty.call(CHECKS, service) ? CHECKS[service] : null;
  if (!fn) return result(no('Unknown service: ' + service));
  const get = async (url, headers = {}) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetchFn(url, { headers: { 'User-Agent': UA, ...headers }, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    return result(await fn(settings || {}, get, fetchFn));
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? 'Timed out'
      : e && e.message === 'fetch failed' ? 'Could not connect' + (e.cause && e.cause.code ? ' (' + e.cause.code + ')' : '')
      : (e && e.message) || 'Connection failed';
    return result(no(msg));
  }
}

module.exports = { testService: testServiceKey, testServiceKey, SERVICES };
