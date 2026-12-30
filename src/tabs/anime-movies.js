'use strict';
const path = require('path');
const crypto = require('crypto');
const { probeMedia } = require('../core/media-probe');
const { renderTemplate, findSidecars, buildAudioLangTag, buildVideoTag, formatRenameDate } = require('../core/file-ops');
const { detectSourceFromText } = require('../core/quality');
const { resolveEffectiveDest } = require('../core/destinations');
const { learnedItem } = require('../core/learned-rules');
const { lookupAnilistMovies, anilistLooksLikeTv } = require('../core/free-lookups');
const { classifyAnimeFile, mismatchFor } = require('../core/anime-kind');
const { DEFAULT_SETTINGS } = require('../core/config');
const Movies = require('./movies');
const Anime = require('./anime');

function parseAnimeMovieFilename(filePath) {
  const ext = path.extname(filePath).replace(/^\./, '');
  const stem = path.basename(filePath, '.' + ext);
  const ep = Anime.parseAnimeFilename(filePath);
  let cleaned = stem.replace(/^\s*\[[^\]]+\]\s*/, '').replace(/[._]+/g, ' ').trim();
  const yearMatch = cleaned.match(/(?:^|[\s(\[])((?:19|20)\d{2})(?:$|[\s)\]])/);
  const year = yearMatch && yearMatch.index > 0 ? yearMatch[1] : '';
  let title = year ? cleaned.slice(0, yearMatch.index) : cleaned;
  title = title.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(2160p|1080p|720p|480p|4k|uhd|hevc|x26[45]|h ?26[45]|bdrip|bluray|blu-ray|bd|web-?dl|webrip|dual[\s-]?audio|multi[\s-]?subs?|eng(?:lish)?[\s-]?(?:sub|dub)(?:bed)?|dubbed|subbed|10[\s-]?bit)\b.*/i, '')
    .replace(/\s+/g, ' ').replace(/[\s\-(\[]+$/, '').trim();
  const base = Movies.parseMovieFilename(filePath);
  return { ...ep, title: title || ep.series, year, edition: base.edition, isExtra: false };
}

function buildAnimeMovieDest(candidate, parsed, probe, settings, opts = {}) {
  const destInfo = resolveEffectiveDest('animeMovies', settings, {
    title: candidate.title || parsed.title,
    rootFolderHint: candidate.rootFolderHint || '',
    manualDestRoot: opts.manualDestRoot || candidate.manualDestRoot || ''
  }, opts.locationMemory);
  const destRoot = destInfo.destRoot;
  const tpl = (settings.templates && settings.templates.animeMovies) || DEFAULT_SETTINGS.templates.animeMovies;
  const srcTag = candidate.sourceTag || parsed.source || detectSourceFromText(opts.srcPath || '');
  const audioLangs = (probe && probe.audioLangs) || [];
  const audioFormat = (probe && probe.audioFormat) || '';
  const full = probe.audioTag || (parsed.dualInName ? ' [Dual Audio]' : parsed.dubInName ? ' [Dub]' : parsed.subInName ? ' [Sub]' : '');
  const audioTag = full.replace(/\s*\[EN\/JP\]/, '');
  const specs = [probe.vf, probe.vc].filter(Boolean).join(' ');
  const title = candidate.title || parsed.title;
  const tmdbId = candidate.tmdbId || (candidate.source === 'TMDB' ? (candidate.id || '') : '');
  const tokens = {
    title,
    year: candidate.year || parsed.year || 'Unknown',
    englishTitle: candidate.englishTitle || title,
    romajiTitle: candidate.romajiTitle || title,
    nativeTitle: candidate.nativeTitle || title,
    anilistId: candidate.anilistId || '',
    tmdbId,
    tmdbTag: tmdbId ? ' {tmdb-' + tmdbId + '}' : '',
    edition: parsed.edition || '',
    editionTag: parsed.edition ? ' {' + parsed.edition + '}' : '',
    source: srcTag,
    audioLangs,
    audioLangTag: buildAudioLangTag(audioLangs),
    audioFormat,
    videoTag: buildVideoTag({ vf: probe.vf, source: srcTag, vc: probe.vc, hdr: probe.hdr, audioFormat }),
    dt: formatRenameDate(opts.now),
    audioTag,
    subTag: probe.subTag || '',
    vf: probe.vf || '', vc: probe.vc || '', hdr: probe.hdr || '', ac: probe.ac || '',
    specTag: specs ? ' [' + specs + ']' : '',
    ext: parsed.ext
  };
  return path.join(destRoot, renderTemplate(tpl, tokens));
}

async function scanAnimeMovies(folderPath, settings, { cache, ai, fetchFn = fetch, useAi = false, learned } = {}) {
  const items = [];
  for (const srcPath of Movies.walkVideos(folderPath)) {
    const parsed = parseAnimeMovieFilename(srcPath);
    const probe = await probeMedia(srcPath);
    const sidecars = findSidecars(srcPath).map(s => path.basename(s.srcPath));
    const known = learned && learned('animeMovies', parsed, srcPath);
    if (known) { items.push(learnedItem('animeMovies', srcPath, parsed, probe, sidecars, known, buildAnimeMovieDest(known, parsed, probe, settings))); continue; }
    const guess = classifyAnimeFile(srcPath, parsed, probe);
    let mismatch = mismatchFor('animeMovies', guess.kind, guess.why);
    const query = guess.kind === 'episode' && parsed.hasExplicit ? parsed.series : parsed.title;
    parsed.title = query;

    let candidates = await lookupAnilistMovies(query, parsed.year, settings, cache, fetchFn);
    if (!candidates.length) {
      const alt = query.replace(/[\s:-]*\b(the\s+)?movie\b[\s:-]*/i, ' ').replace(/^(gekijou?-?ban)\s+/i, '').trim();
      if (alt && alt !== query) candidates = await lookupAnilistMovies(alt, parsed.year, settings, cache, fetchFn);
    }
    if (!candidates.length) {
      if (!mismatch && await anilistLooksLikeTv(query, settings, cache, fetchFn)) mismatch = mismatchFor('animeMovies', 'episode', 'AniList lists it as a TV series');
      candidates = await Movies.searchTmdbMovies(query, parsed.year, settings, cache, fetchFn);
    }
    if (!candidates.length) {
      candidates = [{ id: '', source: 'Filename', title: query, year: parsed.year, label: query, subtitle: 'Parsed from filename', posterUrl: '', score: parsed.year ? 78 : 52 }];
    }
    let pickedIndex = 0, usedOllama = false;
    let ollamaReason = candidates[0].source === 'Filename' ? 'Parsed from filename (no AniList or TMDB match)' : 'Top ' + candidates[0].source + ' movie match';
    if (useAi && ai && candidates.length > 1) {
      const d = await ai.disambiguateTop5(settings, { tab: 'anime movies', filename: path.basename(srcPath), clues: parsed, candidates });
      pickedIndex = d.pickedIndex >= 0 ? d.pickedIndex : 0;
      ollamaReason = d.reason; usedOllama = d.usedOllama;
    }
    const picked = candidates[pickedIndex] || candidates[0];
    let confidence = (picked.source !== 'Filename' && picked.score >= 85) ? 'green' : (picked.year ? 'yellow' : 'red');
    if (mismatch) { confidence = 'yellow'; ollamaReason = mismatch; }
    items.push({
      id: 'anm-' + crypto.createHash('md5').update(srcPath).digest('hex').slice(0, 10),
      tab: 'animeMovies', mismatch, srcPath, filename: path.basename(srcPath),
      destPath: buildAnimeMovieDest(picked, parsed, probe, settings),
      confidence, approved: confidence === 'green', parsed, probe, sidecars,
      candidates: candidates.slice(0, 5), pickedIndex, ollamaReason, usedOllama
    });
  }
  return items;
}

async function deepSampleAnimeMovie(item, settings, ctx) {
  const out = await Movies.deepSampleMovie(item, settings, ctx);
  const picked = out.candidates[out.pickedIndex] || out.candidates[0];
  out.destPath = buildAnimeMovieDest(picked, item.parsed, item.probe || {}, settings);
  if (item.mismatch) { out.confidence = 'yellow'; out.approved = false; }
  return out;
}

module.exports = { parseAnimeMovieFilename, buildAnimeMovieDest, scanAnimeMovies, deepSampleAnimeMovie };
