'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const { verifyGcdDb, readZipEntryInfo } = require('../comics/gcd-local');
const { resolveInside, PathError } = require('./safe-path');

const DB_RX = /\.(db|sqlite|sqlite3)$/i;
const IMPORT_RX = /\.(db|sqlite|sqlite3|zip)$/i;

function rm(p) { try { if (p) fs.rmSync(p, { force: true }); } catch {} }

function check(p) {
  try { return verifyGcdDb(p); }
  catch (e) { throw new Error(/not a database|malformed/i.test(e.message) ? 'This file is not a valid SQLite database.' : e.message); }
}

class GcdImporter {
  constructor({ configDir, mediaRoot, config, scanner }) {
    Object.assign(this, { configDir: path.resolve(configDir), mediaRoot, config, scanner });
    this.job = null;
    this.pending = null;
  }

  status() { return this.job || { state: 'idle' }; }

  busy() { return this.job && ['extracting', 'copying', 'switching'].includes(this.job.state); }

  ensureSpace(bytes) {
    try {
      const s = fs.statfsSync(this.configDir);
      if (s.bavail * s.bsize < bytes) throw new PathError('Not enough free space in ' + this.configDir + ' for this database.', 507);
    } catch (e) { if (e instanceof PathError) throw e; }
  }

  async stream(src, dest, total, inflate) {
    const job = this.job;
    job.done = 0; job.total = total;
    const counter = new Transform({ transform(c, _e, cb) { job.done += c.length; cb(null, c); } });
    const stages = inflate ? [src, zlib.createInflateRaw(), counter] : [src, counter];
    await pipeline(...stages, fs.createWriteStream(dest));
    if (total && job.done !== total) throw new Error('The file is incomplete (' + job.done + ' of ' + total + ' bytes).');
  }

  cancel() {
    if (this.busy()) throw new PathError('An import is running.', 409);
    if (this.job) rm(this.job.staged);
    this.job = null;
  }

  // Step 1: validate and report counts. Nothing active is touched.
  prepare(filePath) {
    if (this.busy()) throw new PathError('An import is already running.', 409);
    const src = resolveInside(this.mediaRoot, filePath);
    if (!IMPORT_RX.test(src)) throw new PathError('Pick a .db or .zip file.', 400);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new PathError('File not found.', 404);
    this.cancel();
    const id = crypto.randomBytes(6).toString('hex');
    const isZip = /\.zip$/i.test(src);
    const job = this.job = { id, source: src, state: 'extracting', done: 0, total: 0, staged: '', current: this.scanner.getGcdStats() };
    this.config.update({ gcdImportDir: path.dirname(src) });
    this.pending = (async () => {
      try {
        let target = src;
        if (isZip) {
          const info = readZipEntryInfo(src);
          job.name = path.basename(info.name.replace(/\\/g, '/'));
          // Keep the dated name the user picked when the inner file has a generic one.
          const dated = /(?:19|20)\d{2}[-_.]?\d{2}/;
          if (!dated.test(job.name) && dated.test(path.basename(src))) job.name = path.basename(src).replace(/\.zip$/i, '') + path.extname(job.name);
          this.checkName(job.name);
          this.ensureSpace(info.us);
          job.staged = path.join(this.configDir, '.gcd-import-' + id + '.tmp');
          await this.stream(fs.createReadStream(src, { start: info.dataStart, end: info.dataStart + info.cs - 1, highWaterMark: 1 << 20 }), job.staged, info.us, info.method === 8);
          target = job.staged;
        } else {
          job.name = path.basename(src);
          this.checkName(job.name);
        }
        const v = check(target);
        job.incoming = { name: job.name, seriesCount: v.seriesCount, issueCount: v.issueCount, size: fs.statSync(target).size };
        job.state = 'ready';
      } catch (e) {
        rm(job.staged); job.staged = '';
        job.state = 'error'; job.error = e.message;
      }
      return job;
    })();
    return job;
  }

  checkName(name) {
    if (!DB_RX.test(name) || name.startsWith('.') || name.toLowerCase() === 'cache.db') throw new Error('Cannot import a database named "' + name + '".');
  }

  // Step 2: copy into /config, swap, then remove the old file.
  replace(id) {
    const job = this.job;
    if (!job || job.id !== id || job.state !== 'ready') throw new PathError('Check the file again before replacing.', 409);
    job.state = 'copying';
    this.pending = (async () => {
      const dest = path.join(this.configDir, job.name);
      const old = path.resolve(this.scanner.gcdDbPath);
      let backup = '';
      let placed = false;
      try {
        if (!job.staged) {
          const size = fs.statSync(job.source).size;
          this.ensureSpace(size);
          job.staged = path.join(this.configDir, '.gcd-import-' + job.id + '.tmp');
          await this.stream(fs.createReadStream(job.source, { highWaterMark: 1 << 20 }), job.staged, size, false);
          check(job.staged);
        }
        job.state = 'switching';
        this.scanner.closeGcd();
        if (fs.existsSync(dest)) { backup = dest + '.old-' + job.id; fs.renameSync(dest, backup); }
        fs.renameSync(job.staged, dest);
        placed = true; job.staged = '';
        this.scanner.switchGcd(dest);
        this.config.update({ gcdDbPath: dest });
      } catch (e) {
        rm(job.staged); job.staged = '';
        if (job.state === 'switching') {
          this.scanner.closeGcd();
          if (placed) rm(dest);
          if (backup) fs.renameSync(backup, dest);
          this.scanner.gcdDbPath = old;
          this.scanner._initGcd();
        }
        job.state = 'error'; job.error = e.message + ' Your previous database was kept.';
        return job;
      }
      rm(backup);
      if (old !== dest && path.dirname(old) === this.configDir && DB_RX.test(old)) rm(old);
      job.current = this.scanner.getGcdStats();
      job.state = 'done';
      return job;
    })();
    return job;
  }
}

module.exports = { GcdImporter, IMPORT_RX };
