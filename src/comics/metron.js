'use strict';
const fs = require('fs');
const path = require('path');

const METRON_BASE = 'https://metron.cloud/api';
const MAX_PER_MIN = 20;
const MAX_PER_DAY = 5000;
const UA = 'MediaSuite/1.0.3 (personal comic organizer; mokkari-compatible)';

class MetronRateLimiter {
  constructor(stateFile) {
    this.stateFile = stateFile || '';
    this.minuteTimestamps = [];
    this.daily = this._loadDaily();
    this.serverRemaining = null;
    this.serverResetAt = 0;
  }

  _today() {
    return new Date().toISOString().slice(0, 10);
  }

  _loadDaily() {
    try {
      if (this.stateFile && fs.existsSync(this.stateFile)) {
        const d = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        if (d && d.date === this._today()) return d;
      }
    } catch {}
    return { date: this._today(), count: 0 };
  }

  _saveDaily() {
    if (!this.stateFile) return;
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      fs.writeFileSync(this.stateFile, JSON.stringify(this.daily));
    } catch {}
  }

  recordHeaders(headers) {
    if (!headers || typeof headers.get !== 'function') return;
    const rem = headers.get('x-ratelimit-remaining');
    const reset = headers.get('x-ratelimit-reset');
    if (rem !== null && rem !== '') {
      const n = Number(rem);
      if (Number.isFinite(n)) this.serverRemaining = n;
    }
    if (reset !== null && reset !== '') {
      const r = Number(reset);
      if (Number.isFinite(r)) {
        this.serverResetAt = r > 1e12 ? r : r > 1e9 ? r * 1000 : Date.now() + r * 1000;
      }
    }
  }

  async waitForSlot(paceMs = null) {
    const today = this._today();
    if (this.daily.date !== today) {
      this.daily = { date: today, count: 0 };
    }
    if (this.daily.count >= MAX_PER_DAY) {
      throw new Error(`Metron daily rate limit reached (${MAX_PER_DAY}/day)`);
    }

    const now = Date.now();
    this.minuteTimestamps = this.minuteTimestamps.filter(ts => now - ts < 60000);

    if (this.serverRemaining !== null && this.serverRemaining <= 0 && this.serverResetAt > now) {
      const wait = Math.min(65000, this.serverResetAt - now + 250);
      await new Promise(r => setTimeout(r, paceMs !== null ? Math.min(paceMs, wait) : wait));
    }

    if (this.minuteTimestamps.length >= MAX_PER_MIN) {
      const oldest = this.minuteTimestamps[0];
      const wait = Math.max(50, 60000 - (Date.now() - oldest) + 100);
      await new Promise(r => setTimeout(r, paceMs !== null ? Math.min(paceMs, wait) : wait));
      const after = Date.now();
      this.minuteTimestamps = this.minuteTimestamps.filter(ts => after - ts < 60000);
    }

    this.minuteTimestamps.push(Date.now());
    this.daily.count += 1;
    this._saveDaily();
  }

  getStats() {
    const now = Date.now();
    const lastMin = this.minuteTimestamps.filter(ts => now - ts < 60000).length;
    return {
      perMinuteUsed: lastMin,
      perMinuteLimit: MAX_PER_MIN,
      dailyUsed: this.daily.count,
      dailyLimit: MAX_PER_DAY,
      serverRemaining: this.serverRemaining
    };
  }
}

class MetronClient {
  constructor({ username = '', password = '', fetchFn = fetch, stateFile = '', paceMs = null, maxRetries = 3 } = {}) {
    this.username = String(username || '').trim();
    this.password = String(password || '').trim();
    this.fetchFn = fetchFn;
    this.paceMs = paceMs;
    this.maxRetries = maxRetries;
    this.limiter = new MetronRateLimiter(stateFile);
  }

  isConfigured() {
    return Boolean(this.username && this.password);
  }

  _authHeader() {
    return 'Basic ' + Buffer.from(`${this.username}:${this.password}`).toString('base64');
  }

  async request(endpoint, params = {}) {
    if (!this.isConfigured()) throw new Error('Metron username and password are required');
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        qs.set(k, String(v).trim());
      }
    }
    const url = `${METRON_BASE}${endpoint.startsWith('/') ? endpoint : '/' + endpoint}${qs.toString() ? '?' + qs.toString() : ''}`;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await this.limiter.waitForSlot(this.paceMs);
      const res = await this.fetchFn(url, {
        headers: {
          'Authorization': this._authHeader(),
          'Accept': 'application/json',
          'User-Agent': UA
        }
      });
      this.limiter.recordHeaders(res.headers);

      if (res.ok) {
        return res.json();
      }

      // Retry ONLY on 429 (honoring Retry-After) and 5xx with exponential backoff
      const isRetryable = res.status === 429 || (res.status >= 500 && res.status < 600);
      if (!isRetryable || attempt >= this.maxRetries) {
        const err = new Error(`Metron HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }

      let waitMs = Math.min(30000, 1000 * Math.pow(2, attempt));
      if (res.status === 429 && res.headers && typeof res.headers.get === 'function') {
        const ra = Number(res.headers.get('retry-after'));
        if (Number.isFinite(ra) && ra > 0) waitMs = Math.min(65000, ra * 1000);
      }
      if (this.paceMs !== null) waitMs = Math.min(this.paceMs, waitMs);
      await new Promise(r => setTimeout(r, waitMs));
    }
  }

  /**
   * One-call search with series_name + number + series_year_began (Metron best practice).
   */
  async searchIssues({ seriesName, number, seriesYearBegan, modifiedGt } = {}) {
    const params = {};
    if (seriesName) params.series_name = seriesName;
    if (number !== undefined && number !== null && String(number).trim() !== '') params.number = String(number).trim();
    if (seriesYearBegan) params.series_year_began = String(seriesYearBegan).trim();
    if (modifiedGt) params.modified_gt = String(modifiedGt).trim();
    const data = await this.request('/issue/', params);
    return Array.isArray(data && data.results) ? data.results : [];
  }

  async getIssueById(id) {
    return this.request(`/issue/${encodeURIComponent(id)}/`);
  }

  async getSeriesById(id) {
    return this.request(`/series/${encodeURIComponent(id)}/`);
  }

  async getModifiedIssuesSince(isoTimestamp) {
    const data = await this.request('/issue/', { modified_gt: isoTimestamp });
    return Array.isArray(data && data.results) ? data.results : [];
  }
}

module.exports = {
  METRON_BASE,
  MAX_PER_MIN,
  MAX_PER_DAY,
  MetronRateLimiter,
  MetronClient
};
