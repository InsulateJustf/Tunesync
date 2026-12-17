import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { createDb, type DbContext } from './db/index.js';
import { AdapterRegistry } from './adapters/index.js';
import { AuthManager } from './core/auth.js';
import { AiCuratorService } from './core/ai-curator.js';
import { AutoBackupService } from './core/auto-backup.js';
import { DailyDiscoveryService } from './core/daily-discovery.js';
import { DeadTrackMonitorService } from './core/dead-track-monitor.js';
import { LocalMusicFolderService } from './core/local-folder.js';
import { LocalFolderDedupService } from './core/local-folder-dedup.js';
import { LocalFileOpsService, type LocalFileSystemAdapter } from './core/local-file-ops.js';
import { LocalFolderOrganizeService } from './core/local-folder-organize.js';
import { MCP_TOOL_COUNT } from './core/mcp-server.js';
import { McpSettingsManager } from './core/mcp-settings.js';
import { PlaylistPolishService } from './core/playlist-polish.js';
import { PlaylistTransferService } from './core/playlist-transfer.js';
import { ReleaseRadarService } from './core/release-radar.js';
import { SmartPlaylistService } from './core/smart-playlists.js';
import { SyncService } from './core/sync-engine.js';
import { SyncScheduler } from './core/scheduler.js';
import { getAppVersion } from './core/version.js';
import { registerAccountRoutes } from './routes/accounts.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDailyDiscoveryRoutes } from './routes/daily-discovery.js';
import { registerDeadTrackRoutes } from './routes/dead-tracks.js';
import { registerPlaylistPolishRoutes } from './routes/playlist-polish.js';
import { registerReleaseRadarRoutes } from './routes/release-radar.js';
import { registerRuleRoutes } from './routes/rules.js';
import { registerReviewRoutes } from './routes/reviews.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerEventRoutes } from './routes/events.js';
import { registerInsightsRoutes } from './routes/insights.js';
import { registerJobRoutes } from './routes/jobs.js';
import { registerLibraryRoutes } from './routes/library.js';
import { registerLocalFolderRoutes } from './routes/local-folders.js';
import { registerVideoLibraryRoutes } from './routes/video-library.js';
import { registerMcpAndSystemRoutes } from './routes/mcp.js';
import { registerSmartPlaylistRoutes } from './routes/smart-playlists.js';
import { registerTransferRoutes } from './routes/transfer.js';
import { registerUserRoutes } from './routes/users.js';
import { DEFAULT_ADMIN_USER, runWithUserContext } from './core/user-context.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const LOCAL_FOLDER_ENTRIES_PATH = /^\/api\/local-folders\/[^/]+\/entries(?:\/(?:identify-release|organize-selection))?$/;

const PUBLIC_API_PATHS = new Set([
  '/api/health',
  '/api/system/version',
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/spotify/callback',
  '/api/auth/tidal/callback',
  '/api/auth/youtube/callback',
]);

export interface ServerOptions {
  dataDir?: string;
  dbFileName?: string;
  adapters?: AdapterRegistry;
  enableScheduler?: boolean;
  spotifyRedirectUri?: string;
  logger?: boolean;
  envPassword?: string;
  envMcpToken?: string;
  envMcpEnabled?: boolean;
  envMcpReadOnly?: boolean;
  fileSystem?: Partial<LocalFileSystemAdapter>;
}

export interface ServerBundle {
  app: FastifyInstance;
  ctx: DbContext;
  authManager: AuthManager;
  mcpSettings: McpSettingsManager;
  syncService: SyncService;
  scheduler: SyncScheduler;
  autoBackupService: AutoBackupService;
  deadTrackMonitor: DeadTrackMonitorService;
  playlistPolishService: PlaylistPolishService;
  playlistTransferService: PlaylistTransferService;
  smartPlaylistService: SmartPlaylistService;
  localFolderService: LocalMusicFolderService;
  localFolderDedupService: LocalFolderDedupService;
  localFolderOrganizeService: LocalFolderOrganizeService;
  localFileOpsService: LocalFileOpsService;
  dailyDiscoveryService: DailyDiscoveryService;
  aiCuratorService: AiCuratorService;
  releaseRadarService: ReleaseRadarService;
}

export async function buildServer(options: ServerOptions = {}): Promise<ServerBundle> {
  const dataDir =
    options.dataDir ??
    process.env.DATA_DIR ??
    path.resolve(__dirname, '../../../data');
  const ctx = createDb(dataDir, options.dbFileName ?? 'tunesync.db');
  const adapters = options.adapters ?? new AdapterRegistry();
  const authManager = new AuthManager(ctx, options.envPassword);
  const mcpSettings = new McpSettingsManager(ctx, MCP_TOOL_COUNT, {
    envToken: options.envMcpToken,
    envEnabled: options.envMcpEnabled,
    envReadOnly: options.envMcpReadOnly,
  });
  const internalMcpSecret = crypto.randomBytes(32).toString('hex');
  const internalMcpSecretBuf = Buffer.from(internalMcpSecret, 'utf8');
  const syncService = new SyncService(ctx, adapters);
  const autoBackupService = new AutoBackupService(ctx, syncService);
  const playlistPolishService = new PlaylistPolishService(ctx, adapters, syncService);
  const deadTrackMonitor = new DeadTrackMonitorService(
    ctx,
    adapters,
    syncService,
    playlistPolishService,
  );
  const playlistTransferService = new PlaylistTransferService(ctx, adapters, syncService);
  const localFolderService = new LocalMusicFolderService(ctx, adapters, syncService);
  const localFolderDedupService = new LocalFolderDedupService(ctx, localFolderService);
  const localFileOpsService = new LocalFileOpsService(ctx, localFolderService, options.fileSystem);
  const localFolderOrganizeService = new LocalFolderOrganizeService(localFolderService, localFileOpsService);
  await localFileOpsService.reconcileInterruptedBatches();
  const smartPlaylistService = new SmartPlaylistService(
    ctx,
    adapters,
    syncService,
    playlistTransferService,
  );
  const dailyDiscoveryService = new DailyDiscoveryService(ctx, adapters, syncService);
  const aiCuratorService = new AiCuratorService(
    ctx,
    adapters,
    syncService,
    dailyDiscoveryService,
  );
  const releaseRadarService = new ReleaseRadarService(
    ctx,
    adapters,
    syncService,
    dailyDiscoveryService,
  );
  const scheduler = new SyncScheduler(
    ctx,
    syncService,
    autoBackupService,
    deadTrackMonitor,
    smartPlaylistService,
    dailyDiscoveryService,
    releaseRadarService,
  );

  const port = Number(process.env.PORT ?? 3000);
  const defaultRedirectUri =
    options.spotifyRedirectUri ??
    process.env.SPOTIFY_REDIRECT_URI ??
    `http://127.0.0.1:${port}/api/auth/spotify/callback`;

  const app = Fastify({
    logger: options.logger ?? false,
    requestTimeout: 0,
    keepAliveTimeout: 65_000,
  });
  app.server.headersTimeout = 66_000;

  app.addHook('onRequest', (req, reply, done) => {
    const pathname = req.url.split('?')[0] ?? req.url;
    if (
      req.method === 'OPTIONS' &&
      LOCAL_FOLDER_ENTRIES_PATH.test(pathname) &&
      authManager.isMultiUserEnabled()
    ) {
      const authUser = authManager.resolveRequestUser(req.headers.cookie);
      if (authUser && authUser.role !== 'admin') {
        void reply.code(403).send({ error: '仅管理员可执行此操作', code: 'ADMIN_REQUIRED' });
        return;
      }
    }
    done();
  });

  await app.register(cors, { origin: true, credentials: true });

  // Global password protection + multi-user space context gate for all /api/* endpoints
  app.addHook('onRequest', (req, reply, done) => {
    const pathname = req.url.split('?')[0] ?? req.url;
    if (req.method === 'OPTIONS') {
      done();
      return;
    }
    if (!pathname.startsWith('/api/') || PUBLIC_API_PATHS.has(pathname)) {
      done();
      return;
    }
    // Allow authenticated internal in-process calls dispatched by the built-in MCP server
    const internalHeader = req.headers['x-tunesync-mcp-internal'];
    if (typeof internalHeader === 'string') {
      const candidateBuf = Buffer.from(internalHeader, 'utf8');
      if (
        candidateBuf.length === internalMcpSecretBuf.length &&
        crypto.timingSafeEqual(candidateBuf, internalMcpSecretBuf)
      ) {
        runWithUserContext(DEFAULT_ADMIN_USER, () => done());
        return;
      }
    }
    const authUser = authManager.resolveRequestUser(req.headers.cookie);
    if (!authUser) {
      void reply.code(401).send({
        error: '未登录或会话已过期，请先输入访问密码',
        code: 'AUTH_REQUIRED',
      });
      return;
    }

    if (authManager.isMultiUserEnabled() && authUser.role !== 'admin') {
      const isAdminOnly =
        pathname === '/api/users' ||
        pathname.startsWith('/api/users/') ||
        pathname === '/api/auth/multi-user' ||
        pathname === '/api/auth/configure' ||
        pathname === '/api/auth/logout-all' ||
        pathname === '/api/backup' ||
        pathname.startsWith('/api/backup/') ||
        pathname === '/api/mcp' ||
        pathname.startsWith('/api/mcp/') ||
        pathname === '/api/settings/notifications' ||
        pathname.startsWith('/api/settings/notifications/') ||
        pathname === '/api/settings/auto-backup' ||
        pathname.startsWith('/api/settings/auto-backup/') ||
        pathname === '/api/settings/discogs' ||
        pathname.startsWith('/api/settings/discogs/') ||
        pathname === '/api/settings/musicbrainz' ||
        pathname.startsWith('/api/settings/musicbrainz/') ||
        pathname === '/api/settings/scrobble' ||
        pathname.startsWith('/api/settings/scrobble/') ||
        (pathname.startsWith('/api/settings') && req.method !== 'GET') ||
        (pathname === '/api/local-folders/settings' && req.method === 'PUT') ||
        (pathname === '/api/local-folders/priority' && req.method === 'PUT') ||
        (pathname === '/api/local-folders/dedup/quarantine' && req.method === 'POST') ||
        (pathname === '/api/local-folders/organize/execute' && req.method === 'POST') ||
        LOCAL_FOLDER_ENTRIES_PATH.test(pathname) ||
        (pathname.startsWith('/api/local-folders/operations/') && req.method === 'POST' &&
          (pathname.endsWith('/restore') || pathname.endsWith('/purge')));
      if (isAdminOnly) {
        void reply.code(403).send({
          error: '仅管理员可执行此操作',
          code: 'ADMIN_REQUIRED',
        });
        return;
      }
    }

    runWithUserContext(authUser, () => done());
  });

  app.get('/api/health', async () => ({
    status: 'ok',
    name: 'Tunesync',
    version: getAppVersion(),
    timestamp: Date.now(),
  }));

  registerAuthRoutes(app, authManager);
  registerUserRoutes(app, authManager);
  registerMcpAndSystemRoutes(app, mcpSettings, internalMcpSecret);
  registerAccountRoutes(app, ctx, adapters, syncService, defaultRedirectUri);
  registerRuleRoutes(app, ctx, syncService, scheduler);
  registerReviewRoutes(app, ctx, syncService);
  registerSettingsRoutes(app, ctx, syncService, scheduler, autoBackupService);
  registerDeadTrackRoutes(app, deadTrackMonitor, scheduler);
  registerPlaylistPolishRoutes(app, playlistPolishService);
  registerLibraryRoutes(app, ctx, adapters, syncService);
  registerLocalFolderRoutes(app, localFolderService, localFolderDedupService, localFileOpsService, localFolderOrganizeService);
  registerVideoLibraryRoutes(
    app,
    ctx,
    adapters,
    syncService,
    scheduler,
    playlistTransferService,
  );
  registerSmartPlaylistRoutes(app, ctx, adapters, syncService, smartPlaylistService, scheduler);
  registerDailyDiscoveryRoutes(app, dailyDiscoveryService, scheduler, aiCuratorService);
  registerReleaseRadarRoutes(app, releaseRadarService, scheduler);
  registerInsightsRoutes(app, ctx, adapters, syncService, playlistTransferService);
  registerTransferRoutes(app, playlistTransferService);
  registerJobRoutes(app);
  registerEventRoutes(app);

  // Serve built local Web UI when present
  const webDistDir = path.resolve(__dirname, '../../web/dist');
  if (fs.existsSync(webDistDir)) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url === '/mcp' || req.url.startsWith('/mcp?')) {
        return reply.code(404).send({ error: 'Not Found' });
      }
      return reply.sendFile('index.html');
    });
  }

  if (options.enableScheduler !== false) {
    scheduler.startAll();
  }

  app.addHook('onClose', async () => {
    scheduler.stopAll();
    ctx.sqlite.close();
  });

  return {
    app,
    ctx,
    authManager,
    mcpSettings,
    syncService,
    scheduler,
    autoBackupService,
    deadTrackMonitor,
    playlistPolishService,
    playlistTransferService,
    smartPlaylistService,
    localFolderService,
    localFolderDedupService,
    localFolderOrganizeService,
    localFileOpsService,
    dailyDiscoveryService,
    aiCuratorService,
    releaseRadarService,
  };
}
