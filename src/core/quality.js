'use strict';
const path = require('path');

const RESOLUTION_SCORES = {
  '2160p': 4000, '4k': 4000, 'uhd': 4000,
  '1440p': 3200,
  '1080p': 3000,
  '720p': 2000,
  '576p': 1200,
  '480p': 1000,
  'sd': 800
};

const SOURCE_SCORES = {
  'remux': 600,
  'bluray': 500, 'blu-ray': 500, 'bdrip': 450,
  'web-dl': 420, 'webdl': 420,
  'webrip': 380, 'web': 360,
  'hdtv': 280,
  'dvdrip': 200, 'dvd': 180,
  'ts': 50, 'cam': 20
};

const VIDEO_CODEC_SCORES = {
  'av1': 160,
  'x265': 150, 'hevc': 150, 'h265': 150, 'h.265': 150,
  'x264': 120, 'h264': 120, 'h.264': 120, 'avc': 120,
  'vp9': 110,
  'mpeg4': 60, 'xvid': 50
};

const HDR_SCORES = {
  'dv': 90, 'dolby vision': 90, 'dovi': 90,
  'hdr10+': 80, 'hdr10': 65, 'hdr': 60, 'hlg': 50
};

const AUDIO_VIDEO_SCORES = [
  { rx: /truehd.*atmos|atmos.*truehd/i, score: 200, label: 'TrueHD Atmos' },
  { rx: /dts[-\s]?hd[-\s]?ma|dts[-\s]?x/i, score: 185, label: 'DTS-HD MA' },
  { rx: /truehd/i, score: 175, label: 'TrueHD' },
  { rx: /(ddp|eac3|dd\+).*atmos/i, score: 165, label: 'DDP Atmos' },
  { rx: /flac|lpcm|pcm/i, score: 160, label: 'Lossless' },
  { rx: /ddp|eac3|dd\+/i, score: 135, label: 'DDP' },
  { rx: /dts/i, score: 125, label: 'DTS' },
  { rx: /ac3|dd\s?5\.1/i, score: 100, label: 'AC3' },
  { rx: /aac|opus/i, score: 80, label: 'AAC/Opus' },
  { rx: /mp3/i, score: 40, label: 'MP3' }
];

const MUSIC_FORMAT_SCORES = {
  'flac': 1000, 'alac': 980, 'wav': 970, 'aiff': 960, 'dsf': 1020, 'dff': 1020, 'ape': 950, 'wv': 950,
  'opus': 620, 'm4a': 580, 'aac': 560,
  'mp3': 500, 'ogg': 480, 'wma': 400
};

function detectSourceFromText(text) {
  const s = String(text || '');
  if (/\bremux\b/i.test(s)) return 'Remux';
  if (/\b(blu[-\s]?ray|bdrip|brrip)\b/i.test(s)) return 'BluRay';
  if (/\bweb[-\s.]?dl\b/i.test(s)) return 'WEB-DL';
  if (/\bweb[-\s.]?rip\b/i.test(s)) return 'WEBRip';
  if (/\bhdtv\b/i.test(s)) return 'HDTV';
  if (/\bdvd[-\s.]?rip\b/i.test(s)) return 'DVDRip';
  if (/\bweb\b/i.test(s)) return 'WEB-DL';
  return '';
}

function parseQualityFromFilename(filePath) {
  const base = path.basename(String(filePath || ''));
  const ext = path.extname(base).replace(/^\./, '').toLowerCase();
  const vfMatch = base.match(/\b(2160p|1440p|1080p|720p|576p|480p|4k)\b/i);
  const vcMatch = base.match(/\b(av1|x265|hevc|h\.?265|x264|h\.?264|vp9|xvid)\b/i);
  const hdrMatch = base.match(/\b(dolby\s*vision|dovi|dv|hdr10\+|hdr10|hdr|hlg)\b/i);
  const audioMatch = base.match(/\b(truehd\s*atmos|dts[-\s]?hd[-\s]?ma|truehd|ddp\s*atmos|ddp\s*5\.1|ddp\s*7\.1|ddp|eac3|dts|ac3\s*5\.1|ac3|aac\s*2\.0|aac|opus|flac)\b/i);
  const khzMatch = base.match(/(\d+(?:\.\d+)?)\s*khz/i);
  return {
    ext,
    vf: vfMatch ? (vfMatch[1].toLowerCase() === '4k' ? '2160p' : vfMatch[1].toLowerCase()) : '',
    source: detectSourceFromText(base),
    vc: vcMatch ? vcMatch[1].toLowerCase() : '',
    hdr: hdrMatch ? hdrMatch[1].toLowerCase() : '',
    audioFormat: audioMatch ? audioMatch[1] : '',
    sampleRateKhz: khzMatch ? parseFloat(khzMatch[1]) : 0
  };
}

function scoreVideo(info = {}) {
  const parsed = info.filePath ? parseQualityFromFilename(info.filePath) : {};
  const vf = String(info.vf || parsed.vf || '').toLowerCase();
  const source = String(info.source || parsed.source || '').toLowerCase();
  const vc = String(info.vc || parsed.vc || '').toLowerCase();
  const hdr = String(info.hdr || parsed.hdr || '').toLowerCase();
  const audioStr = String(info.audioFormat || [info.ac, info.channels].filter(Boolean).join(' ') || parsed.audioFormat || '');
  const bitrate = Number(info.bitrate || 0);
  const size = Number(info.size || 0);

  const resScore = RESOLUTION_SCORES[vf] || 0;
  const srcScore = SOURCE_SCORES[source] || 0;
  const codecScore = VIDEO_CODEC_SCORES[vc] || 0;
  const hdrScore = HDR_SCORES[hdr] || 0;

  let audioScore = 0;
  for (const a of AUDIO_VIDEO_SCORES) {
    if (a.rx.test(audioStr)) { audioScore = a.score; break; }
  }
  if (/7\.1/.test(audioStr)) audioScore += 20;
  else if (/5\.1/.test(audioStr)) audioScore += 10;

  // Bitrate contribution capped at 150 points (e.g. 15 Mbps = 150 pts)
  const brScore = bitrate > 0 ? Math.min(150, Math.round(bitrate / 100000)) : 0;
  // File size tiny tie-breaker capped at 50 points (1 GB = 5 pts)
  const sizeScore = !brScore && size > 0 ? Math.min(50, Math.round(size / (200 * 1024 * 1024))) : 0;

  const total = resScore + srcScore + codecScore + hdrScore + audioScore + brScore + sizeScore;
  return {
    total,
    breakdown: { vf, source, vc, hdr, audio: audioStr, bitrate, resScore, srcScore, codecScore, hdrScore, audioScore, brScore }
  };
}

function scoreMusic(info = {}) {
  const parsed = info.filePath ? parseQualityFromFilename(info.filePath) : {};
  const ext = String(info.ext || info.ac || parsed.ext || '').toLowerCase().replace(/^\./, '');
  const fmtScore = MUSIC_FORMAT_SCORES[ext] || 300;
  const bitrateKbps = Number(info.bitrate || 0) > 10000 ? Math.round(Number(info.bitrate) / 1000) : Number(info.bitrate || 0);
  const khz = Number(info.sampleRateKhz || parsed.sampleRateKhz || 0);
  const khzScore = khz >= 96 ? 120 : khz >= 88 ? 100 : khz >= 48 ? 40 : khz >= 44 ? 20 : 0;
  const brScore = Math.min(350, Math.round(bitrateKbps / 3));
  const total = fmtScore + khzScore + brScore;
  return {
    total,
    breakdown: { format: ext, bitrateKbps, sampleRateKhz: khz, fmtScore, khzScore, brScore }
  };
}

function compareQuality(incoming, existing, mediaType = 'video') {
  const scorer = mediaType === 'music' ? scoreMusic : scoreVideo;
  const inc = scorer(incoming || {});
  const ex = scorer(existing || {});
  let decision = 'equal';
  let reason = 'Same quality score';
  if (inc.total > ex.total) {
    decision = 'upgrade';
    reason = `Incoming (${inc.total}) beats existing (${ex.total})`;
  } else if (inc.total < ex.total) {
    decision = 'reject';
    reason = `Existing (${ex.total}) is higher quality than incoming (${inc.total})`;
  }
  return {
    decision,
    incomingScore: inc.total,
    existingScore: ex.total,
    reason,
    incoming: inc.breakdown,
    existing: ex.breakdown
  };
}

module.exports = {
  detectSourceFromText,
  parseQualityFromFilename,
  scoreVideo,
  scoreMusic,
  compareQuality
};
