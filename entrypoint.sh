#!/bin/sh
set -e

PUID="${PUID:-99}"
PGID="${PGID:-100}"
UMASK="${UMASK:-000}"

umask "$UMASK"

mkdir -p "${MEDIA_ROOT:-/media}" "${CONFIG_DIR:-/config}"

if [ "$(id -u)" = "0" ]; then
  chown -R "${PUID}:${PGID}" "${CONFIG_DIR:-/config}" 2>/dev/null || true
  exec gosu "${PUID}:${PGID}" node /app/src/server.js
else
  exec node /app/src/server.js
fi
