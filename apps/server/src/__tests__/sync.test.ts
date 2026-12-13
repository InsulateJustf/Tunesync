import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiSettings, CanonicalTrack, Platform, PlaylistSummary } from '@tunesync/shared';
import {
  AdapterRegistry,
  AppleMusicAdapter,
  computeSapisidHash,
  extractNetEasePlaylistId,
  extractPathfinderTracks,
  extractYouTubeMusicPlaylistId,
  NetEaseAdapter,
  parseSpotifyPathfinderCurl,
  parseYouTubeMusicCurlOrCookie,
  QQMusicAdapter,
  RateLimitError,
  SpotifyAdapter,
  weapiEncrypt,
  YouTubeMusicAdapter,
  type AccountContext,
  type AppleMusicCredentials,
  type AuthHealth,
  type MusicPlatformAdapter,
  type NetEaseCredentials,
  type PlatformCredentials,
  type QQMusicCredentials,
  type SearchQuery,
  type SpotifyCredentials,
  type YouTubeMusicCredentials,
} from '../adapters/index.js';
import { classifyTrackByRules, cleanTrackTitle, toSimplifiedChinese } from '../core/classifier/rules.js';
import { matchTrackAcrossPlatforms } from '../core/matcher.js';
import { buildServer } from '../app.js';

const NO_AI: AiSettings = { mode: 'disabled', baseUrl: '', model: '' };

class FakeAdapter implements MusicPlatformAdapter<PlatformCredentials> {
  readonly addedLog: Array<{ playlistId: string; trackIds: string[] }> = [];
  readonly removedLog: Array<{ playlistId: string; trackIds: string[] }> = [];

  constructor(
    readonly platform: Platform,
    readonly playlists: Record<string, CanonicalTrack[]>,
    private readonly catalog: CanonicalTrack[],
  ) {}

  async checkAuthHealth(): Promise<AuthHealth> {
    return { status: 'ACTIVE', message: 'mock ok', storefront: 'us' };
  }

  async listUserPlaylists(): Promise<PlaylistSummary[]> {
    return Object.entries(this.playlists).map(([id, tracks]) => ({
      id,
      name: `Playlist ${id}`,
      trackCount: tracks.length,
      editable: true,
    }));
  }

  async getPlaylistFingerprint(_acc: AccountContext, playlistId: string): Promise<string | null> {
    return (this.playlists[playlistId] ?? []).map((t) => t.trackId).join(',');
  }

  async getPlaylistTracks(_acc: AccountContext, playlistId: string): Promise<CanonicalTrack[]> {
    return [...(this.playlists[playlistId] ?? [])];
  }

  async searchByIsrc(
    _acc: AccountContext,
    isrcs: string[],
  ): Promise<Map<string, CanonicalTrack[]>> {
    const map = new Map<string, CanonicalTrack[]>();
    const set = new Set(isrcs.map((s) => s.toUpperCase()));
    for (const t of this.catalog) {
      if (t.isrc && set.has(t.isrc.toUpperCase())) {
        const key = t.isrc.toUpperCase();
        map.set(key, [...(map.get(key) ?? []), t]);
      }
    }
    return map;
  }

  async searchTracks(_acc: AccountContext, query: SearchQuery): Promise<CanonicalTrack[]> {
    const needle = toSimplifiedChinese(`${query.title} ${query.artists.join(' ')}`).toLowerCase();
    return this.catalog.filter((t) => {
      const hay = toSimplifiedChinese(
        [
          t.title,
          ...Object.values(t.localizedTitles ?? {}),
          ...t.artists,
          t.album ?? '',
        ].join(' '),
      ).toLowerCase();
      return needle
        .split(/\s+/)
        .filter((w) => w.length > 0 && w !== 'live')
        .some((word) => hay.includes(word));
    });
  }

  async addTracks(_acc: AccountContext, playlistId: string, trackIds: string[]): Promise<void> {
    this.addedLog.push({ playlistId, trackIds });
    const list = this.playlists[playlistId] ?? [];
    for (const id of trackIds) {
      const found = this.catalog.find((c) => c.trackId === id);
      if (found) list.push(found);
    }
    this.playlists[playlistId] = list;
  }

  async removeTracks(_acc: AccountContext, playlistId: string, trackIds: string[]): Promise<void> {
    this.removedLog.push({ playlistId, trackIds });
    const removeSet = new Set(trackIds);
    this.playlists[playlistId] = (this.playlists[playlistId] ?? []).filter(
      (t) => !removeSet.has(t.trackId),
    );
  }

  async createPlaylist(
    _acc: AccountContext,
    params: { name: string; description?: string },
  ): Promise<PlaylistSummary> {
    const id = `created-${Object.keys(this.playlists).length + 1}`;
    this.playlists[id] = [];
    return { id, name: params.name, description: params.description, trackCount: 0, editable: true };
  }
}

describe('L1 Version Classifier (Live vs Studio)', () => {
  it('detects explicit Live tags, concert albums, and Chinese variety shows', () => {
    expect(
      classifyTrackByRules({
        platform: 'qqmusic',
        trackId: '1',
        title: '晴天 (Live)',
        artists: ['周杰伦'],
        album: '地表最强世界巡回演唱会',
      }).versionType,
    ).toBe('LIVE');

    expect(
      classifyTrackByRules({
        platform: 'qqmusic',
        trackId: '2',
        title: '十年',
        artists: ['陈奕迅'],
        album: '我是歌手第四季 第3期',
      }).versionType,
    ).toBe('LIVE');

    expect(
      classifyTrackByRules({
        platform: 'apple_music',
        trackId: '3',
        title: '浮夸',
        artists: ['Eason Chan'],
        album: 'DUO 陈奕迅 2010 演唱会',
      }).versionType,
    ).toBe('LIVE');
  });

  it('does not falsely classify "Live Forever" as a live recording', () => {
    const res = classifyTrackByRules({
      platform: 'spotify',
      trackId: 'oasis-1',
      title: 'Live Forever',
      artists: ['Oasis'],
      album: 'Definitely Maybe',
    });
    expect(res.versionType).toBe('STUDIO');
  });

  it('classifies a trailing Live label while preserving known song titles', () => {
    expect(classifyTrackByRules({
      platform: 'spotify', trackId: 'live-3', title: 'How Do I Live', artists: ['Artist'], album: 'Songs',
    }).versionType).toBe('STUDIO');
    expect(classifyTrackByRules({
      platform: 'spotify', trackId: 'live-4', title: 'How Do I Live (Live)', artists: ['Artist'], album: 'Songs',
    }).versionType).toBe('LIVE');
    expect(classifyTrackByRules({
      platform: 'spotify', trackId: 'live-5', title: 'Where I Live', artists: ['Artist'], album: 'Songs',
    }).versionType).toBe('STUDIO');
    expect(classifyTrackByRules({
      platform: 'spotify', trackId: 'live-6', title: 'I Live', artists: ['Artist'], album: 'Songs',
    }).versionType).toBe('STUDIO');
    expect(classifyTrackByRules({
      platform: 'spotify', trackId: 'live-7', title: 'We Live', artists: ['Artist'], album: 'Songs',
    }).versionType).toBe('STUDIO');
    expect(classifyTrackByRules({
      platform: 'spotify', trackId: 'live-1', title: 'Signal Live', artists: ['Artist'], album: 'Songs',
    }).versionType).toBe('LIVE');
    expect(classifyTrackByRules({
      platform: 'spotify', trackId: 'live-2', title: 'Long Live', artists: ['Artist'], album: 'Songs',
    }).versionType).toBe('STUDIO');
  });

  it('detects instrumental and remix tracks and cleans noisy titles', () => {
    expect(
      classifyTrackByRules({
        platform: 'qqmusic',
        trackId: '4',
        title: '晴天 (伴奏)',
        artists: ['周杰伦'],
      }).versionType,
    ).toBe('INSTRUMENTAL');

    expect(
      classifyTrackByRules({
        platform: 'qqmusic',
        trackId: '5',
        title: '晴天 (DJ版)',
        artists: ['周杰伦'],
      }).versionType,
    ).toBe('REMIX');

    expect(cleanTrackTitle('晴天 (电视剧《不能说的秘密》插曲) (Live)')).toBe('晴天');
    expect(cleanTrackTitle('うっせぇわ (吵死了)')).toBe('うっせぇわ');
    expect(cleanTrackTitle('ミスター (先生)')).toBe('ミスター');
    expect(cleanTrackTitle('ツバメ(feat. ミドリーズ) (燕子)')).toBe('ツバメ');
    expect(cleanTrackTitle('老人と海 (老人与海)')).toBe('老人と海');
    expect(cleanTrackTitle('夜に駆ける (向夜晚奔去)')).toBe('夜に駆ける');
    expect(cleanTrackTitle('봄날 (春日)')).toBe('봄날');
    expect(cleanTrackTitle('Let It Go (随它吧)')).toBe('Let It Go');
  });
});

describe('Cross-Platform Matcher & Version Preferences', () => {
  const amCatalog: CanonicalTrack[] = [
    {
      platform: 'apple_music',
      trackId: 'am-studio',
      title: 'Sunny Day',
      localizedTitles: { 'zh-Hans-CN': '晴天' },
      artists: ['Jay Chou'],
      album: 'Ye Hui Mei',
      durationMs: 269_000,
      isrc: 'TWK970300103',
    },
    {
      platform: 'apple_music',
      trackId: 'am-live',
      title: 'Sunny Day (Live)',
      localizedTitles: { 'zh-Hans-CN': '晴天 (Live)' },
      artists: ['Jay Chou'],
      album: 'The Invincible Concert Tour',
      durationMs: 315_000,
      isrc: 'TWK971900999',
    },
    {
      platform: 'apple_music',
      trackId: 'am-karaoke',
      title: '晴天 (伴奏)',
      artists: ['Jay Chou'],
      durationMs: 269_000,
    },
  ];

  const amAdapter = new FakeAdapter('apple_music', {}, amCatalog);
  const amAccount: AccountContext = {
    id: 'acc-am',
    platform: 'apple_music',
    displayName: 'AM US',
    storefront: 'us',
    authMode: 'web_token',
    credentials: {
      authMode: 'web_token',
      developerToken: 'dev',
      mediaUserToken: 'usr',
      storefront: 'us',
      preferredLocale: 'zh-Hans-CN',
    },
  };

  it('switches a Live source track to Studio when policy is PREFER_STUDIO (skipping Live ISRC)', async () => {
    const sourceLive: CanonicalTrack = {
      platform: 'qqmusic',
      trackId: 'qq-live',
      title: '晴天 (Live)',
      artists: ['周杰伦'],
      album: '地表最强演唱会',
      durationMs: 315_000,
      isrc: 'TWK971900999', // Live ISRC exists on AM, but policy prefers Studio!
    };

    const outcome = await matchTrackAcrossPlatforms({
      sourceTrack: sourceLive,
      targetAdapter: amAdapter,
      targetAccount: amAccount,
      policy: 'PREFER_STUDIO',
      aiSettings: NO_AI,
    });

    expect(outcome.status).toBe('SYNCED');
    expect(outcome.selectedCandidate?.track.trackId).toBe('am-studio');
    expect(outcome.selectedCandidate?.versionType).toBe('STUDIO');
  });

  it('switches a Studio source track to Live when policy is PREFER_LIVE', async () => {
    const sourceStudio: CanonicalTrack = {
      platform: 'qqmusic',
      trackId: 'qq-studio',
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      durationMs: 269_000,
      isrc: 'TWK970300103',
    };

    const outcome = await matchTrackAcrossPlatforms({
      sourceTrack: sourceStudio,
      targetAdapter: amAdapter,
      targetAccount: amAccount,
      policy: 'PREFER_LIVE',
      aiSettings: NO_AI,
    });

    expect(outcome.status).toBe('SYNCED');
    expect(outcome.selectedCandidate?.track.trackId).toBe('am-live');
    expect(outcome.selectedCandidate?.versionType).toBe('LIVE');
  });

  it('sends track to NEEDS_REVIEW when STRICT_LIVE cannot find a live version', async () => {
    const studioOnlyAdapter = new FakeAdapter('apple_music', {}, [amCatalog[0]!]);
    const outcome = await matchTrackAcrossPlatforms({
      sourceTrack: {
        platform: 'qqmusic',
        trackId: 'qq-studio',
        title: '晴天',
        artists: ['周杰伦'],
        durationMs: 269_000,
      },
      targetAdapter: studioOnlyAdapter,
      targetAccount: amAccount,
      policy: 'STRICT_LIVE',
      aiSettings: NO_AI,
    });

    expect(outcome.status).toBe('NEEDS_REVIEW');
  });

  it('matches Chinese artist to English Spotify name (陈势安 -> Andrew Tan) via alias & dynamic resolver', async () => {
    const spotifyCatalog: CanonicalTrack[] = [
      {
        platform: 'spotify',
        trackId: 'sp-tianhou',
        title: '天后',
        artists: ['Andrew Tan'],
        album: '天后',
        durationMs: 286_000,
      },
      {
        platform: 'spotify',
        trackId: 'sp-custom-artist',
        title: '某首冷门歌',
        artists: ['Rare English Name'],
        durationMs: 210_000,
      },
    ];
    const spotifyAdapter = new FakeAdapter('spotify', {}, spotifyCatalog);
    const spotifyAccount: AccountContext = {
      id: 'acc-sp',
      platform: 'spotify',
      displayName: 'Spotify HK',
      storefront: 'HK',
      authMode: 'pkce',
      credentials: { clientId: 'cid', redirectUri: 'http://127.0.0.1:3000/cb' },
    };

    // 1. Built-in static alias: 陈势安 -> Andrew Tan
    const res1 = await matchTrackAcrossPlatforms({
      sourceTrack: {
        platform: 'qqmusic',
        trackId: 'qq-tianhou',
        title: '天后',
        artists: ['陈势安'],
        durationMs: 286_000,
      },
      targetAdapter: spotifyAdapter,
      targetAccount: spotifyAccount,
      policy: 'PREFER_STUDIO',
      aiSettings: NO_AI,
    });
    expect(res1.status).toBe('SYNCED');
    expect(res1.selectedCandidate?.track.trackId).toBe('sp-tianhou');

    // 1b. Traditional <-> Simplified Chinese & bilingual combined titles ("失踪" / 林忆莲 <-> "失蹤" / Sandy Lam)
    const tradAdapter = new FakeAdapter('spotify', {}, [
      {
        platform: 'spotify',
        trackId: 'sp-shizong',
        title: '失蹤',
        artists: ['Sandy Lam'],
        album: '林憶蓮',
        durationMs: 201_000,
      },
      {
        platform: 'spotify',
        trackId: 'sp-bilingual',
        title: '晴天 (Sunny Day)',
        artists: ['Jay Chou'],
        album: '葉惠美',
        durationMs: 269_000,
      },
    ]);

    const resTrad = await matchTrackAcrossPlatforms({
      sourceTrack: {
        platform: 'qqmusic',
        trackId: 'qq-shizong',
        title: '失踪',
        artists: ['林忆莲'],
        durationMs: 201_000,
      },
      targetAdapter: tradAdapter,
      targetAccount: spotifyAccount,
      policy: 'PREFER_STUDIO',
      aiSettings: NO_AI,
    });
    expect(resTrad.status).toBe('SYNCED');
    expect(resTrad.selectedCandidate?.track.trackId).toBe('sp-shizong');
    expect(resTrad.selectedCandidate?.score).toBe(1);

    const resBilingual = await matchTrackAcrossPlatforms({
      sourceTrack: {
        platform: 'qqmusic',
        trackId: 'qq-qingtian',
        title: '晴天',
        artists: ['周杰伦'],
        durationMs: 269_000,
      },
      targetAdapter: tradAdapter,
      targetAccount: spotifyAccount,
      policy: 'PREFER_STUDIO',
      aiSettings: NO_AI,
    });
    expect(resBilingual.status).toBe('SYNCED');
    expect(resBilingual.selectedCandidate?.track.trackId).toBe('sp-bilingual');
    expect(resBilingual.selectedCandidate?.score).toBe(1);

    // 2. Dynamic LLM alias resolver fallback for unknown artist
    const res2 = await matchTrackAcrossPlatforms({
      sourceTrack: {
        platform: 'qqmusic',
        trackId: 'qq-rare',
        title: '某首冷门歌',
        artists: ['某冷门歌手'],
        durationMs: 210_000,
      },
      targetAdapter: spotifyAdapter,
      targetAccount: spotifyAccount,
      policy: 'PREFER_STUDIO',
      aiSettings: NO_AI,
      resolveArtistAliases: async () => ['Rare English Name'],
    });
    expect(res2.status).toBe('SYNCED');
    expect(res2.selectedCandidate?.track.trackId).toBe('sp-custom-artist');

    // 3. Plan 2 free prematch + local ISRC cache hits with ZERO Spotify search calls!
    let searchCalls = 0;
    const countingAdapter: MusicPlatformAdapter<PlatformCredentials> = {
      platform: 'spotify',
      checkAuthHealth: () => spotifyAdapter.checkAuthHealth(),
      listUserPlaylists: () => spotifyAdapter.listUserPlaylists(),
      getPlaylistFingerprint: (a, id) => spotifyAdapter.getPlaylistFingerprint(a, id),
      getPlaylistTracks: (a, id) => spotifyAdapter.getPlaylistTracks(a, id),
      addTracks: (a, id, ids) => spotifyAdapter.addTracks(a, id, ids),
      searchByIsrc: async () => {
        searchCalls++;
        return new Map();
      },
      searchTracks: async () => {
        searchCalls++;
        return [];
      },
    };

    const res3 = await matchTrackAcrossPlatforms({
      sourceTrack: {
        platform: 'qqmusic',
        trackId: 'qq-cached',
        title: '天后',
        artists: ['陈势安'],
        durationMs: 286_000,
      },
      targetAdapter: countingAdapter,
      targetAccount: spotifyAccount,
      policy: 'PREFER_STUDIO',
      aiSettings: NO_AI,
      prematchEnricher: async () => ({
        isrc: 'TW1234567890',
        previewUrl: 'https://preview.example/30s.mp3',
        englishArtistHint: 'Andrew Tan',
        source: 'deezer',
      }),
      lookupCachedTargetByIsrc: (isrc) =>
        isrc === 'TW1234567890'
          ? {
              platform: 'spotify',
              trackId: 'sp-cached-hit',
              title: '天后',
              artists: ['Andrew Tan'],
              isrc: 'TW1234567890',
              durationMs: 286_000,
            }
          : null,
    });
    expect(res3.status).toBe('SYNCED');
    expect(res3.selectedCandidate?.track.trackId).toBe('sp-cached-hit');
    expect(res3.selectedCandidate?.track.previewUrl).toBe('https://preview.example/30s.mp3');
    expect(searchCalls).toBe(0);
  });

  it('still runs text search when ISRC lookup only returns a Live version under PREFER_STUDIO', async () => {
    const mixedCatalog: CanonicalTrack[] = [
      {
        platform: 'spotify',
        trackId: 'sp-live-isrc',
        title: '贫穷或富有 - Live',
        artists: ['李榮浩'],
        album: '2019中国好声音中秋晚会 (Live)',
        durationMs: 296_000,
        isrc: 'CNTEST00001',
      },
      {
        platform: 'spotify',
        trackId: 'sp-studio-real',
        title: '貧窮或富有',
        artists: ['李榮浩'],
        album: '耳朵',
        durationMs: 297_000,
        isrc: 'CNTEST99999',
      },
      {
        platform: 'spotify',
        trackId: 'sp-backing',
        title: '贫穷或富有 - 和声伴奏版',
        artists: ['李榮浩'],
        album: '2019中国好声音中秋晚会 (Live)',
        durationMs: 296_000,
      },
    ];
    const spAdapter = new FakeAdapter('spotify', {}, mixedCatalog);
    const spAccount: AccountContext = {
      id: 'acc-sp-2',
      platform: 'spotify',
      displayName: 'Spotify',
      storefront: 'HK',
      authMode: 'pkce',
      credentials: { clientId: 'cid', redirectUri: 'http://127.0.0.1:3000/cb' },
    };

    const res = await matchTrackAcrossPlatforms({
      sourceTrack: {
        platform: 'qqmusic',
        trackId: 'qq-pqhfy',
        title: '贫穷或富有',
        artists: ['李荣浩'],
        album: '耳朵',
        durationMs: 297_000,
        isrc: 'CNTEST00001',
      },
      targetAdapter: spAdapter,
      targetAccount: spAccount,
      policy: 'PREFER_STUDIO',
      aiSettings: NO_AI,
    });

    expect(res.status).toBe('SYNCED');
    expect(res.selectedCandidate?.track.trackId).toBe('sp-studio-real');
    expect(res.selectedCandidate?.versionType).toBe('STUDIO');
    expect(res.candidates.some((c) => c.track.trackId === 'sp-backing')).toBe(false);
  });

  it('parses Spotify Pathfinder Copy-as-cURL and maps searchV2 tracksV2 response', () => {
    const sampleCurl = `curl 'https://api-partner.spotify.com/pathfinder/v2/query' \\
      -H 'authorization: Bearer BQD_test_token_123' \\
      -H 'client-token: AAD_client_token_456' \\
      -H 'app-platform: WebPlayer' \\
      --data-raw '{"variables":{"searchTerm":"天后","offset":0,"limit":10},"operationName":"searchDesktop","extensions":{"persistedQuery":{"version":1,"sha256Hash":"abc123def456"}}}'`;

    const parsed = parseSpotifyPathfinderCurl(sampleCurl);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.config.authorization).toBe('Bearer BQD_test_token_123');
      expect(parsed.config.clientToken).toBe('AAD_client_token_456');
      expect(parsed.config.operationName).toBe('searchDesktop');
      expect(parsed.config.sha256Hash).toBe('abc123def456');
    }

    const bareToken = parseSpotifyPathfinderCurl('Bearer BQD_just_a_bare_token');
    expect(bareToken.ok).toBe(false);

    // Also supports ANY open.spotify.com query cURL (e.g. accountAttributes) by auto-wiring searchTracks!
    const accountAttrCurl = `curl 'https://api-partner.spotify.com/pathfinder/v2/query' \\
      -H 'authorization: Bearer BQD_any_token_789' \\
      -H 'client-token: AAD_any_client_token' \\
      --data-raw '{"variables":{},"operationName":"accountAttributes","extensions":{"persistedQuery":{"version":1,"sha256Hash":"000000"}}}'`;
    const parsedAny = parseSpotifyPathfinderCurl(accountAttrCurl);
    expect(parsedAny.ok).toBe(true);
    if (parsedAny.ok) {
      expect(parsedAny.config.authorization).toBe('Bearer BQD_any_token_789');
      expect(parsedAny.config.clientToken).toBe('AAD_any_client_token');
      expect(parsedAny.config.operationName).toBe('searchTracks');
    }

    const tracks = extractPathfinderTracks({
      data: {
        searchV2: {
          tracksV2: {
            items: [
              {
                item: {
                  data: {
                    uri: 'spotify:track:4aawyAB9vmqN3uQ7FjRGTy',
                    name: '天后',
                    duration: { totalMilliseconds: 286000 },
                    artists: { items: [{ profile: { name: 'Andrew Tan' } }] },
                    albumOfTrack: { name: '天后', coverArt: { sources: [{ url: 'https://img/1.jpg' }] } },
                  },
                },
              },
            ],
          },
        },
      },
    });
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.trackId).toBe('4aawyAB9vmqN3uQ7FjRGTy');
    expect(tracks[0]?.artists).toEqual(['Andrew Tan']);
    expect(tracks[0]?.durationMs).toBe(286000);
  });
});

describe('End-to-End Fastify Server & APPEND_ONLY Sync Engine', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs dry-run, syncs new tracks once without duplicates, and resolves review queue', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-test-'));
    tempDirs.push(tmpDir);

    const qqAdapter = new FakeAdapter(
      'qqmusic',
      {
        '1001': [
          {
            platform: 'qqmusic',
            trackId: 'qq-1',
            title: '晴天 (Live)',
            artists: ['周杰伦'],
            album: '巡回演唱会',
            durationMs: 310_000,
          },
          {
            platform: 'qqmusic',
            trackId: 'qq-2',
            title: '不存在版权的独家单曲',
            artists: ['某未知独立歌手'],
            durationMs: 200_000,
          },
        ],
      },
      [],
    );

    const amCatalog: CanonicalTrack[] = [
      {
        platform: 'apple_music',
        trackId: 'am-studio-1',
        title: 'Sunny Day',
        localizedTitles: { 'zh-Hans-CN': '晴天' },
        artists: ['Jay Chou'],
        album: 'Ye Hui Mei',
        durationMs: 269_000,
        previewUrl: 'https://example.com/preview.m4a',
      },
    ];
    const amAdapter = new FakeAdapter('apple_music', { 'p.target1': [] }, amCatalog);

    const { app } = await buildServer({
      dataDir: tmpDir,
      adapters: new AdapterRegistry({ qqmusic: qqAdapter, apple_music: amAdapter }),
      enableScheduler: false,
    });

    try {
      // 1. Create accounts
      const qqRes = await app.inject({
        method: 'POST',
        url: '/api/accounts/qqmusic',
        payload: { displayName: 'QQ Test', mode: 'public_only' },
      });
      expect(qqRes.statusCode).toBe(201);
      const qqAcc = qqRes.json() as { id: string };

      const amRes = await app.inject({
        method: 'POST',
        url: '/api/accounts/applemusic',
        payload: {
          displayName: 'AM US',
          authMode: 'web_token',
          developerToken: 'dev-token-123456',
          mediaUserToken: 'user-token-123456',
          storefront: 'us',
          preferredLocale: 'zh-Hans-CN',
        },
      });
      expect(amRes.statusCode).toBe(201);
      const amAcc = amRes.json() as { id: string };

      // 2. Create APPEND_ONLY rule with PREFER_STUDIO
      const ruleRes = await app.inject({
        method: 'POST',
        url: '/api/rules',
        payload: {
          name: 'QQ -> AM Studio',
          sourceAccountId: qqAcc.id,
          sourcePlaylistId: '1001',
          targetAccountId: amAcc.id,
          targetPlaylistId: 'p.target1',
          versionPolicy: 'PREFER_STUDIO',
          pollIntervalMinutes: 30,
          enabled: true,
        },
      });
      expect(ruleRes.statusCode).toBe(201);
      const rule = ruleRes.json() as { id: string };

      // 3. Dry run must not write to target playlist
      const dryRes = await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/dry-run`,
        payload: { maxTracks: 20 },
      });
      expect(dryRes.statusCode).toBe(200);
      const dryData = dryRes.json() as { summary: { synced: number; notFound: number } };
      expect(dryData.summary.synced).toBe(1);
      expect(dryData.summary.notFound).toBe(1);
      expect(amAdapter.addedLog).toHaveLength(0);

      // 4. Live sync writes 1 matched studio track and enqueues 1 not-found track for review
      const syncRes = await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/sync`,
        payload: { force: true },
      });
      expect(syncRes.statusCode).toBe(200);
      const run1 = syncRes.json() as { addedCount: number; notFoundCount: number };
      expect(run1.addedCount).toBe(1);
      expect(run1.notFoundCount).toBe(1);
      expect(amAdapter.addedLog).toHaveLength(1);
      expect(amAdapter.addedLog[0]?.trackIds).toEqual(['am-studio-1']);

      // 5. Re-running sync is idempotent (no duplicate writes)
      const syncRes2 = await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/sync`,
        payload: { force: false },
      });
      expect(syncRes2.statusCode).toBe(200);
      expect(amAdapter.addedLog).toHaveLength(1);

      // 6. Review queue contains the not-found track, and ignoring resolves it
      const revRes = await app.inject({ method: 'GET', url: '/api/reviews' });
      const reviews = revRes.json() as Array<{ id: string; reason: string }>;
      expect(reviews).toHaveLength(1);
      expect(reviews[0]?.reason).toBe('NOT_FOUND');

      const resolveRes = await app.inject({
        method: 'POST',
        url: `/api/reviews/${reviews[0]!.id}/resolve`,
        payload: { action: 'ignore' },
      });
      expect(resolveRes.statusCode).toBe(200);

      const revResAfter = await app.inject({ method: 'GET', url: '/api/reviews' });
      expect(revResAfter.json()).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('clears review queue and resets non-synced mappings for re-matching, and flushes matched tracks on 429', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-test-'));
    tempDirs.push(tmpDir);

    const qqAdapter = new FakeAdapter(
      'qqmusic',
      {
        '2001': [
          {
            platform: 'qqmusic',
            trackId: 'qq-ok',
            title: '天后',
            artists: ['陈势安'],
            durationMs: 286_000,
          },
          {
            platform: 'qqmusic',
            trackId: 'qq-miss',
            title: '暂时搜不到的歌',
            artists: ['测试歌手'],
            durationMs: 200_000,
          },
        ],
      },
      [],
    );

    let trigger429 = false;
    const baseSpotAdapter = new FakeAdapter(
      'spotify',
      { 'sp-pl-1': [] },
      [
        {
          platform: 'spotify',
          trackId: 'sp-ok',
          title: '天后',
          artists: ['Andrew Tan'],
          durationMs: 286_000,
        },
      ],
    );

    const spotAdapter: MusicPlatformAdapter<PlatformCredentials> = {
      platform: 'spotify',
      checkAuthHealth: () => baseSpotAdapter.checkAuthHealth(),
      listUserPlaylists: () => baseSpotAdapter.listUserPlaylists(),
      getPlaylistFingerprint: (a, id) => baseSpotAdapter.getPlaylistFingerprint(a, id),
      getPlaylistTracks: (a, id) => baseSpotAdapter.getPlaylistTracks(a, id),
      searchByIsrc: (a, isrcs) => baseSpotAdapter.searchByIsrc(a, isrcs),
      addTracks: (a, id, ids) => baseSpotAdapter.addTracks(a, id, ids),
      searchTracks: async (a, q) => {
        if (trigger429 && q.title.includes('暂时搜不到')) {
          throw new RateLimitError('spotify', 120);
        }
        return baseSpotAdapter.searchTracks(a, q);
      },
    };

    const { app } = await buildServer({
      dataDir: tmpDir,
      adapters: new AdapterRegistry({ qqmusic: qqAdapter, spotify: spotAdapter }),
      enableScheduler: false,
    });

    try {
      const qqAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/qqmusic',
          payload: { displayName: 'QQ', mode: 'public_only' },
        })
      ).json() as { id: string };

      const spAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/spotify',
          payload: { displayName: 'Spotify', clientId: 'client-id-123456' },
        })
      ).json() as { account: { id: string } };

      // Reject identical source & target playlist
      const selfRuleRes = await app.inject({
        method: 'POST',
        url: '/api/rules',
        payload: {
          name: 'Invalid Self Sync',
          sourceAccountId: spAcc.account.id,
          sourcePlaylistId: 'pl-a',
          targetAccountId: spAcc.account.id,
          targetPlaylistId: 'pl-a',
          syncMode: 'APPEND_ONLY',
          versionPolicy: 'PREFER_STUDIO',
          pollIntervalMinutes: 30,
          enabled: true,
        },
      });
      expect(selfRuleRes.statusCode).toBe(400);

      const rule = (
        await app.inject({
          method: 'POST',
          url: '/api/rules',
          payload: {
            name: 'QQ -> Spotify',
            sourceAccountId: qqAcc.id,
            sourcePlaylistId: '2001',
            targetAccountId: spAcc.account.id,
            targetPlaylistId: 'sp-pl-1',
            versionPolicy: 'PREFER_STUDIO',
            pollIntervalMinutes: 30,
            enabled: true,
          },
        })
      ).json() as { id: string };

      // Trigger 429 on track #2 — track #1 MUST still be flushed to Spotify!
      trigger429 = true;
      const run429 = (
        await app.inject({
          method: 'POST',
          url: `/api/rules/${rule.id}/sync`,
          payload: { force: true },
        })
      ).json() as { status: string; addedCount: number; errorMessage: string | null };

      expect(run429.status).toBe('PARTIAL');
      expect(run429.addedCount).toBe(1);
      expect(run429.errorMessage).toContain('限流');
      expect(baseSpotAdapter.addedLog).toHaveLength(1);
      expect(baseSpotAdapter.addedLog[0]?.trackIds).toEqual(['sp-ok']);

      // Now disable 429 so track #2 enters review_queue as NOT_FOUND
      trigger429 = false;
      await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/sync`,
        payload: { force: true },
      });
      const beforeClear = (await app.inject({ method: 'GET', url: '/api/reviews' })).json() as unknown[];
      expect(beforeClear).toHaveLength(1);

      // Clear review queue with reset_for_resync
      const clearRes = (
        await app.inject({ method: 'DELETE', url: '/api/reviews?mode=reset_for_resync' })
      ).json() as { clearedReviews: number; resetMappings: number };
      expect(clearRes.clearedReviews).toBe(1);
      expect(clearRes.resetMappings).toBe(1);

      const afterClear = (await app.inject({ method: 'GET', url: '/api/reviews' })).json() as unknown[];
      expect(afterClear).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('supports MIRROR mode removal with anti-wipe circuit breaker, playlist creation, rule editing, and notifications', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-mirror-'));
    tempDirs.push(tmpDir);

    const qqAdapter = new FakeAdapter(
      'qqmusic',
      {
        '3001': [
          { platform: 'qqmusic', trackId: 'q1', title: '晴天', artists: ['周杰伦'], durationMs: 269_000 },
          { platform: 'qqmusic', trackId: 'q2', title: '七里香', artists: ['周杰伦'], durationMs: 299_000 },
          { platform: 'qqmusic', trackId: 'q3', title: '稻香', artists: ['周杰伦'], durationMs: 223_000 },
          { platform: 'qqmusic', trackId: 'q4', title: '夜曲', artists: ['周杰伦'], durationMs: 226_000 },
        ],
      },
      [],
    );

    const spCatalog: CanonicalTrack[] = [
      { platform: 'spotify', trackId: 's1', title: '晴天', artists: ['Jay Chou'], durationMs: 269_000 },
      { platform: 'spotify', trackId: 's2', title: '七里香', artists: ['Jay Chou'], durationMs: 299_000 },
      { platform: 'spotify', trackId: 's3', title: '稻香', artists: ['Jay Chou'], durationMs: 223_000 },
      { platform: 'spotify', trackId: 's4', title: '夜曲', artists: ['Jay Chou'], durationMs: 226_000 },
      { platform: 'spotify', trackId: 's-manual', title: 'Manual Favorite', artists: ['Other'], durationMs: 200_000 },
    ];
    const spAdapter = new FakeAdapter('spotify', {}, spCatalog);

    const { app } = await buildServer({
      dataDir: tmpDir,
      adapters: new AdapterRegistry({ qqmusic: qqAdapter, spotify: spAdapter }),
      enableScheduler: false,
    });

    try {
      const qqAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/qqmusic',
          payload: { displayName: 'QQ Master', mode: 'public_only' },
        })
      ).json() as { id: string };

      const spAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/spotify',
          payload: { displayName: 'Spotify Slave', clientId: 'client-id-123456' },
        })
      ).json() as { account: { id: string } };

      // 1. Create target playlist via API
      const plRes = await app.inject({
        method: 'POST',
        url: `/api/accounts/${spAcc.account.id}/playlists`,
        payload: { name: 'Jay Chou Mirror' },
      });
      expect(plRes.statusCode).toBe(201);
      const createdPl = plRes.json() as { id: string; name: string };
      expect(createdPl.name).toBe('Jay Chou Mirror');

      // Seed a manually added song on target playlist — MIRROR must NEVER delete it!
      spAdapter.playlists[createdPl.id] = [spCatalog[4]!];

      // 2. Create MIRROR rule
      const ruleRes = await app.inject({
        method: 'POST',
        url: '/api/rules',
        payload: {
          name: 'QQ -> Spotify Mirror',
          sourceAccountId: qqAcc.id,
          sourcePlaylistId: '3001',
          targetAccountId: spAcc.account.id,
          targetPlaylistId: createdPl.id,
          syncMode: 'MIRROR',
          versionPolicy: 'PREFER_STUDIO',
          pollIntervalMinutes: 30,
          enabled: true,
        },
      });
      expect(ruleRes.statusCode).toBe(201);
      const rule = ruleRes.json() as { id: string };

      // Initial sync adds all 4 tracks
      const run1 = (
        await app.inject({
          method: 'POST',
          url: '/api/rules/sync-all',
          payload: { ruleIds: [rule.id] },
        })
      ).json() as { started: number };
      expect(run1.started).toBe(1);
      expect(spAdapter.playlists[createdPl.id]?.map((t) => t.trackId)).toEqual([
        's-manual',
        's1',
        's2',
        's3',
        's4',
      ]);

      // 3. Remove 1 track (q2) from source -> MIRROR should remove ONLY s2, keeping s-manual!
      qqAdapter.playlists['3001'] = qqAdapter.playlists['3001']!.filter((t) => t.trackId !== 'q2');
      const dryMirror = (
        await app.inject({ method: 'POST', url: `/api/rules/${rule.id}/dry-run` })
      ).json() as { summary: { toRemove: number } };
      expect(dryMirror.summary.toRemove).toBe(1);

      const run2 = (
        await app.inject({
          method: 'POST',
          url: `/api/rules/${rule.id}/sync`,
          payload: { force: true },
        })
      ).json() as { status: string; removedCount: number };
      expect(run2.status).toBe('SUCCESS');
      expect(run2.removedCount).toBe(1);
      expect(spAdapter.removedLog).toHaveLength(1);
      expect(spAdapter.removedLog[0]?.trackIds).toEqual(['s2']);
      expect(spAdapter.playlists[createdPl.id]?.map((t) => t.trackId)).toEqual([
        's-manual',
        's1',
        's3',
        's4',
      ]);

      // 4. Anti-wipe circuit breaker: if source returns empty [], MIRROR must NOT wipe target!
      qqAdapter.playlists['3001'] = [];
      const runEmpty = (
        await app.inject({
          method: 'POST',
          url: `/api/rules/${rule.id}/sync`,
          payload: { force: true },
        })
      ).json() as { status: string; removedCount: number; errorMessage: string | null };
      expect(runEmpty.status).toBe('PARTIAL');
      expect(runEmpty.removedCount).toBe(0);
      expect(runEmpty.errorMessage).toContain('安全熔断');
      expect(spAdapter.playlists[createdPl.id]?.map((t) => t.trackId)).toEqual([
        's-manual',
        's1',
        's3',
        's4',
      ]);

      // 5. Rule editing + Notification settings persistence
      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/api/rules/${rule.id}`,
        payload: { name: 'Renamed Mirror', syncMode: 'APPEND_ONLY', pollIntervalMinutes: 60 },
      });
      expect(patchRes.statusCode).toBe(200);
      expect((patchRes.json() as { syncMode: string }).syncMode).toBe('APPEND_ONLY');

      const notifPut = await app.inject({
        method: 'PUT',
        url: '/api/settings/notifications',
        payload: {
          enabled: true,
          provider: 'telegram',
          telegramBotToken: '12345:secret-bot-token',
          telegramChatId: '987654',
          onSyncFinished: true,
          onlyNotifyWhenChanged: true,
          onAuthExpired: true,
          onSyncError: true,
        },
      });
      expect(notifPut.statusCode).toBe(200);
      const savedNotif = notifPut.json() as {
        hasTelegramBotToken: boolean;
        telegramBotToken?: string;
      };
      expect(savedNotif.hasTelegramBotToken).toBe(true);
      expect(savedNotif.telegramBotToken).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('maps Apple Music catalog IDs to library-songs IDs and calls amp-api DELETE on removeTracks', async () => {
    const adapter = new AppleMusicAdapter();
    const calls: Array<{ url: string; method: string; mediaToken: string | null }> = [];
    const originalFetch = globalThis.fetch;

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = new Headers(init?.headers);
      calls.push({ url, method, mediaToken: headers.get('media-user-token') });

      if (method === 'GET' && url.includes('/me/library/playlists/p.testPl/tracks')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'i.mockLibSong001',
                type: 'library-songs',
                attributes: { name: 'Sunny Day', playParams: { catalogId: '1440806723' } },
              },
              {
                id: 'i.keepMe12345',
                type: 'library-songs',
                attributes: { name: 'Keep Song', playParams: { catalogId: '9999999' } },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (method === 'DELETE' && url.startsWith('https://amp-api.music.apple.com/v1/me/library/playlists/p.testPl/tracks')) {
        return new Response(null, { status: 204 });
      }

      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    try {
      const acc: AccountContext<AppleMusicCredentials> = {
        id: 'am-1',
        platform: 'apple_music',
        displayName: 'AM Web',
        storefront: 'cn',
        authMode: 'web_token',
        credentials: {
          authMode: 'web_token',
          developerToken: 'eyJ.fake.jwt',
          mediaUserToken: 'mut-secret-token',
          storefront: 'cn',
          preferredLocale: 'zh-Hans-CN',
        },
      };

      await adapter.removeTracks(acc, 'p.testPl', ['1440806723']);

      expect(calls).toHaveLength(2);
      expect(calls[1]?.method).toBe('DELETE');
      expect(calls[1]?.url).toBe(
        'https://amp-api.music.apple.com/v1/me/library/playlists/p.testPl/tracks?ids[library-songs]=i.mockLibSong001&mode=all&art%5Burl%5D=f',
      );
      expect(calls[1]?.mediaToken).toBe('mut-secret-token');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('prevents cross-region iTunes fallback for cn Apple Music accounts and resolves equivalents / clear copyright errors on addTracks HTTP 500', async () => {
    const adapter = new AppleMusicAdapter();
    const originalFetch = globalThis.fetch;
    const calledUrls: string[] = [];
    const postedPayloads: Array<{ data: Array<{ id: string; type: string }> }> = [];

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      calledUrls.push(`${method} ${url}`);

      if (url.includes('/catalog/cn/search')) {
        return new Response(JSON.stringify({ errors: [{ status: '429', code: '42900' }] }), {
          status: 429,
          headers: { 'Retry-After': '30', 'Content-Type': 'application/json' },
        });
      }

      if (method === 'POST' && url.includes('/me/library/playlists/p.cnPl/tracks')) {
        const body = JSON.parse(String(init?.body)) as { data: Array<{ id: string; type: string }> };
        postedPayloads.push(body);
        if (body.data.some((d) => d.id === '9000001' || d.id === '9000002')) {
          return new Response(JSON.stringify({ errors: [{ status: '500', code: '50000' }] }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(null, { status: 204 });
      }

      if (url.includes('/catalog/cn/songs?filter[equivalents]=9000001')) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/catalog/cn/songs?filter[equivalents]=9000002')) {
        return new Response(JSON.stringify({ data: [{ id: '9000099', type: 'songs' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    try {
      const cnAcc: AccountContext<AppleMusicCredentials> = {
        id: 'am-cn',
        platform: 'apple_music',
        displayName: 'AM CN',
        storefront: 'cn',
        authMode: 'web_token',
        credentials: {
          authMode: 'web_token',
          developerToken: 'eyJ.fake.jwt',
          mediaUserToken: 'mut-secret-token',
          storefront: 'cn',
          preferredLocale: 'zh-Hans-CN',
        },
      };

      // 1. cn storefront on 429 MUST throw RateLimitError and NEVER query itunes.apple.com (hk/tw)
      await expect(
        adapter.searchTracks(cnAcc, { title: 'Test Song', artists: ['Test Artist'] }),
      ).rejects.toThrow(/429|限流/);
      expect(calledUrls.some((u) => u.includes('itunes.apple.com'))).toBe(false);

      // 2. addTracks on HTTP 500 with no cn equivalent MUST throw a clear regional copyright error immediately
      await expect(adapter.addTracks(cnAcc, 'p.cnPl', ['9000001'])).rejects.toThrow(
        /无版权或已下架/,
      );

      // 3. addTracks on HTTP 500 with a valid cn equivalent MUST remap and succeed
      await adapter.addTracks(cnAcc, 'p.cnPl', ['9000002']);
      expect(postedPayloads[postedPayloads.length - 1]?.data).toEqual([
        { id: '9000099', type: 'songs' },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('maps QQ Music tid to dirId and songMid to numeric songId with authst and zzc sign in AddSonglist', async () => {
    const adapter = new QQMusicAdapter();
    const postedCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const originalFetch = globalThis.fetch;

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('fcg_user_created_diss')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { disslist: [{ tid: 9876543210, dirid: 201, diss_name: '我喜欢', song_cnt: 10 }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if ((url.includes('musicu.fcg') || url.includes('musics.fcg')) && init?.body) {
        const parsed = JSON.parse(String(init.body)) as {
          comm?: { authst?: string };
          req_0?: { method?: string; param?: Record<string, unknown> };
        };
        postedCalls.push({ url, body: parsed as Record<string, unknown> });
        if (parsed.req_0?.method === 'get_song_detail_yqq') {
          return new Response(
            JSON.stringify({ code: 0, req_0: { code: 0, data: { track_info: { id: 106230681, type: 0 } } } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (parsed.req_0?.method === 'AddSonglist') {
          return new Response(
            JSON.stringify({ code: 0, req_0: { code: 0, data: { retCode: 0 } } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    try {
      const acc: AccountContext<QQMusicCredentials> = {
        id: 'qq-1',
        platform: 'qqmusic',
        displayName: 'QQ Cookie',
        storefront: null,
        authMode: 'cookie',
        credentials: {
          mode: 'cookie',
          cookie: 'uin=10001; qm_keyst=Q_H_L_mock_keyst',
        },
      };

      await adapter.addTracks(acc, '9876543210', ['003mockMid001']);

      const addCall = postedCalls.find(
        (c) => (c.body.req_0 as { method?: string } | undefined)?.method === 'AddSonglist',
      );
      expect(addCall).toBeDefined();
      expect(addCall?.url).toMatch(/^https:\/\/u6\.y\.qq\.com\/cgi-bin\/musics\.fcg\?sign=zzc[0-9a-z]+$/);
      expect((addCall?.body.comm as { authst?: string })?.authst).toBe('Q_H_L_mock_keyst');
      expect((addCall?.body.req_0 as { param?: { dirId?: number; v_songInfo?: unknown[] } })?.param).toEqual({
        dirId: 201,
        v_songInfo: [{ songId: 106230681, songType: 0 }],
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('performs true 3-way BIDIRECTIONAL sync (union merge, zero loops, dual-side deletion, reverse review resolution)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-bidi-'));
    tempDirs.push(tmpDir);

    const aCatalog: CanonicalTrack[] = [
      { platform: 'spotify', trackId: 'a1', title: '晴天', artists: ['周杰伦'], durationMs: 269_000 },
      { platform: 'spotify', trackId: 'a2', title: '七里香', artists: ['周杰伦'], durationMs: 299_000 },
      { platform: 'spotify', trackId: 'a3', title: '稻香', artists: ['周杰伦'], durationMs: 223_000 },
      { platform: 'spotify', trackId: 'a-manual', title: '夜曲', artists: ['周杰伦'], durationMs: 226_000 },
    ];
    const bCatalog: CanonicalTrack[] = [
      { platform: 'apple_music', trackId: 'b1', title: '晴天', artists: ['Jay Chou'], durationMs: 269_000 },
      { platform: 'apple_music', trackId: 'b2', title: '七里香', artists: ['Jay Chou'], durationMs: 299_000 },
      { platform: 'apple_music', trackId: 'b3', title: '稻香', artists: ['Jay Chou'], durationMs: 223_000 },
      {
        platform: 'apple_music',
        trackId: 'b-rare',
        title: 'B端独有冷门曲',
        artists: ['神秘歌手'],
        durationMs: 210_000,
      },
    ];

    const adapterA = new FakeAdapter('spotify', { 'pl-a': [aCatalog[0]!, aCatalog[1]!] }, aCatalog);
    const adapterB = new FakeAdapter('apple_music', { 'pl-b': [bCatalog[2]!] }, bCatalog);

    const { app } = await buildServer({
      dataDir: tmpDir,
      adapters: new AdapterRegistry({ spotify: adapterA, apple_music: adapterB }),
      enableScheduler: false,
    });

    try {
      const spAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/spotify',
          payload: { displayName: 'Spotify A', clientId: 'client-id-123456' },
        })
      ).json() as { account: { id: string } };

      const amAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/applemusic',
          payload: {
            displayName: 'Apple B',
            authMode: 'web_token',
            developerToken: 'dev-token-123456',
            mediaUserToken: 'user-token-123456',
            storefront: 'cn',
            preferredLocale: 'zh-Hans-CN',
          },
        })
      ).json() as { id: string };

      // Reject identical source & target playlist
      const selfRuleRes = await app.inject({
        method: 'POST',
        url: '/api/rules',
        payload: {
          name: 'Invalid Self Sync',
          sourceAccountId: spAcc.account.id,
          sourcePlaylistId: 'pl-a',
          targetAccountId: spAcc.account.id,
          targetPlaylistId: 'pl-a',
          syncMode: 'APPEND_ONLY',
          versionPolicy: 'PREFER_STUDIO',
          pollIntervalMinutes: 30,
          enabled: true,
        },
      });
      expect(selfRuleRes.statusCode).toBe(400);

      const rule = (
        await app.inject({
          method: 'POST',
          url: '/api/rules',
          payload: {
            name: 'Spotify <-> Apple',
            sourceAccountId: spAcc.account.id,
            sourcePlaylistId: 'pl-a',
            targetAccountId: amAcc.id,
            targetPlaylistId: 'pl-b',
            syncMode: 'BIDIRECTIONAL',
            versionPolicy: 'PREFER_STUDIO',
            pollIntervalMinutes: 30,
            enabled: true,
          },
        })
      ).json() as { id: string };

      // 1. Initial union merge: A gets a3 (from b3), B gets b1 & b2 (from a1 & a2)
      const run1 = (
        await app.inject({ method: 'POST', url: `/api/rules/${rule.id}/sync`, payload: { force: true } })
      ).json() as { status: string; addedCount: number; removedCount: number };
      expect(run1.status).toBe('SUCCESS');
      expect(run1.addedCount).toBe(3);
      expect(run1.removedCount).toBe(0);
      expect(adapterA.playlists['pl-a']?.map((t) => t.trackId)).toEqual(['a1', 'a2', 'a3']);
      expect(adapterB.playlists['pl-b']?.map((t) => t.trackId)).toEqual(['b3', 'b1', 'b2']);

      // 2. Re-sync immediately -> zero additions, zero removals (no infinite loop!)
      const run2 = (
        await app.inject({ method: 'POST', url: `/api/rules/${rule.id}/sync`, payload: { force: true } })
      ).json() as { addedCount: number; removedCount: number };
      expect(run2.addedCount).toBe(0);
      expect(run2.removedCount).toBe(0);

      // 3. Delete a1 on A AND delete b3 on B simultaneously -> 3-way diff removes b1 from B and a3 from A!
      adapterA.playlists['pl-a'] = adapterA.playlists['pl-a']!.filter((t) => t.trackId !== 'a1');
      adapterB.playlists['pl-b'] = adapterB.playlists['pl-b']!.filter((t) => t.trackId !== 'b3');

      const run3 = (
        await app.inject({ method: 'POST', url: `/api/rules/${rule.id}/sync`, payload: { force: true } })
      ).json() as { status: string; addedCount: number; removedCount: number };
      expect(run3.status).toBe('SUCCESS');
      expect(run3.addedCount).toBe(0);
      expect(run3.removedCount).toBe(2);
      expect(adapterA.playlists['pl-a']?.map((t) => t.trackId)).toEqual(['a2']);
      expect(adapterB.playlists['pl-b']?.map((t) => t.trackId)).toEqual(['b2']);

      // 4. Add an unmatched track on B -> enters review queue with direction='REVERSE', resolving writes to Side A!
      adapterB.playlists['pl-b']!.push(bCatalog[3]!);
      await app.inject({ method: 'POST', url: `/api/rules/${rule.id}/sync`, payload: { force: true } });

      const reviews = (await app.inject({ method: 'GET', url: '/api/reviews' })).json() as Array<{
        id: string;
        direction: string;
      }>;
      expect(reviews).toHaveLength(1);
      expect(reviews[0]?.direction).toBe('REVERSE');

      const resolveRes = await app.inject({
        method: 'POST',
        url: `/api/reviews/${reviews[0]!.id}/resolve`,
        payload: { action: 'manual_track', customTrack: aCatalog[3]! },
      });
      expect(resolveRes.statusCode).toBe(200);
      expect(adapterA.playlists['pl-a']?.map((t) => t.trackId)).toContain('a-manual');
    } finally {
      await app.close();
    }
  });

  it('reports sourceTrackCount, targetTrackCount, and live playlist diff tracks via GET /api/rules and GET /api/rules/:id/diff', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-diff-'));
    tempDirs.push(tmpDir);

    const qqAdapter = new FakeAdapter(
      'qqmusic',
      {
        '5001': [
          { platform: 'qqmusic', trackId: 'qq-1', title: '晴天', artists: ['周杰伦'], durationMs: 269_000 },
          {
            platform: 'qqmusic',
            trackId: 'qq-2',
            title: '七里香',
            artists: ['周杰伦'],
            isrc: 'TW-TEST-0002',
            durationMs: 299_000,
          },
          { platform: 'qqmusic', trackId: 'qq-only', title: '仅源歌单曲目', artists: ['歌手A'], durationMs: 200_000 },
        ],
      },
      [],
    );

    const spCatalog: CanonicalTrack[] = [
      { platform: 'spotify', trackId: 'sp-1', title: 'Sunny Day', localizedTitles: { 'zh-Hans-CN': '晴天' }, artists: ['Jay Chou'], durationMs: 269_000 },
      { platform: 'spotify', trackId: 'sp-2', title: 'Common Jasmine Orange', artists: ['Jay Chou'], isrc: 'TW-TEST-0002', durationMs: 299_000 },
      { platform: 'spotify', trackId: 'sp-extra', title: '仅目标歌单曲目', artists: ['Artist B'], durationMs: 210_000 },
    ];
    const spAdapter = new FakeAdapter('spotify', { 'sp-target': [spCatalog[1]!, spCatalog[2]!] }, spCatalog);

    const { app } = await buildServer({
      dataDir: tmpDir,
      adapters: new AdapterRegistry({ qqmusic: qqAdapter, spotify: spAdapter }),
      enableScheduler: false,
    });

    try {
      const qqAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/qqmusic',
          payload: { displayName: 'QQ Diff', mode: 'public_only' },
        })
      ).json() as { id: string };

      const spAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/spotify',
          payload: { displayName: 'Spotify Diff', clientId: 'client-id-123456' },
        })
      ).json() as { account: { id: string } };

      const rule = (
        await app.inject({
          method: 'POST',
          url: '/api/rules',
          payload: {
            name: 'Diff Rule',
            sourceAccountId: qqAcc.id,
            sourcePlaylistId: '5001',
            targetAccountId: spAcc.account.id,
            targetPlaylistId: 'sp-target',
            syncMode: 'APPEND_ONLY',
            versionPolicy: 'PREFER_STUDIO',
            pollIntervalMinutes: 30,
            enabled: true,
          },
        })
      ).json() as { id: string };

      // Before sync: live diff should match qq-2 <-> sp-2 via ISRC, and list qq-1 + qq-only vs sp-extra
      const diffBefore = await app.inject({ method: 'GET', url: `/api/rules/${rule.id}/diff` });
      expect(diffBefore.statusCode).toBe(200);
      const diff1 = diffBefore.json() as {
        sourceCount: number;
        targetCount: number;
        matchedCount: number;
        onlyInSource: Array<{ track: { trackId: string }; mappingStatus?: string }>;
        onlyInTarget: Array<{ track: { trackId: string } }>;
      };
      expect(diff1.sourceCount).toBe(3);
      expect(diff1.targetCount).toBe(2);
      expect(diff1.matchedCount).toBe(1);
      expect(diff1.onlyInSource.map((t) => t.track.trackId)).toEqual(['qq-1', 'qq-only']);
      expect(diff1.onlyInTarget.map((t) => t.track.trackId)).toEqual(['sp-extra']);

      // GET /api/rules should immediately reflect cached live counts
      const rulesAfterDiff = (await app.inject({ method: 'GET', url: '/api/rules' })).json() as Array<{
        id: string;
        sourceTrackCount: number | null;
        targetTrackCount: number | null;
      }>;
      expect(rulesAfterDiff[0]?.sourceTrackCount).toBe(3);
      expect(rulesAfterDiff[0]?.targetTrackCount).toBe(2);

      // Run sync -> qq-1 gets synced to sp-1 (cross-language title mapped in sync_track_mappings)
      const syncRes = await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/sync`,
        payload: { force: true },
      });
      expect(syncRes.statusCode).toBe(200);

      // Diff after sync: qq-1 & qq-2 are matched, only qq-only remains in source and sp-extra in target
      const diffAfter = (
        await app.inject({ method: 'GET', url: `/api/rules/${rule.id}/diff` })
      ).json() as {
        sourceCount: number;
        targetCount: number;
        matchedCount: number;
        onlyInSource: Array<{ track: { trackId: string }; mappingStatus?: string }>;
        onlyInTarget: Array<{ track: { trackId: string } }>;
      };
      expect(diffAfter.sourceCount).toBe(3);
      expect(diffAfter.targetCount).toBe(3);
      expect(diffAfter.matchedCount).toBe(2);
      expect(diffAfter.onlyInSource.map((t) => t.track.trackId)).toEqual(['qq-only']);
      expect(diffAfter.onlyInSource[0]?.mappingStatus).toBe('NOT_FOUND');
      expect(diffAfter.onlyInTarget.map((t) => t.track.trackId)).toEqual(['sp-extra']);

      // Add cross-language Traditional/Simplified + compound artist + duplicate edition tracks
      qqAdapter.playlists['5001']!.push(
        { platform: 'qqmusic', trackId: 'qq-fushi', title: '富士山下', artists: ['陈奕迅'], durationMs: 257_000 },
        { platform: 'qqmusic', trackId: 'qq-putao', title: '葡萄成熟时', artists: ['陈奕迅'], durationMs: 280_000 },
        { platform: 'qqmusic', trackId: 'qq-guang', title: '光年之外', artists: ['G.E.M.邓紫棋'], durationMs: 235_000 },
      );
      const spFushi2: CanonicalTrack = {
        platform: 'spotify',
        trackId: 'sp-fushi-2',
        title: '富士山下',
        artists: ['Eason Chan'],
        album: 'Solidays',
        durationMs: 257_120,
      };
      spCatalog.push(spFushi2);
      spAdapter.playlists['sp-target']!.push(
        { platform: 'spotify', trackId: 'sp-fushi-1', title: '富士山下', artists: ['Eason Chan'], album: "What's Going On...?", durationMs: 257_100 },
        spFushi2,
        { platform: 'spotify', trackId: 'sp-putao', title: '葡萄成熟時', artists: ['Eason Chan'], durationMs: 280_120 },
        {
          platform: 'spotify',
          trackId: 'sp-guang',
          title: '光年之外 (電影 《Passengers》 中國區主題曲)',
          artists: ['G.E.M.'],
          durationMs: 235_505,
        },
      );

      const diffComplex = (
        await app.inject({ method: 'GET', url: `/api/rules/${rule.id}/diff` })
      ).json() as {
        onlyInSource: Array<{ track: { trackId: string }; missingOnTarget?: boolean }>;
        onlyInTarget: Array<{ track: { trackId: string } }>;
        duplicateInTargetCount?: number;
        duplicateInTarget?: Array<{ track: { trackId: string }; reason: string }>;
      };
      // None of 富士山下 (including 2nd edition!), 葡萄成熟時, 光年之外 should leak into diff lists!
      expect(diffComplex.onlyInSource.map((t) => t.track.trackId)).toEqual(['qq-only']);
      expect(diffComplex.onlyInTarget.map((t) => t.track.trackId)).toEqual(['sp-extra']);
      expect(diffComplex.duplicateInTargetCount).toBe(1);
      expect(diffComplex.duplicateInTarget?.[0]?.track.trackId).toBe('sp-fushi-2');
      expect(diffComplex.duplicateInTarget?.[0]?.reason).toContain('富士山下');

      // Duet vs solo (蔡依林/五月天 玫瑰少年 Live vs 五月天 玫瑰少年 Studio) and same-artist Live vs Studio
      // must NOT be falsely collapsed into duplicateInSource!
      qqAdapter.playlists['5001']!.push(
        { platform: 'qqmusic', trackId: 'qq-rose-solo', title: '玫瑰少年', artists: ['五月天'], durationMs: 235_000, versionType: 'STUDIO' },
        { platform: 'qqmusic', trackId: 'qq-rose-duet-live', title: '玫瑰少年 (Live)', artists: ['蔡依林', '五月天'], durationMs: 235_000, versionType: 'LIVE' },
        { platform: 'qqmusic', trackId: 'qq-fushi-live', title: '富士山下 (Live)', artists: ['陈奕迅'], durationMs: 270_000, versionType: 'LIVE' },
      );
      spAdapter.playlists['sp-target']!.push(
        { platform: 'spotify', trackId: 'sp-rose-solo', title: '玫瑰少年', artists: ['五月天'], durationMs: 235_000, versionType: 'STUDIO' },
      );
      const diffDuetLive = (
        await app.inject({ method: 'GET', url: `/api/rules/${rule.id}/diff` })
      ).json() as {
        onlyInSource: Array<{ track: { trackId: string } }>;
        duplicateInSourceCount?: number;
        duplicateInSource?: Array<{ track: { trackId: string } }>;
      };
      expect(diffDuetLive.duplicateInSourceCount).toBe(0);
      expect(diffDuetLive.onlyInSource.map((t) => t.track.trackId)).toContain('qq-rose-duet-live');
      expect(diffDuetLive.onlyInSource.map((t) => t.track.trackId)).toContain('qq-fushi-live');

      // 1. Copy duplicate sp-fushi-2 to a backup playlist with removeAfterCopy=true (move!)
      spAdapter.playlists['sp-backup'] = [];
      const copyRes = await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/diff/copy-to-playlist`,
        payload: {
          sourceSide: 'TARGET',
          tracks: [
            {
              platform: 'spotify',
              trackId: 'sp-fushi-2',
              title: '富士山下',
              artists: ['Eason Chan'],
              album: 'Solidays',
              durationMs: 257_120,
            },
          ],
          destAccountId: spAcc.account.id,
          destPlaylistId: 'sp-backup',
          removeAfterCopy: true,
        },
      });
      expect(copyRes.statusCode).toBe(200);
      const copyData = copyRes.json() as { copiedCount: number; removedFromOriginCount: number };
      expect(copyData.copiedCount).toBe(1);
      expect(copyData.removedFromOriginCount).toBe(1);
      expect(spAdapter.playlists['sp-backup']?.map((t) => t.trackId)).toEqual(['sp-fushi-2']);
      expect(spAdapter.playlists['sp-target']?.map((t) => t.trackId)).not.toContain('sp-fushi-2');
      expect(spAdapter.playlists['sp-target']?.map((t) => t.trackId)).toContain('sp-fushi-1');

      // 2. Simulate deleting previously synced sp-1 from target -> diff marks qq-1 as missingOnTarget
      spAdapter.playlists['sp-target'] = spAdapter.playlists['sp-target']!.filter(
        (t) => t.trackId !== 'sp-1',
      );
      const diffMissing = (
        await app.inject({ method: 'GET', url: `/api/rules/${rule.id}/diff` })
      ).json() as {
        onlyInSource: Array<{
          track: { trackId: string };
          missingOnTarget?: boolean;
          mappedTargetTrackId?: string | null;
        }>;
      };
      const missingQq1 = diffMissing.onlyInSource.find((t) => t.track.trackId === 'qq-1');
      expect(missingQq1?.missingOnTarget).toBe(true);
      expect(missingQq1?.mappedTargetTrackId).toBe('sp-1');

      // 3. Batch restore missing tracks directly via mapped targetTrackId
      const resyncRes = await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/diff/resync-missing`,
        payload: { mode: 'restore_mapped', sourceTrackIds: ['qq-1'] },
      });
      expect(resyncRes.statusCode).toBe(200);
      expect((resyncRes.json() as { restoredCount: number }).restoredCount).toBe(1);
      expect(spAdapter.playlists['sp-target']?.map((t) => t.trackId)).toContain('sp-1');

      // 4. Direct remove-tracks from target playlist
      const removeRes = await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/diff/remove-tracks`,
        payload: { side: 'TARGET', trackIds: ['sp-extra'] },
      });
      expect(removeRes.statusCode).toBe(200);
      expect((removeRes.json() as { removedCount: number }).removedCount).toBe(1);
      expect(spAdapter.playlists['sp-target']?.map((t) => t.trackId)).not.toContain('sp-extra');

      // 5. Copy target-only track back to writable source playlist persists mapping cleanly
      const qqCookieAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/qqmusic',
          payload: { displayName: 'QQ Cookie', mode: 'cookie', cookie: 'uin=12345; qm_keyst=abc' },
        })
      ).json() as { id: string };
      const spExtraTrack: CanonicalTrack = {
        platform: 'spotify',
        trackId: 'sp-back-1',
        title: '山海',
        artists: ['草東沒有派對'],
        durationMs: 251_000,
      };
      const qqBackTrack: CanonicalTrack = {
        platform: 'qqmusic',
        trackId: 'qq-back-1',
        title: '山海',
        artists: ['草东没有派对'],
        durationMs: 251_000,
      };
      (qqAdapter as unknown as { catalog: CanonicalTrack[] }).catalog.push(qqBackTrack);
      spAdapter.playlists['sp-target']!.push(spExtraTrack);
      await app.inject({
        method: 'PATCH',
        url: `/api/rules/${rule.id}`,
        payload: { sourceAccountId: qqCookieAcc.id },
      });
      const backCopyRes = await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/diff/copy-to-playlist`,
        payload: {
          sourceSide: 'TARGET',
          tracks: [spExtraTrack],
          destAccountId: qqCookieAcc.id,
          destPlaylistId: '5001',
          removeAfterCopy: false,
        },
      });
      expect(backCopyRes.statusCode).toBe(200);
      expect((backCopyRes.json() as { copiedCount: number }).copiedCount).toBe(1);
      expect(qqAdapter.playlists['5001']?.map((t) => t.trackId)).toContain('qq-back-1');

      // 6. Distinct same-script songs by same artist (e.g. 海藏 vs 璀璨冒险人) must NEVER be conflated even on ISRC collision
      qqAdapter.playlists['5001']!.push(
        {
          platform: 'qqmusic',
          trackId: 'qq-haicang',
          title: '海藏',
          artists: ['周深'],
          isrc: 'MOCKISRC0001',
          durationMs: 296_000,
        },
        {
          platform: 'qqmusic',
          trackId: 'qq-cuican',
          title: '璀璨冒险人',
          artists: ['周深'],
          isrc: 'MOCKISRC0001',
          durationMs: 273_000,
        },
      );
      spAdapter.playlists['sp-target']!.push({
        platform: 'spotify',
        trackId: 'sp-cuican',
        title: '璀璨冒险人',
        artists: ['周深'],
        isrc: 'MOCKISRC0001',
        durationMs: 273_725,
      });
      const diffCollision = (
        await app.inject({ method: 'GET', url: `/api/rules/${rule.id}/diff` })
      ).json() as {
        onlyInSource: Array<{ track: { trackId: string } }>;
        duplicateInSource?: Array<{ track: { trackId: string } }>;
      };
      expect(diffCollision.onlyInSource.map((t) => t.track.trackId)).toContain('qq-haicang');
      expect(
        (diffCollision.duplicateInSource ?? []).map((t) => t.track.trackId),
      ).not.toContain('qq-haicang');

      // 7. Same title by DIFFERENT same-script artists (勇气 棉子 vs 梁静茹) & Duet vs Solo (半城烟沙 合唱版 vs 独唱)
      // must NOT be falsely flagged as duplicates!
      qqAdapter.playlists['5001']!.push(
        { platform: 'qqmusic', trackId: 'qq-yongqi-mz', title: '勇气', artists: ['棉子'], durationMs: 240_000 },
        { platform: 'qqmusic', trackId: 'qq-bcys-solo', title: '半城烟沙', artists: ['许嵩'], durationMs: 293_000 },
        {
          platform: 'qqmusic',
          trackId: 'qq-bcys-duet',
          title: '半城烟沙 (合唱版)',
          artists: ['许嵩', '金莎'],
          durationMs: 295_000,
        },
      );
      spAdapter.playlists['sp-target']!.push(
        { platform: 'spotify', trackId: 'sp-yongqi-ljr', title: '勇气', artists: ['梁静茹'], durationMs: 241_700 },
        { platform: 'spotify', trackId: 'sp-bcys-solo', title: '半城烟沙', artists: ['许嵩'], durationMs: 293_000 },
      );
      const diffDistinct = (
        await app.inject({ method: 'GET', url: `/api/rules/${rule.id}/diff` })
      ).json() as {
        onlyInSource: Array<{ track: { trackId: string } }>;
        duplicateInSource?: Array<{ track: { trackId: string } }>;
      };
      expect(diffDistinct.onlyInSource.map((t) => t.track.trackId)).toContain('qq-yongqi-mz');
      expect(diffDistinct.onlyInSource.map((t) => t.track.trackId)).toContain('qq-bcys-duet');
      expect(
        (diffDistinct.duplicateInSource ?? []).map((t) => t.track.trackId),
      ).not.toContain('qq-yongqi-mz');
      expect(
        (diffDistinct.duplicateInSource ?? []).map((t) => t.track.trackId),
      ).not.toContain('qq-bcys-duet');
    } finally {
      await app.close();
    }
  });

  it('supports extended rule editing (filters, notes, endpoints, circuit breaker) and reset-state endpoint', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-edit-'));
    tempDirs.push(tmpDir);

    const qqAdapter = new FakeAdapter(
      'qqmusic',
      {
        '6001': [
          { platform: 'qqmusic', trackId: 'q-ok', title: '晴天', artists: ['周杰伦'], durationMs: 269_000 },
          {
            platform: 'qqmusic',
            trackId: 'q-inst',
            title: '晴天 (伴奏)',
            artists: ['周杰伦'],
            durationMs: 269_000,
          },
          {
            platform: 'qqmusic',
            trackId: 'q-remix',
            title: '晴天 (DJ Remix)',
            artists: ['周杰伦'],
            durationMs: 260_000,
          },
          {
            platform: 'qqmusic',
            trackId: 'q-kw',
            title: '广播剧预告片',
            artists: ['某电台'],
            durationMs: 120_000,
          },
          {
            platform: 'qqmusic',
            trackId: 'q-miss',
            title: '搜不到的冷门单曲',
            artists: ['冷门歌手'],
            durationMs: 200_000,
          },
        ],
        '6002': [
          { platform: 'qqmusic', trackId: 'q-ok', title: '晴天', artists: ['周杰伦'], durationMs: 269_000 },
        ],
      },
      [],
    );

    const spCatalog: CanonicalTrack[] = [
      { platform: 'spotify', trackId: 's-ok', title: '晴天', artists: ['Jay Chou'], durationMs: 269_000 },
    ];
    const spAdapter = new FakeAdapter('spotify', { 'sp-1': [], 'sp-2': [] }, spCatalog);

    const { app } = await buildServer({
      dataDir: tmpDir,
      adapters: new AdapterRegistry({ qqmusic: qqAdapter, spotify: spAdapter }),
      enableScheduler: false,
    });

    try {
      const qqAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/qqmusic',
          payload: { displayName: 'QQ Edit', mode: 'public_only' },
        })
      ).json() as { id: string };

      const spAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/spotify',
          payload: { displayName: 'Spotify Edit', clientId: 'client-id-123456' },
        })
      ).json() as { account: { id: string } };

      const rule = (
        await app.inject({
          method: 'POST',
          url: '/api/rules',
          payload: {
            name: 'Filter Rule',
            sourceAccountId: qqAcc.id,
            sourcePlaylistId: '6001',
            targetAccountId: spAcc.account.id,
            targetPlaylistId: 'sp-1',
            syncMode: 'APPEND_ONLY',
            versionPolicy: 'PREFER_STUDIO',
            pollIntervalMinutes: 30,
            enabled: true,
          },
        })
      ).json() as { id: string };

      // Edit extended rule options: skipInstrumental, skipRemix, excludeKeywords, notes, deleteCircuitRatio, notFoundRetryDays
      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/api/rules/${rule.id}`,
        payload: {
          notes: '只同步正歌',
          skipInstrumental: true,
          skipRemix: true,
          excludeKeywords: '广播剧, 铃声',
          deleteCircuitRatio: 50,
          notFoundRetryDays: 3,
          sourcePlaylistName: '我的主歌单',
          targetPlaylistName: 'Spotify 主库',
        },
      });
      expect(patchRes.statusCode).toBe(200);

      const rulesAfterPatch = (await app.inject({ method: 'GET', url: '/api/rules' })).json() as Array<{
        notes: string | null;
        skipInstrumental: boolean;
        skipRemix: boolean;
        excludeKeywords: string | null;
        deleteCircuitRatio: number;
        notFoundRetryDays: number;
        sourcePlaylistName: string | null;
        targetPlaylistName: string | null;
      }>;
      expect(rulesAfterPatch[0]).toMatchObject({
        notes: '只同步正歌',
        skipInstrumental: true,
        skipRemix: true,
        excludeKeywords: '广播剧, 铃声',
        deleteCircuitRatio: 50,
        notFoundRetryDays: 3,
        sourcePlaylistName: '我的主歌单',
        targetPlaylistName: 'Spotify 主库',
      });

      // Run sync: q-inst, q-remix, q-kw must be skipped; q-ok added; q-miss not found
      const run1 = (
        await app.inject({ method: 'POST', url: `/api/rules/${rule.id}/sync`, payload: { force: true } })
      ).json() as { addedCount: number; skippedCount: number; notFoundCount: number };
      expect(run1.addedCount).toBe(1);
      expect(run1.skippedCount).toBe(3);
      expect(run1.notFoundCount).toBe(1);

      // Reset unmatched mappings only -> deletes q-miss mapping, preserves q-ok
      const resetUnmatched = await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/reset-state`,
        payload: { mode: 'unmatched' },
      });
      expect(resetUnmatched.statusCode).toBe(200);
      expect((resetUnmatched.json() as { deletedMappings: number }).deletedMappings).toBe(1);

      // Switch target playlist with resetMappingsOnEndpointChange=true -> clears mappings & snapshots cleanly
      const switchRes = await app.inject({
        method: 'PATCH',
        url: `/api/rules/${rule.id}`,
        payload: {
          sourcePlaylistId: '6002',
          targetPlaylistId: 'sp-2',
          resetMappingsOnEndpointChange: true,
        },
      });
      expect(switchRes.statusCode).toBe(200);

      const rulesAfterSwitch = (await app.inject({ method: 'GET', url: '/api/rules' })).json() as Array<{
        sourcePlaylistId: string;
        targetPlaylistId: string;
        syncedCount: number;
      }>;
      expect(rulesAfterSwitch[0]).toMatchObject({
        sourcePlaylistId: '6002',
        targetPlaylistId: 'sp-2',
        syncedCount: 0,
      });
    } finally {
      await app.close();
    }
  });

  it('supports NetEaseAdapter weapi playlist hydration, cloudsearch, track manipulation, and /api/accounts/netease', async () => {
    // 1. Playlist URL normalization + weapi encryption primitives
    expect(extractNetEasePlaylistId('2829883282')).toBe('2829883282');
    expect(extractNetEasePlaylistId('https://music.163.com/#/playlist?id=2829883282')).toBe(
      '2829883282',
    );
    expect(extractNetEasePlaylistId('https://music.163.com/playlist?id=2829883282&userid=123')).toBe(
      '2829883282',
    );
    expect(extractNetEasePlaylistId('https://y.music.163.com/m/playlist?id=987654321')).toBe(
      '987654321',
    );

    const enc = weapiEncrypt({ id: '2829883282', n: 100000, s: 8 });
    expect(enc.params.length).toBeGreaterThan(20);
    expect(enc.encSecKey).toMatch(/^[0-9a-f]{256}$/);

    // 2. Mocked HTTP tests for NetEaseAdapter
    const adapter = new NetEaseAdapter();
    const calls: Array<{ url: string; body: string; cookie: string | null }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? init.body : '';
      const headers = new Headers(init?.headers);
      calls.push({ url, body, cookie: headers.get('Cookie') });

      if (url.includes('/weapi/nuser/account/get')) {
        return new Response(
          JSON.stringify({
            code: 200,
            account: { id: 424242 },
            profile: { userId: 424242, nickname: '云村测试员' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/weapi/user/playlist')) {
        return new Response(
          JSON.stringify({
            code: 200,
            playlist: [
              {
                id: 1001,
                name: '我喜欢的音乐',
                trackCount: 2,
                privacy: 10,
                userId: 424242,
                coverImgUrl: 'http://p1.music.126.net/cover1.jpg',
                creator: { userId: 424242, nickname: '云村测试员' },
              },
              {
                id: 1002,
                name: '别人分享的精选',
                trackCount: 30,
                privacy: 0,
                userId: 999999,
                creator: { userId: 999999, nickname: '路人甲' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/weapi/v6/playlist/detail')) {
        return new Response(
          JSON.stringify({
            code: 200,
            playlist: {
              trackUpdateTime: 1700000000000,
              trackIds: [{ id: 186016 }, { id: 186017 }],
              tracks: [
                {
                  id: 186016,
                  name: '晴天',
                  alia: ['叶惠美'],
                  ar: [{ id: 6452, name: '周杰伦' }],
                  al: { id: 18905, name: '叶惠美', picUrl: 'http://p1.music.126.net/qingtian.jpg' },
                  dt: 269000,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/weapi/v3/song/detail')) {
        return new Response(
          JSON.stringify({
            code: 200,
            songs: [
              {
                id: 186017,
                name: '七里香',
                ar: [{ id: 6452, name: '周杰伦' }],
                al: { id: 18906, name: '七里香', picUrl: 'http://p1.music.126.net/qilixiang.jpg' },
                dt: 299000,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/cloudsearch/pc')) {
        return new Response(
          JSON.stringify({
            code: 200,
            result: {
              songs: [
                {
                  id: 210049,
                  name: '富士山下',
                  tns: ['爱情转移粤语版'],
                  ar: [{ id: 2116, name: '陈奕迅' }],
                  al: { id: 21000, name: "What's Going On...?", picUrl: 'http://p1.music.126.net/fushi.jpg' },
                  dt: 259000,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/weapi/playlist/manipulate/tracks')) {
        return new Response(JSON.stringify({ status: 200, body: { code: 200 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/weapi/playlist/create')) {
        return new Response(
          JSON.stringify({ code: 200, id: 778899, playlist: { id: 778899, name: '新建歌单' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ code: 404 }), { status: 404 });
    });

    try {
      const publicAcc: AccountContext<NetEaseCredentials> = {
        id: 'ne-pub',
        platform: 'netease',
        displayName: '网易云公开',
        storefront: 'cn',
        authMode: 'public_only',
        credentials: { mode: 'public_only' },
      };

      const pubHealth = await adapter.checkAuthHealth(publicAcc);
      expect(pubHealth.status).toBe('ACTIVE');
      expect(pubHealth.message).toContain('公开歌单只读模式已就绪');
      await expect(adapter.addTracks(publicAcc, '1001', ['186016'])).rejects.toThrow('只读模式');

      let updatedCreds = undefined as NetEaseCredentials | undefined;
      const cookieAcc: AccountContext<NetEaseCredentials> = {
        id: 'ne-cookie',
        platform: 'netease',
        displayName: '我的网易云',
        storefront: 'cn',
        authMode: 'cookie',
        credentials: {
          mode: 'cookie',
          cookie: 'MUSIC_U=mock_music_u_value; __csrf=csrf123456',
        },
        onCredentialsUpdated: async (u) => {
          updatedCreds = u;
        },
      };

      const cookieHealth = await adapter.checkAuthHealth(cookieAcc);
      expect(cookieHealth.status).toBe('ACTIVE');
      expect(cookieHealth.message).toContain('云村测试员');
      expect(updatedCreds?.userId).toBe('424242');

      const playlists = await adapter.listUserPlaylists(cookieAcc);
      expect(playlists).toHaveLength(2);
      expect(playlists[0]).toMatchObject({ id: '1001', editable: true, isPublic: false });
      expect(playlists[1]).toMatchObject({ id: '1002', editable: false, isPublic: true });

      const tracks = await adapter.getPlaylistTracks(
        cookieAcc,
        'https://music.163.com/#/playlist?id=1001',
      );
      expect(tracks.map((t) => t.trackId)).toEqual(['186016', '186017']);
      expect(tracks[0]).toMatchObject({
        platform: 'netease',
        title: '晴天',
        artists: ['周杰伦'],
        coverUrl: 'https://p1.music.126.net/qingtian.jpg',
        externalUrl: 'https://music.163.com/#/song?id=186016',
      });
      expect(tracks[1]).toMatchObject({ title: '七里香', durationMs: 299000 });

      const searched = await adapter.searchTracks(cookieAcc, {
        title: '富士山下',
        artists: ['陈奕迅'],
      });
      expect(searched).toHaveLength(1);
      expect(searched[0]).toMatchObject({
        platform: 'netease',
        trackId: '210049',
        title: '富士山下',
        externalUrl: 'https://music.163.com/#/song?id=210049',
      });
      const searchCall = calls.find((c) => c.url.includes('/api/cloudsearch/pc'));
      expect(searchCall?.body).toContain('type=1');
      expect(searchCall?.cookie).toContain('MUSIC_U=mock_music_u_value');

      await adapter.addTracks(cookieAcc, '1001', ['210049']);
      await adapter.removeTracks(cookieAcc, '1001', ['210049']);
      const manipulateCalls = calls.filter((c) =>
        c.url.includes('/weapi/playlist/manipulate/tracks?csrf_token=csrf123456'),
      );
      expect(manipulateCalls).toHaveLength(2);

      const createdPl = await adapter.createPlaylist(cookieAcc, {
        name: '新建歌单',
        isPublic: false,
      });
      expect(createdPl).toMatchObject({ id: '778899', name: '新建歌单', editable: true });
    } finally {
      fetchSpy.mockRestore();
    }

    // 3. Full Fastify route test: POST /api/accounts/netease + rule URL normalization + sync
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-netease-'));
    tempDirs.push(tmpDir);

    const fakeNetEase = new FakeAdapter(
      'netease',
      {
        '2829883282': [
          {
            platform: 'netease',
            trackId: '186016',
            title: '晴天',
            artists: ['周杰伦'],
            durationMs: 269_000,
          },
        ],
      },
      [],
    );
    const fakeSpotify = new FakeAdapter(
      'spotify',
      { 'sp-ne': [] },
      [
        {
          platform: 'spotify',
          trackId: 'sp-qingtian',
          title: '晴天',
          artists: ['Jay Chou'],
          durationMs: 269_000,
        },
      ],
    );

    const { app } = await buildServer({
      dataDir: tmpDir,
      adapters: new AdapterRegistry({ netease: fakeNetEase, spotify: fakeSpotify }),
      enableScheduler: false,
    });

    try {
      const neAccRes = await app.inject({
        method: 'POST',
        url: '/api/accounts/netease',
        payload: { displayName: '我的网易云', mode: 'public_only' },
      });
      expect(neAccRes.statusCode).toBe(201);
      const neAcc = neAccRes.json() as { id: string; platform: string; healthStatus: string };
      expect(neAcc.platform).toBe('netease');
      expect(neAcc.healthStatus).toBe('ACTIVE');

      // Self-sync guard must recognize URL vs bare ID as same NetEase playlist
      const selfSyncRes = await app.inject({
        method: 'POST',
        url: '/api/rules',
        payload: {
          name: 'Self Sync NetEase',
          sourceAccountId: neAcc.id,
          sourcePlaylistId: 'https://music.163.com/#/playlist?id=2829883282',
          targetAccountId: neAcc.id,
          targetPlaylistId: '2829883282',
        },
      });
      expect(selfSyncRes.statusCode).toBe(400);

      const spAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/spotify',
          payload: { displayName: 'Spotify', clientId: 'client-id-123456' },
        })
      ).json() as { account: { id: string } };

      const rule = (
        await app.inject({
          method: 'POST',
          url: '/api/rules',
          payload: {
            name: 'NetEase -> Spotify',
            sourceAccountId: neAcc.id,
            sourcePlaylistId: 'https://music.163.com/#/playlist?id=2829883282',
            targetAccountId: spAcc.account.id,
            targetPlaylistId: 'sp-ne',
          },
        })
      ).json() as { id: string };

      const syncRun = (
        await app.inject({ method: 'POST', url: `/api/rules/${rule.id}/sync`, payload: { force: true } })
      ).json() as { status: string; addedCount: number };
      expect(syncRun.status).toBe('SUCCESS');
      expect(syncRun.addedCount).toBe(1);
      expect(fakeSpotify.addedLog[0]?.trackIds).toEqual(['sp-qingtian']);
    } finally {
      await app.close();
    }
  });

  it('caches Spotify playlist tracks by snapshot_id, caches searches, enforces 429 cooldown gate, and skips target reads on unchanged scheduled polls', async () => {
    const adapter = new SpotifyAdapter();
    const account: AccountContext<SpotifyCredentials> = {
      id: 'sp-quota-test',
      platform: 'spotify',
      displayName: 'Test Spotify',
      storefront: 'HK',
      authMode: 'oauth_pkce',
      credentials: {
        clientId: 'client-123456',
        redirectUri: 'http://127.0.0.1:3000/api/accounts/spotify/callback',
        accessToken: 'access-tok',
        refreshToken: 'refresh-tok',
        expiresAt: Date.now() + 3600_000,
        market: 'HK',
      },
    };

    let itemsFetchCount = 0;
    let searchFetchCount = 0;
    let snapshotId = 'snap-v1';
    let trigger429 = false;
    let callsAfter429 = 0;

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (trigger429) {
        callsAfter429++;
        return new Response('Too Many Requests', {
          status: 429,
          headers: { 'Retry-After': '1800' },
        });
      }
      if (url.includes('?fields=snapshot_id')) {
        return new Response(JSON.stringify({ snapshot_id: snapshotId }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/items?limit=100')) {
        itemsFetchCount++;
        return new Response(
          JSON.stringify({
            items: [
              {
                item: {
                  id: 'sp-t1',
                  name: '晴天',
                  artists: [{ name: 'Jay Chou' }],
                  album: { name: '叶惠美' },
                  duration_ms: 269000,
                },
              },
            ],
            next: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/items') && !url.includes('?limit=')) {
        snapshotId = 'snap-v2';
        return new Response(JSON.stringify({ snapshot_id: snapshotId }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/search?')) {
        searchFetchCount++;
        return new Response(
          JSON.stringify({
            tracks: {
              items: [
                {
                  id: 'sp-s1',
                  name: '稻香',
                  artists: [{ name: 'Jay Chou' }],
                  album: { name: '魔杰座' },
                  duration_ms: 223000,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      // 1. First read fetches /items; second read with same snapshot_id hits cache (0 extra /items calls)
      const t1 = await adapter.getPlaylistTracks(account, 'pl-1');
      const t2 = await adapter.getPlaylistTracks(account, 'pl-1');
      expect(t1).toHaveLength(1);
      expect(t2).toHaveLength(1);
      expect(itemsFetchCount).toBe(1);

      // 2. addTracks invalidates cache so next read fetches fresh /items
      await adapter.addTracks(account, 'pl-1', ['sp-s1']);
      await adapter.getPlaylistTracks(account, 'pl-1');
      expect(itemsFetchCount).toBe(2);

      // 3. Duplicate search query hits searchCache (0 extra /search calls)
      const s1 = await adapter.searchTracks(account, { title: '稻香', artists: ['Jay Chou'] });
      const s2 = await adapter.searchTracks(account, { title: '稻香', artists: ['Jay Chou'] });
      expect(s1).toHaveLength(1);
      expect(s2).toHaveLength(1);
      expect(searchFetchCount).toBe(1);

      // 4. Long HTTP 429 activates per-account cooldown gate — subsequent call fails fast with 0 network calls
      trigger429 = true;
      await expect(adapter.getPlaylistFingerprint(account, 'pl-1')).rejects.toThrow(RateLimitError);
      expect(callsAfter429).toBe(1);
      expect(adapter.getRateLimitRemainingSec(account.id)).toBeGreaterThan(1700);

      await expect(adapter.getPlaylistFingerprint(account, 'pl-1')).rejects.toThrow(RateLimitError);
      expect(callsAfter429).toBe(1); // Did NOT hit Spotify again during cooldown!
    } finally {
      globalThis.fetch = origFetch;
    }

    // 5. Scheduled (non-force) sync poll skips targetAdapter.getPlaylistTracks when source is unchanged & 0 pending
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-quota-'));
    tempDirs.push(tmpDir);
    let targetPullCount = 0;
    const qqTrack: CanonicalTrack = {
      platform: 'qqmusic',
      trackId: 'qq-unchanged-1',
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      durationMs: 269000,
    };
    const spTrack: CanonicalTrack = {
      platform: 'spotify',
      trackId: 'sp-unchanged-1',
      title: '晴天',
      artists: ['Jay Chou'],
      album: '叶惠美',
      durationMs: 269000,
    };
    const fakeQQ = new FakeAdapter('qqmusic', { 'qq-pl': [qqTrack] }, []);
    const fakeSpotify = new FakeAdapter('spotify', { 'sp-pl': [] }, [spTrack]);
    const origGetTargetTracks = fakeSpotify.getPlaylistTracks.bind(fakeSpotify);
    fakeSpotify.getPlaylistTracks = async (acc, pid) => {
      targetPullCount++;
      return origGetTargetTracks(acc, pid);
    };

    const { app } = await buildServer({
      dataDir: tmpDir,
      adapters: new AdapterRegistry({ qqmusic: fakeQQ, spotify: fakeSpotify }),
      enableScheduler: false,
    });
    try {
      const qqAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/qqmusic',
          payload: { displayName: 'QQ', mode: 'public_only' },
        })
      ).json() as { id: string };
      const spAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/spotify',
          payload: { displayName: 'Spotify', clientId: 'client-id-123456' },
        })
      ).json() as { account: { id: string } };
      const rule = (
        await app.inject({
          method: 'POST',
          url: '/api/rules',
          payload: {
            name: 'QQ -> Spotify Mirror',
            sourceAccountId: qqAcc.id,
            sourcePlaylistId: 'qq-pl',
            targetAccountId: spAcc.account.id,
            targetPlaylistId: 'sp-pl',
            syncMode: 'MIRROR',
          },
        })
      ).json() as { id: string };

      // First run pulls target and syncs 1 track
      const firstRun = (
        await app.inject({ method: 'POST', url: `/api/rules/${rule.id}/sync`, payload: { force: false } })
      ).json() as { status: string; addedCount: number };
      expect(firstRun.status).toBe('SUCCESS');
      expect(firstRun.addedCount).toBe(1);
      expect(targetPullCount).toBe(1);

      // Second scheduled poll (force: false) with unchanged QQ playlist must NOT pull Spotify at all!
      const secondRun = (
        await app.inject({ method: 'POST', url: `/api/rules/${rule.id}/sync`, payload: { force: false } })
      ).json() as { status: string; addedCount: number };
      expect(secondRun.status).toBe('SUCCESS');
      expect(secondRun.addedCount).toBe(0);
      expect(targetPullCount).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('supports YouTubeMusicAdapter InnerTube auth, pagination, song search, edit/like ops, and /api/accounts/youtubemusic', async () => {
    // 1. URL / playlist ID normalization & cURL/Cookie parsing + SAPISIDHASH
    expect(extractYouTubeMusicPlaylistId('https://music.youtube.com/playlist?list=PLabc123_XYZ')).toBe(
      'PLabc123_XYZ',
    );
    expect(extractYouTubeMusicPlaylistId('https://www.youtube.com/playlist?list=VLPLabc123')).toBe(
      'PLabc123',
    );
    expect(extractYouTubeMusicPlaylistId('VLLM')).toBe('LM');

    const parsedCurl = parseYouTubeMusicCurlOrCookie(
      `curl 'https://music.youtube.com/youtubei/v1/browse' \\\n  -H 'cookie: SID=abc; SAPISID=test_sapisid_999/xyz; __Secure-3PAPISID=test_sapisid_999/xyz' \\\n  -H 'x-goog-authuser: 1' \\\n  -H 'x-goog-pageid: 10987654321'`,
    );
    expect(parsedCurl.authUser).toBe('1');
    expect(parsedCurl.pageId).toBe('10987654321');
    expect(parsedCurl.cookie).toContain('SAPISID=test_sapisid_999/xyz');
    expect(() => parseYouTubeMusicCurlOrCookie('SID=no_sapisid_here')).toThrow(/SAPISID/);

    const sig = computeSapisidHash('test_sapisid_999/xyz', 'https://music.youtube.com', 1700000000);
    expect(sig).toMatch(/^SAPISIDHASH 1700000000_[0-9a-f]{40}$/);

    // 2. Mock YouTube Music InnerTube endpoints
    const adapter = new YouTubeMusicAdapter();
    const account: AccountContext<YouTubeMusicCredentials> = {
      id: 'ytm-acc-1',
      platform: 'youtube_music',
      displayName: '我的 YouTube Music',
      storefront: 'US',
      authMode: 'cookie',
      credentials: {
        mode: 'cookie',
        cookie: parsedCurl.cookie,
        authUser: '1',
        region: 'US',
        language: 'zh-CN',
      },
    };

    const recordedCalls: Array<{ url: string; authHeader: string | null; body: Record<string, unknown> }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      recordedCalls.push({ url, authHeader: headers.get('Authorization'), body });

      if (url.includes('/youtubei/v1/account/account_menu')) {
        return new Response(
          JSON.stringify({
            actions: [
              {
                openPopupAction: {
                  popup: {
                    multiPageMenuRenderer: {
                      header: {
                        activeAccountHeaderRenderer: {
                          accountName: { runs: [{ text: 'Music Tester' }] },
                          channelHandle: { runs: [{ text: '@musictester' }] },
                        },
                      },
                    },
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/youtubei/v1/browse/edit_playlist')) {
        return new Response(JSON.stringify({ status: 'STATUS_SUCCEEDED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/youtubei/v1/browse') && body.browseId === 'FEmusic_liked_playlists') {
        return new Response(
          JSON.stringify({
            contents: {
              singleColumnBrowseResultsRenderer: {
                tabs: [
                  {
                    tabRenderer: {
                      content: {
                        sectionListRenderer: {
                          contents: [
                            {
                              gridRenderer: {
                                items: [
                                  {
                                    musicTwoRowItemRenderer: {
                                      title: { runs: [{ text: 'My Roadtrip' }] },
                                      subtitle: { runs: [{ text: 'Playlist • 12 songs' }] },
                                      navigationEndpoint: { browseEndpoint: { browseId: 'VLPLroad123' } },
                                    },
                                  },
                                  {
                                    musicTwoRowItemRenderer: {
                                      title: { runs: [{ text: 'Liked Music' }] },
                                      subtitle: { runs: [{ text: 'Auto playlist • 42 songs' }] },
                                      navigationEndpoint: { browseEndpoint: { browseId: 'VLLM' } },
                                    },
                                  },
                                ],
                              },
                            },
                          ],
                        },
                      },
                    },
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/youtubei/v1/browse') && body.browseId === 'VLPLroad123') {
        return new Response(
          JSON.stringify({
            contents: {
              twoColumnBrowseResultsRenderer: {
                secondaryContents: {
                  sectionListRenderer: {
                    contents: [
                      {
                        musicPlaylistShelfRenderer: {
                          contents: [
                            {
                              musicResponsiveListItemRenderer: {
                                playlistItemData: { videoId: 'vid-1', playlistSetVideoId: 'set-1' },
                                flexColumns: [
                                  {
                                    musicResponsiveListItemFlexColumnRenderer: {
                                      text: { runs: [{ text: '晴天' }] },
                                    },
                                  },
                                  {
                                    musicResponsiveListItemFlexColumnRenderer: {
                                      text: {
                                        runs: [
                                          {
                                            text: '周杰伦',
                                            navigationEndpoint: {
                                              browseEndpoint: {
                                                browseEndpointContextSupportedConfigs: {
                                                  browseEndpointContextMusicConfig: {
                                                    pageType: 'MUSIC_PAGE_TYPE_ARTIST',
                                                  },
                                                },
                                              },
                                            },
                                          },
                                        ],
                                      },
                                    },
                                  },
                                  {
                                    musicResponsiveListItemFlexColumnRenderer: {
                                      text: {
                                        runs: [
                                          {
                                            text: '叶惠美',
                                            navigationEndpoint: {
                                              browseEndpoint: {
                                                browseEndpointContextSupportedConfigs: {
                                                  browseEndpointContextMusicConfig: {
                                                    pageType: 'MUSIC_PAGE_TYPE_ALBUM',
                                                  },
                                                },
                                              },
                                            },
                                          },
                                        ],
                                      },
                                    },
                                  },
                                ],
                                fixedColumns: [
                                  {
                                    musicResponsiveListItemFixedColumnRenderer: {
                                      text: { runs: [{ text: '4:29' }] },
                                    },
                                  },
                                ],
                              },
                            },
                            {
                              continuationItemRenderer: {
                                continuationEndpoint: {
                                  continuationCommand: { token: 'cont-page-2' },
                                },
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/youtubei/v1/browse') && body.continuation === 'cont-page-2') {
        return new Response(
          JSON.stringify({
            onResponseReceivedActions: [
              {
                appendContinuationItemsAction: {
                  continuationItems: [
                    {
                      musicResponsiveListItemRenderer: {
                        playlistItemData: { videoId: 'vid-2', playlistSetVideoId: 'set-2' },
                        flexColumns: [
                          {
                            musicResponsiveListItemFlexColumnRenderer: {
                              text: { runs: [{ text: '七里香' }] },
                            },
                          },
                          {
                            musicResponsiveListItemFlexColumnRenderer: {
                              text: { runs: [{ text: '周杰伦' }] },
                            },
                          },
                        ],
                        fixedColumns: [
                          {
                            musicResponsiveListItemFixedColumnRenderer: {
                              text: { runs: [{ text: '4:59' }] },
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/youtubei/v1/search')) {
        return new Response(
          JSON.stringify({
            contents: {
              tabbedSearchResultsRenderer: {
                tabs: [
                  {
                    tabRenderer: {
                      content: {
                        sectionListRenderer: {
                          contents: [
                            {
                              musicShelfRenderer: {
                                contents: [
                                  {
                                    musicResponsiveListItemRenderer: {
                                      flexColumns: [
                                        {
                                          musicResponsiveListItemFlexColumnRenderer: {
                                            text: {
                                              runs: [
                                                {
                                                  text: '稻香',
                                                  navigationEndpoint: { watchEndpoint: { videoId: 'vid-daoxiang' } },
                                                },
                                              ],
                                            },
                                          },
                                        },
                                        {
                                          musicResponsiveListItemFlexColumnRenderer: {
                                            text: {
                                              runs: [
                                                {
                                                  text: '周杰伦',
                                                  navigationEndpoint: {
                                                    browseEndpoint: {
                                                      browseEndpointContextSupportedConfigs: {
                                                        browseEndpointContextMusicConfig: {
                                                          pageType: 'MUSIC_PAGE_TYPE_ARTIST',
                                                        },
                                                      },
                                                    },
                                                  },
                                                },
                                                { text: ' • ' },
                                                {
                                                  text: '魔杰座',
                                                  navigationEndpoint: {
                                                    browseEndpoint: {
                                                      browseEndpointContextSupportedConfigs: {
                                                        browseEndpointContextMusicConfig: {
                                                          pageType: 'MUSIC_PAGE_TYPE_ALBUM',
                                                        },
                                                      },
                                                    },
                                                  },
                                                },
                                                { text: ' • ' },
                                                { text: '3:43' },
                                              ],
                                            },
                                          },
                                        },
                                      ],
                                    },
                                  },
                                ],
                              },
                            },
                          ],
                        },
                      },
                    },
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/youtubei/v1/like/like') || url.includes('/youtubei/v1/like/removelike')) {
        return new Response(JSON.stringify({ actions: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/youtubei/v1/playlist/create')) {
        return new Response(JSON.stringify({ playlistId: 'PLnewcreated999' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      const health = await adapter.checkAuthHealth(account);
      expect(health.status).toBe('ACTIVE');
      expect(health.message).toContain('Music Tester');
      expect(recordedCalls[0]?.authHeader).toMatch(
        /^SAPISIDHASH \d+_[0-9a-f]{40}(?: SAPISID[13]PHASH \d+_[0-9a-f]{40})*$/,
      );

      const playlists = await adapter.listUserPlaylists(account);
      expect(playlists).toHaveLength(2);
      expect(playlists[0]?.id).toBe('LM'); // Liked Music sorted first
      expect(playlists[1]?.id).toBe('PLroad123');
      expect(playlists[1]?.trackCount).toBe(12);

      const tracks = await adapter.getPlaylistTracks(account, 'https://music.youtube.com/playlist?list=PLroad123');
      expect(tracks).toHaveLength(2);
      expect(tracks[0]?.trackId).toBe('vid-1');
      expect(tracks[0]?.artists).toEqual(['周杰伦']);
      expect(tracks[0]?.album).toBe('叶惠美');
      expect(tracks[0]?.durationMs).toBe(269000);
      expect(tracks[1]?.trackId).toBe('vid-2');

      const searchResults = await adapter.searchTracks(account, { title: '稻香', artists: ['周杰伦'] });
      expect(searchResults).toHaveLength(1);
      expect(searchResults[0]?.trackId).toBe('vid-daoxiang');
      expect(searchResults[0]?.durationMs).toBe(223000);

      await adapter.addTracks(account, 'PLroad123', ['vid-daoxiang']);
      await adapter.addTracks(account, 'LM', ['vid-daoxiang']);
      await adapter.removeTracks(account, 'PLroad123', ['vid-1']);
      await adapter.removeTracks(account, 'LM', ['vid-daoxiang']);
      const created = await adapter.createPlaylist(account, { name: 'Synced YTM', isPublic: false });
      expect(created.id).toBe('PLnewcreated999');

      const removeCall = recordedCalls.find(
        (c) =>
          c.url.includes('/browse/edit_playlist') &&
          Array.isArray(c.body.actions) &&
          (c.body.actions[0] as { action?: string })?.action === 'ACTION_REMOVE_VIDEO',
      );
      expect(removeCall).toBeDefined();
      expect((removeCall?.body.actions as Array<{ setVideoId?: string }>)[0]?.setVideoId).toBe('set-1');
    } finally {
      globalThis.fetch = origFetch;
    }

    // 3. End-to-end Fastify route /api/accounts/youtubemusic + self-sync guard + sync
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-ytm-'));
    tempDirs.push(tmpDir);
    const fakeYtm = new FakeAdapter(
      'youtube_music',
      {
        PLytm001: [
          {
            platform: 'youtube_music',
            trackId: 'ytm-qingtian',
            title: '晴天',
            artists: ['周杰伦'],
            durationMs: 269000,
          },
        ],
      },
      [],
    );
    const fakeSpotify = new FakeAdapter(
      'spotify',
      { 'sp-ytm': [] },
      [
        {
          platform: 'spotify',
          trackId: 'sp-qingtian',
          title: '晴天',
          artists: ['Jay Chou'],
          durationMs: 269000,
        },
      ],
    );

    const { app } = await buildServer({
      dataDir: tmpDir,
      adapters: new AdapterRegistry({ youtube_music: fakeYtm, spotify: fakeSpotify }),
      enableScheduler: false,
    });
    try {
      const ytmAccRes = await app.inject({
        method: 'POST',
        url: '/api/accounts/youtubemusic',
        payload: { displayName: '我的 YouTube Music', mode: 'public_only', region: 'US' },
      });
      expect(ytmAccRes.statusCode).toBe(201);
      const ytmAcc = ytmAccRes.json() as { id: string; platform: string; healthStatus: string };
      expect(ytmAcc.platform).toBe('youtube_music');
      expect(ytmAcc.healthStatus).toBe('ACTIVE');

      // Self-sync guard must recognize URL vs VL-prefixed ID as the same YouTube Music playlist
      const selfSyncRes = await app.inject({
        method: 'POST',
        url: '/api/rules',
        payload: {
          name: 'Self Sync YTM',
          sourceAccountId: ytmAcc.id,
          sourcePlaylistId: 'https://music.youtube.com/playlist?list=PLytm001',
          targetAccountId: ytmAcc.id,
          targetPlaylistId: 'VLPLytm001',
        },
      });
      expect(selfSyncRes.statusCode).toBe(400);

      const spAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/spotify',
          payload: { displayName: 'Spotify', clientId: 'client-id-123456' },
        })
      ).json() as { account: { id: string } };

      const rule = (
        await app.inject({
          method: 'POST',
          url: '/api/rules',
          payload: {
            name: 'YTM -> Spotify',
            sourceAccountId: ytmAcc.id,
            sourcePlaylistId: 'PLytm001',
            targetAccountId: spAcc.account.id,
            targetPlaylistId: 'sp-ytm',
          },
        })
      ).json() as { id: string };

      const syncRun = (
        await app.inject({ method: 'POST', url: `/api/rules/${rule.id}/sync`, payload: { force: true } })
      ).json() as { status: string; addedCount: number };
      expect(syncRun.status).toBe('SUCCESS');
      expect(syncRun.addedCount).toBe(1);
      expect(fakeSpotify.addedLog[0]?.trackIds).toEqual(['sp-qingtian']);
    } finally {
      await app.close();
    }
  });

  it('exports safe & full backups and restores cleanly into a fresh instance with a different master.key', async () => {
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-bk-src-'));
    const dstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-bk-dst-'));
    tempDirs.push(srcDir, dstDir);

    const fakeQQ = new FakeAdapter(
      'qqmusic',
      {
        '1001': [
          {
            platform: 'qqmusic',
            trackId: 'qq-b1',
            title: '晴天',
            artists: ['周杰伦'],
            durationMs: 269000,
          },
        ],
      },
      [],
    );
    const fakeSpotify = new FakeAdapter(
      'spotify',
      { 'sp-b1': [] },
      [
        {
          platform: 'spotify',
          trackId: 'sp-qingtian',
          title: '晴天',
          artists: ['Jay Chou'],
          durationMs: 269000,
        },
      ],
    );

    const { app: srcApp } = await buildServer({
      dataDir: srcDir,
      adapters: new AdapterRegistry({ qqmusic: fakeQQ, spotify: fakeSpotify }),
      enableScheduler: false,
    });

    let safeBackup: Record<string, unknown>;
    let fullBackup: Record<string, unknown>;
    try {
      const qqAcc = (
        await srcApp.inject({
          method: 'POST',
          url: '/api/accounts/qqmusic',
          payload: { displayName: '源 QQ', mode: 'cookie', cookie: 'uin=o12345; qm_keyst=secret_tok' },
        })
      ).json() as { id: string };

      const spAcc = (
        await srcApp.inject({
          method: 'POST',
          url: '/api/accounts/spotify',
          payload: { displayName: '目标 Spotify', clientId: 'client-id-123456' },
        })
      ).json() as { account: { id: string } };

      const rule = (
        await srcApp.inject({
          method: 'POST',
          url: '/api/rules',
          payload: {
            name: 'Backup Test Rule',
            sourceAccountId: qqAcc.id,
            sourcePlaylistId: '1001',
            targetAccountId: spAcc.account.id,
            targetPlaylistId: 'sp-b1',
            syncMode: 'MIRROR',
          },
        })
      ).json() as { id: string };

      await srcApp.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/sync`,
        payload: { force: true },
      });

      await srcApp.inject({
        method: 'PUT',
        url: '/api/settings/ai',
        payload: {
          mode: 'openai_compatible',
          baseUrl: 'https://api.example.com/v1',
          model: 'gpt-test',
          apiKey: 'sk-secret-key-999',
        },
      });

      // 1. Safe export strips secrets (cookie & apiKey)
      const safeRes = await srcApp.inject({
        method: 'GET',
        url: '/api/backup/export?includeCredentials=false',
      });
      expect(safeRes.statusCode).toBe(200);
      safeBackup = safeRes.json() as Record<string, unknown>;
      expect(JSON.stringify(safeBackup)).not.toContain('secret_tok');
      expect(JSON.stringify(safeBackup)).not.toContain('sk-secret-key-999');

      // 2. Full export includes decrypted credentials & mappings/snapshots
      const fullRes = await srcApp.inject({
        method: 'GET',
        url: '/api/backup/export?includeCredentials=true&includeHistory=true',
      });
      expect(fullRes.statusCode).toBe(200);
      fullBackup = fullRes.json() as Record<string, unknown>;
      expect(JSON.stringify(fullBackup)).toContain('secret_tok');
      expect(JSON.stringify(fullBackup)).toContain('sk-secret-key-999');
    } finally {
      await srcApp.close();
    }

    // 3. Import full backup into a completely separate instance (fresh DB + fresh master.key)
    const { app: dstApp } = await buildServer({
      dataDir: dstDir,
      adapters: new AdapterRegistry({ qqmusic: fakeQQ, spotify: fakeSpotify }),
      enableScheduler: false,
    });
    try {
      const importFull = await dstApp.inject({
        method: 'POST',
        url: '/api/backup/import',
        payload: { mode: 'replace', backup: fullBackup },
      });
      expect(importFull.statusCode).toBe(200);
      const resJson = importFull.json() as {
        imported: { accounts: number; rules: number; mappings: number; snapshots: number; runs: number };
        credentialsRestored: number;
      };
      expect(resJson.imported.accounts).toBe(2);
      expect(resJson.imported.rules).toBe(1);
      expect(resJson.imported.mappings).toBe(1);
      expect(resJson.imported.snapshots).toBe(2);
      expect(resJson.imported.runs).toBe(1);
      expect(resJson.credentialsRestored).toBe(2);

      // Verify restored AI settings kept the secret apiKey (re-encrypted with dst master.key)
      const aiRes = (await dstApp.inject({ method: 'GET', url: '/api/settings/ai' })).json() as {
        mode: string;
        hasApiKey: boolean;
      };
      expect(aiRes.mode).toBe('openai_compatible');
      expect(aiRes.hasApiKey).toBe(true);

      // 4. Merging a redacted (safe) backup over existing accounts must NOT wipe local credentials
      const importMergeSafe = await dstApp.inject({
        method: 'POST',
        url: '/api/backup/import',
        payload: { mode: 'merge', backup: safeBackup },
      });
      expect(importMergeSafe.statusCode).toBe(200);
      const mergeJson = importMergeSafe.json() as { accountsNeedingReauth: number };
      expect(mergeJson.accountsNeedingReauth).toBe(0);
    } finally {
      await dstApp.close();
    }
  });

  it('enforces password authentication, HttpOnly signed cookies, brute-force rate limit, logout-all, and TUNESYNC_PASSWORD env mode', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-auth-'));
    tempDirs.push(tmpDir);

    const { app } = await buildServer({
      dataDir: tmpDir,
      enableScheduler: false,
      envPassword: '',
    });
    try {
      // 1. Unlocked by default for local-first UX
      const initStatus = (await app.inject({ method: 'GET', url: '/api/auth/status' })).json() as {
        enabled: boolean;
        authenticated: boolean;
      };
      expect(initStatus.enabled).toBe(false);
      expect(initStatus.authenticated).toBe(true);
      expect((await app.inject({ method: 'GET', url: '/api/accounts' })).statusCode).toBe(200);

      // 2. Enable password protection -> receives HttpOnly session cookie
      const enableRes = await app.inject({
        method: 'POST',
        url: '/api/auth/configure',
        payload: { action: 'enable', newPassword: 'MyStrongPassword!2026' },
      });
      expect(enableRes.statusCode).toBe(200);
      const firstSetCookie = String(enableRes.headers['set-cookie'] ?? '');
      expect(firstSetCookie).toContain('tunesync_session=');
      expect(firstSetCookie).toContain('HttpOnly');
      const cookie1 = firstSetCookie.split(';')[0]!;

      // 3. Unauthenticated API calls are blocked (401), while /api/health & /api/auth/status stay public
      const blockedAcc = await app.inject({ method: 'GET', url: '/api/accounts' });
      expect(blockedAcc.statusCode).toBe(401);
      expect((blockedAcc.json() as { code?: string }).code).toBe('AUTH_REQUIRED');
      expect((await app.inject({ method: 'GET', url: '/api/backup/export' })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);

      // Valid session cookie passes
      expect(
        (await app.inject({ method: 'GET', url: '/api/accounts', headers: { cookie: cookie1 } }))
          .statusCode,
      ).toBe(200);

      // 4. Brute-force protection: 8 wrong passwords from one IP triggers HTTP 429
      for (let i = 0; i < 7; i++) {
        const bad = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'x-forwarded-for': '203.0.113.42' },
          payload: { password: 'wrong-password' },
        });
        expect(bad.statusCode).toBe(401);
      }
      const locked = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-forwarded-for': '203.0.113.42' },
        payload: { password: 'wrong-password' },
      });
      expect(locked.statusCode).toBe(429);

      // 5. Another IP logs in with correct password and HTTPS forwarded proto -> Secure cookie
      const loginOk = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-forwarded-for': '198.51.100.7', 'x-forwarded-proto': 'https' },
        payload: { password: 'MyStrongPassword!2026', rememberMe: true },
      });
      expect(loginOk.statusCode).toBe(200);
      const loginSetCookie = String(loginOk.headers['set-cookie'] ?? '');
      expect(loginSetCookie).toContain('Secure');
      const cookie2 = loginSetCookie.split(';')[0]!;

      // 6. Change password invalidates old cookies and returns a new valid cookie
      const changeRes = await app.inject({
        method: 'POST',
        url: '/api/auth/configure',
        headers: { cookie: cookie2 },
        payload: {
          action: 'change',
          currentPassword: 'MyStrongPassword!2026',
          newPassword: 'UpdatedPassword#99',
        },
      });
      expect(changeRes.statusCode).toBe(200);
      const cookie3 = String(changeRes.headers['set-cookie'] ?? '').split(';')[0]!;
      expect(
        (await app.inject({ method: 'GET', url: '/api/accounts', headers: { cookie: cookie1 } }))
          .statusCode,
      ).toBe(401);
      expect(
        (await app.inject({ method: 'GET', url: '/api/accounts', headers: { cookie: cookie3 } }))
          .statusCode,
      ).toBe(200);

      // 7. Logout all devices invalidates cookie3 immediately
      const logoutAllRes = await app.inject({
        method: 'POST',
        url: '/api/auth/logout-all',
        headers: { cookie: cookie3 },
      });
      expect(logoutAllRes.statusCode).toBe(200);
      expect(
        (await app.inject({ method: 'GET', url: '/api/accounts', headers: { cookie: cookie3 } }))
          .statusCode,
      ).toBe(401);

      // 8. Login again with updated password and disable protection
      const relogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-forwarded-for': '198.51.100.8' },
        payload: { password: 'UpdatedPassword#99' },
      });
      expect(relogin.statusCode).toBe(200);
      const cookie4 = String(relogin.headers['set-cookie'] ?? '').split(';')[0]!;

      const disableRes = await app.inject({
        method: 'POST',
        url: '/api/auth/configure',
        headers: { cookie: cookie4 },
        payload: { action: 'disable', currentPassword: 'UpdatedPassword#99' },
      });
      expect(disableRes.statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: '/api/accounts' })).statusCode).toBe(200);
    } finally {
      await app.close();
    }

    // 9. TUNESYNC_PASSWORD env mode locks down from boot and forbids UI disable
    const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-auth-env-'));
    tempDirs.push(envDir);
    const { app: envApp } = await buildServer({
      dataDir: envDir,
      enableScheduler: false,
      envPassword: 'CloudEnvSecret!42',
    });
    try {
      const st = (await envApp.inject({ method: 'GET', url: '/api/auth/status' })).json() as {
        enabled: boolean;
        authenticated: boolean;
        managedByEnv: boolean;
      };
      expect(st.enabled).toBe(true);
      expect(st.authenticated).toBe(false);
      expect(st.managedByEnv).toBe(true);
      expect((await envApp.inject({ method: 'GET', url: '/api/accounts' })).statusCode).toBe(401);

      const envLogin = await envApp.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'CloudEnvSecret!42' },
      });
      expect(envLogin.statusCode).toBe(200);
      const envCookie = String(envLogin.headers['set-cookie'] ?? '').split(';')[0]!;
      expect(
        (await envApp.inject({ method: 'GET', url: '/api/accounts', headers: { cookie: envCookie } }))
          .statusCode,
      ).toBe(200);

      const cannotDisable = await envApp.inject({
        method: 'POST',
        url: '/api/auth/configure',
        headers: { cookie: envCookie },
        payload: { action: 'disable', currentPassword: 'CloudEnvSecret!42' },
      });
      expect(cannotDisable.statusCode).toBe(400);
    } finally {
      await envApp.close();
    }
  });

  it('updates account credentials and displayName in-place via PATCH /api/accounts/:id without breaking rules or mappings', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-patch-acc-'));
    tempDirs.push(tmpDir);

    const fakeQQ = new FakeAdapter(
      'qqmusic',
      {
        '888': [
          {
            platform: 'qqmusic',
            trackId: 'qq-p1',
            title: '晴天',
            artists: ['周杰伦'],
            durationMs: 269000,
          },
        ],
      },
      [],
    );
    const fakeSpotify = new FakeAdapter(
      'spotify',
      { 'sp-p1': [] },
      [
        {
          platform: 'spotify',
          trackId: 'sp-qingtian',
          title: '晴天',
          artists: ['Jay Chou'],
          durationMs: 269000,
        },
      ],
    );
    const fakeYtm = new FakeAdapter('youtube_music', {}, []);

    const { app, syncService } = await buildServer({
      dataDir: tmpDir,
      adapters: new AdapterRegistry({
        qqmusic: fakeQQ,
        spotify: fakeSpotify,
        youtube_music: fakeYtm,
      }),
      enableScheduler: false,
      envPassword: '',
    });

    try {
      // 1. Create public_only QQ account + rule + synced mapping
      const qqAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/qqmusic',
          payload: { displayName: '旧 QQ 名称', mode: 'public_only' },
        })
      ).json() as { id: string };

      const spAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/spotify',
          payload: { displayName: 'Spotify', clientId: 'client-id-123456' },
        })
      ).json() as { account: { id: string } };

      const rule = (
        await app.inject({
          method: 'POST',
          url: '/api/rules',
          payload: {
            name: 'Patch Account Rule',
            sourceAccountId: qqAcc.id,
            sourcePlaylistId: '888',
            targetAccountId: spAcc.account.id,
            targetPlaylistId: 'sp-p1',
          },
        })
      ).json() as { id: string };

      await app.inject({
        method: 'POST',
        url: `/api/rules/${rule.id}/sync`,
        payload: { force: true },
      });

      // 2. Upgrade QQ account in-place from public_only -> cookie + rename
      const patchRes = await app.inject({
        method: 'PATCH',
        url: `/api/accounts/${qqAcc.id}`,
        payload: {
          displayName: '新 QQ 主账号',
          mode: 'cookie',
          cookie: 'uin=o987654; qm_keyst=Q_H_L_fresh_token',
        },
      });
      expect(patchRes.statusCode).toBe(200);
      const patched = patchRes.json() as { displayName: string; authMode: string; healthStatus: string };
      expect(patched.displayName).toBe('新 QQ 主账号');
      expect(patched.authMode).toBe('cookie');
      expect(patched.healthStatus).toBe('ACTIVE');

      // 3. Rename again without sending cookie -> must preserve existing cookie!
      const renameOnlyRes = await app.inject({
        method: 'PATCH',
        url: `/api/accounts/${qqAcc.id}`,
        payload: { displayName: '新 QQ 主账号 v2' },
      });
      expect(renameOnlyRes.statusCode).toBe(200);
      const reloadedCtx = syncService.loadAccountContext(qqAcc.id);
      expect((reloadedCtx.credentials as { cookie?: string }).cookie).toContain('Q_H_L_fresh_token');

      // 4. Existing rule & mapping must remain 100% intact
      const rulesAfter = (await app.inject({ method: 'GET', url: '/api/rules' })).json() as Array<{
        id: string;
        syncedCount?: number;
      }>;
      expect(rulesAfter.find((r) => r.id === rule.id)?.syncedCount).toBe(1);

      // 5. YouTube Music in-place cURL update extracts SAPISID & updates region
      const ytmAcc = (
        await app.inject({
          method: 'POST',
          url: '/api/accounts/youtubemusic',
          payload: { displayName: 'YTM', mode: 'public_only', region: 'US' },
        })
      ).json() as { id: string };

      const ytmPatch = await app.inject({
        method: 'PATCH',
        url: `/api/accounts/${ytmAcc.id}`,
        payload: {
          mode: 'cookie',
          region: 'HK',
          cookieOrCurl: `curl 'https://music.youtube.com/youtubei/v1/browse' -H 'cookie: SAPISID=fresh_ytm_sap; SID=abc' -H 'x-goog-authuser: 2'`,
        },
      });
      expect(ytmPatch.statusCode).toBe(200);
      const ytmPatched = ytmPatch.json() as { authMode: string; storefront: string };
      expect(ytmPatched.authMode).toBe('cookie');
      const ytmCtx = syncService.loadAccountContext(ytmAcc.id);
      expect((ytmCtx.credentials as { region?: string }).region).toBe('HK');
      expect((ytmCtx.credentials as { authUser?: string }).authUser).toBe('2');
    } finally {
      await app.close();
    }
  });
});
