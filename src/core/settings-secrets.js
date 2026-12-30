'use strict';

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const hasValue = v => typeof v === 'string' ? v.trim() !== '' : v !== undefined && v !== null && v !== '';

function bad(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function isSecretKey(k, parentPath = []) {
  if (parentPath.length === 1 && parentPath[0] === 'apiKeys') return true;
  const full = [...parentPath, k].join('.');
  if (['metronUser', 'metronPassword', 'plex.token', 'deluge.password'].includes(full)) return true;
  return /(?:api[_-]?key|password|passwd|secret|token|access[_-]?key|private[_-]?key)$/i.test(k);
}

function isMasked(v) {
  if (typeof v !== 'string') return false;
  const s = v.trim();
  if (!s) return false;
  const maskChars = ['*', '•', '●', '∙', '▪', '·'];
  if ([...s].every(ch => maskChars.includes(ch))) return true;
  if (s.length >= 4 && [...s.toLowerCase()].every(ch => ch === 'x')) return true;
  const plain = [...s.toLowerCase()].filter(ch => !'[]()<>{}_'.includes(ch)).join('');
  if (['redacted', 'masked'].includes(plain)) return true;
  if (['hidden', 'unchanged', 'saved'].includes(plain) && plain !== s.toLowerCase()) return true;
  if (['***', '•••', '●●●'].some(m => s.includes(m))) {
    // Partial masks such as abcd**** or ****wxyz.
    const runs = s.split('').filter(ch => ch === '*' || ch === '•' || ch === '●').length;
    if (runs >= 3 && s.length - runs <= 12) return true;
  }
  return false;
}

function usable(v) {
  return typeof v === 'string' && v.trim() !== '' && !isMasked(v);
}

function collectSecrets(settings, p = [], out = new Map()) {
  if (!isObject(settings)) return out;
  for (const [k, v] of Object.entries(settings)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const here = [...p, k];
    if (p.length === 0 && k === 'clearedCredentials') continue;
    if (isObject(v)) collectSecrets(v, here, out);
    else if (isSecretKey(k, p)) out.set(here.join('.'), { path: here, value: v });
  }
  return out;
}

function getAt(o, p) {
  return p.reduce((a, k) => (isObject(a) && own(a, k) ? a[k] : undefined), o);
}

function setAt(o, p, value) {
  let cur = o;
  for (let i = 0; i < p.length - 1; i++) {
    const k = p[i];
    if (!isObject(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  cur[p[p.length - 1]] = value;
}

// Remove incoming values that mean "leave the saved credential unchanged".
function protectPatch(patch, current, defaults, p = []) {
  const out = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const here = [...p, k];
    const cur = isObject(current) && own(current, k) ? current[k] : undefined;
    const def = isObject(defaults) && own(defaults, k) ? defaults[k] : undefined;
    const secret = isSecretKey(k, p);
    if (secret && !isObject(v)) {
      if (typeof v === 'string' && v === cur && v !== '') {
        out[k] = v;
      } else if (typeof v === 'string' && v.trim() !== '' && !isMasked(v)) {
        out[k] = v;
      } else if (usable(cur)) {
        // Keep the existing credential.
      } else if (!isObject(cur)) {
        // Nothing saved: do not store masked placeholders.
        if (v !== null && v !== undefined && !isMasked(v) && typeof v === 'string') out[k] = v;
      }
      continue;
    }
    if (secret && isObject(v)) continue;
    if (isObject(v)) {
      out[k] = protectPatch(v, cur, def, here);
      continue;
    }
    // Replacing a whole settings section with null or a scalar must not erase its credentials.
    if (isObject(cur) || isObject(def)) {
      const existing = collectForContainer(cur, here);
      if ([...existing.values()].some(x => hasValue(x.value))) continue;
    }
    out[k] = v;
  }
  return out;
}

function collectForContainer(container, p) {
  if (!isObject(container)) return new Map();
  let wrapped = container;
  for (let i = p.length - 1; i >= 0; i--) wrapped = { [p[i]]: wrapped };
  return collectSecrets(wrapped);
}

module.exports = { isObject, own, hasValue, bad, isSecretKey, isMasked, usable, collectSecrets, getAt, setAt, protectPatch };
