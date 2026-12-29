# Media Suite (v1.0.2) — All-in-One 6-Tab Unraid Media Renamer

A lean (~550 MB, zero PyTorch/CUDA bloat) all-in-one Unraid Docker container for renaming, organizing, deduplicating, and converting **Movies**, **TV Series**, **Anime TV** (American `SxxExx`), **Anime Movies**, **Music**, and **Comics** — with **Top-5 Ollama Vision Disambiguation**, **progressive Whisper-asr sampling**, and a **Standalone Bulk `.cbr` → `.cbz` Converter**.

## Key Features
- **6 Dedicated Tabs:** Movies, TV Series, Anime Movies, Anime TV (American `SxxExx` + `[Dual Audio]`/`[Dub]`/`[Sub]` tokens), Music (`fpcalc`/AcoustID + Folder Album Lock), and Comics (local GCD database + Comic Vine + Metron + shorthand decoding + `ComicInfo.xml` + Barcode & Indicia OCR).
- **Docked Resizable Preview + Top-5 Candidate Disambiguation:** M / L / XL preview sizes, full-res lightbox zoom, Ollama's pick highlighted in green with plain-English reasoning, and **1-click override** on any of the other 4 candidates.
- **Standalone Bulk `.cbr` → `.cbz` Converter:** Parallel CPU workers, zero renaming / zero API calls, instant misnamed-ZIP detection, and verified ZIP integrity + exact page count before deleting/backing up originals.
- **Unraid 5 GB VRAM Safeguards:** Strict sequential one-at-a-time GPU queue (never calls Ollama and Whisper simultaneously), `keep_alive: 0` on every Ollama request, Plex active-transcode VRAM guard, Plex Quiet-Hours scheduler, and native `nobody:users` (`PUID=99`, `PGID=100`) permissions.
- **Atomic Moves, Hardlinks & Full Undo History:** Single `/media` mount for instant moves/hardlinks, automatic external sidecar travel (`.en.forced.srt`, `.nfo`, posters), empty-folder & junk cleanup, and optional Plex auto-refresh.

## Quick Unraid Install (1-Click Updates via GHCR)
1. Copy `unraid/my-media-suite.xml` to `/boot/config/plugins/dockerMan/templates-user/my-media-suite.xml` on your Unraid server.
2. In Unraid WebUI → **Docker** → **Add Container** → select **media-suite** from the template dropdown → click **Apply**.
3. Open **`http://192.168.50.87:7888`** (container port `8788`).
4. Paste your API keys (plain-text fields) in **Settings** and use **Import GCD Database** there to load a GCD `.db` or `.zip`.

## Local / Zip Build Fallback
```bash
unzip media-suite-docker-v1.0.2.zip -d /mnt/user/appdata/media-suite-src
cd /mnt/user/appdata/media-suite-src
docker build -t media-suite:1.0.2 .
docker compose up -d
```

## Changelog

### v1.0.2
- **Test buttons** for TMDB, AcoustID, Comic Vine, Metron, Plex, Ollama, and Whisper, plus **Test All**. They check what is typed, even before saving.
- **Token key and live preview** for every naming template and destination. Unknown tokens are flagged in red. New tokens include `{s00e00}`, `{resolution}`, `{audio}`, `{subs}`, and `{romajiTitle}`.
- **Folder browser** with a **New folder** button for every destination.
- **Anime TV and Anime Movies** are separate tabs. Files that look like they are in the wrong one are marked Yellow. Existing Anime settings carry over to Anime TV.
- **AniList and TVmaze** free lookups. AniList is used first for anime and follows sequel relations to number seasons. TVmaze backs up TMDB for TV.
- **Metron login** for comics. Lookup order is local GCD, then Comic Vine, then Metron. This also fixes local GCD, Comic Vine, and embedded ComicInfo.xml lookups, which were not connected before.
- **GCD import** from any `.db` or `.zip`, keeping the original file name and switching without a restart.
- **Learned matches.** Fixes made by hand are remembered and reused. Manage them in Settings.
- **Start Ollama and Whisper** when Media Suite starts. Existing installs need to add a Path in the container settings with Container Path and Host Path both `/var/run/docker.sock`.

### v1.0.1
- **Fixed "Ollama HTTP 400" on Deep Sample.** Video frames sent to Ollama are now scaled down so the longest side is at most 640 px, and comic covers are scaled to at most 768 px. Two full 1080p frames cost about 2,700 vision tokens each, which overflowed Ollama's default 4,096-token context. At 640 px a 16:9 frame costs about 300 tokens, so two frames plus the prompt, Top-5 candidates, and a transcript of up to 400 characters stay well under 4,096. At most 2 images are sent per request.
- **Ollama and Whisper errors now show the reason.** A failure reads like `Ollama HTTP 400: <reason>` instead of just the status code.
- **Optional `OLLAMA_NUM_CTX`.** Set it as a container variable or in Settings ("Ollama Context Size"). When set, it is sent as `options.num_ctx`. Leave it blank to use Ollama's own default.
- **Anime/TV season markers.** Titles like `Hime-sama Goumon no Jikan desu 2nd Season - 09` now become series `Hime-sama Goumon no Jikan desu`, Season 02, `S02E09`. Also recognized: `Season 2`, bare `S2`, `The Second Season`, trailing Roman numerals (`II`, `III`), `Season II`, and Japanese `第2期`. The stripped title is used for TMDB lookups. When the title names the season, a trailing `- 09` is treated as episode 9 of that season, not absolute episode 9. `2nd Cour`, `Cour 2`, and `Part 2` are removed from the title but treated as the same season, because they are usually a split of one season. An explicit `SxxExx` season always wins.
- `keep_alive: 0` and the one-at-a-time GPU queue are unchanged.

### v1.0.0
- Initial release.
