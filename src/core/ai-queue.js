'use strict';

class GpuQueue {
  constructor() {
    this._tail = Promise.resolve();
    this._active = null; // { kind: 'ollama'|'whisper', label: string, startedAt: number }
    this._pending = 0;
  }

  status(settings, nowDate = new Date()) {
    const qh = isQuietHours(settings, nowDate);
    return {
      state: this._active ? this._active.kind : (qh ? 'quiet-hours' : 'idle'),
      activeJob: this._active ? this._active.label : null,
      pending: this._pending,
      quietHoursActive: qh
    };
  }

  enqueue(kind, label, fn) {
    this._pending++;
    const run = async () => {
      this._pending--;
      this._active = { kind, label, startedAt: Date.now() };
      try {
        return await fn();
      } finally {
        this._active = null;
      }
    };
    const next = this._tail.then(run, run);
    this._tail = next.catch(() => {});
    return next;
  }
}

function isQuietHours(settings, nowDate = new Date()) {
  const q = settings && settings.quietHours;
  if (!q || !q.enabled) return false;
  const h = nowDate.getHours();
  const start = Number(q.startHour ?? 18);
  const end = Number(q.endHour ?? 23);
  if (start === end) return false;
  if (start < end) return h >= start && h < end;
  return h >= start || h < end;
}

async function checkPlexTranscoding(settings, fetchFn = fetch) {
  const plex = settings && settings.plex;
  if (!plex || !plex.vramGuard || !plex.url || !plex.token) return { busy: false, transcodes: 0 };
  try {
    const url = plex.url.replace(/\/+$/, '') + '/status/sessions?X-Plex-Token=' + encodeURIComponent(plex.token);
    const res = await fetchFn(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { busy: false, transcodes: 0 };
    const data = await res.json();
    const sessions = (data && data.MediaContainer && data.MediaContainer.Metadata) || [];
    const transcodes = sessions.filter(s => s.TranscodeSession).length;
    return { busy: transcodes > 0, transcodes };
  } catch {
    return { busy: false, transcodes: 0 };
  }
}

async function checkConnectivity(settings, fetchFn = fetch) {
  const out = {
    ollama: { ok: false, url: settings.ollamaUrl || '', model: settings.ollamaModel || 'qwen2.5vl:3b', models: [] },
    whisper: { ok: false, url: settings.whisperUrl || '' }
  };
  await Promise.all([
    (async () => {
      if (!settings.ollamaUrl) return;
      try {
        const res = await fetchFn(settings.ollamaUrl.replace(/\/+$/, '') + '/api/tags', { signal: AbortSignal.timeout(2500) });
        if (res.ok) {
          const data = await res.json();
          out.ollama.ok = true;
          out.ollama.models = Array.isArray(data.models) ? data.models.map(m => m.name) : [];
        }
      } catch {}
    })(),
    (async () => {
      if (!settings.whisperUrl) return;
      try {
        const res = await fetchFn(settings.whisperUrl.replace(/\/+$/, '') + '/docs', { signal: AbortSignal.timeout(2500) });
        out.whisper.ok = res.ok;
      } catch {}
    })()
  ]);
  return out;
}

// Read a non-2xx response body and pull out the service's own error text (trimmed).
async function readErrorDetail(res, maxLen = 200) {
  let text = '';
  try {
    text = typeof res.text === 'function' ? await res.text() : '';
  } catch {
    text = '';
  }
  let detail = String(text || '');
  try {
    const j = JSON.parse(detail);
    if (j && typeof j === 'object') {
      const e = j.error ?? j.detail ?? j.message;
      if (typeof e === 'string') detail = e;
      else if (e && typeof e.message === 'string') detail = e.message;
      else if (e !== undefined) detail = JSON.stringify(e);
    }
  } catch {}
  detail = detail.replace(/\s+/g, ' ').trim();
  return detail.length > maxLen ? detail.slice(0, maxLen - 1) + '…' : detail;
}

async function httpError(service, res) {
  const detail = await readErrorDetail(res);
  return new Error(service + ' HTTP ' + res.status + (detail ? ': ' + detail : ''));
}

// Optional context window override. Empty / invalid = don't send (Ollama uses its own default).
function resolveNumCtx(settings) {
  const raw = settings && settings.ollamaNumCtx;
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const n = Number(String(raw).trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

const MAX_OLLAMA_IMAGES = 2;

class AiClient {
  constructor(gpuQueue, fetchFn = fetch) {
    this.queue = gpuQueue || new GpuQueue();
    this.fetch = fetchFn;
  }

  async guardGpu(settings, bypassQuietHours = false) {
    if (!bypassQuietHours && isQuietHours(settings)) {
      throw new Error('Paused by Plex Quiet-Hours schedule');
    }
    const plex = await checkPlexTranscoding(settings, this.fetch);
    if (plex.busy) {
      throw new Error(`Paused by Plex VRAM Safeguard (${plex.transcodes} active transcode${plex.transcodes === 1 ? '' : 's'})`);
    }
  }

  async callOllama(settings, { prompt, images = [], system = '', label = 'Ollama Vision', bypassQuietHours = false }) {
    if (!settings.ollamaUrl) throw new Error('Ollama URL not configured');
    await this.guardGpu(settings, bypassQuietHours);
    return this.queue.enqueue('ollama', label, async () => {
      const url = settings.ollamaUrl.replace(/\/+$/, '') + '/api/generate';
      const body = {
        model: settings.ollamaModel || 'qwen2.5vl:3b',
        prompt,
        stream: false,
        keep_alive: 0
      };
      if (system) body.system = system;
      const imgs = (images || []).filter(Boolean).slice(0, MAX_OLLAMA_IMAGES);
      if (imgs.length) body.images = imgs;
      const numCtx = resolveNumCtx(settings);
      if (numCtx) body.options = { ...(body.options || {}), num_ctx: numCtx };
      const res = await this.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000)
      });
      if (!res.ok) throw await httpError('Ollama', res);
      const data = await res.json();
      return String(data.response || '').trim();
    });
  }

  async callWhisper(settings, audioBuffer, { filename = 'sample.wav', language = '', label = 'Whisper ASR', bypassQuietHours = false } = {}) {
    if (!settings.whisperUrl) throw new Error('Whisper URL not configured');
    await this.guardGpu(settings, bypassQuietHours);
    return this.queue.enqueue('whisper', label, async () => {
      const base = settings.whisperUrl.replace(/\/+$/, '');
      const qs = new URLSearchParams({ encode: 'true', task: 'transcribe', output: 'json' });
      if (language) qs.set('language', language);
      const form = new FormData();
      form.append('audio_file', new Blob([audioBuffer], { type: 'audio/wav' }), filename);
      const res = await this.fetch(`${base}/asr?${qs.toString()}`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(90000)
      });
      if (!res.ok) throw await httpError('Whisper', res);
      const text = await res.text();
      try {
        const json = JSON.parse(text);
        return String(json.text || '').trim();
      } catch {
        return text.trim();
      }
    });
  }

  async disambiguateTop5(settings, { tab, filename, clues = {}, transcript = '', images = [], candidates = [] }) {
    if (!candidates.length) return { pickedIndex: -1, reason: 'No database candidates found.', usedOllama: false };
    const top5 = candidates.slice(0, 5);
    const listText = top5.map((c, idx) => `[${idx}] ${c.label || c.title || c.series || 'Unknown'} (${c.year || c.date || '?'}) — ${c.subtitle || c.publisher || c.artist || ''}`).join('\n');
    const prompt = [
      `You are a media identification assistant for the ${tab} library.`,
      `Filename: ${filename}`,
      clues && Object.keys(clues).length ? `Clues: ${JSON.stringify(clues)}` : '',
      transcript ? `Audio transcript excerpt: "${transcript.slice(0, 400)}"` : '',
      'Candidates:',
      listText,
      'Return strict JSON only: {"pickedIndex": 0, "reason": "short plain-English explanation"}'
    ].filter(Boolean).join('\n');

    try {
      const raw = await this.callOllama(settings, { prompt, images, label: `Disambiguate ${filename}` });
      const m = raw.match(/\{[\s\S]*\}/);
      if (m) {
        const parsed = JSON.parse(m[0]);
        const idx = Number(parsed.pickedIndex);
        if (Number.isInteger(idx) && idx >= 0 && idx < top5.length) {
          return {
            pickedIndex: idx,
            reason: String(parsed.reason || 'Matched by Ollama analysis').slice(0, 220),
            usedOllama: true
          };
        }
      }
    } catch (err) {
      return {
        pickedIndex: 0,
        reason: `Top database score (${top5[0].score || 85}%); Ollama skipped: ${err.message}`,
        usedOllama: false
      };
    }
    return {
      pickedIndex: 0,
      reason: 'Highest database match score',
      usedOllama: false
    };
  }
}

module.exports = { GpuQueue, AiClient, isQuietHours, checkPlexTranscoding, checkConnectivity, readErrorDetail, resolveNumCtx, MAX_OLLAMA_IMAGES };
