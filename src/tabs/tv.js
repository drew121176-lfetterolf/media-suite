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
const { lookupTvmaze } = require('../core/free-lookups');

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

function parseTvFilename(filePath) {
  const ext = path.extname(filePath).replace(/^\./, '');
  const stem = path.basename(filePath, '.' + ext);
  const cleaned = stem.replace(/[._]+/g, ' ').trim();
  const seMatch = cleaned.match(/\bS(\d{1,2})E(\d{1,3})(?:[- ]?E(\d{1,3}))?\b/i) ||
                  cleaned.match(/\b(\d{1,2})x(\d{1,3})(?:-(\d{1,3}))?\b/i);
  const isSpecial = /\b(Special|OVA|S00E\d+)\b/i.test(cleaned);
  let series = cleaned;
  let season = isSpecial ? 0 : 1;
  let episode = 1;
  let episodeEnd = '';
  let epTitle = '';

  if (seMatch) {
    series = cleaned.slice(0, seMatch.index).trim();
    season = Number(seMatch[1]);
    episode = Number(seMatch[2]);
    if (seMatch[3]) episodeEnd = '-E' + String(Number(seMatch[3])).padStart(2, '0');
    epTitle = cleaned.slice(seMatch.index + seMatch[0].length)
      .replace(/^[\s-]+/, '')
      .replace(/\b(2160p|1080p|720p|480p|hevc|x265|x264|web-dl|webrip|bluray|hdr|10bit).*$/i, '')
      .trim();
  }
  const yearMatch = series.match(/\(?((?:19|20)\d{2})\)?/);
  const year = yearMatch ? yearMatch[1] : '';
  series = series.replace(/\(?((?:19|20)\d{2})\)?/, '').replace(/[\[\]()]/g, ' ').replace(/\s+/g, ' ').trim() || stem;

  // Season markers in the title ("2nd Season", "Season 2", "II", "第2期", ...).
  // An explicit SxxExx / 1x02 season always wins; the marker is still removed from the title.
  let hasExplicitEpisode = !!seMatch;
  const dashEp = !seMatch ? series.match(/^(.*?)\s+-\s+(\d{1,3})(?:v\d)?$/) : null;
  const sm = splitSeasonMarker(dashEp ? dashEp[1] : series);
  if (sm.marker && sm.series) {
    series = sm.series;
    if (!seMatch && sm.season !== null && !isSpecial) {
      season = sm.season;
      if (dashEp) {
        episode = Number(dashEp[2]);
        hasExplicitEpisode = true;
      }
    } else if (!seMatch && dashEp && sm.marker) {
      // "Part 2" / "2nd Cour" name the same season: keep the season, take the episode number
      series = sm.series;
      episode = Number(dashEp[2]);
      hasExplicitEpisode = true;
    }
  }

  return { series, year, season, episode, episodeEnd, epTitle, hasExplicitEpisode, isSpecial, ext };
}

async function searchTmdbTv(series, year, settings, cache, fetchFn = fetch) {
  const key = settings.apiKeys && settings.apiKeys.tmdb;
  const cacheKey = `tmdb:tv:${series.toLowerCase()}|${year}`;
  if (cache) {
    const cached = cache.get(cacheKey);
    if (cached) return cached;
  }
  if (!key) return [];
  try {
    if (cache) await cache.rateLimit('tmdb', 260);
    const qs = new URLSearchParams({ api_key: key, query: series });
    if (year) qs.set('first_air_date_year', year);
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

function buildTvDest(candidate, parsed, probe, settings, opts = {}) {
  const destInfo = resolveEffectiveDest('tv', settings, {
    series: candidate.series || parsed.series,
    rootFolderHint: candidate.rootFolderHint || '',
    manualDestRoot: opts.manualDestRoot || candidate.manualDestRoot || ''
  }, opts.locationMemory);
  const destRoot = destInfo.destRoot;
  const tpl = (settings.templates && settings.templates.tv) || '{series}/{series} - {s00e00} - {epTitle}{audioLangTag}{videoTag} [{dt}].{ext}';
  const srcTag = candidate.sourceTag || parsed.source || detectSourceFromText(opts.srcPath || '');
  const audioLangs = (probe && probe.audioLangs) || [];
  const audioFormat = (probe && probe.audioFormat) || '';
  const specs = [probe.vf, probe.vc, probe.ac].filter(Boolean).join(' ');
  const tokens = {
    series: candidate.series || parsed.series,
    year: candidate.year || parsed.year || 'Unknown',
    season2: String(candidate.season ?? parsed.season).padStart(2, '0'),
    episode2: String(candidate.episode ?? parsed.episode).padStart(2, '0'),
    episodeEnd: candidate.episodeEnd !== undefined ? candidate.episodeEnd : (parsed.episodeEnd || ''),
    epTitle: candidate.epTitle || parsed.epTitle || `Episode ${parsed.episode}`,
    tmdbId: candidate.source === 'TMDB' ? (candidate.id || '') : '',
    tmdbTag: candidate.source === 'TMDB' && candidate.id ? ` {tmdb-${candidate.id}}` : '',
    source: srcTag,
    hdr: probe.hdr || '',
    audioLangs,
    audioLangTag: buildAudioLangTag(audioLangs),
    audioFormat,
    videoTag: buildVideoTag({ vf: probe.vf, source: srcTag, vc: probe.vc, hdr: probe.hdr, audioFormat }),
    dt: formatRenameDate(opts.now),
    audioTag: probe.audioTag || '',
    subTag: probe.subTag || '',
    vf: probe.vf || '',
    vc: probe.vc || '',
    ac: probe.ac || '',
    specTag: specs ? ` [${specs}]` : '',
    ext: parsed.ext
  };
  return path.join(destRoot, renderTemplate(tpl, tokens));
}

async function scanTv(folderPath, settings, { cache, ai, fetchFn = fetch, useAi = false, learned, arrClient, arrIndex, locationMemory } = {}) {
  const files = walkVideos(folderPath);
  const items = [];
  for (const srcPath of files) {
    const parsed = parseTvFilename(srcPath);
    const probe = await probeMedia(srcPath);
    const sidecars = findSidecars(srcPath).map(s => path.basename(s.srcPath));
    const known = learned && learned('tv', parsed, srcPath);
    if (known) { items.push(learnedItem('tv', srcPath, parsed, probe, sidecars, known, buildTvDest(known, parsed, probe, settings))); continue; }
    const arrHit = (arrClient && arrIndex) ? arrClient.matchFromIndex(arrIndex, { filePath: srcPath }) : null;
    let candidates = [];
    if (arrHit && arrHit.app === 'sonarr') {
      candidates.push({
        id: String(arrHit.tvdbId || arrHit.seriesId || ''),
        source: 'Sonarr',
        matchedByArr: 'sonarr',
        seriesId: arrHit.seriesId,
        series: arrHit.series || parsed.series,
        year: arrHit.year || parsed.year || '',
        season: arrHit.season ?? parsed.season,
        episode: arrHit.episode ?? parsed.episode,
        episodeEnd: arrHit.episodeEnd || parsed.episodeEnd || '',
        epTitle: arrHit.epTitle || parsed.epTitle,
        sourceTag: arrHit.source || detectSourceFromText(srcPath),
        rootFolderHint: arrHit.rootFolderHint || '',
        label: arrHit.series || parsed.series,
        subtitle: `Matched by Sonarr (exact) · S${String(arrHit.season ?? parsed.season).padStart(2,'0')}E${String(arrHit.episode ?? parsed.episode).padStart(2,'0')}`,
        posterUrl: '',
        score: 100
      });
    }
    const tmdbHits = await searchTmdbTv(parsed.series, parsed.year, settings, cache, fetchFn);
    candidates = [...candidates, ...tmdbHits];
    if (!candidates.length) candidates = await lookupTvmaze(parsed, settings, cache, fetchFn);
    if (!candidates.length) {
      candidates = [{
        id: '',
        source: 'Filename',
        series: parsed.series,
        year: parsed.year || '',
        epTitle: parsed.epTitle,
        label: parsed.series,
        subtitle: `S${String(parsed.season).padStart(2, '0')}E${String(parsed.episode).padStart(2, '0')}${parsed.episodeEnd}`,
        posterUrl: '',
        score: parsed.hasExplicitEpisode ? 80 : 48
      }];
    }
    let pickedIndex = 0;
    let ollamaReason = candidates[0].source === 'TMDB' ? 'Top TMDB TV match' : candidates[0].source === 'TVmaze' ? 'Matched on TVmaze (free backup source)' : 'Parsed SxxExx from filename';
    let usedOllama = false;
    if (useAi && ai && candidates.length > 1) {
      const d = await ai.disambiguateTop5(settings, { tab: 'tv', filename: path.basename(srcPath), clues: parsed, candidates });
      pickedIndex = d.pickedIndex >= 0 ? d.pickedIndex : 0;
      ollamaReason = d.reason;
      usedOllama = d.usedOllama;
    }
    const picked = candidates[pickedIndex] || candidates[0];
    const confidence = (picked.source === 'Sonarr' || ((picked.source === 'TMDB' || (picked.source === 'TVmaze' && picked.score >= 85)) && parsed.hasExplicitEpisode)) ? 'green' : (parsed.hasExplicitEpisode ? 'yellow' : 'red');
    const destInfo = resolveEffectiveDest('tv', settings, { series: picked.series || parsed.series, rootFolderHint: picked.rootFolderHint || '' }, locationMemory);
    const destPath = buildTvDest(picked, parsed, probe, settings, { srcPath, locationMemory });
    items.push({
      id: 'tv-' + crypto.createHash('md5').update(srcPath).digest('hex').slice(0, 10),
      tab: 'tv',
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
      ollamaReason: picked.matchedByArr ? 'Matched by Sonarr (exact)' : ollamaReason,
      usedOllama
    });
  }
  return items;
}

async function deepSampleTv(item, settings, { ai }) {
  const dur = (item.probe && item.probe.duration) || 2400;
  const frames = await extractVideoFrames(item.srcPath, [Math.min(240, dur * 0.1), dur * 0.5, Math.max(0, dur - 90)]);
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
    tab: 'tv', filename: item.filename, clues: item.parsed, transcript, images: frames.slice(0, 2), candidates: item.candidates
  }) : { pickedIndex: item.pickedIndex, reason: 'Deep sample complete', usedOllama: false };
  const pickedIndex = disamb.pickedIndex >= 0 ? disamb.pickedIndex : 0;
  const picked = item.candidates[pickedIndex] || item.candidates[0];
  return {
    ...item,
    pickedIndex,
    ollamaReason: disamb.reason,
    usedOllama: disamb.usedOllama,
    transcript: transcript.slice(0, 400),
    destPath: buildTvDest(picked, item.parsed, item.probe, settings),
    confidence: disamb.usedOllama ? 'green' : item.confidence,
    approved: disamb.usedOllama ? true : item.approved
  };
}

module.exports = { parseTvFilename, buildTvDest, scanTv, deepSampleTv };
