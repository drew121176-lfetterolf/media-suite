'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { compareQuality } = require('./quality');
const { normalizeHdr } = require('./media-probe');
const { normalizeTransferMode } = require('./transfer-mode');
const { normalizeSeparators, normalizeDestinationPath } = require('./destination-path');

const SIDECAR_EXTS = new Set(['.srt', '.ass', '.ssa', '.sub', '.idx', '.vtt', '.nfo', '.jpg', '.jpeg', '.png', '.webp']);

function sanitizeSegment(str) {
  return String(str || '')
    .replace(/[<>:"|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '')
    .trim();
}

function formatRenameDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`;
}

function buildAudioLangTag(audioLangs) {
  const langs = Array.isArray(audioLangs)
    ? [...new Set(audioLangs.map(l => String(l || '').trim().toUpperCase()).filter(Boolean))]
    : [];
  return langs.length ? ` [${langs.join(', ')}]` : '';
}

function buildVideoTag({ vf, source, vc, hdr, audioFormat } = {}) {
  const cleanHdr = normalizeHdr(hdr);
  // Deliberately NO 10-bit tag and NO subtitle languages per user preference
  const parts = [vf, source, vc, cleanHdr, audioFormat]
    .map(v => String(v || '').trim())
    .filter(Boolean);
  return parts.length ? ` [${parts.join(' ')}]` : '';
}

function buildKhzTag(sampleRateKhz) {
  const s = String(sampleRateKhz || '').trim();
  if (!s) return '';
  return ` [${/khz$/i.test(s) ? s : s + 'kHz'}]`;
}

function withExtraTokens(tokens) {
  const t = { ...tokens };
  const add = (k, v) => { if (t[k] === undefined) t[k] = v === undefined || v === null ? '' : v; };
  const bare = v => String(v || '').trim().replace(/^\[|\]$/g, '');
  if (t.series !== undefined) add('title', t.series);
  if (t.title !== undefined && t.artist === undefined) add('series', t.title);
  if (t.season2 !== undefined) {
    add('season', String(Number(t.season2)));
    add('episode', String(Number(t.episode2)));
    add('s00e00', 'S' + t.season2 + 'E' + t.episode2 + (t.episodeEnd || ''));
  }
  if (t.vf !== undefined) {
    add('resolution', t.vf);
    add('codec', t.vc);
  }
  if (t.audioLangTag === undefined && (Array.isArray(t.audioLangs) || t.vf !== undefined)) {
    add('audioLangTag', buildAudioLangTag(t.audioLangs || []));
  }
  if (t.videoTag === undefined && t.vf !== undefined) {
    add('videoTag', buildVideoTag({ vf: t.vf, source: t.source, vc: t.vc, hdr: t.hdr, audioFormat: t.audioFormat }));
  }
  if (t.khzTag === undefined && t.sampleRateKhz) {
    add('khzTag', buildKhzTag(t.sampleRateKhz));
  }
  if (t.dt === undefined) {
    add('dt', formatRenameDate());
  }
  if (t.audioTag !== undefined) {
    add('audio', bare(String(t.audioTag).trim().split(']')[0]));
    add('subs', bare(t.subTag));
  }
  return t;
}

let tokenCapture = null;
function captureTokens(fn) {
  const box = { tokens: {} };
  tokenCapture = box;
  try { box.result = fn(); } finally { tokenCapture = null; }
  return box;
}

function renderTemplate(template, tokens) {
  tokens = withExtraTokens(tokens || {});
  if (tokenCapture) tokenCapture.tokens = tokens;
  let out = normalizeSeparators(template || '{title}.{ext}');
  if (tokens.title !== undefined && tokens.n === undefined) tokens.n = tokens.title;
  if (tokens.year !== undefined && tokens.y === undefined) tokens.y = tokens.year;
  for (const [k, v] of Object.entries(tokens || {})) {
    const val = v === undefined || v === null ? '' : String(v);
    out = out.split('{' + k + '}').join(val);
  }
  // Protect literal {tmdb-12345} and {Extended} / {Director's Cut} edition tags before stripping unknown placeholders
  const protectedTags = [];
  out = out.replace(/\{(tmdb-\d+|Extended(?:\s+Edition)?|Director'?s\s+Cut|Unrated|IMAX(?:\s+Edition)?|Theatrical(?:\s+Cut)?|Final\s+Cut|Ultimate\s+Edition|Remastered|Special\s+Edition)\}/gi, (m) => {
    const idx = protectedTags.push(m) - 1;
    return `__MS_TAG_${idx}__`;
  });
  // Clean unreplaced tokens and collapse empty brackets/spaces
  out = out.replace(/\{[a-zA-Z0-9_]+\}/g, '');
  out = out.replace(/__MS_TAG_(\d+)__/g, (_, i) => protectedTags[Number(i)]);
  out = out.replace(/\(\s*\)/g, '').replace(/\[\s*\]/g, '').replace(/\s+-\s+\./g, '.');
  const parts = normalizeSeparators(out).split('/').map(sanitizeSegment).filter(Boolean);
  return parts.join('/');
}

function findSidecars(filePath) {
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const stem = path.basename(filePath, ext);
  const sidecars = [];
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { return []; }
  const stemLower = stem.toLowerCase();
  for (const name of entries) {
    if (name === path.basename(filePath)) continue;
    const lower = name.toLowerCase();
    const fext = path.extname(lower);
    if (!SIDECAR_EXTS.has(fext)) continue;
    if (lower.startsWith(stemLower + '.') || lower.startsWith(stemLower + '-')) {
      const suffix = name.slice(stem.length);
      sidecars.push({ srcPath: path.join(dir, name), suffix });
    }
  }
  return sidecars;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * Safe MOVE: copy to temp file -> verify size AND SHA-256 checksum -> atomic rename -> delete source.
 * Keeps original untouched and removes temp file if ANY step fails.
 * keepSource is used for the verified-copy fallback of Hardlink mode.
 */
function safeMoveFile(src, dest, opts = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (path.resolve(src) === path.resolve(dest)) return { changed: false };
  const tmpDest = dest + '.ms-tmp-' + crypto.randomBytes(4).toString('hex');
  try {
    const srcStat = fs.statSync(src);
    const srcHash = opts.hashFn ? opts.hashFn(src) : sha256File(src);

    if (opts.copyFn) opts.copyFn(src, tmpDest);
    else fs.copyFileSync(src, tmpDest);

    const dstStat = fs.statSync(tmpDest);
    if (dstStat.size !== srcStat.size) {
      throw new Error(`Size verification failed (src=${srcStat.size}, dst=${dstStat.size})`);
    }
    const dstHash = opts.hashFn ? opts.hashFn(tmpDest) : sha256File(tmpDest);
    if (dstHash !== srcHash) {
      throw new Error(`Checksum verification failed (src=${srcHash.slice(0, 12)}, dst=${dstHash.slice(0, 12)})`);
    }

    fs.renameSync(tmpDest, dest);
    if (!opts.keepSource) fs.unlinkSync(src);
    return { changed: true, actualMode: opts.keepSource ? 'copy' : 'move', size: srcStat.size, sha256: srcHash };
  } catch (err) {
    try { if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest); } catch {}
    throw err;
  }
}

function shareLocation(p, roots) {
  const abs = path.resolve(p);
  let best = null;
  for (const root of roots) {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (abs === root || abs.startsWith(prefix)) {
      if (!best || root.length > best.root.length) {
        const rest = abs === root ? '' : abs.slice(prefix.length);
        best = { root, share: rest.split(path.sep)[0] || '' };
      }
    }
  }
  return best;
}

function realParentPath(p) {
  const abs = path.resolve(p);
  try { return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); }
  catch { return abs; }
}

// Unraid combines separate shares under /media, so a successful rename there
// does not necessarily mean both files are on the same physical drive.
function crossesStorageBoundary(src, dest, opts = {}) {
  const roots = new Set(['/media', '/mnt/user']);
  const configured = opts.mediaRoot || process.env.MEDIA_ROOT;
  if (configured) {
    roots.add(path.resolve(configured));
    try { roots.add(fs.realpathSync(configured)); } catch {}
  }
  const pairs = [
    [path.resolve(src), path.resolve(dest)],
    [realParentPath(src), realParentPath(dest)]
  ];
  for (const [a, b] of pairs) {
    const la = shareLocation(a, roots);
    const lb = shareLocation(b, roots);
    if (la || lb) {
      if (!la || !lb) return true;
      // /mnt/user and /media are aliases for the same Unraid user shares.
      const ra = la.root === '/mnt/user' ? '/media' : la.root;
      const rb = lb.root === '/mnt/user' ? '/media' : lb.root;
      if (ra !== rb || la.share !== lb.share) return true;
    }
  }
  try {
    if (fs.lstatSync(src).dev !== fs.statSync(path.dirname(dest)).dev) return true;
  } catch {}
  return false;
}

function moveOrLink(src, dest, mode = 'move', opts = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (path.resolve(src) === path.resolve(dest)) return { changed: false };
  const selected = normalizeTransferMode(mode);
  const cross = selected === 'move' ? false : crossesStorageBoundary(src, dest, opts);

  if (selected === 'hardlink') {
    if (!cross) {
      let linked = false;
      if (!fs.existsSync(dest)) {
        try {
          fs.linkSync(src, dest);
          linked = true;
        } catch {}
      } else {
        // Replace an existing destination only after the new hardlink exists.
        const tmp = dest + '.ms-tmp-' + crypto.randomBytes(4).toString('hex');
        try {
          fs.linkSync(src, tmp);
          fs.renameSync(tmp, dest);
          linked = true;
        } catch {} finally {
          try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
        }
      }
      if (linked) return { changed: true, actualMode: 'hardlink' };
    }
    return safeMoveFile(src, dest, { ...opts, keepSource: true });
  }

  if (selected === 'atomic') {
    if (cross) {
      return { ...safeMoveFile(src, dest, opts), fallback: true, fallbackReason: 'different-shares-or-devices' };
    }
    try {
      fs.renameSync(src, dest);
      return { changed: true, actualMode: 'atomic' };
    } catch (err) {
      if (err.code !== 'EXDEV') throw err;
      return { ...safeMoveFile(src, dest, opts), fallback: true, fallbackReason: 'EXDEV' };
    }
  }
  return safeMoveFile(src, dest, opts);
}

// Recycling must free the library destination before the incoming upgrade is placed there.
function recycleFile(src, dest, mode, opts = {}) {
  const res = moveOrLink(src, dest, mode, opts);
  if (res.changed && (res.actualMode === 'hardlink' || res.actualMode === 'copy')) {
    try {
      fs.unlinkSync(src);
    } catch (err) {
      try { fs.unlinkSync(dest); } catch {}
      throw err;
    }
  }
  return res;
}

function cleanupFolder(dirPath, stopAtRoot, { cleanupEmpty = true, cleanupJunk = true, junkFilenames = [] } = {}) {
  const removed = [];
  const junkSet = new Set((junkFilenames || []).map(x => x.toLowerCase()));
  let cur = path.resolve(dirPath);
  const stop = stopAtRoot ? path.resolve(stopAtRoot) : null;
  for (let depth = 0; depth < 8; depth++) {
    if (!cur || cur === '/' || (stop && cur === stop)) break;
    if (!fs.existsSync(cur)) break;
    let entries;
    try { entries = fs.readdirSync(cur); } catch { break; }
    if (cleanupJunk) {
      for (const name of entries) {
        if (junkSet.has(name.toLowerCase())) {
          const p = path.join(cur, name);
          try {
            if (fs.statSync(p).isFile()) {
              fs.unlinkSync(p);
              removed.push(p);
            }
          } catch {}
        }
      }
      try { entries = fs.readdirSync(cur); } catch { break; }
    }
    if (cleanupEmpty && entries.length === 0) {
      try {
        fs.rmdirSync(cur);
        removed.push(cur);
      } catch { break; }
      cur = path.dirname(cur);
    } else {
      break;
    }
  }
  return removed;
}

function uniquePath(filePath) {
  if (!fs.existsSync(filePath)) return filePath;
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const stem = path.basename(filePath, ext);
  return path.join(dir, `${stem}-${Date.now()}${ext}`);
}

function applyRenamePlan(items, settings, cache, tab, stopRoot, transferOpts = {}) {
  const mode = normalizeTransferMode(settings && settings.mode);
  const moveOpts = { mediaRoot: transferOpts.mediaRoot };
  const qp = (settings && settings.qualityProtection) || { enabled: false };
  const batchId = 'batch-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');
  const operations = [];
  const held = [];
  const upgraded = [];
  const errors = [];
  const unchanged = [];
  const touchedDirs = new Set();

  for (const item of items) {
    if (!item || !item.srcPath || !item.destPath) {
      errors.push({ srcPath: item && item.srcPath || '', error: 'Source or destination path is missing' });
      continue;
    }
    if (!fs.existsSync(item.srcPath)) {
      errors.push({ srcPath: item.srcPath, error: 'Source file not found' });
      continue;
    }
    let recycledExisting = null;
    let upgradeEntry = null;
    let mainTransferred = false;
    try {
      let targetDest = normalizeDestinationPath(item.destPath, transferOpts.mediaRoot);
      if (targetDest.includes('\0') || targetDest.split('/').includes('..')) {
        throw new Error('Invalid destination path: ' + targetDest);
      }
      let qualityOutcome = null;

      // Quality protection when destination already exists
      if (qp.enabled && path.resolve(item.srcPath) !== path.resolve(targetDest) && fs.existsSync(targetDest)) {
        const mediaType = tab === 'music' ? 'music' : 'video';
        const incInfo = { filePath: item.srcPath, ...(item.probe || {}), source: item.source || (item.meta && item.meta.source) || '' };
        const exInfo = { filePath: targetDest, size: fs.statSync(targetDest).size };
        const cmp = compareQuality(incInfo, exInfo, mediaType);
        qualityOutcome = cmp;
        if (cmp.decision === 'reject') {
          const holdDir = normalizeDestinationPath(qp.holdingDir || '/media/Video Editing/Needs To Be Edited/_Holding', transferOpts.mediaRoot);
          const holdDest = uniquePath(path.join(holdDir, path.basename(item.srcPath)));
          const res = moveOrLink(item.srcPath, holdDest, mode, moveOpts);
          if (!res.changed) errors.push({ srcPath: item.srcPath, error: 'File was not moved to the holding folder' });
          if (res.changed) {
            touchedDirs.add(path.dirname(item.srcPath));
            operations.push({ srcPath: item.srcPath, destPath: holdDest, mode: res.actualMode, sidecars: [], status: 'held', qualityReason: cmp.reason });
            held.push({ srcPath: item.srcPath, holdDest, reason: cmp.reason });
          }
          continue;
        }
        if (cmp.decision === 'upgrade') {
          const recycleDir = normalizeDestinationPath(qp.recycleDir || '/media/Video Editing/Needs To Be Edited/_Recycle', transferOpts.mediaRoot);
          const recycleDest = uniquePath(path.join(recycleDir, path.basename(targetDest)));
          const recycled = recycleFile(targetDest, recycleDest, mode, moveOpts);
          recycledExisting = { originalPath: targetDest, recyclePath: recycleDest, mode: recycled.actualMode };
          upgradeEntry = { srcPath: item.srcPath, destPath: targetDest, recycledTo: recycleDest, reason: cmp.reason };
          upgraded.push(upgradeEntry);
        }
      }

      const sidecars = findSidecars(item.srcPath);
      const res = moveOrLink(item.srcPath, targetDest, mode, moveOpts);
      if (res.changed) {
        mainTransferred = true;
        touchedDirs.add(path.dirname(item.srcPath));
        const destDir = path.dirname(targetDest);
        const destStem = path.basename(targetDest, path.extname(targetDest));
        const movedSidecars = [];
        for (const sc of sidecars) {
          const scDest = path.join(destDir, destStem + sc.suffix);
          try {
            const scRes = moveOrLink(sc.srcPath, scDest, mode, moveOpts);
            if (scRes.changed) {
              movedSidecars.push({ srcPath: sc.srcPath, destPath: scDest, mode: scRes.actualMode });
            }
          } catch (err) {
            errors.push({ srcPath: sc.srcPath, error: err.message });
          }
        }
        operations.push({
          srcPath: item.srcPath,
          destPath: targetDest,
          mode: res.actualMode,
          sidecars: movedSidecars,
          recycledExisting,
          status: recycledExisting ? 'upgraded' : 'moved',
          qualityOutcome
        });
      } else {
        if (path.resolve(item.srcPath) === path.resolve(targetDest)) {
          unchanged.push({ srcPath: item.srcPath, destPath: targetDest, reason: 'File is already at the destination' });
        } else {
          errors.push({ srcPath: item.srcPath, error: 'File was not moved' });
        }
      }
    } catch (err) {
      let message = err.message;
      if (recycledExisting && !mainTransferred && !fs.existsSync(recycledExisting.originalPath)) {
        try {
          moveOrLink(recycledExisting.recyclePath, recycledExisting.originalPath, mode === 'atomic' ? 'atomic' : 'move', moveOpts);
          const idx = upgraded.indexOf(upgradeEntry);
          if (idx !== -1) upgraded.splice(idx, 1);
        } catch (rollbackErr) {
          message += '; could not restore recycled file from ' + recycledExisting.recyclePath + ': ' + rollbackErr.message;
        }
      }
      errors.push({ srcPath: item.srcPath, error: message });
    }
  }

  const cleaned = [];
  if (mode !== 'hardlink' && (settings.cleanupEmptyFolders || settings.cleanupJunkFiles)) {
    for (const dir of touchedDirs) {
      cleaned.push(...cleanupFolder(dir, stopRoot, {
        cleanupEmpty: settings.cleanupEmptyFolders,
        cleanupJunk: settings.cleanupJunkFiles,
        junkFilenames: settings.junkFilenames
      }));
    }
  }

  if (operations.length && cache) {
    cache.recordUndoBatch(batchId, tab, `${operations.length} ${tab} item${operations.length === 1 ? '' : 's'} (${mode})`, operations);
  }

  return { batchId, applied: operations.length, operations, held, upgraded, cleaned, errors, unchanged };
}

function undoBatch(batchId, cache, settings = null, transferOpts = {}) {
  const batch = cache.getUndoBatch(batchId);
  if (!batch) throw new Error('Undo batch not found');
  if (batch.undone) throw new Error('Batch already undone');
  let restored = 0;
  const errors = [];
  const selected = settings ? normalizeTransferMode(settings.mode) : 'move';
  // Hardlink undo removes the extra link; restoring the previous library file must move it back.
  const restoreMode = selected === 'atomic' ? 'atomic' : 'move';
  const moveOpts = { mediaRoot: transferOpts.mediaRoot };
  const restore = (from, to) => moveOrLink(from, to, restoreMode, moveOpts);
  for (const op of [...batch.operations].reverse()) {
    try {
      if (op.mode === 'hardlink' || op.mode === 'copy') {
        if (fs.existsSync(op.destPath)) {
          if (!fs.existsSync(op.srcPath)) {
            // The original is gone; restore the remaining copy instead of deleting it.
            restore(op.destPath, op.srcPath);
          } else {
            fs.unlinkSync(op.destPath);
          }
        }
        for (const sc of op.sidecars || []) {
          if (fs.existsSync(sc.destPath)) {
            if (!fs.existsSync(sc.srcPath)) restore(sc.destPath, sc.srcPath);
            else fs.unlinkSync(sc.destPath);
          }
        }
      } else {
        if (fs.existsSync(op.destPath)) {
          restore(op.destPath, op.srcPath);
        }
        for (const sc of op.sidecars || []) {
          if (fs.existsSync(sc.destPath)) restore(sc.destPath, sc.srcPath);
        }
      }
      if (op.recycledExisting && fs.existsSync(op.recycledExisting.recyclePath)) {
        restore(op.recycledExisting.recyclePath, op.recycledExisting.originalPath);
      }
      restored++;
    } catch (err) {
      errors.push({ op, error: err.message });
    }
  }
  cache.markUndone(batchId);
  return { batchId, restored, errors };
}

async function refreshPlexLibrary(settings, tab, fetchFn = fetch) {
  const plex = settings && settings.plex;
  if (!plex || !plex.autoRefresh || !plex.url || !plex.token) return { refreshed: false };
  const secId = plex.sections && plex.sections[tab];
  if (!secId) return { refreshed: false };
  try {
    const url = `${plex.url.replace(/\/+$/, '')}/library/sections/${encodeURIComponent(secId)}/refresh?X-Plex-Token=${encodeURIComponent(plex.token)}`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(5000) });
    return { refreshed: res.ok, status: res.status };
  } catch (err) {
    return { refreshed: false, error: err.message };
  }
}

module.exports = {
  refreshPlexLibrary,
  sanitizeSegment,
  formatRenameDate,
  buildAudioLangTag,
  buildVideoTag,
  buildKhzTag,
  renderTemplate,
  withExtraTokens,
  captureTokens,
  findSidecars,
  sha256File,
  safeMoveFile,
  moveOrLink,
  cleanupFolder,
  applyRenamePlan,
  undoBatch
};
