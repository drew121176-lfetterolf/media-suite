'use strict';

// Season-marker detection for anime/TV filenames.
//
// Markers that name a NEW season (set the season number and are removed from the series title):
//   "2nd Season", "Season 2", "S2" (bare, not S02E05), "The Second Season", "Second Season",
//   "Season II", trailing Roman numerals "II".."X", Japanese "第2期" / "第二期".
// Markers treated as the SAME season (removed from the title, season number unchanged):
//   "2nd Cour", "Cour 2", "Part 2", "Part II".
//   A cour or part is normally a broadcast split of one season (e.g. "Final Season Part 2"),
//   so it is only stripped for cleaner TMDB lookups and never bumps the season by itself.
//   If a real season marker is also present ("2nd Season Part 2"), the season marker wins.

const ORDINALS = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10
};
const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
const KANJI = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };

function toHalfWidth(s) {
  return String(s).replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
}

function numFrom(token) {
  if (token === undefined || token === null) return null;
  const t = toHalfWidth(String(token)).trim().toLowerCase();
  if (/^\d{1,2}$/.test(t)) return Number(t);
  if (ORDINALS[t]) return ORDINALS[t];
  if (ROMAN[t]) return ROMAN[t];
  if (KANJI[t]) return KANJI[t];
  return null;
}

const ROMAN_SRC = '(?:VIII|VII|VI|IV|IX|III|II|X|V)';

// regex, how to read the number ('ordinal' = leading ordinal/word, or capture group index), kind
const PATTERNS = [
  // 2nd Season / 2nd Cour / 2nd Part / The 2nd Season
  { re: /(?:^|[\s\-:(\[])(?:the\s+)?\d{1,2}(?:st|nd|rd|th)\s+(season|cour|part)\b\)?/i, num: 'ordinal', kindFrom: 1 },
  // Second Season / The Third Cour
  { re: /(?:^|[\s\-:(\[])(?:the\s+)?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+(season|cour|part)\b/i, num: 'ordinal', kindFrom: 1 },
  // Season 2 / Season II / Cour 2 / Part 2 / Part II
  { re: new RegExp('\\b(season|cour|part)\\s*\\.?\\s*(\\d{1,2}|' + ROMAN_SRC + ')\\b(?!\\s*\\d)', 'i'), num: 2, kindFrom: 1 },
  // Japanese 第2期 / 第二期
  { re: /第\s*([0-9０-９一二三四五六七八九十]{1,2})\s*期/, num: 1, kind: 'season' },
  // Bare S2 at the end of the title (S02E05 is consumed earlier by the episode parser)
  { re: /\sS(\d{1,2})$/i, num: 1, kind: 'season' },
  // Trailing Roman numeral: "Title II"
  { re: new RegExp('\\s(' + ROMAN_SRC + ')$'), num: 1, kind: 'season' }
];

function readNumber(m, how) {
  if (how !== 'ordinal') return numFrom(m[how]);
  const o = m[0].match(/(\d{1,2})(?:st|nd|rd|th)\s+(?:season|cour|part)/i) ||
            m[0].match(/(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+(?:season|cour|part)/i);
  return o ? numFrom(o[1]) : null;
}

/**
 * Strip season markers from a series title.
 * @returns {{ series: string, season: number|null, marker: string }}
 */
function splitSeasonMarker(seriesText) {
  let text = String(seriesText || '').replace(/\s+/g, ' ').trim();
  let season = null;
  const markers = [];
  for (let pass = 0; pass < 3; pass++) {
    let found = false;
    for (const p of PATTERNS) {
      const m = text.match(p.re);
      if (!m) continue;
      const n = readNumber(m, p.num);
      if (!n || n < 1) continue;
      const kind = p.kind || (String(m[p.kindFrom] || '').toLowerCase() === 'season' ? 'season' : 'part');
      if (kind === 'season' && season === null) season = n;
      markers.push(m[0].trim());
      const before = text.slice(0, m.index);
      const after = text.slice(m.index + m[0].length);
      text = (before + (before && !/\s$/.test(before) && after && !/^[\s)\]]/.test(after) ? ' ' : '') + after)
        .replace(/[\s\-:]+$/, '')
        .replace(/\(\s*\)|\[\s*\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      found = true;
      break;
    }
    if (!found) break;
  }
  return { series: text, season, marker: markers.join(' ') };
}

module.exports = { splitSeasonMarker };
