'use strict';
// Keyless metadata sources: AniList (anime) and TVmaze (TV).
const { splitSeasonMarker } = require('./season-marker');

const ANILIST_URL = 'https://graphql.anilist.co';
const TVMAZE_URL = 'https://api.tvmaze.com';
const UA = 'MediaSuite/1.0.2 (personal media organizer)';
// AniList allows 30 req/min when degraded; TVmaze allows 20 req / 10 s.
const LIMITS = { anilist: 2100, tvmaze: 550 };
const blockedUntil = { anilist: 0, tvmaze: 0 };

const TV_FORMATS = ['TV', 'TV_SHORT', 'ONA'];
const BASE = 'id type format episodes duration seasonYear startDate { year month } title { romaji english native } coverImage { large }';
const FULL = BASE + ' synonyms description(asHtml: false) relations { edges { relationType node { ' + BASE + ' } } }';
const SEARCH_Q = 'query ($search: String, $formats: [MediaFormat]) { Page(perPage: 8) { media(search: $search, type: ANIME, format_in: $formats, isAdult: false) { ' + FULL + ' } } }';
const BY_ID_Q = 'query ($id: Int) { Media(id: $id, type: ANIME) { ' + FULL + ' } }';

function normTitle(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
}
function stripHtml(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
}
function yearOf(m) {
  const y = (m.startDate && m.startDate.year) || m.seasonYear;
  return y ? String(y) : '';
}
function titlesOf(m) {
  const t = m.title || {};
  return [t.romaji, t.english, t.native, ...(m.synonyms || [])].filter(Boolean);
}
function similarity(query, m) {
  const q = normTitle(query);
  if (!q) return 0;
  let best = 0;
  for (const t of titlesOf(m)) {
    const n = normTitle(t);
    if (!n) continue;
    if (n === q || normTitle(splitSeasonMarker(t).series) === q) return 1;
    const words = s => String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w && !['the', 'movie', 'a', 'of'].includes(w));
    const qw = words(query), tw = new Set(words(t));
    if (qw.length >= 2 && qw.every(w => tw.has(w))) best = Math.max(best, 0.75);
    if (n.includes(q) || q.includes(n)) best = Math.max(best, 0.5 + 0.4 * Math.min(n.length, q.length) / Math.max(n.length, q.length));
  }
  return best;
}
function pickTitle(m, lang) {
  const t = m.title || {};
  const v = lang === 'romaji' ? (t.romaji || t.english || t.native) : (t.english || t.romaji || t.native);
  return String(v || '').replace(/\//g, '-').trim();
}
function altTitles(m) {
  const t = m.title || {};
  const c = v => String(v || '').replace(/\//g, '-').trim();
  return { englishTitle: c(t.english), romajiTitle: c(t.romaji), nativeTitle: c(t.native) };
}

async function request(provider, cache, key, doFetch) {
  if (cache) {
    const hit = cache.get(key);
    if (hit) return hit;
  }
  if (Date.now() < blockedUntil[provider]) return null;
  try {
    if (cache) await cache.rateLimit(provider, LIMITS[provider]);
    const res = await doFetch();
    if (res.status === 429) {
      const ra = Number(res.headers && res.headers.get && res.headers.get('retry-after')) || 60;
      blockedUntil[provider] = Math.min(ra, 300) * 1000 + Date.now();
      return null;
    }
    if (!res.ok) {
      if (res.status >= 500) blockedUntil[provider] = Date.now() + 60000;
      return null;
    }
    const data = await res.json();
    if (!data || (provider === 'anilist' && !data.data)) return null;
    if (cache) cache.set(key, provider, data);
    return data;
  } catch {
    blockedUntil[provider] = Date.now() + 60000; // offline: don't stall every file
    return null;
  }
}

function anilist(query, variables, cache, fetchFn) {
  const key = 'anilist:v1:' + (variables.id ? 'id' : 'q') + ':' + JSON.stringify(variables).toLowerCase();
  return request('anilist', cache, key, () => fetchFn(ANILIST_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10000)
  }));
}

async function searchAnilist(search, formats, cache, fetchFn) {
  if (!String(search || '').trim()) return [];
  const d = await anilist(SEARCH_Q, { search, formats }, cache, fetchFn);
  return (d && d.data && d.data.Page && d.data.Page.media) || [];
}

function related(m, type) {
  const edges = ((m.relations && m.relations.edges) || []).filter(e => e.relationType === type && e.node && e.node.type === 'ANIME');
  const pick = edges.find(e => e.node.format === 'TV') || edges.find(e => TV_FORMATS.includes(e.node.format));
  return pick ? pick.node : null;
}
function isSplitCour(m) {
  const t = m.title || {};
  return [t.romaji, t.english].some(x => /\b(part|cour)\s*(\d|ii|iii)\b|\b(\d+(st|nd|rd|th)|second|third)\s+(cour|part)\b/i.test(x || ''));
}

function baseCandidate(m, lang, score) {
  const alt = altTitles(m);
  return {
    id: 'anilist-' + m.id,
    anilistId: String(m.id),
    source: 'AniList',
    format: m.format || '',
    year: yearOf(m),
    ...alt,
    posterUrl: (m.coverImage && m.coverImage.large) || '',
    subtitle: [alt.romajiTitle, stripHtml(m.description).slice(0, 110)].filter(Boolean).join(' — '),
    score
  };
}

// Returns { candidates, isMovie }
async function lookupAnilistTv(parsed, settings, cache, fetchFn = fetch) {
  if (settings.freeLookups === false) return { candidates: [], isMovie: false };
  const lang = settings.animeTitleLanguage || 'english';
  const formats = parsed.hasExplicit ? [...TV_FORMATS, 'OVA'] : [...TV_FORMATS, 'OVA', 'MOVIE'];
  const list = await searchAnilist(parsed.series, formats, cache, fetchFn);
  if (!list.length) return { candidates: [], isMovie: false };

  const ranked = list.map((m, i) => ({ m, i, sim: similarity(parsed.series, m) }))
    .sort((a, b) => (b.sim - a.sim) || (a.i - b.i));
  const top = ranked[0];
  if (top.sim < 0.6) return { candidates: [], isMovie: false };
  if (top.m.format === 'MOVIE' && top.sim >= 0.8) return { candidates: [], isMovie: true, movie: top.m };

  const series = ranked.filter(r => r.m.format !== 'MOVIE');
  const known = new Map(list.map(m => [m.id, m]));
  let budget = 10;
  const load = async node => {
    if (known.has(node.id)) return known.get(node.id);
    if (budget-- <= 0) return null;
    const d = await anilist(BY_ID_Q, { id: node.id }, cache, fetchFn);
    const m = d && d.data && d.data.Media;
    if (m) known.set(m.id, m);
    return m || null;
  };

  // Walk prequels back to the first season.
  const chain = [series[0].m];
  const inChain = new Set([chain[0].id]);
  let complete = true;
  for (;;) {
    const prev = related(chain[0], 'PREQUEL');
    if (!prev || inChain.has(prev.id)) break;
    const full = await load(prev);
    if (!full) { complete = false; break; }
    chain.unshift(full); inChain.add(full.id);
  }
  const root = chain[0];

  // Group split cours into American seasons.
  const seasons = [];
  const place = (m, idx) => {
    if (idx > 0 && isSplitCour(m)) {
      const s = seasons[seasons.length - 1];
      s.parts.push({ m, offset: s.episodes });
      s.episodes += m.episodes || 0;
    } else seasons.push({ episodes: m.episodes || 0, parts: [{ m, offset: 0 }] });
  };
  chain.forEach(place);
  const extend = async () => {
    const next = related(chain[chain.length - 1], 'SEQUEL');
    if (!next || inChain.has(next.id)) return false;
    const full = await load(next);
    if (!full) return false;
    chain.push(full); inChain.add(full.id); place(full, chain.length - 1);
    return true;
  };

  let season = parsed.season, episode = parsed.episode, note = '';
  if (complete) {
    if (parsed.absoluteEpisode) {
      let left = parsed.absoluteEpisode, i = 0;
      for (;;) {
        const s = seasons[i];
        if (!s) break;
        if (!s.episodes) break;
        if (left <= s.episodes) { season = i + 1; episode = left; note = 'AniList: ' + seasons.map(x => x.episodes).join('+') + ' episodes per season'; break; }
        // The same season may continue in a second cour.
        const grew = await extend();
        if (grew && seasons[i].episodes > s.parts[s.parts.length - 1].offset) continue;
        if (!seasons[i + 1]) break;
        left -= s.episodes; i++;
      }
    } else if (parsed.seasonFromTitle) {
      while (seasons.length < parsed.season && await extend()) { /* walk sequels */ }
      if (seasons[parsed.season - 1]) note = 'AniList sequel: ' + pickTitle(seasons[parsed.season - 1].parts[0].m, lang);
    }
  }
  // Remember immediate neighbours so other seasons of this show aren't separate candidates.
  for (const m of chain) for (const t of ['PREQUEL', 'SEQUEL']) { const n = related(m, t); if (n) inChain.add(n.id); }

  const name = splitSeasonMarker(pickTitle(root, lang)).series || parsed.series;
  const first = { ...baseCandidate(root, lang, top.sim === 1 ? 97 : 90), series: name, label: name, season, episode };
  if (note) first.subtitle = note + ' · ' + first.subtitle;
  const out = [first];
  for (const r of series.slice(1)) {
    if (out.length >= 5) break;
    if (inChain.has(r.m.id)) continue;
    const n = splitSeasonMarker(pickTitle(r.m, lang)).series;
    out.push({ ...baseCandidate(r.m, lang, Math.max(55, Math.round(60 + r.sim * 25 - out.length * 3))), series: n, label: n });
  }
  return { candidates: out, isMovie: false };
}

async function lookupAnilistMovies(title, year, settings, cache, fetchFn = fetch) {
  if (settings.freeLookups === false) return [];
  const lang = settings.animeTitleLanguage || 'english';
  const list = await searchAnilist(title, ['MOVIE'], cache, fetchFn);
  const ranked = list.map((m, i) => {
    const sim = similarity(title, m);
    const yBonus = year && yearOf(m) ? (yearOf(m) === year ? 0.3 : -0.2) : 0;
    return { m, i, sim, rank: sim + yBonus };
  }).sort((a, b) => (b.rank - a.rank) || (a.i - b.i));
  if (!ranked.length || ranked[0].sim < 0.6) return [];
  return ranked.slice(0, 5).map((r, i) => {
    const name = pickTitle(r.m, lang) || title;
    const yearOff = year && yearOf(r.m) && Math.abs(Number(year) - Number(yearOf(r.m))) > 1;
    const score = i === 0 ? (yearOff ? 80 : r.sim === 1 ? 98 : 90) : Math.max(55, 84 - i * 7);
    return { ...baseCandidate(r.m, lang, score), title: name, label: name };
  });
}

// Does this title look like a TV series on AniList? (used for mismatch detection)
async function anilistLooksLikeTv(title, settings, cache, fetchFn = fetch) {
  if (settings.freeLookups === false) return false;
  const list = await searchAnilist(title, TV_FORMATS, cache, fetchFn);
  return list.some(m => similarity(title, m) === 1);
}

function tvmaze(pathname, cache, fetchFn) {
  return request('tvmaze', cache, 'tvmaze:v1:' + pathname.toLowerCase(), () => fetchFn(TVMAZE_URL + pathname, {
    headers: { Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(8000)
  }));
}

async function lookupTvmaze(parsed, settings, cache, fetchFn = fetch) {
  if (settings.freeLookups === false || !parsed.series) return [];
  const data = await tvmaze('/search/shows?q=' + encodeURIComponent(parsed.series), cache, fetchFn);
  if (!Array.isArray(data)) return [];
  const q = normTitle(parsed.series);
  const rows = data.filter(r => r && r.show && r.show.name).map((r, i) => {
    const s = r.show, y = String(s.premiered || '').slice(0, 4), n = normTitle(s.name);
    const exact = n === q;
    return { s, y, i, exact, rank: (exact ? 2 : n.includes(q) || q.includes(n) ? 1 : 0) + (parsed.year && parsed.year === y ? 1.5 : 0) };
  }).sort((a, b) => (b.rank - a.rank) || (a.i - b.i)).slice(0, 5);
  if (!rows.length || rows[0].rank < 1) return [];
  const out = rows.map((r, i) => ({
    id: 'tvmaze-' + r.s.id,
    source: 'TVmaze',
    series: r.s.name.replace(/\//g, '-'),
    year: r.y,
    label: r.s.name,
    subtitle: stripHtml(r.s.summary).slice(0, 120),
    posterUrl: (r.s.image && (r.s.image.medium || r.s.image.original)) || '',
    score: i === 0 ? (r.exact ? 95 : 82) : Math.max(55, 85 - i * 7)
  }));
  if (parsed.hasExplicitEpisode && parsed.season > 0) {
    const eps = await tvmaze('/shows/' + rows[0].s.id + '/episodes', cache, fetchFn);
    const ep = Array.isArray(eps) && eps.find(e => e.season === parsed.season && e.number === parsed.episode);
    if (ep && ep.name) out[0].epTitle = ep.name.replace(/\//g, '-');
  }
  return out;
}

function resetBackoff() { blockedUntil.anilist = 0; blockedUntil.tvmaze = 0; }

module.exports = { lookupAnilistTv, lookupAnilistMovies, anilistLooksLikeTv, lookupTvmaze, resetBackoff, LIMITS };
