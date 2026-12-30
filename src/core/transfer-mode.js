'use strict';

const ATOMIC_ALIASES = new Set(['atomic', 'rename', 'atomic-move', 'atomic_move', 'rename-move']);

function normalizeTransferMode(mode) {
  if (typeof mode !== 'string') return 'move';
  const m = mode.trim().toLowerCase();
  if (m === 'hardlink') return 'hardlink';
  if (ATOMIC_ALIASES.has(m)) return 'atomic';
  return 'move';
}

const MIGRATION_FLAG = 'transferModeMigratedV103';

// Before beta.3, 'move' was the saved value shown as "Atomic Move".
// From beta.3 onward, 'move' is Safe Move and legacy atomic moves use 'atomic'.
function migrateTransferSettings(raw) {
  const out = { ...raw };
  let changed = false;
  if (out[MIGRATION_FLAG] === true) return { settings: out, changed, migrated: false };
  if (normalizeTransferMode(out.mode) !== 'hardlink' && out.mode !== 'hardlink') {
    out.mode = 'move';
    changed = true;
  }
  out[MIGRATION_FLAG] = true;
  return { settings: out, changed, migrated: true };
}

function logTransferMigration(changed, source = 'saved settings') {
  if (changed) {
    console.log('[Media Suite] One-time settings migration: switched Transfer Mode in ' + source + ' to Safe Move (copy, verify size and SHA-256, delete source).');
  }
}

module.exports = { normalizeTransferMode, migrateTransferSettings, logTransferMigration, MIGRATION_FLAG };
