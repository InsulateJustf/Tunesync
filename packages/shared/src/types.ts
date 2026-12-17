import type {
  AiProviderMode,
  AuthHealthStatus,
  AutoBackupSettings,
  CanonicalTrack,
  ClassifierSource,
  DeadTrackMonitorSettings,
  DeadTrackReason,
  DeadTrackStatus,
  LibraryAuditCategory,
  LibraryAuditScope,
  LibraryCoverageFilter,
  MappingStatus,
  MatchCandidate,
  ParsedTransferTrack,
  Platform,
  ReviewBucket,
  ReviewReason,
  SyncMode,
  SyncRunStatus,
  TrackDecade,
  TrackLanguage,
  TrackVersionType,
  VersionPolicy,
  VersionPriorityType,
  VideoMatchOptions,
} from './schemas.js';

export interface PlatformAccountDto {
  id: string;
  platform: Platform;
  displayName: string;
  storefront: string | null;
  authMode: string;
  serverUrl?: string | null;
  hasWebSearchToken?: boolean;
  healthStatus: AuthHealthStatus;
  healthMessage: string | null;
  lastCheckedAt: number | null;
  sortOrder?: number;
  createdAt: number;
  cookieSanitizeSummary?: {
    keptKeys: string[];
    strippedKeys: string[];
    keptCount: number;
    strippedCount: number;
  };
}

export interface PlaylistSummary {
  id: string;
  name: string;
  description?: string;
  trackCount?: number;
  coverUrl?: string;
  isPublic?: boolean;
  ownerName?: string;
  editable?: boolean;
}

export interface RuleSourceDto {
  accountId: string;
  platform: Platform;
  accountName?: string;
  playlistId: string;
  playlistName: string | null;
  trackCount?: number | null;
}

export interface SyncRuleDto {
  id: string;
  name: string;
  sourceAccountId: string;
  sourcePlatform: Platform;
  sourcePlaylistId: string;
  sourcePlaylistName: string | null;
  extraSources?: RuleSourceDto[];
  sources?: RuleSourceDto[];
  targetAccountId: string;
  targetPlatform: Platform;
  targetPlaylistId: string;
  targetPlaylistName: string | null;
  syncMode: SyncMode;
  versionPolicy: VersionPolicy;
  versionPriorities?: VersionPriorityType[] | null;
  strictVersionOnly?: boolean;
  reviewOnVersionFallback?: boolean;
  pollIntervalMinutes: number;
  enabled: boolean;
  notes?: string | null;
  skipInstrumental?: boolean;
  skipRemix?: boolean;
  skipNonMusic?: boolean;
  excludeKeywords?: string | null;
  deleteCircuitRatio?: number;
  notFoundRetryDays?: number;
  videoOptions?: VideoMatchOptions | null;
  sortOrder?: number;
  lastRunAt: number | null;
  lastRunStatus: SyncRunStatus | null;
  isRunning?: boolean;
  sourceTrackCount?: number | null;
  targetTrackCount?: number | null;
  syncedCount?: number;
  diffUpdatedAt?: number | null;
  createdAt: number;
}

export interface ReviewItemDto {
  id: string;
  mappingId: string;
  ruleId: string;
  ruleName: string;
  direction?: 'FORWARD' | 'REVERSE';
  sourceTrack: CanonicalTrack;
  selectedTargetTrack: CanonicalTrack | null;
  candidates: MatchCandidate[];
  reason: ReviewReason;
  matchReason: string | null;
  matchScore?: number;
  bucket?: ReviewBucket;
  resolved: boolean;
  createdAt: number;
}

export interface ReviewListResponseDto {
  items: ReviewItemDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  bucket: ReviewBucket;
  counts: {
    actionable: number;
    unmatched: number;
    resolved: number;
  };
}

export type ReviewTriageDecision =
  | 'AUTO_APPROVE'
  | 'AUTO_RESOLVE_DEGRADED'
  | 'AUTO_ARCHIVE_UNMATCHED'
  | 'KEEP_FOR_HUMAN';

export interface ReviewAiTriageItemDto {
  reviewId: string;
  ruleName: string;
  sourceTitle: string;
  sourceArtists: string[];
  decision: ReviewTriageDecision;
  candidateIndex: number | null;
  candidateTitle?: string;
  candidateArtists?: string[];
  confidence: number;
  usedAi: boolean;
  reason: string;
  applied?: boolean;
  error?: string;
}

export interface ReviewAiTriageResultDto {
  dryRun: boolean;
  aiAvailable: boolean;
  aiUsed: boolean;
  aiModel?: string;
  scanned: number;
  autoApproveCount: number;
  autoResolveDegradedCount: number;
  autoArchiveUnmatchedCount: number;
  keepForHumanCount: number;
  appliedApprovedCount: number;
  appliedArchivedCount: number;
  failedCount: number;
  items: ReviewAiTriageItemDto[];
}

export interface SyncRunDto {
  id: string;
  ruleId: string;
  ruleName?: string;
  dryRun: boolean;
  status: SyncRunStatus;
  addedCount: number;
  removedCount?: number;
  degradedCount: number;
  reviewCount: number;
  notFoundCount: number;
  skippedCount: number;
  errorMessage: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface TrackMappingDto {
  id: string;
  ruleId: string;
  ruleName: string;
  sourceTrack: CanonicalTrack;
  targetTrack: CanonicalTrack | null;
  status: MappingStatus;
  matchScore: number;
  matchReason: string | null;
  lastSyncedAt: number;
}

export interface PaginatedMappingsDto {
  items: TrackMappingDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface DryRunTrackPreview {
  sourceTrack: CanonicalTrack;
  sourceVersion: TrackVersionType;
  desiredVersion: TrackVersionType | 'ANY';
  status: MappingStatus;
  selectedCandidate: MatchCandidate | null;
  candidates: MatchCandidate[];
  reason: string;
  alreadyInTarget?: boolean;
}

export interface DryRunResultDto {
  ruleId: string;
  totalSourceTracks: number;
  pendingCount: number;
  crossSourceDedupCount?: number;
  sourceBreakdown?: Array<{
    accountId: string;
    platform: Platform;
    playlistId: string;
    playlistName: string | null;
    rawCount: number;
  }>;
  summary: {
    synced: number;
    degraded: number;
    needsReview: number;
    notFound: number;
    alreadySynced: number;
    toRemove?: number;
  };
  items: DryRunTrackPreview[];
  toRemoveTracks?: CanonicalTrack[];
}

export interface RuleDiffTrackItem {
  track: CanonicalTrack;
  mappingStatus?: MappingStatus | 'UNSYNCED';
  matchReason?: string | null;
  note?: string;
  /** True when sync_track_mappings says SYNCED/DEGRADED but the track is currently missing from target playlist */
  missingOnTarget?: boolean;
  mappedTargetTrackId?: string | null;
}

export interface RuleDiffDuplicateItem {
  track: CanonicalTrack;
  side: 'SOURCE' | 'TARGET';
  matchedCounterpart: CanonicalTrack;
  primarySameSideTrack?: CanonicalTrack;
  sameTrackIdDuplicate?: boolean;
  reason: string;
}

export interface RuleDiffDto {
  ruleId: string;
  ruleName: string;
  sourceAccountId: string;
  targetAccountId: string;
  sourcePlaylistId: string;
  targetPlaylistId: string;
  sourcePlatform: Platform;
  targetPlatform: Platform;
  sourcePlaylistName: string;
  targetPlaylistName: string;
  sources?: RuleSourceDto[];
  crossSourceDedupCount?: number;
  sourceCount: number;
  targetCount: number;
  matchedCount: number;
  duplicateInSourceCount?: number;
  duplicateInTargetCount?: number;
  duplicateInSource?: RuleDiffDuplicateItem[];
  duplicateInTarget?: RuleDiffDuplicateItem[];
  onlyInSource: RuleDiffTrackItem[];
  onlyInTarget: RuleDiffTrackItem[];
  checkedAt: number;
}

export interface SyncProgressEvent {
  type: 'sync_started' | 'track_processed' | 'sync_finished' | 'sync_error' | 'heartbeat';
  ruleId?: string;
  runId?: string;
  dryRun?: boolean;
  processed?: number;
  total?: number;
  trackTitle?: string;
  status?: MappingStatus | SyncRunStatus;
  message?: string;
  timestamp: number;
}

export interface VersionClassification {
  versionType: TrackVersionType;
  confidence: number;
  source: ClassifierSource;
  reason: string;
}

export interface BackupImportResultDto {
  mode: 'merge' | 'replace';
  imported: {
    accounts: number;
    rules: number;
    mappings: number;
    snapshots: number;
    reviews: number;
    trackCache: number;
    runs: number;
    settingsRestored: boolean;
  };
  credentialsRestored: number;
  accountsNeedingReauth: number;
  message: string;
}

export type UserRole = 'admin' | 'member';

export interface AuthUserSummaryDto {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
}

export interface UserDto {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  disabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AuthStatusDto {
  enabled: boolean;
  authenticated: boolean;
  managedByEnv: boolean;
  hasPassword: boolean;
  multiUserEnabled?: boolean;
  currentUser?: AuthUserSummaryDto | null;
}

export interface AutoBackupRunRecord {
  id: string;
  trigger: 'SCHEDULED' | 'MANUAL';
  startedAt: number;
  finishedAt: number;
  status: 'SUCCESS' | 'PARTIAL' | 'FAILED';
  fileName: string;
  encrypted: boolean;
  includeCredentials: boolean;
  sizeBytes: number;
  localPath: string | null;
  localPrunedCount: number;
  webdavUploaded: boolean;
  webdavRemoteUrl: string | null;
  webdavPrunedCount: number;
  errorMessage: string | null;
}

export interface LocalBackupFileDto {
  fileName: string;
  sizeBytes: number;
  modifiedAt: number;
  encrypted: boolean;
  includeCredentials: boolean;
}

export interface AutoBackupStatusDto {
  settings: AutoBackupSettings;
  nextRunAt: number | null;
  running: boolean;
  lastRun: AutoBackupRunRecord | null;
  history: AutoBackupRunRecord[];
  localFiles: LocalBackupFileDto[];
  resolvedLocalDir: string;
}

export interface DeadTrackFindingDto {
  id: string;
  accountId: string;
  accountName: string;
  platform: Platform;
  playlistId: string;
  playlistName: string;
  trackId: string;
  track: CanonicalTrack;
  reason: DeadTrackReason;
  detail: string | null;
  status: DeadTrackStatus;
  firstDetectedAt: number;
  lastDetectedAt: number;
  resolvedAt: number | null;
  replacementTrack: CanonicalTrack | null;
  replacementAccountId: string | null;
  replacementPlaylistId: string | null;
  replacementPlaylistName: string | null;
}

export interface DeadTrackScanRecord {
  id: string;
  trigger: 'SCHEDULED' | 'MANUAL';
  startedAt: number;
  finishedAt: number;
  status: 'SUCCESS' | 'PARTIAL' | 'FAILED';
  playlistsScanned: number;
  tracksScanned: number;
  deadFoundCount: number;
  newDeadCount: number;
  recoveredCount: number;
  duplicateTracksFound?: number;
  upgradeFindingsCount?: number;
  errorMessage: string | null;
}

export interface DeadTrackMonitorStatusDto {
  settings: DeadTrackMonitorSettings;
  nextRunAt: number | null;
  running: boolean;
  lastScan: DeadTrackScanRecord | null;
  history: DeadTrackScanRecord[];
  summary: {
    open: number;
    replaced: number;
    ignored: number;
    recovered: number;
    total: number;
    byPlatform: Partial<Record<Platform, number>>;
  };
}

export interface DeadTrackAlternativesDto {
  finding: DeadTrackFindingDto;
  targetAccountId: string;
  targetPlatform: Platform;
  targetAccountName: string;
  targetPlaylistId?: string | null;
  alreadyInTargetPlaylist?: boolean;
  queryUsed: string;
  candidates: MatchCandidate[];
}

export interface DeadTrackReplaceResultDto {
  finding: DeadTrackFindingDto;
  removedOriginal: boolean;
  alreadyExisted?: boolean;
  warning?: string;
  message: string;
}

export interface MusicBrainzTestResultDto {
  ok: boolean;
  latencyMs: number;
  message: string;
  sampleMbid?: string;
}

export interface DiscogsSettingsDto {
  username: string;
  hasToken: boolean;
}

export interface DiscogsFolderDto {
  id: number;
  name: string;
  count: number;
}

export type TransferMatchStatus = 'MATCHED' | 'ALREADY_EXISTS' | 'NEEDS_REVIEW' | 'NOT_FOUND';

export interface TransferParseResultDto {
  sourceType: 'file' | 'share_link' | 'discogs';
  detectedFormat: string;
  detectedPlatform?: Platform | 'qishui' | 'discogs' | null;
  playlistName: string;
  resolvedUrl?: string;
  tracks: ParsedTransferTrack[];
  availablePlaylists?: Array<{ name: string; trackCount: number }>;
  warnings: string[];
}

export interface TransferMatchItemDto {
  input: ParsedTransferTrack;
  status: TransferMatchStatus;
  selectedCandidate: MatchCandidate | null;
  candidates: MatchCandidate[];
  reason: string;
  aiReranked?: boolean;
}

export interface TransferMatchResultDto {
  targetAccountId: string;
  targetPlatform: Platform;
  targetPlaylistId: string | null;
  aiMode?: AiProviderMode;
  aiUsedCount?: number;
  musicBrainzEnrichedCount?: number;
  summary: {
    total: number;
    matched: number;
    alreadyExists: number;
    needsReview: number;
    notFound: number;
  };
  items: TransferMatchItemDto[];
}

export interface TransferCommitResultDto {
  targetAccountId: string;
  targetPlatform: Platform;
  targetPlaylistId: string;
  targetPlaylistName: string;
  addedCount: number;
  skippedExistingCount: number;
  createdPlaylist: boolean;
  message: string;
}

export interface TransferExportResultDto {
  fileName: string;
  mimeType: string;
  content: string;
  trackCount: number;
}

export interface MissingTrackWebhookPayload {
  event: 'tunesync.tracks_missing';
  timestamp: number;
  rule: {
    id: string;
    name: string;
    targetPlatform: Platform;
    targetAccountId: string;
    targetPlaylistId: string;
    targetPlaylistName: string | null;
  };
  missingCount: number;
  tracks: Array<{
    title: string;
    artists: string[];
    album?: string;
    durationMs?: number;
    isrc?: string;
    sourcePlatform: Platform;
    sourceTrackId: string;
  }>;
}

export interface RuleRetryNotFoundResultDto {
  ruleId: string;
  ruleName: string;
  scannedLibrary: boolean;
  scanMessage?: string;
  clearedCooldownCount: number;
  run: SyncRunDto;
  message: string;
}

export interface AccountRetryNotFoundResultDto {
  accountId: string;
  platform: Platform;
  scannedLibrary: boolean;
  scanMessage?: string;
  rulesTriggered: number;
  totalAdded: number;
  results: Array<{
    ruleId: string;
    ruleName: string;
    status: SyncRunStatus;
    addedCount: number;
    notFoundCount: number;
    error?: string;
  }>;
  message: string;
}

// =============================================================================
// Phase 4.1: My Library & Multi-Source Lyrics
// =============================================================================

export interface LibraryTrackMappingBadge {
  ruleId: string;
  ruleName: string;
  targetPlatform: Platform;
  targetPlaylistName: string | null;
  status: string;
}

export interface LibraryTrackVariantDto {
  cacheKey: string;
  platform: Platform;
  trackId: string;
  title: string;
  artists: string[];
  album?: string;
  durationMs?: number;
  isrc?: string;
  previewUrl?: string;
  coverUrl?: string;
  externalUrl?: string;
  versionType: TrackVersionType;
  mappedPlatforms: Platform[];
  isDead: boolean;
  deadReason?: string | null;
}

export interface LibraryTrackDto {
  cacheKey: string;
  platform: Platform;
  trackId: string;
  title: string;
  artists: string[];
  album?: string;
  releaseDate?: string;
  durationMs?: number;
  isrc?: string;
  previewUrl?: string;
  coverUrl?: string;
  externalUrl?: string;
  versionType: TrackVersionType;
  classifierSource: string;
  versionConfidence: number;
  updatedAt: number;
  isDead: boolean;
  deadReason?: string | null;
  rules: Array<{ id: string; name: string; playlistName: string | null }>;
  mappedPlatforms: Platform[];
  mappings: LibraryTrackMappingBadge[];
  otherVersions: LibraryTrackVariantDto[];
  tags: string[];
  starred: boolean;
  archived: boolean;
  language: TrackLanguage;
  decade: TrackDecade;
  hasMissingTarget?: boolean;
  matchedLyricSnippet?: string;
}

export interface LibraryListResponseDto {
  items: LibraryTrackDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface LibraryFiltersDto {
  totalTracks: number;
  platforms: Array<{ platform: Platform; count: number }>;
  accounts: Array<{
    id: string;
    platform: Platform;
    displayName: string;
    trackCount: number;
  }>;
  rules: Array<{
    id: string;
    name: string;
    sourcePlatform: Platform;
    targetPlatform: Platform;
    sourcePlaylistName: string | null;
    targetPlaylistName: string | null;
    trackCount: number;
  }>;
  versions: Array<{ versionType: TrackVersionType; count: number }>;
  tags: Array<{ tag: string; count: number }>;
  languages: Array<{ language: TrackLanguage; count: number }>;
  decades: Array<{ decade: TrackDecade; count: number }>;
  starredCount: number;
  archivedCount: number;
  singlePlatformCount: number;
  multiPlatformCount: number;
  missingTargetCount: number;
  coverageFilter?: LibraryCoverageFilter;
}

export interface LibraryArtistSummaryDto {
  artist: string;
  trackCount: number;
  albumCount: number;
  platforms: Platform[];
  coverUrl?: string;
  starredCount: number;
  deadCount: number;
  missingTargetCount: number;
  tags: string[];
  sampleTracks: string[];
}

export interface LibraryArtistsResponseDto {
  items: LibraryArtistSummaryDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface LibraryAlbumSummaryDto {
  album: string;
  artists: string[];
  releaseDate?: string;
  decade: TrackDecade;
  trackCount: number;
  platforms: Platform[];
  coverUrl?: string;
  starredCount: number;
  deadCount: number;
  missingTargetCount: number;
  tags: string[];
  sampleTracks: string[];
}

export interface LibraryAlbumsResponseDto {
  items: LibraryAlbumSummaryDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface LibraryBatchOrganizeResultDto {
  ok: boolean;
  updatedCount: number;
  allTags: Array<{ tag: string; count: number }>;
}

export interface LibraryAddToPlaylistResultDto {
  ok: boolean;
  addedCount: number;
  skippedCount: number;
  failedCount: number;
  details: Array<{
    cacheKey: string;
    title: string;
    status: 'ADDED' | 'SKIPPED' | 'NOT_FOUND' | 'FAILED';
    message?: string;
  }>;
}

export interface LibraryAutoTagResultDto {
  ok: boolean;
  taggedCount: number;
  tagsAdded: string[];
  usedAi: boolean;
}

export interface LyricLineDto {
  timeMs: number;
  text: string;
  translation?: string;
}

export type LyricsSource = 'LRCLIB' | 'NETEASE' | 'QQMUSIC' | 'NONE';

export interface TrackLyricsDto {
  found: boolean;
  cached: boolean;
  source: LyricsSource;
  instrumental?: boolean;
  synced: boolean;
  lines: LyricLineDto[];
  plainLyrics?: string;
  translatedLyrics?: string;
  message?: string;
}

export interface TrackPreviewResolveDto {
  found: boolean;
  previewUrl: string | null;
  source: 'CACHE' | 'DEEZER' | 'ITUNES' | 'NONE';
  coverUrl?: string | null;
}

// =============================================================================
// Phase 4.3: Library Insights & Analytics
// =============================================================================

export type InsightsRange = '7d' | '30d' | 'all';

export interface InsightsOverviewDto {
  range: InsightsRange;
  generatedAt: number;
  summary: {
    totalCachedTracks: number;
    totalAccounts: number;
    activeAccounts: number;
    totalRules: number;
    enabledRules: number;
    totalMappings: number;
    syncedMappings: number;
    degradedMappings: number;
    reviewMappings: number;
    notFoundMappings: number;
    overallMatchRate: number;
    openDeadTracks: number;
    totalRunsInRange: number;
    totalAddedInRange: number;
    avgRunDurationMs: number;
  };
  platformCoverage: Array<{
    platform: Platform;
    cachedTracks: number;
    totalMappings: number;
    synced: number;
    degraded: number;
    needsReview: number;
    notFound: number;
    matchRate: number;
    openDeadTracks: number;
  }>;
  topArtists: Array<{
    artist: string;
    trackCount: number;
    platforms: Platform[];
  }>;
  versionDistribution: Array<{
    versionType: TrackVersionType;
    count: number;
    percentage: number;
  }>;
  copyrightGaps: Array<{
    platform: Platform;
    notFoundCount: number;
    openDeadCount: number;
    degradedCount: number;
    totalGap: number;
  }>;
  activityTrend: Array<{
    date: string;
    runs: number;
    successRuns: number;
    failedRuns: number;
    addedTracks: number;
    avgDurationMs: number;
  }>;
}

// Phase 5: Version / Update Check & MCP Server DTOs
export interface SystemVersionStatusDto {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  isPrerelease: boolean;
  latestIsPrerelease: boolean;
  releaseUrl: string;
  releaseName: string | null;
  publishedAt: string | null;
  checkedAt: number | null;
  checkError: string | null;
  repoUrl: string;
  license: string;
}

export interface McpSettingsDto {
  enabled: boolean;
  readOnly: boolean;
  hasToken: boolean;
  tokenPreview: string | null;
  endpointPath: string;
  managedByEnv: boolean;
  toolCount: number;
  updatedAt: number | null;
}

export interface McpTokenRotateResponseDto {
  token: string;
  settings: McpSettingsDto;
}

// Phase 6: Video Music Platforms (Bilibili & YouTube) DTOs
export interface BilibiliCreatorSearchResultDto {
  mid: string;
  name: string;
  avatarUrl?: string;
  fans?: number;
  officialTitle?: string;
  isOfficial: boolean;
}

export interface VideoLibraryLinkedTrackDto {
  platform: Platform;
  trackId: string;
  title: string;
  artists: string[];
  album?: string;
  coverUrl?: string;
  externalUrl?: string;
  versionType?: TrackVersionType;
  ruleId?: string;
  ruleName?: string;
  matchScore?: number;
  matchStatus?: MappingStatus;
  matchReason?: string;
}

export interface VideoLibraryItemDto {
  video: CanonicalTrack;
  suggestedSearchQuery: string;
  linkedTracks: VideoLibraryLinkedTrackDto[];
  mappingIds: string[];
}

export interface VideoLibraryListResponseDto {
  accountId: string;
  accountName: string;
  platform: 'bilibili' | 'youtube';
  playlistId: string;
  playlistName: string;
  total: number;
  linkedCount: number;
  deadCount: number;
  cachedAt?: number;
  refreshing?: boolean;
  items: VideoLibraryItemDto[];
}

export interface VideoLibraryReplaceResultDto {
  ok: boolean;
  oldTrackId: string;
  newTrack: CanonicalTrack;
  removedOld: boolean;
  updatedMappingsCount: number;
  resolvedDeadTracksCount: number;
  message: string;
}

// Library Duplicate, Similar & Low-Quality Cover Audit DTOs
export interface LibraryAuditTrackDto {
  key: string;
  platform: Platform;
  trackId: string;
  title: string;
  artists: string[];
  album?: string;
  durationMs?: number;
  isrc?: string;
  coverUrl?: string;
  previewUrl?: string;
  externalUrl?: string;
  versionType: TrackVersionType;
  accountId?: string;
  accountName?: string;
  playlistId?: string;
  playlistName?: string;
  ruleId?: string;
  ruleName?: string;
  mappingId?: string;
  canRemove: boolean;
  recommendedAction: 'KEEP' | 'REMOVE' | 'REVIEW';
  flags: string[];
  pairedSource?: {
    platform: Platform;
    trackId: string;
    title: string;
    artists: string[];
    durationMs?: number;
    versionType: TrackVersionType;
  };
}

export interface LibraryAuditGroupDto {
  id: string;
  category: LibraryAuditCategory;
  title: string;
  summary: string;
  platform: Platform;
  playlistId?: string;
  playlistName?: string;
  accountId?: string;
  accountName?: string;
  tracks: LibraryAuditTrackDto[];
}

export interface LibraryAuditResponseDto {
  scope: LibraryAuditScope;
  scannedTrackCount: number;
  generatedAt: number;
  dismissedCount?: number;
  counts: {
    totalGroups: number;
    exactDuplicate: number;
    similarVariant: number;
    suspectCoverSpam: number;
    mappingMismatch: number;
    suggestedRemoveCount: number;
  };
  groups: LibraryAuditGroupDto[];
}

export interface LibraryAuditDismissResultDto {
  ok: boolean;
  dismissedCount: number;
  learnedAlias?: boolean;
}

export interface LibraryAuditRemoveResultDto {
  ok: boolean;
  removedCount: number;
  resetMappingsCount: number;
  failedItems: Array<{
    platform: Platform;
    trackId: string;
    playlistId: string;
    error: string;
  }>;
}

// Phase 8: Video Creator Feed Subscriptions & Multi-Part / Chapters DTOs
export interface VideoCreatorInfoDto {
  platform: 'bilibili' | 'youtube';
  creatorId: string;
  name: string;
  handle?: string;
  avatarUrl?: string;
  followers?: number;
  isOfficial?: boolean;
  sourcePlaylistId: string;
}

export interface VideoCreatorUploadItemDto {
  video: CanonicalTrack;
  cleanedTitle: string;
  cleanedArtists: string[];
  cleanedAlbum?: string;
}

export interface VideoCreatorUploadsResponseDto {
  platform: 'bilibili' | 'youtube';
  creatorId: string;
  creatorName?: string;
  sourcePlaylistId: string;
  total: number;
  items: VideoCreatorUploadItemDto[];
}

export interface VideoCreatorSubscriptionDto {
  ruleId: string;
  name: string;
  enabled: boolean;
  isRunning?: boolean;
  sourcePlatform: 'bilibili' | 'youtube';
  sourceAccountId: string;
  sourceAccountName: string;
  sourcePlaylistId: string;
  creatorId: string;
  creatorName: string;
  musicOnly: boolean;
  limit: number;
  targetPlatform: Platform;
  targetAccountId: string;
  targetAccountName: string;
  targetPlaylistId: string;
  targetPlaylistName?: string;
  versionPolicy: VersionPolicy;
  scheduleCron?: string | null;
  lastRunAt?: number | null;
  lastRunStatus?: SyncRunStatus | null;
  lastRunSummary?: string | null;
  createdAt: number;
}

export interface VideoChapterTrackDto {
  index: number;
  videoId?: string;
  rawTitle: string;
  title: string;
  artists: string[];
  album?: string;
  partNumber?: number;
  startMs?: number;
  durationMs?: number;
  likelyNonMusic: boolean;
  externalUrl?: string;
}

export interface VideoCollectionSummaryDto {
  id: string;
  type: 'season' | 'series';
  name: string;
  count: number;
  coverUrl?: string;
}

export interface VideoChaptersParseResultDto {
  platform: 'bilibili' | 'youtube';
  videoId: string;
  videoUrl: string;
  videoTitle: string;
  channelName?: string;
  channelId?: string;
  coverUrl?: string;
  totalDurationMs?: number;
  mode: 'multi_part' | 'chapters' | 'collection';
  availableModes: Array<'multi_part' | 'chapters' | 'collection'>;
  collections?: VideoCollectionSummaryDto[];
  activeCollectionId?: string;
  activeCollectionType?: 'season' | 'series';
  inferredArtist?: string;
  inferredAlbum?: string;
  entries: VideoChapterTrackDto[];
  warnings: string[];
}

// =============================================================================
// Phase 9: Smart Playlists, Ephemeral Official Archives & Scrobble Integration
// =============================================================================

export interface SmartPlaylistRuleDto {
  id: string;
  name: string;
  description: string | null;
  filters: import('./schemas.js').SmartPlaylistFilter;
  targetAccountId: string;
  targetAccountName: string;
  targetPlatform: Platform;
  targetPlaylistId: string;
  targetPlaylistName: string | null;
  syncMode: 'APPEND_ONLY' | 'MIRROR';
  versionPolicy: VersionPolicy;
  videoOptions: VideoMatchOptions | null;
  pollIntervalMinutes: number;
  enabled: boolean;
  matchedCountPreview?: number;
  lastRunAt: number | null;
  lastMatchedCount: number;
  lastAddedCount: number;
  lastRemovedCount: number;
  lastStatus: 'SUCCESS' | 'PARTIAL' | 'FAILED' | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SmartPlaylistPreviewDto {
  totalMatched: number;
  cappedCount: number;
  tracks: LibraryTrackDto[];
}

export interface SmartPlaylistRunTrackItemDto {
  sourceCacheKey: string;
  title: string;
  artists: string[];
  action: 'ADD' | 'ALREADY_EXISTS' | 'NOT_FOUND' | 'REMOVE';
  targetTrack?: CanonicalTrack | null;
  matchScore?: number;
  reason?: string;
}

export interface SmartPlaylistRunResultDto {
  ruleId: string;
  ruleName: string;
  dryRun: boolean;
  status: 'SUCCESS' | 'PARTIAL' | 'FAILED';
  totalLibraryMatched: number;
  addedCount: number;
  alreadyExistsCount: number;
  notFoundCount: number;
  removedCount: number;
  circuitBreakerTripped?: boolean;
  items: SmartPlaylistRunTrackItemDto[];
  message: string;
  finishedAt: number;
}

export interface EphemeralPlaylistCandidateDto {
  accountId: string;
  accountName: string;
  platform: Platform;
  playlistId: string;
  playlistName: string;
  description?: string;
  coverUrl?: string;
  trackCount?: number;
  ephemeralKind: import('./schemas.js').EphemeralPlaylistKind;
  refreshCadence: 'daily' | 'weekly';
  recommendedPollMinutes: number;
  isVirtual?: boolean;
  alreadyArchivedRuleId: string | null;
  alreadyArchivedRuleName: string | null;
}

export interface EphemeralArchiveRuleDto {
  ruleId: string;
  name: string;
  ephemeralKind: import('./schemas.js').EphemeralPlaylistKind;
  enabled: boolean;
  sourceAccountId: string;
  sourceAccountName: string;
  sourcePlatform: Platform;
  sourcePlaylistId: string;
  sourcePlaylistName: string | null;
  targetAccountId: string;
  targetAccountName: string;
  targetPlatform: Platform;
  targetPlaylistId: string;
  targetPlaylistName: string | null;
  pollIntervalMinutes: number;
  archivedTracksCount: number;
  lastRunAt: number | null;
  lastRunStatus: SyncRunStatus | null;
  lastAddedCount: number;
  createdAt: number;
}

export interface EphemeralArchiveOverviewDto {
  candidates: EphemeralPlaylistCandidateDto[];
  archives: EphemeralArchiveRuleDto[];
  warnings: string[];
  scannedAt: number;
}

export interface ScrobbleSettingsDto {
  provider: import('./schemas.js').ScrobbleProvider;
  lastfmUsername: string;
  hasLastfmApiKey: boolean;
  listenbrainzUsername: string;
  hasListenbrainzToken: boolean;
  configured: boolean;
}

export interface ScrobbleTrackItemDto {
  rank: number;
  title: string;
  artist: string;
  album?: string;
  playcount: number;
  mbid?: string;
  externalUrl?: string;
  inLibrary: boolean;
  libraryPlatforms: Platform[];
}

export interface ScrobbleArtistItemDto {
  rank: number;
  name: string;
  playcount: number;
  externalUrl?: string;
  inLibraryTrackCount: number;
}

export interface ScrobbleRecentTrackDto {
  title: string;
  artist: string;
  album?: string;
  playedAt: number | null;
  nowPlaying?: boolean;
}

export interface ScrobbleOverviewDto {
  configured: boolean;
  provider: import('./schemas.js').ScrobbleProvider;
  username: string;
  profileUrl: string | null;
  range: import('./schemas.js').ScrobbleRange;
  totalScrobbles: number;
  topTracks: ScrobbleTrackItemDto[];
  topArtists: ScrobbleArtistItemDto[];
  recentTracks: ScrobbleRecentTrackDto[];
  activitySeries: Array<{
    label: string;
    count: number;
  }>;
  libraryOverlap: {
    topTracksInLibrary: number;
    topTracksMissing: number;
    overlapRate: number;
  };
  fetchedAt: number;
  message?: string;
}

export interface ScrobbleSyncTrackItemDto {
  rank: number;
  title: string;
  artist: string;
  playcount: number;
  status: 'MATCHED' | 'ALREADY_EXISTS' | 'NOT_FOUND';
  targetTrack?: CanonicalTrack | null;
  matchScore?: number;
  reason?: string;
}

export interface ScrobbleSyncPlaylistResultDto {
  provider: import('./schemas.js').ScrobbleProvider;
  range: import('./schemas.js').ScrobbleRange;
  dryRun: boolean;
  targetAccountId: string;
  targetPlatform: Platform;
  targetPlaylistId: string;
  targetPlaylistName: string;
  createdPlaylist: boolean;
  totalFetched: number;
  addedCount: number;
  alreadyExistsCount: number;
  notFoundCount: number;
  items: ScrobbleSyncTrackItemDto[];
  message: string;
}

// =============================================================================
// Phase 10: Local Music Folder Direct Scanner & Compliant Interop
// =============================================================================

export interface LocalMusicFolderSettingsDto {
  quarantineDir: string | null;
}

export type LocalFolderDirectoryEntryKind = 'DIRECTORY' | 'FILE' | 'SYMLINK' | 'OTHER';

export interface LocalFolderDirectoryEntryDto {
  name: string;
  kind: LocalFolderDirectoryEntryKind;
}

export interface LocalFolderDirectoryEntriesDto {
  relativePath: string;
  entries: LocalFolderDirectoryEntryDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface LocalFolderReleaseGroupDto {
  groupKey: string;
  snapshot: string;
  album: string;
  artist: string;
  fileCount: number;
}

export type LocalFolderReleaseType = 'ALBUM' | 'EP' | 'SINGLE' | 'OTHER' | 'UNKNOWN';

export interface LocalFolderReleaseCandidateDto {
  mbid: string;
  title: string;
  artist: string;
  date: string | null;
  country: string | null;
  formats: string[];
  trackCount: number | null;
  disambiguation: string | null;
  type: LocalFolderReleaseType;
}

export interface LocalFolderReleaseIdentificationDto {
  groups: LocalFolderReleaseGroupDto[];
  unidentifiedAudioCount: number;
  untaggedArtistAlbums: string[];
  groupKey: string | null;
  lookupStatus: 'NOT_REQUESTED' | 'MATCHES' | 'NO_MATCH' | 'UNAVAILABLE';
  candidates: LocalFolderReleaseCandidateDto[];
  nextOffset: number | null;
}

export interface LocalFolderReleaseOrganizeSelectionDto {
  folderIds: string[];
  trackIds: string[];
}

export interface LocalMusicFolderDto {
  id: string;
  name: string;
  folderPath: string;
  priorityOrder: number;
  trackCount: number;
  losslessCount: number;
  totalSizeBytes: number;
  lastScannedAt: number | null;
  lastScanDurationMs: number | null;
  createdAt: number;
}

export interface LocalMusicTrackDto {
  id: string;
  folderId: string;
  relativePath: string;
  absolutePath: string;
  fileName: string;
  format: string;
  lossless: boolean;
  fileSizeBytes: number;
  title: string;
  artists: string[];
  albumArtist: string | null;
  trackNumber: number | null;
  discNumber: number | null;
  hasEmbeddedTags: boolean;
  contentSha256: string | null;
  album: string | null;
  year: string | null;
  durationMs: number | null;
  isrc: string | null;
  sampleRateHz: number | null;
  bitDepth: number | null;
  bitrateKbps: number | null;
  modifiedAtMs: number;
}

export interface LocalMusicFolderTracksResponseDto {
  folder: LocalMusicFolderDto;
  total: number;
  page: number;
  pageSize: number;
  tracks: LocalMusicTrackDto[];
}

export interface LocalMusicScanResultDto {
  folder: LocalMusicFolderDto;
  scannedFiles: number;
  addedOrUpdated: number;
  skippedUnchanged: number;
  removedMissing: number;
  durationMs: number;
  truncated: boolean;
  maxScanFiles: number;
  warnings: string[];
}

export interface LocalFolderMatchItemDto {
  index: number;
  sourceTrack: CanonicalTrack;
  matched: boolean;
  matchScore: number;
  matchReason: string;
  localTrack: LocalMusicTrackDto | null;
  purchaseLinks?: {
    bandcamp: string;
    qobuzStore: string;
    discogs: string;
  };
}

export type LocalFolderDedupKeepStrategy = 'QUALITY_FIRST' | 'FOLDER_PRIORITY';
export type LocalFolderDedupScope = 'CROSS_FOLDER' | 'INTRA_FOLDER';
export type LocalFolderDedupVersionBucket = 'MAIN' | 'LIVE' | 'REMIX' | 'INSTRUMENTAL' | 'ACOUSTIC';

export interface LocalFolderDedupTrackDto {
  track: LocalMusicTrackDto;
  inodeKey: string | null;
  entryKey: string;
  linkCount: number;
  isHardlink: boolean;
  defaultSelectedForQuarantine: boolean;
}

export interface LocalFolderDedupGroupDto {
  id: string;
  scope: LocalFolderDedupScope;
  versionBucket: LocalFolderDedupVersionBucket | null;
  tracks: LocalFolderDedupTrackDto[];
  keeperTrackId: string;
  keeperTrack: LocalMusicTrackDto;
  exactReclaimableBytes: number;
}

export interface LocalFolderDedupFolderScanDto {
  folderId: string;
  folderName: string;
  truncated: boolean;
  maxScanFiles: number | null;
}

export interface LocalFolderDedupScanResultDto {
  keepStrategy: LocalFolderDedupKeepStrategy;
  folders: LocalFolderDedupFolderScanDto[];
  truncated: boolean;
  warnings: string[];
  exactGroups: LocalFolderDedupGroupDto[];
  fuzzyGroups: LocalFolderDedupGroupDto[];
  exactReclaimableBytes: number;
}

export type LocalFileOperationBatchKind = 'DEDUP_QUARANTINE' | 'ORGANIZE_RENAME';
export type LocalFileOperationTransferMode = 'MOVE' | 'COPY' | 'HARDLINK';
export type LocalFileOperationBatchStatus = 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'INTERRUPTED' | 'FAILED';
export type LocalFileOperationItemStatus = 'PENDING' | 'MOVED' | 'SKIPPED' | 'FAILED' | 'RESTORED' | 'PURGED';

export interface LocalFileOperationBatchDto {
  id: string;
  kind: LocalFileOperationBatchKind;
  transferMode: LocalFileOperationTransferMode;
  status: LocalFileOperationBatchStatus;
  targetRootPath: string | null;
  options: {
    includeSidecars?: boolean;
    cleanupEmptyDirs?: boolean;
    locationMode?: LocalFolderOrganizeLocationMode;
    template?: string;
    registerTargetFolderIfMissing?: boolean;
  };
  warnings: string[];
  totalItems: number;
  movedCount: number;
  skippedCount: number;
  failedCount: number;
  restoredCount: number;
  purgedCount: number;
  createdAt: number;
  finishedAt: number | null;
}

export type LocalFileOperationSidecarStatus = 'PENDING' | 'MOVED' | 'FAILED' | 'RESTORED' | 'PURGED' | 'SKIPPED';

export interface LocalFileOperationSidecarDto {
  sourcePath: string;
  targetPath: string;
  status: LocalFileOperationSidecarStatus;
}

export interface LocalFileOperationItemDto {
  id: string;
  batchId: string;
  folderId: string | null;
  folderName: string;
  sourcePath: string;
  targetPath: string;
  keeperPath: string | null;
  fileSizeBytes: number;
  modifiedAtMs: number;
  contentSha256: string | null;
  inodeKey: string | null;
  sidecars: LocalFileOperationSidecarDto[];
  status: LocalFileOperationItemStatus;
  restoreAvailable: boolean;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface LocalFileOperationListDto {
  batches: LocalFileOperationBatchDto[];
}

export interface LocalFileOperationDetailDto {
  batch: LocalFileOperationBatchDto;
  items: LocalFileOperationItemDto[];
}

export interface LocalFileOperationMutationDto {
  batch: LocalFileOperationBatchDto;
  items: LocalFileOperationItemDto[];
}

export type LocalFolderOrganizeLocationMode = 'IN_PLACE' | 'CONSOLIDATE';
export type LocalFolderOrganizeConflictPolicy = 'SKIP' | 'APPEND_SUFFIX';
export type LocalFolderOrganizePreviewStatus =
  | 'READY'
  | 'CONFLICT'
  | 'SKIPPED_MISSING_TAGS'
  | 'UNCHANGED'
  | 'UNSUPPORTED_HARDLINK';

export interface LocalFolderOrganizeReleaseOverride {
  mbid: string;
  title: string;
  artist: string;
  year: string | null;
}

export interface LocalFolderOrganizeHandoff {
  folderIds: string[];
  trackIds: string[];
  source?: 'release';
  releaseOverride?: LocalFolderOrganizeReleaseOverride;
}

export interface LocalFolderOrganizePreviewItemDto {
  trackId: string;
  folderId: string;
  folderName: string;
  sourcePath: string;
  targetPath: string;
  status: LocalFolderOrganizePreviewStatus;
  expectedFileSizeBytes: number;
  expectedModifiedAtMs: number;
  reason: string | null;
}

export interface LocalFolderOrganizePreviewResultDto {
  locationMode: LocalFolderOrganizeLocationMode;
  transferMode: LocalFileOperationTransferMode;
  template: string;
  targetRootPath: string | null;
  targetFolderRegistered: boolean;
  items: LocalFolderOrganizePreviewItemDto[];
  warnings: string[];
}



export interface MatchPlaylistToLocalFolderResultDto {
  folderId: string;
  folderName: string;
  folderPath: string;
  sourceAccountId: string;
  sourcePlatform: Platform;
  sourcePlaylistId: string;
  sourcePlaylistName: string;
  totalTracks: number;
  matchedCount: number;
  missingCount: number;
  matchRate: number;
  items: LocalFolderMatchItemDto[];
  m3u8Content: string;
  m3u8FileName: string;
  wishlistMarkdown: string;
  wishlistCsv: string;
}

// =============================================================================
// AI Music Content Classifier & Purifier (YouTube / YouTube Music / Bilibili)
// =============================================================================

export type MusicContentVerdict = 'MUSIC' | 'NON_MUSIC' | 'UNCERTAIN';
export type MusicContentSource = 'RULE' | 'AI' | 'MANUAL';
export type MusicContentCategory =
  | 'song'
  | 'mv'
  | 'live'
  | 'cover'
  | 'instrumental'
  | 'soundtrack'
  | 'podcast'
  | 'vlog'
  | 'tutorial'
  | 'commentary'
  | 'gaming'
  | 'comedy'
  | 'shorts'
  | 'other';

export interface MusicContentClassificationDto {
  trackKey: string;
  platform: Platform;
  trackId: string;
  verdict: MusicContentVerdict;
  confidence: number;
  category: MusicContentCategory;
  reason: string;
  source: MusicContentSource;
  updatedAt: number;
}

export interface MusicPurifyItemDto {
  track: CanonicalTrack;
  classification: MusicContentClassificationDto;
}

export interface MusicPurifyScanResponseDto {
  accountId: string;
  accountName: string;
  platform: Platform;
  playlistId: string;
  playlistName: string;
  total: number;
  musicCount: number;
  nonMusicCount: number;
  uncertainCount: number;
  manualCount: number;
  aiClassifiedCount: number;
  cachedCount: number;
  aiAvailable: boolean;
  aiUsed: boolean;
  aiModel?: string;
  items: MusicPurifyItemDto[];
}

export interface MusicPurifyOverrideResultDto {
  updated: number;
  items: MusicContentClassificationDto[];
}

export interface MusicPurifyExtractResultDto {
  targetAccountId: string;
  targetPlatform: Platform;
  targetPlaylistId: string;
  targetPlaylistName: string;
  createdNewPlaylist: boolean;
  samePlatformDirect: boolean;
  requestedCount: number;
  addedCount: number;
  alreadyExistsCount: number;
  notFoundCount: number;
  message: string;
}

// ---------------------------------------------------------------------------
// Daily Discovery (每日发现：高关注歌手热门漏网曲 + AI/图谱相似歌手每日编排)
// ---------------------------------------------------------------------------

export type DailyDiscoveryTargetMode = 'replace' | 'append' | 'daily_new';

export type DailyDiscoverySourceKind =
  | 'FAVORITE_ARTIST'
  | 'SIMILAR_GRAPH'
  | 'AI_EXPLORE';

export interface DailyDiscoveryTargetDto {
  accountId: string;
  platform: Platform;
  accountName?: string;
  playlistId: string;
  playlistName: string;
  mode: DailyDiscoveryTargetMode;
  managedByTunesync?: boolean;
}

export interface DailyDiscoveryBlockedTrackDto {
  key: string;
  title: string;
  artist: string;
  blockedAt: number;
}

export type DailyDiscoveryObscurityLevel = 'hits' | 'balanced' | 'deep_cuts';

export interface DailyDiscoveryConfigDto {
  id: string;
  enabled: boolean;
  scheduleTime: string; // HH:mm
  trackCount: number;
  maxPerArtist: number;
  cooldownDays: number;
  exploreRatio: number; // 0..80 (%)
  minArtistTracks: number;
  useAiExplore: boolean;
  preferStudioOnly: boolean;
  focusTags: string[];
  focusPrompt: string;
  obscurityLevel: DailyDiscoveryObscurityLevel;
  weeklyRotation: boolean;
  sourceRuleIds: string[];
  targets: DailyDiscoveryTargetDto[];
  pinnedArtists: string[];
  blockedArtists: string[];
  blockedTracks: DailyDiscoveryBlockedTrackDto[];
  lastRunDate: string | null;
  lastRunAt: number | null;
  updatedAt: number;
}

export interface DailyDiscoveryTrackLinkDto {
  trackId: string;
  url?: string;
}

export interface DailyDiscoverySavedRecordDto {
  accountId: string;
  platform: Platform;
  playlistId: string;
  playlistName: string;
  savedAt: number;
}

export interface DailyDiscoveryTrackDto {
  id: string;
  runId: string;
  runDate: string;
  position: number;
  title: string;
  artists: string[];
  album?: string | null;
  durationMs?: number | null;
  isrc?: string | null;
  coverUrl?: string | null;
  previewUrl?: string | null;
  sourceKind: DailyDiscoverySourceKind;
  seedArtist: string;
  reason: string;
  platformLinks: Partial<Record<Platform, DailyDiscoveryTrackLinkDto>>;
  savedToPlaylists: DailyDiscoverySavedRecordDto[];
  createdAt: number;
}

export interface DailyDiscoveryPushResultDto {
  accountId: string;
  platform: Platform;
  playlistId: string;
  playlistName: string;
  mode: DailyDiscoveryTargetMode;
  addedCount: number;
  removedCount: number;
  notFoundCount: number;
  status: 'SUCCESS' | 'PARTIAL' | 'FAILED';
  error?: string;
}

export interface DailyDiscoveryRunDto {
  id: string;
  runDate: string;
  status: 'SUCCESS' | 'PARTIAL' | 'FAILED';
  trackCount: number;
  familiarArtistCount: number;
  exploreArtistCount: number;
  aiUsed: boolean;
  themeLabel?: string | null;
  pushedTargets: DailyDiscoveryPushResultDto[];
  summary: string;
  createdAt: number;
  tracks?: DailyDiscoveryTrackDto[];
}

export interface DailyDiscoveryArtistAffinityDto {
  name: string;
  trackCount: number;
  starredCount: number;
  recentTrackCount?: number;
  affinityScore: number;
  platforms: Platform[];
  sampleTitles: string[];
  pinned: boolean;
  blocked: boolean;
}

export interface DailyDiscoveryHistoryResponseDto {
  runs: DailyDiscoveryRunDto[];
  matchedTracks?: DailyDiscoveryTrackDto[];
  totalRuns: number;
}

// AI Taste Curator / Mood & Era Playlist Discovery DTOs (requires external Cloud LLM)
export type AiCuratorVersionPref = 'STUDIO' | 'LIVE' | 'DJ_REMIX' | 'ACOUSTIC' | 'ANY';
export type AiCuratorLibraryBlend = 'close' | 'balanced' | 'adventurous';

export interface AiCuratorFiltersDto {
  languages: string[];
  eras: string[];
  genres: string[];
  moods: string[];
  versionPref: AiCuratorVersionPref;
  libraryBlend: AiCuratorLibraryBlend;
  excludeLibrary: boolean;
  trackCount: number;
  verifyPlatforms?: Platform[];
  customPrompt?: string;
}

export interface AiCuratedTrackDto {
  id: string;
  position: number;
  title: string;
  artists: string[];
  album?: string | null;
  durationMs?: number | null;
  isrc?: string | null;
  coverUrl?: string | null;
  previewUrl?: string | null;
  reason: string;
  eraTag?: string | null;
  genreTag?: string | null;
  platformLinks: Partial<Record<Platform, DailyDiscoveryTrackLinkDto>>;
}

export interface AiCuratedExportRecordDto {
  accountId: string;
  platform: Platform;
  accountName?: string;
  playlistId: string;
  playlistName: string;
  addedCount: number;
  notFoundCount: number;
  exportedAt: number;
}

export type AiCuratedDroppedReason =
  | 'NOT_FOUND'
  | 'COPYRIGHT_UNAVAILABLE'
  | 'VERSION_MISMATCH'
  | 'IN_LIBRARY'
  | 'BLOCKED'
  | 'DUPLICATE_OR_CAP';

export interface AiCuratedDroppedItemDto {
  title: string;
  artist: string;
  reason: AiCuratedDroppedReason;
  detail: string;
  checkedPlatforms?: Platform[];
}

export type AiCuratedPlaylistStatus = 'GENERATING' | 'READY' | 'FAILED';

export interface AiCuratedPlaylistDto {
  id: string;
  status?: AiCuratedPlaylistStatus;
  progressMessage?: string | null;
  errorMessage?: string | null;
  title: string;
  description: string;
  tasteAnalysis: string;
  modelName: string;
  filters: AiCuratorFiltersDto;
  requestedCount: number;
  verifiedCount: number;
  droppedUnverifiedCount: number;
  droppedCandidates?: AiCuratedDroppedItemDto[];
  tracks: AiCuratedTrackDto[];
  exportedTargets: AiCuratedExportRecordDto[];
  createdAt: number;
}

export interface AiCuratorStatusDto {
  cloudReady: boolean;
  cloudModel: string | null;
  cloudBaseUrl: string | null;
  totalLibraryTracks: number;
  topArtists: string[];
  languageSummary: string;
}

// Release Radar (New Releases from Followed Artists)
export type ReleaseRadarType = 'single' | 'ep' | 'album';

export interface ReleaseRadarConfigDto {
  enabled: boolean;
  frequency: 'daily' | 'weekly';
  dayOfWeek: number; // 0..6 (5 = Friday)
  timeOfDay: string; // HH:mm
  windowDays: number; // 7..90
  artistLimit: number; // 5..80
  includeSingles: boolean;
  includeAlbums: boolean;
  notifyOnNew: boolean;
  targets: DailyDiscoveryTargetDto[];
  lastScanAt: number | null;
  nextRunAt?: number | null;
}

export interface ReleaseRadarTrackDto {
  id: string;
  title: string;
  artists: string[];
  album: string;
  releaseType: ReleaseRadarType;
  releaseDate: string; // YYYY-MM-DD
  durationMs?: number | null;
  isrc?: string | null;
  coverUrl?: string | null;
  previewUrl?: string | null;
  seedArtist: string;
  seedArtistTrackCount?: number;
  seedArtistPinned?: boolean;
  inLibrary: boolean;
  platformLinks: Partial<Record<Platform, DailyDiscoveryTrackLinkDto>>;
  savedToPlaylists: DailyDiscoverySavedRecordDto[];
}

export interface ReleaseRadarRunDto {
  id: string;
  status?: 'RUNNING' | 'COMPLETED' | 'FAILED';
  progressMessage?: string | null;
  errorMessage?: string | null;
  scannedAt: number;
  windowDays: number;
  scannedArtists: number;
  releaseCount: number;
  trackCount: number;
  tracks: ReleaseRadarTrackDto[];
  pushedTargets: DailyDiscoveryPushResultDto[];
  notified: boolean;
  summary: string;
}

// Playlist Polish (Sort & Deduplicate) + Version Upgrade Audit
export type PlaylistPolishSortBy =
  | 'release_date_desc'
  | 'release_date_asc'
  | 'artist_asc'
  | 'title_asc'
  | 'duration_asc';

export interface PlaylistPolishTrackItemDto {
  index: number;
  trackId: string;
  title: string;
  artists: string[];
  album: string;
  durationMs?: number;
  releaseDate?: string | null;
  versionType: TrackVersionType;
  isCompilationAlbum: boolean;
  duplicateGroupKey?: string | null;
  isDuplicateOccurrence: boolean;
}

export interface PlaylistPolishDuplicateGroupDto {
  key: string;
  title: string;
  artists: string[];
  keepTrackId: string;
  duplicateTrackIds: string[];
  occurrences: PlaylistPolishTrackItemDto[];
}

export interface PlaylistPolishPreviewDto {
  accountId: string;
  platform: Platform;
  accountName: string;
  playlistId: string;
  playlistName: string;
  sortBy: PlaylistPolishSortBy;
  totalTracks: number;
  duplicateCount: number;
  duplicateGroups: PlaylistPolishDuplicateGroupDto[];
  tracks: PlaylistPolishTrackItemDto[];
  proposedOrder: PlaylistPolishTrackItemDto[];
  orderChanged: boolean;
  canModify: boolean;
}

export type VersionUpgradeKind =
  | 'COMPILATION_TO_ALBUM'
  | 'LIVE_TO_STUDIO'
  | 'REMASTER_OR_HIRES';

export interface VersionUpgradeFindingDto {
  id: string;
  currentTrack: CanonicalTrack;
  currentVersionType: TrackVersionType;
  kind: VersionUpgradeKind;
  candidateTrack: CanonicalTrack;
  candidateVersionType: TrackVersionType;
  score: number;
  reason: string;
}

export interface VersionUpgradeScanResultDto {
  id?: string;
  trigger?: 'MANUAL' | 'SCHEDULED';
  status?: 'RUNNING' | 'COMPLETED' | 'FAILED';
  progressMessage?: string | null;
  errorMessage?: string | null;
  accountId: string;
  platform: Platform;
  accountName: string;
  playlistId: string;
  playlistName: string;
  scannedCount: number;
  totalTracks: number;
  findings: VersionUpgradeFindingDto[];
  scannedAt: number;
  finishedAt?: number | null;
}
