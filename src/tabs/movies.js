'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { probeMedia, extractVideoFrames, extractAudioWindow } = require('../core/media-probe');
const { renderTemplate, findSidecars, buildAudioLangTag, buildVideoTag, formatRenameDate } = require('../core/file-ops');
const { detectSourceFromText } = require('../core/quality');
const { resolveEffectiveDest } = require('../core/destinations');
const { learnedItem } = require('../core/learned-rules');

const VIDEO_EXT = /\.(mkv|mp4|avi|m4v|mov|wmv|ts|webm)$/i;
const EDITION_RX = /\b(Director'?s\s*Cut|Extended(?:\s*Edition)?|Unrated|IMAX(?:\s*Edition)?|Theatrical(?:\s*Cut)?|Final\s*Cut|Ultimate\s*Edition|Remastered|Special\s*Edition)\b/i;
const EXTRA_RX = /\b(Featurette|Deleted\s*Scenes?|Behind\s*the\s*Scenes?|Trailer|Interviews?|Extras?|Bonus)\b/i;

function walkVideos(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkVideos(p, out);
    else if (e.isFile() && VIDEO_EXT.test(e.name) && !/^sample\./i.test(e.name)) out.push(p);
  }
  return out;
}

function parseMovieFilename(filePath) {
  const ext = path.extname(filePath).replace(/^\./, '');
  const stem = path.basename(filePath, '.' + ext);
  const cleaned = stem.replace(/[._]+/g, ' ').trim();
  const editionMatch = cleaned.match(EDITION_RX);
  const isExtra = EXTRA_RX.test(cleaned);
  const yearMatch = cleaned.match(/(?:^|[\s(\[])((?:19|20)\d{2})(?:$|[\s)\]])/);
  const year = yearMatch ? yearMatch[1] : '';
  let titlePart = yearMatch ? cleaned.slice(0, yearMatch.index) : cleaned;
  titlePart = titlePart
    .replace(/\b(2160p|1080p|720p|480p|4k|uhd|hdr10?|dv|hevc|h265|x265|h264|x264|bluray|blu-ray|web-dl|webrip|remux|atmos|truehd|dts-hd|aac|ac3|10bit)\b.*/i, '')
    .replace(/[\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!titlePart) titlePart = stem;
  return {
    title: titlePart,
    year,
    edition: editionMatch ? editionMatch[1].replace(/\s+/g, ' ') : '',
    isExtra,
    source: detectSourceFromText(filePath),
    ext
  };
}

async function searchTmdbMovies(title, year, settings, cache, fetchFn = fetch) {
  const key = settings.apiKeys && settings.apiKeys.tmdb;
  const cacheKey = `tmdb:movie:${title.toLowerCase()}|${year}`;
  if (cache) {
    const cached = cache.get(cacheKey);
    if (cached) return cached;
  }
  if (!key) return [];
  try {
    if (cache) await cache.rateLimit('tmdb', 260);
    const qs = new URLSearchParams({ api_key: key, query: title, include_adult: 'false' });
    if (year) qs.set('year', year);
    const res = await fetchFn('https://api.themoviedb.org/3/search/movie?' + qs.toString(), { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const data = await res.json();
    const list = (data.results || []).slice(0, 5).map((m, idx) => ({
      id: String(m.id),
      source: 'TMDB',
      title: m.title || m.original_title || title,
      year: (m.release_date || '').slice(0, 4),
      label: m.title || m.original_title || title,
      subtitle: (m.overview || '').slice(0, 120),
      posterUrl: m.poster_path ? `https://image.tmdb.org/t/p/w500${m.poster_path}` : '',
      score: Math.max(55, Math.round(98 - idx * 8))
    }));
    if (cache && list.length) cache.set(cacheKey, 'tmdb', list);
    return list;
  } catch {
    return [];
  }
}

function buildMovieDest(candidate, parsed, probe, settings, opts = {}) {
  const destInfo = resolveEffectiveDest('movies', settings, {
    title: candidate.title || parsed.title,
    rootFolderHint: candidate.rootFolderHint || '',
    manualDestRoot: opts.manualDestRoot || candidate.manualDestRoot || ''
  }, opts.locationMemory);
  const destRoot = destInfo.destRoot;
  const tpl = (settings.templates && settings.templates.movies) || '{title} [{year}]{tmdbTag}/{title} [{year}]{editionTag}{audioLangTag}{videoTag} [{dt}].{ext}';
  const srcTag = candidate.sourceTag || parsed.source || detectSourceFromText(opts.srcPath || '');
  const audioLangs = (probe && probe.audioLangs) || [];
  const audioFormat = (probe && probe.audioFormat) || '';
  const edition = candidate.edition || parsed.edition || '';
  const tmdbId = candidate.tmdbId || candidate.id || '';
  const specs = [probe.vf, probe.vc, probe.hdr, probe.ac].filter(Boolean).join(' ');
  const tokens = {
    title: candidate.title || parsed.title,
    year: candidate.year || parsed.year || 'Unknown',
    tmdbId,
    tmdbTag: tmdbId ? ` {tmdb-${tmdbId}}` : '',
    edition,
    editionTag: edition ? ` {${edition}}` : '',
    source: srcTag,
    audioLangs,
    audioLangTag: buildAudioLangTag(audioLangs),
    audioFormat,
    videoTag: buildVideoTag({ vf: probe.vf, source: srcTag, vc: probe.vc, hdr: probe.hdr, audioFormat }),
    dt: formatRenameDate(opts.now),
    audioTag: probe.audioTag || '',
    subTag: probe.subTag || '',
    vf: probe.vf || '',
    vc: probe.vc || '',
    hdr: probe.hdr || '',
    ac: probe.ac || '',
    specTag: specs ? ` [${specs}]` : '',
    ext: parsed.ext
  };
  let rel = renderTemplate(tpl, tokens);
  if (parsed.isExtra) {
    const dir = path.dirname(rel);
    rel = path.join(dir, 'Featurettes', path.basename(rel));
  }
  return path.join(destRoot, rel);
}

async function scanMovies(folderPath, settings, { cache, ai, fetchFn = fetch, useAi = false, learned, arrClient, arrIndex, locationMemory } = {}) {
  const files = walkVideos(folderPath);
  const items = [];
  for (const srcPath of files) {
    const parsed = parseMovieFilename(srcPath);
    const probe = await probeMedia(srcPath);
    const sidecars = findSidecars(srcPath).map(s => path.basename(s.srcPath));
    const known = learned && learned('movies', parsed, srcPath);
    if (known) { items.push(learnedItem('movies', srcPath, parsed, probe, sidecars, known, buildMovieDest(known, parsed, probe, settings))); continue; }
    const arrHit = (arrClient && arrIndex) ? arrClient.matchFromIndex(arrIndex, { filePath: srcPath }) : null;
    let candidates = [];
    if (arrHit && arrHit.app === 'radarr') {
      candidates.push({
        id: String(arrHit.tmdbId || ''),
        tmdbId: String(arrHit.tmdbId || ''),
        movieId: arrHit.movieId,
        source: 'Radarr',
        matchedByArr: 'radarr',
        title: arrHit.title || parsed.title,
        year: arrHit.year || parsed.year || '',
        sourceTag: arrHit.source || detectSourceFromText(srcPath),
        rootFolderHint: arrHit.rootFolderHint || '',
        label: arrHit.title || parsed.title,
        subtitle: `Matched by Radarr (exact) · TMDB ${arrHit.tmdbId || ''}`,
        posterUrl: '',
        score: 100
      });
    }
    const tmdbHits = await searchTmdbMovies(parsed.title, parsed.year, settings, cache, fetchFn);
    candidates = [...candidates, ...tmdbHits];

    if (!candidates.length) {
      candidates = [{
        id: '',
        source: 'Filename',
        title: parsed.title,
        year: parsed.year || '',
        label: parsed.title,
        subtitle: parsed.year ? `Parsed from filename (${parsed.year})` : 'Parsed from filename (no TMDB key or offline)',
        posterUrl: '',
        score: parsed.year ? 78 : 52
      }];
    }

    let pickedIndex = 0;
    let ollamaReason = candidates[0].source === 'TMDB' ? 'Top TMDB match' : 'Filename heuristic (configure TMDB key or run Deep Sample)';
    let usedOllama = false;
    if (useAi && ai && candidates.length > 1) {
      const d = await ai.disambiguateTop5(settings, {
        tab: 'movies',
        filename: path.basename(srcPath),
        clues: parsed,
        candidates
      });
      pickedIndex = d.pickedIndex >= 0 ? d.pickedIndex : 0;
      ollamaReason = d.reason;
      usedOllama = d.usedOllama;
    }

    const picked = candidates[pickedIndex] || candidates[0];
    const confidence = (picked.source === 'TMDB' && picked.score >= 85) ? 'green' : (picked.year ? 'yellow' : 'red');
    const destInfo = resolveEffectiveDest('movies', settings, { title: picked.title || parsed.title, rootFolderHint: picked.rootFolderHint || '' }, locationMemory);
    const destPath = buildMovieDest(picked, parsed, probe, settings, { srcPath, locationMemory });

    items.push({
      id: 'mov-' + crypto.createHash('md5').update(srcPath).digest('hex').slice(0, 10),
      tab: 'movies',
      srcPath,
      filename: path.basename(srcPath),
      destPath,
      confidence,
      approved: confidence === 'green',
      parsed,
      probe,
      sidecars,
      candidates: candidates.slice(0, 5),
      pickedIndex,
      matchedByArr: picked.matchedByArr || '',
      destInfo,
      source: picked.sourceTag || detectSourceFromText(srcPath),
      ollamaReason: picked.matchedByArr ? 'Matched by Radarr (exact)' : ollamaReason,
      usedOllama
    });
  }
  return items;
}

async function deepSampleMovie(item, settings, { ai }) {
  const dur = (item.probe && item.probe.duration) || 3600;
  const frameTimes = [Math.min(180, dur * 0.05), dur * 0.5, Math.max(0, dur - 120)];
  const frames = await extractVideoFrames(item.srcPath, frameTimes);
  let transcript = '';
  for (const pct of [0.2, 0.5, 0.8]) {
    const wav = await extractAudioWindow(item.srcPath, dur * pct, 20);
    if (wav && ai) {
      try {
        const t = await ai.callWhisper(settings, wav, { filename: 'sample.wav', label: `Whisper ${Math.round(pct * 100)}% ${item.filename}` });
        if (t) { transcript += (transcript ? ' ... ' : '') + t; break; }
      } catch {}
    }
  }
  const disamb = ai ? await ai.disambiguateTop5(settings, {
    tab: 'movies',
    filename: item.filename,
    clues: item.parsed,
    transcript,
    images: frames.slice(0, 2),
    candidates: item.candidates
  }) : { pickedIndex: item.pickedIndex, reason: 'Deep sample complete', usedOllama: false };

  const pickedIndex = disamb.pickedIndex >= 0 ? disamb.pickedIndex : 0;
  const picked = item.candidates[pickedIndex] || item.candidates[0];
  return {
    ...item,
    pickedIndex,
    ollamaReason: disamb.reason,
    usedOllama: disamb.usedOllama,
    transcript: transcript.slice(0, 400),
    destPath: buildMovieDest(picked, item.parsed, item.probe, settings),
    confidence: disamb.usedOllama ? 'green' : item.confidence,
    approved: disamb.usedOllama ? true : item.approved
  };
}

module.exports = { searchTmdbMovies, walkVideos, parseMovieFilename, buildMovieDest, scanMovies, deepSampleMovie };
