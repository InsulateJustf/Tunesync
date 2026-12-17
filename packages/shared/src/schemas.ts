import { z } from 'zod';

export const PlatformSchema = z.enum([
  'qqmusic',
  'netease',
  'spotify',
  'apple_music',
  'youtube_music',
  'tidal',
  'deezer',
  'qobuz',
  'bilibili',
  'youtube',
  'navidrome',
  'jellyfin',
  'plex',
]);
export type Platform = z.infer<typeof PlatformSchema>;

export const LOCAL_MEDIA_PLATFORMS = ['navidrome', 'jellyfin', 'plex'] as const;
export type LocalMediaPlatform = (typeof LOCAL_MEDIA_PLATFORMS)[number];

export function isLocalMediaPlatform(platform: Platform): platform is LocalMediaPlatform {
  return platform === 'navidrome' || platform === 'jellyfin' || platform === 'plex';
}

export const VIDEO_PLATFORMS = ['bilibili', 'youtube'] as const;
export type VideoPlatform = (typeof VIDEO_PLATFORMS)[number];

export function isVideoPlatform(platform: Platform): platform is VideoPlatform {
  return platform === 'bilibili' || platform === 'youtube';
}

export const VideoContentModeSchema = z.enum([
  'STUDIO_AUDIO',
  'OFFICIAL_MV',
  'LIVE_PERFORMANCE',
  'ANY',
]);
export type VideoContentMode = z.infer<typeof VideoContentModeSchema>;

export const VIDEO_CONTENT_PRIORITIES = [
  'OFFICIAL_MV',
  'STUDIO_AUDIO',
  'LIVE_PERFORMANCE',
] as const;
export const VideoContentPrioritySchema = z.enum(VIDEO_CONTENT_PRIORITIES);
export type VideoContentPriority = z.infer<typeof VideoContentPrioritySchema>;

export const DEFAULT_VIDEO_CONTENT_PRIORITIES: VideoContentPriority[] = [
  'OFFICIAL_MV',
  'STUDIO_AUDIO',
];

/**
 * Resolves the ordered, coexisting video content priorities from VideoMatchOptions.
 * - Explicit `contentPriorities` array takes precedence (deduplicated; empty array = ANY).
 * - Legacy rules without `contentPriorities` derive seamlessly from `contentMode`.
 */
export function resolveVideoContentPriorities(
  options?: Pick<VideoMatchOptions, 'contentMode' | 'contentPriorities'> | null,
): VideoContentPriority[] {
  if (Array.isArray(options?.contentPriorities)) {
    const seen = new Set<VideoContentPriority>();
    const result: VideoContentPriority[] = [];
    for (const p of options.contentPriorities) {
      if (
        (p === 'OFFICIAL_MV' || p === 'STUDIO_AUDIO' || p === 'LIVE_PERFORMANCE') &&
        !seen.has(p)
      ) {
        seen.add(p);
        result.push(p);
      }
    }
    return result;
  }

  const mode = options?.contentMode;
  if (mode === 'ANY') return [];
  if (mode === 'OFFICIAL_MV') return ['OFFICIAL_MV'];
  if (mode === 'LIVE_PERFORMANCE') return ['LIVE_PERFORMANCE'];
  if (mode === 'STUDIO_AUDIO') return ['STUDIO_AUDIO'];
  return [...DEFAULT_VIDEO_CONTENT_PRIORITIES];
}

export const VideoMinQualitySchema = z.enum(['ANY', 'HD_720P', 'FHD_1080P']);
export type VideoMinQuality = z.infer<typeof VideoMinQualitySchema>;

export const PreferredCreatorSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(120),
  platform: z.enum(['bilibili', 'youtube']).optional(),
  isOfficial: z.boolean().optional(),
});
export type PreferredCreator = z.infer<typeof PreferredCreatorSchema>;

export const VideoMatchOptionsSchema = z.object({
  contentMode: VideoContentModeSchema.optional().default('STUDIO_AUDIO'),
  contentPriorities: z.array(VideoContentPrioritySchema).max(3).optional(),
  preferOfficialLabels: z.boolean().optional().default(true),
  preferredCreators: z.array(PreferredCreatorSchema).max(30).optional().default([]),
  blockedCreators: z.array(PreferredCreatorSchema).max(50).optional().default([]),
  strictCreatorsOnly: z.boolean().optional().default(false),
  preferSinglePart: z.boolean().optional().default(true),
  minQuality: VideoMinQualitySchema.optional(),
});
export type VideoMatchOptions = z.infer<typeof VideoMatchOptionsSchema>;

export const VideoCreatorsLibrarySchema = z.object({
  creators: z.array(PreferredCreatorSchema).max(100).default([]),
});
export type VideoCreatorsLibrary = z.infer<typeof VideoCreatorsLibrarySchema>;

const HttpUrlSchema = z
  .string()
  .trim()
  .min(1, '请输入有效的服务器地址')
  .refine((val) => {
    try {
      const u = new URL(val);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }, '服务器地址需以 http:// 或 https:// 开头');

export const AuthHealthStatusSchema = z.enum(['ACTIVE', 'EXPIRED', 'RATE_LIMITED', 'UNVERIFIED']);
export type AuthHealthStatus = z.infer<typeof AuthHealthStatusSchema>;

export const SyncModeSchema = z.enum(['APPEND_ONLY', 'MIRROR', 'BIDIRECTIONAL']);
export type SyncMode = z.infer<typeof SyncModeSchema>;

export const VersionPolicySchema = z.enum([
  'KEEP_ORIGINAL',
  'PREFER_STUDIO',
  'PREFER_LIVE',
  'STRICT_STUDIO',
  'STRICT_LIVE',
]);
export type VersionPolicy = z.infer<typeof VersionPolicySchema>;

export const VERSION_PRIORITY_TYPES = [
  'STUDIO',
  'LIVE',
  'ACOUSTIC',
  'REMIX',
  'INSTRUMENTAL',
] as const;
export const VersionPriorityTypeSchema = z.enum(VERSION_PRIORITY_TYPES);
export type VersionPriorityType = z.infer<typeof VersionPriorityTypeSchema>;

export const DEFAULT_VERSION_PRIORITIES: VersionPriorityType[] = [
  'STUDIO',
  'LIVE',
  'ACOUSTIC',
];

export interface ResolvedVersionPreferences {
  followSourceFirst: boolean;
  priorities: VersionPriorityType[];
  strictOnly: boolean;
  reviewOnFallback: boolean;
}

export function resolveRuleVersionPreferences(input?: {
  versionPolicy?: VersionPolicy | null;
  versionPriorities?: VersionPriorityType[] | null;
  strictVersionOnly?: boolean | null;
  reviewOnVersionFallback?: boolean | null;
}): ResolvedVersionPreferences {
  const policy = input?.versionPolicy ?? 'PREFER_STUDIO';
  const reviewOnFallback = Boolean(input?.reviewOnVersionFallback);

  if (Array.isArray(input?.versionPriorities) && input.versionPriorities.length > 0) {
    const seen = new Set<VersionPriorityType>();
    const priorities: VersionPriorityType[] = [];
    for (const item of input.versionPriorities) {
      if (
        (item === 'STUDIO' ||
          item === 'LIVE' ||
          item === 'ACOUSTIC' ||
          item === 'REMIX' ||
          item === 'INSTRUMENTAL') &&
        !seen.has(item)
      ) {
        seen.add(item);
        priorities.push(item);
      }
    }
    if (priorities.length > 0) {
      return {
        followSourceFirst: policy === 'KEEP_ORIGINAL',
        priorities,
        strictOnly:
          input?.strictVersionOnly !== undefined && input?.strictVersionOnly !== null
            ? Boolean(input.strictVersionOnly)
            : policy === 'STRICT_STUDIO' || policy === 'STRICT_LIVE',
        reviewOnFallback,
      };
    }
  }

  if (policy === 'STRICT_STUDIO') {
    return {
      followSourceFirst: false,
      priorities: ['STUDIO'],
      strictOnly: true,
      reviewOnFallback,
    };
  }
  if (policy === 'STRICT_LIVE') {
    return {
      followSourceFirst: false,
      priorities: ['LIVE'],
      strictOnly: true,
      reviewOnFallback,
    };
  }
  if (policy === 'PREFER_LIVE') {
    return {
      followSourceFirst: false,
      priorities: ['LIVE', 'STUDIO', 'ACOUSTIC'],
      strictOnly: Boolean(input?.strictVersionOnly),
      reviewOnFallback,
    };
  }
  if (policy === 'KEEP_ORIGINAL') {
    return {
      followSourceFirst: true,
      priorities: ['STUDIO', 'LIVE', 'ACOUSTIC'],
      strictOnly: Boolean(input?.strictVersionOnly),
      reviewOnFallback,
    };
  }
  return {
    followSourceFirst: false,
    priorities: ['STUDIO', 'LIVE', 'ACOUSTIC'],
    strictOnly: Boolean(input?.strictVersionOnly),
    reviewOnFallback,
  };
}

export const TrackVersionTypeSchema = z.enum([
  'STUDIO',
  'LIVE',
  'ACOUSTIC',
  'REMIX',
  'INSTRUMENTAL',
  'UNKNOWN',
]);
export type TrackVersionType = z.infer<typeof TrackVersionTypeSchema>;

export const ClassifierSourceSchema = z.enum(['RULE', 'MUSICBRAINZ', 'LLM', 'MANUAL']);
export type ClassifierSource = z.infer<typeof ClassifierSourceSchema>;

export const MappingStatusSchema = z.enum([
  'SYNCED',
  'DEGRADED',
  'NEEDS_REVIEW',
  'NOT_FOUND',
  'IGNORED',
]);
export type MappingStatus = z.infer<typeof MappingStatusSchema>;

export const ReviewReasonSchema = z.enum([
  'LOW_CONFIDENCE',
  'VERSION_DEGRADED',
  'STRICT_MISMATCH',
  'NOT_FOUND',
]);
export type ReviewReason = z.infer<typeof ReviewReasonSchema>;

export const SyncRunStatusSchema = z.enum(['RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED']);
export type SyncRunStatus = z.infer<typeof SyncRunStatusSchema>;

export const AiProviderModeSchema = z.enum(['disabled', 'ollama', 'openai_compatible']);
export type AiProviderMode = z.infer<typeof AiProviderModeSchema>;

export const TrackAvailabilitySchema = z.enum(['AVAILABLE', 'UNAVAILABLE']);
export type TrackAvailability = z.infer<typeof TrackAvailabilitySchema>;

export const DeadTrackReasonSchema = z.enum([
  'COPYRIGHT_REMOVED',
  'REGION_RESTRICTED',
  'DELETED_OR_PRIVATE',
  'NO_CATALOG_MATCH',
  'UNPLAYABLE',
]);
export type DeadTrackReason = z.infer<typeof DeadTrackReasonSchema>;

export const DeadTrackStatusSchema = z.enum(['OPEN', 'REPLACED', 'IGNORED', 'RECOVERED']);
export type DeadTrackStatus = z.infer<typeof DeadTrackStatusSchema>;

export const DeadTrackScanScopeSchema = z.enum(['RULE_PLAYLISTS', 'ALL_PLAYLISTS']);
export type DeadTrackScanScope = z.infer<typeof DeadTrackScanScopeSchema>;

export const CanonicalTrackSchema = z.object({
  platform: PlatformSchema,
  trackId: z.string(),
  title: z.string(),
  localizedTitles: z.record(z.string()).optional(),
  subtitle: z.string().optional(),
  artists: z.array(z.string()),
  album: z.string().optional(),
  releaseDate: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  isrc: z.string().optional(),
  previewUrl: z.string().optional(),
  coverUrl: z.string().optional(),
  externalUrl: z.string().optional(),
  isExplicit: z.boolean().optional(),
  versionType: TrackVersionTypeSchema.optional(),
  versionConfidence: z.number().min(0).max(1).optional(),
  classifierSource: ClassifierSourceSchema.optional(),
  availability: TrackAvailabilitySchema.optional(),
  unavailableReason: DeadTrackReasonSchema.optional(),
  unavailableDetail: z.string().optional(),
  channelName: z.string().optional(),
  channelId: z.string().optional(),
  isOfficialChannel: z.boolean().optional(),
  videoPartsCount: z.number().int().positive().optional(),
  videoWidth: z.number().int().positive().optional(),
  videoHeight: z.number().int().positive().optional(),
  videoHasHd: z.boolean().optional(),
  videoViewCount: z.number().int().nonnegative().optional(),
  videoTags: z.array(z.string()).optional(),
  videoZone: z.string().optional(),
  videoMusicAttribution: z.string().optional(),
});
export type CanonicalTrack = z.infer<typeof CanonicalTrackSchema>;

export const MatchCandidateSchema = z.object({
  track: CanonicalTrackSchema,
  score: z.number().min(0).max(1),
  versionType: TrackVersionTypeSchema,
  classifierSource: ClassifierSourceSchema,
  reason: z.string(),
  alreadyInTargetPlaylist: z.boolean().optional(),
});
export type MatchCandidate = z.infer<typeof MatchCandidateSchema>;

export const AiOllamaProfileSchema = z.object({
  enabled: z.boolean().default(false),
  baseUrl: z.string().default('http://127.0.0.1:11434/v1'),
  model: z.string().default('qwen2.5:3b'),
});
export type AiOllamaProfile = z.infer<typeof AiOllamaProfileSchema>;

export const AiCloudProfileSchema = z.object({
  enabled: z.boolean().default(false),
  baseUrl: z.string().default('https://api.openai.com/v1'),
  model: z.string().default('gpt-4o-mini'),
  apiKey: z.string().optional(),
  hasApiKey: z.boolean().optional(),
});
export type AiCloudProfile = z.infer<typeof AiCloudProfileSchema>;

export const AiScopeRoutingSchema = z.object({
  syncMatching: AiProviderModeSchema.default('disabled'),
  discovery: AiProviderModeSchema.default('disabled'),
});
export type AiScopeRouting = z.infer<typeof AiScopeRoutingSchema>;

export const AiScopeSchema = z.enum(['sync_matching', 'discovery']);
export type AiScope = z.infer<typeof AiScopeSchema>;

export const AiSettingsSchema = z.object({
  mode: AiProviderModeSchema,
  baseUrl: z.string().default('http://127.0.0.1:11434/v1'),
  apiKey: z.string().optional(),
  model: z.string().default('qwen2.5:3b'),
  hasApiKey: z.boolean().optional(),
  ollama: AiOllamaProfileSchema.optional(),
  cloud: AiCloudProfileSchema.optional(),
  routing: AiScopeRoutingSchema.optional(),
});
export type AiSettings = z.infer<typeof AiSettingsSchema>;

export const MusicBrainzSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  enrichMissingIsrc: z.boolean().default(true),
  assistVersionClassification: z.boolean().default(true),
});
export type MusicBrainzSettings = z.infer<typeof MusicBrainzSettingsSchema>;

export const DiscogsSettingsSchema = z.object({
  username: z.string().trim().max(120).default(''),
  token: z.string().trim().max(256).optional(),
  clearToken: z.boolean().optional(),
});
export type DiscogsSettings = z.infer<typeof DiscogsSettingsSchema>;

export const NotificationProviderSchema = z.enum(['webhook', 'telegram', 'bark']);
export type NotificationProvider = z.infer<typeof NotificationProviderSchema>;

export const NotificationSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  provider: NotificationProviderSchema.default('webhook'),
  webhookUrl: z.string().optional(),
  telegramBotToken: z.string().optional(),
  telegramChatId: z.string().optional(),
  hasTelegramBotToken: z.boolean().optional(),
  barkUrl: z.string().optional(),
  onSyncFinished: z.boolean().default(true),
  onlyNotifyWhenChanged: z.boolean().default(true),
  onAuthExpired: z.boolean().default(true),
  onSyncError: z.boolean().default(true),
  onMissingTracks: z.boolean().default(false),
  missingTrackWebhookUrl: z.string().optional(),
});
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;

export const CreatePlaylistSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(300).optional(),
  isPublic: z.boolean().optional().default(false),
});

export const CreateQQMusicAccountSchema = z.object({
  displayName: z.string().min(1).max(80),
  mode: z.enum(['public_only', 'cookie']),
  cookie: z.string().optional(),
  uin: z.string().optional(),
});

export const CreateNetEaseAccountSchema = z.object({
  displayName: z.string().min(1).max(80),
  mode: z.enum(['public_only', 'cookie']),
  cookie: z.string().optional(),
  userId: z.string().optional(),
});

export const CreateSpotifyAccountSchema = z.object({
  displayName: z.string().min(1).max(80),
  clientId: z.string().min(8),
  redirectUri: z.string().url().optional(),
  webSearchToken: z.string().optional(),
});

export const UpdateSpotifyWebTokenSchema = z.object({
  webSearchToken: z.string(),
});

export const CreateAppleMusicAccountSchema = z.object({
  displayName: z.string().min(1).max(80),
  authMode: z.enum(['web_token', 'developer_token']).default('web_token'),
  developerToken: z.string().min(10),
  mediaUserToken: z.string().min(10),
  storefront: z.string().min(2).max(5).default('cn'),
  preferredLocale: z.string().default('zh-Hans-CN'),
});

export const CreateYouTubeMusicAccountSchema = z.object({
  displayName: z.string().min(1).max(80),
  mode: z.enum(['public_only', 'cookie', 'oauth']),
  cookieOrCurl: z.string().optional(),
  authUser: z.string().max(10).optional(),
  clientId: z.string().trim().max(256).optional(),
  clientSecret: z.string().trim().max(256).optional(),
  redirectUri: z.string().url().optional(),
  region: z.string().min(2).max(5).default('US'),
  language: z.string().default('zh-CN'),
});

export const ConnectNavidromeSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  serverUrl: HttpUrlSchema,
  username: z.string().trim().min(1, '请输入用户名').max(120),
  password: z.string().min(1, '请输入密码').max(256),
  useLegacyAuth: z.boolean().optional().default(false),
});
export type ConnectNavidromeInput = z.infer<typeof ConnectNavidromeSchema>;

export const ConnectJellyfinSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    serverUrl: HttpUrlSchema,
    apiKey: z.string().trim().max(256).optional(),
    userId: z.string().trim().max(128).optional(),
    username: z.string().trim().max(120).optional(),
    password: z.string().max(256).optional(),
  })
  .refine(
    (data) =>
      Boolean(data.apiKey && data.apiKey.trim().length > 0) ||
      Boolean(
        data.username &&
          data.username.trim().length > 0 &&
          data.password &&
          data.password.length > 0,
      ),
    {
      message: '请填写 API Key，或同时填写用户名与密码',
    },
  );
export type ConnectJellyfinInput = z.infer<typeof ConnectJellyfinSchema>;

export const ConnectPlexSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  serverUrl: HttpUrlSchema,
  token: z.string().trim().min(1, '请输入 X-Plex-Token').max(256),
  musicSectionId: z.string().trim().max(64).optional(),
});
export type ConnectPlexInput = z.infer<typeof ConnectPlexSchema>;

export const ConnectTidalSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    mode: z.enum(['token', 'oauth']).default('token'),
    accessToken: z.string().trim().max(4096).optional(),
    refreshToken: z.string().trim().max(4096).optional(),
    clientId: z.string().trim().max(256).optional(),
    redirectUri: z.string().url().optional(),
    countryCode: z.string().trim().min(2).max(5).optional(),
    userId: z.string().trim().max(128).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'token' && !data.accessToken?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['accessToken'],
        message: 'Token 模式下请填写 Tidal Access Token',
      });
    }
    if (data.mode === 'oauth' && !data.clientId?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['clientId'],
        message: 'OAuth PKCE 模式下请填写 Tidal Client ID',
      });
    }
  });
export type ConnectTidalInput = z.infer<typeof ConnectTidalSchema>;

export const ConnectDeezerSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    mode: z.enum(['arl', 'token', 'public_only']).default('arl'),
    arl: z.string().trim().max(4096).optional(),
    accessToken: z.string().trim().max(4096).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'arl' && !data.arl?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['arl'],
        message: 'ARL Cookie 模式下请填写 Deezer arl Cookie',
      });
    }
    if (data.mode === 'token' && !data.accessToken?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['accessToken'],
        message: 'Token 模式下请填写 Deezer Access Token',
      });
    }
  });
export type ConnectDeezerInput = z.infer<typeof ConnectDeezerSchema>;

export const ConnectQobuzSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    mode: z.enum(['token', 'login']).default('token'),
    appId: z.string().trim().min(1, '请输入 Qobuz App ID').max(128),
    userAuthToken: z.string().trim().max(512).optional(),
    email: z.string().trim().max(256).optional(),
    password: z.string().max(256).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'token' && !data.userAuthToken?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['userAuthToken'],
        message: 'Token 模式下请填写 Qobuz User Auth Token',
      });
    }
    if (data.mode === 'login') {
      if (!data.email?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['email'],
          message: '账号登录模式下请填写 Qobuz 邮箱',
        });
      }
      if (!data.password || data.password.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['password'],
          message: '账号登录模式下请填写 Qobuz 密码',
        });
      }
    }
  });
export type ConnectQobuzInput = z.infer<typeof ConnectQobuzSchema>;

export const ConnectBilibiliSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    mode: z.enum(['cookie', 'public_only']).default('cookie'),
    cookieOrCurl: z.string().max(16384).optional(),
    uid: z.string().trim().max(32).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'cookie' && !data.cookieOrCurl?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['cookieOrCurl'],
        message: '登录模式下请粘贴 Bilibili 浏览器 Cookie 或 Copy as cURL',
      });
    }
  });
export type ConnectBilibiliInput = z.infer<typeof ConnectBilibiliSchema>;

export const ConnectYouTubeSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    mode: z.enum(['cookie', 'public_only', 'oauth']).default('cookie'),
    cookieOrCurl: z.string().max(24576).optional(),
    authUser: z.string().trim().max(10).optional(),
    clientId: z.string().trim().max(256).optional(),
    clientSecret: z.string().trim().max(256).optional(),
    redirectUri: z.string().url().optional(),
    region: z.string().trim().min(2).max(5).optional(),
    language: z.string().trim().max(16).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'cookie' && !data.cookieOrCurl?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['cookieOrCurl'],
        message: '登录模式下请粘贴 YouTube 浏览器 Cookie 或 Copy as cURL',
      });
    }
    if (data.mode === 'oauth' && !data.clientId?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['clientId'],
        message: 'OAuth 2.0 模式下请填写 Google Cloud OAuth Client ID',
      });
    }
  });
export type ConnectYouTubeInput = z.infer<typeof ConnectYouTubeSchema>;

export const RetryNotFoundRequestSchema = z.object({
  triggerLibraryScan: z.boolean().optional(),
});
export type RetryNotFoundRequest = z.infer<typeof RetryNotFoundRequestSchema>;

export const UpdateAccountCredentialsSchema = z.object({
  displayName: z.string().min(1).max(80).optional(),
  mode: z.enum(['public_only', 'cookie', 'arl', 'token', 'oauth', 'login']).optional(),
  cookie: z.string().optional(),
  arl: z.string().optional(),
  uin: z.string().optional(),
  uid: z.string().optional(),
  userId: z.string().optional(),
  cookieOrCurl: z.string().optional(),
  authUser: z.string().max(10).optional(),
  region: z.string().min(2).max(5).optional(),
  language: z.string().optional(),
  developerToken: z.string().optional(),
  mediaUserToken: z.string().optional(),
  storefront: z.string().min(2).max(5).optional(),
  preferredLocale: z.string().optional(),
  clientId: z.string().trim().min(1).max(256).optional(),
  clientSecret: z.string().trim().max(256).optional(),
  redirectUri: z.string().url().optional(),
  accessToken: z.string().trim().max(4096).optional(),
  refreshToken: z.string().trim().max(4096).optional(),
  countryCode: z.string().trim().min(2).max(5).optional(),
  appId: z.string().trim().max(128).optional(),
  userAuthToken: z.string().trim().max(512).optional(),
  email: z.string().trim().max(256).optional(),
  serverUrl: z.union([z.literal(''), HttpUrlSchema]).optional(),
  username: z.string().trim().max(120).optional(),
  password: z.string().max(256).optional(),
  useLegacyAuth: z.boolean().optional(),
  apiKey: z.string().trim().max(256).optional(),
  token: z.string().trim().max(256).optional(),
  musicSectionId: z.string().trim().max(64).optional(),
});

export const RuleSourceInputSchema = z.object({
  accountId: z.string().min(1),
  playlistId: z.string().min(1),
  playlistName: z.string().nullable().optional(),
});
export type RuleSourceInput = z.infer<typeof RuleSourceInputSchema>;

export const CreateSyncRuleSchema = z.object({
  name: z.string().min(1).max(100),
  sourceAccountId: z.string().min(1),
  sourcePlaylistId: z.string().min(1),
  sourcePlaylistName: z.string().max(150).nullable().optional(),
  extraSources: z.array(RuleSourceInputSchema).max(9).optional(),
  targetAccountId: z.string().min(1),
  targetPlaylistId: z.string().min(1),
  targetPlaylistName: z.string().max(150).nullable().optional(),
  syncMode: SyncModeSchema.default('APPEND_ONLY'),
  versionPolicy: VersionPolicySchema.default('PREFER_STUDIO'),
  versionPriorities: z.array(VersionPriorityTypeSchema).max(5).nullable().optional(),
  strictVersionOnly: z.boolean().optional().default(false),
  reviewOnVersionFallback: z.boolean().optional().default(false),
  pollIntervalMinutes: z.number().int().min(5).max(1440).default(30),
  enabled: z.boolean().default(true),
  notes: z.string().max(500).nullable().optional(),
  skipInstrumental: z.boolean().default(false),
  skipRemix: z.boolean().default(false),
  skipNonMusic: z.boolean().default(false),
  excludeKeywords: z.string().max(1000).nullable().optional(),
  deleteCircuitRatio: z.number().int().min(10).max(100).default(30),
  notFoundRetryDays: z.number().int().min(1).max(90).default(7),
  videoOptions: VideoMatchOptionsSchema.nullable().optional(),
});

export const UpdateSyncRuleSchema = CreateSyncRuleSchema.partial().extend({
  resetMappingsOnEndpointChange: z.boolean().optional(),
});

export const ReorderAccountsSchema = z.object({
  accountIds: z.array(z.string().min(1)).min(1).max(200),
});

export const ReorderSyncRulesSchema = z.object({
  ruleIds: z.array(z.string().min(1)).min(1).max(500),
});

export const ResetRuleStateSchema = z.object({
  mode: z.enum(['unmatched', 'snapshots', 'all']),
});

export const ResyncMissingTracksSchema = z.object({
  mode: z.enum(['restore_mapped', 'reset_and_resync']).default('restore_mapped'),
  sourceTrackIds: z.array(z.string().min(1)).optional(),
});

export const RemoveDiffTracksSchema = z.object({
  side: z.enum(['SOURCE', 'TARGET']),
  trackIds: z.array(z.string().min(1)).min(1),
  keepOne: z.boolean().optional().default(false),
  keepOneTrackIds: z.array(z.string().min(1)).optional(),
});

export const CopyDiffTracksSchema = z.object({
  sourceSide: z.enum(['SOURCE', 'TARGET']),
  tracks: z.array(CanonicalTrackSchema).min(1),
  destAccountId: z.string().min(1),
  destPlaylistId: z.string().min(1),
  removeAfterCopy: z.boolean().optional().default(false),
});

export const ReviewBucketSchema = z.enum(['actionable', 'unmatched', 'resolved']);
export type ReviewBucket = z.infer<typeof ReviewBucketSchema>;

export const ResolveReviewSchema = z.object({
  action: z.enum(['select_candidate', 'manual_track', 'ignore', 'block_artist']),
  targetTrackId: z.string().optional(),
  candidateIndex: z.number().int().min(0).optional(),
  customTrack: CanonicalTrackSchema.optional(),
  blockArtistName: z.string().trim().min(1).max(120).optional(),
});

export const BatchResolveReviewsSchema = z.object({
  reviewIds: z.array(z.string().min(1)).min(1).max(200),
  action: z.enum(['select_top_candidate', 'ignore']),
});

export const ReviewAiTriageRequestSchema = z.object({
  ruleId: z.string().trim().optional(),
  bucket: z.enum(['actionable', 'unmatched', 'all_unresolved']).optional().default('all_unresolved'),
  dryRun: z.boolean().optional().default(true),
  useAi: z.boolean().optional().default(true),
  autoApproveThreshold: z.number().min(0.75).max(0.99).optional().default(0.85),
  archiveUnmatched: z.boolean().optional().default(true),
  maxAiItems: z.number().int().min(1).max(500).optional().default(200),
});
export type ReviewAiTriageRequest = z.infer<typeof ReviewAiTriageRequestSchema>;

export const LlmRerankOutputSchema = z.object({
  sourceVersion: TrackVersionTypeSchema,
  selectedCandidateIndex: z.number().int().min(-1),
  confidence: z.number().min(0).max(1),
  isTranslationMatch: z.boolean().default(false),
  reason: z.string(),
  candidateVersions: z.array(
    z.object({
      index: z.number().int().min(0),
      versionType: TrackVersionTypeSchema,
      isCoverOrKaraoke: z.boolean().default(false),
    }),
  ),
});
export type LlmRerankOutput = z.infer<typeof LlmRerankOutputSchema>;

export const BackupAccountSchema = z.object({
  id: z.string().min(1),
  platform: PlatformSchema,
  displayName: z.string().min(1),
  storefront: z.string().nullable().optional(),
  authMode: z.string().default('default'),
  credentials: z.record(z.unknown()).optional(),
  hasCredentials: z.boolean().default(false),
  sortOrder: z.number().int().optional(),
  createdAt: z.number().int().optional(),
});

export const BackupRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  sourceAccountId: z.string().min(1),
  sourcePlaylistId: z.string().min(1),
  sourcePlaylistName: z.string().nullable().optional(),
  extraSources: z.array(RuleSourceInputSchema).optional(),
  targetAccountId: z.string().min(1),
  targetPlaylistId: z.string().min(1),
  targetPlaylistName: z.string().nullable().optional(),
  syncMode: SyncModeSchema.default('APPEND_ONLY'),
  versionPolicy: VersionPolicySchema.default('PREFER_STUDIO'),
  versionPriorities: z.array(VersionPriorityTypeSchema).max(5).nullable().optional(),
  strictVersionOnly: z.boolean().optional().default(false),
  reviewOnVersionFallback: z.boolean().optional().default(false),
  pollIntervalMinutes: z.number().int().min(5).max(1440).default(30),
  enabled: z.boolean().default(true),
  notes: z.string().nullable().optional(),
  skipInstrumental: z.boolean().optional().default(false),
  skipRemix: z.boolean().optional().default(false),
  skipNonMusic: z.boolean().optional().default(false),
  excludeKeywords: z.string().nullable().optional(),
  deleteCircuitRatio: z.number().int().min(10).max(100).optional().default(30),
  notFoundRetryDays: z.number().int().min(1).max(90).optional().default(7),
  videoOptions: VideoMatchOptionsSchema.nullable().optional(),
  sortOrder: z.number().int().optional(),
  createdAt: z.number().int().optional(),
});

export const BackupTrackCacheSchema = z.object({
  cacheKey: z.string().min(1),
  platform: PlatformSchema,
  trackId: z.string().min(1),
  title: z.string(),
  localizedTitlesJson: z.string().nullable().optional(),
  subtitle: z.string().nullable().optional(),
  artistsJson: z.string(),
  album: z.string().nullable().optional(),
  releaseDate: z.string().nullable().optional(),
  durationMs: z.number().int().nullable().optional(),
  isrc: z.string().nullable().optional(),
  previewUrl: z.string().nullable().optional(),
  coverUrl: z.string().nullable().optional(),
  externalUrl: z.string().nullable().optional(),
  versionType: TrackVersionTypeSchema.optional().default('UNKNOWN'),
  classifierSource: ClassifierSourceSchema.optional().default('RULE'),
  versionConfidence: z.number().optional().default(0),
  updatedAt: z.number().int().optional(),
});

export const BackupMappingSchema = z.object({
  id: z.string().min(1),
  ruleId: z.string().min(1),
  sourceTrackKey: z.string().min(1),
  targetTrackKey: z.string().nullable().optional(),
  direction: z.enum(['FORWARD', 'REVERSE']).optional().default('FORWARD'),
  status: MappingStatusSchema,
  matchScore: z.number().optional().default(0),
  matchReason: z.string().nullable().optional(),
  retryCount: z.number().int().optional().default(0),
  nextRetryAt: z.number().int().nullable().optional(),
  lastSyncedAt: z.number().int().optional(),
});

export const BackupSnapshotSchema = z.object({
  id: z.string().min(1),
  ruleId: z.string().min(1),
  side: z.enum(['SOURCE', 'TARGET']),
  fingerprint: z.string(),
  trackIdsJson: z.string(),
  capturedAt: z.number().int().optional(),
});

export const BackupReviewSchema = z.object({
  id: z.string().min(1),
  mappingId: z.string().min(1),
  candidatesJson: z.string(),
  reason: ReviewReasonSchema,
  resolved: z.boolean().optional().default(false),
  createdAt: z.number().int().optional(),
});

export const BackupRunSchema = z.object({
  id: z.string().min(1),
  ruleId: z.string().min(1),
  dryRun: z.boolean().optional().default(false),
  status: SyncRunStatusSchema,
  addedCount: z.number().int().optional().default(0),
  removedCount: z.number().int().optional().default(0),
  degradedCount: z.number().int().optional().default(0),
  reviewCount: z.number().int().optional().default(0),
  notFoundCount: z.number().int().optional().default(0),
  skippedCount: z.number().int().optional().default(0),
  errorMessage: z.string().nullable().optional(),
  startedAt: z.number().int(),
  finishedAt: z.number().int().nullable().optional(),
});

export const TunesyncBackupPayloadSchema = z.object({
  format: z.literal('tunesync-backup'),
  version: z.literal(1),
  exportedAt: z.number().int(),
  includeCredentials: z.boolean().default(false),
  accounts: z.array(BackupAccountSchema).default([]),
  rules: z.array(BackupRuleSchema).default([]),
  trackCatalogCache: z.array(BackupTrackCacheSchema).default([]),
  libraryTrackAnnotations: z
    .array(
      z.object({
        cacheKey: z.string().min(1),
        tagsJson: z.string().default('[]'),
        starred: z.boolean().default(false),
        archived: z.boolean().default(false),
        updatedAt: z.number().int().optional(),
      }),
    )
    .optional(),
  mappings: z.array(BackupMappingSchema).default([]),
  snapshots: z.array(BackupSnapshotSchema).default([]),
  reviews: z.array(BackupReviewSchema).default([]),
  runs: z.array(BackupRunSchema).optional().default([]),
  smartPlaylistRules: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().nullable().optional(),
        filters: z.record(z.unknown()),
        targetAccountId: z.string(),
        targetPlaylistId: z.string(),
        targetPlaylistName: z.string().nullable().optional(),
        syncMode: z.enum(['APPEND_ONLY', 'MIRROR']).default('APPEND_ONLY'),
        versionPolicy: VersionPolicySchema.default('PREFER_STUDIO'),
        videoOptions: VideoMatchOptionsSchema.nullable().optional(),
        pollIntervalMinutes: z.number().int().min(0).max(10080).default(360),
        enabled: z.boolean().default(true),
        createdAt: z.number().int(),
        updatedAt: z.number().int(),
      }),
    )
    .optional(),
  settings: z
    .object({
      ai: AiSettingsSchema.optional(),
      notifications: NotificationSettingsSchema.optional(),
      artistAliases: z.record(z.array(z.string())).optional(),
      musicBrainz: MusicBrainzSettingsSchema.optional(),
      discogs: z
        .object({
          username: z.string().default(''),
          token: z.string().optional(),
        })
        .optional(),
      scrobble: z
        .object({
          provider: z.enum(['disabled', 'lastfm', 'listenbrainz']).default('disabled'),
          lastfmUsername: z.string().default(''),
          lastfmApiKey: z.string().optional(),
          listenbrainzUsername: z.string().default(''),
          listenbrainzToken: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});
export type TunesyncBackupPayload = z.infer<typeof TunesyncBackupPayloadSchema>;

export const TunesyncEncryptedBackupSchema = z.object({
  format: z.literal('tunesync-backup-encrypted'),
  version: z.literal(1),
  algorithm: z.literal('aes-256-gcm'),
  kdf: z.literal('scrypt'),
  kdfParams: z.object({
    N: z.number().int(),
    r: z.number().int(),
    p: z.number().int(),
    keyLen: z.number().int(),
  }),
  salt: z.string().min(1),
  iv: z.string().min(1),
  authTag: z.string().min(1),
  ciphertext: z.string().min(1),
  exportedAt: z.number().int(),
  includeCredentials: z.boolean().default(false),
  summary: z
    .object({
      accounts: z.number().int(),
      rules: z.number().int(),
      mappings: z.number().int(),
      snapshots: z.number().int(),
      reviews: z.number().int(),
      trackCache: z.number().int(),
    })
    .optional(),
});
export type TunesyncEncryptedBackup = z.infer<typeof TunesyncEncryptedBackupSchema>;

export const AutoBackupFrequencySchema = z.enum(['daily', 'weekly']);
export type AutoBackupFrequency = z.infer<typeof AutoBackupFrequencySchema>;

export const AutoBackupSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  frequency: AutoBackupFrequencySchema.default('daily'),
  timeOfDay: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式需为 HH:mm（例如 03:00）')
    .default('03:00'),
  dayOfWeek: z.number().int().min(0).max(6).default(0),
  includeCredentials: z.boolean().default(false),
  includeHistory: z.boolean().default(false),
  localEnabled: z.boolean().default(true),
  localDir: z.string().default(''),
  localRetentionCount: z.number().int().min(1).max(100).default(7),
  webdavEnabled: z.boolean().default(false),
  webdavUrl: z.string().default(''),
  webdavUsername: z.string().default(''),
  webdavPassword: z.string().optional(),
  clearWebdavPassword: z.boolean().optional(),
  hasWebdavPassword: z.boolean().optional(),
  webdavRemoteDir: z.string().default(''),
  webdavRetentionCount: z.number().int().min(1).max(100).default(14),
  encryptionEnabled: z.boolean().default(false),
  encryptionPassphrase: z
    .string()
    .refine((v) => v.length === 0 || v.length >= 6, '加密口令至少需要 6 位字符')
    .optional(),
  clearEncryptionPassphrase: z.boolean().optional(),
  hasEncryptionPassphrase: z.boolean().optional(),
  notifyOnFailure: z.boolean().default(true),
  notifyOnSuccess: z.boolean().default(false),
});
export type AutoBackupSettings = z.infer<typeof AutoBackupSettingsSchema>;

export const ExportBackupRequestSchema = z.object({
  includeCredentials: z.boolean().optional().default(false),
  includeHistory: z.boolean().optional().default(false),
  passphrase: z.string().optional(),
});
export type ExportBackupRequest = z.infer<typeof ExportBackupRequestSchema>;

export const DecryptBackupSchema = z.object({
  encryptedBackup: TunesyncEncryptedBackupSchema,
  passphrase: z.string().min(1, '请输入备份解密口令'),
});
export type DecryptBackupRequest = z.infer<typeof DecryptBackupSchema>;

export const ImportBackupSchema = z.union([
  z.object({
    mode: z.enum(['merge', 'replace']).default('merge'),
    backup: TunesyncBackupPayloadSchema,
  }),
  z.object({
    mode: z.enum(['merge', 'replace']).default('merge'),
    encryptedBackup: TunesyncEncryptedBackupSchema,
    passphrase: z.string().min(1, '请输入备份解密口令'),
  }),
]);
export type ImportBackupRequest = z.infer<typeof ImportBackupSchema>;

export const RestoreLocalBackupSchema = z.object({
  mode: z.enum(['merge', 'replace']).default('merge'),
  passphrase: z.string().optional(),
});
export type RestoreLocalBackupRequest = z.infer<typeof RestoreLocalBackupSchema>;

export const AuthLoginSchema = z.object({
  username: z.string().trim().max(64).optional(),
  password: z.string().min(1).max(128),
  rememberMe: z.boolean().optional().default(true),
});

export const AuthConfigureSchema = z.object({
  action: z.enum(['enable', 'change', 'disable']),
  currentPassword: z.string().max(128).optional(),
  newPassword: z.string().min(6, '密码至少需要 6 位字符').max(128).optional(),
});

export const ToggleMultiUserSchema = z.object({
  enabled: z.boolean(),
});

export const CreateUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2, '用户名至少需要 2 个字符')
    .max(32, '用户名最多 32 个字符')
    .regex(/^[a-zA-Z0-9._-]+$/, '用户名仅支持字母、数字、点、下划线和短横线'),
  displayName: z.string().trim().min(1, '请输入显示名称').max(64),
  password: z.string().min(6, '密码至少需要 6 位字符').max(128),
  role: z.enum(['admin', 'member']).optional().default('member'),
});

export const UpdateUserSchema = z.object({
  displayName: z.string().trim().min(1).max(64).optional(),
  password: z.string().min(6, '密码至少需要 6 位字符').max(128).optional(),
  disabled: z.boolean().optional(),
  role: z.enum(['admin', 'member']).optional(),
});

export const ChangeOwnPasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(6, '新密码至少需要 6 位字符').max(128),
});

export const DeadTrackMonitorSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  frequency: z.enum(['daily', 'weekly']).default('weekly'),
  timeOfDay: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式需为 HH:mm（例如 04:00）')
    .default('04:00'),
  dayOfWeek: z.number().int().min(0).max(6).default(0),
  scanScope: DeadTrackScanScopeSchema.default('RULE_PLAYLISTS'),
  notifyOnNewDeadTracks: z.boolean().default(true),
  enableDeadTrackScan: z.boolean().default(true),
  enableDuplicateScan: z.boolean().default(false),
  enableVersionUpgradeScan: z.boolean().default(false),
});
export type DeadTrackMonitorSettings = z.infer<typeof DeadTrackMonitorSettingsSchema>;

export const DeadTrackScanRequestSchema = z.object({
  accountId: z.string().min(1).optional(),
  playlistId: z.string().min(1).optional(),
  playlistName: z.string().max(200).optional(),
  scope: DeadTrackScanScopeSchema.optional(),
});
export type DeadTrackScanRequest = z.infer<typeof DeadTrackScanRequestSchema>;

export const DeadTrackSearchAlternativesSchema = z.object({
  targetAccountId: z.string().min(1).optional(),
  targetPlaylistId: z.string().optional(),
  query: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(30).optional(),
});
export type DeadTrackSearchAlternativesRequest = z.infer<typeof DeadTrackSearchAlternativesSchema>;

export const DeadTrackReplaceSchema = z.object({
  targetAccountId: z.string().min(1).optional(),
  targetPlaylistId: z.string().min(1).optional(),
  targetPlaylistName: z.string().max(200).optional(),
  replacementTrack: CanonicalTrackSchema,
  removeDeadTrack: z.boolean().optional(),
});
export type DeadTrackReplaceRequest = z.infer<typeof DeadTrackReplaceSchema>;

export const DeadTrackUpdateStatusSchema = z.object({
  status: z.enum(['OPEN', 'IGNORED']),
});
export type DeadTrackUpdateStatusRequest = z.infer<typeof DeadTrackUpdateStatusSchema>;

export const DeadTrackBatchStatusSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
  status: z.enum(['OPEN', 'IGNORED']),
});
export type DeadTrackBatchStatusRequest = z.infer<typeof DeadTrackBatchStatusSchema>;

export const TransferFileFormatSchema = z.enum(['auto', 'm3u8', 'csv', 'txt', 'xml']);
export type TransferFileFormat = z.infer<typeof TransferFileFormatSchema>;

export const TransferExportFormatSchema = z.enum(['m3u8', 'csv', 'txt', 'xml']);
export type TransferExportFormat = z.infer<typeof TransferExportFormatSchema>;

export const TransferTextOrderSchema = z.enum(['title_artist', 'artist_title']);
export type TransferTextOrder = z.infer<typeof TransferTextOrderSchema>;

export const ParsedTransferTrackSchema = z.object({
  index: z.number().int().nonnegative(),
  title: z.string().min(1),
  artists: z.array(z.string()).default([]),
  album: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  isrc: z.string().optional(),
  sourcePlatform: PlatformSchema.optional(),
  sourceTrackId: z.string().optional(),
  externalUrl: z.string().optional(),
  rawLine: z.string().optional(),
});
export type ParsedTransferTrack = z.infer<typeof ParsedTransferTrackSchema>;

export const TransferParseFileSchema = z.object({
  content: z.string().min(1),
  fileName: z.string().max(260).optional(),
  format: TransferFileFormatSchema.optional().default('auto'),
  textOrder: TransferTextOrderSchema.optional(),
  xmlPlaylistName: z.string().max(200).optional(),
});
export type TransferParseFileRequest = z.infer<typeof TransferParseFileSchema>;

export const TransferParseLinkSchema = z.object({
  url: z.string().min(1),
});
export type TransferParseLinkRequest = z.infer<typeof TransferParseLinkSchema>;

export const DiscogsSourceSchema = z.enum(['collection', 'wantlist', 'release']);
export type DiscogsSource = z.infer<typeof DiscogsSourceSchema>;

export const TransferParseDiscogsSchema = z.object({
  source: DiscogsSourceSchema,
  username: z.string().trim().max(120).optional(),
  token: z.string().trim().max(256).optional(),
  folderId: z.number().int().nonnegative().optional(),
  releaseUrl: z.string().trim().max(500).optional(),
  maxReleases: z.number().int().min(1).max(50).optional().default(15),
});
export type TransferParseDiscogsRequest = z.infer<typeof TransferParseDiscogsSchema>;

export const DiscogsFoldersRequestSchema = z.object({
  username: z.string().trim().max(120).optional().default(''),
  token: z.string().trim().max(256).optional(),
});
export type DiscogsFoldersRequest = z.infer<typeof DiscogsFoldersRequestSchema>;

export const TransferMatchRequestSchema = z.object({
  targetAccountId: z.string().min(1),
  targetPlaylistId: z.string().optional(),
  tracks: z.array(ParsedTransferTrackSchema).min(1).max(500),
  versionPolicy: VersionPolicySchema.optional().default('PREFER_STUDIO'),
  videoOptions: VideoMatchOptionsSchema.optional(),
});
export type TransferMatchRequest = z.infer<typeof TransferMatchRequestSchema>;

export const TransferCommitRequestSchema = z.object({
  targetAccountId: z.string().min(1),
  targetPlaylistId: z.string().optional(),
  createPlaylistName: z.string().max(100).optional(),
  trackIds: z.array(z.string().min(1)).min(1).max(500),
});
export type TransferCommitRequest = z.infer<typeof TransferCommitRequestSchema>;

export const TransferExportRequestSchema = z.object({
  format: TransferExportFormatSchema,
  textOrder: TransferTextOrderSchema.optional(),
  accountId: z.string().optional(),
  playlistId: z.string().optional(),
  playlistName: z.string().max(200).optional(),
  cleanVideoTitles: z.boolean().optional(),
  tracks: z.array(ParsedTransferTrackSchema).optional(),
});
export type TransferExportRequest = z.infer<typeof TransferExportRequestSchema>;

// Phase 4.1: My Library & Lyrics Query Schemas
export const TrackLanguageSchema = z.enum(['zh', 'yue', 'en', 'ja', 'ko', 'other']);
export type TrackLanguage = z.infer<typeof TrackLanguageSchema>;

export const TrackDecadeSchema = z.enum([
  'pre1980',
  '1980s',
  '1990s',
  '2000s',
  '2010s',
  '2020s',
  'unknown',
]);
export type TrackDecade = z.infer<typeof TrackDecadeSchema>;

export const DurationBucketSchema = z.enum(['short', 'medium', 'long']);
export type DurationBucket = z.infer<typeof DurationBucketSchema>;

export const LibraryCoverageFilterSchema = z.enum([
  'all',
  'multi',
  'single',
  'missing_target',
]);
export type LibraryCoverageFilter = z.infer<typeof LibraryCoverageFilterSchema>;

const QueryBoolSchema = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .optional()
  .transform((v) => v === true || v === 'true' || v === '1');

export const LibraryTracksQuerySchema = z.object({
  platform: PlatformSchema.optional(),
  accountId: z.string().trim().min(1).optional(),
  ruleId: z.string().trim().min(1).optional(),
  versionType: TrackVersionTypeSchema.optional(),
  tag: z.string().trim().min(1).max(60).optional(),
  language: TrackLanguageSchema.optional(),
  decade: TrackDecadeSchema.optional(),
  durationBucket: DurationBucketSchema.optional(),
  coverage: LibraryCoverageFilterSchema.optional(),
  artist: z.string().trim().min(1).max(200).optional(),
  album: z.string().trim().min(1).max(200).optional(),
  onlyDead: QueryBoolSchema,
  onlyStarred: QueryBoolSchema,
  showArchived: QueryBoolSchema,
  searchLyrics: QueryBoolSchema,
  q: z.string().trim().max(200).optional(),
  sort: z
    .enum(['recent', 'title', 'artist', 'duration', 'starred', 'platforms'])
    .optional()
    .default('recent'),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(24),
});
export type LibraryTracksQuery = z.infer<typeof LibraryTracksQuerySchema>;

export const LibraryGroupQuerySchema = z.object({
  platform: PlatformSchema.optional(),
  accountId: z.string().trim().min(1).optional(),
  ruleId: z.string().trim().min(1).optional(),
  tag: z.string().trim().min(1).max(60).optional(),
  language: TrackLanguageSchema.optional(),
  decade: TrackDecadeSchema.optional(),
  artist: z.string().trim().min(1).max(200).optional(),
  onlyStarred: QueryBoolSchema,
  showArchived: QueryBoolSchema,
  q: z.string().trim().max(200).optional(),
  sort: z.enum(['tracks', 'name', 'platforms', 'recent']).optional().default('tracks'),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(24),
});
export type LibraryGroupQuery = z.infer<typeof LibraryGroupQuerySchema>;

export const LibraryOrganizeActionSchema = z.enum([
  'add_tags',
  'remove_tags',
  'set_tags',
  'star',
  'unstar',
  'archive',
  'unarchive',
]);
export type LibraryOrganizeAction = z.infer<typeof LibraryOrganizeActionSchema>;

export const LibraryBatchOrganizeSchema = z.object({
  cacheKeys: z.array(z.string().trim().min(1)).min(1).max(200),
  action: LibraryOrganizeActionSchema,
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});
export type LibraryBatchOrganizeInput = z.infer<typeof LibraryBatchOrganizeSchema>;

export const LibraryAddToPlaylistSchema = z.object({
  cacheKeys: z.array(z.string().trim().min(1)).min(1).max(50),
  targetAccountId: z.string().trim().min(1),
  targetPlaylistId: z.string().trim().min(1),
});
export type LibraryAddToPlaylistInput = z.infer<typeof LibraryAddToPlaylistSchema>;

export const LibraryAutoTagSchema = z.object({
  cacheKeys: z.array(z.string().trim().min(1)).max(200).optional(),
  useAi: z.boolean().optional().default(false),
  limit: z.number().int().min(1).max(200).optional().default(80),
});
export type LibraryAutoTagInput = z.infer<typeof LibraryAutoTagSchema>;

export const LyricsQuerySchema = z.object({
  title: z.string().trim().min(1).max(300),
  artist: z.string().trim().max(200).optional().default(''),
  album: z.string().trim().max(200).optional(),
  durationMs: z.coerce.number().int().nonnegative().optional(),
  platform: PlatformSchema.optional(),
  trackId: z.string().trim().max(200).optional(),
  refresh: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
});
export type LyricsQuery = z.infer<typeof LyricsQuerySchema>;

export const TrackPreviewQuerySchema = z.object({
  title: z.string().trim().min(1).max(300),
  artist: z.string().trim().max(200).optional().default(''),
  isrc: z.string().trim().max(32).optional(),
  cacheKey: z.string().trim().max(200).optional(),
  refresh: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
  skipDeezer: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
});
export type TrackPreviewQuery = z.infer<typeof TrackPreviewQuerySchema>;

// Phase 4.3: Insights Range Schema
export const InsightsRangeSchema = z.enum(['7d', '30d', 'all']).default('30d');

// Phase 5: MCP Settings Schema
export const UpdateMcpSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  readOnly: z.boolean().optional(),
  token: z.string().trim().min(16).max(256).optional(),
});
export type UpdateMcpSettingsInput = z.infer<typeof UpdateMcpSettingsSchema>;

// Phase 6: Dedicated Video Music Library & Quick Replace Schemas
export const VideoLibraryItemsQuerySchema = z.object({
  accountId: z.string().trim().min(1),
  playlistId: z.string().trim().min(1),
  playlistName: z.string().trim().max(200).optional(),
  refresh: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
});
export type VideoLibraryItemsQuery = z.infer<typeof VideoLibraryItemsQuerySchema>;

export const VideoLibrarySearchCandidatesSchema = z.object({
  accountId: z.string().trim().min(1),
  query: z.string().trim().min(1).max(300),
  contentMode: VideoContentModeSchema.optional().default('STUDIO_AUDIO'),
  preferredCreator: PreferredCreatorSchema.optional(),
  preferOfficialLabels: z.boolean().optional().default(true),
  preferSinglePart: z.boolean().optional().default(true),
  limit: z.number().int().min(1).max(20).optional().default(12),
});
export type VideoLibrarySearchCandidatesInput = z.infer<
  typeof VideoLibrarySearchCandidatesSchema
>;

export const VideoLibraryReplaceSchema = z.object({
  accountId: z.string().trim().min(1),
  playlistId: z.string().trim().min(1),
  oldTrackId: z.string().trim().min(1),
  newTrack: CanonicalTrackSchema,
  removeOld: z.boolean().optional().default(true),
});
export type VideoLibraryReplaceInput = z.infer<typeof VideoLibraryReplaceSchema>;

// Library Duplicate, Similar & Low-Quality Cover Audit Schemas
export const LibraryAuditCategorySchema = z.enum([
  'EXACT_DUPLICATE',
  'SIMILAR_VARIANT',
  'SUSPECT_COVER_SPAM',
  'MAPPING_MISMATCH',
]);
export type LibraryAuditCategory = z.infer<typeof LibraryAuditCategorySchema>;

export const LibraryAuditScopeSchema = z.enum(['library_cache', 'live_playlist']);
export type LibraryAuditScope = z.infer<typeof LibraryAuditScopeSchema>;

export const LibraryAuditQuerySchema = z.object({
  scope: LibraryAuditScopeSchema.optional().default('library_cache'),
  platform: PlatformSchema.optional(),
  ruleId: z.string().trim().min(1).optional(),
  accountId: z.string().trim().min(1).optional(),
  playlistId: z.string().trim().min(1).optional(),
  playlistName: z.string().trim().max(200).optional(),
  category: LibraryAuditCategorySchema.optional(),
  q: z.string().trim().max(200).optional(),
});
export type LibraryAuditQuery = z.infer<typeof LibraryAuditQuerySchema>;

export const LibraryAuditRemoveItemSchema = z.object({
  accountId: z.string().trim().min(1),
  playlistId: z.string().trim().min(1),
  platform: PlatformSchema,
  trackId: z.string().trim().min(1),
  ruleId: z.string().trim().min(1).optional(),
  mappingId: z.string().trim().min(1).optional(),
});
export type LibraryAuditRemoveItem = z.infer<typeof LibraryAuditRemoveItemSchema>;

export const LibraryAuditRemoveSchema = z.object({
  items: z.array(LibraryAuditRemoveItemSchema).min(1).max(100),
  resetMappings: z.boolean().optional().default(true),
});
export type LibraryAuditRemoveInput = z.infer<typeof LibraryAuditRemoveSchema>;

export const LibraryAuditDismissSchema = z.object({
  groupIds: z.array(z.string().trim().min(1)).min(1).max(200),
  learnArtistAlias: z
    .object({
      sourceArtist: z.string().trim().min(1).max(120),
      targetArtist: z.string().trim().min(1).max(120),
    })
    .optional(),
});
export type LibraryAuditDismissInput = z.infer<typeof LibraryAuditDismissSchema>;

// Phase 8: Creator Feed Auto-Follow & Video Multi-Part / Chapters Extraction Schemas
export const VideoPlatformEnumSchema = z.enum(['bilibili', 'youtube']);
export type VideoPlatformEnum = z.infer<typeof VideoPlatformEnumSchema>;

export const VideoCreatorResolveSchema = z.object({
  platform: VideoPlatformEnumSchema,
  input: z.string().trim().min(1).max(300),
  accountId: z.string().trim().min(1).optional(),
});
export type VideoCreatorResolveInput = z.infer<typeof VideoCreatorResolveSchema>;

export const VideoCreatorUploadsQuerySchema = z.object({
  platform: VideoPlatformEnumSchema,
  creatorId: z.string().trim().min(1).max(120),
  accountId: z.string().trim().min(1).optional(),
  musicOnly: QueryBoolSchema,
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
});
export type VideoCreatorUploadsQuery = z.infer<typeof VideoCreatorUploadsQuerySchema>;

export const VideoCreatorSubscriptionCreateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  sourceAccountId: z.string().trim().min(1),
  creatorId: z.string().trim().min(1).max(120),
  creatorName: z.string().trim().min(1).max(120),
  musicOnly: z.boolean().optional().default(true),
  limit: z.number().int().min(5).max(50).optional().default(20),
  targetAccountId: z.string().trim().min(1),
  targetPlaylistId: z.string().trim().min(1),
  targetPlaylistName: z.string().trim().max(200).optional(),
  versionPolicy: VersionPolicySchema.optional().default('PREFER_STUDIO'),
  scheduleCron: z.string().trim().max(100).nullable().optional(),
  enabled: z.boolean().optional().default(true),
});
export type VideoCreatorSubscriptionCreateInput = z.infer<
  typeof VideoCreatorSubscriptionCreateSchema
>;

export const VideoChaptersParseSchema = z.object({
  url: z.string().trim().min(1).max(500),
  accountId: z.string().trim().min(1).optional(),
  mode: z.enum(['auto', 'multi_part', 'chapters', 'collection']).optional().default('auto'),
  collectionId: z.string().trim().min(1).max(64).optional(),
  collectionType: z.enum(['season', 'series']).optional(),
});
export type VideoChaptersParseInput = z.infer<typeof VideoChaptersParseSchema>;

// =============================================================================
// Phase 9: Smart Playlists, Ephemeral Official Archives & Scrobble Integration
// =============================================================================

export const SmartPlaylistSortSchema = z.enum([
  'recent',
  'title',
  'artist',
  'duration',
  'starred',
  'platforms',
]);
export type SmartPlaylistSort = z.infer<typeof SmartPlaylistSortSchema>;

export const SmartPlaylistFilterSchema = z.object({
  platforms: z.array(PlatformSchema).max(20).optional(),
  versionTypes: z.array(TrackVersionTypeSchema).max(10).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  tagMatchMode: z.enum(['any', 'all']).optional(),
  languages: z.array(TrackLanguageSchema).max(10).optional(),
  decades: z.array(TrackDecadeSchema).max(10).optional(),
  durationBuckets: z.array(DurationBucketSchema).max(5).optional(),
  artists: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
  ruleIds: z.array(z.string().trim().min(1)).max(30).optional(),
  onlyStarred: z.boolean().optional(),
  excludeDead: z.boolean().optional(),
  excludeArchived: z.boolean().optional(),
  q: z.string().trim().max(200).optional(),
  maxTracks: z.number().int().min(1).max(500).optional(),
  sort: SmartPlaylistSortSchema.optional(),
});
export type SmartPlaylistFilter = z.infer<typeof SmartPlaylistFilterSchema>;

export const SmartPlaylistPreviewSchema = z.object({
  filters: SmartPlaylistFilterSchema,
  limit: z.number().int().min(1).max(500).optional(),
});
export type SmartPlaylistPreviewInput = z.infer<typeof SmartPlaylistPreviewSchema>;

export const CreateSmartPlaylistRuleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(400).optional(),
  filters: SmartPlaylistFilterSchema,
  targetAccountId: z.string().trim().min(1),
  targetPlaylistId: z.string().trim().max(200).optional(),
  targetPlaylistName: z.string().trim().max(200).optional(),
  createPlaylistName: z.string().trim().max(120).optional(),
  syncMode: z.enum(['APPEND_ONLY', 'MIRROR']).optional(),
  versionPolicy: VersionPolicySchema.optional(),
  videoOptions: VideoMatchOptionsSchema.nullable().optional(),
  pollIntervalMinutes: z.number().int().min(0).max(10080).optional(),
  enabled: z.boolean().optional(),
});
export type CreateSmartPlaylistRuleInput = z.infer<typeof CreateSmartPlaylistRuleSchema>;

export const UpdateSmartPlaylistRuleSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(400).nullable().optional(),
  filters: SmartPlaylistFilterSchema.optional(),
  targetAccountId: z.string().trim().min(1).optional(),
  targetPlaylistId: z.string().trim().min(1).max(200).optional(),
  targetPlaylistName: z.string().trim().max(200).nullable().optional(),
  syncMode: z.enum(['APPEND_ONLY', 'MIRROR']).optional(),
  versionPolicy: VersionPolicySchema.optional(),
  videoOptions: VideoMatchOptionsSchema.nullable().optional(),
  pollIntervalMinutes: z.number().int().min(0).max(10080).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateSmartPlaylistRuleInput = z.infer<typeof UpdateSmartPlaylistRuleSchema>;

export const RunSmartPlaylistRuleSchema = z.object({
  dryRun: z.boolean().optional(),
});
export type RunSmartPlaylistRuleInput = z.infer<typeof RunSmartPlaylistRuleSchema>;

export const EphemeralPlaylistKindSchema = z.enum([
  'DAILY_RECOMMEND',
  'DISCOVER_WEEKLY',
  'RELEASE_RADAR',
  'MIX_ROTATING',
  'CUSTOM',
]);
export type EphemeralPlaylistKind = z.infer<typeof EphemeralPlaylistKindSchema>;

export const CreateEphemeralArchiveSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  sourceAccountId: z.string().trim().min(1),
  sourcePlaylistId: z.string().trim().min(1),
  sourcePlaylistName: z.string().trim().max(200).optional(),
  ephemeralKind: EphemeralPlaylistKindSchema.optional(),
  targetAccountId: z.string().trim().min(1),
  targetPlaylistId: z.string().trim().max(200).optional(),
  targetPlaylistName: z.string().trim().max(200).optional(),
  createTargetPlaylistName: z.string().trim().max(120).optional(),
  versionPolicy: VersionPolicySchema.optional(),
  videoOptions: VideoMatchOptionsSchema.nullable().optional(),
  pollIntervalMinutes: z.number().int().min(30).max(10080).optional(),
  enabled: z.boolean().optional(),
});
export type CreateEphemeralArchiveInput = z.infer<typeof CreateEphemeralArchiveSchema>;

export const ScrobbleProviderSchema = z.enum(['disabled', 'lastfm', 'listenbrainz']);
export type ScrobbleProvider = z.infer<typeof ScrobbleProviderSchema>;

export const ScrobbleRangeSchema = z.enum([
  '7day',
  '1month',
  '3month',
  '6month',
  '12month',
  'overall',
]);
export type ScrobbleRange = z.infer<typeof ScrobbleRangeSchema>;

export const ScrobbleSettingsUpdateSchema = z.object({
  provider: ScrobbleProviderSchema,
  lastfmUsername: z.string().trim().max(120).optional(),
  lastfmApiKey: z.string().trim().max(256).optional(),
  clearLastfmApiKey: z.boolean().optional(),
  listenbrainzUsername: z.string().trim().max(120).optional(),
  listenbrainzToken: z.string().trim().max(256).optional(),
  clearListenbrainzToken: z.boolean().optional(),
});
export type ScrobbleSettingsUpdateInput = z.infer<typeof ScrobbleSettingsUpdateSchema>;

export const ScrobbleOverviewQuerySchema = z.object({
  range: ScrobbleRangeSchema.optional().default('1month'),
  limit: z.coerce.number().int().min(5).max(100).optional().default(30),
});
export type ScrobbleOverviewQuery = z.infer<typeof ScrobbleOverviewQuerySchema>;

export const ScrobbleSyncPlaylistSchema = z.object({
  range: ScrobbleRangeSchema.optional(),
  limit: z.number().int().min(5).max(100).optional(),
  targetAccountId: z.string().trim().min(1),
  targetPlaylistId: z.string().trim().max(200).optional(),
  createPlaylistName: z.string().trim().max(120).optional(),
  versionPolicy: VersionPolicySchema.optional(),
  videoOptions: VideoMatchOptionsSchema.nullable().optional(),
  dryRun: z.boolean().optional(),
});
export type ScrobbleSyncPlaylistInput = z.infer<typeof ScrobbleSyncPlaylistSchema>;

// =============================================================================
// Phase 10: Local Music Folder Direct Scanner & Compliant Interop
// =============================================================================

export const CreateLocalMusicFolderSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  folderPath: z.string().trim().min(1).max(1000),
  scanImmediately: z.boolean().optional(),
});
export type CreateLocalMusicFolderInput = z.infer<typeof CreateLocalMusicFolderSchema>;

export const UpdateLocalMusicFolderSettingsSchema = z.object({
  quarantineDir: z.string().trim().min(1).max(1000).refine((value) => !value.includes('\0')),
});
export type UpdateLocalMusicFolderSettingsInput = z.infer<typeof UpdateLocalMusicFolderSettingsSchema>;

export const ReorderLocalMusicFoldersSchema = z.object({
  folderIds: z.array(z.string().trim().min(1)).min(1),
});
export type ReorderLocalMusicFoldersInput = z.infer<typeof ReorderLocalMusicFoldersSchema>;

export const LocalFolderDedupScanSchema = z.object({
  folderIds: z.array(z.string().trim().min(1)).min(1).refine(
    (folderIds) => new Set(folderIds).size === folderIds.length,
    '目录不能重复',
  ),
  keepStrategy: z.enum(['QUALITY_FIRST', 'FOLDER_PRIORITY']).default('QUALITY_FIRST'),
  refreshBeforeScan: z.boolean().default(false),
});
export type LocalFolderDedupScanInput = z.infer<typeof LocalFolderDedupScanSchema>;

export const LocalFolderDedupQuarantineItemSchema = z.object({
  trackId: z.string().trim().min(1),
  keeperTrackId: z.string().trim().min(1),
  expectedFileSizeBytes: z.number().int().nonnegative(),
  expectedModifiedAtMs: z.number().finite().nonnegative(),
  keeperExpectedFileSizeBytes: z.number().int().nonnegative(),
  keeperExpectedModifiedAtMs: z.number().finite().nonnegative(),
});
export type LocalFolderDedupQuarantineItemInput = z.infer<typeof LocalFolderDedupQuarantineItemSchema>;

export const LocalFolderDedupQuarantineSchema = z.object({
  keeperTrackIds: z.array(z.string().trim().min(1)).min(1).max(10_000).refine(
    (trackIds) => new Set(trackIds).size === trackIds.length,
    '保留曲目不能重复',
  ),
  items: z.array(LocalFolderDedupQuarantineItemSchema).min(1).max(1000).refine(
    (items) => new Set(items.map((item) => item.trackId)).size === items.length,
    '曲目不能重复',
  ),
  includeSidecars: z.boolean().optional().default(true),
  cleanupEmptyDirs: z.boolean().optional().default(false),
});
export type LocalFolderDedupQuarantineInput = z.infer<typeof LocalFolderDedupQuarantineSchema>;

export const LOCAL_FOLDER_ORGANIZE_TRACK_LIMIT = 100_000;

const LocalFolderDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const LocalFolderOrganizeReleaseOverrideSchema = z.object({
  mbid: z.string().uuid(),
  title: z.string().trim().min(1).max(1000).refine((value) => !value.includes('\0')),
  artist: z.string().trim().min(1).max(1000).refine((value) => !value.includes('\0')),
  year: z.string().regex(/^\d{4}$/).nullable(),
});
export type LocalFolderOrganizeReleaseOverride = z.infer<typeof LocalFolderOrganizeReleaseOverrideSchema>;

const LocalFolderOrganizeBaseSchema = z.object({
  folderIds: z.array(z.string().trim().min(1)).min(1).max(1000).refine(
    (folderIds) => new Set(folderIds).size === folderIds.length,
    'Local Music Folders must be unique',
  ),
  trackIds: z.array(z.string().trim().min(1)).min(1).max(LOCAL_FOLDER_ORGANIZE_TRACK_LIMIT).refine(
    (trackIds) => new Set(trackIds).size === trackIds.length,
    'Tracks must be unique',
  ).optional(),
  locationMode: z.enum(['IN_PLACE', 'CONSOLIDATE']).default('IN_PLACE'),
  transferMode: z.enum(['MOVE', 'COPY', 'HARDLINK']).default('MOVE'),
  targetRootPath: z.string().trim().min(1).max(1000).refine((value) => !value.includes('\0')).optional(),
  template: z.string().trim().min(1).max(2000).default('<AlbumArtist>/<Album>/<Track> - <Title>'),
  conflictPolicy: z.enum(['SKIP', 'APPEND_SUFFIX']).default('SKIP'),
  skipMissingCoreTags: z.boolean().default(true),
  releaseOverride: LocalFolderOrganizeReleaseOverrideSchema.optional(),
});

function refineOrganizeInput(
  input: z.infer<typeof LocalFolderOrganizeBaseSchema>,
  ctx: z.RefinementCtx,
): void {
  if (input.locationMode === 'CONSOLIDATE' && !input.targetRootPath) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['targetRootPath'],
      message: 'targetRootPath is required for CONSOLIDATE mode',
    });
  }
  if (input.locationMode === 'IN_PLACE' && input.transferMode !== 'MOVE') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['transferMode'],
      message: 'IN_PLACE organization only supports MOVE transfer mode',
    });
  }
  if (input.releaseOverride && (input.folderIds.length !== 1 || !input.trackIds?.length)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['releaseOverride'],
      message: 'A release override requires one Local Music Folder and a non-empty track selection',
    });
  }
}

export const LocalFolderOrganizePreviewSchema = LocalFolderOrganizeBaseSchema.superRefine(refineOrganizeInput);
export type LocalFolderOrganizePreviewInput = z.infer<typeof LocalFolderOrganizePreviewSchema>;

export const LocalFolderOrganizeExecuteItemSchema = z.object({
  trackId: z.string().trim().min(1),
  targetPath: z.string().trim().min(1).max(4000).refine((value) => !value.includes('\0')),
  expectedFileSizeBytes: z.number().int().nonnegative(),
  expectedModifiedAtMs: z.number().finite().nonnegative(),
});
export type LocalFolderOrganizeExecuteItemInput = z.infer<typeof LocalFolderOrganizeExecuteItemSchema>;

const LocalFolderOrganizeExecuteItemsSchema = z.array(LocalFolderOrganizeExecuteItemSchema).min(1).max(LOCAL_FOLDER_ORGANIZE_TRACK_LIMIT).refine(
  (items) => new Set(items.map((item) => item.trackId)).size === items.length,
  'Tracks must be unique',
);

const LocalFolderOrganizeExecuteOptionsSchema = LocalFolderOrganizeBaseSchema.extend({
  includeSidecars: z.boolean().default(true),
  cleanupEmptyDirs: z.boolean().default(false),
  registerTargetFolderIfMissing: z.boolean().default(true),
});

export const LocalFolderOrganizeExecuteSchema = LocalFolderOrganizeExecuteOptionsSchema.extend({
  items: LocalFolderOrganizeExecuteItemsSchema,
}).superRefine(refineOrganizeInput);
export type LocalFolderOrganizeExecuteInput = z.infer<typeof LocalFolderOrganizeExecuteSchema>;

const LocalFolderOrganizeExecuteRequestBodySchema = LocalFolderOrganizeExecuteOptionsSchema.extend({
  items: LocalFolderOrganizeExecuteItemsSchema.optional(),
  readyItemsFingerprint: LocalFolderDigestSchema.optional(),
}).superRefine((input, context) => {
  refineOrganizeInput(input, context);
  if ((input.items === undefined) === (input.readyItemsFingerprint === undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Provide either explicit organize items or a ready-items fingerprint',
    });
  }
});

export const LocalFolderOrganizeExecuteRequestSchema = LocalFolderOrganizeExecuteRequestBodySchema.transform(
  ({ items, readyItemsFingerprint, ...options }) => items !== undefined
    ? { ...options, items }
    : { ...options, readyItemsFingerprint: readyItemsFingerprint! },
);
export type LocalFolderOrganizeExecuteRequestInput = z.infer<typeof LocalFolderOrganizeExecuteRequestSchema>;
export type LocalFolderOrganizeCompactExecuteInput = Extract<
  LocalFolderOrganizeExecuteRequestInput,
  { readyItemsFingerprint: string }
>;

export const LocalFileOperationItemSelectionSchema = z.object({
  itemIds: z.array(z.string().trim().min(1)).min(1).max(1000).refine(
    (itemIds) => new Set(itemIds).size === itemIds.length,
    '操作明细不能重复',
  ).optional(),
});
export type LocalFileOperationItemSelectionInput = z.infer<typeof LocalFileOperationItemSelectionSchema>;

export const LocalFileOperationPurgeSchema = LocalFileOperationItemSelectionSchema.extend({
  confirm: z.literal(true),
});
export type LocalFileOperationPurgeInput = z.infer<typeof LocalFileOperationPurgeSchema>;

export const LocalFileOperationListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});
export type LocalFileOperationListQuery = z.infer<typeof LocalFileOperationListQuerySchema>;

export const LOCAL_FOLDER_DIRECTORY_ENTRIES_PAGE_SIZE = 100;

export const LocalFolderDirectoryPathSchema = z.object({
  relativePath: z.string().max(4000).refine((value) => !value.includes(String.fromCharCode(0))).default(''),
});

export const LocalFolderDirectoryEntriesQuerySchema = LocalFolderDirectoryPathSchema.extend({
  page: z.coerce.number().int().min(1).optional().default(1),
});
export type LocalFolderDirectoryEntriesQuery = z.infer<typeof LocalFolderDirectoryEntriesQuerySchema>;

export const LocalFolderIdentifyReleaseSchema = LocalFolderDirectoryPathSchema.extend({
  groupKey: LocalFolderDigestSchema.optional(),
  snapshot: LocalFolderDigestSchema.optional(),
  offset: z.number().int().nonnegative().safe().default(0),
}).superRefine((input, context) => {
  if ((input.offset > 0 || input.snapshot !== undefined) && !input.groupKey) {
    context.addIssue({ code: 'custom', path: ['groupKey'], message: 'Required for release pagination' });
  }
});
export type LocalFolderIdentifyReleaseInput = z.infer<typeof LocalFolderIdentifyReleaseSchema>;

export const LocalFolderReleaseOrganizeSelectionSchema = LocalFolderDirectoryPathSchema.extend({
  groupKey: LocalFolderDigestSchema,
  snapshot: LocalFolderDigestSchema,
});
export type LocalFolderReleaseOrganizeSelectionInput = z.infer<typeof LocalFolderReleaseOrganizeSelectionSchema>;

export const LocalMusicFolderTracksQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  losslessOnly: QueryBoolSchema,
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(50),
});
export type LocalMusicFolderTracksQuery = z.infer<typeof LocalMusicFolderTracksQuerySchema>;

export const MatchPlaylistToLocalFolderSchema = z.object({
  accountId: z.string().trim().min(1),
  playlistId: z.string().trim().min(1),
  playlistName: z.string().trim().max(200).optional(),
  pathMode: z.enum(['absolute', 'relative']).optional(),
});
export type MatchPlaylistToLocalFolderInput = z.infer<typeof MatchPlaylistToLocalFolderSchema>;

// =============================================================================
// AI Music Content Classifier & Purifier
// =============================================================================

export const MusicContentVerdictSchema = z.enum(['MUSIC', 'NON_MUSIC', 'UNCERTAIN']);
export const MusicContentSourceSchema = z.enum(['RULE', 'AI', 'MANUAL']);
export const MusicContentCategorySchema = z.enum([
  'song',
  'mv',
  'live',
  'cover',
  'instrumental',
  'soundtrack',
  'podcast',
  'vlog',
  'tutorial',
  'commentary',
  'gaming',
  'comedy',
  'shorts',
  'other',
]);

export const MusicPurifyScanRequestSchema = z.object({
  accountId: z.string().trim().min(1),
  playlistId: z.string().trim().min(1),
  playlistName: z.string().trim().max(200).optional(),
  useAi: z.boolean().optional(),
  forceReclassify: z.boolean().optional(),
  maxItems: z.number().int().min(1).max(5000).optional(),
});
export type MusicPurifyScanRequestInput = z.infer<typeof MusicPurifyScanRequestSchema>;

export const MusicPurifyOverrideItemSchema = z.object({
  platform: PlatformSchema,
  trackId: z.string().trim().min(1),
  verdict: MusicContentVerdictSchema,
  category: MusicContentCategorySchema.optional(),
  reason: z.string().trim().max(300).optional(),
});

export const MusicPurifyOverrideRequestSchema = z.object({
  overrides: z.array(MusicPurifyOverrideItemSchema).min(1).max(2000),
});
export type MusicPurifyOverrideRequestInput = z.infer<typeof MusicPurifyOverrideRequestSchema>;

export const MusicPurifyExtractRequestSchema = z.object({
  sourceAccountId: z.string().trim().min(1),
  sourcePlaylistId: z.string().trim().min(1),
  targetAccountId: z.string().trim().min(1),
  targetPlaylistId: z.string().trim().max(200).optional(),
  createNewPlaylist: z.boolean().optional(),
  newPlaylistName: z.string().trim().max(150).optional(),
  newPlaylistPublic: z.boolean().optional(),
  trackIds: z.array(z.string().trim().min(1)).min(1).max(5000),
  tracks: z.array(CanonicalTrackSchema).max(5000).optional(),
  versionPolicy: VersionPolicySchema.optional(),
  videoOptions: VideoMatchOptionsSchema.nullable().optional(),
});
export type MusicPurifyExtractRequestInput = z.infer<typeof MusicPurifyExtractRequestSchema>;
