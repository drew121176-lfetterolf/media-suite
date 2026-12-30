FROM node:22-slim

LABEL org.opencontainers.image.title="Media Suite" \
      org.opencontainers.image.description="All-in-One Unraid Media Suite (Movies, TV, Anime TV, Anime Movies, Music, Comics + Sonarr, Radarr, Lidarr, Prowlarr, Deluge)" \
      org.opencontainers.image.source="https://github.com/drew121176-lfetterolf/media-suite" \
      org.opencontainers.image.version="1.0.3"

RUN (sed -i 's/Components: main$/Components: main non-free/' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true) \
  && apt-get update \
  && apt-get install -y --no-install-recommends \
    ffmpeg \
    libchromaprint-tools \
    tesseract-ocr \
    tesseract-ocr-eng \
    zbar-tools \
    p7zip-full \
    libarchive-tools \
    unzip \
    zip \
    poppler-utils \
    gosu \
    ca-certificates \
    python3 \
    python3-venv \
  && (apt-get install -y --no-install-recommends unrar || apt-get install -y --no-install-recommends unrar-free || true) \
  && (python3 -m venv /opt/metron-venv && /opt/metron-venv/bin/pip install --no-cache-dir mokkari darkseid grayven || true) \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
COPY icon.png ./icon.png
COPY src/ ./src/
COPY public/ ./public/
COPY media-suite-keys.txt ./media-suite-keys.txt
COPY entrypoint.sh /entrypoint.sh

RUN chmod +x /entrypoint.sh && mkdir -p /media /config

ENV PORT=8788 \
    HOST=0.0.0.0 \
    MEDIA_ROOT=/media \
    CONFIG_DIR=/config \
    PUID=99 \
    PGID=100 \
    UMASK=000 \
    OLLAMA_URL=http://192.168.50.87:11434 \
    OLLAMA_MODEL=qwen2.5vl:3b \
    WHISPER_URL=http://192.168.50.87:9000 \
    PATH="/opt/metron-venv/bin:$PATH" \
    NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=8192"

EXPOSE 8788
VOLUME ["/media", "/config"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8788) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/entrypoint.sh"]
