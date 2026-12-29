'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');

const NAME_RX = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const MISSING = 'Docker control is not connected. In Unraid, edit the media-suite container and add a Path with Container Path and Host Path both set to /var/run/docker.sock.';

function parseAllowlist(v) {
  const list = Array.isArray(v) ? v : String(v || '').split(',');
  return [...new Set(list.map(x => String(x).trim()).filter(x => NAME_RX.test(x)))];
}

function socketRequest(socketPath, method, urlPath, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, method, path: urlPath, headers: { Host: 'docker' }, timeout: timeoutMs }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => { let json = {}; try { json = data ? JSON.parse(data) : {}; } catch {} resolve({ status: res.statusCode, json }); });
    });
    req.on('timeout', () => req.destroy(new Error('Docker did not answer in time')));
    req.on('error', reject);
    req.end();
  });
}

function refuse(msg) { const e = new Error(msg); e.status = 403; return e; }

class DockerControl {
  constructor({ socketPath, getSettings, fetchFn = fetch, pollMs = 2000, waitMs = 90000, selfId = os.hostname() }) {
    this.socketPath = socketPath || process.env.DOCKER_SOCKET || '/var/run/docker.sock';
    Object.assign(this, { getSettings, fetchFn, pollMs, waitMs, selfId });
    this.state = {}; // name -> { state, message }
  }
  cfg() { return this.getSettings().dockerAutoStart || {}; }
  allowlist() { return parseAllowlist(this.cfg().containers); }
  available() { try { return fs.statSync(this.socketPath).isSocket(); } catch { return false; } }

  // Map allowlisted names to the two services: by name, else by position.
  mapping() {
    const list = this.allowlist();
    const ollama = list.find(n => /ollama/i.test(n)) || list.find(n => !/whisper/i.test(n)) || '';
    const whisper = list.find(n => /whisper/i.test(n)) || list.find(n => n !== ollama) || '';
    return { ollama, whisper };
  }

  async call(name, action) {
    if (typeof name !== 'string' || !NAME_RX.test(name) || !this.allowlist().includes(name)) throw refuse('Container "' + name + '" is not on the allowed list.');
    const routes = { inspect: ['GET', 'json'], start: ['POST', 'start'], stop: ['POST', 'stop?t=5'] };
    if (!Object.prototype.hasOwnProperty.call(routes, action)) throw refuse('Action not allowed.');
    if (!this.available()) { const e = new Error(MISSING); e.status = 503; throw e; }
    const [method, suffix] = routes[action];
    let r;
    try { r = await socketRequest(this.socketPath, method, '/containers/' + name + '/' + suffix); }
    catch (e) { throw new Error(e.code === 'EACCES' ? 'No permission to use the Docker socket.' : 'Could not reach Docker: ' + e.message); }
    if (r.status === 404) throw new Error('No container named "' + name + '" was found.');
    if (r.status >= 400) throw new Error('Docker: ' + (r.json.message || 'HTTP ' + r.status));
    return r.json;
  }

  async inspect(name) {
    const j = await this.call(name, 'inspect');
    // Docker also resolves ID prefixes; insist on the exact name.
    if (String(j.Name || '').replace(/^\//, '') !== name) throw refuse('Container "' + name + '" is not an exact match.');
    if (this.selfId && String(j.Id || '').startsWith(this.selfId)) throw refuse('Media Suite cannot control its own container.');
    return { running: !!(j.State && j.State.Running) };
  }

  async healthy(name) {
    const s = this.getSettings(), map = this.mapping();
    const url = name === map.ollama ? s.ollamaUrl && s.ollamaUrl.replace(/\/+$/, '') + '/api/tags'
      : name === map.whisper ? s.whisperUrl && s.whisperUrl.replace(/\/+$/, '') + '/docs' : '';
    if (!url) return true;
    try { return (await this.fetchFn(url, { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; }
  }

  async start(name) {
    this.state[name] = { state: 'starting', message: 'Starting ' + name + '…' };
    try {
      const info = await this.inspect(name);
      if (!info.running) await this.call(name, 'start');
      const end = Date.now() + this.waitMs;
      while (!(await this.healthy(name))) {
        if (Date.now() >= end) throw new Error(name + ' was started but is not answering yet.');
        await new Promise(r => setTimeout(r, this.pollMs));
      }
      return (this.state[name] = { state: 'running', message: name + ' is running' });
    } catch (e) {
      this.state[name] = { state: 'error', message: e.message };
      throw e;
    }
  }

  async stop(name) {
    const info = await this.inspect(name);
    if (info.running) await this.call(name, 'stop');
    return (this.state[name] = { state: 'stopped', message: name + ' stopped' });
  }

  async onStartup() {
    if (!this.cfg().enabled) return;
    if (!this.available()) { console.log('[docker] ' + MISSING); return; }
    await Promise.all(this.allowlist().map(n => this.start(n).then(r => console.log('[docker] ' + r.message), e => console.log('[docker] ' + e.message))));
  }

  async onShutdown() {
    if (!this.cfg().stopOnExit || !this.available()) return;
    await Promise.allSettled(this.allowlist().map(n => this.stop(n)));
  }

  status() {
    const available = this.available();
    const services = {};
    for (const [svc, name] of Object.entries(this.mapping())) if (name) services[svc] = { container: name, ...(this.state[name] || { state: 'idle', message: '' }) };
    return { available, message: available ? 'Docker control connected.' : MISSING, services };
  }
}

module.exports = { DockerControl, parseAllowlist, socketRequest };
