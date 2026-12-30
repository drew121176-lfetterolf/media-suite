'use strict';
const { learnedItem } = require('../core/learned-rules');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { probeMedia, runFpcalc, extractAudioWindow } = require('../core/media-probe');
const { renderTemplate, buildKhzTag } = require('../core/file-ops');
const { resolveEffectiveDest } = require('../core/destinations');

const AUDIO_EXT = /\.(flac|mp3|m4a|aac|ogg|opus|wav|alac)$/i;

function walkAudio(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkAudio(p, out);
    else if (e.isFile() && AUDIO_EXT.test(e.name)) out.push(p);
  }
  return out;
}

function parseMusicFilename(filePath, probeTags = {}) {
  const ext = path.extname(filePath).replace(/^\./, '');
  const stem = path.basename(filePath, '.' + ext);
  const parent = path.basename(path.dirname(filePath));
  const discMatch = (parent + ' ' + stem).match(/\b(?:Disc|CD)[\s._-]?(\d{1,2})\b/i);
  const trackMatch = stem.match(/^(\d{1,2})[\s._-]+(.+)$/);
  const tagArtist = probeTags.artist || probeTags.ARTIST || probeTags.album_artist || '';
  const tagAlbum = probeTags.album || probeTags.ALBUM || '';
  const tagTitle = probeTags.title || probeTags.TITLE || '';
  const tagYear = String(probeTags.date || probeTags.DATE || probeTags.year || '').slice(0, 4);
  const tagTrack = String(probeTags.track || probeTags.TRACKNUMBER || '').split('/')[0];

  let artist = tagArtist;
  let title = tagTitle || (trackMatch ? trackMatch[2].trim() : stem);
  if (!artist && title.includes(' - ')) {
    const parts = title.split(' - ');
    artist = parts[0].trim();
    title = parts.slice(1).join(' - ').trim();
  }
  return {
    artist: artist || 'Unknown Artist',
    album: tagAlbum || parent || 'Unknown Album',
    year: tagYear || '',
    track: Number(tagTrack || (trackMatch ? trackMatch[1] : 1)) || 1,
    disc: discMatch ? Number(discMatch[1]) : (Number(String(probeTags.disc || '').split('/')[0]) || 0),
    title,
    ext
  };
}

async function lookupAcoustId(fp, settings, cache, fetchFn = fetch) {
  const key = settings.apiKeys && settings.apiKeys.acoustid;
  if (!key || !fp) return [];
  const cacheKey = `acoustid:${fp.duration}:${fp.fingerprint.slice(0, 48)}`;
  if (cache) {
    const cached = cache.get(cacheKey);
    if (cached) return cached;
  }
  try {
    if (cache) await cache.rateLimit('acoustid', 350);
    const qs = new URLSearchParams({
      client: key,
      meta: 'recordings releasegroups releases tracks',
      duration: String(fp.duration),
      fingerprint: fp.fingerprint
    });
    const res = await fetchFn('https://api.acoustid.org/v2/lookup?' + qs.toString(), { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const data = await res.json();
    const out = [];
    for (const r of (data.results || []).slice(0, 5)) {
      for (const rec of (r.recordings || []).slice(0, 2)) {
        const artist = (rec.artists && rec.artists[0] && rec.artists[0].name) || 'Unknown Artist';
        const rg = rec.releasegroups && rec.releasegroups[0];
        const album = (rg && rg.title) || 'Single';
        out.push({
          id: rec.id || r.id,
          source: 'AcoustID',
          artist,
          album,
          title: rec.title || 'Unknown Track',
          year: '',
          label: `${artist} — ${rec.title}`,
          subtitle: album,
          score: Math.round((r.score || 0.85) * 100)
        });
      }
    }
    const top5 = out.slice(0, 5);
    if (cache && top5.length) cache.set(cacheKey, 'acoustid', top5);
    return top5;
  } catch {
    return [];
  }
}

function buildMusicDest(candidate, parsed, settings, probe = {}) {
  const destInfo = resolveEffectiveDest('music', settings, { title: candidate.album || parsed.album });
  const destRoot = destInfo.destRoot;
  const tpl = (settings.templates && settings.templates.music) || '{artist}/{album}/{title} [{year}]{khzTag}.{ext}';
  const disc = candidate.disc ?? parsed.disc;
  const tokens = {
    artist: candidate.artist || parsed.artist || 'Unknown Artist',
    album: candidate.album || parsed.album || 'Unknown Album',
    year: candidate.year || parsed.year || 'Unknown',
    discDir: disc && disc > 0 ? `Disc ${disc}/` : '',
    track2: String(candidate.track ?? parsed.track ?? 1).padStart(2, '0'),
    title: candidate.title || parsed.title,
    track: String(candidate.track ?? parsed.track ?? 1),
    disc: disc ? String(disc) : '',
    sampleRateKhz: (probe && probe.sampleRateKhz) || '',
    khzTag: buildKhzTag(probe && probe.sampleRateKhz),
    ext: parsed.ext
  };
  return path.join(destRoot, renderTemplate(tpl, tokens));
}

async function scanMusic(folderPath, settings, { cache, ai, fetchFn = fetch, learned } = {}) {
  const files = walkAudio(folderPath);
  const items = [];
  const folderAlbumMap = new Map();

  for (const srcPath of files) {
    const probe = await probeMedia(srcPath);
    const parsed = parseMusicFilename(srcPath, probe.tags || {});
    const known = learned && learned('music', parsed, srcPath);
    if (known) { items.push(learnedItem('music', srcPath, parsed, probe, [], known, buildMusicDest(known, parsed, settings))); continue; }
    const fp = await runFpcalc(srcPath);
    let candidates = await lookupAcoustId(fp, settings, cache, fetchFn);
    if (!candidates.length) {
      candidates = [{
        id: '',
        source: probe.tags && probe.tags.title ? 'ID3/FLAC Tags' : 'Filename',
        artist: parsed.artist,
        album: parsed.album,
        year: parsed.year,
        track: parsed.track,
        disc: parsed.disc,
        title: parsed.title,
        label: `${parsed.artist} — ${parsed.title}`,
        subtitle: `${parsed.album}${parsed.year ? ' (' + parsed.year + ')' : ''}`,
        score: (probe.tags && probe.tags.title && probe.tags.artist) ? 88 : 65
      }];
    }

    const dir = path.dirname(srcPath);
    if (settings.folderAlbumLock) {
      if (!folderAlbumMap.has(dir) && candidates[0].album && candidates[0].album !== 'Unknown Album') {
        folderAlbumMap.set(dir, { artist: candidates[0].artist, album: candidates[0].album, year: candidates[0].year });
      } else if (folderAlbumMap.has(dir)) {
        const locked = folderAlbumMap.get(dir);
        candidates[0] = { ...candidates[0], artist: locked.artist, album: locked.album, year: locked.year || candidates[0].year };
      }
    }

    const picked = candidates[0];
    const confidence = (picked.source === 'AcoustID' || picked.score >= 86) ? 'green' : (picked.artist !== 'Unknown Artist' ? 'yellow' : 'red');
    const destPath = buildMusicDest(picked, parsed, settings, probe);
    items.push({
      id: 'mus-' + crypto.createHash('md5').update(srcPath).digest('hex').slice(0, 10),
      tab: 'music',
      srcPath,
      filename: path.basename(srcPath),
      destPath,
      confidence,
      approved: confidence === 'green',
      parsed,
      probe,
      sidecars: [],
      candidates: candidates.slice(0, 5),
      pickedIndex: 0,
      ollamaReason: picked.source === 'AcoustID' ? 'Matched via AcoustID audio fingerprint' : `Matched via ${picked.source}`,
      usedOllama: false
    });
  }
  return items;
}

async function deepSampleMusic(item, settings, { ai }) {
  const dur = (item.probe && item.probe.duration) || 240;
  let transcript = '';
  for (const pct of [0.15, 0.5, 0.8]) {
    const wav = await extractAudioWindow(item.srcPath, dur * pct, 20);
    if (wav && ai) {
      try {
        const t = await ai.callWhisper(settings, wav, { filename: 'sample.wav', label: `Whisper ${item.filename}` });
        if (t) { transcript = t; break; }
      } catch {}
    }
  }
  const disamb = ai ? await ai.disambiguateTop5(settings, {
    tab: 'music', filename: item.filename, clues: item.parsed, transcript, candidates: item.candidates
  }) : { pickedIndex: 0, reason: 'Whisper audio sample complete', usedOllama: false };
  const pickedIndex = disamb.pickedIndex >= 0 ? disamb.pickedIndex : 0;
  const picked = item.candidates[pickedIndex] || item.candidates[0];
  return {
    ...item,
    pickedIndex,
    ollamaReason: disamb.reason,
    usedOllama: disamb.usedOllama,
    transcript: transcript.slice(0, 400),
    destPath: buildMusicDest(picked, item.parsed, settings, item.probe)
  };
}

module.exports = { parseMusicFilename, buildMusicDest, scanMusic, deepSampleMusic };
