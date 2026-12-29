'use strict';
const fs = require('fs');
const path = require('path');

class PathError extends Error { constructor(msg, status = 403) { super(msg); this.status = status; } }

const inside = (root, p) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// Resolve a user-supplied path and make sure it stays inside root (symlinks included).
function resolveInside(root, target) {
  const raw = String(target || root);
  if (raw.includes('\0') || raw.split(/[\\/]/).includes('..')) throw new PathError('Path traversal is not allowed.');
  const base = path.resolve(root);
  const p = path.resolve(base, raw);
  if (!inside(base, p)) throw new PathError('Only locations inside ' + base + ' are allowed.');
  if (fs.existsSync(p) && !inside(fs.realpathSync(base), fs.realpathSync(p))) throw new PathError('That link points outside ' + base + '.');
  return p;
}

function createFolder(root, parent, name) {
  const dir = resolveInside(root, parent);
  const n = String(name || '').trim();
  if (!n || n === '.' || n === '..' || n.startsWith('.') || /[\\/\0<>:"|?*]/.test(n) || n.length > 200) throw new PathError('Invalid folder name.', 400);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new PathError('Parent folder not found.', 404);
  const dest = resolveInside(root, path.join(dir, n));
  if (fs.existsSync(dest)) throw new PathError('A folder with that name already exists.', 409);
  fs.mkdirSync(dest);
  return dest;
}

module.exports = { resolveInside, createFolder, PathError };
