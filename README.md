# Media Suite (v1.0.0) — All-in-One 5-Tab Unraid Media Renamer

A lean (~550 MB, zero PyTorch/CUDA bloat) all-in-one Unraid Docker container for renaming, organizing, deduplicating, and converting **Movies**, **TV Series**, **Anime** (American `SxxExx`), **Music**, and **Comics** — with **Top-5 Ollama Vision Disambiguation**, **progressive Whisper-asr sampling**, and a **Standalone Bulk `.cbr` → `.cbz` Converter**.

## Key Features
- **5 Dedicated Tabs:** Movies, TV Series, Anime (American `SxxExx` + `[Dual Audio]`/`[Dub]`/`[Sub]` tokens), Music (`fpcalc`/AcoustID + Folder Album Lock), and Comics (local 8 GB mmap `gcd.db` + Comic Vine + shorthand decoding + `ComicInfo.xml` + Barcode & Indicia OCR).
- **Docked Resizable Preview + Top-5 Candidate Disambiguation:** M / L / XL preview sizes, full-res lightbox zoom, Ollama's pick highlighted in green with plain-English reasoning, and **1-click override** on any of the other 4 candidates.
- **Standalone Bulk `.cbr` → `.cbz` Converter:** Parallel CPU workers, zero renaming / zero API calls, instant misnamed-ZIP detection, and verified ZIP integrity + exact page count before deleting/backing up originals.
- **Unraid 5 GB VRAM Safeguards:** Strict sequential one-at-a-time GPU queue (never calls Ollama and Whisper simultaneously), `keep_alive: 0` on every Ollama request, Plex active-transcode VRAM guard, Plex Quiet-Hours scheduler, and native `nobody:users` (`PUID=99`, `PGID=100`) permissions.
- **Atomic Moves, Hardlinks & Full Undo History:** Single `/media` mount for instant moves/hardlinks, automatic external sidecar travel (`.en.forced.srt`, `.nfo`, posters), empty-folder & junk cleanup, and optional Plex auto-refresh.

## Quick Unraid Install (1-Click Updates via GHCR)
1. Copy `unraid/my-media-suite.xml` to `/boot/config/plugins/dockerMan/templates-user/my-media-suite.xml` on your Unraid server.
2. In Unraid WebUI → **Docker** → **Add Container** → select **media-suite** from the template dropdown → click **Apply**.
3. Open **`http://192.168.50.87:7888`** (container port `8788`).
4. Paste your API keys (plain-text fields) in **Settings** and mount your existing `gcd.db` into `/mnt/user/appdata/media-suite/gcd.db`.

## Local / Zip Build Fallback
```bash
unzip media-suite-docker-v1.0.0.zip -d /mnt/user/appdata/media-suite-src
cd /mnt/user/appdata/media-suite-src
docker build -t media-suite:1.0.0 .
docker compose up -d
```
