'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { probeMedia, extractVideoFrames, extractAudioWindow } = require('../core/media-probe');
const { renderTemplate, findSidecars, buildAudioLangTag, buildVideoTag, formatRenameDate } = require('../core/file-ops');
const { detectSourceFromText } = require('../core/quality');
const { resolveEffectiveDest } = require('../core/destinations');
const { learnedItem } = require('../core/learned-rules');
const { splitSeasonMarker } = require('../core/season-marker');
const { lookupAnilistTv } = require('../core/free-lookups');
const { classifyAnimeFile, mismatchFor } = require('../core/anime-kind');

const VIDEO_EXT = /\.(mkv|mp4|avi|m4v|mov|wmv|ts|webm)$/i;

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

// Map absolute episode number (e.g., 45) into American SxxExx (default 24 eps/season if no metadata map)
function mapAbsoluteToAmerican(absNum, episodesPerSeason = 24) {
  const n = Math.max(1, Number(absNum) || 1);
  const season = Math.floor((n - 1) / episodesPerSeason) + 1;
  const episode = ((n - 1) % episodesPerSeason) + 1;
  return { season, episode, absoluteEpisode: n };
}

function parseAnimeFilename(filePath) {
  const ext = path.extname(filePath).replace(/^\./, '');
  let stem = path.basename(filePath, '.' + ext);
  // Strip leading fansub group tag like [SubsPlease] or [Judas] and trailing CRC [A1B2C3D4]
  stem = stem.replace(/^\[[^\]]+\]\s*/, '').replace(/\s*\[[0-9A-Fa-f]{8}\]\s*$/, '');
  const cleaned = stem.replace(/[._]+/g, ' ').trim();

  const seMatch = cleaned.match(/\bS(\d{1,2})E(\d{1,3})(?:[- ]?E(\d{1,3}))?\b/i);
  let series = cleaned;
  let season = 1;
  let episode = 1;
  let episodeEnd = '';
  let absoluteEpisode = null;
  let epTitle = '';
  let hasExplicit = false;

  if (seMatch) {
    hasExplicit = true;
    series = cleaned.slice(0, seMatch.index).trim();
    season = Number(seMatch[1]);
    episode = Number(seMatch[2]);
    if (seMatch[3]) episodeEnd = '-E' + String(Number(seMatch[3])).padStart(2, '0');
    epTitle = cleaned.slice(seMatch.index + seMatch[0].length).replace(/^[\s-]+/, '').replace(/\[.*$/, '').trim();
  } else {
    const absMatch = cleaned.match(/(?:\s-\s|\bEpisode\s+|\bEp\.?\s*)(\d{1,4})(?:v\d)?(?:\b|\s|\[|\()/i);
    if (absMatch) {
      hasExplicit = true;
      series = cleaned.slice(0, absMatch.index).trim();
      const mapped = mapAbsoluteToAmerican(Number(absMatch[1]), 24);
      season = mapped.season;
      episode = mapped.episode;
      absoluteEpisode = mapped.absoluteEpisode;
      epTitle = cleaned.slice(absMatch.index + absMatch[0].length).replace(/^[\s-]+/, '').replace(/\[.*$/, '').trim();
    }
  }

  const dualInName = /dual[\s._-]?audio/i.test(cleaned);
  const dubInName = /\b(eng(?:lish)?[\s._-]?dub|dubbed)\b/i.test(cleaned);
  const subInName = /\b(eng(?:lish)?[\s._-]?sub|subbed)\b/i.test(cleaned);

  series = series.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim() || stem;

  // Season markers in the title ("2nd Season", "Season 2", "II", "第2期", ...)
  let seasonFromTitle = false;
  const sm = splitSeasonMarker(series);
  if (sm.marker && sm.series) {
    series = sm.series;
    if (sm.season !== null && !seMatch) {
      // The title names the season, so a trailing "- 09" is that season's episode 9,
      // not absolute episode 9 of the whole franchise.
      season = sm.season;
      seasonFromTitle = true;
      absoluteEpisode = null;
    }
  }
  return { series, year: '', season, episode, episodeEnd, absoluteEpisode, seasonFromTitle, epTitle, hasExplicit, dualInName, dubInName, subInName, ext };
}

function buildAnimeDest(candidate, parsed, probe, settings, opts = {}) {
  const destInfo = resolveEffectiveDest('anime', settings, { series: candidate.series || parsed.series, rootFolderHint: candidate.rootFolderHint || '', manualDestRoot: opts.manualDestRoot || candidate.manualDestRoot || '' }, opts.locationMemory);
  const destRoot = destInfo.destRoot;
  const tpl = (settings.templates && settings.templates.anime) || '{series}/{series} - {s00e00} - {epTitle}{audioLangTag}{videoTag} [{dt}].{ext}';
  const srcTag = candidate.sourceTag || parsed.source || detectSourceFromText(opts.srcPath || '');
  const audioLangs = (probe && probe.audioLangs) || [];
  const audioFormat = (probe && probe.audioFormat) || '';
  const audioTag = probe.audioTag || (parsed.dualInName ? ' [Dual Audio]' : parsed.dubInName ? ' [Dub]' : parsed.subInName ? ' [Sub]' : '');
  const subTag = probe.subTag || '';
  const specs = [probe.vf, probe.vc].filter(Boolean).join(' ');
  const tokens = {
    series: candidate.series || parsed.series,
    year: candidate.year || parsed.year || 'Unknown',
    season2: String(candidate.season ?? parsed.season).padStart(2, '0'),
    episode2: String(candidate.episode ?? parsed.episode).padStart(2, '0'),
    episodeEnd: parsed.episodeEnd || '',
    epTitle: candidate.epTitle || parsed.epTitle || `Episode ${candidate.episode ?? parsed.episode}`,
    audioTag,
    subTag,
    absolute: parsed.absoluteEpisode ? String(parsed.absoluteEpisode) : '',
    englishTitle: candidate.englishTitle || candidate.series || parsed.series,
    romajiTitle: candidate.romajiTitle || candidate.series || parsed.series,
    nativeTitle: candidate.nativeTitle || candidate.series || parsed.series,
    anilistId: candidate.anilistId || '',
    tmdbId: candidate.source === 'TMDB' ? (candidate.id || '') : '',
    tmdbTag: candidate.source === 'TMDB' && candidate.id ? ` {tmdb-${candidate.id}}` : '',
    hdr: probe.hdr || '',
    ac: probe.ac || '',
    vf: probe.vf || '',
    vc: probe.vc || '',
    source: srcTag,
    audioLangs,
    audioLangTag: buildAudioLangTag(audioLangs),
    audioFormat,
    videoTag: buildVideoTag({ vf: probe.vf, source: srcTag, vc: probe.vc, hdr: probe.hdr, audioFormat }),
    dt: formatRenameDate(opts.now),
    specTag: specs ? ` [${specs}]` : '',
    ext: parsed.ext
  };
  return path.join(destRoot, renderTemplate(tpl, tokens));
}

async function searchTmdbAnime(series, settings, cache, fetchFn = fetch) {
  const key = settings.apiKeys && settings.apiKeys.tmdb;
  const cacheKey = `tmdb:anime:${series.toLowerCase()}`;
  if (cache) {
    const cached = cache.get(cacheKey);
    if (cached) return cached;
  }
  if (!key) return [];
  try {
    if (cache) await cache.rateLimit('tmdb', 260);
    const qs = new URLSearchParams({ api_key: key, query: series });
    const res = await fetchFn('https://api.themoviedb.org/3/search/tv?' + qs.toString(), { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const data = await res.json();
    const list = (data.results || []).slice(0, 5).map((s, idx) => ({
      id: String(s.id),
      source: 'TMDB',
      series: s.name || s.original_name || series,
      year: (s.first_air_date || '').slice(0, 4),
      label: s.name || s.original_name || series,
      subtitle: (s.overview || '').slice(0, 120),
      posterUrl: s.poster_path ? `https://image.tmdb.org/t/p/w500${s.poster_path}` : '',
      score: Math.max(55, Math.round(97 - idx * 8))
    }));
    if (cache && list.length) cache.set(cacheKey, 'tmdb', list);
    return list;
  } catch {
    return [];
  }
}

async function scanAnime(folderPath, settings, { cache, ai, fetchFn = fetch, useAi = false, learned } = {}) {
  const files = walkVideos(folderPath);
  const items = [];
  for (const srcPath of files) {
    const parsed = parseAnimeFilename(srcPath);
    const probe = await probeMedia(srcPath);
    const sidecars = findSidecars(srcPath).map(s => path.basename(s.srcPath));
    const known = learned && learned('anime', parsed, srcPath);
    if (known) { items.push(learnedItem('anime', srcPath, parsed, probe, sidecars, known, buildAnimeDest(known, parsed, probe, settings))); continue; }
    const guess = classifyAnimeFile(srcPath, parsed, probe);
    const al = await lookupAnilistTv(parsed, settings, cache, fetchFn);
    let mismatch = mismatchFor('anime', guess.kind, guess.why);
    if (!mismatch && al.isMovie) mismatch = mismatchFor('anime', 'movie', 'AniList lists it as a movie');
    let candidates = al.candidates;
    if (!candidates.length && !al.isMovie) candidates = await searchTmdbAnime(parsed.series, settings, cache, fetchFn);
    if (!candidates.length) {
      candidates = [{
        id: '',
        source: 'American SxxExx',
        series: parsed.series,
        year: parsed.year || '',
        season: parsed.season,
        episode: parsed.episode,
        epTitle: parsed.epTitle,
        label: `${parsed.series} — S${String(parsed.season).padStart(2, '0')}E${String(parsed.episode).padStart(2, '0')}`,
        subtitle: parsed.absoluteEpisode ? `Mapped from Absolute Ep #${parsed.absoluteEpisode}` : 'American season/episode structure',
        posterUrl: '',
        score: parsed.hasExplicit ? 82 : 50
      }];
    }
    let pickedIndex = 0;
    let ollamaReason = parsed.absoluteEpisode ? `Mapped absolute #${parsed.absoluteEpisode} → S${String(parsed.season).padStart(2, '0')}E${String(parsed.episode).padStart(2, '0')}` : 'American SxxExx structure';
    if (candidates[0].source === 'AniList') ollamaReason = parsed.absoluteEpisode ? `AniList match: absolute #${parsed.absoluteEpisode} → S${String(candidates[0].season).padStart(2, '0')}E${String(candidates[0].episode).padStart(2, '0')}` : 'Top AniList match';
    let usedOllama = false;
    if (useAi && ai && candidates.length > 1) {
      const d = await ai.disambiguateTop5(settings, { tab: 'anime', filename: path.basename(srcPath), clues: parsed, candidates });
      pickedIndex = d.pickedIndex >= 0 ? d.pickedIndex : 0;
      ollamaReason = d.reason;
      usedOllama = d.usedOllama;
    }
    const picked = candidates[pickedIndex] || candidates[0];
    let confidence = ((picked.source === 'TMDB' || picked.source === 'AniList') && parsed.hasExplicit) ? 'green' : (parsed.hasExplicit ? 'yellow' : 'red');
    if (mismatch) { confidence = 'yellow'; ollamaReason = mismatch; }
    const destPath = buildAnimeDest(picked, parsed, probe, settings);
    items.push({
      id: 'ani-' + crypto.createHash('md5').update(srcPath).digest('hex').slice(0, 10),
      tab: 'anime',
      mismatch,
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
      ollamaReason,
      usedOllama
    });
  }
  return items;
}

async function deepSampleAnime(item, settings, { ai }) {
  const dur = (item.probe && item.probe.duration) || 1440;
  // Cold-open title card (first 3 min), mid-episode eyecatch (50%), end-credit crawl
  const frames = await extractVideoFrames(item.srcPath, [Math.min(150, dur * 0.1), dur * 0.5, Math.max(0, dur - 60)]);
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
    tab: 'anime', filename: item.filename, clues: item.parsed, transcript, images: frames.slice(0, 2), candidates: item.candidates
  }) : { pickedIndex: item.pickedIndex, reason: 'Deep sample complete', usedOllama: false };
  const pickedIndex = disamb.pickedIndex >= 0 ? disamb.pickedIndex : 0;
  const picked = item.candidates[pickedIndex] || item.candidates[0];
  return {
    ...item,
    pickedIndex,
    ollamaReason: disamb.reason,
    usedOllama: disamb.usedOllama,
    transcript: transcript.slice(0, 400),
    destPath: buildAnimeDest(picked, item.parsed, item.probe, settings),
    confidence: item.mismatch ? 'yellow' : disamb.usedOllama ? 'green' : item.confidence,
    approved: item.mismatch ? false : disamb.usedOllama ? true : item.approved
  };
}

module.exports = { parseAnimeFilename, mapAbsoluteToAmerican, buildAnimeDest, scanAnime, deepSampleAnime };
