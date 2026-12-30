'use strict';

const GCD_API_BASE = 'https://www.comics.org/api';
const UA = 'MediaSuite/1.0.3 (personal comic organizer; grayven-compatible)';

/**
 * Optional online Grand Comics Database (GCD) fallback (Grayven-compatible).
 */
async function searchGrayvenOnline({ seriesName, number, year, fetchFn = fetch, enabled = false } = {}) {
  if (!enabled || !seriesName) return [];
  try {
    const url = `${GCD_API_BASE}/series/name/${encodeURIComponent(seriesName)}/?format=json`;
    const res = await fetchFn(url, { headers: { 'Accept': 'application/json', 'User-Agent': UA } });
    if (!res.ok) return [];
    const data = await res.json();
    const results = Array.isArray(data && data.results) ? data.results : [];
    const out = [];
    for (const s of results.slice(0, 5)) {
      if (year && s.year_began && Math.abs(Number(s.year_began) - Number(year)) > 15) continue;
      out.push({
        source: 'Grayven (GCD Online)',
        series: s.name || seriesName,
        issue: number || '',
        publisher: (s.publisher && typeof s.publisher === 'string') ? s.publisher : '',
        year: s.year_began ? String(s.year_began) : '',
        gcdId: s.id || '',
        confidence: 0.72
      });
    }
    return out;
  } catch {
    return [];
  }
}

module.exports = { searchGrayvenOnline, GCD_API_BASE };
