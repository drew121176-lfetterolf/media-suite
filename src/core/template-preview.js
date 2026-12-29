'use strict';
const { captureTokens } = require('./file-ops');
const { DEFAULT_SETTINGS } = require('./config');
const Movies = require('../tabs/movies');
const Tv = require('../tabs/tv');
const Anime = require('../tabs/anime');
const AnimeMovies = require('../tabs/anime-movies');
const Music = require('../tabs/music');
const { buildComicDest } = require('../tabs/comics');

const DESC = {
  title: ['Title of the movie, show, or song', ''],
  series: ['Name of the series', ''],
  year: ['Release year', ''],
  season: ['Season number', ''],
  episode: ['Episode number', ''],
  season2: ['Season number, padded to 2 digits', ''],
  episode2: ['Episode number, padded to 2 digits', ''],
  s00e00: ['Season and episode together', ''],
  episodeEnd: ['Last episode of a multi-episode file (blank otherwise)', '-E10'],
  epTitle: ['Episode title', ''],
  absolute: ['Absolute episode number from the original file name', '21'],
  englishTitle: ['English title (AniList)', ''],
  romajiTitle: ['Romanized Japanese title (AniList)', ''],
  nativeTitle: ['Japanese title (AniList)', ''],
  anilistId: ['AniList ID number', ''],
  tmdbId: ['TMDB ID number', '438631'],
  tmdbTag: ['Plex TMDB tag (blank without a TMDB match)', '{tmdb-438631}'],
  edition: ['Edition name, such as Extended', "Director's Cut"],
  editionTag: ['Plex edition tag (blank if none)', "{edition-Director's Cut}"],
  audioTag: ['Bracketed audio tag: Dual Audio, Dub, or Sub', ''],
  subTag: ['Bracketed subtitle tag', ''],
  audio: ['Audio type without brackets', ''],
  subs: ['Subtitles without brackets', ''],
  vf: ['Video resolution', ''],
  resolution: ['Video resolution (same as {vf})', ''],
  vc: ['Video codec', ''],
  codec: ['Video codec (same as {vc})', ''],
  hdr: ['HDR or Dolby Vision marker', 'HDR'],
  ac: ['Audio codec', ''],
  specTag: ['Bracketed quality summary', ''],
  artist: ['Artist name', ''],
  album: ['Album name', ''],
  discDir: ['Disc subfolder for multi-disc albums', 'Disc 2/'],
  disc: ['Disc number', '2'],
  track: ['Track number', ''],
  track2: ['Track number, padded to 2 digits', ''],
  issue: ['Issue number, padded to 3 digits', ''],
  publisher: ['Comic publisher', ''],
  date: ['Release date', ''],
  decade: ['Decade of release', ''],
  letter: ['First letter of the series', ''],
  ext: ['File extension', '']
};

const probe = { vf: '1080p', vc: 'HEVC', hdr: '', ac: 'AAC', audioTag: ' [Dual Audio] [EN/JP]', subTag: ' [EN Sub]' };
const plainProbe = { ...probe, audioTag: ' [Sub]' };

const SAMPLES = {
  movies: s => Movies.buildMovieDest({ id: '438631', source: 'TMDB', title: 'Dune', year: '2021' }, { title: 'Dune', year: '2021', edition: '', ext: 'mkv' }, { ...plainProbe, vf: '2160p', hdr: 'HDR', ac: 'TrueHD' }, s),
  tv: s => Tv.buildTvDest({ id: '95396', source: 'TMDB', series: 'Severance', year: '2022' }, { series: 'Severance', season: 1, episode: 1, episodeEnd: '', epTitle: 'Good News About Hell', ext: 'mkv' }, plainProbe, s),
  anime: s => Anime.buildAnimeDest({ id: 'anilist-166522', anilistId: '166522', source: 'AniList', series: 'Hime-sama Goumon no Jikan desu', year: '2024', englishTitle: "'Tis Time for Torture, Princess", romajiTitle: 'Hime-sama Goumon no Jikan desu', nativeTitle: '姫様“拷問”の時間です', season: 2, episode: 9, epTitle: 'Episode 9' }, { series: '', season: 2, episode: 9, episodeEnd: '', ext: 'mkv' }, { ...plainProbe, subTag: '' }, s),
  animeMovies: s => AnimeMovies.buildAnimeMovieDest({ id: 'anilist-21519', anilistId: '21519', source: 'AniList', title: 'Your Name', year: '2016', englishTitle: 'Your Name', romajiTitle: 'Kimi no Na wa', nativeTitle: '君の名は。' }, { title: 'Your Name', year: '2016', edition: '', ext: 'mkv' }, probe, s),
  music: s => Music.buildMusicDest({ artist: 'Pink Floyd', album: 'The Dark Side of the Moon', year: '1973', track: 4, disc: 0, title: 'Time' }, { ext: 'flac' }, s),
  comics: s => buildComicDest({ series: 'Amazing Spider-Man', issue: '300', publisher: 'Marvel', date: '1988-05-01' }, 'sample.cbz', s)
};
const FALLBACK = { subTag: '[EN Sub]', subs: 'EN Sub' };

function run(tab, template, destination) {
  if (!SAMPLES[tab]) throw new Error('Unknown tab: ' + tab);
  return captureTokens(() => SAMPLES[tab]({
    templates: { [tab]: template || DEFAULT_SETTINGS.templates[tab] },
    destinations: { [tab]: destination || DEFAULT_SETTINGS.destinations[tab] }
  }));
}

function tokensFor(tab) {
  const { tokens } = run(tab);
  return Object.keys(DESC).filter(k => tokens[k] !== undefined).map(k => ({
    token: '{' + k + '}', name: k, description: DESC[k][0],
    example: String(tokens[k] || '').trim() || DESC[k][1] || FALLBACK[k] || ''
  }));
}

function previewTemplate(tab, template, destination) {
  const tpl = String(template || '');
  const { tokens, result } = run(tab, tpl, destination);
  const unknown = [];
  for (const m of tpl.matchAll(/\{([^{}]*)\}/g)) {
    const k = m[1];
    if (/^(tmdb|tvdb|imdb|edition)-/i.test(k)) continue; // literal Plex tags
    if (!Object.prototype.hasOwnProperty.call(tokens, k) && !unknown.includes(m[0])) unknown.push(m[0]);
  }
  const warnings = [];
  if ((tpl.match(/\{/g) || []).length !== (tpl.match(/\}/g) || []).length) warnings.push('A { or } brace is missing its pair.');
  if (tpl && !tpl.includes('{ext}')) warnings.push('Add .{ext} at the end so files keep their extension.');
  return { tab, path: result, unknown, warnings };
}

module.exports = { tokensFor, previewTemplate, TABS: Object.keys(SAMPLES) };
