'use strict';
const fs = require('fs');
const path = require('path');
const { probeMedia } = require('./media-probe');

const VIDEO_EXT = /\.(mkv|mp4|avi|m4v|mov|wmv|ts|webm)$/i;
const AUDIO_EXT = /\.(flac|mp3|m4a|aac|ogg|opus|wav|alac)$/i;
const COMIC_EXT = /\.(cbz|cbr|cb7|pdf)$/i;

function walk(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

function normalizeKey(tab, filename) {
  const stem = path.basename(filename, path.extname(filename)).toLowerCase();
  if (tab === 'movies' || tab === 'animeMovies') {
    const m = stem.match(/^(.+?)(?:[\s._-]+|\()((?:19|20)\d{2})(?:\)|[\s._-]|$)/);
    const title = (m ? m[1] : stem).replace(/\b(2160p|1080p|720p|480p|4k|uhd|hdr|hevc|x265|x264|bluray|web-dl|remux|atmos|dts|aac)\b.*/i, '').replace(/[^a-z0-9]+/g, ' ').trim();
    return m ? `${title}|${m[2]}` : title;
  }
  if (tab === 'tv' || tab === 'anime') {
    const ep = stem.match(/s(\d{1,2})e(\d{1,3})/i);
    const series = (ep ? stem.slice(0, ep.index) : stem).replace(/^\[[^\]]+\]\s*/, '').replace(/[^a-z0-9]+/g, ' ').trim();
    return ep ? `${series}|s${ep[1].padStart(2, '0')}e${ep[2].padStart(2, '0')}` : series;
  }
  if (tab === 'music') {
    return stem.replace(/^\d{1,3}[\s._-]+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
  }
  // comics
  const clean = stem.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[^a-z0-9#]+/g, ' ').trim();
  return clean;
}

function qualityScore(tab, item) {
  if (tab === 'comics') {
    const ext = path.extname(item.path).toLowerCase();
    return (ext === '.cbz' ? 1000 : ext === '.cbr' ? 500 : 100) + Math.min(400, Math.round(item.size / (1024 * 1024)));
  }
  if (tab === 'music') {
    const ext = path.extname(item.path).toLowerCase();
    const fmtScore = ext === '.flac' || ext === '.alac' || ext === '.wav' ? 2000 : ext === '.m4a' || ext === '.opus' ? 900 : 600;
    return fmtScore + Math.round((item.bitrate || 0) / 1000) + Math.round(item.size / (1024 * 1024));
  }
  const resScore = { '2160p': 4000, '1080p': 2000, '720p': 1000, '480p': 400 }[item.vf] || 200;
  const hdrBonus = item.hdr ? 300 : 0;
  const codecBonus = item.vc === 'HEVC' || item.vc === 'AV1' ? 150 : 50;
  return resScore + hdrBonus + codecBonus + Math.min(500, Math.round(item.size / (50 * 1024 * 1024)));
}

async function scanDuplicates(tab, folderPath) {
  const rx = tab === 'music' ? AUDIO_EXT : tab === 'comics' ? COMIC_EXT : VIDEO_EXT;
  const files = walk(folderPath).filter(p => rx.test(p));
  const groups = new Map();
  for (const p of files) {
    const key = normalizeKey(tab, p);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }

  const duplicates = [];
  for (const [key, list] of groups.entries()) {
    if (list.length < 2) continue;
    const detailed = [];
    for (const p of list) {
      const stat = fs.statSync(p);
      let probe = { vf: '', vc: '', hdr: '', ac: '', bitrate: 0 };
      if (tab !== 'comics') {
        probe = await probeMedia(p);
      }
      const entry = {
        path: p,
        name: path.basename(p),
        ext: path.extname(p).toLowerCase(),
        size: stat.size,
        vf: probe.vf || '',
        vc: probe.vc || '',
        hdr: probe.hdr || '',
        ac: probe.ac || '',
        bitrate: probe.bitrate || 0
      };
      entry.qualityScore = qualityScore(tab, entry);
      detailed.push(entry);
    }
    detailed.sort((a, b) => b.qualityScore - a.qualityScore);
    detailed[0].recommendedKeep = true;
    duplicates.push({ key, tab, count: detailed.length, items: detailed });
  }
  return duplicates;
}

module.exports = { scanDuplicates, normalizeKey, qualityScore };
