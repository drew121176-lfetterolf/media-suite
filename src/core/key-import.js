'use strict';
const fs = require('fs');
const path = require('path');
const S = require('./settings-secrets');

// [file name, settings path, form element, label, aliases, type]
const FIELDS = [
  ['TMDB_API_KEY', 'apiKeys.tmdb', 'setKeyTmdb', 'TMDB API Key', ['TMDB_KEY', 'TMDB_TOKEN', 'TMDB_API_TOKEN']],
  ['TVDB_API_KEY', 'apiKeys.tvdb', 'setKeyTvdb', 'TVDB API Key', ['TVDB_KEY', 'THETVDB_API_KEY']],
  ['ACOUSTID_API_KEY', 'apiKeys.acoustid', 'setKeyAcoustid', 'AcoustID API Key', ['ACOUSTID_KEY', 'ACOUSTID_CLIENT']],
  ['COMICVINE_API_KEY', 'apiKeys.comicvine', 'setKeyComicvine', 'Comic Vine API Key', ['COMICVINE_KEY', 'COMIC_VINE_API_KEY', 'COMIC_VINE_KEY']],
  ['METRON_USERNAME', 'metronUser', 'setMetronUser', 'Metron Username', ['METRON_USER', 'METRON_EMAIL'], 'text'],
  ['METRON_PASSWORD', 'metronPassword', 'setMetronPass', 'Metron Password', ['METRON_PASS']],
  ['PLEX_URL', 'plex.url', 'setPlexUrl', 'Plex URL', ['PLEX_SERVER_URL', 'PLEX_HOST'], 'url'],
  ['PLEX_TOKEN', 'plex.token', 'setPlexToken', 'Plex Token', ['PLEX_API_KEY', 'X_PLEX_TOKEN']],
  ['OLLAMA_URL', 'ollamaUrl', 'setOllamaUrl', 'Ollama URL', ['OLLAMA_HOST'], 'url'],
  ['OLLAMA_MODEL', 'ollamaModel', 'setOllamaModel', 'Ollama Vision Model', ['OLLAMA_VISION_MODEL'], 'text'],
  ['OLLAMA_NUM_CTX', 'ollamaNumCtx', 'setOllamaNumCtx', 'Ollama Context Size', ['OLLAMA_CONTEXT_SIZE'], 'text'],
  ['WHISPER_URL', 'whisperUrl', 'setWhisperUrl', 'Whisper URL', ['WHISPER_ASR_URL', 'WHISPER_HOST'], 'url'],
  ['SONARR_URL', 'arr.sonarr.url', 'setSonarrUrl', 'Sonarr URL', ['SONARR_HOST'], 'url'],
  ['SONARR_API_KEY', 'arr.sonarr.apiKey', 'setSonarrKey', 'Sonarr API Key', ['SONARR_KEY', 'SONARR_TOKEN']],
  ['RADARR_URL', 'arr.radarr.url', 'setRadarrUrl', 'Radarr URL', ['RADARR_HOST'], 'url'],
  ['RADARR_API_KEY', 'arr.radarr.apiKey', 'setRadarrKey', 'Radarr API Key', ['RADARR_KEY', 'RADARR_TOKEN']],
  ['LIDARR_URL', 'arr.lidarr.url', 'setLidarrUrl', 'Lidarr URL', ['LIDARR_HOST'], 'url'],
  ['LIDARR_API_KEY', 'arr.lidarr.apiKey', 'setLidarrKey', 'Lidarr API Key', ['LIDARR_KEY', 'LIDARR_TOKEN']],
  ['PROWLARR_URL', 'arr.prowlarr.url', 'setProwlarrUrl', 'Prowlarr URL', ['PROWLARR_HOST'], 'url'],
  ['PROWLARR_API_KEY', 'arr.prowlarr.apiKey', 'setProwlarrKey', 'Prowlarr API Key', ['PROWLARR_KEY', 'PROWLARR_TOKEN']],
  ['DELUGE_URL', 'deluge.url', 'setDelugeUrl', 'Deluge URL', ['DELUGE_HOST', 'DELUGEVPN_URL'], 'url'],
  ['DELUGE_PASSWORD', 'deluge.password', 'setDelugePass', 'Deluge Password', ['DELUGE_PASS', 'DELUGE_WEB_PASSWORD', 'DELUGEVPN_PASSWORD']],
  ['GRAYVEN_FALLBACK', 'grayvenFallback', 'setGrayvenFallback', 'Grayven Online GCD Fallback', ['GRAYVEN_ENABLED', 'GRAYVEN'], 'boolean']
];

const normalize = name => name.trim().toUpperCase().replace(/[\s.\-]+/g, '_');
const lookup = new Map();
for (const f of FIELDS) for (const name of [f[0], ...f[4]]) lookup.set(normalize(name), f);

function parse(text) {
  const patch = {};
  const items = [];
  const warnings = [];
  const errors = [];
  const seen = new Map();
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  lines.forEach((raw, index) => {
    const line = raw.trim();
    const n = index + 1;
    if (!line || line.startsWith('#')) return;
    const eq = line.indexOf('=');
    const rawName = eq < 0 ? '' : line.slice(0, eq).trim().replace(/^export\s+/i, '');
    if (eq < 0 || !rawName) {
      warnings.push('Line ' + n + ' is not in NAME=value format and will be skipped.');
      return;
    }
    const value = line.slice(eq + 1).trim();
    const f = lookup.get(normalize(rawName));
    if (!f) {
      // Do not echo arbitrary content from a malformed line.
      const shown = /^[A-Za-z0-9_. \-]{1,80}$/.test(rawName) ? rawName : 'unrecognized text';
      warnings.push('Line ' + n + ': unknown name ' + shown + ' will be skipped.');
      return;
    }
    const [name, field, id, label, , type = 'secret'] = f;
    if (!value) {
      warnings.push('Line ' + n + ': ' + name + ' is blank; the current saved value will be kept.');
      return;
    }
    let parsedValue = value;
    if (type === 'secret' && !S.usable(value)) errors.push('Line ' + n + ': ' + name + ' looks like a masked placeholder; enter the full value.');
    if (type === 'url') {
      try {
        const u = new URL(value);
        if (!['http:', 'https:'].includes(u.protocol)) throw new Error('protocol');
      } catch { errors.push('Line ' + n + ': ' + name + ' must be an http:// or https:// address.'); }
    }
    if (type === 'boolean') {
      const v = value.toLowerCase();
      if (['true', 'yes', 'on', '1'].includes(v)) parsedValue = true;
      else if (['false', 'no', 'off', '0'].includes(v)) parsedValue = false;
      else errors.push('Line ' + n + ': ' + name + ' must be true or false.');
    }
    if (name === 'OLLAMA_NUM_CTX' && !/^\d+$/.test(value)) errors.push('Line ' + n + ': OLLAMA_NUM_CTX must be a whole number.');
    if (seen.has(name)) {
      const previous = seen.get(name);
      if (previous.value === parsedValue) warnings.push('Line ' + n + ': duplicate ' + name + ' has the same value and will be imported once.');
      else errors.push('Lines ' + previous.line + ' and ' + n + ' contain different values for ' + name + '. Fix the file and try again.');
      return;
    }
    const item = { name, field, id, label, line: n, secret: type === 'secret', value: parsedValue };
    seen.set(name, item);
    items.push(item);
    S.setAt(patch, field.split('.'), parsedValue);
  });
  return { patch, items, warnings, errors };
}

function preview(parsed) {
  return {
    ok: true,
    items: parsed.items.map(i => ({
      name: i.name, field: i.field, id: i.id, label: i.label, line: i.line,
      secret: i.secret, value: i.secret ? '••••••••' : String(i.value)
    })),
    warnings: parsed.warnings,
    errors: parsed.errors
  };
}

function template() {
  return fs.readFileSync(path.join(__dirname, '..', '..', 'media-suite-keys.txt'), 'utf8');
}

module.exports = { FIELDS, parse, preview, template };
