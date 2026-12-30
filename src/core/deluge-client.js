'use strict';
const { mapPath } = require('./path-map');

function cleanBase(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function isTorrentReady(t) {
  if (!t) return false;
  const state = String(t.state || '').toLowerCase();
  const progress = Number(t.progress || 0);
  if (state === 'downloading' || state === 'checking' || state === 'allocating' || state === 'moving') {
    return false;
  }
  return Boolean(t.is_finished) || progress >= 100 || state === 'seeding' || (state === 'paused' && progress >= 100);
}

class DelugeClient {
  constructor({ fetchFn = fetch, timeoutMs = 10000 } = {}) {
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
    this._cookie = '';
    this._reqId = 1;
  }

  async _rpc(url, method, params = []) {
    const endpoint = cleanBase(url) + '/json';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
      if (this._cookie) headers['Cookie'] = this._cookie;
      const res = await this.fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: this._reqId++, method, params }),
        signal: ctrl.signal
      });
      const setCookie = res.headers && typeof res.headers.get === 'function' ? res.headers.get('set-cookie') : '';
      if (setCookie) {
        const m = setCookie.match(/(_session_id=[^;]+)/);
        if (m) this._cookie = m[1];
      }
      if (!res.ok) throw new Error(`Deluge HTTP ${res.status}`);
      const data = await res.json();
      if (data && data.error) {
        throw new Error(data.error.message || 'Deluge RPC error');
      }
      return data ? data.result : null;
    } finally {
      clearTimeout(timer);
    }
  }

  async login(cfg) {
    const url = cleanBase(cfg && cfg.url);
    if (!url) throw new Error('Deluge URL is not configured');
    const ok = await this._rpc(url, 'auth.login', [String((cfg && cfg.password) || '')]);
    if (!ok) throw new Error('Deluge password rejected');
    return true;
  }

  async _authedRpc(cfg, method, params = []) {
    const url = cleanBase(cfg && cfg.url);
    if (!url) throw new Error('Deluge URL is not configured');
    if (!this._cookie) await this.login(cfg);
    try {
      return await this._rpc(url, method, params);
    } catch (e) {
      // Retry once after fresh login
      this._cookie = '';
      await this.login(cfg);
      return await this._rpc(url, method, params);
    }
  }

  async testConnection(cfg) {
    try {
      this._cookie = '';
      await this.login(cfg);
      const version = await this._authedRpc(cfg, 'daemon.info', []).catch(() => '');
      const ui = await this._authedRpc(cfg, 'web.update_ui', [['name', 'state', 'progress'], {}]).catch(() => null);
      const count = ui && ui.torrents ? Object.keys(ui.torrents).length : 0;
      const verStr = version ? ` ${version}` : '';
      return { ok: true, version: String(version || ''), count, message: `Connected · Deluge${verStr} · ${count} torrents` };
    } catch (e) {
      return { ok: false, message: e.message || 'Deluge connection failed' };
    }
  }

  async getTorrents(cfg, pathMappings, arrIndex = null) {
    const fields = [
      'name', 'state', 'progress', 'save_path', 'move_completed_path',
      'total_size', 'eta', 'ratio', 'label', 'is_finished', 'files', 'time_added'
    ];
    const ui = await this._authedRpc(cfg, 'web.update_ui', [fields, {}]);
    const rawMap = (ui && ui.torrents) || {};
    const list = [];
    for (const [hash, t] of Object.entries(rawMap)) {
      const id = hash.toUpperCase();
      const ready = isTorrentReady(t);
      const rawPath = (t.is_finished && t.move_completed_path) ? t.move_completed_path : (t.save_path || '');
      const mappedPath = mapPath(rawPath, pathMappings, { toContainer: true });
      const arrMatch = arrIndex ? (arrIndex.byDownloadId.get(id) || arrIndex.byTitle.find(x => x.releaseTitle && t.name && x.releaseTitle.toLowerCase() === t.name.toLowerCase())) : null;
      list.push({
        id,
        hash,
        name: t.name || hash,
        state: t.state || 'Unknown',
        progress: Math.round(Number(t.progress || 0) * 10) / 10,
        size: Number(t.total_size || 0),
        eta: Number(t.eta || 0),
        ratio: Math.round(Number(t.ratio || 0) * 100) / 100,
        label: t.label || '',
        isFinished: Boolean(t.is_finished),
        ready,
        rawPath,
        mappedPath,
        sourceApp: arrMatch ? arrMatch.app : (t.label ? String(t.label).toLowerCase() : ''),
        arrMatch: arrMatch || null,
        statusLabel: !ready
          ? 'Waiting until finished'
          : arrMatch
            ? `Matched (${arrMatch.app[0].toUpperCase() + arrMatch.app.slice(1)}) · ready`
            : 'Completed · normal matching'
      });
    }
    list.sort((a, b) => (b.ready ? 1 : 0) - (a.ready ? 1 : 0) || b.progress - a.progress);
    return list;
  }
}

module.exports = { DelugeClient, isTorrentReady };
