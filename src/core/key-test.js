'use strict';
const { readErrorDetail } = require('./ai-queue');

const SERVICES = { tmdb: 'TMDB', acoustid: 'AcoustID', comicvine: 'Comic Vine', metron: 'Metron', plex: 'Plex', ollama: 'Ollama', whisper: 'Whisper' };
const UA = 'MediaSuite/1.0.2 (personal media organizer)';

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
    return no(b.error && b.error !== 'OK' ? b.error : 'HTTP ' + res.status);
  },
  async metron(s, get) {
    const user = String(s.metronUser || '').trim(), pass = String(s.metronPassword || '');
    if (!pass) return no('Enter your Metron username and password');
    const auth = user ? 'Basic ' + Buffer.from(user + ':' + pass, 'utf8').toString('base64') : 'Bearer ' + pass;
    const res = await get('https://metron.cloud/api/series/?name=mediasuite-login-check', { Authorization: auth });
    if (res.ok) return ok('Login works');
    if (res.status === 401 || res.status === 403) return fail(res, 'Login rejected');
    if (res.status === 429) return no('Rate limited, try again in a minute');
    return fail(res);
  },
  async plex(s, get) {
    const p = s.plex || {};
    if (!p.url) return no('No Plex URL entered');
    if (!p.token) return no('No token entered');
    const res = await get(httpBase(p.url) + '/library/sections', { 'X-Plex-Token': String(p.token).trim() });
    if (res.status === 401) return no('Invalid Plex token');
    if (!res.ok) return fail(res);
    const b = await body(res);
    const n = ((b.MediaContainer && b.MediaContainer.Directory) || []).length;
    return ok('Token works (' + n + ' librar' + (n === 1 ? 'y' : 'ies') + ')');
  },
  async ollama(s, get) {
    const res = await get(httpBase(s.ollamaUrl) + '/api/tags');
    if (!res.ok) return fail(res);
    const models = ((await body(res)).models || []).map(m => m.name || m.model);
    const want = String(s.ollamaModel || '').trim();
    if (want && !models.some(m => m === want || m === want + ':latest')) return no('Reachable, but model "' + want + '" is not installed' + (models.length ? ' (have: ' + models.slice(0, 5).join(', ') + ')' : ''));
    return ok('Reachable' + (want ? ', ' + want + ' installed' : ''));
  },
  async whisper(s, get) {
    const res = await get(httpBase(s.whisperUrl) + '/docs');
    return res.ok ? ok('Reachable') : fail(res);
  }
};

async function testService(service, settings, fetchFn = fetch) {
  if (!Object.prototype.hasOwnProperty.call(CHECKS, service)) return { service, ok: false, message: 'Unknown service' };
  const get = (url, headers = {}) => fetchFn(url, { headers: { Accept: 'application/json, */*', 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(10000) });
  let r;
  try { r = await CHECKS[service](settings, get); }
  catch (e) {
    const msg = e.name === 'TimeoutError' ? 'Timed out' : e.message === 'fetch failed' ? 'Could not connect' + (e.cause && e.cause.code ? ' (' + e.cause.code + ')' : '') : e.message;
    r = no(msg);
  }
  return { service, label: SERVICES[service], ...r };
}

module.exports = { testService, SERVICES };
