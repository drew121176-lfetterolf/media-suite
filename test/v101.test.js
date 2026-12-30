const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DEFAULT_SETTINGS } = require('../src/core/config');
const { GpuQueue, AiClient } = require('../src/core/ai-queue');
const { parseTvFilename } = require('../src/tabs/tv');
const { parseAnimeFilename } = require('../src/tabs/anime');
function makeTempDir(prefix = 'ms-test-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

// ---------- v1.0.1 tests ----------
const { buildFrameExtractArgs, downscaleImageBuffer, extractVideoFrames } = require('../src/core/media-probe');
const { splitSeasonMarker } = require('../src/core/season-marker');
const { resolveNumCtx } = require('../src/core/ai-queue');
const { execFileSync } = require('child_process');

function jpegSize(buf) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', 'pipe:0'], { input: buf }).toString().trim();
  const [w, h] = out.split(',').map(Number);
  return { w, h };
}

test('v1.0.1: video frames for Ollama are scaled so the longest side is <= 640 px', async () => {
  const args = buildFrameExtractArgs('/media/Anime/ep.mkv', 42, '/tmp/frame-0.jpg');
  const vf = args[args.indexOf('-vf') + 1];
  assert.match(vf, /min\(640,iw\)/);
  assert.match(vf, /min\(640,ih\)/);
  assert.equal(args[args.indexOf('-frames:v') + 1], '1');

  // GitHub-hosted runners have no ffmpeg; the container image does. Always check the
  // ffmpeg arguments above, and verify real output sizes wherever ffmpeg is installed.
  let haveFfmpeg = true;
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { haveFfmpeg = false; }
  if (!haveFfmpeg) return;

  const dir = makeTempDir('ms-frames-test-');
  try {
    for (const [size, expect] of [['1920x1080', [640, 360]], ['1080x1920', [360, 640]], ['480x320', [480, 320]]]) {
      const src = path.join(dir, 'src-' + size + '.mp4');
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=' + size + ':rate=2:duration=3', '-pix_fmt', 'yuv420p', src]);
      const frames = await extractVideoFrames(src, [1]);
      assert.equal(frames.length, 1, 'frame extracted for ' + size);
      const { w, h } = jpegSize(Buffer.from(frames[0], 'base64'));
      assert.deepEqual([w, h], expect, 'scaled size for ' + size);
      assert.ok(Math.max(w, h) <= 640);
    }
    // Comic cover: longest side <= 768
    const cover = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1400x2100', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1']);
    const small = await downscaleImageBuffer(cover, 768);
    assert.ok(small && small.length);
    const cs = jpegSize(small);
    assert.equal(Math.max(cs.w, cs.h), 768);
    assert.equal(await downscaleImageBuffer(Buffer.from('not an image')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.0.1: Ollama and Whisper errors include the response body reason; images capped at 2; num_ctx optional', async () => {
  const payloads = [];
  let mode = 'ollama400';
  const mockFetch = async (url, init = {}) => {
    if (String(url).includes('/api/generate')) {
      payloads.push(JSON.parse(init.body));
      if (mode === 'ollama400') {
        return { ok: false, status: 400, text: async () => JSON.stringify({ error: 'request (5230 tokens) exceeds the available context size (4096 tokens)' }) };
      }
      return { ok: true, status: 200, json: async () => ({ response: 'ok' }) };
    }
    if (String(url).includes('/asr')) {
      return { ok: false, status: 500, text: async () => 'CUDA failed with error out of memory' };
    }
    return { ok: false, status: 404, text: async () => '' };
  };
  const ai = new AiClient(new GpuQueue(), mockFetch);
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.plex.vramGuard = false;

  await assert.rejects(
    () => ai.callOllama(settings, { prompt: 'p', images: ['a', 'b', 'c'] }),
    /Ollama HTTP 400: request \(5230 tokens\) exceeds the available context size \(4096 tokens\)/
  );
  assert.equal(payloads[0].images.length, 2, 'never send more than 2 images');
  assert.equal('options' in payloads[0], false, 'num_ctx not sent when unset');
  assert.equal(payloads[0].keep_alive, 0);

  await assert.rejects(
    () => ai.callWhisper(settings, Buffer.from('RIFF'), { filename: 'a.wav' }),
    /Whisper HTTP 500: CUDA failed with error out of memory/
  );

  mode = 'ok';
  const withCtx = { ...settings, ollamaNumCtx: '8192' };
  await ai.callOllama(withCtx, { prompt: 'p' });
  assert.deepEqual(payloads[1].options, { num_ctx: 8192 });
  assert.equal(payloads[1].keep_alive, 0);

  assert.equal(resolveNumCtx({ ollamaNumCtx: '' }), null);
  assert.equal(resolveNumCtx({}), null);
  assert.equal(resolveNumCtx({ ollamaNumCtx: 'abc' }), null);
  assert.equal(resolveNumCtx({ ollamaNumCtx: '4096' }), 4096);
  assert.equal(DEFAULT_SETTINGS.ollamaNumCtx, '');

  // Long error bodies are trimmed to about 200 chars
  const longErr = new AiClient(new GpuQueue(), async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: 'x'.repeat(500) }) }));
  await assert.rejects(() => longErr.callOllama(settings, { prompt: 'p' }), (err) => {
    assert.match(err.message, /^Ollama HTTP 400: x+/);
    assert.ok(err.message.length <= 'Ollama HTTP 400: '.length + 200);
    return true;
  });

  // Deep Sample surfaces the reason in its fallback text
  mode = 'ollama400';
  const d2 = await ai.disambiguateTop5(settings, { tab: 'anime', filename: 'f.mkv', candidates: [{ label: 'A' }, { label: 'B' }] });
  assert.match(d2.reason, /Ollama skipped: Ollama HTTP 400: request \(5230 tokens\)/);
});

test('v1.0.1: anime/TV season markers are stripped from the title and set the season', () => {
  const hime = parseAnimeFilename('/media/Anime/Hime-sama Goumon no Jikan desu 2nd Season - 09.mkv');
  assert.equal(hime.series, 'Hime-sama Goumon no Jikan desu');
  assert.equal(hime.season, 2);
  assert.equal(hime.episode, 9);
  assert.equal(hime.absoluteEpisode, null);

  const cases = [
    ['Attack on Titan Season 3 - 05.mkv', 'Attack on Titan', 3, 5],
    ['Some Show S2 - 04.mkv', 'Some Show', 2, 4],
    ['Some Show The Second Season - 04.mkv', 'Some Show', 2, 4],
    ['Some Show Second Season - 01.mkv', 'Some Show', 2, 1],
    ['Overlord III - 02.mkv', 'Overlord', 3, 2],
    ['Mushoku Tensei 第2期 - 03.mkv', 'Mushoku Tensei', 2, 3],
    ['[SubsPlease] Hime-sama Goumon no Jikan desu 2nd Season - 09 (1080p) [ABCD1234].mkv', 'Hime-sama Goumon no Jikan desu', 2, 9],
    ['Hime-sama.Goumon.no.Jikan.desu.2nd.Season.-.09.mkv', 'Hime-sama Goumon no Jikan desu', 2, 9],
    ['Show 3rd Season S03E07.mkv', 'Show', 3, 7],
    // Part / Cour = same season, just stripped from the title
    ['Show Part 2 - 04.mkv', 'Show', 1, 4],
    ['Show 2nd Cour - 04.mkv', 'Show', 1, 4],
    ['Show 2nd Season Part 2 - 04.mkv', 'Show', 2, 4]
  ];
  for (const [f, series, season, episode] of cases) {
    const a = parseAnimeFilename('/media/Anime/' + f);
    assert.equal(a.series, series, 'anime series for ' + f);
    assert.equal(a.season, season, 'anime season for ' + f);
    assert.equal(a.episode, episode, 'anime episode for ' + f);
  }

  // Absolute numbering without a season marker is unchanged
  const abs = parseAnimeFilename('/media/[SubsPlease] Jujutsu Kaisen - 45 (1080p) [Dual Audio] [A1B2C3D4].mkv');
  assert.equal(abs.series, 'Jujutsu Kaisen');
  assert.equal(abs.season, 2);
  assert.equal(abs.episode, 21);
  assert.equal(abs.absoluteEpisode, 45);

  // Explicit SxxExx season wins over a conflicting title marker, but the title is still cleaned
  const conflict = parseAnimeFilename('/media/Show 2nd Season S01E03.mkv');
  assert.equal(conflict.series, 'Show');
  assert.equal(conflict.season, 1);

  // TV
  const tvHime = parseTvFilename('/media/TV/Hime-sama Goumon no Jikan desu 2nd Season - 09.mkv');
  assert.equal(tvHime.series, 'Hime-sama Goumon no Jikan desu');
  assert.equal(tvHime.season, 2);
  assert.equal(tvHime.episode, 9);
  const tv2 = parseTvFilename('/media/TV/Some.Show.Season.2.S02E03.mkv');
  assert.equal(tv2.series, 'Some Show');
  assert.equal(tv2.season, 2);
  const tvPlain = parseTvFilename('/media/Breaking.Bad.S01E01-E02.Pilot.1080p.mkv');
  assert.equal(tvPlain.series, 'Breaking Bad');
  assert.equal(tvPlain.season, 1);

  assert.deepEqual(splitSeasonMarker('Mob Psycho 100'), { series: 'Mob Psycho 100', season: null, marker: '' });
});

test('v1.0.3: version labels report 1.0.3', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.3');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /v1\.0\.3/);
  assert.match(html, /id="setOllamaNumCtx"/);
});
