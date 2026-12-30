'use strict';

const SERVICES = {
  sonarr: { name: 'Sonarr', api: 'v3' },
  radarr: { name: 'Radarr', api: 'v3' },
  lidarr: { name: 'Lidarr', api: 'v1' },
  deluge: { name: 'Deluge' },
  prowlarr: { name: 'Prowlarr', api: 'v1' }
};

const text = v => String(v ?? '').trim();
const shortVersion = v => {
  const s = text(v);
  if (!s) return 'Connected';
  return 'v' + s.replace(/^v/i, '').split('.').slice(0, 3).join('.').slice(0, 20);
};

class ConnectionStatus {
  constructor({ fetchFn = fetch, timeoutMs = 3000 } = {}) {
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
    this.delugeSession = null;
  }

  async check(settings = {}) {
    const entries = await Promise.all(Object.keys(SERVICES).map(async key => [key, await this.checkOne(key, settings || {})]));
    return Object.fromEntries(entries);
  }

  async checkOne(key, settings) {
    const svc = SERVICES[key];
    const cfg = (key === 'deluge' ? settings.deluge : settings.arr && settings.arr[key]) || {};
    const url = text(cfg.url).replace(/\/+$/, '');
    // Existing Deluge client sends the password unchanged.
    const secret = key === 'deluge' ? String(cfg.password || '') : text(cfg.apiKey);
    if (!secret.trim()) {
      if (key === 'deluge') this.delugeSession = null;
      return { state: 'unconfigured', ok: false, configured: false, label: 'Not set up', error: '' };
    }

    const ctrl = new AbortController();
    let timer;
    const redact = value => {
      let s = String(value || 'Connection failed');
      s = s.split(secret).join('[hidden]');
      return s.slice(0, 300);
    };
    try {
      if (!url) throw new Error(svc.name + ' URL is missing.');
      if (!/^https?:\/\/[^/]+/i.test(url)) throw new Error('Enter a URL that starts with http:// or https://.');
      const work = key === 'deluge'
        ? this.checkDeluge(url, secret, ctrl.signal)
        : this.checkArr(key, url, secret, ctrl.signal);
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(svc.name + ' did not respond within ' + (this.timeoutMs / 1000) + ' seconds.'));
          ctrl.abort();
        }, this.timeoutMs);
      });
      const result = await Promise.race([work, timeout]);
      return { state: 'connected', ok: true, configured: true, error: '', ...result };
    } catch (e) {
      let message = (e && e.message) || 'Connection failed';
      if (e && e.name === 'AbortError') message = svc.name + ' connection timed out.';
      else if (message === 'fetch failed') {
        message = 'Could not connect to ' + svc.name + (e.cause && e.cause.code ? ' (' + e.cause.code + ')' : '') + '. Check the URL and that the service is running.';
      }
      return { state: 'error', ok: false, configured: true, label: 'Error', error: redact(message) };
    } finally {
      clearTimeout(timer);
    }
  }

  async json(url, options, name) {
    const res = await this.fetchFn(url, options);
    if (!res.ok) {
      try { if (res.body) await res.body.cancel(); } catch {}
      if (res.status === 401 || res.status === 403) {
        throw new Error(name + ' rejected the saved ' + (name === 'Deluge' ? 'login' : 'API key') + ' (HTTP ' + res.status + ').');
      }
      throw new Error(name + ' returned HTTP ' + res.status + '.');
    }
    let data;
    try { data = await res.json(); }
    catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new Error(name + ' returned an unexpected response. Check the URL.');
    }
    return { res, data };
  }

  async checkArr(key, url, apiKey, signal) {
    const svc = SERVICES[key];
    const { data } = await this.json(url + '/api/' + svc.api + '/system/status', {
      method: 'GET', headers: { 'X-Api-Key': apiKey, Accept: 'application/json' }, signal
    }, svc.name);
    if (!data || typeof data !== 'object' || Array.isArray(data) || !data.version) {
      throw new Error(svc.name + ' returned an unexpected response. Check the URL.');
    }
    if (data.appName && text(data.appName).toLowerCase() !== svc.name.toLowerCase()) {
      throw new Error('This URL is for ' + text(data.appName) + ', not ' + svc.name + '.');
    }
    return { label: shortVersion(data.version), version: text(data.version).slice(0, 40) };
  }

  async checkDeluge(url, password, signal) {
    let cookie = '';
    const previous = this.delugeSession;
    const reused = previous && previous.url === url && previous.password === password && previous.cookie;
    if (reused) cookie = previous.cookie;

    const rpc = async (method, params = []) => {
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
      if (cookie) headers.Cookie = cookie;
      const { res, data } = await this.json(url + '/json', {
        method: 'POST', headers, signal,
        body: JSON.stringify({ id: 1, method, params })
      }, 'Deluge');
      const setCookie = res.headers && res.headers.get('set-cookie');
      if (setCookie) {
        const m = setCookie.match(/(?:^|[\s,;])_session_id=([^;]+)/);
        if (m) cookie = '_session_id=' + m[1];
      }
      if (!data || typeof data !== 'object') throw new Error('Deluge returned an unexpected response. Check the URL.');
      return data;
    };

    const login = async () => {
      cookie = '';
      const d = await rpc('auth.login', [password]);
      if (d.error) throw new Error(text(d.error.message) || 'Deluge login failed.');
      if (d.result !== true) throw new Error('Deluge password rejected.');
    };

    try {
      if (!reused) await login();
      let d = await rpc('web.connected');
      if (d.error && reused && (d.error.code === 1 || /not authenticated/i.test(text(d.error.message)))) {
        await login();
        d = await rpc('web.connected');
      }
      if (d.error) throw new Error(text(d.error.message) || 'Deluge connection failed.');
      if (d.result !== true) {
        if (d.result === false) throw new Error('Deluge Web UI is reachable, but it is not connected to the Deluge daemon.');
        throw new Error('Deluge returned an unexpected response. Check the URL.');
      }
      if (!signal.aborted) this.delugeSession = cookie ? { url, password, cookie } : null;
      return { label: 'Connected' };
    } catch (e) {
      if (this.delugeSession === previous) this.delugeSession = null;
      throw e;
    }
  }
}

module.exports = { ConnectionStatus };
