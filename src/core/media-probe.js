'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function runExec(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, timeout: opts.timeout || 30000, encoding: opts.encoding || 'utf8' }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function classifyResolution(w, h) {
  const height = Number(h || 0), width = Number(w || 0);
  if (height >= 2000 || width >= 3600) return '2160p';
  if (height >= 1000 || width >= 1800) return '1080p';
  if (height >= 680 || width >= 1200) return '720p';
  if (height >= 400) return '480p';
  return height ? `${height}p` : '';
}

function normalizeVideoCodec(codec) {
  const c = String(codec || '').toLowerCase();
  if (c === 'hevc' || c === 'h265' || c === 'x265') return 'x265';
  if (c === 'h264' || c === 'avc' || c === 'x264') return 'x264';
  if (c === 'av1') return 'AV1';
  if (c === 'vp9') return 'VP9';
  return c ? c.toUpperCase() : '';
}

function normalizeAudioCodec(stream) {
  const c = String(stream.codec_name || '').toLowerCase();
  const profile = String(stream.profile || '').toLowerCase();
  if (c === 'truehd' && profile.includes('atmos')) return 'TrueHD Atmos';
  if (c === 'eac3' && profile.includes('atmos')) return 'DDP Atmos';
  if (profile.includes('atmos')) return 'Atmos';
  if (c === 'truehd') return 'TrueHD';
  if (c === 'eac3') return 'DDP';
  if (c === 'ac3') return 'AC3';
  if (c === 'dts') return profile.includes('ma') ? 'DTS-HD MA' : 'DTS';
  if (c === 'flac') return 'FLAC';
  if (c === 'aac') return 'AAC';
  if (c === 'opus') return 'Opus';
  if (c === 'mp3') return 'MP3';
  return c ? c.toUpperCase() : '';
}

function normalizeAudioFormat(stream) {
  if (!stream) return '';
  const ac = normalizeAudioCodec(stream);
  const ch = stream.channels ? (stream.channels >= 8 ? '7.1' : stream.channels >= 6 ? '5.1' : stream.channels === 2 ? '2.0' : String(stream.channels)) : '';
  if (!ac) return ch;
  if (/atmos/i.test(ac)) return ac;
  return ch ? `${ac} ${ch}` : ac;
}

function normalizeHdr(hdrText) {
  const s = String(hdrText || '').trim();
  if (!s) return '';
  if (/dolby\s*vision|dovi|\bdv\b/i.test(s)) return 'DV';
  if (/hdr10\+/i.test(s)) return 'HDR10+';
  if (/hdr/i.test(s)) return 'HDR';
  if (/hlg/i.test(s)) return 'HLG';
  return s;
}

function normalizeLang(lang) {
  const l = String(lang || '').toLowerCase().trim();
  if (!l || l === 'und') return '';
  if (l === 'eng' || l === 'en') return 'EN';
  if (l === 'jpn' || l === 'ja' || l === 'jap' || l === 'jp') return 'JA';
  if (l === 'spa' || l === 'es') return 'ES';
  if (l === 'fre' || l === 'fra' || l === 'fr') return 'FR';
  if (l === 'ger' || l === 'deu' || l === 'de') return 'DE';
  if (l === 'kor' || l === 'ko') return 'KO';
  if (l === 'chi' || l === 'zho' || l === 'zh') return 'ZH';
  if (l === 'ita' || l === 'it') return 'IT';
  if (l === 'por' || l === 'pt') return 'PT';
  if (l === 'rus' || l === 'ru') return 'RU';
  return l.slice(0, 2).toUpperCase();
}

function formatSampleRateKhz(sampleRateHz) {
  const hz = Number(sampleRateHz || 0);
  if (!hz || !Number.isFinite(hz)) return '';
  const khz = hz / 1000;
  return Number.isInteger(khz) ? `${khz}kHz` : `${Number(khz.toFixed(1))}kHz`;
}

async function probeMedia(filePath) {
  const fallback = {
    ok: false, duration: 0, bitrate: 0, size: 0,
    vf: '', vc: '', hdr: '', ac: '', channels: '', audioFormat: '',
    sampleRateHz: 0, sampleRateKhz: '',
    audioLangs: [], subLangs: [], audioTag: '', subTag: '', tags: {}
  };
  try {
    const stat = fs.statSync(filePath);
    fallback.size = stat.size;
  } catch { return fallback; }

  const res = await runExec('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath], { timeout: 12000 });
  if (!res.ok || !res.stdout) return fallback;
  try {
    const data = JSON.parse(res.stdout);
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const fmt = data.format || {};
    const vStream = streams.find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const aStreams = streams.filter(s => s.codec_type === 'audio');
    const sStreams = streams.filter(s => s.codec_type === 'subtitle');

    const vf = vStream ? classifyResolution(vStream.width, vStream.height) : '';
    const vc = vStream ? normalizeVideoCodec(vStream.codec_name) : '';
    let hdr = '';
    if (vStream) {
      const tr = String(vStream.color_transfer || '').toLowerCase();
      const side = JSON.stringify(vStream.side_data_list || []).toLowerCase();
      if (side.includes('dovi') || side.includes('dolby vision')) hdr = 'DV';
      else if (tr === 'smpte2084' || tr === 'arib-std-b67') hdr = 'HDR';
    }
    const primaryA = aStreams[0];
    const ac = primaryA ? normalizeAudioCodec(primaryA) : '';
    const ch = primaryA && primaryA.channels ? (primaryA.channels >= 8 ? '7.1' : primaryA.channels >= 6 ? '5.1' : primaryA.channels === 2 ? '2.0' : String(primaryA.channels)) : '';
    const audioFormat = primaryA ? normalizeAudioFormat(primaryA) : '';
    const sampleRateHz = primaryA ? Number(primaryA.sample_rate || 0) : 0;
    const sampleRateKhz = formatSampleRateKhz(sampleRateHz);

    const audioLangs = [...new Set(aStreams.map(s => normalizeLang(s.tags && s.tags.language)).filter(Boolean))];
    const subLangs = [...new Set(sStreams.map(s => normalizeLang(s.tags && s.tags.language)).filter(Boolean))];

    let audioTag = '';
    if (audioLangs.includes('EN') && audioLangs.includes('JA')) audioTag = ' [Dual Audio] [EN/JA]';
    else if (audioLangs.includes('EN') && aStreams.length === 1) audioTag = ' [Dub]';
    else if (audioLangs.includes('JA') && subLangs.includes('EN')) audioTag = ' [Sub]';
    const subTag = subLangs.includes('EN') ? ' [EN Sub]' : '';

    return {
      ok: true,
      duration: Number(fmt.duration || 0),
      bitrate: Number(fmt.bit_rate || 0),
      size: Number(fmt.size || fallback.size),
      vf, vc, hdr, ac, channels: ch, audioFormat,
      sampleRateHz, sampleRateKhz,
      audioLangs, subLangs, audioTag, subTag,
      tags: fmt.tags || {}
    };
  } catch {
    return fallback;
  }
}

const FRAME_MAX_LONG_SIDE = 640;
const COVER_MAX_LONG_SIDE = 768;

function longSideScaleFilter(maxLongSide = FRAME_MAX_LONG_SIDE) {
  const n = Math.max(64, Math.floor(Number(maxLongSide) || FRAME_MAX_LONG_SIDE));
  return `scale='if(gt(iw,ih),min(${n},iw),-2)':'if(gt(iw,ih),-2,min(${n},ih))'`;
}

function buildFrameExtractArgs(filePath, sec, outPath, maxLongSide = FRAME_MAX_LONG_SIDE) {
  return ['-y', '-ss', String(Math.max(0, Math.floor(sec))), '-i', filePath, '-frames:v', '1',
    '-vf', longSideScaleFilter(maxLongSide), '-q:v', '5', outPath];
}

async function downscaleImageBuffer(buf, maxLongSide = COVER_MAX_LONG_SIDE) {
  if (!buf || !buf.length) return null;
  return new Promise((resolve) => {
    const child = execFile('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
      '-vf', longSideScaleFilter(maxLongSide), '-frames:v', '1', '-q:v', '4',
      '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'
    ], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 15000 }, (err, stdout) => {
      resolve(!err && stdout && stdout.length ? stdout : null);
    });
    if (child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(buf);
    }
  });
}

async function extractVideoFrames(filePath, timestampsSec = [60], { maxLongSide = FRAME_MAX_LONG_SIDE } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-frames-'));
  const frames = [];
  try {
    const list = Array.isArray(timestampsSec) ? timestampsSec : [60];
    for (let i = 0; i < list.length; i++) {
      const outPath = path.join(tmpDir, `frame-${i}.jpg`);
      const sec = Math.max(0, Math.floor(list[i]));
      const res = await runExec('ffmpeg', buildFrameExtractArgs(filePath, sec, outPath, maxLongSide), { timeout: 15000 });
      if (res.ok && fs.existsSync(outPath)) {
        frames.push(fs.readFileSync(outPath).toString('base64'));
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return frames;
}

async function extractAudioWindow(filePath, startSec = 60, durationSec = 25) {
  const tmpFile = path.join(os.tmpdir(), `ms-audio-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);
  try {
    const res = await runExec('ffmpeg', [
      '-y', '-ss', String(Math.max(0, Math.floor(startSec))), '-t', String(durationSec),
      '-i', filePath, '-ac', '1', '-ar', '16000', '-f', 'wav', tmpFile
    ], { timeout: 25000 });
    if (res.ok && fs.existsSync(tmpFile)) {
      return fs.readFileSync(tmpFile);
    }
    return null;
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

async function runFpcalc(filePath) {
  const res = await runExec('fpcalc', ['-json', filePath], { timeout: 20000 });
  if (!res.ok || !res.stdout) return null;
  try {
    const parsed = JSON.parse(res.stdout);
    if (parsed.fingerprint && parsed.duration) {
      return { duration: Math.round(parsed.duration), fingerprint: parsed.fingerprint };
    }
  } catch {}
  return null;
}

async function writeAudioTags(filePath, tags = {}) {
  const ext = path.extname(filePath);
  const tmpOut = filePath + '.ms-tagtmp' + ext;
  const args = ['-y', '-i', filePath, '-c', 'copy'];
  for (const [k, v] of Object.entries(tags)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      args.push('-metadata', `${k}=${String(v).trim()}`);
    }
  }
  args.push(tmpOut);
  const res = await runExec('ffmpeg', args, { timeout: 30000 });
  if (res.ok && fs.existsSync(tmpOut)) {
    fs.renameSync(tmpOut, filePath);
    return true;
  }
  try { fs.unlinkSync(tmpOut); } catch {}
  return false;
}

module.exports = {
  runExec,
  probeMedia,
  extractVideoFrames,
  buildFrameExtractArgs,
  longSideScaleFilter,
  downscaleImageBuffer,
  FRAME_MAX_LONG_SIDE,
  COVER_MAX_LONG_SIDE,
  extractAudioWindow,
  runFpcalc,
  writeAudioTags,
  classifyResolution,
  normalizeVideoCodec,
  normalizeAudioCodec,
  normalizeAudioFormat,
  normalizeHdr,
  normalizeLang,
  formatSampleRateKhz
};
