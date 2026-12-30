'use strict';
const path = require('path');

const DEFAULT_PATH_MAPPINGS = [
  { from: '/data2', to: '/media/Video Editing/Needs To Be Edited', label: 'Deluge Completed (/data2)' },
  { from: '/data', to: '/mnt/user/DelugeVPN', label: 'Deluge Active (/data)' },
  { from: '/mnt/user', to: '/media', label: 'Unraid Host Share (/mnt/user -> /media)' }
];

function normalizePath(p) {
  if (!p) return '';
  let s = String(p).trim().replace(/\\/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s;
}

function normalizeMappings(mappings) {
  const list = Array.isArray(mappings) && mappings.length ? mappings : DEFAULT_PATH_MAPPINGS;
  return list
    .filter(m => m && String(m.from || '').trim() && String(m.to || '').trim())
    .map(m => ({
      from: normalizePath(m.from),
      to: normalizePath(m.to),
      label: String(m.label || '').trim()
    }))
    .sort((a, b) => b.from.length - a.from.length);
}

/**
 * Map a remote path (e.g. from Deluge or host) into the local/container path.
 * Applies longest-prefix-first matching. If the mapped result starts with /mnt/user
 * and there is a /mnt/user -> /media mapping, resolves to container path when toContainer=true.
 */
function mapPath(remotePath, mappings, opts = {}) {
  const norm = normalizePath(remotePath);
  if (!norm) return '';
  const list = normalizeMappings(mappings);
  let result = norm;
  for (const m of list) {
    if (result === m.from || result.startsWith(m.from + '/')) {
      result = m.to + result.slice(m.from.length);
      break;
    }
  }
  if (opts.toContainer && result !== norm) {
    const hostMap = list.find(m => m.from === '/mnt/user');
    if (hostMap && (result === hostMap.from || result.startsWith(hostMap.from + '/'))) {
      result = hostMap.to + result.slice(hostMap.from.length);
    }
  }
  return normalizePath(result);
}

function reverseMapPath(localPath, mappings) {
  const norm = normalizePath(localPath);
  if (!norm) return '';
  const list = normalizeMappings(mappings).sort((a, b) => b.to.length - a.to.length);
  for (const m of list) {
    if (norm === m.to || norm.startsWith(m.to + '/')) {
      return normalizePath(m.from + norm.slice(m.to.length));
    }
  }
  return norm;
}

module.exports = {
  DEFAULT_PATH_MAPPINGS,
  normalizePath,
  normalizeMappings,
  mapPath,
  reverseMapPath
};
