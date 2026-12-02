# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.1.1] - 2026-12-03

### Added
- **Single-File Windows Portable `.exe` (`tiktok-live-recorder-v2.1.1-windows-x64-portable.exe`):** Double-click ready-to-run launcher with embedded SHA-256-verified payload, one-time runtime caching in `%LOCALAPPDATA%\TikTokLiveRecorder\runtime\`, and clean portable user data stored in `TikTokLiveRecorder-Data/` beside the `.exe` (`TLR_DATA_DIR`).
- **Smart Launcher Port & Single-Instance Handling:** Automatically finds an available fallback port (`3001`–`3020`) when port `3000` is busy, detects an already-running instance across fallback ports, and opens the Web UI automatically.

### Fixed
- Guarded cold-boot double-launches with a startup lock (`.launcher-starting.lock`) to prevent duplicate server instances or `EADDRINUSE` races.
- Added Win32 Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), AV/Defender retry on cache move/delete, UNC network-share local data fallback, stale `.extract-*` cleanup, bundled FFmpeg/FFprobe priority in portable mode, and quiet `dotenv` loading.

## [2.1.0] - 2026-12-02

### Added
- **22+ Supported Platforms (7 with Live Chat):**
  - Added native providers for **CHZZK** (with WebSocket chat), **BiliBili** (with Danmaku chat, gifts & Super Chat), **TwitCasting**, **Rumble**, **17LIVE**, **YouNow**, **MixChannel**, and **RUTUBE**.
  - Added a `yt-dlp` / Streamlink adapter with built-in shortcuts (**X/Twitter**, **Douyin**, **Douyu**, **Huya**, **Kwai/Kuaishou**, **PandaTV**, **FLEXtv**, **Popkon TV**, **RPLAY**) plus support for any `https://` live or VOD URL.
- **Stealth Engine v2:** Added 3 stealth levels (`standard`, `strict`, `paranoid`), browser fingerprint & User-Agent rotation, per-platform stealth toggles, and a **Proxy Kill-Switch** that blocks direct requests if no proxy is active.
- **Built-in `yt-dlp` Runtime & Plugins:** Manage `yt-dlp` directly from Settings (`npm run setup:ytdlp`), with DASH/HEVC/VOD support, `live_chat.json` conversion, and automatic plugin loading from `yt-dlp-plugins/`.
- **New UI Pages & Folder Picker:** Added a **Supported Platforms** page (`/platforms`), a dedicated **Accounts & Stealth** page (`/accounts`), and a **Folder Browser** modal in Settings to pick a custom recordings folder.

### Fixed
- Auto-clean closed chat sessions across all 7 chat platforms to prevent stale session leaks.
- Fixed stealth kill-switch enforcement across room fallback, chat connections, and `yt-dlp`/FFmpeg runs.
- Fixed provider and parser edge cases (BiliBili gift calculation, YouTube 2K/4K adaptive URL refresh & 403 recovery, CHZZK/Rumble/RUTUBE/MixChannel/TwitCasting).

## [2.0.0] - 2026-11-27

### Added
- Multi-platform live recording, chat capture, and Watchlist support across **TikTok LIVE, Twitch, YouTube Live (including 4K/2K `yt_adaptive`), Kick, and SOOP**.
- Unified 5-platform Stealth & Anonymous Engine with global and per-platform toggles.
- Smart Highlights v2 using MAD Z-score detection, Thai/English hype filtering, anti-spam, and audio peak fusion.

### Changed
- **Breaking:** `?token=` query-parameter authentication was removed — use the Web UI login cookie or the `X-App-Token` header. Running from source now requires **Node.js 20+** (standalone releases bundle Node.js).
- Rebranded the web interface to **Live Stream Recorder** (`Multi-Platform · Local Studio`) with generalized bilingual (`th`/`en`) multi-platform copy.
- Hardened Docker production builds (`root:root` source ownership, writable `/app` & `/app/recordings`, `--ignore-scripts`), Inno Setup clean upgrades (`[InstallDelete]`), and portable release packaging (`SHASUMS256.txt` verification, private `.cache/node`, symlink containment).

### Security
- Enforced brute-force rate limiting on auth endpoints and removed `?token=` query-parameter authentication.
- Enforced fail-closed AES-256-GCM encryption for stored accounts, strict path/dangling-symlink validation (`resolveInsideDir`), SOOP WebSocket host validation, SRT/ASS subtitle sanitization, and 0 known npm dependency vulnerabilities.

## [1.6.0] - 2026-11-24

### Added
- **Live Instant Clip:** Cut the last 30s or 60s of any active recording on-the-fly (`POST /api/record/live-clip`) without interrupting the main stream capture.
- **Auto-Merge Split Parts & Manual Merge:** Automatically or manually concatenate split recording parts (`_p1`, `_p2`, ...) and merge their `.events.jsonl` chat logs chronologically (`POST /api/recordings/merge`), preserving `protected` pins.
- **Account Cookie Health Check:** Validate saved `sessionid` cookies manually or every 6 hours (`POST /api/accounts/:id/check`, `POST /api/accounts/check-all`) with UI status badges and Discord/Telegram expiry alerts.
- **Creator Subfolders & Filename Templates:** Optionally organize recordings into `@username/` folders (`organizeByCreator`) and customize filenames with `{username}`, `{date}`, `{time}`, `{date_iso}`, `{time_hms}`, and `{title}` tokens.
- **Multi-Format Capture & Per-Channel Chat Toggle:** Capture streams as MPEG-TS (`.ts`) with automatic `+faststart` MP4 remux on exit (`recordFormat`), and toggle chat capture per channel (`recordChat`) in Watchlist.
- **Local SQLite FTS5 Search Index (`recorder.db`):** Built-in `node:sqlite` FTS5 (`trigram`) full-text index with cross-recording chat search UI and reindex controls (`/api/search/status`, `/api/search/reindex`), alongside `.events.jsonl` sidecars.

### Fixed
- Buffered FFmpeg `stderr` chunks by CR/LF lines and suppressed clean exit (`EXITED 0`) progress fragments from appearing as error output.
- Hardened recording path resolution for 1-level creator subfolders and blocked path traversal / reserved directory escapes.

## [1.5.0] - 2026-11-24

### Added
- Standalone cross-platform releases for Windows, Linux, and macOS (Node.js & FFmpeg bundled — no setup required).
- Windows installer (`setup.exe`) with Start Menu / Desktop shortcuts and safe in-place upgrades.
- Smart launcher that auto-opens `http://localhost:3000` or focuses an already running instance.
- `SHA256SUMS.txt` and `SOURCE.txt` included with every release.

### Fixed
- Enforced case-insensitive `APP_TOKEN` authentication and hardened path-traversal protection.
- Fixed compressed recording replay sidecars, transcode IP counter leaks, SSE compression handling, and chat unmount race conditions.
- Fixed stability and Thai/English UI parity issues across recorder, chat, highlights, watcher, and proxy failover.

## [1.4.2]

### Fixed
- Pass `roomId` to chat WebSocket connections and add automatic anonymous/preset/proxy fallback on `DEVICE_BLOCKED`.

## [1.4.1]

### Fixed
- Fixed compressed replay parsing, SSE multiplexing, reconnect loops, webhook notifications, and CPU/RAM usage optimizations.

## [1.4.0]

### Added
- Pin/protect recordings from auto-cleanup, `pk-split` 9:16 highlight export, `+faststart` remuxing, per-channel watchlist rules, proxy failover list, visual timeline trimmer, and sprite previews.

## [1.3.0]

### Fixed
- Fixed PK 360p stream corruption with in-band SPS/PPS injection, stalled-stream watchdog, audio-only/bitrate modes, background audio (`MediaSession`), and Discord/Telegram webhooks.

## [1.2.0]

### Security
- Added security hardening (`APP_TOKEN` HMAC session cookies, DNS rebinding protection, CSRF checks), SSE/storage/settings improvements, and comprehensive bug fixes.
