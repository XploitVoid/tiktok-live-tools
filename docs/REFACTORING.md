# Architecture & Clean Code Refactoring Log

เอกสารบันทึกการปรับโครงสร้างโค้ดให้สะอาด บำรุงรักษาง่าย ลดโค้ดซ้ำซ้อน และพร้อมต่อยอดฟีเจอร์/แพลตฟอร์มใหม่ในอนาคต โดยรักษาความเข้ากันได้ย้อนหลัง (100% Backward-Compatible Facade & Security Invariants)

## Roadmap

- [x] **Phase 1:** Foundation & Break All Circular Dependencies
- [x] **Phase 2:** Provider Shared SDK, Chat Client Separation & Data-Driven Registry
- [x] **Phase 3:** Decompose Core Backend Monoliths (`storage`, `recorder`, `highlights`, `chat`, `routes/proxy`)
- [x] **Phase 4:** Frontend Architecture & Mega-Component Refactoring (`SettingsPage`, `AccountsPage`, `StreamPlayer`, `ChatPanel`, `SavedRecordings`, unified platform helpers)
- [x] **Phase 5:** Split `test/features.test.js` by Domain

---

## Phase 1 — Foundation & Break All Circular Dependencies (Completed)

### Goals & Changes

1. **Break Cycle #1 (`lib/utils.js -> lib/stealth.js -> lib/settings.js -> lib/utils.js`)**
   - แยก [lib/utils.js](../lib/utils.js) (จากเดิม 1,017 บรรทัด / 38 exports ในไฟล์เดียว → เหลือ 10 บรรทัด facade) ออกเป็น 5 โมดูลตามโดเมนภายใต้ `lib/utils/`:
     - [lib/utils/paths.js](../lib/utils/paths.js) (360 บรรทัด) — **Leaf module (0 internal dependencies)**: path traversal/symlink guards, filename template rendering, sanitization, `safeError`, `atomicWriteFileSync`, `parseStartTimeFromName`
     - [lib/utils/network.js](../lib/utils/network.js) (364 บรรทัด) — SSRF IPv4/IPv6/DNS guards, CDN allowlist, `fetchPublicHlsManifest`
     - [lib/utils/cdn-registry.js](../lib/utils/cdn-registry.js) (126 บรรทัด) — Bounded dynamic CDN host registry (`registerDynamicCdnUrl`, `isAllowedProxyUrl`, ฯลฯ)
     - [lib/utils/cookies.js](../lib/utils/cookies.js) (65 บรรทัด) — Temporary Netscape cookie file helpers
     - [lib/utils/events.js](../lib/utils/events.js) (142 บรรทัด) — Bounded `.events.jsonl` LRU reader & VTT/SRT subtitle builder
   - ปรับ [lib/settings.js](../lib/settings.js) ให้ import จาก `./utils/paths` โดยตรง แทน `./utils`

2. **Break Cycle #2 (`lib/storage.js -> lib/db.js -> lib/storage.js`)**
   - เพิ่ม hook `onRecordingsDeleted(fn)` ใน [lib/storage.js](../lib/storage.js) เพื่อแจ้งเตือนเมื่อ `enforceRetention` ลบไฟล์บันทึก โดยไม่ต้อง `require('./db')`
   - [lib/db.js](../lib/db.js) ลงทะเบียน listener เพื่อเรียก `removeRecording(name)` ฝั่ง SQLite อัตโนมัติ

3. **Break Cycle #3 (`lib/providers/youtube.js -> lib/ytdlp-runtime.js -> lib/providers/youtube.js`)**
   - ย้าย `resolveYtDlp()` ออกจาก [lib/providers/youtube.js](../lib/providers/youtube.js) ไปไว้ที่ [lib/ytdlp-runtime.js](../lib/ytdlp-runtime.js) (435 บรรทัด) พร้อมปรับ `PROJECT_BIN_DIR` path depth ให้ถูกต้อง และให้ `youtube.js` re-export เพื่อ backward compatibility
   - อัปเดต [lib/recorder.js](../lib/recorder.js) ให้ import `resolveYtDlp` จาก `./ytdlp-runtime`
   - แยกตัว parse HLS master playlist (`parseMasterM3u8`, `classifyHlsVariant`, `buildBasicHlsStreams`, `resolveHlsPlaylist`) ไปยัง [lib/providers/shared/hls.js](../lib/providers/shared/hls.js) (194 บรรทัด) เพื่อให้ทุก provider ใช้ร่วมกันโดยไม่ต้องพึ่งพา `youtube.js`

### Phase 1 Verification Results

| Check | Result |
|---|---|
| Backend Circular Dependency Scan (`lib/`, `routes/`) | **0 cycles** (ลดจาก 3 cycles) |
| `npm test` (`node --test test/*.test.js`) | **99 / 99 passed** (15.9s) |
| `npm run build` (`tsc -b && vite build`) | **Passed** (2,081 modules, 1.07s) |
| `npm --prefix client run lint` | **0 errors, 0 warnings** |
| `check-i18n.js` | **677 th / 677 en keys — 100% parity** |

---

## Phase 2 — Provider Shared SDK, Chat Client Separation & Data-Driven Registry (Completed)

### Goals & Changes

1. **Provider Shared SDK (`lib/providers/shared/`)**
   - [http.js](../lib/providers/shared/http.js) (172 บรรทัด) — `createProviderHttpClient` & `stripCrossHostAuthHeaders`: รวม HTTPS-only, host allowlists, redirect validation, cross-host auth header/isAnon stripping, size cap, timeout, `AbortSignal`, และ Stealth v2 headers ไว้จุดเดียว
   - [cache.js](../lib/providers/shared/cache.js) (81 บรรทัด) — `createProviderCache`: TTL cache, inflight promise deduplication, epoch race-guard เมื่อ `invalidate`, prefix invalidation (`a:user`, `u:acct:user`), และ bounded LRU eviction
   - [ytdlp.js](../lib/providers/shared/ytdlp.js) (103 บรรทัด) — `createYtDlpFetcher` & `defaultYtDlpExec`: SSRF host validation, temp cookie file cleanup, null-safe metadata mapping
   - [streams.js](../lib/providers/shared/streams.js) (198 บรรทัด) — `isLive`, `extractStreamUrls`, `hasStreamUrls`, `pickPreferredStream`, `normalizeHttpsUrl`, `stripCookieControlChars`, `buildStandardSummary`
   - [hls.js](../lib/providers/shared/hls.js) (194 บรรทัด) — shared HLS master playlist parser & variant classifier

2. **Separated Chat Clients (`lib/providers/chat/`)**
   - แยก WebSocket/IRC/Binary/Polling chat clients (~3,787 บรรทัดรวม) ออกจาก stream providers โดยใช้ factory pattern (0 circular dependencies):
     - [bilibili-chat.js](../lib/providers/chat/bilibili-chat.js) (729 บรรทัด)
     - [kick-chat.js](../lib/providers/chat/kick-chat.js) (698 บรรทัด)
     - [youtube-chat.js](../lib/providers/chat/youtube-chat.js) (642 บรรทัด)
     - [soop-chat.js](../lib/providers/chat/soop-chat.js) (595 บรรทัด)
     - [chzzk-chat.js](../lib/providers/chat/chzzk-chat.js) (587 บรรทัด)
     - [twitch-chat.js](../lib/providers/chat/twitch-chat.js) (538 บรรทัด)
   - แต่ละ provider ยังคง re-export `*ChatSession`, `ChatSession` alias, และ pure parser functions เดิมทั้งหมด

3. **Provider Migration Before → After Line Counts**
   - `lib/providers/` รวมทั้งหมดลดจาก **12,905 บรรทัด** (14 ไฟล์ที่ซ้ำ boilerplate สูง) → **10,912 บรรทัด** (แยกเป็น 14 thin stream providers + 5 shared SDK + 6 chat modules):
     - `youtube.js`: 2,021 → **1,077** (-46.7%)
     - `bilibili.js`: 1,343 → **417** (-69.0%)
     - `soop.js`: 1,320 → **515** (-61.0%)
     - `kick.js`: 1,204 → **303** (-74.8%)
     - `chzzk.js`: 1,135 → **305** (-73.1%)
     - `twitch.js`: 1,063 → **368** (-65.4%)
     - `rumble.js`: 675 → **406** (-39.9%)
     - `17live.js`: 616 → **392** (-36.4%)
     - `rutube.js`: 598 → **326** (-45.5%)
     - `twitcast.js`: 584 → **304** (-47.9%)
     - `younow.js`: 547 → **277** (-49.4%)
     - `mixch.js`: 523 → **246** (-53.0%)
     - `ytdlp.js`: 1,229 → **1,175** (ตัด dependency จาก `youtube.js` ออกทั้งหมด)

4. **Manifest-Driven Registry & Dynamic Chat Dispatch**
   - [lib/providers/index.js](../lib/providers/index.js) (202 บรรทัด) สร้าง `ALIAS_TO_PLATFORM`, `SHORTCUT_HANDLERS`, `PREFIX_RE`, `HOST_ROUTES`, และ `getChatSupportedPlatforms()` อัตโนมัติจาก metadata ในแต่ละ provider (`aliases`, `shortcutAliases`, `hosts`, `exactHosts`, `capabilities`, `ChatSession`) พร้อมเพิ่ม `listProviders()` และ `getChatSupportedPlatforms()`
   - [lib/chat.js](../lib/chat.js) เลิก hardcode import 6 chat classes และ `if/else` chain ใน `ensureSession()` โดย dispatch ผ่าน `getProvider(normPlatform).ChatSession` และรับรายชื่อแพลตฟอร์มจาก `getChatSupportedPlatforms()`

5. **Unit Tests (`test/provider-sdk.test.js`)**
   - เพิ่ม 4 test cases ครอบคลุม `shared/cache`, `shared/http`, `shared/streams`, `shared/hls`, และ manifest-driven `lib/providers/index.js`

### Phase 2 Verification Results

| Check | Result |
|---|---|
| Backend Circular Dependency Scan (`lib/`, `routes/`) | **0 cycles** |
| `npm test` (`node --test test/*.test.js`) | **103 / 103 passed** (99 existing + 4 SDK tests, 13.3s) |
| `npm run build` (`tsc -b && vite build`) | **Passed** (2,081 modules, 697ms) |
| `npm --prefix client run lint` | **0 errors, 0 warnings** |
| `check-i18n.js` | **677 th / 677 en keys — 100% parity** |

---

## Phase 3 — Core Backend Monolith Decomposition (Completed)

### Goals & Changes

แยก core backend monoliths ทั้ง 5 ไฟล์ออกเป็นโมดูลย่อยตามหน้าที่ความรับผิดชอบ (Single Responsibility) ด้วย strict one-way dependency DAGs (0 circular dependencies) โดยรักษา exports และ dynamic getters เดิม 100% ผ่าน backward-compatible facades:

1. **Storage Subsystem ([lib/storage.js](../lib/storage.js): 1,604 → 56 บรรทัด facade)**
   - แยกเป็น 4 โมดูลภายใต้ `lib/storage/` (`paths` ← `catalog` ← `media-ops`; `browser` standalone):
     - [lib/storage/paths.js](../lib/storage/paths.js) (146 บรรทัด) — Active directory getters (`getRecordingsDir`, `getThumbsDir`, `getAudioDir`, `getClipsDir`), TTL byte cache, `getDiskStatus`, และ deletion notification hooks (`onRecordingsDeleted`, `notifyRecordingsDeleted`)
     - [lib/storage/browser.js](../lib/storage/browser.js) (251 บรรทัด) — Local filesystem browser (`listStorageDrives`, `browseStorageDir`, `createStorageSubdir`)
     - [lib/storage/catalog.js](../lib/storage/catalog.js) (322 บรรทัด) — Recording catalog, bundle deletion, retention enforcement (`enforceRetention`), และ sidecar metadata (`readMeta`, `updateRecordingMeta`)
     - [lib/storage/media-ops.js](../lib/storage/media-ops.js) (943 บรรทัด) — FFmpeg/ffprobe semaphore & runner, thumbnails/sprites, audio extraction (`extractAudio`), compression (`compressRecording`), faststart/TS remux, multi-part merge (`mergeRecordingParts`), และ orphan TS recovery
   - Facade [lib/storage.js](../lib/storage.js) ยังคง export 27 ฟังก์ชัน + dynamic enumerable getters (`RECORDINGS_DIR`, `THUMBS_DIR`, `AUDIO_DIR`, `CLIPS_DIR`) และ listener `onSettingsChange` ครบถ้วน

2. **Recording Engine ([lib/recorder.js](../lib/recorder.js): 1,684 → 1,289 บรรทัด)**
   - แยก pure helpers และ live clip cutting ไปยัง `lib/recorder/`:
     - [lib/recorder/parsers.js](../lib/recorder/parsers.js) (268 บรรทัด) — FFmpeg/yt-dlp stderr & progress parsers (`createStderrParser`, `createYtDlpProgressParser`), format/arg builders (`buildYtDlpRecordArgs`, `buildCanonicalTargetUrl`), retry & stall helpers (`getNextRetryAttempt`, `isJobStalled`, `parseHmsToSec`)
     - [lib/recorder/clip.js](../lib/recorder/clip.js) (200 บรรทัด) — `createLiveClipManager({ jobs, onClipSaved })` สำหรับตัด live clip จากไฟล์ที่กำลังบันทึก (`cutLiveClipFromFile`, `cutLiveClip`, `shutdownLiveClipProcs`) โดยไม่เกิด circular import กลับไปยัง `recorderEvents`

3. **Highlights Engine ([lib/highlights.js](../lib/highlights.js): 1,546 → 33 บรรทัด facade)**
   - แยกเป็น 4 โมดูลภายใต้ `lib/highlights/` (`context` ← `scoring` ← `clipper` / `analyzer`):
     - [lib/highlights/context.js](../lib/highlights/context.js) (63 บรรทัด) — Shared `highlightsEvents`, `cutProcs`/`shutdownCutProcs`, และ path/sidecar helpers
     - [lib/highlights/scoring.js](../lib/highlights/scoring.js) (861 บรรทัด) — Sensitivity presets, bilingual TH/EN reaction & callout classifier, bot filter, 5s bucketizer, Centered Median + MAD spike detector, PK windows, และ audio peak fusion
     - [lib/highlights/analyzer.js](../lib/highlights/analyzer.js) (303 บรรทัด) — `analyzeRecording`, `analyzeAudioPeaks`, `analyzeRecordingAsync`, `readHighlights`, `saveHighlights`
     - [lib/highlights/clipper.js](../lib/highlights/clipper.js) (367 บรรทัด) — Stream-copy & 9:16 vertical clip cutting, burned SRT subtitle generation (`sanitizeSrtText`, `buildSrtForWindow`), `listClipsFor`, `deleteClip`
   - Facade [lib/highlights.js](../lib/highlights.js) คง exports ทั้ง 17 รายการ และ dynamic getter `CLIPS_DIR` ครบถ้วน

4. **Chat Manager & TikTok Chat Separation ([lib/chat.js](../lib/chat.js): 1,308 → 219 บรรทัด)**
   - แยก TikTok LIVE WebSocket `ChatSession` (1,112 บรรทัด) ไปไว้ที่ [lib/providers/chat/tiktok-chat.js](../lib/providers/chat/tiktok-chat.js) ด้วย factory `createTikTokChatSession({ chatEvents, onAutoClose })` แบบเดียวกับ 6 แพลตฟอร์มใน Phase 2
   - [lib/chat.js](../lib/chat.js) กลายเป็น generic multi-platform session manager ล้วน (~219 บรรทัด) พร้อม re-export `ChatSession` และ `chatEvents` สำหรับ backward compatibility

5. **HLS/CDN Proxy & Transcode Split ([routes/proxy.js](../routes/proxy.js): 810 → 164 บรรทัด)**
   - [lib/hls-proxy.js](../lib/hls-proxy.js) (362 บรรทัด) — Upstream HTTP/HTTPS fetch (`safeFetch`, `requestViaAgent`), lazy `ReadableStream` wrapper (`wrapFetchResponse`), per-IP rate limiter (`checkProxyRate`), และ host `Referer` resolver (`resolveRefererForHost`)
   - [routes/transcode.js](../routes/transcode.js) (322 บรรทัด) — แยก endpoint `GET /api/transcode` และ `resolveSafeTranscodeTarget` ออกมาเฉพาะทาง พร้อม mount ใน [server.js](../server.js)
   - [routes/proxy.js](../routes/proxy.js) เหลือเฉพาะ `GET /api/proxy` และ `router.wrapFetchResponse`

### Phase 3 Before → After Line Counts

| Monolith / Module | Before (Lines) | After (Lines) | Notes |
|---|---:|---:|---|
| [lib/storage.js](../lib/storage.js) | 1,604 | **56** | Facade → `lib/storage/{paths,browser,catalog,media-ops}.js` |
| [lib/recorder.js](../lib/recorder.js) | 1,684 | **1,289** | Extracted `lib/recorder/{parsers,clip}.js` |
| [lib/highlights.js](../lib/highlights.js) | 1,546 | **33** | Facade → `lib/highlights/{context,scoring,analyzer,clipper}.js` |
| [lib/chat.js](../lib/chat.js) | 1,308 | **219** | Extracted `lib/providers/chat/tiktok-chat.js` (1,112L) |
| [routes/proxy.js](../routes/proxy.js) | 810 | **164** | Extracted `lib/hls-proxy.js` (362L) + `routes/transcode.js` (322L) |

### Phase 3 Verification Results

| Check | Result |
|---|---|
| Backend Circular Dependency Scan (`lib/`, `routes/` — 75 files) | **0 cycles** |
| `npm test` (`node --test test/*.test.js`) | **103 / 103 passed** (0 failed, 14.3s) |
| `npm run build` (`tsc -b && vite build`) | **Passed** (2,081 modules, 783ms) |
| `npm --prefix client run lint` | **0 errors, 0 warnings** |
| `check-i18n.js` | **677 th / 677 en keys — 100% parity** |
| `recordings/` Hygiene | **Clean** (no stray temp files) |

---

## Phase 4 — Frontend Architecture & Mega-Component Refactoring (Completed)

### Goals & Changes

ปรับโครงสร้างฝั่ง React/TypeScript (`client/src/`) เพื่อแยก concern ระหว่าง UI, business hooks, และ declarative platform tables โดยยังคง exports, keyboard/SSE/player behavior และ `th`/`en` i18n 100% parity:

1. **Unified Frontend Platform Helpers ([client/src/lib/platforms.ts](../client/src/lib/platforms.ts) + [client/src/lib/utils.ts](../client/src/lib/utils.ts) 688 → 64 บรรทัด facade)**
   - แยก platform constants, aliases, host routing, cleaners, shortcut expanders และ formatters ไปที่ [lib/platforms.ts](../client/src/lib/platforms.ts) (567 บรรทัด)
   - เปลี่ยน `if/else` chain ที่ซ้ำกันใน `parseChannelInput` และ URL host detection เป็น lookup tables เชิงประกาศ (`ALIAS_TO_PLATFORM`, `PLATFORM_CLEANERS`, `HOST_PLATFORM_RULES`, `BATCH3_SHORTCUT_BUILDERS`)
   - คง re-exports ทั้งหมดใน [lib/utils.ts](../client/src/lib/utils.ts) (64 บรรทัด) เพื่อ compatibility เต็มรูปแบบ

2. **Settings Page Decomposition ([SettingsPage.tsx](../client/src/pages/SettingsPage.tsx): 971 → 512 บรรทัด)**
   - แยกฟอร์มแต่ละหมวดไปยัง `client/src/components/settings/`:
     - [SettingsField.tsx](../client/src/components/settings/SettingsField.tsx) (27 บรรทัด)
     - [StorageAndRecordingSection.tsx](../client/src/components/settings/StorageAndRecordingSection.tsx) (276 บรรทัด) — Storage path/cleanup, Recording/naming, Search Index
     - [EnginesAndConnectorSection.tsx](../client/src/components/settings/EnginesAndConnectorSection.tsx) (349 บรรทัด) — `yt-dlp` engine & TikTok LIVE Connector + Euler limits
     - [AlertsAndProxySection.tsx](../client/src/components/settings/AlertsAndProxySection.tsx) (130 บรรทัด) — Discord/Telegram webhooks & proxy settings

3. **Accounts & Stealth Page Decomposition ([AccountsPage.tsx](../client/src/pages/AccountsPage.tsx): 924 → 409 บรรทัด)**
   - แยก UI cards ไปยัง `client/src/components/accounts/`:
     - [StealthControlsCard.tsx](../client/src/components/accounts/StealthControlsCard.tsx) (391 บรรทัด) — Master toggle, 3-level selector, identity rotation, Proxy Kill-Switch, per-platform stealth toggles
     - [PlatformAccountsCard.tsx](../client/src/components/accounts/PlatformAccountsCard.tsx) (308 บรรทัด) — Saved accounts list, health check actions, Add Account form

4. **Stream Player & Playback Engine Hook ([StreamPlayer.tsx](../client/src/components/StreamPlayer.tsx): 788 → 322 บรรทัด)**
   - [useStreamPlayback.ts](../client/src/components/stream/useStreamPlayback.ts) (416 บรรทัด) — Custom hook สำหรับ `flv.js` / `hls.js` / native HLS / HEVC transcode fallback, autoplay unmute และ exponential retry teardown
   - [StreamUrlsPanel.tsx](../client/src/components/stream/StreamUrlsPanel.tsx) (90 บรรทัด) — Collapsible `DirectUrlsPanel`, `UrlRow`, และ `BlockedStreams` (re-exported จาก `StreamPlayer.tsx`)

5. **Chat Panel Overlays & Gift Catalog ([ChatPanel.tsx](../client/src/components/ChatPanel.tsx): 774 → 518 บรรทัด)**
   - [ChatGiftCatalog.tsx](../client/src/components/chat/ChatGiftCatalog.tsx) (124 บรรทัด) — TikTok room gift catalog drawer + filter search
   - [ChatOverlays.tsx](../client/src/components/chat/ChatOverlays.tsx) (252 บรรทัด) — Keyword highlight bar, Top Gifters, Pinned message, PK Scoreboard, Live Goal, Live Poll sticky widgets

6. **Saved Recordings Toolbar & Item Cards ([SavedRecordings.tsx](../client/src/components/SavedRecordings.tsx): 729 → 430 บรรทัด)**
   - [RecordingsToolbar.tsx](../client/src/components/recordings/RecordingsToolbar.tsx) (269 บรรทัด) — Disk pill, header actions, FTS5 chat search panel, merge controls, search/filter/sort bar
   - [RecordingItemCard.tsx](../client/src/components/recordings/RecordingItemCard.tsx) (231 บรรทัด) — Recording card row, inline title/notes editor, dropdown actions

### Phase 4 Before → After Line Counts

| File | Before (Lines) | After (Lines) | Extracted Modules |
|---|---:|---:|---|
| [lib/utils.ts](../client/src/lib/utils.ts) | 688 | **64** | `lib/platforms.ts` (567L) |
| [SettingsPage.tsx](../client/src/pages/SettingsPage.tsx) | 971 | **512** | `components/settings/*` (4 files, 782L) |
| [AccountsPage.tsx](../client/src/pages/AccountsPage.tsx) | 924 | **409** | `components/accounts/*` (2 files, 699L) |
| [StreamPlayer.tsx](../client/src/components/StreamPlayer.tsx) | 788 | **322** | `components/stream/*` (2 files, 506L) |
| [ChatPanel.tsx](../client/src/components/ChatPanel.tsx) | 774 | **518** | `components/chat/*` (2 files, 376L) |
| [SavedRecordings.tsx](../client/src/components/SavedRecordings.tsx) | 729 | **430** | `components/recordings/*` (2 files, 500L) |

### Phase 4 Verification Results

| Check | Result |
|---|---|
| `npm run build` (`tsc -b && vite build`) | **Passed** (2,094 modules, 755ms) |
| `npm --prefix client run lint` | **0 errors, 0 warnings** |
| `check-i18n.js` | **677 th / 677 en keys — 100% parity (72 files)** |
| `npm test` (`node --test test/*.test.js`) | **103 / 103 passed** (0 failed, 16.3s) |

---

## Phase 5 — Test Suite Domain Split (Completed)

### Goals & Changes

แยกไฟล์ทดสอบขนาดใหญ่ `test/features.test.js` (เดิม 5,717 บรรทัด / 46 test cases รวมทุกโดเมนไว้ที่เดียว) ออกเป็น 6 ไฟล์ตามโดเมนภายใต้ `test/` เพื่อให้อ่านง่าย รันเฉพาะโดเมนได้ทันที และป้องกัน race condition จากไฟล์ config ร่วมกัน:

1. **Domain Test Split (`test/features.test.js` 5,717L → 6 domain suites)**
   - [test/storage-media.test.js](../test/storage-media.test.js) (827 บรรทัด, 11 tests) — Disk guard, `deleteRecordingBundle`, FFmpeg/ffprobe binaries, `parseStartTimeFromName`, audio/compress, pin/protect, sprites, faststart & TS remux, merge parts, subfolders, FTS5 search index, custom `recordingsDir`
   - [test/recorder-highlights.test.js](../test/recorder-highlights.test.js) (482 บรรทัด, 10 tests) — Settings/proxy-config agents, SSE integration, `RealtimeHighlightDetector`, `buildRecordArgs`, retry logic, `cutClip` PK durations, stderr parser, `cutLiveClipFromFile`, `wrapFetchResponse`, Auto Highlights v2
   - [test/chat-stealth-accounts.test.js](../test/chat-stealth-accounts.test.js) (365 บรรทัด, 4 tests) — `ChatSession` Schema v3 events, UI vs recorder writer refcounting, `validateCookie`/`autoMergeParts`/notifications v2, unified 5-platform Stealth Engine
   - [test/providers-core.test.js](../test/providers-core.test.js) (1,568 บรรทัด, 8 tests) — Provider Registry & Twitch, YouTube Live (InnerTube/HTML/Chat/4K/2K/adaptive pump/refresh/yt-dlp fallback), Kick LIVE & accounts, SOOP Live
   - [test/providers-extended.test.js](../test/providers-extended.test.js) (1,285 บรรทัด, 6 tests) — CHZZK, BiliBili, TwitCasting, Rumble, 17LIVE, YouNow, MixCh, RUTUBE, Generic yt-dlp adapter, `resolveYtDlp`, Douyu MD5 resolver, yt-dlp runtime / DASH / VOD / `live_chat` converter
   - [test/regressions.test.js](../test/regressions.test.js) (1,244 บรรทัด, 7 tests) — Phase 1/2/4/6 reliability & functional regressions, Audit fixes & Audit Round 2 regression suites

2. **Concurrency Safety ([package.json](../package.json))**
   - อัปเดต `"test"` script เป็น `node --test --test-concurrency=1 test/*.test.js` เพื่อป้องกัน cross-file race condition เมื่อรันทั้ง suite พร้อมกันบนไฟล์ `settings.json`, `accounts.json`, `.accounts.key`, `watchlist.json` และ `recordings/` (ยังคงรันแยกแต่ละไฟล์แบบ standalone ได้ทันที เช่น `node --test test/providers-core.test.js`)

### Full Suite Distribution (11 Test Files / 103 Tests Total)

| Test File | Lines | Tests | Domain |
|---|---:|---:|---|
| [test/storage-media.test.js](../test/storage-media.test.js) | 827 | 11 | Storage, media ops, FTS5, custom dir |
| [test/recorder-highlights.test.js](../test/recorder-highlights.test.js) | 482 | 10 | Recorder, clips, highlights v2, proxy, SSE |
| [test/chat-stealth-accounts.test.js](../test/chat-stealth-accounts.test.js) | 365 | 4 | Chat lifecycle, accounts, unified stealth |
| [test/providers-core.test.js](../test/providers-core.test.js) | 1,568 | 8 | Twitch, YouTube, Kick, SOOP providers |
| [test/providers-extended.test.js](../test/providers-extended.test.js) | 1,285 | 6 | Extended & Batch 3 providers, yt-dlp runtime |
| [test/regressions.test.js](../test/regressions.test.js) | 1,244 | 7 | Cross-phase & audit regression suites |
| [test/provider-sdk.test.js](../test/provider-sdk.test.js) | 140 | 4 | Provider Shared SDK & manifest registry |
| [test/security.test.js](../test/security.test.js) | 1,361 | 21 | Auth, CSRF, SSRF, path/SRT security |
| [test/stealth-v2.test.js](../test/stealth-v2.test.js) | 367 | 6 | Stealth v2 profiles, kill-switch, rotation |
| [test/tiktok-connector.test.js](../test/tiktok-connector.test.js) | 776 | 17 | TikTok connector & room/gift fallbacks |
| [test/release.test.js](../test/release.test.js) | 289 | 9 | Release packaging & manifest checks |

### Final Full Verification Results (Post-Phase 5)

| Check | Result |
|---|---|
| `npm test` (`node --test --test-concurrency=1 test/*.test.js`) | **103 / 103 passed** (0 failed, 30.2s) |
| Standalone file run (`node --test test/providers-core.test.js`) | **8 / 8 passed** (1.74s) |
| Backend Circular Dependency Scan (`lib/`, `routes/` — 75 files) | **0 cycles** |
| `npm run build` (`tsc -b && vite build`) | **Passed** (2,094 modules, 1.68s) |
| `npm --prefix client run lint` | **0 errors, 0 warnings** |
| `check-i18n.js` | **677 th / 677 en keys — 100% parity (72 files)** |
| `recordings/` Hygiene | **Clean** (0 stray temp files) |

---

## Post-Phase 5 — Dead Code & Stale Artifact Cleanup

ทำความสะอาดไฟล์, ฟังก์ชัน, i18n keys และโฟลเดอร์ชั่วคราวที่ไม่ได้ใช้งานจริงในโปรเจกต์:

1. **Unused UI & Stale Staging Files Removed**
   - ลบ `client/src/components/ui/popover.tsx` (0 imports ทั่วทั้งโปรเจกต์)
   - ลบ `release-dist/staging/` (~1,039.4 MB ของโฟลเดอร์ staging ชั่วคราวจาก pre-refactor packaging; สร้างใหม่ได้ทุกเมื่อด้วย `scripts/package-release.js`)

2. **Dead Helper Exports Removed**
   - [client/src/lib/chatHighlight.ts](../client/src/lib/chatHighlight.ts): ลบ `clearKeywords` และ `findMatches` ที่ไม่ถูกใช้งาน
   - [client/src/lib/api.ts](../client/src/lib/api.ts): ลบ `logoutAuth` และ `getRecordingTags` ที่ไม่ถูกเรียกใช้งานใน `client/src/` (backend routes `POST /api/auth/logout` ใน [server.js](../server.js) และ `GET /api/tags/:recording` ใน [routes/highlights.js](../routes/highlights.js) ยังคงอยู่)
   - [lib/realtime-highlights.js](../lib/realtime-highlights.js): ลบ `detectors` registry / `getOrCreate` / `get` / `remove` ที่ไม่ได้ใช้งาน (คง export `RealtimeHighlightDetector`)

3. **Unused i18n Keys Cleaned ([client/src/lib/i18n.tsx](../client/src/lib/i18n.tsx))**
   - ลบ 41 keys ที่ไม่ถูกอ้างอิงใน `client/src/` จากทั้ง `th` และ `en` (รวม 82 รายการ — ลดจาก 677 → **636 keys/ภาษา**) พร้อมตรวจ parity 100%

4. **Follow-up Audit Fix (Chat Registry Auto-Eviction)**
   - [lib/chat.js](../lib/chat.js): เพิ่ม unified `state === 'closed'` auto-eviction listener ใน `chatEvents` สำหรับทุก chat platform ทั้ง 7 แพลตฟอร์ม (สอดคล้องกับ `onAutoClose` ของ TikTok) พร้อม regression test ใน [test/chat-stealth-accounts.test.js](../test/chat-stealth-accounts.test.js)

5. **Post-Cleanup Verification**
   - `npm run build`: **Passed** (`2,094 modules`, 932ms)
   - `npm --prefix client run lint`: **0 errors, 0 warnings**
   - `check-i18n.js`: **636 th / 636 en keys — 100% parity (71 files)**
   - `npm test`: **104 / 104 passed** (0 failed, 29.6s)

---

## How to Add a New Platform (Post-Phase 5 Guide)

1. **สร้างไฟล์ `lib/providers/<id>.js`** โดยใช้ Shared SDK:
   - `createProviderHttpClient({ platform, label, referer, origin, isAllowedHost })`
   - `createProviderCache({ ttlMs, normalizeKey })`
   - `createYtDlpFetcher(...)` (ถ้าต้องการ fallback)
   - `resolveHlsPlaylist(...)`, `isLive`, `extractStreamUrls`, `pickPreferredStream`, `hasStreamUrls`, `buildStandardSummary`
2. **ถ้ามี Live Chat** ให้สร้าง `lib/providers/chat/<id>-chat.js` แบบ factory `create<Name>ChatSession(deps)` และ export `ChatSession` ใน provider
3. **ใส่ Manifest Metadata** ใน `module.exports`:
   ```js
   module.exports = {
     id: 'myplat',
     label: 'MyPlatform',
     referer: 'https://myplat.tv/',
     aliases: ['mp'],
     hosts: ['myplat.tv'],
     exactHosts: [],
     capabilities: { chat: true },
     ChatSession: MyPlatChatSession, // ถ้า capabilities.chat === true
     normalizeUsername, fetchLiveStatus, isLive, extractStreamUrls,
     pickPreferredStream, hasStreamUrls, buildSummary, invalidateCache,
   };
   ```
4. **Register ใน [lib/providers/index.js](../lib/providers/index.js)** เพียงเพิ่ม `myplat` เข้า `PROVIDERS` — `normalizePlatform`, `parseChannelInput`, `CHAT_SUPPORTED_PLATFORMS`, และ `lib/chat.js` dispatch จะทำงานให้อัตโนมัติ
5. *(Security/UI Checklist)* เพิ่ม CDN domains ใน [lib/utils/network.js](../lib/utils/network.js), stealth list ใน [lib/settings.js](../lib/settings.js), และตัว clean/metadata ฝั่ง client ใน [lib/platforms.ts](../client/src/lib/platforms.ts), [platformsCatalog.ts](../client/src/lib/platformsCatalog.ts) และ [PlatformIcon.tsx](../client/src/components/PlatformIcon.tsx)
