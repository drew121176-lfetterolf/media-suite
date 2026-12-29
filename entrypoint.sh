#!/bin/sh
set -e

PUID="${PUID:-99}"
PGID="${PGID:-100}"
UMASK="${UMASK:-000}"

umask "$UMASK"

mkdir -p "${MEDIA_ROOT:-/media}" "${CONFIG_DIR:-/config}"

if [ "$(id -u)" = "0" ]; then
  chown -R "${PUID}:${PGID}" "${CONFIG_DIR:-/config}" 2>/dev/null || true
  if [ -S /var/run/docker.sock ]; then
    export DOCKER_SOCKET=/run/media-suite-docker.sock
    NODE_OPTIONS="--max-old-space-size=64" node /app/src/docker-relay.js /var/run/docker.sock "$DOCKER_SOCKET" "$PUID" "$PGID" &
    i=0
    while [ ! -S "$DOCKER_SOCKET" ] && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i+1)); done
    sleep 0.2
  fi
  exec gosu "${PUID}:${PGID}" node /app/src/server.js
else
  exec node /app/src/server.js
fi
