'use strict';
const path = require('path');

const STAGING = /^(?:_Movie|_TV|_Music|_Comics)$/;

function normalizeSeparators(value) {
  return String(value).replace(/\\/g, '/');
}

function hasPrefix(p, prefix) {
  return p === prefix || p.startsWith(prefix + '/');
}

// Destinations use Linux separators. Relative paths are relative to the media mount,
// never to the container's working directory.
function normalizeDestinationPath(value, mediaRoot) {
  if (value === undefined || value === null || value === '') return value;
  const root = normalizeSeparators(mediaRoot || process.env.MEDIA_ROOT || '/media').replace(/\/+$/, '') || '/';
  let p = normalizeSeparators(value).trim();
  if (!p) return value;

  // Windows mapped drive or UNC path to the Unraid user shares.
  p = p.replace(/^[A-Za-z]:\/(?:mnt\/)?user(?=\/|$)/i, '/media');
  p = p.replace(/^\/\/[^/]+\/user(?=\/|$)/i, '/media');
  p = p.replace(/\/{2,}/g, '/');

  if (STAGING.test(p)) p = 'Video Editing/Needs To Be Edited/' + p;

  let relative = null;
  if (hasPrefix(p, '/mnt/user')) relative = p.slice('/mnt/user'.length);
  else if (root !== '/media' && hasPrefix(p, '/media') && !hasPrefix(p, root)) relative = p.slice('/media'.length);
  else if (!p.startsWith('/')) relative = p.replace(/^(?:\.\/)+/, '');

  if (relative !== null) {
    relative = relative.replace(/^\/+/, '');
    p = relative ? root.replace(/\/$/, '') + '/' + relative : root;
  }
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p.split('/').includes('..') ? p : path.posix.normalize(p);
}

module.exports = { normalizeSeparators, normalizeDestinationPath };
