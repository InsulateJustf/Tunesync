import crypto from 'node:crypto';
import fs, { type BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import {
  LOCAL_FOLDER_DIRECTORY_ENTRIES_PAGE_SIZE,
  LOCAL_FOLDER_ORGANIZE_TRACK_LIMIT,
  LocalFolderDirectoryPathSchema,
  type CanonicalTrack,
  type CreateLocalMusicFolderInput,
  type LocalFolderDirectoryEntriesDto,
  type LocalFolderDirectoryEntriesQuery,
  type LocalFolderDirectoryEntryDto,
  type LocalFolderIdentifyReleaseInput,
  type LocalFolderReleaseGroupDto,
  type LocalFolderReleaseIdentificationDto,
  type LocalFolderReleaseOrganizeSelectionDto,
  type LocalFolderReleaseOrganizeSelectionInput,
  type LocalFolderMatchItemDto,
  type LocalMusicFolderDto,
  type LocalMusicFolderSettingsDto,
  type LocalMusicFolderTracksQuery,
  type LocalMusicFolderTracksResponseDto,
  type LocalMusicScanResultDto,
  type LocalMusicTrackDto,
  type MatchPlaylistToLocalFolderInput,
  type MatchPlaylistToLocalFolderResultDto,
  type ParsedTransferTrack,
} from '@tunesync/shared';
import {
  appSettings,
  decryptJson,
  encryptJson,
  localMusicFolders,
  localMusicTracks,
  type DbContext,
} from '../db/index.js';
import type { AdapterRegistry } from '../adapters/index.js';
import {
  readAudioFileTags,
  readEmbeddedReleaseTags,
  SUPPORTED_AUDIO_EXTENSIONS,
  TAG_SCHEMA_VERSION,
} from './audio-tags.js';
import { classifyTrackByRules } from './classifier/rules.js';
import { lookupMusicBrainzReleases } from './classifier/musicbrainz.js';
import { artistSimilarity, titleSimilarity } from './matcher.js';
import type { SyncService } from './sync-engine.js';

export class LocalFolderError extends Error {
  constructor(
    message: string,
    public readonly statusCode: 400 | 403 | 404 | 409 | 500 = 400,
  ) {
    super(message);
    this.name = 'LocalFolderError';
  }
}

const SKIP_DIR_NAMES = new Set([
  '.git',
  '.Trash',
  '.Trashes',
  '@eaDir',
  '#recycle',
  'node_modules',
  '__MACOSX',
  '$RECYCLE.BIN',
  'System Volume Information',
]);

const DEFAULT_MAX_SCAN_FILES = 25_000;
const QUARANTINE_SETTINGS_KEY = 'local_folder_quarantine_dir';
export const LOCAL_FOLDER_PATH_INVALID = 'Local folder path is invalid';
const LOCAL_FOLDER_ENTRY_FORBIDDEN = 'Local folder entry is not accessible';
const LOCAL_FOLDER_DIRECTORY_NOT_FOUND = 'Local folder directory was not found';
export const LOCAL_FOLDER_DIRECTORY_READ_FAILED = 'Could not read local directory';
export const LOCAL_RELEASE_SELECTION_CHANGED = 'Local release selection changed. Identify the directory again.';
const LOCAL_RELEASE_TRACK_LIMIT_EXCEEDED = `Selected release exceeds the ${LOCAL_FOLDER_ORGANIZE_TRACK_LIMIT.toLocaleString('en-US')} track limit. Choose a smaller directory.`;

function normalizeLocalTagValue(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function compareUtf16CodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function resolvePathWithMissingDescendants(candidate: string): string {
  let existingPath = path.resolve(candidate);
  const missingParts: string[] = [];
  while (true) {
    try {
      fs.lstatSync(existingPath);
      break;
    } catch (err) {
      const code = getErrorCode(err);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw new LocalFolderError(`无法校验目录路径：${candidate}`, 400);
      }
      const parent = path.dirname(existingPath);
      if (parent === existingPath) throw new LocalFolderError(`无法校验目录路径：${candidate}`, 400);
      missingParts.unshift(path.basename(existingPath));
      existingPath = parent;
    }
  }
  let resolved: string;
  try {
    resolved = fs.realpathSync(existingPath);
  } catch {
    throw new LocalFolderError(`无法解析目录路径：${candidate}`, 400);
  }
  for (const part of missingParts) resolved = path.join(resolved, part);
  return path.normalize(resolved);
}

function isWithinPath(parent: string, candidate: string): boolean {
  const resolvedParent = path.resolve(parent);
  const resolvedCandidate = path.resolve(candidate);
  const parentRoot = path.parse(resolvedParent).root;
  const candidateRoot = path.parse(resolvedCandidate).root;
  const rootsMatch = process.platform === 'win32'
    ? parentRoot.toLowerCase() === candidateRoot.toLowerCase()
    : parentRoot === candidateRoot;
  if (!rootsMatch) return false;
  const parentParts = resolvedParent.slice(parentRoot.length).split(path.sep).filter(Boolean);
  const candidateParts = resolvedCandidate.slice(candidateRoot.length).split(path.sep).filter(Boolean);
  return parentParts.length <= candidateParts.length && parentParts.every((part, index) => part === candidateParts[index]);
}

type DirectoryPathLocation = { dev: bigint; ino: bigint; suffix: string };

function getDirectoryPathLocations(candidate: string): DirectoryPathLocation[] {
  const target = path.resolve(candidate);
  const locations: DirectoryPathLocation[] = [];
  let current = target;
  while (true) {
    try {
      const stat = fs.statSync(current, { bigint: true });
      if (stat.isDirectory()) {
        locations.push({ dev: stat.dev, ino: stat.ino, suffix: path.relative(current, target) });
      }
    } catch (err) {
      const code = getErrorCode(err);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return locations;
}

async function getDirectoryPathLocationsAsync(
  candidate: string,
  statReader: (target: string) => Promise<BigIntStats> = (target) => fs.promises.stat(target, { bigint: true }),
): Promise<DirectoryPathLocation[]> {
  const target = path.resolve(candidate);
  const locations: DirectoryPathLocation[] = [];
  let current = target;
  while (true) {
    try {
      const stat = await statReader(current);
      if (stat.isDirectory()) {
        locations.push({ dev: stat.dev, ino: stat.ino, suffix: path.relative(current, target) });
      }
    } catch (err) {
      const code = getErrorCode(err);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return locations;
}

function relativePathWithinLocations(
  parent: DirectoryPathLocation[],
  candidate: DirectoryPathLocation[],
): string | null {
  if (!pathLocationIsWithin(parent, candidate)) return null;
  for (const parentLocation of parent) {
    for (const candidateLocation of candidate) {
      if (parentLocation.dev !== candidateLocation.dev || parentLocation.ino !== candidateLocation.ino) continue;
      const relativePath = path.relative(parentLocation.suffix || '.', candidateLocation.suffix || '.');
      if (
        relativePath && relativePath !== '..' &&
        !relativePath.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativePath)
      ) return relativePath;
    }
  }
  return null;
}

function pathLocationIsWithin(parent: DirectoryPathLocation[], candidate: DirectoryPathLocation[]): boolean {
  return parent.some((parentLocation) =>
    candidate.some((candidateLocation) =>
      parentLocation.dev === candidateLocation.dev &&
      parentLocation.ino === candidateLocation.ino &&
      isWithinPath(parentLocation.suffix, candidateLocation.suffix),
    ),
  );
}

function pathsOverlap(left: string, right: string): boolean {
  if (isWithinPath(left, right) || isWithinPath(right, left)) return true;
  const leftLocations = getDirectoryPathLocations(left);
  const rightLocations = getDirectoryPathLocations(right);
  return pathLocationIsWithin(leftLocations, rightLocations) || pathLocationIsWithin(rightLocations, leftLocations);
}

function getErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

function mapBrowsableFilesystemError(error: unknown): LocalFolderError {
  if (error instanceof LocalFolderError) return error;
  const code = getErrorCode(error);
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new LocalFolderError(LOCAL_FOLDER_DIRECTORY_NOT_FOUND, 404);
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'ELOOP') {
    return new LocalFolderError(LOCAL_FOLDER_ENTRY_FORBIDDEN, 403);
  }
  return new LocalFolderError(LOCAL_FOLDER_DIRECTORY_READ_FAILED, 500);
}

interface BrowsableDirectory {
  absolutePath: string;
  rootPath: string;
  relativePath: string;
  nativeRelativePath: string;
  rootStat: BigIntStats;
  stat: BigIntStats;
}

interface BrowsableDirectoryReader {
  path: string;
  checkPath?: () => void;
}

interface TrackRefreshSource {
  locationPath: string;
  readPath: string;
  fileStat?: BigIntStats;
  beforeRead?: () => void;
}


function sameDirectory(expected: BigIntStats, current: BigIntStats): boolean {
  return current.isDirectory() && current.dev === expected.dev && current.ino === expected.ino;
}

function isSymlinkAtPath(target: string): boolean {
  try {
    return fs.lstatSync(target, { bigint: true }).isSymbolicLink();
  } catch {
    return false;
  }
}

const LINUX_O_PATH = 0o10000000; // Linux O_PATH uses asm-generic UAPI 010000000; Node does not expose it.

async function openLinuxBrowsableDirectory(target: string): Promise<FileHandle> {
  const flags = LINUX_O_PATH | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
  try {
    return await fs.promises.open(target, flags);
  } catch (error) {
    if (getErrorCode(error) === 'ENOTDIR' && isSymlinkAtPath(target)) {
      throw new LocalFolderError(LOCAL_FOLDER_ENTRY_FORBIDDEN, 403);
    }
    throw error;
  }
}

function releaseSelectionError(error: unknown): LocalFolderError {
  const code = getErrorCode(error);
  if (
    code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'ESTALE' ||
    (error instanceof LocalFolderError && (error.statusCode === 403 || error.statusCode === 404))
  ) {
    return new LocalFolderError(LOCAL_RELEASE_SELECTION_CHANGED, 409);
  }
  return mapBrowsableFilesystemError(error);
}

function isValidBrowsableRelativePath(relativePath: string): boolean {
  if (relativePath === '') return true;
  if (path.isAbsolute(relativePath)) return false;
  if (process.platform === 'win32' && (relativePath.includes('\\') || relativePath.includes(':'))) return false;
  return relativePath.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

type LinuxMountEntry = { device: string; root: string; mountPoint: string };
type LinuxMountLocation = { device: string; physicalPath: string };
function decodeMountInfoPath(value: string): string {
  return value.replace(/\\([0-7]{3})/g, (_match, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

async function linuxMountLocations(targets: string[]): Promise<{
  mounts: LinuxMountEntry[];
  locations: LinuxMountLocation[];
}> {
  const contents = await fs.promises.readFile('/proc/self/mountinfo', 'utf8');
  const mounts: LinuxMountEntry[] = contents.split('\n').flatMap((line) => {
    const fields = line.split(' ');
    if (fields.length < 6) return [];
    return [{
      device: fields[2]!,
      root: decodeMountInfoPath(fields[3]!),
      mountPoint: decodeMountInfoPath(fields[4]!),
    }];
  });
  const locations = targets.map((target) => {
    let selected: LinuxMountEntry | undefined;
    for (const mount of mounts) {
      if (
        isWithinPath(mount.mountPoint, target) &&
        (!selected || mount.mountPoint.length > selected.mountPoint.length)
      ) selected = mount;
    }
    if (!selected) throw new Error('Could not resolve Linux mount location');
    const suffix = path.relative(selected.mountPoint, target);
    return {
      device: selected.device,
      physicalPath: path.resolve('/', selected.root, suffix),
    };
  });
  return { mounts, locations };
}

async function isWithinQuarantineDirectory(quarantinePath: string, candidatePath: string): Promise<boolean> {
  const quarantineRealPath = resolvePathWithMissingDescendants(quarantinePath);
  if (isWithinPath(quarantineRealPath, candidatePath)) return true;

  const quarantineLocations = await getDirectoryPathLocationsAsync(quarantineRealPath);
  const candidateLocations = await getDirectoryPathLocationsAsync(candidatePath);
  if (pathLocationIsWithin(quarantineLocations, candidateLocations)) return true;

  if (process.platform !== 'linux') return false;
  const { mounts, locations } = await linuxMountLocations([quarantineRealPath, candidatePath]);
  const [quarantineLocation, candidateLocation] = locations;
  const mountedQuarantineLocations = mounts
    .filter((mount) => isWithinPath(quarantineRealPath, mount.mountPoint))
    .map((mount) => ({ device: mount.device, physicalPath: path.resolve('/', mount.root) }));
  return Boolean(
    quarantineLocation && candidateLocation &&
    quarantineLocation.device === candidateLocation.device &&
    isWithinPath(quarantineLocation.physicalPath, candidateLocation.physicalPath),
  ) || Boolean(
    candidateLocation && mountedQuarantineLocations.some((mount) =>
      mount.device === candidateLocation.device &&
      isWithinPath(mount.physicalPath, candidateLocation.physicalPath),
    ),
  );
}

function getMaxScanFiles(): number {
  const raw = process.env.LOCAL_FOLDER_MAX_SCAN_FILES?.trim();
  if (raw === undefined || !/^\d+$/.test(raw)) return DEFAULT_MAX_SCAN_FILES;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : DEFAULT_MAX_SCAN_FILES;
}

function safeParseArtists(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
    }
  } catch {
    // ignore
  }
  return ['Unknown Artist'];
}

function buildPurchaseLinks(title: string, artists: string[]): {
  bandcamp: string;
  qobuzStore: string;
  discogs: string;
} {
  const primaryArtist = artists[0] ?? '';
  const query = encodeURIComponent([primaryArtist, title].filter(Boolean).join(' ').trim());
  return {
    bandcamp: `https://bandcamp.com/search?q=${query}`,
    qobuzStore: `https://www.qobuz.com/us-en/search?q=${query}`,
    discogs: `https://www.discogs.com/search/?q=${query}&type=release`,
  };
}

function escapeCsvCell(val: string): string {
  if (/[",\r\n]/.test(val)) return `"${val.replace(/"/g, '""')}"`;
  return val;
}

function sanitizeFileName(name: string, ext: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return `${cleaned || 'local-playlist'}.${ext}`;
}

export class LocalMusicFolderService {
  private readonly activeScans = new Set<string>();

  constructor(
    private readonly ctx: DbContext,
    private readonly adapters: AdapterRegistry,
    private readonly syncService: SyncService,
  ) {}

  private toFolderDto(row: typeof localMusicFolders.$inferSelect): LocalMusicFolderDto {
    return {
      id: row.id,
      name: row.name,
      folderPath: row.folderPath,
      priorityOrder: row.priorityOrder,
      trackCount: row.trackCount,
      losslessCount: row.losslessCount,
      totalSizeBytes: row.totalSizeBytes,
      lastScannedAt: row.lastScannedAt ?? null,
      lastScanDurationMs: row.lastScanDurationMs ?? null,
      createdAt: row.createdAt,
    };
  }

  private toTrackDto(
    row: typeof localMusicTracks.$inferSelect,
    folderRootPath: string,
  ): LocalMusicTrackDto {
    return {
      id: row.id,
      folderId: row.folderId,
      relativePath: row.relativePath,
      absolutePath: path.join(folderRootPath, row.relativePath),
      fileName: row.fileName,
      format: row.format,
      lossless: Boolean(row.lossless),
      fileSizeBytes: row.fileSizeBytes,
      title: row.title,
      artists: safeParseArtists(row.artistsJson),
      albumArtist: row.albumArtist ?? null,
      trackNumber: row.trackNumber ?? null,
      discNumber: row.discNumber ?? null,
      hasEmbeddedTags: Boolean(row.hasEmbeddedTags),
      contentSha256: row.contentSha256 ?? null,
      album: row.album ?? null,
      year: row.year ?? null,
      durationMs: row.durationMs ?? null,
      isrc: row.isrc ?? null,
      sampleRateHz: row.sampleRateHz ?? null,
      bitDepth: row.bitDepth ?? null,
      bitrateKbps: row.bitrateKbps ?? null,
      modifiedAtMs: row.modifiedAtMs,
    };
  }

  listFolders(): LocalMusicFolderDto[] {
    const rows = this.ctx.db
      .select()
      .from(localMusicFolders)
      .orderBy(asc(localMusicFolders.priorityOrder), asc(localMusicFolders.createdAt), asc(localMusicFolders.id))
      .all();
    return rows.map((r) => this.toFolderDto(r));
  }

  listTracksForFolders(folderIds: string[]): LocalMusicTrackDto[] {
    const requestedFolderIds = new Set(folderIds);
    const folderPaths = new Map(
      this.ctx.db
        .select({ id: localMusicFolders.id, folderPath: localMusicFolders.folderPath })
        .from(localMusicFolders)
        .all()
        .filter((folder) => requestedFolderIds.has(folder.id))
        .map((folder) => [folder.id, folder.folderPath]),
    );
    if (folderPaths.size !== new Set(folderIds).size) {
      throw new LocalFolderError('所选本地音乐目录不存在', 404);
    }
    const rows = [];
    for (let offset = 0; offset < folderIds.length; offset += 500) {
      const batch = this.ctx.db
        .select()
        .from(localMusicTracks)
        .where(inArray(localMusicTracks.folderId, folderIds.slice(offset, offset + 500)))
        .all();
      for (const row of batch) rows.push(row);
    }
    return rows.flatMap((row) => {
      const folderPath = folderPaths.get(row.folderId);
      return folderPath ? [this.toTrackDto(row, folderPath)] : [];
    });
  }

  async addFolder(
    input: CreateLocalMusicFolderInput,
  ): Promise<{ folder: LocalMusicFolderDto; scanResult?: LocalMusicScanResultDto }> {
    const resolvedPath = path.resolve(input.folderPath.trim());
    if (!fs.existsSync(resolvedPath)) {
      throw new LocalFolderError(`目录不存在：${resolvedPath}`, 400);
    }
    const stat = fs.statSync(resolvedPath);
    if (!stat.isDirectory()) {
      throw new LocalFolderError(`路径不是文件夹：${resolvedPath}`, 400);
    }
    const quarantineDir = this.readQuarantineDir();
    if (
      quarantineDir &&
      pathsOverlap(
        fs.realpathSync(resolvedPath),
        resolvePathWithMissingDescendants(quarantineDir),
      )
    ) {
      throw new LocalFolderError('本地音乐目录不能与隔离目录重叠', 400);
    }

    const existing = this.ctx.db
      .select()
      .from(localMusicFolders)
      .where(eq(localMusicFolders.folderPath, resolvedPath))
      .get();
    if (existing) {
      throw new LocalFolderError('该本地音乐目录已添加，可直接点击重新扫描', 409);
    }

    const id = `lfold_${crypto.randomBytes(6).toString('hex')}`;
    const name = input.name?.trim() || path.basename(resolvedPath) || resolvedPath;
    const maxPriority =
      this.ctx.db
        .select({ priorityOrder: localMusicFolders.priorityOrder })
        .from(localMusicFolders)
        .orderBy(desc(localMusicFolders.priorityOrder))
        .get()?.priorityOrder ?? -1;
    const now = Date.now();

    this.ctx.db
      .insert(localMusicFolders)
      .values({
        id,
        name,
        folderPath: resolvedPath,
        priorityOrder: maxPriority + 1,
        trackCount: 0,
        losslessCount: 0,
        totalSizeBytes: 0,
        lastScannedAt: null,
        lastScanDurationMs: null,
        createdAt: now,
      })
      .run();

    if (input.scanImmediately !== false) {
      const scanResult = await this.scanFolder(id);
      return { folder: scanResult.folder, scanResult };
    }

    const row = this.ctx.db
      .select()
      .from(localMusicFolders)
      .where(eq(localMusicFolders.id, id))
      .get();
    if (!row) throw new LocalFolderError('创建本地音乐目录失败', 500);
    return { folder: this.toFolderDto(row) };
  }

  getFolderSettings(): LocalMusicFolderSettingsDto {
    return { quarantineDir: this.readQuarantineDir() };
  }

  assertPathDoesNotOverlapQuarantine(candidatePath: string): void {
    const quarantinePath = this.readQuarantineDir();
    if (
      quarantinePath &&
      pathsOverlap(
        resolvePathWithMissingDescendants(candidatePath),
        resolvePathWithMissingDescendants(quarantinePath),
      )
    ) {
      throw new LocalFolderError('Target root must not overlap the Quarantine directory', 400);
    }
  }

  getQuarantineDirectoryForOperation(): string {
    const configuredPath = this.readQuarantineDir();
    if (!configuredPath) throw new LocalFolderError('请先配置隔离目录', 400);
    const candidate = path.resolve(configuredPath);
    this.assertQuarantineDoesNotOverlap(candidate);
    try {
      fs.mkdirSync(candidate, { recursive: true });
      const canonicalPath = fs.realpathSync(candidate);
      if (!fs.statSync(canonicalPath).isDirectory()) throw new Error('Not a directory');
      this.assertQuarantineDoesNotOverlap(canonicalPath);
      const probePath = path.join(canonicalPath, `.tunesync-write-test-${crypto.randomBytes(8).toString('hex')}`);
      const fd = fs.openSync(probePath, 'wx', 0o600);
      fs.closeSync(fd);
      fs.unlinkSync(probePath);
      return canonicalPath;
    } catch (err) {
      if (err instanceof LocalFolderError) throw err;
      throw new LocalFolderError(`隔离目录不可写或路径无效：${err instanceof Error ? err.message : String(err)}`, 400);
    }
  }

  setQuarantineDir(inputPath: string): LocalMusicFolderSettingsDto {
    const candidate = path.resolve(inputPath.trim());
    this.assertQuarantineDoesNotOverlap(candidate);
    try {
      fs.mkdirSync(candidate, { recursive: true });
    } catch (err) {
      throw new LocalFolderError(`无法创建隔离目录：${err instanceof Error ? err.message : String(err)}`, 400);
    }

    let canonicalPath: string;
    try {
      canonicalPath = fs.realpathSync(candidate);
      if (!fs.statSync(canonicalPath).isDirectory()) throw new Error('Not a directory');
      this.assertQuarantineDoesNotOverlap(canonicalPath);
      const probePath = path.join(canonicalPath, `.tunesync-write-test-${crypto.randomBytes(8).toString('hex')}`);
      const fd = fs.openSync(probePath, 'wx', 0o600);
      fs.closeSync(fd);
      fs.unlinkSync(probePath);
    } catch (err) {
      if (err instanceof LocalFolderError) throw err;
      throw new LocalFolderError(`隔离目录不可写或路径无效：${err instanceof Error ? err.message : String(err)}`, 400);
    }

    const valueEncrypted = encryptJson({ quarantineDir: canonicalPath }, this.ctx.dataDir);
    const updatedAt = Date.now();
    this.ctx.db
      .insert(appSettings)
      .values({ key: QUARANTINE_SETTINGS_KEY, valueEncrypted, updatedAt })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { valueEncrypted, updatedAt },
      })
      .run();
    return { quarantineDir: canonicalPath };
  }

  reorderFolders(folderIds: string[]): LocalMusicFolderDto[] {
    const currentIds = this.ctx.db
      .select({ id: localMusicFolders.id })
      .from(localMusicFolders)
      .all()
      .map((row) => row.id);
    const requested = new Set(folderIds);
    if (
      requested.size !== folderIds.length ||
      requested.size !== currentIds.length ||
      currentIds.some((id) => !requested.has(id))
    ) {
      throw new LocalFolderError('目录优先级必须包含每个已注册目录且不能重复', 400);
    }
    this.ctx.sqlite.transaction(() => {
      folderIds.forEach((folderId, priorityOrder) => {
        this.ctx.db
          .update(localMusicFolders)
          .set({ priorityOrder })
          .where(eq(localMusicFolders.id, folderId))
          .run();
      });
    })();
    return this.listFolders();
  }

  private readQuarantineDir(): string | null {
    const row = this.ctx.db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, QUARANTINE_SETTINGS_KEY))
      .get();
    if (!row) return null;
    try {
      const value = decryptJson<unknown>(row.valueEncrypted, this.ctx.dataDir);
      if (value && typeof value === 'object' && 'quarantineDir' in value && typeof value.quarantineDir === 'string') {
        return value.quarantineDir;
      }
    } catch {
      throw new LocalFolderError('隔离目录设置无法读取', 500);
    }
    throw new LocalFolderError('隔离目录设置无效', 500);
  }

  private assertQuarantineDoesNotOverlap(quarantinePath: string): void {
    const candidate = resolvePathWithMissingDescendants(quarantinePath);
    const folders = this.ctx.db
      .select({ folderPath: localMusicFolders.folderPath })
      .from(localMusicFolders)
      .all();
    for (const folder of folders) {
      const registeredPath = resolvePathWithMissingDescendants(folder.folderPath);
      if (pathsOverlap(candidate, registeredPath)) {
        throw new LocalFolderError('隔离目录不能与任何已注册本地音乐目录重叠', 400);
      }
    }
  }

  deleteFolder(id: string): boolean {
    if (this.activeScans.has(id)) {
      throw new LocalFolderError('本地音乐目录正在扫描，无法删除', 409);
    }
    const existing = this.ctx.db
      .select({ id: localMusicFolders.id })
      .from(localMusicFolders)
      .where(eq(localMusicFolders.id, id))
      .get();
    if (!existing) return false;
    this.ctx.db.delete(localMusicFolders).where(eq(localMusicFolders.id, id)).run();
    return true;
  }

  async scanFolder(id: string): Promise<LocalMusicScanResultDto> {
    if (this.activeScans.has(id)) {
      throw new LocalFolderError('本地音乐目录正在扫描，请稍后重试', 409);
    }
    this.activeScans.add(id);
    try {
      return await this.scanFolderOnce(id);
    } finally {
      this.activeScans.delete(id);
    }
  }

  private async scanFolderOnce(id: string): Promise<LocalMusicScanResultDto> {
    const folderRow = this.ctx.db
      .select()
      .from(localMusicFolders)
      .where(eq(localMusicFolders.id, id))
      .get();
    if (!folderRow) {
      throw new LocalFolderError('本地音乐目录不存在', 404);
    }
    if (!fs.existsSync(folderRow.folderPath) || !fs.statSync(folderRow.folderPath).isDirectory()) {
      throw new LocalFolderError(`目录不可访问或已被移除：${folderRow.folderPath}`, 400);
    }

    const startMs = Date.now();
    const warnings: string[] = [];
    const maxScanFiles = getMaxScanFiles();

    // Load existing index for fast incremental scanning
    const existingRows = this.ctx.db
      .select()
      .from(localMusicTracks)
      .where(eq(localMusicTracks.folderId, id))
      .all();
    const existingByRel = new Map<string, typeof localMusicTracks.$inferSelect>();
    for (const row of existingRows) existingByRel.set(row.relativePath, row);

    const discoveredRelSet = new Set<string>();
    const visitedRealDirs = new Set<string>();
    const quarantineDir = this.readQuarantineDir();
    const quarantineRealPath = quarantineDir ? resolvePathWithMissingDescendants(quarantineDir) : null;
    const quarantineLocations = quarantineRealPath
      ? await getDirectoryPathLocationsAsync(quarantineRealPath)
      : null;
    const toUpsert: Array<typeof localMusicTracks.$inferInsert> = [];
    let scannedFiles = 0;
    let addedOrUpdated = 0;
    let skippedUnchanged = 0;
    let truncated = false;
    let traversalIncomplete = false;
    let traversalItemsSinceYield = 0;
    const now = Date.now();

    const yieldEveryHundredItems = async () => {
      traversalItemsSinceYield += 1;
      if (traversalItemsSinceYield % 100 === 0) await setImmediate();
    };

    const flushUpserts = async () => {
      if (toUpsert.length === 0) return;
      const batch = toUpsert.splice(0, toUpsert.length);
      this.ctx.sqlite.transaction(() => {
        for (const item of batch) {
          this.ctx.db
            .insert(localMusicTracks)
            .values(item)
            .onConflictDoUpdate({
              target: [localMusicTracks.folderId, localMusicTracks.relativePath],
              set: {
                fileName: item.fileName,
                format: item.format,
                lossless: item.lossless,
                fileSizeBytes: item.fileSizeBytes,
                modifiedAtMs: item.modifiedAtMs,
                title: item.title,
                artistsJson: item.artistsJson,
                album: item.album,
                year: item.year,
                durationMs: item.durationMs,
                isrc: item.isrc,
                contentSha256: item.contentSha256,
                albumArtist: item.albumArtist,
                trackNumber: item.trackNumber,
                discNumber: item.discNumber,
                hasEmbeddedTags: item.hasEmbeddedTags,
                tagSchemaVersion: item.tagSchemaVersion,
                sampleRateHz: item.sampleRateHz,
                bitDepth: item.bitDepth,
                bitrateKbps: item.bitrateKbps,
                updatedAt: item.updatedAt,
              },
            })
            .run();
        }
      })();
      await setImmediate();
    };

    const walk = async (dir: string): Promise<void> => {
      let realDir: string;
      try {
        realDir = await fs.promises.realpath(dir);
      } catch {
        traversalIncomplete = true;
        warnings.push(`跳过无法解析的目录 ${dir}`);
        return;
      }
      let realDirLocations: DirectoryPathLocation[];
      try {
        realDirLocations = await getDirectoryPathLocationsAsync(realDir);
      } catch (err) {
        traversalIncomplete = true;
        warnings.push(`跳过无法校验的目录 ${dir}: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      const directoryIdentity = realDirLocations[0];
      if (!directoryIdentity) {
        traversalIncomplete = true;
        warnings.push(`跳过无法校验的目录 ${dir}`);
        return;
      }
      const directoryKey = `${directoryIdentity.dev}:${directoryIdentity.ino}`;
      if (visitedRealDirs.has(directoryKey)) return;
      if (
        quarantineLocations &&
        (isWithinPath(quarantineRealPath!, realDir) || pathLocationIsWithin(quarantineLocations, realDirLocations))
      ) return;
      visitedRealDirs.add(directoryKey);

      let directory: fs.Dir;
      try {
        directory = await fs.promises.opendir(dir);
      } catch (err) {
        traversalIncomplete = true;
        warnings.push(`跳过无权限目录 ${dir}: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }

      for await (const entry of directory) {
        if (truncated) break;
          if (entry.name.startsWith('.') || SKIP_DIR_NAMES.has(entry.name)) {
            await yieldEveryHundredItems();
            continue;
          }
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            await walk(fullPath);
          } else if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase();
            if (SUPPORTED_AUDIO_EXTENSIONS.has(ext)) {
              let stat: fs.Stats;
              try {
                stat = await fs.promises.stat(fullPath);
              } catch (err) {
                const code = getErrorCode(err);
                if (code !== 'ENOENT' && code !== 'ENOTDIR') traversalIncomplete = true;
                await yieldEveryHundredItems();
                continue;
              }
              if (maxScanFiles > 0 && scannedFiles >= maxScanFiles) {
                truncated = true;
                break;
              }
              const relPath = path.relative(folderRow.folderPath, fullPath);
              const size = stat.size;
              const mtimeMs = stat.mtimeMs;
              discoveredRelSet.add(relPath);
              scannedFiles += 1;
              const previous = existingByRel.get(relPath);
              const previousMtimeMatches = previous && (
                previous.tagSchemaVersion === 0
                  ? Math.round(previous.modifiedAtMs) === Math.round(mtimeMs)
                  : previous.modifiedAtMs === mtimeMs
              );
              if (
                previous &&
                previous.fileSizeBytes === size &&
                previousMtimeMatches &&
                previous.tagSchemaVersion >= TAG_SCHEMA_VERSION
              ) {
                skippedUnchanged += 1;
              } else {
                await yieldEveryHundredItems();
                const tags = readAudioFileTags(fullPath, relPath);
                toUpsert.push({
                  id: previous?.id ?? `ltrk_${crypto.randomBytes(7).toString('hex')}`,
                  folderId: id,
                  relativePath: relPath,
                  fileName: entry.name,
                  format: tags.format,
                  lossless: tags.lossless,
                  fileSizeBytes: size,
                  modifiedAtMs: mtimeMs,
                  title: tags.title,
                  artistsJson: JSON.stringify(tags.artists),
                  album: tags.album,
                  year: tags.year,
                  durationMs: tags.durationMs,
                  isrc: tags.isrc,
                  contentSha256:
                    previous && previous.fileSizeBytes === size && previousMtimeMatches
                      ? previous.contentSha256
                      : null,
                  albumArtist: tags.albumArtist,
                  trackNumber: tags.trackNumber,
                  discNumber: tags.discNumber,
                  hasEmbeddedTags: tags.hasEmbeddedTags,
                  tagSchemaVersion: TAG_SCHEMA_VERSION,
                  sampleRateHz: tags.sampleRateHz,
                  bitDepth: tags.bitDepth,
                  bitrateKbps: tags.bitrateKbps,
                  updatedAt: now,
                });
                addedOrUpdated += 1;
                if (toUpsert.length >= 500) await flushUpserts();
              }
            }
          }
          await yieldEveryHundredItems();
        }
    };

    await walk(folderRow.folderPath);
    await flushUpserts();
    if (truncated) {
      warnings.push(`扫描超过单目录上限 ${maxScanFiles} 首曲目，已截断；未访问曲目索引已保留。`);
    }

    const toRemoveIds = truncated || traversalIncomplete
      ? []
      : existingRows.filter((row) => !discoveredRelSet.has(row.relativePath)).map((row) => row.id);
    for (let offset = 0; offset < toRemoveIds.length; offset += 500) {
      const batch = toRemoveIds.slice(offset, offset + 500);
      this.ctx.sqlite.transaction(() => {
        for (const removedId of batch) {
          this.ctx.db.delete(localMusicTracks).where(eq(localMusicTracks.id, removedId)).run();
        }
      })();
      await setImmediate();
    }


    // Recompute folder totals
    const allNow = this.ctx.db
      .select({
        lossless: localMusicTracks.lossless,
        fileSizeBytes: localMusicTracks.fileSizeBytes,
      })
      .from(localMusicTracks)
      .where(eq(localMusicTracks.folderId, id))
      .all();

    const trackCount = allNow.length;
    const losslessCount = allNow.filter((x) => Boolean(x.lossless)).length;
    const totalSizeBytes = allNow.reduce((acc, x) => acc + (x.fileSizeBytes || 0), 0);
    const durationMs = Math.max(1, Date.now() - startMs);

    this.ctx.db
      .update(localMusicFolders)
      .set({
        trackCount,
        losslessCount,
        totalSizeBytes,
        lastScannedAt: Date.now(),
        lastScanDurationMs: durationMs,
      })
      .where(eq(localMusicFolders.id, id))
      .run();

    const updatedFolderRow = this.ctx.db
      .select()
      .from(localMusicFolders)
      .where(eq(localMusicFolders.id, id))
      .get()!;

    return {
      folder: this.toFolderDto(updatedFolderRow),
      scannedFiles,
      addedOrUpdated,
      skippedUnchanged,
      removedMissing: toRemoveIds.length,
      durationMs,
      truncated,
      maxScanFiles,
      warnings,
    };
  }

  async refreshTracksAtPaths(
    filePaths: string[],
    statBigintSync?: (target: string) => BigIntStats,
  ): Promise<void> {
    const statReader = statBigintSync ? async (target: string) => statBigintSync(target) : undefined;
    return this.refreshTracksAtPathsWithSource(filePaths, statReader, async (filePath) => {
      const realPath = await fs.promises.realpath(filePath);
      return { locationPath: realPath, readPath: realPath };
    });
  }

  private async refreshReleaseTracksAtPaths(
    filePaths: string[],
    reader: BrowsableDirectoryReader,
  ): Promise<void> {
    return this.refreshTracksAtPathsWithSource(filePaths, undefined, async (filePath) => {
      reader.checkPath?.();
      const readPath = path.join(reader.path, path.basename(filePath));
      const fileStat = await fs.promises.lstat(readPath, { bigint: true });
      if (!fileStat.isFile()) throw new LocalFolderError(LOCAL_RELEASE_SELECTION_CHANGED, 409);
      return {
        locationPath: filePath,
        readPath,
        fileStat,
        beforeRead: reader.checkPath,
      };
    });
  }

  private async refreshTracksAtPathsWithSource(
    filePaths: string[],
    statReader: ((target: string) => Promise<BigIntStats>) | undefined,
    sourceForPath: (filePath: string) => Promise<TrackRefreshSource>,
  ): Promise<void> {
    const folders = this.ctx.db.select().from(localMusicFolders).all();
    const locationsByFolder = new Map<string, DirectoryPathLocation[]>();
    for (const folder of folders) {
      try {
        locationsByFolder.set(
          folder.id,
          await getDirectoryPathLocationsAsync(folder.folderPath, statReader),
        );
      } catch {
        locationsByFolder.set(folder.id, []);
      }
    }
    const refreshedFolderIds = new Set<string>();
    let visitedPaths = 0;
    for (const filePath of new Set(filePaths)) {
      const source = await sourceForPath(filePath);
      const fileStat = source.fileStat ?? await fs.promises.stat(source.locationPath);
      if (!fileStat.isFile()) continue;
      const fileLocations = await getDirectoryPathLocationsAsync(source.locationPath, statReader);
      for (const folder of folders) {
        const relativePath = relativePathWithinLocations(
          locationsByFolder.get(folder.id) ?? [],
          fileLocations,
        );
        if (!relativePath) continue;
        const previous = this.ctx.db.select().from(localMusicTracks).where(and(
          eq(localMusicTracks.folderId, folder.id),
          eq(localMusicTracks.relativePath, relativePath),
        )).get();
        const modifiedAtMs = source.fileStat
          ? Number(source.fileStat.mtimeNs / 1_000_000n) + Number(source.fileStat.mtimeNs % 1_000_000n) / 1_000_000
          : Number(fileStat.mtimeMs);
        const fileSizeBytes = Number(fileStat.size);
        const sameSnapshot = Boolean(previous && previous.fileSizeBytes === fileSizeBytes && previous.modifiedAtMs === modifiedAtMs);
        if (!sameSnapshot || (previous?.tagSchemaVersion ?? 0) < TAG_SCHEMA_VERSION) {
          source.beforeRead?.();
          const tags = readAudioFileTags(source.readPath, relativePath, source.fileStat);
          const row = {
            id: previous?.id ?? `ltrk_${crypto.randomBytes(7).toString('hex')}`,
            folderId: folder.id,
            relativePath,
            fileName: path.basename(relativePath),
            format: tags.format,
            lossless: tags.lossless,
            fileSizeBytes,
            modifiedAtMs,
            title: tags.title,
            artistsJson: JSON.stringify(tags.artists),
            album: tags.album,
            year: tags.year,
            durationMs: tags.durationMs,
            isrc: tags.isrc,
            contentSha256: sameSnapshot ? previous?.contentSha256 ?? null : null,
            albumArtist: tags.albumArtist,
            trackNumber: tags.trackNumber,
            discNumber: tags.discNumber,
            hasEmbeddedTags: tags.hasEmbeddedTags,
            tagSchemaVersion: TAG_SCHEMA_VERSION,
            sampleRateHz: tags.sampleRateHz,
            bitDepth: tags.bitDepth,
            bitrateKbps: tags.bitrateKbps,
            updatedAt: Date.now(),
          };
          this.ctx.db.insert(localMusicTracks).values(row).onConflictDoUpdate({
            target: [localMusicTracks.folderId, localMusicTracks.relativePath],
            set: {
              fileName: row.fileName,
              format: row.format,
              lossless: row.lossless,
              fileSizeBytes: row.fileSizeBytes,
              modifiedAtMs: row.modifiedAtMs,
              title: row.title,
              artistsJson: row.artistsJson,
              album: row.album,
              year: row.year,
              durationMs: row.durationMs,
              isrc: row.isrc,
              contentSha256: row.contentSha256,
              albumArtist: row.albumArtist,
              trackNumber: row.trackNumber,
              discNumber: row.discNumber,
              hasEmbeddedTags: row.hasEmbeddedTags,
              tagSchemaVersion: row.tagSchemaVersion,
              sampleRateHz: row.sampleRateHz,
              bitDepth: row.bitDepth,
              bitrateKbps: row.bitrateKbps,
              updatedAt: row.updatedAt,
            },
          }).run();
        }
        refreshedFolderIds.add(folder.id);
      }
      visitedPaths += 1;
      if (visitedPaths % 25 === 0) await setImmediate();
    }

    for (const folderId of refreshedFolderIds) {
      const counts = this.ctx.db.select({
        lossless: localMusicTracks.lossless,
        fileSizeBytes: localMusicTracks.fileSizeBytes,
      }).from(localMusicTracks).where(eq(localMusicTracks.folderId, folderId)).all();
      this.ctx.db.update(localMusicFolders).set({
        trackCount: counts.length,
        losslessCount: counts.filter((track) => Boolean(track.lossless)).length,
        totalSizeBytes: counts.reduce((sum, track) => sum + track.fileSizeBytes, 0),
        lastScannedAt: Date.now(),
      }).where(eq(localMusicFolders.id, folderId)).run();
    }
  }

  private async resolveBrowsableDirectory(folderId: string, relativePath: string): Promise<BrowsableDirectory> {
    if (
      !LocalFolderDirectoryPathSchema.safeParse({ relativePath }).success ||
      !isValidBrowsableRelativePath(relativePath)
    ) {
      throw new LocalFolderError(LOCAL_FOLDER_PATH_INVALID, 400);
    }

    const folderRow = this.ctx.db
      .select()
      .from(localMusicFolders)
      .where(eq(localMusicFolders.id, folderId))
      .get();
    if (!folderRow) throw new LocalFolderError(LOCAL_FOLDER_DIRECTORY_NOT_FOUND, 404);

    let rootPath: string;
    let rootStat: BigIntStats;
    let directoryStat: BigIntStats;
    try {
      rootPath = await fs.promises.realpath(folderRow.folderPath);
      rootStat = await fs.promises.lstat(rootPath, { bigint: true });
      directoryStat = rootStat;
      if (rootStat.isSymbolicLink()) throw new LocalFolderError(LOCAL_FOLDER_ENTRY_FORBIDDEN, 403);
      if (!rootStat.isDirectory()) throw new LocalFolderError(LOCAL_FOLDER_DIRECTORY_NOT_FOUND, 404);
    } catch (error) {
      throw mapBrowsableFilesystemError(error);
    }

    let absolutePath = rootPath;
    for (const segment of relativePath === '' ? [] : relativePath.split('/')) {
      const segmentPath = path.join(absolutePath, segment);
      let segmentStat: BigIntStats;
      try {
        segmentStat = await fs.promises.lstat(segmentPath, { bigint: true });
      } catch (error) {
        throw mapBrowsableFilesystemError(error);
      }
      if (segmentStat.isSymbolicLink()) {
        throw new LocalFolderError(LOCAL_FOLDER_ENTRY_FORBIDDEN, 403);
      }
      if (!segmentStat.isDirectory()) {
        throw new LocalFolderError(LOCAL_FOLDER_DIRECTORY_NOT_FOUND, 404);
      }

      try {
        const realSegmentPath = await fs.promises.realpath(segmentPath);
        if (!isWithinPath(rootPath, realSegmentPath)) {
          throw new LocalFolderError(LOCAL_FOLDER_ENTRY_FORBIDDEN, 403);
        }
        const realSegmentStat = await fs.promises.lstat(realSegmentPath, { bigint: true });
        if (!sameDirectory(segmentStat, realSegmentStat)) {
          throw new LocalFolderError(LOCAL_FOLDER_ENTRY_FORBIDDEN, 403);
        }
        directoryStat = realSegmentStat;
        absolutePath = realSegmentPath;
      } catch (error) {
        throw mapBrowsableFilesystemError(error);
      }
    }

    let insideQuarantine: boolean;
    try {
      const quarantinePath = this.readQuarantineDir();
      insideQuarantine = Boolean(
        quarantinePath && await isWithinQuarantineDirectory(quarantinePath, absolutePath),
      );
    } catch {
      throw new LocalFolderError(LOCAL_FOLDER_DIRECTORY_READ_FAILED, 500);
    }
    if (insideQuarantine) {
      throw new LocalFolderError(LOCAL_FOLDER_ENTRY_FORBIDDEN, 403);
    }

    const nativeRelativePath = path.relative(rootPath, absolutePath);
    return {
      absolutePath,
      rootPath,
      relativePath: nativeRelativePath.split(path.sep).join('/'),
      nativeRelativePath,
      rootStat,
      stat: directoryStat,
    };
  }

  private async readBrowsableDirectory<T>(
    folderId: string,
    directory: BrowsableDirectory,
    read: (reader: BrowsableDirectoryReader) => Promise<T>,
  ): Promise<T> {
    const assertIdentity = (stat: BigIntStats) => {
      if (!sameDirectory(directory.stat, stat)) throw new LocalFolderError(LOCAL_FOLDER_ENTRY_FORBIDDEN, 403);
    };

    let handle: FileHandle | undefined;
    let outcome: { value: T } | { error: LocalFolderError };
    try {
      let reader: BrowsableDirectoryReader;
      // On Linux, descriptor-relative opens keep each child lookup within its verified directory.
      if (process.platform === 'linux') {
        handle = await openLinuxBrowsableDirectory(directory.rootPath);
        if (!sameDirectory(directory.rootStat, await handle.stat({ bigint: true }))) {
          throw new LocalFolderError(LOCAL_FOLDER_ENTRY_FORBIDDEN, 403);
        }
        for (const segment of directory.relativePath ? directory.relativePath.split('/') : []) {
          const childPath = path.join(`/proc/self/fd/${handle.fd}`, segment);
          const childHandle = await openLinuxBrowsableDirectory(childPath);
          const parentHandle = handle;
          handle = childHandle;
          await parentHandle.close();
        }
        assertIdentity(await handle.stat({ bigint: true }));
        reader = { path: `/proc/self/fd/${handle.fd}` };
      } else {
        reader = {
          path: directory.absolutePath,
          checkPath: () => assertIdentity(fs.lstatSync(directory.absolutePath, { bigint: true })),
        };
        reader.checkPath?.();
      }
      const result = await read(reader);
      const current = await this.resolveBrowsableDirectory(folderId, directory.relativePath);
      if (directory.absolutePath !== current.absolutePath || !sameDirectory(directory.stat, current.stat)) {
        throw new LocalFolderError(LOCAL_FOLDER_ENTRY_FORBIDDEN, 403);
      }
      outcome = { value: result };
    } catch (error) {
      outcome = { error: mapBrowsableFilesystemError(error) };
    }

    let closeFailure: { error: unknown } | undefined;
    if (handle) {
      const ownedHandle = handle;
      handle = undefined;
      try {
        await ownedHandle.close();
      } catch (error) {
        closeFailure = { error };
      }
    }
    if ('error' in outcome) throw outcome.error;
    if (closeFailure) throw mapBrowsableFilesystemError(closeFailure.error);
    return outcome.value;
  }

  private async collectCurrentLayerTagGroups(folderId: string, relativePath: string): Promise<{
    directory: BrowsableDirectory;
    groups: LocalFolderReleaseGroupDto[];
    fileNamesByGroup: Map<string, string[]>;
    unidentifiedAudioCount: number;
    untaggedArtistAlbums: string[];
  }> {
    const directory = await this.resolveBrowsableDirectory(folderId, relativePath);
    const membersByLocalTagGroup = new Map<string, { fileName: string; album: string; artist: string }[]>();
    const untaggedArtistAlbums = new Set<string>();
    let unidentifiedAudioCount = 0;
    let visitedEntries = 0;

    await this.readBrowsableDirectory(folderId, directory, async (reader) => {
      const directoryHandle = await fs.promises.opendir(reader.path);
      for await (const entry of directoryHandle) {
        visitedEntries += 1;
        if (visitedEntries % 25 === 0) await setImmediate();
        if (
          !entry.isFile() || entry.name.startsWith('.') ||
          !SUPPORTED_AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
        ) continue;

        reader.checkPath?.();
        const { album, artist } = readEmbeddedReleaseTags(path.join(reader.path, entry.name));
        if (!album || !artist) {
          unidentifiedAudioCount += 1;
          if (album && !artist) untaggedArtistAlbums.add(album);
          continue;
        }

        const albumKey = normalizeLocalTagValue(album);
        const artistKey = normalizeLocalTagValue(artist);
        const groupKey = crypto.createHash('sha256')
          .update(JSON.stringify([albumKey, artistKey]))
          .digest('hex');
        const members = membersByLocalTagGroup.get(groupKey);
        const member = { fileName: entry.name, album, artist };
        if (members) members.push(member);
        else membersByLocalTagGroup.set(groupKey, [member]);
      }
    });

    const fileNamesByGroup = new Map<string, string[]>();
    const groups: LocalFolderReleaseGroupDto[] = [...membersByLocalTagGroup.entries()].map(([groupKey, members]) => {
      members.sort((left, right) => compareUtf16CodePoints(left.fileName, right.fileName));
      const fileNames = members.map((member) => member.fileName);
      fileNamesByGroup.set(groupKey, fileNames);
      const first = members[0]!;
      const snapshot = crypto.createHash('sha256')
        .update(fileNames.join('\u0000'))
        .digest('hex');
      return {
        groupKey,
        snapshot,
        album: first.album,
        artist: first.artist,
        fileCount: members.length,
      };
    });
    groups.sort((left, right) =>
      compareUtf16CodePoints(left.album, right.album) ||
      compareUtf16CodePoints(left.artist, right.artist) ||
      compareUtf16CodePoints(left.groupKey, right.groupKey),
    );

    return {
      directory,
      groups,
      fileNamesByGroup,
      unidentifiedAudioCount,
      untaggedArtistAlbums: [...untaggedArtistAlbums].sort(compareUtf16CodePoints),
    };
  }

  async identifyDirectoryRelease(
    folderId: string,
    input: LocalFolderIdentifyReleaseInput,
  ): Promise<LocalFolderReleaseIdentificationDto> {
    const collected = await this.collectCurrentLayerTagGroups(folderId, input.relativePath);
    const selectedLocalTagGroup = input.groupKey
      ? collected.groups.find((group) => group.groupKey === input.groupKey)
      : collected.groups.length === 1
        ? collected.groups[0]
        : undefined;
    if (input.groupKey && !selectedLocalTagGroup) {
      throw new LocalFolderError(LOCAL_RELEASE_SELECTION_CHANGED, 409);
    }
    if (input.snapshot && input.snapshot !== selectedLocalTagGroup?.snapshot) {
      throw new LocalFolderError(LOCAL_RELEASE_SELECTION_CHANGED, 409);
    }

    const identification: LocalFolderReleaseIdentificationDto = {
      groups: collected.groups,
      unidentifiedAudioCount: collected.unidentifiedAudioCount,
      untaggedArtistAlbums: collected.untaggedArtistAlbums,
      groupKey: selectedLocalTagGroup?.groupKey ?? null,
      lookupStatus: 'NOT_REQUESTED',
      candidates: [],
      nextOffset: null,
    };
    if (!selectedLocalTagGroup) return identification;

    const lookup = await lookupMusicBrainzReleases(selectedLocalTagGroup.album, selectedLocalTagGroup.artist, input.offset);
    return { ...identification, ...lookup };
  }

  async prepareReleaseOrganizeSelection(
    folderId: string,
    input: LocalFolderReleaseOrganizeSelectionInput,
  ): Promise<LocalFolderReleaseOrganizeSelectionDto> {
    const collected = await this.collectCurrentLayerTagGroups(folderId, input.relativePath);
    const selectedGroup = collected.groups.find((group) => group.groupKey === input.groupKey);
    const fileNames = collected.fileNamesByGroup.get(input.groupKey);
    if (!selectedGroup || selectedGroup.snapshot !== input.snapshot || !fileNames) {
      throw new LocalFolderError(LOCAL_RELEASE_SELECTION_CHANGED, 409);
    }
    if (fileNames.length > LOCAL_FOLDER_ORGANIZE_TRACK_LIMIT) {
      throw new LocalFolderError(LOCAL_RELEASE_TRACK_LIMIT_EXCEEDED, 400);
    }

    const absolutePaths = fileNames.map((fileName) => path.join(collected.directory.absolutePath, fileName));
    try {
      await this.readBrowsableDirectory(folderId, collected.directory, async (reader) => {
        try {
          await this.refreshReleaseTracksAtPaths(absolutePaths, reader);
        } catch (error) {
          throw releaseSelectionError(error);
        }
      });
      const current = await this.collectCurrentLayerTagGroups(folderId, input.relativePath);
      const currentGroup = current.groups.find((group) => group.groupKey === input.groupKey);
      if (current.directory.absolutePath !== collected.directory.absolutePath ||
        !sameDirectory(collected.directory.stat, current.directory.stat) ||
        currentGroup?.snapshot !== input.snapshot) {
        throw new LocalFolderError(LOCAL_RELEASE_SELECTION_CHANGED, 409);
      }
    } catch (error) {
      throw releaseSelectionError(error);
    }

    const relativePaths = fileNames.map((fileName) => path.join(collected.directory.nativeRelativePath, fileName));
    const tracksByPath = new Map<string, string>();
    for (let offset = 0; offset < relativePaths.length; offset += 500) {
      const chunk = relativePaths.slice(offset, offset + 500);
      const rows = this.ctx.db.select({
        id: localMusicTracks.id,
        relativePath: localMusicTracks.relativePath,
      }).from(localMusicTracks).where(and(
        eq(localMusicTracks.folderId, folderId),
        inArray(localMusicTracks.relativePath, chunk),
      )).all();
      for (const row of rows) {
        if (tracksByPath.has(row.relativePath)) {
          throw new LocalFolderError(LOCAL_RELEASE_SELECTION_CHANGED, 409);
        }
        tracksByPath.set(row.relativePath, row.id);
      }
    }
    if (tracksByPath.size !== relativePaths.length) {
      throw new LocalFolderError(LOCAL_RELEASE_SELECTION_CHANGED, 409);
    }
    const trackIds = relativePaths.map((relativePath) => tracksByPath.get(relativePath));
    if (trackIds.some((trackId) => !trackId)) {
      throw new LocalFolderError(LOCAL_RELEASE_SELECTION_CHANGED, 409);
    }
    return { folderIds: [folderId], trackIds: trackIds as string[] };
  }

  async listDirectoryEntries(
    folderId: string,
    query: LocalFolderDirectoryEntriesQuery,
  ): Promise<LocalFolderDirectoryEntriesDto> {
    const directory = await this.resolveBrowsableDirectory(folderId, query.relativePath);
    const sourceEntries = await this.readBrowsableDirectory(folderId, directory, (reader) =>
      fs.promises.readdir(reader.path, { withFileTypes: true }),
    );

    const entries: LocalFolderDirectoryEntryDto[] = sourceEntries.map((entry) => ({
      name: entry.name,
      kind: entry.isDirectory()
        ? 'DIRECTORY'
        : entry.isFile()
          ? 'FILE'
          : entry.isSymbolicLink()
            ? 'SYMLINK'
            : 'OTHER',
    }));
    entries.sort((left, right) => {
      if (left.kind === 'DIRECTORY' && right.kind !== 'DIRECTORY') return -1;
      if (left.kind !== 'DIRECTORY' && right.kind === 'DIRECTORY') return 1;
      return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' }) ||
        compareUtf16CodePoints(left.name, right.name);
    });

    const total = entries.length;
    const start = (query.page - 1) * LOCAL_FOLDER_DIRECTORY_ENTRIES_PAGE_SIZE;
    return {
      relativePath: directory.relativePath,
      entries: entries.slice(start, start + LOCAL_FOLDER_DIRECTORY_ENTRIES_PAGE_SIZE),
      total,
      page: query.page,
      pageSize: LOCAL_FOLDER_DIRECTORY_ENTRIES_PAGE_SIZE,
    };
  }

  listFolderTracks(
    folderId: string,
    query: LocalMusicFolderTracksQuery,
  ): LocalMusicFolderTracksResponseDto {
    const folderRow = this.ctx.db
      .select()
      .from(localMusicFolders)
      .where(eq(localMusicFolders.id, folderId))
      .get();
    if (!folderRow) {
      throw new LocalFolderError('本地音乐目录不存在', 404);
    }

    const allRows = this.ctx.db
      .select()
      .from(localMusicTracks)
      .where(eq(localMusicTracks.folderId, folderId))
      .all();

    const qLower = query.q?.trim().toLowerCase() || '';
    const filtered = allRows
      .map((row) => this.toTrackDto(row, folderRow.folderPath))
      .filter((tr) => {
        if (query.losslessOnly && !tr.lossless) return false;
        if (qLower) {
          const hay = `${tr.title} ${tr.artists.join(' ')} ${tr.album ?? ''} ${tr.format} ${tr.relativePath}`.toLowerCase();
          if (!hay.includes(qLower)) return false;
        }
        return true;
      })
      .sort((a, b) => a.relativePath.localeCompare(b.relativePath));

    const total = filtered.length;
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.max(1, Math.min(200, query.pageSize ?? 50));
    const start = (page - 1) * pageSize;

    return {
      folder: this.toFolderDto(folderRow),
      total,
      page,
      pageSize,
      tracks: filtered.slice(start, start + pageSize),
    };
  }

  getFolderAsTransferTracks(folderId: string): {
    folderName: string;
    tracks: ParsedTransferTrack[];
  } {
    const folderRow = this.ctx.db
      .select()
      .from(localMusicFolders)
      .where(eq(localMusicFolders.id, folderId))
      .get();
    if (!folderRow) {
      throw new LocalFolderError('本地音乐目录不存在', 404);
    }
    const rows = this.ctx.db
      .select()
      .from(localMusicTracks)
      .where(eq(localMusicTracks.folderId, folderId))
      .all();
    const tracks: ParsedTransferTrack[] = rows
      .sort((a, b) => a.relativePath.localeCompare(b.relativePath))
      .map((row, idx) => ({
        index: idx,
        title: row.title,
        artists: safeParseArtists(row.artistsJson),
        ...(row.album ? { album: row.album } : {}),
        ...(row.durationMs ? { durationMs: row.durationMs } : {}),
        ...(row.isrc ? { isrc: row.isrc } : {}),
      }));
    return { folderName: folderRow.name, tracks };
  }

  async matchPlaylistToFolder(
    folderId: string,
    input: MatchPlaylistToLocalFolderInput,
  ): Promise<MatchPlaylistToLocalFolderResultDto> {
    const folderRow = this.ctx.db
      .select()
      .from(localMusicFolders)
      .where(eq(localMusicFolders.id, folderId))
      .get();
    if (!folderRow) {
      throw new LocalFolderError('本地音乐目录不存在', 404);
    }

    let sourceAccount;
    try {
      sourceAccount = this.syncService.loadAccountContext(input.accountId);
    } catch {
      throw new LocalFolderError('源平台账号不存在', 404);
    }

    const adapter = this.adapters.get(sourceAccount.platform);
    const sourceTracks = await adapter.getPlaylistTracks(sourceAccount, input.playlistId);

    const localRows = this.ctx.db
      .select()
      .from(localMusicTracks)
      .where(eq(localMusicTracks.folderId, folderId))
      .all();
    const localDtos = localRows.map((r) => this.toTrackDto(r, folderRow.folderPath));

    const localByIsrc = new Map<string, LocalMusicTrackDto[]>();
    const localClassifications = new Map<string, string>();
    for (const loc of localDtos) {
      if (loc.isrc) {
        const key = loc.isrc.toUpperCase();
        const arr = localByIsrc.get(key) ?? [];
        arr.push(loc);
        localByIsrc.set(key, arr);
      }
      const cls = classifyTrackByRules({
        platform: 'navidrome',
        trackId: loc.id,
        title: loc.title,
        artists: loc.artists,
        album: loc.album ?? undefined,
      });
      localClassifications.set(loc.id, cls.versionType);
    }

    const items: LocalFolderMatchItemDto[] = [];
    const m3u8Lines: string[] = [
      '#EXTM3U',
      `#PLAYLIST:${input.playlistName?.trim() || input.playlistId}`,
    ];
    const missingTracks: CanonicalTrack[] = [];

    for (let i = 0; i < sourceTracks.length; i += 1) {
      const src = sourceTracks[i]!;
      const srcCls = classifyTrackByRules(src);

      // 1. Exact ISRC hit
      const isrcHits = src.isrc ? localByIsrc.get(src.isrc.toUpperCase()) : undefined;
      if (isrcHits && isrcHits.length > 0) {
        // Prefer lossless if multiple local copies share the ISRC
        const best = isrcHits.find((x) => x.lossless) ?? isrcHits[0]!;
        items.push({
          index: i,
          sourceTrack: src,
          matched: true,
          matchScore: 1,
          matchReason: `ISRC exact match (${best.format})`,
          localTrack: best,
        });
        const sec = best.durationMs ? Math.round(best.durationMs / 1000) : -1;
        m3u8Lines.push(`#EXTINF:${sec},${best.artists.join(', ')} - ${best.title}`);
        m3u8Lines.push(input.pathMode === 'relative' ? best.relativePath : best.absolutePath);
        continue;
      }

      // 2. Fuzzy title + artist + version + duration match
      let bestTrack: LocalMusicTrackDto | null = null;
      let bestScore = 0;

      for (const loc of localDtos) {
        const locCanonical: CanonicalTrack = {
          platform: 'navidrome',
          trackId: loc.id,
          title: loc.title,
          artists: loc.artists,
          ...(loc.album ? { album: loc.album } : {}),
          ...(loc.durationMs ? { durationMs: loc.durationMs } : {}),
          ...(loc.isrc ? { isrc: loc.isrc } : {}),
        };
        const tSim = titleSimilarity(src, locCanonical);
        if (tSim < 0.72) continue;
        const aSim = artistSimilarity(src.artists, loc.artists);
        if (src.artists.length > 0 && aSim < 0.45) continue;

        const locVer = localClassifications.get(loc.id) ?? 'UNKNOWN';
        const liveConflict =
          (srcCls.versionType === 'LIVE' && locVer === 'STUDIO') ||
          (srcCls.versionType === 'STUDIO' && locVer === 'LIVE');
        if (liveConflict) continue;

        let durBonus = 0;
        if (src.durationMs && loc.durationMs) {
          const diffSec = Math.abs(src.durationMs - loc.durationMs) / 1000;
          if (diffSec <= 5) durBonus = 0.08;
          else if (diffSec > 30) durBonus = -0.15;
        }
        const losslessBonus = loc.lossless ? 0.02 : 0;
        const score = Math.min(1, tSim * 0.62 + aSim * 0.38 + durBonus + losslessBonus);
        if (score > bestScore) {
          bestScore = score;
          bestTrack = loc;
        }
      }

      if (bestTrack && bestScore >= 0.78) {
        items.push({
          index: i,
          sourceTrack: src,
          matched: true,
          matchScore: Math.round(bestScore * 100) / 100,
          matchReason: `Metadata match ${Math.round(bestScore * 100)}% (${bestTrack.format})`,
          localTrack: bestTrack,
        });
        const sec = bestTrack.durationMs ? Math.round(bestTrack.durationMs / 1000) : -1;
        m3u8Lines.push(`#EXTINF:${sec},${bestTrack.artists.join(', ')} - ${bestTrack.title}`);
        m3u8Lines.push(
          input.pathMode === 'relative' ? bestTrack.relativePath : bestTrack.absolutePath,
        );
      } else {
        missingTracks.push(src);
        items.push({
          index: i,
          sourceTrack: src,
          matched: false,
          matchScore: bestTrack ? Math.round(bestScore * 100) / 100 : 0,
          matchReason: 'Not found in local music folder',
          localTrack: null,
          purchaseLinks: buildPurchaseLinks(src.title, src.artists),
        });
      }
    }

    const playlistLabel = input.playlistName?.trim() || input.playlistId;
    const matchedCount = items.filter((x) => x.matched).length;
    const missingCount = missingTracks.length;
    const matchRate =
      sourceTracks.length > 0 ? Math.round((matchedCount / sourceTracks.length) * 1000) / 10 : 0;

    // Generate clean Purchase Wishlist (Markdown & CSV) for missing tracks
    const wishlistMdLines = [
      `# Purchase Wishlist: ${playlistLabel}`,
      '',
      `- Local Folder: \`${folderRow.name}\` (${folderRow.folderPath})`,
      `- Matched Locally: ${matchedCount} / ${sourceTracks.length} (${matchRate}%)`,
      `- Missing Tracks to Acquire: ${missingCount}`,
      '',
      '| # | Title | Artists | Album | ISRC | Stores |',
      '| :--- | :--- | :--- | :--- | :--- | :--- |',
      ...missingTracks.map((tr, idx) => {
        const links = buildPurchaseLinks(tr.title, tr.artists);
        const safe = (s: string) => s.replace(/\|/g, '\\|');
        return `| ${idx + 1} | ${safe(tr.title)} | ${safe(tr.artists.join(' / '))} | ${safe(tr.album ?? '')} | ${tr.isrc ?? ''} | [Bandcamp](${links.bandcamp}) · [Qobuz](${links.qobuzStore}) · [Discogs](${links.discogs}) |`;
      }),
    ];

    const wishlistCsvLines = [
      ['Title', 'Artists', 'Album', 'ISRC', 'Bandcamp', 'Qobuz Store', 'Discogs'].join(','),
      ...missingTracks.map((tr) => {
        const links = buildPurchaseLinks(tr.title, tr.artists);
        return [
          tr.title,
          tr.artists.join('; '),
          tr.album ?? '',
          tr.isrc ?? '',
          links.bandcamp,
          links.qobuzStore,
          links.discogs,
        ]
          .map(escapeCsvCell)
          .join(',');
      }),
    ];

    return {
      folderId: folderRow.id,
      folderName: folderRow.name,
      folderPath: folderRow.folderPath,
      sourceAccountId: sourceAccount.id,
      sourcePlatform: sourceAccount.platform,
      sourcePlaylistId: input.playlistId,
      sourcePlaylistName: playlistLabel,
      totalTracks: sourceTracks.length,
      matchedCount,
      missingCount,
      matchRate,
      items,
      m3u8Content: `${m3u8Lines.join('\n')}\n`,
      m3u8FileName: sanitizeFileName(playlistLabel, 'm3u8'),
      wishlistMarkdown: `${wishlistMdLines.join('\n')}\n`,
      wishlistCsv: `\uFEFF${wishlistCsvLines.join('\n')}\n`,
    };
  }
}
