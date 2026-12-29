'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SIDECAR_EXTS = new Set(['.srt', '.ass', '.ssa', '.sub', '.idx', '.vtt', '.nfo', '.jpg', '.jpeg', '.png', '.webp']);

function sanitizeSegment(str) {
  return String(str || '')
    .replace(/[<>:"|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '')
    .trim();
}

// Extra tokens shared by every tab. Existing tokens always win.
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
  let out = String(template || '{title}.{ext}');
  for (const [k, v] of Object.entries(tokens || {})) {
    const val = v === undefined || v === null ? '' : String(v);
    out = out.split('{' + k + '}').join(val);
  }
  // Clean unreplaced tokens and collapse empty brackets/spaces
  out = out.replace(/\{[a-zA-Z0-9_]+\}/g, '');
  out = out.replace(/\[\s*\]/g, '').replace(/\(\s*\)/g, '');
  const parts = out.split('/').map(seg => sanitizeSegment(seg)).filter(Boolean);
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
      const suffix = name.slice(stem.length); // e.g. ".en.forced.srt" or "-poster.jpg"
      sidecars.push({ srcPath: path.join(dir, name), suffix });
    }
  }
  return sidecars;
}

function moveOrLink(src, dest, mode = 'move') {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (path.resolve(src) === path.resolve(dest)) return { changed: false };
  if (mode === 'hardlink') {
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
    try {
      fs.linkSync(src, dest);
      return { changed: true, actualMode: 'hardlink' };
    } catch {
      fs.copyFileSync(src, dest);
      return { changed: true, actualMode: 'copy' };
    }
  }
  try {
    fs.renameSync(src, dest);
    return { changed: true, actualMode: 'move' };
  } catch (err) {
    if (err.code === 'EXDEV') {
      fs.copyFileSync(src, dest);
      fs.unlinkSync(src);
      return { changed: true, actualMode: 'move' };
    }
    throw err;
  }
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

function applyRenamePlan(items, settings, cache, tab, stopRoot) {
  const mode = settings.mode === 'hardlink' ? 'hardlink' : 'move';
  const batchId = 'batch-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');
  const operations = [];
  const errors = [];
  const touchedDirs = new Set();

  for (const item of items) {
    if (!item.srcPath || !item.destPath) continue;
    if (!fs.existsSync(item.srcPath)) {
      errors.push({ srcPath: item.srcPath, error: 'Source file not found' });
      continue;
    }
    try {
      const sidecars = findSidecars(item.srcPath);
      const res = moveOrLink(item.srcPath, item.destPath, mode);
      if (res.changed) {
        touchedDirs.add(path.dirname(item.srcPath));
        const destDir = path.dirname(item.destPath);
        const destStem = path.basename(item.destPath, path.extname(item.destPath));
        const movedSidecars = [];
        for (const sc of sidecars) {
          const scDest = path.join(destDir, destStem + sc.suffix);
          const scRes = moveOrLink(sc.srcPath, scDest, mode);
          if (scRes.changed) {
            movedSidecars.push({ srcPath: sc.srcPath, destPath: scDest, mode: scRes.actualMode });
          }
        }
        operations.push({
          srcPath: item.srcPath,
          destPath: item.destPath,
          mode: res.actualMode,
          sidecars: movedSidecars
        });
      }
    } catch (err) {
      errors.push({ srcPath: item.srcPath, error: err.message });
    }
  }

  const cleaned = [];
  if (mode === 'move' && (settings.cleanupEmptyFolders || settings.cleanupJunkFiles)) {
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

  return { batchId, applied: operations.length, operations, cleaned, errors };
}

function undoBatch(batchId, cache) {
  const batch = cache.getUndoBatch(batchId);
  if (!batch) throw new Error('Undo batch not found');
  if (batch.undone) throw new Error('Batch already undone');
  let restored = 0;
  const errors = [];
  for (const op of [...batch.operations].reverse()) {
    try {
      if (op.mode === 'hardlink' || op.mode === 'copy') {
        if (fs.existsSync(op.destPath)) fs.unlinkSync(op.destPath);
        for (const sc of op.sidecars || []) {
          if (fs.existsSync(sc.destPath)) fs.unlinkSync(sc.destPath);
        }
        restored++;
      } else {
        if (fs.existsSync(op.destPath)) {
          moveOrLink(op.destPath, op.srcPath, 'move');
          for (const sc of op.sidecars || []) {
            if (fs.existsSync(sc.destPath)) moveOrLink(sc.destPath, sc.srcPath, 'move');
          }
          restored++;
        }
      }
    } catch (err) {
      errors.push({ destPath: op.destPath, error: err.message });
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
  captureTokens,
  sanitizeSegment,
  renderTemplate,
  findSidecars,
  moveOrLink,
  cleanupFolder,
  applyRenamePlan,
  undoBatch,
  refreshPlexLibrary
};
