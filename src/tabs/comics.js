'use strict';
const { resolveEffectiveDest } = require('../core/destinations');
const { learnedItem } = require('../core/learned-rules');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const C = require('../comics/core');
const Archive = require('../comics/archive');
const GcdLocal = require('../comics/gcd-local');
const Lookup = require('../comics/lookup');
const ComicInfoWriter = require('../comics/comicinfo-writer');
const { runExec, downscaleImageBuffer, COVER_MAX_LONG_SIDE } = require('../core/media-probe');
const { renderTemplate } = require('../core/file-ops');

const COMIC_EXT = /\.(cbz|cbr|cb7|pdf)$/i;

const SHORTHAND_MAP = {
  ASM: 'Amazing Spider-Man',
  UXM: 'Uncanny X-Men',
  FF: 'Fantastic Four',
  JLA: 'Justice League of America',
  TMNT: 'Teenage Mutant Ninja Turtles',
  SW: 'Star Wars',
  DD: 'Daredevil',
  GL: 'Green Lantern',
  GA: 'Green Arrow',
  WW: 'Wonder Woman',
  TEC: 'Detective Comics',
  AC: 'Action Comics',
  TWD: 'The Walking Dead'
};

const SCANNER_JUNK_RX = /\b(c2c|digital[- ]?empire|minutemen(?:-[a-z0-9]+)?|noads|no[- ]?ads|zone[- ]?empire|dcp|nemesis|getcomics|son of ultron|hybrid|hd[- ]?upscale)\b/gi;

function decodeShorthandFilename(filename) {
  const ext = path.extname(filename);
  let stem = path.basename(filename, ext);
  stem = stem.replace(SCANNER_JUNK_RX, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  const tokens = stem.split(/\s+/);
  if (tokens.length && SHORTHAND_MAP[tokens[0].toUpperCase()]) {
    tokens[0] = SHORTHAND_MAP[tokens[0].toUpperCase()];
    stem = tokens.join(' ');
  }
  const formatFlags = {
    isAnnual: /\bannual\b/i.test(stem),
    isTpb: /\b(tpb|vol\.?\s*\d+|hc|hardcover|omnibus|trade\s*paperback)\b/i.test(stem),
    isOneShot: /\b(one[- ]?shot|special|giant[- ]?size)\b/i.test(stem),
    isVariant: /\b(variant|cvr\s*[b-z]|cover\s*[b-z]|1\s*in\s*\d+)\b/i.test(stem)
  };
  return { decodedStem: stem, formatFlags };
}

function walkComics(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkComics(p, out);
    else if (e.isFile() && COMIC_EXT.test(e.name)) out.push(p);
  }
  return out;
}

async function scanBarcodeFromBuffer(imgBuf) {
  if (!imgBuf || !imgBuf.length) return '';
  const tmp = path.join(os.tmpdir(), `ms-bc-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
  try {
    fs.writeFileSync(tmp, imgBuf);
    const res = await runExec('zbarimg', ['--quiet', '--raw', tmp], { timeout: 6000 });
    if (res.ok && res.stdout) {
      const digits = res.stdout.replace(/[^0-9]/g, '');
      if (digits.length >= 10) return digits;
    }
    return '';
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

async function ocrIndiciaBuffer(imgBuf) {
  if (!imgBuf || !imgBuf.length) return '';
  const tmp = path.join(os.tmpdir(), `ms-ind-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
  try {
    fs.writeFileSync(tmp, imgBuf);
    const res = await runExec('tesseract', [tmp, 'stdout', '--psm', '6'], { timeout: 10000 });
    return res.ok ? String(res.stdout || '').trim().slice(0, 600) : '';
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function buildComicDest(candidate, srcPath, settings) {
  const destRoot = resolveEffectiveDest('comics', settings, { title: candidate.series || '' }).destRoot;
  const tpl = (settings.templates && settings.templates.comics) || '{series} - {issue} ({publisher}) - {date}.{ext}';
  const ext = path.extname(srcPath).replace(/^\./, '');
  const issueStr = candidate.issue ? String(candidate.issue).padStart(3, '0') : '001';
  const tokens = {
    series: candidate.series || 'Unknown Series',
    issue: (candidate.formatLabel && !String(issueStr).toLowerCase().startsWith(candidate.formatLabel.toLowerCase())) ? `${candidate.formatLabel} ${issueStr}` : issueStr,
    publisher: candidate.publisher || 'Indie',
    date: candidate.date || 'Unknown',
    ext
  };
  const yr = (String(candidate.date || '').match(/(?:18|19|20)\d{2}/) || [''])[0];
  tokens.year = yr || 'Unknown';
  tokens.decade = yr ? yr.slice(0, 3) + '0s' : 'Unknown';
  tokens.letter = (tokens.series.replace(/^the\s+/i, '').match(/[a-z0-9]/i) || ['#'])[0].toUpperCase();
  return path.join(destRoot, renderTemplate(tpl, tokens));
}

function gcdLabel(filePath) {
  const stem = path.basename(filePath).replace(/\.[^.]+$/, '');
  const m = stem.match(/(?:19|20)\d{2}[-_.]?\d{2}[-_.]?\d{2}/);
  return m ? m[0] : stem;
}

function shortCount(n) {
  return n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);
}

// Adapter over the Comic Renamer GCD reader.
function openGcd(dbPath) {
  const g = GcdLocal.createLocalGcd(dbPath);
  const st = g.status();
  if (!st.connected || !st.indexLoaded) {
    g.close();
    throw new Error(st.error || 'Could not open this GCD database.');
  }
  return {
    stats: st,
    close: () => g.close(),
    search(q) {
      let hits = q.barcode ? g.queryBarcode(q.barcode) : [];
      if (!hits.length) hits = g.queryIssue({ series: q.series, issue: q.issue, publisher: q.publisher, date: q.date });
      return hits.map(h => ({ ...h.meta, issueId: h.id, score: Math.min(100, h.score) }));
    }
  };
}

class ComicScanner {
  constructor(configDir, opts = {}) {
    this.configDir = configDir || process.env.CONFIG_DIR || '/config';
    this.gcdDbPath = opts.gcdDbPath && fs.existsSync(opts.gcdDbPath) ? opts.gcdDbPath : path.join(this.configDir, 'gcd.db');
    this.gcd = null;
    this.gcdSeriesCount = 0;
    this.gcdIssueCount = 0;
    this.lookup = Lookup.createLookup(opts.fetchFn || fetch, {
      cacheFile: path.join(this.configDir, 'comic-lookup-cache.json'),
      paceMs: opts.paceMs ?? 1200,
      hostPace: { 'metron.cloud': opts.paceMs ?? 3100 } // Metron: 20 requests per minute
    });
    this._initGcd();
  }

  _initGcd() {
    this.gcd = null; this.gcdSeriesCount = 0; this.gcdIssueCount = 0;
    try {
      if (fs.existsSync(this.gcdDbPath)) {
        this.gcd = openGcd(this.gcdDbPath);
        this.gcdSeriesCount = this.gcd.stats.seriesCount || 0;
        this.gcdIssueCount = this.gcd.stats.issueCount || 0;
      }
    } catch {
      this.gcd = null;
    }
  }

  closeGcd() {
    if (this.gcd) this.gcd.close();
    this.gcd = null; this.gcdSeriesCount = 0; this.gcdIssueCount = 0;
  }

  // Hot-swap the active database. Throws (leaving nothing open) if the new one fails.
  switchGcd(dbPath) {
    this.closeGcd();
    const g = openGcd(dbPath);
    this.gcd = g; this.gcdDbPath = dbPath;
    this.gcdSeriesCount = g.stats.seriesCount || 0;
    this.gcdIssueCount = g.stats.issueCount || 0;
  }

  getGcdStats() {
    const available = !!this.gcd;
    const name = available ? path.basename(this.gcdDbPath) : '';
    const label = available ? gcdLabel(this.gcdDbPath) : '';
    return {
      available, path: this.gcdDbPath, name, label,
      seriesCount: this.gcdSeriesCount, issueCount: this.gcdIssueCount,
      statusText: available ? 'GCD: ' + label + ' (' + shortCount(this.gcdSeriesCount) + ' series)' : 'GCD: Not mounted'
    };
  }

  // Comic Vine, then Metron. Only called when local sources found nothing.
  async onlineLookup(meta, settings) {
    const cvKey = (settings.apiKeys && settings.apiKeys.comicvine) || '';
    const cfg = { ...C.DEFAULTS, comicVineKey: cvKey, metronUser: settings.metronUser || '', metronPassword: settings.metronPassword || '' };
    if (cvKey) {
      try {
        const hits = (await this.lookup.comicVine(meta, cfg)).filter(h => h.score >= 80);
        if (hits.length) return hits.slice(0, 5).map(h => ({ ...h, source: 'Comic Vine' }));
      } catch {}
    }
    if (cfg.metronPassword) {
      try {
        const mh = await this.lookup.metronSearch(meta, cfg);
        if (mh && mh.length) return mh;
      } catch {}
    }
    if (settings.grayvenFallback) {
      try {
        return await searchGrayvenOnline({ seriesName: meta.series, number: meta.issue, year: meta.year, enabled: true });
      } catch {}
    }
    return [];
  }

  async scan(folderPath, settings, { cache, ai, useAi = false, learned } = {}) {
    const files = walkComics(folderPath);
    const items = [];
    const folderSeriesMap = new Map();
    this.lookup.begin();
    this.lookup.resetMetron();

    for (const srcPath of files) {
      const filename = path.basename(srcPath);
      const { decodedStem, formatFlags } = decodeShorthandFilename(filename);
      const parsed = C.parseFilename(decodedStem + path.extname(filename));

      // 1. Mine embedded ComicInfo.xml first before any AI
      let embedded = {};
      let coverBuf = null;
      let page2Buf = null;
      let pageCount = 0;
      try {
        embedded = ((await Archive.extract(srcPath)) || {}).meta || {};
        if (typeof Archive.extractCover === 'function') {
          const cov = await Archive.extractCover(srcPath);
          if (cov && cov.buffer) coverBuf = cov.buffer;
        }
      } catch {}

      let barcode = '';
      if (settings.comicBarcodeScan && coverBuf) {
        barcode = await scanBarcodeFromBuffer(coverBuf);
      }

      const seriesGuess = embedded.series || parsed.series || decodedStem;
      const issueGuess = embedded.issue || parsed.issue || '1';
      const pubGuess = embedded.publisher || parsed.publisher || '';
      const dateGuess = embedded.date || parsed.date || '';
      const formatLabel = formatFlags.isAnnual ? 'Annual' : formatFlags.isTpb ? 'TPB' : formatFlags.isOneShot ? 'One-Shot' : '';

      const lp = { ...parsed, decodedStem, formatFlags, barcode, embedded, pageCount };
      const known = learned && learned('comics', lp, srcPath);
      if (known) {
        // The rule fixes the series; fill in this issue's date from the local DB when possible.
        if (!known.date && this.gcd) {
          try { const h = this.gcd.search({ series: known.series, issue: known.issue, publisher: known.publisher })[0]; if (h) known.date = h.date || ''; } catch {}
        }
        items.push(learnedItem('comics', srcPath, lp, { size: fs.statSync(srcPath).size, ext: path.extname(srcPath).toLowerCase() }, [], known, buildComicDest(known, srcPath, settings)));
        continue;
      }

      const candidates = [];
      // 2. Local GCD lookup if gcd.db is mounted
      if (this.gcd && typeof this.gcd.search === 'function') {
        try {
          const gcdHits = this.gcd.search({ series: seriesGuess, issue: issueGuess, publisher: pubGuess, date: dateGuess, barcode });
          for (const h of (gcdHits || []).slice(0, 5)) {
            candidates.push({
              id: String(h.issueId || h.seriesId || ''),
              source: 'Local GCD',
              series: h.series || seriesGuess,
              issue: h.issue || issueGuess,
              publisher: h.publisher || pubGuess || 'Unknown',
              date: h.date || dateGuess || '',
              formatLabel,
              label: `${h.series} #${h.issue}`,
              subtitle: `${h.publisher || ''} · ${h.date || ''}`,
              score: h.score || 92
            });
          }
        } catch {}
      }

      // 3. Embedded ComicInfo.xml candidate
      if (embedded.series) {
        candidates.unshift({
          id: 'comicinfo',
          source: 'ComicInfo.xml',
          series: embedded.series,
          issue: embedded.issue || issueGuess,
          publisher: embedded.publisher || pubGuess || 'Unknown',
          date: embedded.date || dateGuess || '',
          formatLabel,
          label: `${embedded.series} #${embedded.issue || issueGuess}`,
          subtitle: `Embedded ComicInfo.xml · ${embedded.publisher || ''}`,
          score: 95
        });
      }

      // 3b. Online backups: Comic Vine, then Metron
      if (!candidates.length) {
        const hits = await this.onlineLookup({ series: seriesGuess, issue: String(issueGuess), publisher: pubGuess, date: dateGuess }, settings);
        for (const h of hits) {
          const m = h.meta || {};
          candidates.push({
            id: String(h.id || ''), source: h.source, series: m.series || seriesGuess, issue: m.issue || issueGuess,
            publisher: m.publisher || pubGuess || 'Unknown', date: m.date || dateGuess || '', formatLabel,
            label: h.label || m.series, subtitle: [m.publisher, m.date].filter(Boolean).join(' · '),
            score: Math.min(100, Math.round(h.score || 90))
          });
        }
      }

      // 4. Shorthand / Best-guess fallback (Yellow for unlisted indie books)
      if (!candidates.length) {
        candidates.push({
          id: '',
          source: 'Best-Guess Fallback',
          series: seriesGuess,
          issue: issueGuess,
          publisher: pubGuess || 'Indie',
          date: dateGuess || 'Unknown',
          formatLabel,
          label: `${seriesGuess} #${issueGuess}`,
          subtitle: `Decoded from filename${formatLabel ? ' (' + formatLabel + ')' : ''}${barcode ? ' · Barcode ' + barcode : ''}`,
          score: embedded.series ? 90 : (pubGuess || dateGuess ? 76 : 62)
        });
      }

      const dir = path.dirname(srcPath);
      if (settings.folderSeriesLock) {
        if (!folderSeriesMap.has(dir) && candidates[0].series) {
          folderSeriesMap.set(dir, { series: candidates[0].series, publisher: candidates[0].publisher });
        } else if (folderSeriesMap.has(dir)) {
          const locked = folderSeriesMap.get(dir);
          candidates[0] = { ...candidates[0], series: locked.series, publisher: locked.publisher || candidates[0].publisher };
        }
      }

      let pickedIndex = 0;
      let ollamaReason = candidates[0].source === 'ComicInfo.xml'
        ? 'Embedded ComicInfo.xml metadata found'
        : candidates[0].source === 'Local GCD'
          ? 'Matched in local GCD database'
          : (candidates[0].source === 'Comic Vine' || candidates[0].source === 'Metron') ? 'Matched on ' + candidates[0].source
          : 'Shorthand decoded — verify or run Deep Sample for Ollama cover/indicia check';
      let usedOllama = false;

      if (useAi && ai && candidates.length > 1) {
        const d = await ai.disambiguateTop5(settings, {
          tab: 'comics',
          filename,
          clues: { decodedStem, formatFlags, barcode, embedded },
          images: coverBuf ? [coverBuf.toString('base64')] : [],
          candidates
        });
        pickedIndex = d.pickedIndex >= 0 ? d.pickedIndex : 0;
        ollamaReason = d.reason;
        usedOllama = d.usedOllama;
      }

      const picked = candidates[pickedIndex] || candidates[0];
      const confidence = (['Local GCD', 'ComicInfo.xml', 'Comic Vine', 'Metron'].includes(picked.source)) ? 'green' : 'yellow';
      const destPath = buildComicDest(picked, srcPath, settings);

      items.push({
        id: 'com-' + crypto.createHash('md5').update(srcPath).digest('hex').slice(0, 10),
        tab: 'comics',
        srcPath,
        filename,
        destPath,
        confidence,
        approved: confidence === 'green',
        parsed: { ...parsed, decodedStem, formatFlags, barcode, embedded, pageCount },
        probe: { size: fs.statSync(srcPath).size, ext: path.extname(srcPath).toLowerCase() },
        sidecars: [],
        candidates: candidates.slice(0, 5),
        pickedIndex,
        ollamaReason,
        usedOllama
      });
    }
    this.lookup.end();
    return items;
  }

  async deepSample(item, settings, { ai }) {
    let coverB64 = [];
    let indiciaText = '';
    try {
      if (typeof Archive.extractCover === 'function') {
        const cov = await Archive.extractCover(item.srcPath);
        if (cov && cov.buffer) {
          // Send a small copy (longest side <= 768 px) so the vision request fits Ollama's context.
          const small = await downscaleImageBuffer(cov.buffer, COVER_MAX_LONG_SIDE);
          coverB64 = small ? [small.toString('base64')] : [];
          indiciaText = await ocrIndiciaBuffer(cov.buffer);
        }
      }
    } catch {}

    const disamb = ai ? await ai.disambiguateTop5(settings, {
      tab: 'comics',
      filename: item.filename,
      clues: { ...item.parsed, indiciaText },
      images: coverB64,
      candidates: item.candidates
    }) : { pickedIndex: item.pickedIndex, reason: 'Cover & indicia deep sample complete', usedOllama: false };

    const pickedIndex = disamb.pickedIndex >= 0 ? disamb.pickedIndex : 0;
    const picked = item.candidates[pickedIndex] || item.candidates[0];
    return {
      ...item,
      pickedIndex,
      ollamaReason: disamb.reason,
      usedOllama: disamb.usedOllama,
      indiciaText,
      destPath: buildComicDest(picked, item.srcPath, settings),
      confidence: disamb.usedOllama ? 'green' : item.confidence,
      approved: disamb.usedOllama ? true : item.approved
    };
  }

  async writeComicInfoIfEnabled(destPath, candidate, settings) {
    if (!settings.writeComicInfo || !/\.cbz$/i.test(destPath)) return false;
    try {
      if (typeof ComicInfoWriter.writeComicInfo === 'function') {
        await ComicInfoWriter.writeComicInfo(destPath, {
          series: candidate.series,
          issue: candidate.issue,
          publisher: candidate.publisher,
          date: candidate.date
        });
        return true;
      }
    } catch {}
    return false;
  }
}

module.exports = { openGcd, gcdLabel, ComicScanner, decodeShorthandFilename, buildComicDest, SHORTHAND_MAP };
