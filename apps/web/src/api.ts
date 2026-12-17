import type {
  AccountRetryNotFoundResultDto,
  AiCuratedExportRecordDto,
  AiCuratedPlaylistDto,
  AiCuratorFiltersDto,
  AiCuratorStatusDto,
  AiSettings,
  AuthStatusDto,
  AutoBackupRunRecord,
  AutoBackupSettings,
  AutoBackupStatusDto,
  BackupImportResultDto,
  BilibiliCreatorSearchResultDto,
  CanonicalTrack,
  ConnectBilibiliInput,
  ConnectDeezerInput,
  ConnectJellyfinInput,
  ConnectNavidromeInput,
  ConnectPlexInput,
  ConnectQobuzInput,
  ConnectTidalInput,
  ConnectYouTubeInput,
  CreateEphemeralArchiveInput,
  CreateLocalMusicFolderInput,
  CreateSmartPlaylistRuleInput,
  DailyDiscoveryArtistAffinityDto,
  DailyDiscoveryConfigDto,
  DailyDiscoveryHistoryResponseDto,
  DailyDiscoveryRunDto,
  DailyDiscoveryTargetDto,
  DailyDiscoveryTargetMode,
  DailyDiscoveryTrackDto,
  DeadTrackAlternativesDto,
  DeadTrackFindingDto,
  DeadTrackMonitorSettings,
  DeadTrackMonitorStatusDto,
  DeadTrackReplaceRequest,
  DeadTrackReplaceResultDto,
  DeadTrackScanRecord,
  DeadTrackScanRequest,
  DeadTrackSearchAlternativesRequest,
  DeadTrackStatus,
  DiscogsFolderDto,
  DiscogsSettings,
  DiscogsSettingsDto,
  DryRunResultDto,
  EphemeralArchiveOverviewDto,
  EphemeralArchiveRuleDto,
  InsightsOverviewDto,
  InsightsRange,
  LibraryAddToPlaylistInput,
  LibraryAddToPlaylistResultDto,
  LibraryAlbumsResponseDto,
  LibraryArtistsResponseDto,
  LibraryAuditCategory,
  LibraryAuditDismissInput,
  LibraryAuditDismissResultDto,
  LibraryAuditRemoveInput,
  LibraryAuditRemoveResultDto,
  LibraryAuditResponseDto,
  LibraryAuditScope,
  LibraryAutoTagInput,
  LibraryAutoTagResultDto,
  LibraryBatchOrganizeInput,
  LibraryBatchOrganizeResultDto,
  LibraryCoverageFilter,
  LibraryFiltersDto,
  LibraryListResponseDto,
  LocalBackupFileDto,
  LocalFolderDirectoryEntriesDto,
  LocalFolderIdentifyReleaseInput,
  LocalFolderReleaseIdentificationDto,
  LocalFolderReleaseOrganizeSelectionInput,
  LocalFolderReleaseOrganizeSelectionDto,
  LocalFolderDedupScanInput,
  LocalFolderDedupScanResultDto,
  LocalFolderDedupQuarantineInput,
  LocalFolderOrganizeExecuteRequestInput,
  LocalFolderOrganizePreviewInput,
  LocalFolderOrganizePreviewResultDto,
  LocalFileOperationDetailDto,
  LocalFileOperationListDto,
  LocalFileOperationMutationDto,
  LocalFileOperationPurgeInput,
  LocalMusicFolderDto,
  LocalMusicFolderSettingsDto,
  LocalMusicFolderTracksResponseDto,
  LocalMusicScanResultDto,
  MatchPlaylistToLocalFolderInput,
  MatchPlaylistToLocalFolderResultDto,
  McpSettingsDto,
  McpTokenRotateResponseDto,
  MusicPurifyExtractRequestInput,
  MusicPurifyExtractResultDto,
  MusicPurifyOverrideRequestInput,
  MusicPurifyOverrideResultDto,
  MusicPurifyScanRequestInput,
  MusicPurifyScanResponseDto,
  MusicBrainzSettings,
  MusicBrainzTestResultDto,
  NotificationSettings,
  PaginatedMappingsDto,
  Platform,
  PlatformAccountDto,
  PlaylistPolishPreviewDto,
  PlaylistPolishSortBy,
  PlaylistSummary,
  ReleaseRadarConfigDto,
  ReleaseRadarRunDto,
  ReleaseRadarTrackDto,
  RetryNotFoundRequest,
  ReviewAiTriageRequest,
  ReviewAiTriageResultDto,
  ReviewBucket,
  ReviewItemDto,
  ReviewListResponseDto,
  RuleDiffDto,
  RuleRetryNotFoundResultDto,
  RuleSourceInput,
  ScrobbleOverviewDto,
  ScrobbleProvider,
  ScrobbleRange,
  ScrobbleSettingsDto,
  ScrobbleSettingsUpdateInput,
  ScrobbleSyncPlaylistInput,
  ScrobbleSyncPlaylistResultDto,
  SmartPlaylistFilter,
  SmartPlaylistPreviewDto,
  SmartPlaylistRuleDto,
  SmartPlaylistRunResultDto,
  SyncMode,
  SyncProgressEvent,
  SyncRuleDto,
  SyncRunDto,
  SystemVersionStatusDto,
  TrackDecade,
  TrackLanguage,
  TrackLyricsDto,
  TrackMappingDto,
  TrackPreviewResolveDto,
  TrackVersionType,
  UserDto,
  UserRole,
  VersionUpgradeKind,
  VersionUpgradeScanResultDto,
  DurationBucket,
  TransferCommitRequest,
  TransferCommitResultDto,
  TransferExportRequest,
  TransferExportResultDto,
  TransferMatchRequest,
  TransferMatchResultDto,
  TransferParseDiscogsRequest,
  TransferParseFileRequest,
  TransferParseResultDto,
  TunesyncBackupPayload,
  TunesyncEncryptedBackup,
  UpdateSmartPlaylistRuleInput,
  VideoChaptersParseInput,
  VideoChaptersParseResultDto,
  VideoCreatorInfoDto,
  VideoCreatorResolveInput,
  VideoCreatorSubscriptionCreateInput,
  VideoCreatorSubscriptionDto,
  VideoCreatorUploadsResponseDto,
  UpdateMcpSettingsInput,
  VersionPolicy,
  VersionPriorityType,
  PreferredCreator,
  VideoLibraryListResponseDto,
  VideoLibraryReplaceInput,
  VideoLibraryReplaceResultDto,
  VideoLibrarySearchCandidatesInput,
  VideoMatchOptions,
} from '@tunesync/shared';
import { getActiveLocale, localizeAlertMessage } from './lib/i18n';
import { translateKey } from './locales';

export interface UpdateAccountCredentialsPayload {
  displayName?: string;
  mode?: 'public_only' | 'cookie' | 'arl' | 'token' | 'oauth' | 'login';
  cookie?: string;
  arl?: string;
  uin?: string;
  uid?: string;
  userId?: string;
  cookieOrCurl?: string;
  authUser?: string;
  region?: string;
  language?: string;
  developerToken?: string;
  mediaUserToken?: string;
  storefront?: string;
  preferredLocale?: string;
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  accessToken?: string;
  refreshToken?: string;
  countryCode?: string;
  appId?: string;
  userAuthToken?: string;
  email?: string;
  serverUrl?: string;
  username?: string;
  password?: string;
  useLegacyAuth?: boolean;
  apiKey?: string;
  token?: string;
  musicSectionId?: string;
}

function formatGatewayErrorMessage(status: number, rawText: string): string | null {
  const looksLikeHtml = /<!doctype\s+html|<html[\s>]|<head[\s>]|<title[\s>]/i.test(rawText);
  if (status === 504 || (looksLikeHtml && /504|gateway\s*time-?out/i.test(rawText))) {
    return translateKey(getActiveLocale(), 'api.gatewayTimeout');
  }
  if (status === 502 || status === 503 || (looksLikeHtml && /502|503|bad\s*gateway|service\s*unavailable/i.test(rawText))) {
    return translateKey(getActiveLocale(), 'api.serviceUnavailable', { status });
  }
  return null;
}

interface ApiError extends Error {
  status?: number;
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  const text = await res.text();
  const isEn = getActiveLocale() === 'en-US';
  let parsedMsg: string | null = null;
  let code: string | undefined;
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown; code?: string };
    if (parsed && typeof parsed === 'object') {
      code = parsed.code;
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        parsedMsg = parsed.error.trim();
      } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
        parsedMsg = parsed.message.trim();
      } else if (parsed.error !== undefined) {
        parsedMsg = JSON.stringify(parsed.error);
      }
    }
  } catch {
    // non-JSON body (e.g. HTML reverse-proxy gateway error)
  }
  if (res.status === 401 && code === 'AUTH_REQUIRED' && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tunesync:auth-required'));
  }
  const gatewayMsg = parsedMsg ? null : formatGatewayErrorMessage(res.status, text);
  const localizedMsg = parsedMsg
    ? localizeAlertMessage(parsedMsg, isEn)
    : (gatewayMsg ?? localizeAlertMessage(text, isEn)) || `HTTP ${res.status}`;
  const error = new Error(localizedMsg) as ApiError;
  error.status = res.status;
  return error;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function sleepWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  if (signal.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

interface AsyncJobPollResponse<T> {
  jobId: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  result?: T;
  error?: string;
  errorStatusCode?: number;
}

/**
 * Executes a potentially long-running API endpoint using Tunesync's non-blocking
 * HTTP 202 + `/api/jobs/:jobId` polling protocol so reverse proxies (Nginx /
 * Cloudflare / Caddy / Synology) never return 504 Gateway Timeout on huge libraries.
 */
async function requestAsync<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      'X-Tunesync-Async': '1',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  if (res.status === 204) return undefined as T;
  if (res.status !== 202) {
    return (await res.json()) as T;
  }

  const started = (await res.json()) as { jobId?: string };
  const jobId = started?.jobId;
  if (!jobId) {
    throw new Error('Missing async jobId from server');
  }

  const isEn = getActiveLocale() === 'en-US';
  let pollDelayMs = 200;
  let consecutivePollErrors = 0;

  while (true) {
    await sleepWithAbort(pollDelayMs, init?.signal);
    pollDelayMs = Math.min(1500, Math.round(pollDelayMs * 1.45));

    let pollRes: Response;
    try {
      pollRes = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
        credentials: 'same-origin',
        signal: init?.signal,
        cache: 'no-store',
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      consecutivePollErrors += 1;
      if (consecutivePollErrors >= 6) {
        throw err instanceof Error ? err : new Error(String(err));
      }
      await sleepWithAbort(1500, init?.signal);
      continue;
    }

    if (pollRes.status === 502 || pollRes.status === 503 || pollRes.status === 504) {
      consecutivePollErrors += 1;
      if (consecutivePollErrors >= 6) {
        throw await parseErrorResponse(pollRes);
      }
      await sleepWithAbort(1500, init?.signal);
      continue;
    }

    if (!pollRes.ok) {
      throw await parseErrorResponse(pollRes);
    }

    consecutivePollErrors = 0;
    const job = (await pollRes.json()) as AsyncJobPollResponse<T>;
    if (job.status === 'COMPLETED') {
      return job.result as T;
    }
    if (job.status === 'FAILED') {
      const localized = localizeAlertMessage(job.error || 'Task failed', isEn);
      const error = new Error(localized || 'Task failed') as ApiError;
      error.status = job.errorStatusCode;
      throw error;
    }
  }
}

export const api = {
  // Auth & Security
  getAuthStatus: () => request<AuthStatusDto>('/api/auth/status'),
  login: (body: { username?: string; password: string; rememberMe?: boolean }) =>
    request<{ ok: boolean; status: AuthStatusDto }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  logoutAll: () =>
    request<{ ok: boolean; message: string }>('/api/auth/logout-all', { method: 'POST' }),
  configureAuth: (body: {
    action: 'enable' | 'change' | 'disable';
    currentPassword?: string;
    newPassword?: string;
  }) =>
    request<{ ok: boolean; message: string; status: AuthStatusDto }>('/api/auth/configure', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  toggleMultiUser: (enabled: boolean) =>
    request<{ ok: boolean; status: AuthStatusDto }>('/api/auth/multi-user', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
  changeOwnPassword: (body: { currentPassword: string; newPassword: string }) =>
    request<{ ok: boolean }>('/api/auth/change-my-password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listUsers: () =>
    request<{ multiUserEnabled: boolean; users: UserDto[] }>('/api/users'),
  createUser: (body: {
    username: string;
    displayName: string;
    password: string;
    role?: UserRole;
  }) =>
    request<UserDto>('/api/users', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateUser: (
    id: string,
    body: { displayName?: string; password?: string; disabled?: boolean; role?: UserRole },
  ) =>
    request<UserDto>(`/api/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteUser: (id: string) =>
    request<{ ok: boolean }>(`/api/users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Accounts
  getAccounts: () => request<PlatformAccountDto[]>('/api/accounts'),
  reorderAccounts: (accountIds: string[]) =>
    request<{ ok: boolean; accountIds: string[] }>('/api/accounts/reorder', {
      method: 'PUT',
      body: JSON.stringify({ accountIds }),
    }),
  createQQAccount: (body: {
    displayName: string;
    mode: 'public_only' | 'cookie';
    cookie?: string;
    uin?: string;
  }) =>
    request<PlatformAccountDto>('/api/accounts/qqmusic', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createNetEaseAccount: (body: {
    displayName: string;
    mode: 'public_only' | 'cookie';
    cookie?: string;
    userId?: string;
  }) =>
    request<PlatformAccountDto>('/api/accounts/netease', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createYouTubeMusicAccount: (body: {
    displayName: string;
    mode: 'public_only' | 'cookie' | 'oauth';
    cookieOrCurl?: string;
    authUser?: string;
    clientId?: string;
    clientSecret?: string;
    redirectUri?: string;
    region?: string;
    language?: string;
  }) =>
    request<
      PlatformAccountDto | { account: PlatformAccountDto; accountId: string; authUrl: string }
    >('/api/accounts/youtubemusic', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createAppleMusicAccount: (body: {
    displayName: string;
    authMode: 'web_token' | 'developer_token';
    developerToken: string;
    mediaUserToken: string;
    storefront: string;
    preferredLocale: string;
  }) =>
    request<PlatformAccountDto>('/api/accounts/applemusic', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createSpotifyAccount: (body: {
    displayName: string;
    clientId: string;
    redirectUri?: string;
    webSearchToken?: string;
  }) =>
    request<{ account: PlatformAccountDto; authUrl: string }>('/api/accounts/spotify', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  connectNavidrome: (body: ConnectNavidromeInput) =>
    request<PlatformAccountDto>('/api/accounts/navidrome/connect', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  connectJellyfin: (body: ConnectJellyfinInput) =>
    request<PlatformAccountDto>('/api/accounts/jellyfin/connect', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  connectPlex: (body: ConnectPlexInput) =>
    request<PlatformAccountDto>('/api/accounts/plex/connect', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  connectTidal: (body: ConnectTidalInput) =>
    request<
      PlatformAccountDto | { account: PlatformAccountDto; accountId: string; authUrl: string }
    >('/api/accounts/tidal/connect', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  connectDeezer: (body: ConnectDeezerInput) =>
    request<PlatformAccountDto>('/api/accounts/deezer/connect', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  connectQobuz: (body: ConnectQobuzInput) =>
    request<PlatformAccountDto>('/api/accounts/qobuz/connect', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  connectBilibili: (body: ConnectBilibiliInput) =>
    request<PlatformAccountDto>('/api/accounts/bilibili/connect', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  connectYouTube: (body: ConnectYouTubeInput) =>
    request<
      PlatformAccountDto | { account: PlatformAccountDto; accountId: string; authUrl: string }
    >('/api/accounts/youtube/connect', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  searchBilibiliCreators: (accountId: string, q: string) =>
    request<BilibiliCreatorSearchResultDto[]>(
      `/api/accounts/${encodeURIComponent(accountId)}/bilibili/search-creators?q=${encodeURIComponent(q)}`,
    ),
  getVideoCreatorsLibrary: () =>
    request<{
      creators: PreferredCreator[];
      presets: { bilibili: PreferredCreator[]; youtube: PreferredCreator[] };
    }>('/api/settings/video-creators'),
  saveVideoCreatorsLibrary: (creators: PreferredCreator[]) =>
    request<{
      creators: PreferredCreator[];
      presets: { bilibili: PreferredCreator[]; youtube: PreferredCreator[] };
    }>('/api/settings/video-creators', {
      method: 'PUT',
      body: JSON.stringify({ creators }),
    }),
  getVideoLibraryItems: (
    params: {
      accountId: string;
      playlistId: string;
      playlistName?: string;
      refresh?: boolean;
    },
    options?: { signal?: AbortSignal },
  ) => {
    const qs = new URLSearchParams({
      accountId: params.accountId,
      playlistId: params.playlistId,
      ...(params.playlistName ? { playlistName: params.playlistName } : {}),
      ...(params.refresh ? { refresh: 'true' } : {}),
    });
    return requestAsync<VideoLibraryListResponseDto>(`/api/video-library/items?${qs.toString()}`, {
      signal: options?.signal,
    });
  },
  searchVideoLibraryCandidates: (body: VideoLibrarySearchCandidatesInput) =>
    request<CanonicalTrack[]>('/api/video-library/search-candidates', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  replaceVideoLibraryItem: (body: VideoLibraryReplaceInput) =>
    request<VideoLibraryReplaceResultDto>('/api/video-library/replace', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateAccount: (id: string, body: UpdateAccountCredentialsPayload) =>
    request<PlatformAccountDto>(`/api/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  updateAccountCredentials: (id: string, body: UpdateAccountCredentialsPayload) =>
    request<PlatformAccountDto>(`/api/accounts/${id}/credentials`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  scanAccountLibrary: (id: string) =>
    request<{ triggered: boolean; message: string }>(`/api/accounts/${id}/scan-library`, {
      method: 'POST',
    }),
  retryAccountNotFound: (id: string, body?: RetryNotFoundRequest) =>
    requestAsync<AccountRetryNotFoundResultDto>(`/api/accounts/${id}/retry-not-found`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  updateSpotifyWebToken: (id: string, webSearchToken: string) =>
    request<{ account: PlatformAccountDto; valid: boolean; message: string }>(
      `/api/accounts/${id}/spotify/web-token`,
      {
        method: 'PATCH',
        body: JSON.stringify({ webSearchToken }),
      },
    ),
  getSpotifyAuthUrl: (id: string) =>
    request<{ authUrl: string }>(`/api/accounts/${id}/spotify/auth-url`),
  getTidalAuthUrl: (id: string, redirectUri?: string) => {
    const qs = redirectUri ? `?redirectUri=${encodeURIComponent(redirectUri)}` : '';
    return request<{ authUrl: string }>(`/api/accounts/${id}/tidal/auth-url${qs}`);
  },
  getYouTubeAuthUrl: (id: string, redirectUri?: string) => {
    const qs = redirectUri ? `?redirectUri=${encodeURIComponent(redirectUri)}` : '';
    return request<{ authUrl: string }>(`/api/accounts/${id}/youtube/auth-url${qs}`);
  },
  checkAccount: (id: string) =>
    request<PlatformAccountDto>(`/api/accounts/${id}/check`, { method: 'POST' }),
  deleteAccount: (id: string) => request<void>(`/api/accounts/${id}`, { method: 'DELETE' }),
  getPlaylists: (accountId: string, options?: { signal?: AbortSignal }) =>
    requestAsync<PlaylistSummary[]>(`/api/accounts/${accountId}/playlists`, {
      signal: options?.signal,
    }),
  createPlaylist: (
    accountId: string,
    body: { name: string; description?: string; isPublic?: boolean },
  ) =>
    request<PlaylistSummary>(`/api/accounts/${accountId}/playlists`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  searchAccountTracks: (accountId: string, q: string) =>
    request<CanonicalTrack[]>(
      `/api/accounts/${accountId}/search?q=${encodeURIComponent(q)}`,
    ),

  // Rules & Runs
  getRules: () => request<SyncRuleDto[]>('/api/rules'),
  createRule: (body: {
    name: string;
    sourceAccountId: string;
    sourcePlaylistId: string;
    sourcePlaylistName?: string;
    extraSources?: RuleSourceInput[];
    targetAccountId: string;
    targetPlaylistId: string;
    targetPlaylistName?: string;
    syncMode?: SyncMode;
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
  }) => request<SyncRuleDto>('/api/rules', { method: 'POST', body: JSON.stringify(body) }),
  updateRule: (
    id: string,
    body: Partial<Omit<SyncRuleDto, 'extraSources'>> & {
      extraSources?: RuleSourceInput[];
      resetMappingsOnEndpointChange?: boolean;
    },
  ) =>
    request<SyncRuleDto>(`/api/rules/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  resetRuleState: (id: string, mode: 'unmatched' | 'snapshots' | 'all') =>
    request<{ mode: string; deletedMappings: number; deletedSnapshots: number }>(
      `/api/rules/${id}/reset-state`,
      { method: 'POST', body: JSON.stringify({ mode }) },
    ),
  deleteRule: (id: string) => request<void>(`/api/rules/${id}`, { method: 'DELETE' }),
  reorderRules: (ruleIds: string[]) =>
    request<{ ok: boolean; ruleIds: string[] }>('/api/rules/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ruleIds }),
    }),
  dryRunRule: (id: string, maxTracks = 30) =>
    requestAsync<DryRunResultDto>(`/api/rules/${id}/dry-run`, {
      method: 'POST',
      body: JSON.stringify({ maxTracks }),
    }),
  getRuleDiff: (id: string) => requestAsync<RuleDiffDto>(`/api/rules/${id}/diff`),
  resyncMissingDiffTracks: (
    id: string,
    body: { mode: 'restore_mapped' | 'reset_and_resync'; sourceTrackIds?: string[] },
  ) =>
    requestAsync<{
      mode: 'restore_mapped' | 'reset_and_resync';
      restoredCount: number;
      resetCount: number;
      skippedCount: number;
      message: string;
    }>(`/api/rules/${id}/diff/resync-missing`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  removeDiffTracks: (
    id: string,
    body: {
      side: 'SOURCE' | 'TARGET';
      trackIds: string[];
      keepOne?: boolean;
      keepOneTrackIds?: string[];
    },
  ) =>
    request<{ side: 'SOURCE' | 'TARGET'; removedCount: number; message: string }>(
      `/api/rules/${id}/diff/remove-tracks`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
  copyDiffTracks: (
    id: string,
    body: {
      sourceSide: 'SOURCE' | 'TARGET';
      tracks: CanonicalTrack[];
      destAccountId: string;
      destPlaylistId: string;
      removeAfterCopy?: boolean;
    },
  ) =>
    request<{
      copiedCount: number;
      alreadyPresentCount: number;
      notFoundCount: number;
      removedFromOriginCount: number;
      message: string;
    }>(`/api/rules/${id}/diff/copy-to-playlist`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  syncRule: (id: string, force = false) =>
    requestAsync<SyncRunDto>(`/api/rules/${id}/sync`, {
      method: 'POST',
      body: JSON.stringify({ force }),
    }),
  retryRuleNotFound: (id: string, body?: RetryNotFoundRequest) =>
    requestAsync<RuleRetryNotFoundResultDto>(`/api/rules/${id}/retry-not-found`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  cancelSyncRule: (id: string) =>
    request<{ cancelled: boolean; message: string }>(`/api/rules/${id}/cancel`, {
      method: 'POST',
    }),
  syncAllRules: (ruleIds?: string[]) =>
    requestAsync<{
      started: number;
      skipped: number;
      results: Array<{ ruleId: string; status: string; error?: string }>;
    }>('/api/rules/sync-all', {
      method: 'POST',
      body: JSON.stringify({ ruleIds }),
    }),
  getRuns: () => request<SyncRunDto[]>('/api/runs'),
  getMappings: (filters?: { ruleId?: string; status?: string; q?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (filters?.ruleId) params.set('ruleId', filters.ruleId);
    if (filters?.status) params.set('status', filters.status);
    if (filters?.q) params.set('q', filters.q);
    if (filters?.limit) params.set('limit', String(filters.limit));
    const qs = params.toString();
    return request<TrackMappingDto[]>(`/api/mappings${qs ? `?${qs}` : ''}`);
  },
  getMappingsPage: (filters: {
    ruleId?: string;
    status?: string;
    q?: string;
    page: number;
    pageSize: number;
  }) => {
    const params = new URLSearchParams();
    if (filters.ruleId) params.set('ruleId', filters.ruleId);
    if (filters.status) params.set('status', filters.status);
    if (filters.q) params.set('q', filters.q);
    params.set('page', String(filters.page));
    params.set('pageSize', String(filters.pageSize));
    return request<PaginatedMappingsDto>(`/api/mappings?${params.toString()}`);
  },

  // Reviews
  getReviews: (resolved = false) =>
    request<ReviewItemDto[]>(`/api/reviews?resolved=${resolved}`),
  getReviewsList: (params: {
    bucket?: ReviewBucket;
    ruleId?: string;
    reason?: string;
    search?: string;
    sort?: 'score_desc' | 'score_asc' | 'newest' | 'oldest';
    page?: number;
    pageSize?: number;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.bucket) qs.set('bucket', params.bucket);
    if (params.ruleId) qs.set('ruleId', params.ruleId);
    if (params.reason) qs.set('reason', params.reason);
    if (params.search?.trim()) qs.set('search', params.search.trim());
    if (params.sort) qs.set('sort', params.sort);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return request<ReviewListResponseDto>(`/api/reviews/list?${qs.toString()}`);
  },
  aiTriageReviews: (body: Partial<ReviewAiTriageRequest> = {}) =>
    requestAsync<ReviewAiTriageResultDto>('/api/reviews/ai-triage', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  clearReviews: (mode: 'reset_for_resync' | 'ignore_all' = 'reset_for_resync', ruleId?: string) => {
    const params = new URLSearchParams({ mode });
    if (ruleId) params.set('ruleId', ruleId);
    return request<{ clearedReviews: number; resetMappings: number }>(
      `/api/reviews?${params.toString()}`,
      { method: 'DELETE' },
    );
  },
  resolveReview: (
    id: string,
    body: {
      action: 'select_candidate' | 'manual_track' | 'ignore' | 'block_artist';
      candidateIndex?: number;
      customTrack?: CanonicalTrack;
      blockArtistName?: string;
    },
  ) =>
    request<{ status: string; addedTrackId?: string; blockedArtist?: string }>(
      `/api/reviews/${id}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
  batchResolveReviews: (body: {
    reviewIds: string[];
    action: 'select_top_candidate' | 'ignore';
  }) =>
    request<{
      succeeded: number;
      failed: number;
      errors: Array<{ id: string; error: string }>;
    }>('/api/reviews/batch-resolve', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Settings
  getAiSettings: () => request<AiSettings>('/api/settings/ai'),
  saveAiSettings: (body: AiSettings) =>
    request<AiSettings>('/api/settings/ai', { method: 'PUT', body: JSON.stringify(body) }),
  testAiSettings: (body: AiSettings & { testTarget?: 'ollama' | 'openai_compatible' }) =>
    request<{ ok: boolean; latencyMs: number; message: string }>('/api/settings/ai/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listOllamaModels: (baseUrl: string) =>
    request<{ models: string[]; error?: string }>(
      `/api/settings/ollama/models?baseUrl=${encodeURIComponent(baseUrl)}`,
    ),
  getNotificationSettings: () => request<NotificationSettings>('/api/settings/notifications'),
  saveNotificationSettings: (body: NotificationSettings) =>
    request<NotificationSettings>('/api/settings/notifications', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  testNotificationSettings: (body: NotificationSettings) =>
    request<{ ok: boolean; message: string }>('/api/settings/notifications/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  testMissingTrackWebhook: (body: NotificationSettings) =>
    request<{ ok: boolean; message: string }>('/api/settings/notifications/test-missing-webhook', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getMusicBrainzSettings: () => request<MusicBrainzSettings>('/api/settings/musicbrainz'),
  saveMusicBrainzSettings: (body: MusicBrainzSettings) =>
    request<MusicBrainzSettings>('/api/settings/musicbrainz', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  testMusicBrainzSettings: () =>
    request<MusicBrainzTestResultDto>('/api/settings/musicbrainz/test', {
      method: 'POST',
    }),
  getDiscogsSettings: () => request<DiscogsSettingsDto>('/api/settings/discogs'),
  saveDiscogsSettings: (body: DiscogsSettings) =>
    request<DiscogsSettingsDto>('/api/settings/discogs', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  // Backup & Restore
  exportBackup: (options?: { includeCredentials?: boolean; includeHistory?: boolean }) => {
    const qs = new URLSearchParams();
    if (options?.includeCredentials) qs.set('includeCredentials', 'true');
    if (options?.includeHistory) qs.set('includeHistory', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<TunesyncBackupPayload>(`/api/backup/export${suffix}`);
  },
  exportBackupEncrypted: (opts: {
    includeCredentials?: boolean;
    includeHistory?: boolean;
    passphrase?: string;
  }) =>
    request<TunesyncBackupPayload | TunesyncEncryptedBackup>('/api/backup/export', {
      method: 'POST',
      body: JSON.stringify(opts),
    }),
  decryptBackup: (encryptedBackup: TunesyncEncryptedBackup, passphrase: string) =>
    request<{ payload: TunesyncBackupPayload }>('/api/backup/decrypt', {
      method: 'POST',
      body: JSON.stringify({ encryptedBackup, passphrase }),
    }),
  importBackup: (payload: {
    mode: 'merge' | 'replace';
    backup?: TunesyncBackupPayload;
    encryptedBackup?: TunesyncEncryptedBackup;
    passphrase?: string;
  }) =>
    request<BackupImportResultDto>('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Scheduled Auto-Backup & Local Rolling Archive
  getAutoBackupStatus: () => request<AutoBackupStatusDto>('/api/settings/auto-backup'),
  saveAutoBackupSettings: (settings: AutoBackupSettings) =>
    request<AutoBackupStatusDto>('/api/settings/auto-backup', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  testWebdavConnection: (settings: AutoBackupSettings) =>
    request<{ ok: boolean; message: string }>('/api/settings/auto-backup/test-webdav', {
      method: 'POST',
      body: JSON.stringify(settings),
    }),
  runAutoBackupNow: () =>
    request<{ run: AutoBackupRunRecord; status: AutoBackupStatusDto }>(
      '/api/settings/auto-backup/run',
      {
        method: 'POST',
      },
    ),
  getLocalBackupDownloadUrl: (fileName: string) =>
    `/api/backup/local/${encodeURIComponent(fileName)}`,
  deleteLocalBackup: (fileName: string) =>
    request<{ localFiles: LocalBackupFileDto[] }>(
      `/api/backup/local/${encodeURIComponent(fileName)}`,
      {
        method: 'DELETE',
      },
    ),
  restoreLocalBackup: (
    fileName: string,
    opts: { mode: 'merge' | 'replace'; passphrase?: string },
  ) =>
    request<BackupImportResultDto>(`/api/backup/local/${encodeURIComponent(fileName)}/restore`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),

  // Dead Track Monitor
  getDeadTrackStatus: () => request<DeadTrackMonitorStatusDto>('/api/dead-tracks/status'),
  saveDeadTrackSettings: (settings: DeadTrackMonitorSettings) =>
    request<DeadTrackMonitorStatusDto>('/api/dead-tracks/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  runDeadTrackScan: (opts?: DeadTrackScanRequest) =>
    requestAsync<{ scan: DeadTrackScanRecord; status: DeadTrackMonitorStatusDto }>(
      '/api/dead-tracks/scan',
      {
        method: 'POST',
        body: JSON.stringify(opts ?? {}),
      },
    ),
  listDeadTracks: (params?: {
    status?: DeadTrackStatus;
    platform?: Platform;
    accountId?: string;
    search?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.platform) qs.set('platform', params.platform);
    if (params?.accountId) qs.set('accountId', params.accountId);
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<DeadTrackFindingDto[]>(`/api/dead-tracks${suffix}`);
  },
  searchDeadTrackAlternatives: (
    findingId: string,
    opts?: DeadTrackSearchAlternativesRequest,
  ) =>
    request<DeadTrackAlternativesDto>(
      `/api/dead-tracks/${encodeURIComponent(findingId)}/alternatives`,
      {
        method: 'POST',
        body: JSON.stringify(opts ?? {}),
      },
    ),
  replaceDeadTrack: (findingId: string, opts: DeadTrackReplaceRequest) =>
    request<DeadTrackReplaceResultDto>(
      `/api/dead-tracks/${encodeURIComponent(findingId)}/replace`,
      {
        method: 'POST',
        body: JSON.stringify(opts),
      },
    ),
  updateDeadTrackStatus: (findingId: string, status: 'OPEN' | 'IGNORED') =>
    request<DeadTrackFindingDto>(
      `/api/dead-tracks/${encodeURIComponent(findingId)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    ),
  batchUpdateDeadTrackStatus: (ids: string[], status: 'OPEN' | 'IGNORED') =>
    request<{ updated: number; status: 'OPEN' | 'IGNORED' }>('/api/dead-tracks/batch-status', {
      method: 'POST',
      body: JSON.stringify({ ids, status }),
    }),
  deleteDeadTrack: (findingId: string) =>
    request<{ deleted: boolean; id: string }>(
      `/api/dead-tracks/${encodeURIComponent(findingId)}`,
      {
        method: 'DELETE',
      },
    ),

  // Playlist Transfer (Import / Export)
  parseTransferFile: (req: TransferParseFileRequest) =>
    request<TransferParseResultDto>('/api/transfer/parse-file', {
      method: 'POST',
      body: JSON.stringify(req),
    }),
  parseTransferLink: (url: string) =>
    requestAsync<TransferParseResultDto>('/api/transfer/parse-link', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  listDiscogsFolders: (body: { username?: string; token?: string }) =>
    request<{ folders: DiscogsFolderDto[] }>('/api/transfer/discogs-folders', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  parseDiscogs: (
    body: Omit<TransferParseDiscogsRequest, 'maxReleases'> & { maxReleases?: number },
  ) =>
    requestAsync<TransferParseResultDto>('/api/transfer/parse-discogs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  matchTransferTracks: (req: TransferMatchRequest) =>
    requestAsync<TransferMatchResultDto>('/api/transfer/match', {
      method: 'POST',
      body: JSON.stringify(req),
    }),
  commitTransferTracks: (req: TransferCommitRequest) =>
    requestAsync<TransferCommitResultDto>('/api/transfer/commit', {
      method: 'POST',
      body: JSON.stringify(req),
    }),
  exportTransferPlaylist: (req: TransferExportRequest) =>
    requestAsync<TransferExportResultDto>('/api/transfer/export', {
      method: 'POST',
      body: JSON.stringify(req),
    }),

  // My Library & Multi-Source Lyrics
  getLibraryTracks: (params?: {
    platform?: Platform;
    accountId?: string;
    ruleId?: string;
    versionType?: TrackVersionType;
    tag?: string;
    language?: TrackLanguage;
    decade?: TrackDecade;
    durationBucket?: DurationBucket;
    coverage?: LibraryCoverageFilter;
    artist?: string;
    album?: string;
    onlyDead?: boolean;
    onlyStarred?: boolean;
    showArchived?: boolean;
    searchLyrics?: boolean;
    q?: string;
    sort?: 'recent' | 'title' | 'artist' | 'duration' | 'starred' | 'platforms';
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.platform) qs.set('platform', params.platform);
    if (params?.accountId) qs.set('accountId', params.accountId);
    if (params?.ruleId) qs.set('ruleId', params.ruleId);
    if (params?.versionType) qs.set('versionType', params.versionType);
    if (params?.tag) qs.set('tag', params.tag);
    if (params?.language) qs.set('language', params.language);
    if (params?.decade) qs.set('decade', params.decade);
    if (params?.durationBucket) qs.set('durationBucket', params.durationBucket);
    if (params?.coverage && params.coverage !== 'all') qs.set('coverage', params.coverage);
    if (params?.artist) qs.set('artist', params.artist);
    if (params?.album) qs.set('album', params.album);
    if (params?.onlyDead) qs.set('onlyDead', 'true');
    if (params?.onlyStarred) qs.set('onlyStarred', 'true');
    if (params?.showArchived) qs.set('showArchived', 'true');
    if (params?.searchLyrics) qs.set('searchLyrics', 'true');
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.sort) qs.set('sort', params.sort);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<LibraryListResponseDto>(`/api/library/tracks${suffix}`);
  },
  getLibraryFilters: () => request<LibraryFiltersDto>('/api/library/filters'),
  getLibraryArtists: (params?: {
    platform?: Platform;
    accountId?: string;
    ruleId?: string;
    tag?: string;
    language?: TrackLanguage;
    decade?: TrackDecade;
    onlyStarred?: boolean;
    showArchived?: boolean;
    q?: string;
    sort?: 'tracks' | 'name' | 'platforms' | 'recent';
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.platform) qs.set('platform', params.platform);
    if (params?.accountId) qs.set('accountId', params.accountId);
    if (params?.ruleId) qs.set('ruleId', params.ruleId);
    if (params?.tag) qs.set('tag', params.tag);
    if (params?.language) qs.set('language', params.language);
    if (params?.decade) qs.set('decade', params.decade);
    if (params?.onlyStarred) qs.set('onlyStarred', 'true');
    if (params?.showArchived) qs.set('showArchived', 'true');
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.sort) qs.set('sort', params.sort);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<LibraryArtistsResponseDto>(`/api/library/artists${suffix}`);
  },
  getLibraryAlbums: (params?: {
    platform?: Platform;
    accountId?: string;
    ruleId?: string;
    tag?: string;
    language?: TrackLanguage;
    decade?: TrackDecade;
    artist?: string;
    onlyStarred?: boolean;
    showArchived?: boolean;
    q?: string;
    sort?: 'tracks' | 'name' | 'platforms' | 'recent';
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.platform) qs.set('platform', params.platform);
    if (params?.accountId) qs.set('accountId', params.accountId);
    if (params?.ruleId) qs.set('ruleId', params.ruleId);
    if (params?.tag) qs.set('tag', params.tag);
    if (params?.language) qs.set('language', params.language);
    if (params?.decade) qs.set('decade', params.decade);
    if (params?.artist) qs.set('artist', params.artist);
    if (params?.onlyStarred) qs.set('onlyStarred', 'true');
    if (params?.showArchived) qs.set('showArchived', 'true');
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.sort) qs.set('sort', params.sort);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<LibraryAlbumsResponseDto>(`/api/library/albums${suffix}`);
  },
  organizeLibraryTracks: (body: LibraryBatchOrganizeInput) =>
    request<LibraryBatchOrganizeResultDto>('/api/library/tracks/organize', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  autoTagLibraryTracks: (body?: LibraryAutoTagInput) =>
    requestAsync<LibraryAutoTagResultDto>('/api/library/tracks/auto-tag', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  addLibraryTracksToPlaylist: (body: LibraryAddToPlaylistInput) =>
    requestAsync<LibraryAddToPlaylistResultDto>('/api/library/tracks/add-to-playlist', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getLibraryAudit: (params?: {
    scope?: LibraryAuditScope;
    platform?: Platform;
    ruleId?: string;
    accountId?: string;
    playlistId?: string;
    playlistName?: string;
    category?: LibraryAuditCategory;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.scope) qs.set('scope', params.scope);
    if (params?.platform) qs.set('platform', params.platform);
    if (params?.ruleId) qs.set('ruleId', params.ruleId);
    if (params?.accountId) qs.set('accountId', params.accountId);
    if (params?.playlistId) qs.set('playlistId', params.playlistId);
    if (params?.playlistName) qs.set('playlistName', params.playlistName);
    if (params?.category) qs.set('category', params.category);
    if (params?.q) qs.set('q', params.q);
    const query = qs.toString();
    return requestAsync<LibraryAuditResponseDto>(`/api/library/audit${query ? `?${query}` : ''}`);
  },
  removeLibraryAuditItems: (payload: LibraryAuditRemoveInput) =>
    request<LibraryAuditRemoveResultDto>('/api/library/audit/remove', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  dismissLibraryAuditGroups: (payload: LibraryAuditDismissInput) =>
    request<LibraryAuditDismissResultDto>('/api/library/audit/dismiss', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  restoreLibraryAuditDismissed: (groupId?: string) => {
    const qs = groupId ? `?groupId=${encodeURIComponent(groupId)}` : '';
    return request<LibraryAuditDismissResultDto>(`/api/library/audit/dismiss${qs}`, {
      method: 'DELETE',
    });
  },
  getLibraryLyrics: (params: {
    title: string;
    artist?: string;
    album?: string;
    durationMs?: number;
    platform?: Platform;
    trackId?: string;
    refresh?: boolean;
  }) => {
    const qs = new URLSearchParams();
    qs.set('title', params.title);
    if (params.artist) qs.set('artist', params.artist);
    if (params.album) qs.set('album', params.album);
    if (params.durationMs !== undefined) qs.set('durationMs', String(params.durationMs));
    if (params.platform) qs.set('platform', params.platform);
    if (params.trackId) qs.set('trackId', params.trackId);
    if (params.refresh) qs.set('refresh', 'true');
    return request<TrackLyricsDto>(`/api/library/lyrics?${qs.toString()}`);
  },
  getLibraryPreview: (params: {
    title: string;
    artist?: string;
    isrc?: string;
    cacheKey?: string;
    refresh?: boolean;
    skipDeezer?: boolean;
  }) => {
    const qs = new URLSearchParams();
    qs.set('title', params.title);
    if (params.artist) qs.set('artist', params.artist);
    if (params.isrc) qs.set('isrc', params.isrc);
    if (params.cacheKey) qs.set('cacheKey', params.cacheKey);
    if (params.refresh) qs.set('refresh', 'true');
    if (params.skipDeezer) qs.set('skipDeezer', 'true');
    return request<TrackPreviewResolveDto>(`/api/library/preview?${qs.toString()}`);
  },
  getLibraryPreviewStreamUrl: (url: string): string => {
    const qs = new URLSearchParams({ url });
    return `/api/library/preview/stream?${qs.toString()}`;
  },

  // Library Insights & Analytics
  getInsightsOverview: (range: InsightsRange = '30d') => {
    const qs = new URLSearchParams({ range });
    return request<InsightsOverviewDto>(`/api/insights/overview?${qs.toString()}`);
  },

  // System Version & Update Check
  getSystemVersion: (force = false) =>
    request<SystemVersionStatusDto>(`/api/system/version${force ? '?force=true' : ''}`),

  // MCP Server Settings
  getMcpSettings: () => request<McpSettingsDto>('/api/settings/mcp'),
  updateMcpSettings: (payload: UpdateMcpSettingsInput) =>
    request<McpSettingsDto>('/api/settings/mcp', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  rotateMcpToken: () =>
    request<McpTokenRotateResponseDto>('/api/settings/mcp/rotate-token', {
      method: 'POST',
    }),

  // Phase 8: Creator Feed Auto-Follow & Multi-P / Chapters Extraction
  resolveVideoCreator: (body: VideoCreatorResolveInput) =>
    request<VideoCreatorInfoDto>('/api/video-library/creators/resolve', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getVideoCreatorUploads: (params: {
    platform: 'bilibili' | 'youtube';
    creatorId: string;
    accountId?: string;
    musicOnly?: boolean;
    limit?: number;
  }) => {
    const qs = new URLSearchParams({
      platform: params.platform,
      creatorId: params.creatorId,
    });
    if (params.accountId) qs.set('accountId', params.accountId);
    if (params.musicOnly !== undefined) qs.set('musicOnly', params.musicOnly ? 'true' : 'false');
    if (params.limit) qs.set('limit', String(params.limit));
    return request<VideoCreatorUploadsResponseDto>(
      `/api/video-library/creators/uploads?${qs.toString()}`,
    );
  },
  getVideoCreatorSubscriptions: () =>
    request<VideoCreatorSubscriptionDto[]>('/api/video-library/subscriptions'),
  createVideoCreatorSubscription: (body: VideoCreatorSubscriptionCreateInput) =>
    request<VideoCreatorSubscriptionDto>('/api/video-library/subscriptions', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  blockVideoCreator: (body: {
    accountId: string;
    playlistId?: string;
    creatorId?: string;
    creatorName: string;
  }) =>
    request<{
      ok: boolean;
      creatorName: string;
      updatedRulesCount: number;
      totalMatchedRules: number;
    }>('/api/video-library/creators/block', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  parseVideoChapters: (body: VideoChaptersParseInput) =>
    requestAsync<VideoChaptersParseResultDto>('/api/video-library/parse-chapters', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // AI Music Content Classifier & Purifier
  scanPlaylistMusicPurifier: (
    body: MusicPurifyScanRequestInput,
    options?: { signal?: AbortSignal },
  ) =>
    requestAsync<MusicPurifyScanResponseDto>('/api/music-purifier/scan', {
      method: 'POST',
      body: JSON.stringify(body),
      signal: options?.signal,
    }),
  overrideMusicPurifier: (body: MusicPurifyOverrideRequestInput) =>
    request<MusicPurifyOverrideResultDto>('/api/music-purifier/override', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  extractPureMusicPlaylist: (body: MusicPurifyExtractRequestInput) =>
    requestAsync<MusicPurifyExtractResultDto>('/api/music-purifier/extract', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Phase 9: Smart Dynamic Playlists, Ephemeral Official Archives & Scrobble Integration
  getSmartPlaylists: () => request<SmartPlaylistRuleDto[]>('/api/smart-playlists'),
  previewSmartPlaylist: (filters: SmartPlaylistFilter, limit?: number) =>
    request<SmartPlaylistPreviewDto>('/api/smart-playlists/preview', {
      method: 'POST',
      body: JSON.stringify({ filters, ...(limit ? { limit } : {}) }),
    }),
  createSmartPlaylist: (body: CreateSmartPlaylistRuleInput) =>
    request<SmartPlaylistRuleDto>('/api/smart-playlists', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateSmartPlaylist: (id: string, body: UpdateSmartPlaylistRuleInput) =>
    request<SmartPlaylistRuleDto>(`/api/smart-playlists/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteSmartPlaylist: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/smart-playlists/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  runSmartPlaylist: (id: string, dryRun = false) =>
    requestAsync<SmartPlaylistRunResultDto>(`/api/smart-playlists/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      body: JSON.stringify({ dryRun }),
    }),

  getEphemeralArchives: (params?: { scan?: boolean; accountId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.scan === false) qs.set('scan', '0');
    if (params?.accountId) qs.set('accountId', params.accountId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestAsync<EphemeralArchiveOverviewDto>(`/api/ephemeral-archives${suffix}`);
  },
  createEphemeralArchive: (body: CreateEphemeralArchiveInput) =>
    request<EphemeralArchiveRuleDto>('/api/ephemeral-archives', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getScrobbleSettings: () => request<ScrobbleSettingsDto>('/api/insights/scrobble/settings'),
  updateScrobbleSettings: (body: ScrobbleSettingsUpdateInput) =>
    request<ScrobbleSettingsDto>('/api/insights/scrobble/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  testScrobbleConnection: (body: ScrobbleSettingsUpdateInput) =>
    request<{
      ok: boolean;
      provider: ScrobbleProvider;
      username: string;
      totalScrobbles: number;
      message: string;
    }>('/api/insights/scrobble/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getScrobbleOverview: (range: ScrobbleRange = '1month', limit = 30) =>
    request<ScrobbleOverviewDto>(
      `/api/insights/scrobble?range=${encodeURIComponent(range)}&limit=${limit}`,
    ),
  syncScrobblePlaylist: (body: ScrobbleSyncPlaylistInput) =>
    requestAsync<ScrobbleSyncPlaylistResultDto>('/api/insights/scrobble/sync-playlist', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Phase 10: Local Music Folder Direct Scanner & Compliant Interop
  getLocalFolders: () => request<LocalMusicFolderDto[]>('/api/local-folders'),
  getLocalFolderSettings: () => request<LocalMusicFolderSettingsDto>('/api/local-folders/settings'),
  updateLocalFolderSettings: (quarantineDir: string) =>
    request<LocalMusicFolderSettingsDto>('/api/local-folders/settings', {
      method: 'PUT',
      body: JSON.stringify({ quarantineDir }),
    }),
  reorderLocalFolders: (folderIds: string[]) =>
    request<LocalMusicFolderDto[]>('/api/local-folders/priority', {
      method: 'PUT',
      body: JSON.stringify({ folderIds }),
    }),
  addLocalFolder: (body: CreateLocalMusicFolderInput) =>
    request<{ folder: LocalMusicFolderDto; scanResult?: LocalMusicScanResultDto }>(
      '/api/local-folders',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
  deleteLocalFolder: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/local-folders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  scanLocalFolder: (id: string) =>
    requestAsync<LocalMusicScanResultDto>(`/api/local-folders/${encodeURIComponent(id)}/scan`, {
      method: 'POST',
    }),
  scanLocalFolderDedup: (body: LocalFolderDedupScanInput) =>
    requestAsync<LocalFolderDedupScanResultDto>('/api/local-folders/dedup/scan', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  quarantineLocalFolderDuplicates: (body: LocalFolderDedupQuarantineInput) =>
    requestAsync<LocalFileOperationMutationDto>('/api/local-folders/dedup/quarantine', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  previewLocalFolderOrganize: (body: LocalFolderOrganizePreviewInput) =>
    requestAsync<LocalFolderOrganizePreviewResultDto>('/api/local-folders/organize/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  executeLocalFolderOrganize: (body: LocalFolderOrganizeExecuteRequestInput) =>
    requestAsync<LocalFileOperationMutationDto>('/api/local-folders/organize/execute', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getLocalFolderOperations: (limit = 50) =>
    request<LocalFileOperationListDto>(`/api/local-folders/operations?limit=${limit}`),
  getLocalFolderOperation: (batchId: string) =>
    request<LocalFileOperationDetailDto>(`/api/local-folders/operations/${encodeURIComponent(batchId)}`),
  restoreLocalFolderOperation: (batchId: string, itemIds?: string[]) =>
    requestAsync<LocalFileOperationMutationDto>(
      `/api/local-folders/operations/${encodeURIComponent(batchId)}/restore`,
      { method: 'POST', body: JSON.stringify(itemIds ? { itemIds } : {}) },
    ),
  purgeLocalFolderOperation: (batchId: string, body: LocalFileOperationPurgeInput) =>
    requestAsync<LocalFileOperationMutationDto>(
      `/api/local-folders/operations/${encodeURIComponent(batchId)}/purge`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  getLocalFolderEntries: (id: string, params?: { relativePath?: string; page?: number }) => {
    const query = new URLSearchParams({ relativePath: params?.relativePath ?? '' });
    if (params?.page !== undefined) query.set('page', String(params.page));
    return request<LocalFolderDirectoryEntriesDto>(
      `/api/local-folders/${encodeURIComponent(id)}/entries?${query.toString()}`,
    );
  },
  identifyLocalFolderRelease: (id: string, body: LocalFolderIdentifyReleaseInput) =>
    requestAsync<LocalFolderReleaseIdentificationDto>(
      `/api/local-folders/${encodeURIComponent(id)}/entries/identify-release`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  prepareLocalFolderReleaseOrganize: (id: string, body: LocalFolderReleaseOrganizeSelectionInput) =>
    requestAsync<LocalFolderReleaseOrganizeSelectionDto>(
      `/api/local-folders/${encodeURIComponent(id)}/entries/organize-selection`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  getLocalFolderTracks: (
    id: string,
    params?: { q?: string; losslessOnly?: boolean; page?: number; pageSize?: number },
  ) => {
    const qs = new URLSearchParams();
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.losslessOnly) qs.set('losslessOnly', 'true');
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<LocalMusicFolderTracksResponseDto>(
      `/api/local-folders/${encodeURIComponent(id)}/tracks${suffix}`,
    );
  },
  getLocalFolderTransferTracks: (id: string) =>
    request<{ folderName: string; tracks: import('@tunesync/shared').ParsedTransferTrack[] }>(
      `/api/local-folders/${encodeURIComponent(id)}/transfer-tracks`,
    ),
  matchPlaylistToLocalFolder: (id: string, body: MatchPlaylistToLocalFolderInput) =>
    requestAsync<MatchPlaylistToLocalFolderResultDto>(
      `/api/local-folders/${encodeURIComponent(id)}/match-playlist`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  // Daily Discovery (每日发现)
  getDailyDiscoveryConfig: () =>
    request<DailyDiscoveryConfigDto & { nextRunAt: number | null }>('/api/daily-discovery/config'),
  updateDailyDiscoveryConfig: (
    body: Partial<
      Pick<
        DailyDiscoveryConfigDto,
        | 'enabled'
        | 'scheduleTime'
        | 'trackCount'
        | 'maxPerArtist'
        | 'cooldownDays'
        | 'exploreRatio'
        | 'minArtistTracks'
        | 'useAiExplore'
        | 'preferStudioOnly'
        | 'focusTags'
        | 'focusPrompt'
        | 'obscurityLevel'
        | 'weeklyRotation'
        | 'sourceRuleIds'
        | 'targets'
        | 'pinnedArtists'
        | 'blockedArtists'
        | 'blockedTracks'
      >
    >,
  ) =>
    request<DailyDiscoveryConfigDto & { nextRunAt: number | null }>('/api/daily-discovery/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  getDailyDiscoveryArtists: (limit = 60) =>
    request<{ artists: DailyDiscoveryArtistAffinityDto[]; totalLibraryTracks: number }>(
      `/api/daily-discovery/artists?limit=${limit}`,
    ),
  toggleDailyDiscoveryPinArtist: (artist: string, active: boolean) =>
    request<{ config: DailyDiscoveryConfigDto }>('/api/daily-discovery/artists/pin', {
      method: 'POST',
      body: JSON.stringify({ artist, active }),
    }),
  toggleDailyDiscoveryBlockArtist: (artist: string, active: boolean) =>
    request<{ config: DailyDiscoveryConfigDto }>('/api/daily-discovery/artists/block', {
      method: 'POST',
      body: JSON.stringify({ artist, active }),
    }),
  blockDailyDiscoveryTrack: (title: string, artist: string) =>
    request<{ config: DailyDiscoveryConfigDto }>('/api/daily-discovery/tracks/block', {
      method: 'POST',
      body: JSON.stringify({ title, artist }),
    }),
  unblockDailyDiscoveryTrack: (key: string) =>
    request<{ config: DailyDiscoveryConfigDto }>(
      `/api/daily-discovery/tracks/block/${encodeURIComponent(key)}`,
      { method: 'DELETE' },
    ),
  createDailyDiscoveryTargetPlaylist: (body: {
    accountId: string;
    name?: string;
    mode?: DailyDiscoveryTargetMode;
  }) =>
    request<{ target: DailyDiscoveryTargetDto; config: DailyDiscoveryConfigDto }>(
      '/api/daily-discovery/targets/create-playlist',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
  bindEmptyDailyDiscoveryTarget: (body: {
    accountId: string;
    playlistId: string;
    playlistName?: string;
    mode?: 'replace' | 'append';
  }) =>
    request<{ target: DailyDiscoveryTargetDto; config: DailyDiscoveryConfigDto }>(
      '/api/daily-discovery/targets/bind-empty',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
  generateDailyDiscovery: (body?: {
    pushToTargets?: boolean;
    runDate?: string;
    trackCount?: number;
  }) =>
    requestAsync<DailyDiscoveryRunDto>('/api/daily-discovery/generate', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  getDailyDiscoveryHistory: (params?: { search?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<DailyDiscoveryHistoryResponseDto>(`/api/daily-discovery/history${suffix}`);
  },
  getDailyDiscoveryRun: (runId: string) =>
    request<DailyDiscoveryRunDto>(`/api/daily-discovery/runs/${encodeURIComponent(runId)}`),
  deleteDailyDiscoveryRun: (runId: string) =>
    request<{ ok: boolean }>(`/api/daily-discovery/runs/${encodeURIComponent(runId)}`, {
      method: 'DELETE',
    }),
  saveDailyDiscoveryTrack: (
    trackId: string,
    body: { accountId: string; playlistId: string; playlistName?: string },
  ) =>
    request<{ track: DailyDiscoveryTrackDto; matchedPlatformTrackId: string }>(
      `/api/daily-discovery/tracks/${encodeURIComponent(trackId)}/save`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  // AI Taste Curator (inside Daily Discovery, Cloud LLM required)
  getAiCuratorStatus: () => request<AiCuratorStatusDto>('/api/daily-discovery/curator/status'),
  getAiCuratorHistory: (limit = 30) =>
    request<{ playlists: AiCuratedPlaylistDto[] }>(
      `/api/daily-discovery/curator/history?limit=${limit}`,
    ),
  generateAiCuratedPlaylist: (body: Partial<AiCuratorFiltersDto>) =>
    requestAsync<AiCuratedPlaylistDto>('/api/daily-discovery/curator/generate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  startAiCuratedPlaylist: (
    body: Partial<AiCuratorFiltersDto> & { excludeCuratedId?: string },
  ) =>
    request<AiCuratedPlaylistDto>('/api/daily-discovery/curator/generate', {
      method: 'POST',
      body: JSON.stringify({ ...body, background: true }),
    }),
  exportAiCuratedPlaylist: (
    curatedId: string,
    body: {
      accountId?: string;
      accountIds?: string[];
      playlistName?: string;
      existingEmptyPlaylistId?: string;
      existingEmptyPlaylistName?: string;
    },
  ) =>
    requestAsync<{
      record?: AiCuratedExportRecordDto;
      records: AiCuratedExportRecordDto[];
      failed: Array<{ accountId: string; accountName: string; platform: Platform; error: string }>;
      playlist: AiCuratedPlaylistDto;
    }>(`/api/daily-discovery/curator/${encodeURIComponent(curatedId)}/export`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  saveAiCuratedTrack: (
    curatedId: string,
    trackId: string,
    body: { accountId: string; playlistId: string; playlistName?: string },
  ) =>
    request<{ matchedPlatformTrackId: string; playlistName: string }>(
      `/api/daily-discovery/curator/${encodeURIComponent(curatedId)}/tracks/${encodeURIComponent(trackId)}/save`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
  deleteAiCuratedPlaylist: (curatedId: string) =>
    request<{ ok: boolean }>(`/api/daily-discovery/curator/${encodeURIComponent(curatedId)}`, {
      method: 'DELETE',
    }),

  // Release Radar
  getReleaseRadarConfig: () =>
    request<ReleaseRadarConfigDto & { nextRunAt: number | null }>('/api/release-radar/config'),
  updateReleaseRadarConfig: (body: Partial<ReleaseRadarConfigDto>) =>
    request<ReleaseRadarConfigDto & { nextRunAt: number | null }>('/api/release-radar/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  getReleaseRadarLatest: (limit = 10) =>
    request<{ latest: ReleaseRadarRunDto | null; history: ReleaseRadarRunDto[] }>(
      `/api/release-radar/latest?limit=${limit}`,
    ),
  scanReleaseRadar: (body?: {
    windowDays?: number;
    artistLimit?: number;
    pushToTargets?: boolean;
    notify?: boolean;
  }) =>
    requestAsync<ReleaseRadarRunDto>('/api/release-radar/scan', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  startReleaseRadarScan: (body?: {
    windowDays?: number;
    artistLimit?: number;
    pushToTargets?: boolean;
    notify?: boolean;
  }) =>
    request<ReleaseRadarRunDto>('/api/release-radar/scan', {
      method: 'POST',
      body: JSON.stringify({ ...(body ?? {}), background: true }),
    }),
  deleteReleaseRadarRun: (runId: string) =>
    request<{ ok: boolean }>(`/api/release-radar/runs/${encodeURIComponent(runId)}`, {
      method: 'DELETE',
    }),
  deleteReleaseRadarTrack: (runId: string, trackId: string) =>
    request<ReleaseRadarRunDto>(
      `/api/release-radar/runs/${encodeURIComponent(runId)}/tracks/${encodeURIComponent(trackId)}`,
      { method: 'DELETE' },
    ),
  removeReleaseRadarArtistFromRun: (runId: string, artistName: string) =>
    request<ReleaseRadarRunDto>(
      `/api/release-radar/runs/${encodeURIComponent(runId)}/block-artist`,
      {
        method: 'POST',
        body: JSON.stringify({ artistName }),
      },
    ),
  createReleaseRadarTarget: (body: {
    accountId: string;
    name?: string;
    mode?: DailyDiscoveryTargetMode;
  }) =>
    request<{ target: DailyDiscoveryTargetDto; config: ReleaseRadarConfigDto }>(
      '/api/release-radar/targets/create-playlist',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
  saveReleaseRadarTrack: (
    trackId: string,
    body: { runId: string; accountId: string; playlistId: string; playlistName?: string },
  ) =>
    request<{ matchedPlatformTrackId: string; track: ReleaseRadarTrackDto }>(
      `/api/release-radar/tracks/${encodeURIComponent(trackId)}/save`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),

  // Playlist Polish & Version Upgrade Audit
  previewPlaylistPolish: (body: {
    accountId: string;
    playlistId: string;
    playlistName?: string;
    sortBy?: PlaylistPolishSortBy;
  }) =>
    request<PlaylistPolishPreviewDto>('/api/playlist-polish/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  applyPlaylistDeduplicate: (body: {
    accountId: string;
    playlistId: string;
    removals: Array<{ keepTrackId: string; duplicateTrackIds: string[] }>;
  }) =>
    request<{ removedCount: number; restoredCount: number }>('/api/playlist-polish/deduplicate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  applyPlaylistSort: (body: {
    accountId: string;
    playlistId: string;
    orderedTrackIds: string[];
  }) =>
    request<{ reorderedCount: number }>('/api/playlist-polish/sort', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listPlaylistUpgradeRuns: (limit = 20) =>
    request<{ runs: VersionUpgradeScanResultDto[] }>(
      `/api/playlist-polish/upgrade-runs?limit=${limit}`,
    ),
  deletePlaylistUpgradeRun: (runId: string) =>
    request<{ ok: boolean }>(`/api/playlist-polish/upgrade-runs/${encodeURIComponent(runId)}`, {
      method: 'DELETE',
    }),
  scanPlaylistVersionUpgrades: (body: {
    accountId: string;
    playlistId: string;
    playlistName?: string;
    kinds?: VersionUpgradeKind[];
    maxTracks?: number;
  }) =>
    requestAsync<VersionUpgradeScanResultDto>('/api/playlist-polish/upgrade-scan', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  startPlaylistVersionUpgradeScan: (body: {
    accountId: string;
    playlistId: string;
    playlistName?: string;
    kinds?: VersionUpgradeKind[];
    maxTracks?: number;
  }) =>
    request<VersionUpgradeScanResultDto>('/api/playlist-polish/upgrade-scan', {
      method: 'POST',
      body: JSON.stringify({ ...body, background: true }),
    }),
  applyPlaylistVersionUpgrades: (body: {
    accountId: string;
    playlistId: string;
    runId?: string;
    replacements: Array<{ oldTrackId: string; newTrackId: string }>;
  }) =>
    request<{ replacedCount: number; skippedCount: number }>('/api/playlist-polish/upgrade-apply', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // SSE
  subscribeProgress: (onEvent: (event: SyncProgressEvent) => void): (() => void) => {
    const es = new EventSource('/api/sse');
    es.onmessage = (msg) => {
      try {
        const data = JSON.parse(msg.data) as SyncProgressEvent;
        onEvent(data);
      } catch {
        // ignore parse error
      }
    };
    return () => es.close();
  },
};
