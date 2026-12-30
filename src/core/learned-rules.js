'use strict';
const path = require('path');
const crypto = require('crypto');

const REASON = 'Learned from your earlier fix';
const KEEP = {
  movies: ['id', 'source', 'title', 'year', 'posterUrl', 'subtitle'],
  animeMovies: ['id', 'anilistId', 'source', 'title', 'year', 'englishTitle', 'romajiTitle', 'nativeTitle', 'posterUrl', 'subtitle'],
  tv: ['id', 'source', 'series', 'year', 'posterUrl', 'subtitle'],
  anime: ['id', 'anilistId', 'source', 'series', 'year', 'englishTitle', 'romajiTitle', 'nativeTitle', 'posterUrl', 'subtitle'],
  music: ['id', 'source', 'artist', 'album', 'title', 'year'],
  comics: ['id', 'source', 'series', 'publisher']
};
const EDITABLE = {
  movies: ['title', 'year'], animeMovies: ['title', 'year'],
  tv: ['series', 'year', 'season'], anime: ['series', 'year', 'season'],
  music: ['artist', 'album', 'title', 'year'], comics: ['series', 'publisher']
};

function normalize(s, keepYears = false) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/^\s*\[[^\]]*\]/, '')
    .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, ' ')
    .replace(/\b(2160p|1080p|720p|480p|4k|uhd|hdr10?|hevc|[xh]26[45]|bluray|blu-ray|bdrip|web-?dl|webrip|hdtv|remux|10bit|dual[ -]audio|proper|repack)\b.*$/, '')
    .replace(/\bs\d{1,2}e\d{1,3}\b|\b\d{1,2}x\d{2,3}\b|\b(?:episode|ep)\s*\d+\b/g, ' ')
    .replace(/(?<=\S\s+)(?:19|20)\d{2}\b/g, keepYears ? '$&' : ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function patternFor(tab, parsed = {}, srcPath = '') {
  let base;
  if (tab === 'movies' || tab === 'animeMovies') base = parsed.title;
  else if (tab === 'tv' || tab === 'anime') base = parsed.series;
  else if (tab === 'music') base = (parsed.artist && parsed.artist !== 'Unknown Artist' ? parsed.artist : parsed.album) + ' ' + parsed.title;
  else if (tab === 'comics') base = (parsed.embedded && parsed.embedded.series) || parsed.series || parsed.decodedStem;
  let text = String(base || path.basename(srcPath, path.extname(srcPath)));
  // The TV parser drops the brackets but keeps a leading [Group] tag.
  const g = path.basename(srcPath).match(/^\s*\[([^\]]+)\]/);
  if (g && (tab === 'tv' || tab === 'movies')) {
    const tag = g[1].replace(/[._]+/g, ' ').trim();
    if (tag && text.startsWith(tag + ' ')) text = text.slice(tag.length);
  }
  return normalize(text, tab === 'comics' || tab === 'music');
}

function describe(tab, m) {
  if (tab === 'music') return m.artist + ' — ' + m.title;
  if (tab === 'comics') return m.series + (m.publisher ? ' (' + m.publisher + ')' : '');
  return (m.title || m.series) + (m.year ? ' (' + m.year + ')' : '') + (m.seasonOffset ? ', season ' + (m.seasonOffset > 0 ? '+' : '') + m.seasonOffset : '');
}

class LearnedRules {
  constructor(db) {
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS learned_rules (id INTEGER PRIMARY KEY AUTOINCREMENT, tab TEXT NOT NULL, pattern TEXT NOT NULL, mapping TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(tab, pattern))');
  }
  row(r) { const mapping = JSON.parse(r.mapping); return { id: r.id, tab: r.tab, pattern: r.pattern, mapping, mapped: describe(r.tab, mapping), createdAt: r.created_at }; }
  list() { return this.db.prepare('SELECT * FROM learned_rules ORDER BY created_at DESC, id DESC').all().map(r => this.row(r)); }
  replaceAll(list) {
    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM learned_rules');
      const insert = this.db.prepare('INSERT OR REPLACE INTO learned_rules (tab, pattern, mapping, created_at) VALUES (?, ?, ?, ?)');
      for (const r of list) {
        insert.run(String(r.tab), String(r.pattern || r.key), JSON.stringify(r.mapping), Number(r.createdAt) || Date.now());
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  remove(id) { return this.db.prepare('DELETE FROM learned_rules WHERE id = ?').run(Number(id)).changes > 0; }
  clear() { return this.db.prepare('DELETE FROM learned_rules').run().changes; }

  // Only ever called from a manual override or manual edit.
  learn(item, cand) {
    const pattern = patternFor(item.tab, item.parsed, item.srcPath);
    if (!pattern || !KEEP[item.tab]) return null;
    const m = {};
    for (const k of KEEP[item.tab]) if (cand[k]) m[k] = String(cand[k]);
    if ((item.tab === 'tv' || item.tab === 'anime') && cand.seasonOffset) m.seasonOffset = cand.seasonOffset;
    this.db.prepare('INSERT INTO learned_rules (tab, pattern, mapping, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(tab, pattern) DO UPDATE SET mapping = excluded.mapping, created_at = excluded.created_at')
      .run(item.tab, pattern, JSON.stringify(m), Date.now());
    return this.row(this.db.prepare('SELECT * FROM learned_rules WHERE tab = ? AND pattern = ?').get(item.tab, pattern));
  }

  find(tab, parsed, srcPath) {
    const pattern = patternFor(tab, parsed, srcPath);
    if (!pattern) return null;
    const r = this.db.prepare('SELECT * FROM learned_rules WHERE tab = ? AND pattern = ?').get(tab, pattern);
    if (!r) return null;
    const c = { id: '', source: 'Learned', ...JSON.parse(r.mapping), score: 100, learned: true };
    if (tab === 'tv' || tab === 'anime') {
      c.label = c.series;
      if (c.seasonOffset) c.season = Math.max(0, (parsed.season || 0) + c.seasonOffset);
    } else if (tab === 'music') { c.label = c.artist + ' — ' + c.title; c.subtitle = c.album || ''; }
    else if (tab === 'comics') {
      const e = parsed.embedded || {};
      const f = parsed.formatFlags || {};
      c.issue = e.issue || parsed.issue || '1'; c.date = e.date || parsed.date || '';
      c.formatLabel = f.isAnnual ? 'Annual' : f.isTpb ? 'TPB' : f.isOneShot ? 'One-Shot' : '';
      c.label = c.series + ' #' + c.issue; c.subtitle = c.publisher || '';
    } else c.label = c.title;
    return c;
  }
}

function learnedItem(tab, srcPath, parsed, probe, sidecars, cand, destPath) {
  return {
    id: 'lrn-' + crypto.createHash('md5').update(tab + srcPath).digest('hex').slice(0, 10),
    tab, srcPath, filename: path.basename(srcPath), destPath, confidence: 'green', approved: true,
    parsed, probe, sidecars, candidates: [cand], pickedIndex: 0, ollamaReason: REASON, usedOllama: false, learned: true
  };
}

// Build a candidate from hand-typed fields.
function manualCandidate(item, fields) {
  const cur = (item.candidates && item.candidates[item.pickedIndex || 0]) || {};
  const allowed = EDITABLE[item.tab] || [];
  const c = { ...cur };
  let renamed = false;
  for (const k of allowed) {
    if (fields[k] === undefined || k === 'season') continue;
    const v = String(fields[k]).replace(/[\\/]/g, '-').trim().slice(0, 200);
    if (k === 'year' && v && !/^\d{4}$/.test(v)) throw new Error('Year must be 4 digits.');
    if (['title', 'series'].includes(k) && !v) throw new Error('Enter a ' + k + '.');
    if (['title', 'series'].includes(k) && v !== cur[k]) renamed = true;
    c[k] = v;
  }
  if (renamed) { c.id = ''; c.source = 'Manual'; for (const k of ['anilistId', 'posterUrl', 'englishTitle', 'romajiTitle', 'nativeTitle', 'subtitle', 'epTitle']) delete c[k]; }
  if (allowed.includes('season') && fields.season !== undefined && String(fields.season).trim() !== '') {
    const s = Number(fields.season);
    if (!Number.isInteger(s) || s < 0 || s > 99) throw new Error('Season must be a number from 0 to 99.');
    c.season = s; c.seasonOffset = s - (item.parsed.season || 0);
  }
  c.score = 100;
  c.label = item.tab === 'music' ? c.artist + ' — ' + c.title : item.tab === 'comics' ? c.series + ' #' + c.issue : (c.title || c.series);
  return c;
}

module.exports = { LearnedRules, learnedItem, manualCandidate, patternFor, normalize, EDITABLE, REASON };
