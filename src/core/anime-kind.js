'use strict';
// Guess whether an anime file is an episode or a movie, to flag files scanned in the wrong tab.

const MOVIE_RX = /\b(the\s+movie|movie|gekijou?-?ban|film)\b|劇場版|映画/i;

function stemOf(filePath) {
  return String(filePath).split(/[\\/]/).pop().replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ');
}

function classifyAnimeFile(filePath, parsed, probe = {}) {
  const stem = stemOf(filePath);
  const mins = Math.round((probe.duration || 0) / 60);
  // "Title - 2016" is a year, not episode 2016.
  const yearAsEpisode = parsed.absoluteEpisode >= 1950 && parsed.absoluteEpisode <= 2099;
  const episode = !!parsed.hasExplicit && !yearAsEpisode;
  const movieWord = MOVIE_RX.test(stem);
  if (episode && !(movieWord && mins >= 70)) return { kind: 'episode', why: 'the file name has an episode number' };
  if (movieWord) return { kind: 'movie', why: 'the file name says it is a movie' };
  if (mins >= 70) return { kind: 'movie', why: 'it runs ' + mins + ' minutes' };
  if (/\b(?:19[5-9]\d|20\d\d)\b/.test(stem) && (!mins || mins >= 60) && !parsed.seasonFromTitle) return { kind: 'movie', why: 'it has a year and no episode number' };
  if (mins > 0 && mins <= 35) return { kind: 'episode', why: 'it only runs ' + mins + ' minutes' };
  return { kind: 'unknown', why: '' };
}

function mismatchFor(tab, kind, why) {
  if (tab === 'anime' && kind === 'movie') return 'Looks like a movie (' + why + '). Try the Anime Movies tab.';
  if (tab === 'animeMovies' && kind === 'episode') return 'Looks like a TV episode (' + why + '). Try the Anime TV tab.';
  return '';
}

module.exports = { classifyAnimeFile, mismatchFor };
