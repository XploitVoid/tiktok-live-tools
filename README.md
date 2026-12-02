# Live Stream Recorder

[![Release](https://img.shields.io/github/v/release/XploitVoid/live-stream-recorder?label=Release)](https://github.com/XploitVoid/live-stream-recorder/releases/latest)
![License](https://img.shields.io/github/license/XploitVoid/live-stream-recorder)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-green)
![Docker](https://img.shields.io/badge/Docker-Supported-blue)

A local-first Node.js and React studio *(formerly TikTok LIVE Recorder)* to monitor live channels, archive real-time chat/gift events, detect highlights, and record streams straight to MP4 across **13 native providers + 9+ built-in `yt-dlp`/Streamlink shortcuts & any HTTPS live URL** (with **7 real-time live chat platforms**).

Under the hood, it runs locally with [`ffmpeg`](https://ffmpeg.org/), built-in SQLite FTS5 indexing (`node:sqlite`), and a built-in `yt-dlp` / Streamlink runtime for resilient multi-platform extraction — no external SaaS or cloud dependencies required.

---

## Supported Platforms

### Core Platforms (5)
| Platform | Prefix / Input | Stream Capture | Live Chat / Gifts | Stealth v2 |
| :--- | :--- | :--- | :--- | :--- |
| **TikTok LIVE** | `@username`, `tiktok:`, URL | FLV / HLS (HEVC & H.264) | WebSocket (chat, gifts, likes, PK battles) | Per-platform toggle |
| **Twitch** | `twitch:<channel>`, URL | HLS (up to 1080p60 Source) | IRC / WebSocket | Per-platform toggle |
| **YouTube Live** | `youtube:@handle`, `yt:`, URL | HLS + 4K/2K `yt_adaptive` pump / DASH | InnerTube Live Chat & Super Chat | Per-platform toggle |
| **Kick** | `kick:<channel>`, URL | HLS (up to 1080p60) | Pusher / Centrifugo WebSocket | Per-platform toggle |
| **SOOP (AfreecaTV)** | `soop:`, `sooplive:`, `afreeca:`, URL | HLS (Global & Korea, up to 1080p60) | SOOP Chat WebSocket | Per-platform toggle |

### Extended Native Web API Platforms (8)
| Platform | Prefix / Aliases | Stream Capture | Live Chat | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **CHZZK** | `chzzk:`, `czk:` | HLS / LL-HLS | WebSocket | Naver live streaming |
| **BiliBili** | `bilibili:`, `bili:` | FLV / HLS | Binary Danmaku WS (chat, gifts, Super Chat) | Supports `DedeUserID` / `buvid3` cookies |
| **TwitCasting** | `twitcast:`, `twitcasting:` | HLS | — | Optional cookie support |
| **Rumble** | `rumble:` | HLS | — | Native API + fallback |
| **17LIVE** | `17live:`, `17:`, `live17:` | HLS | — | Optional cookie support |
| **YouNow** | `younow:` | HLS | — | Optional cookie support |
| **MixChannel** | `mixch:`, `mikucha:` | HLS | — | Optional cookie support |
| **RUTUBE** | `rutube:` | HLS | — | Channel or video URL |

### Generic `yt-dlp` / Streamlink Adapter (9+ Shortcuts + Any HTTPS URL)
- **Built-in Shortcuts:** `x:` / `twitter:` (**X / Twitter**), `douyin:` (**Douyin**), `douyu:` (**Douyu** with native pure-MD5 room resolver), `huya:` (**Huya**), `kwai:` / `kuaishou:` (**Kwai / Kuaishou**), `pandatv:` / `pandalive:` (**PandaTV**), `flextv:` (**FLEXtv**), `popkon:` / `popkontv:` (**Popkon TV**), `rplay:` (**RPLAY**).
- **Any URL:** Paste any `https://...` live/VOD URL (or prefix with `ytdlp:` / `streamlink:`) to extract and record via `yt-dlp` / Streamlink, with automatic local plugin discovery in [`yt-dlp-plugins/`](yt-dlp-plugins/README.md).

---

## Screenshots

### Recorder & Live Preview
![Recorder & Live Preview](docs/screenshots/home.png)

### Watchlist, Recordings & Storage Settings
![Watchlist & Storage Settings](docs/screenshots/settings.png)

### Multi-View Grid & Operations Dashboard
| Multi-View Grid | Operations Dashboard |
|---|---|
| ![Multi-View Grid](docs/screenshots/grid.png) | ![Operations Dashboard](docs/screenshots/dashboard.png) |

---

## What it does

### The Web UI (`http://localhost:3000`)
- **Bilingual Studio (Thai / English):** Dedicated views for **Home** (`/`), **Multi-View Grid** (`/grid`), **Replay & Smart Highlights v2** (`/replay`), **Operations Dashboard** (`/dashboard`), **Supported Platforms Directory** (`/platforms`), **Multi-Account & Stealth v2** (`/accounts`), and **Settings** (`/settings`).
- **Watch & Preview:** Look up any channel by username, prefix (`twitch:`, `chzzk:`, `douyu:`, etc.), or URL and preview in native quality (including HEVC/1080p60 and YouTube 4K/2K).
- **Real-Time Chat Capture:** Pulls chat messages, gifts/Super Chats, likes, subscriptions, PK battles, and viewer counts across 7 chat-enabled platforms with automatic reconnects and Schema v3 event logging.
- **Recording & Recovery:** Captures streams to `.mp4` or `.ts` (auto-remuxed with `+faststart`) alongside `.events.jsonl` sidecars, with in-band SPS/PPS handling, stalled-stream watchdog, auto-retry, **Auto-Merge Split Parts**, **Live Instant Clip** (30s/60s while recording), Force Audio-Only (`-vn`), configurable audio bitrates, and 720p compression.
- **Watchlist & Alerts:** Monitor creators across platforms with Priority Polling, per-channel schedules, minimum viewer thresholds, per-channel account binding, and Discord / Telegram webhook alerts.
- **Library, Storage & SQLite Search:** Organize into creator subfolders (`@username/`) with custom filename templates, choose custom storage paths via the **Folder Browser Modal** (`RECORDINGS_DIR`), pin/protect recordings, add notes/titles, search chat history across recordings via local SQLite FTS5 (`recorder.db`), and enforce disk guard / retention / proxy failover rules.
- **Replay & Smart Highlights v2:** Synced chat replay, fullscreen chat overlay, mobile **Background Audio** (`MediaSession`), timeline sprite previews, visual In/Out trimmer, Smart Highlights v2 (MAD Z-score + Thai/EN hype detection + audio peak fusion), Gift Economy analytics, `VTT` / `SRT` subtitle export, and `9:16` / `PK Split` clip export.
- **Multi-Account & Stealth Engine v2:** Store encrypted per-platform credentials at rest (`accounts.json` + `.accounts.key`) with automatic cookie health checks on `/accounts`, or enable **Stealth Mode** (master & per-platform toggles) with 3 stealth levels (`standard`, `strict`, `paranoid`), browser fingerprint/UA rotation, and **Proxy Kill-Switch**.
- **Transcoding:** Hardware-accelerated H.264 on-the-fly transcoding (auto-detecting NVENC / QuickSync / AMF) via `/api/transcode` when browsers cannot play HEVC directly.

### CLI Tools
If you don't want to use the UI, you can run the scripts directly (passing a username, platform prefix, or full URL):
- `node check.js <channel-or-url>` — Returns current live status.
- `node get-stream.js <channel-or-url>` — Prints resolved HLS/FLV/DASH stream URLs.
- `node record.js <channel-or-url>` — Starts recording the stream to disk.

---

## Getting Started

### Prerequisites
- **Node.js** v20+ (v22 recommended; standalone releases bundle Node.js automatically)
- **ffmpeg / ffprobe** are bundled via `ffmpeg-static` and `ffprobe-static` when you run `npm install` (or via Docker `apk`). System `ffmpeg` on `PATH` or `FFMPEG_PATH` is preferred when available.
- **yt-dlp** (optional, recommended for YouTube 4K fallback & generic adapters) — install locally into `bin/` with `npm run setup:ytdlp` or place `yt-dlp` on `PATH`.

### Setup

**Option 1: Pre-built Releases (Recommended for Desktop — No Node.js or FFmpeg required)**
Download the standalone package for your OS from the [GitHub Releases](https://github.com/XploitVoid/live-stream-recorder/releases) page:
- **Windows Installer (`*-windows-x64-setup.exe`)** — Standard installer with Start Menu & optional Desktop shortcut (preserves `recordings/`, `.env`, accounts, and watchlist across upgrades).
- **Windows Portable (`*-windows-x64-portable.zip`)** — Extract anywhere and double-click `TikTok LIVE Recorder.bat`.
- **Linux / macOS (`*-linux-x64.tar.gz`, `*-macos-arm64.tar.gz`, `*-macos-x64.tar.gz`)** — Extract and run `./start.sh` (or double-click `Start TikTok LIVE Recorder.command` on macOS).
- Every release ships with `SHA256SUMS.txt` and `SOURCE.txt` so you can verify file integrity before running.

**Option 2: Using Docker**
If you have Docker installed, you don't even need Node.js or ffmpeg on your host machine.

```bash
docker-compose up -d
```
Then open **`http://localhost:3000`**. The videos will be saved in the `./recordings` folder.

**Option 3: Running from Source**
Install the packages for both the backend and frontend:

```bash
npm run install:all
```

*(Optional)* Download the local `yt-dlp` binary into `bin/` for 20+ extra sites and YouTube 4K fallback:

```bash
npm run setup:ytdlp
```

To build the frontend once and start the Express server:

```bash
npm run build:start
```
Then open **`http://localhost:3000`** (or double-click `start.bat` / `build-and-start.bat` on Windows).

For active development with hot-reloading, run `npm start` in one terminal and `npm run client:dev` in another (or run `.\dev.bat` on Windows).

---

## Config (`.env`)

You don't need any config to watch or record public streams anonymously. Copy [`.env.example`](.env.example) to `.env` when you want remote auth (`APP_TOKEN`), session cookies, proxy failover, webhooks, or custom storage paths:

```ini
# Remote access auth (send via Web UI login cookie or X-App-Token header)
APP_TOKEN=...
ACCOUNTS_SECRET=...

# Optional custom recordings directory (or pick a folder in /settings)
# RECORDINGS_DIR=...

# Optional TikTok & platform session cookies (or manage encrypted accounts in /accounts)
TIKTOK_SESSIONID=...
TIKTOK_TT_TARGET_IDC=...
EULER_API_KEY=...
# CHZZK_COOKIE=...
# BILIBILI_COOKIE=...

# Optional Stealth Mode & extractor paths
STEALTH_MODE=0
# YTDLP_PATH=...
# STREAMLINK_PATH=...
```

> [!IMPORTANT]
> **Don't leak your secrets.**
> `.gitignore` and `.dockerignore` exclude `.env`, `accounts.json`, `.accounts.key`, `watchlist.json`, `settings.json`, `recorder.db*`, `*.key`, `*.pem`, `/recordings/`, and `bin/yt-dlp*`.

---

## Development & Architecture

The codebase is organized as a modular Express backend (`lib/`, `routes/`) and React 19 + TypeScript + Tailwind v4 + shadcn frontend (`client/src/`), with a manifest-driven provider registry in `lib/providers/index.js`.

- **Architecture & Contributor Guide:** See [`docs/REFACTORING.md`](docs/REFACTORING.md) for module boundaries and the **"How to Add a New Platform"** checklist.
- **Verification commands:**
  - `npm test` — Runs the 11 domain-split backend test suites (104 tests).
  - `npm run build` — Runs TypeScript check (`tsc -b`) and Vite production build (`client/dist/`).
  - `npm --prefix client run lint` — Runs ESLint across the frontend.

---

## A few tips

- **Stealth Engine v2:** Open the **Accounts & Stealth** page (`/accounts`) to toggle Stealth Mode globally or per-platform, switch levels (`standard` / `strict` / `paranoid`), rotate browser fingerprints, or enforce the **Proxy Kill-Switch**.
- **Auto-recording:** Add any channel URL, prefix (`kick:...`, `chzzk:...`, `bilibili:...`), or username to the Watchlist in the UI and enable Auto-Record.
- **LAN Access:** By default, the server binds to `127.0.0.1`. Set `HOST=0.0.0.0` alongside a strong `APP_TOKEN` and `ALLOWED_HOSTS` in `.env` when exposing on a LAN.

---

## License

MIT.

> [!CAUTION]
> Personal educational project with no affiliation with any supported streaming platform. Please respect each platform's Terms of Service and creators' rights before recording or redistributing any content.
