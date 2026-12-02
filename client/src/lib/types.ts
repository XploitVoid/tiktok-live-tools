export type Platform =
  | 'tiktok'
  | 'twitch'
  | 'youtube'
  | 'kick'
  | 'soop'
  | 'chzzk'
  | 'bilibili'
  | 'twitcast'
  | 'rumble'
  | '17live'
  | 'younow'
  | 'mixch'
  | 'rutube'
  | 'ytdlp'

export interface Owner {
  nickname?: string
  uniqueId?: string
  verified?: boolean
  followers?: number
  avatarThumb?: string
}

export interface StreamData {
  hls?: string
  hlsByQuality?: Record<string, string>
  audioByQuality?: Record<string, string>
  flv?: Record<string, string>
  cmaf?: Record<string, string>
  hevc?: {
    hls?: Record<string, string>
    flv?: Record<string, string>
    cmaf?: Record<string, string>
  }
  qualities?: { name: string; sdkKey: string; level?: number }[]
  hevcQualities?: { name: string; sdkKey: string; level?: number }[]
}

export interface CheckResult {
  platform?: Platform
  username: string
  roomId?: string | null
  live: boolean
  isVod?: boolean
  durationSec?: number | null
  hasLiveChatReplay?: boolean
  subtitleLangs?: string[]
  streamsAvailable?: boolean
  authenticated?: boolean
  stealth?: boolean
  title?: string
  coverUrl?: string
  viewerCount?: number
  startedAtUnix?: number
  liveRoomMode?: string
  streamsBlockedReason?: string
  owner?: Owner
  streams?: StreamData
}

export interface RecordJob {
  id: number
  platform?: Platform
  username: string
  kind: string
  quality: string
  file: string
  startedAt: number
  exited: boolean
  exitedAt?: number
  exitCode?: number
  sizeBytes?: number
  retryCount?: number
  part?: number
  recordChat?: boolean
  format?: 'mp4' | 'ts'
  stats?: {
    outTime: string | null
    bitrate: string | null
    speed: string | null
    fps: number | null
  } | null
  lastErr?: string
}

export interface SpriteMeta {
  intervalSec: number
  cols: number
  rows: number
  tileWidth: number
  tileHeight: number
  durationSec: number
}

export interface RecordingFile {
  name: string
  platform?: Platform
  sizeBytes: number
  mtime?: number
  hasEvents: boolean
  highlightCount?: number
  clipCount?: number
  durationSec?: number | null
  vcodec?: string | null
  width?: number | null
  height?: number | null
  fps?: number | null
  thumbUrl?: string | null
  spriteUrl?: string | null
  spriteMeta?: SpriteMeta | null
  protected?: boolean
  displayTitle?: string | null
  notes?: string
}

export interface WatchEntry {
  platform?: Platform
  username: string
  quality?: string
  autoRecord: boolean
  audioOnly?: boolean
  audioBitrate?: string | null
  recordChat?: boolean
  priority?: 'high' | 'normal'
  accountId?: string | null
  minViewers?: number | null
  scheduleStart?: string | null
  scheduleEnd?: string | null
  lastStatus?: string
  lastError?: string | null
  lastChangedAt?: number
  lastViewerCount?: number
  lastTitle?: string
}

export interface WatchData {
  pollSeconds: number
  list: WatchEntry[]
}

export interface WatchEvent {
  id: number
  ts: number
  type: string
  platform?: Platform
  username: string
  title?: string
  viewerCount?: number
  quality?: string
  file?: string
  error?: string
}

export interface ChatTopGifter {
  user: { uniqueId?: string; nickname?: string; userId?: string; profilePictureUrl?: string }
  score: number
  rank: number
}

export interface TikTokGiftItem {
  id: string
  name: string
  diamondCount: number
  type: number
  describe?: string
  imageUrl?: string | null
}

export interface EulerRateLimitsResponse {
  ok: boolean
  configured: boolean
  basePath?: string | null
  limits: Record<string, unknown> | null
}

export interface ChatEvent {
  id: number
  ts: number
  type: string
  comment?: string
  msgId?: string
  user?: { nickname?: string; uniqueId?: string; userId?: string; profilePictureUrl?: string }
  roles?: {
    anchor?: boolean
    moderator?: boolean
    subscriber?: boolean
    follower?: boolean
    giftGiver?: boolean
  }
  atUser?: { uniqueId?: string; nickname?: string; userId?: string; profilePictureUrl?: string }
  giftId?: string
  giftName?: string
  giftImageUrl?: string
  toUser?: { uniqueId?: string; nickname?: string; userId?: string; profilePictureUrl?: string }
  repeatCount?: number
  diamondCount?: number
  likeCount?: number
  label?: string
  roomId?: string
  error?: string
  topGifters?: ChatTopGifter[]
  totalUser?: number
  suspended?: boolean
  // PK / link-mic battle (from linkMicBattle / linkMicArmies)
  battleId?: string
  battleUsers?: { uniqueId?: string; nickname?: string; profilePictureUrl?: string; userId?: string }[]
  teams?: { teamId: string; score: number; hostRank: number }[]
  totalDiamondCount?: number
  taskType?: number | string | null
  result?: number | string | null
  reason?: number | string | null
  msgType?: number | string | null
  // Envelope / treasure box
  treasureBoxData?: unknown
  envelopeInfo?: unknown
  // Live intro
  introText?: string
  host?: { uniqueId?: string; nickname?: string; profilePictureUrl?: string }
  // Emote
  emotes?: { emoteId: string; imageUrl: string | null }[]
  // Caption / subtitle
  text?: string
  lang?: string | null
  definite?: boolean
  // Room pin
  action?: string
  pinnedText?: string | null
  pinnedUser?: { uniqueId?: string; nickname?: string; profilePictureUrl?: string } | null
  operator?: { uniqueId?: string; nickname?: string; profilePictureUrl?: string } | null
  method?: string | null
  pinId?: string | null
  displayDuration?: number | null
  // Rank update / rank text
  updates?: { rankType: string | null; ownerRank: string | null; showAnimation: boolean }[]
  before?: string
  after?: string
  // Goal update
  description?: string
  contributor?: string
  progress?: number
  target?: number
  contributeCount?: number
  contributeScore?: number
  // Moderation / delete / control / notices / cohost
  msgIds?: string[]
  userIds?: string[]
  status?: 'paused' | 'resumed'
  tips?: string
  actionType?: number | string | null
  scene?: string | null
  source?: string
  kind?: string
  guestCount?: number
  totalFanTickets?: number
  closeRoom?: boolean
  // New Schema v3 events
  joined?: boolean
  pollId?: string | null
  title?: string
  ended?: boolean
  options?: { text: string; votes: number }[]
  productNumber?: number | null
  price?: string
}

export interface AppSettings {
  recordingsDir?: string
  effectiveRecordingsDir?: string
  defaultRecordingsDir?: string
  minFreeGb: number
  maxRecordingsGb: number
  retentionDays: number
  segmentMinutes: number
  autoRetryRecord: boolean
  autoMergeParts: boolean
  stalledTimeoutSec: number
  defaultAudioBitrate: string | null
  organizeByCreator: boolean
  filenameTemplate: string
  recordFormat: 'mp4' | 'ts'
  hasProxy: boolean
  proxyPreview: string
  hasDiscordWebhook: boolean
  discordWebhookPreview: string
  hasTelegram: boolean
  hasTelegramToken?: boolean
  telegramBotPreview: string
  telegramChatId: string
  ytdlpJsRuntime?: boolean
  ytdlpImpersonate?: string
  ytdlpChannel?: 'stable' | 'nightly'
  ytdlpCookiesFromBrowser?: string
  ytdlpExtractorArgs?: string
  ytdlpLiveFromStart?: boolean
  ytdlpAllowVod?: boolean
  ytdlpDownloadSubtitles?: boolean
  tiktokProcessInitialData?: boolean
  tiktokExtendedGiftInfo?: boolean
  tiktokUseMobileWs?: boolean
  notifyOnPkStart?: boolean
  notifyOnStreamSuspended?: boolean
  notifyBigGiftDiamonds?: number
}

export interface YtDlpStatus {
  installed: boolean
  path: string | null
  isProjectLocal: boolean
  version: string | null
  channel: 'stable' | 'nightly'
  jsRuntime: boolean
  impersonate: string
  cookiesFromBrowser: string
  extractorArgs: string
  liveFromStart: boolean
  allowVod: boolean
  downloadSubtitles: boolean
  pluginsDir: string
  pluginCount: number
}

export interface SearchIndexStatus {
  available: boolean
  recordingsIndexed: number
  chatMessagesIndexed: number
  dbBytes: number
}

export interface AccountHealth {
  status: 'valid' | 'expired' | 'unknown'
  checkedAt: number
  username: string | null
  reason: string | null
}

export interface DiskStatus {
  freeBytes: number | null
  totalBytes: number | null
  recordingsBytes: number
  minFreeBytes: number
  maxRecordingsBytes: number | null
  lowSpace: boolean
  recordingsDir?: string
  defaultRecordingsDir?: string
  isCustomDir?: boolean
  pathAccessible?: boolean
}

export interface StorageDrive {
  path: string
  label: string
  freeBytes: number | null
  totalBytes: number | null
}

export interface StorageBrowseResult {
  platform: string
  drives: StorageDrive[]
  currentPath: string
  parentPath: string | null
  canSelectCurrent: boolean
  selectBlockedReason: string | null
  defaultRecordingsDir: string
  activeRecordingsDir: string
  directories: { name: string; path: string }[]
}

export interface SettingsResponse {
  settings: AppSettings
  disk: DiskStatus
}

export interface ChatPollResult {
  platform?: Platform
  state: string
  error?: string | null
  viewerCount?: number
  topGifters?: ChatTopGifter[]
  canSend?: boolean
  events?: ChatEvent[]
}

export interface ReplayData {
  platform?: Platform
  username?: string | null
  startMs?: number
  eventCount?: number
  eventsExists?: boolean
  hasCaptions?: boolean
  sizeBytes?: number
  protected?: boolean
  displayTitle?: string | null
  notes?: string
  spriteUrl?: string | null
  spriteMeta?: SpriteMeta | null
  events?: (ChatEvent & { t?: number })[]
}

export interface HighlightCandidate {
  id: string
  startSec: number
  endSec: number
  peakSec?: number
  score: number
  peakScore: number
  baseline: number
  ratio: number
  confidence?: number
  reason: 'gift_spike' | 'chat_spike' | 'sub_spike' | 'audio_spike' | 'activity_spike' | 'pk_battle'
  mood?: 'funny' | 'hype' | 'shock' | 'love' | 'gift' | 'sub' | 'pk' | 'audio' | 'activity'
  hasAudioPeak?: boolean
  pk?: {
    battleId?: string | null
    opponents: string[]
    durationSec: number
    explicitEnd: boolean
  }
  summary: {
    chats: number
    gifts: number
    likes: number
    diamonds: number
    follows: number
    shares: number
    subscribes?: number
    uniqueUsers?: number
    topGift?: { name: string; count: number } | null
    topUser?: { name: string; score: number; avatar?: string | null } | null
    topKeywords?: string[]
    sampleQuotes?: { user: string; text: string }[]
  }
}

export interface HighlightClip {
  name: string
  sizeBytes: number
  mtime: number
  startSec: number | null
  durSec: number | null
}

export interface HighlightsData {
  recording: string
  analyzed: boolean
  analyzedAt: number | null
  candidates: HighlightCandidate[]
  stats: {
    totalEvents?: number
    durationSec?: number
    bucketCount?: number
    spikeBuckets?: number
    pkWindows?: number
    audioPeaksCount?: number
    audioAnalyzed?: boolean
    sensitivity?: 'strict' | 'balanced' | 'sensitive'
    usedFallback?: boolean
  } | null
  usedFallback?: boolean
  clips: HighlightClip[]
}

// ── Leaderboard / top supporters ──
export interface LeaderboardUser {
  uniqueId: string | null
  nickname: string
  avatar: string | null
  chats: number
  gifts: number
  diamonds: number
  likes: number
  follows: number
  shares: number
  score: number
  topGiftName: { name: string; count: number } | null
}

export interface GiftBreakdown {
  name: string
  count: number
  diamonds: number
}

export interface LeaderboardData {
  ok: boolean
  recording: string
  startMs: number | null
  totals: {
    diamonds: number
    chats: number
    gifts: number
    likes: number
    follows: number
    shares: number
    uniqueUsers: number
    eventCount: number
  }
  giftSummary: GiftBreakdown[]
  overall: LeaderboardUser[]
  topGifters: LeaderboardUser[]
  topChatters: LeaderboardUser[]
  topLikers: LeaderboardUser[]
  topFollowers: LeaderboardUser[]
}

// ── Gift Economy / Analytics ──
export interface GiftEconomyData {
  ok: boolean
  recording: string
  durationSec: number
  bucketSec: number
  giftHeatmap: number[]
  chatHeatmap: number[]
  totals: {
    diamonds: number
    gifts: number
    avgDiamondPerMin: number
    peakMomentSec: number
    peakDiamonds: number
  }
  giftBreakdown: GiftBreakdown[]
}

export interface WordFrequencyData {
  ok: boolean
  recording: string
  totalMessages: number
  phrases: { word: string; count: number; pct: number }[]
}
