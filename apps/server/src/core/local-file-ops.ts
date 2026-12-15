import crypto from 'node:crypto';
import fs, { type BigIntStats, type Stats } from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { desc, eq, inArray } from 'drizzle-orm';
import type {
  LocalFileOperationBatchDto,
  LocalFileOperationDetailDto,
  LocalFileOperationItemDto,
  LocalFileOperationListDto,
  LocalFileOperationMutationDto,
  LocalFileOperationPurgeInput,
  LocalFileOperationSidecarDto,
  LocalFileOperationSidecarStatus,
  LocalFileOperationTransferMode,
  LocalFolderDedupQuarantineInput,
  LocalFolderOrganizeExecuteInput,
} from '@tunesync/shared';
import {
  localFileOpBatches,
  localFileOpItems,
  localMusicFolders,
  localMusicTracks,
  type DbContext,
} from '../db/index.js';
import { SUPPORTED_AUDIO_EXTENSIONS } from './audio-tags.js';
import { LocalFolderError, type LocalMusicFolderService } from './local-folder.js';

export type LocalFileSystemAdapter = Omit<
  Pick<
    typeof fs,
    | 'mkdirSync'
    | 'statSync'
    | 'lstatSync'
    | 'realpathSync'
    | 'readdirSync'
    | 'linkSync'
    | 'unlinkSync'
    | 'rmdirSync'
    | 'openSync'
    | 'closeSync'
    | 'writeSync'
    | 'fsyncSync'
    | 'renameSync'
    | 'utimesSync'
  >,
  'statSync' | 'readdirSync'
  > & {
    readdirSync(path: fs.PathLike): string[];
    readSync(fd: number, buffer: Buffer, offset: number, length: number, position: number | null): number;
    statSync(path: fs.PathLike): Stats;
    statBigintSync(path: fs.PathLike): BigIntStats;
    lstatBigintSync(path: fs.PathLike): BigIntStats;
  };

 type TrackRow = typeof localMusicTracks.$inferSelect;
 type FolderRow = typeof localMusicFolders.$inferSelect;
 type ItemRow = typeof localFileOpItems.$inferSelect;
 type BatchRow = typeof localFileOpBatches.$inferSelect;
 type Stat = Stats;

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function operationFailureMessage(error: unknown): string {
  if (error instanceof LocalFolderError) return error.message;
  const code = errorCode(error) ?? 'UNKNOWN';
  if (code === 'EACCES' || code === 'EPERM') return `文件系统拒绝此操作（${code}）。`;
  if (code === 'ENOENT') return '文件在操作过程中已消失。';
  if (code === 'EIO') return '磁盘 I/O 错误，TuneSync 未继续操作该文件。';
  return `文件操作失败（${code}）：${errorMessage(error)}`;
}

function transferFailureMessage(error: unknown, transferMode: LocalFileOperationTransferMode): string {
  const code = errorCode(error) ?? 'UNKNOWN';
  if (transferMode === 'HARDLINK' && ['EXDEV', 'EPERM', 'ENOTSUP', 'EACCES'].includes(code)) {
    return `The filesystem does not permit hardlinks (${code}).`;
  }
  if (transferMode === 'COPY' && ['EPERM', 'ENOTSUP', 'EACCES'].includes(code)) {
    return `The target filesystem cannot publish the verified copy without risking an overwrite (${code}).`;
  }
  if (code === 'ENOENT') return 'A source or target file disappeared during transfer.';
  if (code === 'EIO') return 'A disk I/O error interrupted the transfer; original files were preserved.';
  return `Transfer failed (${code}): ${errorMessage(error)}`;
}

function isWithin(parentPath: string, candidatePath: string): boolean {
  const relative = path.relative(parentPath, candidatePath);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function normalizedPathKey(filePath: string): string {
  return path.resolve(filePath).normalize('NFC').toLowerCase();
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}


 type StoredSidecar = LocalFileOperationSidecarDto & {
  sourceIdentity?: string;
  sourceFileSizeBytes?: number;
  sourceModifiedAtMs?: number;
  targetIdentity?: string;
  fileSizeBytes?: number;
  modifiedAtMs?: number;
  contentSha256?: string;
  targetPublished?: boolean;
};
 type PreparedTransferSnapshot = {
  identity: BigIntStats;
  size: number;
  modifiedAtMs: number;
  contentSha256?: string;
};
type SourceFileSnapshot = {
  inodeKey?: string;
  fileSizeBytes?: number;
  modifiedAtMs?: number;
};
type StoredTargetSnapshot = {
  fileSizeBytes: number;
  modifiedAtMs: number;
  contentSha256?: string;
  inodeKey: string;
  published?: boolean;
};
type OrganizeInput = Omit<LocalFolderOrganizeExecuteInput, 'transferMode'> & {
  transferMode: LocalFileOperationTransferMode;
};
type TemporaryFileOwnership = {
  path: string;
  sourcePath: string;
  targetPath: string;
  device: string;
  inode: string;
  sourceDevice: string;
  sourceInode: string;
  sourceSize: number;
  sourceMtimeMs: number;
};
type MoveOptions = {
  onFallback?: () => void;
  onPublished?: (identity: BigIntStats) => void;
  onTemporaryOwned?: (ownership: TemporaryFileOwnership) => void;
  onTemporaryRemoved?: (temporaryPath: string) => void;
  onPrepared?: (snapshot: PreparedTransferSnapshot) => void;
  allowCrossDeviceCopy?: boolean;
  expectedSourceIdentity?: string;
};

function parseSidecars(value: string): StoredSidecar[] {
  const parsed = parseJson<unknown>(value, []);
  if (!Array.isArray(parsed)) return [];
  const statuses: LocalFileOperationSidecarStatus[] = ['PENDING', 'MOVED', 'FAILED', 'RESTORED', 'PURGED', 'SKIPPED'];
  return parsed.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    if (typeof record.sourcePath !== 'string' || typeof record.targetPath !== 'string') return [];
    const status = statuses.includes(record.status as LocalFileOperationSidecarStatus)
      ? record.status as LocalFileOperationSidecarStatus
      : 'MOVED';
    return [{
      sourcePath: record.sourcePath,
      targetPath: record.targetPath,
      status,
      ...(typeof record.sourceIdentity === 'string' ? { sourceIdentity: record.sourceIdentity } : {}),
      ...(typeof record.sourceFileSizeBytes === 'number' ? { sourceFileSizeBytes: record.sourceFileSizeBytes } : {}),
      ...(typeof record.sourceModifiedAtMs === 'number' ? { sourceModifiedAtMs: record.sourceModifiedAtMs } : {}),
      ...(typeof record.targetIdentity === 'string' ? { targetIdentity: record.targetIdentity } : {}),
      ...(typeof record.fileSizeBytes === 'number' ? { fileSizeBytes: record.fileSizeBytes } : {}),
      ...(typeof record.modifiedAtMs === 'number' ? { modifiedAtMs: record.modifiedAtMs } : {}),
      ...(typeof record.contentSha256 === 'string' ? { contentSha256: record.contentSha256 } : {}),
      ...(typeof record.targetPublished === 'boolean' ? { targetPublished: record.targetPublished } : {}),
    }];
  });
}

function isTemporaryFileOwnership(value: unknown): value is TemporaryFileOwnership {
  return !!value && typeof value === 'object' &&
    !('journalType' in value) &&
    'path' in value && typeof value.path === 'string' &&
    'sourcePath' in value && typeof value.sourcePath === 'string' &&
    'targetPath' in value && typeof value.targetPath === 'string' &&
    'device' in value && typeof value.device === 'string' &&
    'inode' in value && typeof value.inode === 'string';
}

function parseTemporaryFiles(value: string): TemporaryFileOwnership[] {
  const parsed = parseJson<unknown>(value, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isTemporaryFileOwnership);
}

function isStoredTargetSnapshotRecord(value: unknown): value is StoredTargetSnapshot & { journalType: 'TARGET_SNAPSHOT' } {
  return !!value && typeof value === 'object' &&
    'journalType' in value && value.journalType === 'TARGET_SNAPSHOT' &&
    'fileSizeBytes' in value && typeof value.fileSizeBytes === 'number' &&
    'modifiedAtMs' in value && typeof value.modifiedAtMs === 'number' &&
    'inodeKey' in value && typeof value.inodeKey === 'string' &&
    (!('contentSha256' in value) || typeof value.contentSha256 === 'string') &&
    (!('published' in value) || typeof value.published === 'boolean');
}

function parseTargetSnapshot(value: string): StoredTargetSnapshot | null {
  const parsed = parseJson<unknown>(value, []);
  if (!Array.isArray(parsed)) return null;
  const record = parsed.find(isStoredTargetSnapshotRecord);
  if (!record) return null;
  return {
    fileSizeBytes: record.fileSizeBytes,
    modifiedAtMs: record.modifiedAtMs,
    ...(record.contentSha256 ? { contentSha256: record.contentSha256 } : {}),
    inodeKey: record.inodeKey,
    ...(typeof record.published === 'boolean' ? { published: record.published } : {}),
  };
}

function serializeTemporaryJournal(entries: TemporaryFileOwnership[], snapshot: StoredTargetSnapshot | null): string {
  return JSON.stringify([
    ...entries,
    ...(snapshot ? [{ journalType: 'TARGET_SNAPSHOT', ...snapshot }] : []),
  ]);
}

function sidecarTargetSnapshot(sidecar: StoredSidecar): StoredTargetSnapshot | null {
  if (
    !sidecar.targetIdentity || typeof sidecar.fileSizeBytes !== 'number' ||
    typeof sidecar.modifiedAtMs !== 'number'
  ) return null;
  return {
    fileSizeBytes: sidecar.fileSizeBytes,
    modifiedAtMs: sidecar.modifiedAtMs,
    ...(sidecar.contentSha256 ? { contentSha256: sidecar.contentSha256 } : {}),
    inodeKey: sidecar.targetIdentity,
    published: sidecar.targetPublished === true,
  };
}

function identityKey(identity: BigIntStats): string {
  return `${identity.dev}:${identity.ino}`;
}

function hasIdentity(identity: string | undefined, stat: BigIntStats): boolean {
  return identity === identityKey(stat);
}

function pathStat(fsAdapter: LocalFileSystemAdapter, target: string): Stat | null {
  try {
    return fsAdapter.lstatSync(target);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

function sameFileIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameCreatedLink(left: BigIntStats, right: BigIntStats): boolean {
  return sameFileIdentity(left, right) && left.ctimeNs === right.ctimeNs;
}

 type MoveNoReplaceResult = 'MOVED' | 'EXISTS' | 'CHANGED' | 'SOURCE_DRIFT' | 'TARGET_DRIFT';
type OrganizePathPair = { sourcePath: string; targetPath: string; sidecar?: StoredSidecar; sourceIdentity?: string };
type OrganizeMoveUnit = { id: string; row: ItemRow; pairs: OrganizePathPair[]; staged: boolean };
type OrganizeMoveStep = { id: string; stage: boolean };

const HARDLINK_FALLBACK_WARNING = '文件系统不支持硬链接移动，已降级为重命名；并发创建目标文件时，重命名可能覆盖该文件。';
const INTERRUPTED_RECONCILE_WARNING = '服务启动时已按磁盘状态对账；未自动续跑此批次。';
const TRANSFER_INTERRUPTED_RECONCILE_WARNING = 'The batch was reconciled against disk state at startup; unfinished work was not resumed.';

export class LocalFileOpsService {
  private readonly fs: LocalFileSystemAdapter;
  private readonly activeBatchMutations = new Set<string>();

  constructor(
    private readonly ctx: DbContext,
    private readonly localFolders: LocalMusicFolderService,
    fsAdapter?: Partial<LocalFileSystemAdapter>,
  ) {
    this.fs = {
      ...fs,
      ...fsAdapter,
      statBigintSync: fsAdapter?.statBigintSync ?? ((target) => fs.statSync(target, { bigint: true })),
      lstatBigintSync: fsAdapter?.lstatBigintSync ?? ((target) => fs.lstatSync(target, { bigint: true })),
    };
  }

  probeHardlink(sourcePath: string, targetParentPath: string): { supported: boolean; reason: string | null } {
    let sourceIdentity: BigIntStats;
    try {
      sourceIdentity = this.fs.lstatBigintSync(sourcePath);
      if (!sourceIdentity.isFile()) {
        return { supported: false, reason: 'The selected source path is not a regular file.' };
      }
    } catch (error) {
      return { supported: false, reason: `The selected source file could not be inspected (${errorCode(error) ?? 'UNKNOWN'}).` };
    }

    let targetDirectory = path.resolve(targetParentPath);
    let targetDirectoryStat: BigIntStats | undefined;
    while (!targetDirectoryStat) {
      try {
        targetDirectoryStat = this.fs.statBigintSync(targetDirectory);
        if (!targetDirectoryStat.isDirectory()) {
          return { supported: false, reason: 'The target directory could not be inspected (ENOTDIR).' };
        }
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') {
          return { supported: false, reason: `The target directory could not be inspected (${errorCode(error) ?? 'UNKNOWN'}).` };
        }
        const parent = path.dirname(targetDirectory);
        if (parent === targetDirectory) {
          return { supported: false, reason: 'The target directory could not be inspected (ENOENT).' };
        }
        targetDirectory = parent;
      }
    }
    if (sourceIdentity.dev !== targetDirectoryStat.dev) {
      return { supported: false, reason: 'Source and target are on different filesystems.' };
    }

    let probeTarget: string | undefined;
    let probeAttempted = false;
    let probeCreated = false;
    let probeErrorCode: string | undefined;
    let result: { supported: boolean; reason: string | null } = {
      supported: false,
      reason: 'The target filesystem does not permit hardlinks (UNKNOWN).',
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      probeTarget = path.join(targetDirectory, `.tunesync.probe.${crypto.randomBytes(8).toString('hex')}`);
      let targetExists: boolean;
      try {
        targetExists = pathStat(this.fs, probeTarget) !== null;
      } catch (error) {
        return { supported: false, reason: `The target directory could not be inspected (${errorCode(error) ?? 'UNKNOWN'}).` };
      }
      if (targetExists) continue;
      probeAttempted = true;
      try {
        this.fs.linkSync(sourcePath, probeTarget);
        probeCreated = true;
        const targetIdentity = this.fs.lstatBigintSync(probeTarget);
        result = targetIdentity.isFile() && sameFileIdentity(sourceIdentity, targetIdentity)
          ? { supported: true, reason: null }
          : { supported: false, reason: 'The target filesystem does not permit hardlinks (UNKNOWN).' };
      } catch (error) {
        probeErrorCode = errorCode(error) ?? 'UNKNOWN';
        if (probeErrorCode === 'EEXIST') {
          probeTarget = undefined;
          probeAttempted = false;
          continue;
        }
        result = {
          supported: false,
          reason: `The target filesystem does not permit hardlinks (${probeErrorCode}).`,
        };
      }
      break;
    }
    if (!probeAttempted) {
      return { supported: false, reason: 'The target filesystem does not permit hardlinks (EEXIST).' };
    }

    let cleanupError: string | undefined;
    try {
      const targetIdentity = this.fs.lstatBigintSync(probeTarget!);
      if (probeCreated && sameFileIdentity(sourceIdentity, targetIdentity)) this.fs.unlinkSync(probeTarget!);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') cleanupError = errorCode(error) ?? 'UNKNOWN';
    }
    if (cleanupError) {
      return { supported: false, reason: `The hardlink probe file could not be removed (${cleanupError}).` };
    }
    return result;
  }

  private toBatchDto(row: BatchRow): LocalFileOperationBatchDto {
    return {
      id: row.id,
      kind: row.kind as LocalFileOperationBatchDto['kind'],
      transferMode: row.transferMode as LocalFileOperationBatchDto['transferMode'],
      status: row.status as LocalFileOperationBatchDto['status'],
      targetRootPath: row.targetRootPath,
      options: parseJson(row.optionsJson, {}),
      warnings: parseJson(row.warningsJson, []),
      totalItems: row.totalItems,
      movedCount: row.movedCount,
      skippedCount: row.skippedCount,
      failedCount: row.failedCount,
      restoredCount: row.restoredCount,
      purgedCount: row.purgedCount,
      createdAt: row.createdAt,
      finishedAt: row.finishedAt ?? null,
    };
  }

  private toItemDto(row: ItemRow, batch: BatchRow): LocalFileOperationItemDto {
    const sidecars = parseSidecars(row.sidecarsJson);
    const stagedAudio = this.resolveOwnedStage(row, { sourcePath: row.sourcePath, targetPath: row.targetPath });
    let targetAudio = false;
    let targetStat: Stat | null = null;
    if (row.status === 'MOVED' || batch.transferMode !== 'MOVE') {
      try {
        targetStat = pathStat(this.fs, row.targetPath);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTDIR') throw error;
      }
    }
    if (targetStat?.isFile() && batch.transferMode !== 'MOVE' && (row.status === 'MOVED' || row.status === 'FAILED')) {
      const targetSnapshot = parseTargetSnapshot(row.temporaryFilesJson);
      if (targetSnapshot && (targetSnapshot.published === true || (
        targetSnapshot.published === undefined && row.status === 'MOVED' && row.targetInodeKey === targetSnapshot.inodeKey
      ))) {
        try {
          targetAudio = this.matchesTargetSnapshot(row.targetPath, targetSnapshot, batch.transferMode === 'COPY') &&
            pathStat(this.fs, row.sourcePath)?.isFile() === true &&
            this.isSafeRestoreTarget(row.targetPath, row.sourcePath, batch.targetRootPath);
        } catch {
          targetAudio = false;
        }
      }
    } else if (batch.transferMode === 'MOVE' && targetStat?.isFile() && row.targetInodeKey && targetStat.size === row.fileSizeBytes) {
      try {
        targetAudio = hasIdentity(row.targetInodeKey, this.fs.lstatBigintSync(row.targetPath));
        if (targetAudio && row.contentSha256) targetAudio = this.hashFile(row.targetPath) === row.contentSha256.toLowerCase();
      } catch {
        targetAudio = false;
      }
    }
    const recoverableSidecar = sidecars.some((sidecar) => {
      if (sidecar.status !== 'MOVED' && sidecar.status !== 'FAILED') return false;
      const stage = this.resolveOwnedStage(row, { sourcePath: sidecar.sourcePath, targetPath: sidecar.targetPath, sidecar });
      if (stage) return true;
      if (batch.transferMode !== 'MOVE') {
        const snapshot = sidecarTargetSnapshot(sidecar);
        const owned = sidecar.targetPublished === true || (
          sidecar.targetPublished === undefined && sidecar.status === 'MOVED'
        );
        if (!snapshot || !owned) return false;
        try {
          return this.matchesTargetSnapshot(sidecar.targetPath, snapshot, batch.transferMode === 'COPY') &&
            pathStat(this.fs, sidecar.sourcePath)?.isFile() === true &&
            this.isSafeRestoreTarget(sidecar.targetPath, sidecar.sourcePath, batch.targetRootPath);
        } catch {
          return false;
        }
      }
      if ((sidecar.status !== 'MOVED' && sidecar.status !== 'FAILED') || !sidecar.targetIdentity) return false;
      try {
        if (!pathStat(this.fs, sidecar.targetPath)?.isFile()) return false;
      } catch (error) {
        if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return false;
        throw error;
      }
      try {
        return hasIdentity(sidecar.targetIdentity, this.fs.lstatBigintSync(sidecar.targetPath));
      } catch {
        return false;
      }
    });
    return {
      id: row.id,
      batchId: row.batchId,
      folderId: row.folderId,
      folderName: row.folderName,
      sourcePath: row.sourcePath,
      targetPath: row.targetPath,
      keeperPath: row.keeperPath,
      fileSizeBytes: row.fileSizeBytes,
      modifiedAtMs: row.modifiedAtMs,
      contentSha256: row.contentSha256,
      inodeKey: row.inodeKey,
      sidecars: sidecars.map(({ sourcePath, targetPath, status }) => ({ sourcePath, targetPath, status })),
      status: row.status as LocalFileOperationItemDto['status'],
      restoreAvailable: (batch.kind === 'DEDUP_QUARANTINE' && row.status === 'MOVED') || stagedAudio !== null || targetAudio || recoverableSidecar,
      errorMessage: row.errorMessage,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private findBatch(batchId: string): BatchRow {
    const row = this.ctx.db.select().from(localFileOpBatches).where(eq(localFileOpBatches.id, batchId)).get();
    if (!row) throw new LocalFolderError('文件操作批次不存在', 404);
    return row;
  }

  private findItems(batchId: string, itemIds?: string[]): ItemRow[] {
    const rows = this.ctx.db
      .select()
      .from(localFileOpItems)
      .where(eq(localFileOpItems.batchId, batchId))
      .orderBy(localFileOpItems.createdAt, localFileOpItems.id)
      .all();
    if (!itemIds) return rows;
    const wanted = new Set(itemIds);
    const selected = rows.filter((row) => wanted.has(row.id));
    if (selected.length !== wanted.size) throw new LocalFolderError('操作明细不属于此批次', 400);
    return selected;
  }

  private forEachChunk<T>(items: readonly T[], action: (chunk: T[]) => void): void {
    const chunkSize = 500;
    for (let offset = 0; offset < items.length; offset += chunkSize) {
      action(items.slice(offset, offset + chunkSize));
    }
  }

  private selectTracksByIds(ids: string[]): TrackRow[] {
    const rows: TrackRow[] = [];
    this.forEachChunk(ids, (chunk) => {
      rows.push(...this.ctx.db.select().from(localMusicTracks).where(inArray(localMusicTracks.id, chunk)).all());
    });
    return rows;
  }

  private selectTrackFoldersByIds(ids: string[]): Array<Pick<TrackRow, 'folderId'>> {
    const rows: Array<Pick<TrackRow, 'folderId'>> = [];
    this.forEachChunk(ids, (chunk) => {
      rows.push(...this.ctx.db.select({ folderId: localMusicTracks.folderId })
        .from(localMusicTracks).where(inArray(localMusicTracks.id, chunk)).all());
    });
    return rows;
  }

  private deleteTracksByIds(ids: string[]): void {
    this.forEachChunk(ids, (chunk) => {
      this.ctx.db.delete(localMusicTracks).where(inArray(localMusicTracks.id, chunk)).run();
    });
  }

  private insertOperationItems(itemRows: Array<typeof localFileOpItems.$inferInsert>): void {
    this.forEachChunk(itemRows, (chunk) => {
      this.ctx.db.insert(localFileOpItems).values(chunk).run();
    });
  }

  private getFolderRows(): Map<string, FolderRow> {
    return new Map(this.ctx.db.select().from(localMusicFolders).all().map((row) => [row.id, row]));
  }


  private rowPath(track: Pick<TrackRow, 'relativePath'>, folder: FolderRow): string {
    if (path.isAbsolute(track.relativePath)) throw new LocalFolderError('索引曲目路径无效', 400);
    const root = path.resolve(folder.folderPath);
    const target = path.resolve(root, track.relativePath);
    if (target === root || !isWithin(root, target)) throw new LocalFolderError('索引曲目路径超出本地音乐目录', 400);
    return target;
  }

  private entryKey(filePath: string): string {
    this.fs.lstatBigintSync(filePath);
    return this.entryKeyForPath(filePath);
  }

  private entryKeyForPath(filePath: string): string {
    const parentPath = path.dirname(filePath);
    const parent = this.fs.statBigintSync(parentPath);
    const requestedName = path.basename(filePath);
    const names = this.fs.readdirSync(parentPath);
    const exactName = names.find((name) => name === requestedName);
    const normalizedName = requestedName.normalize('NFC').toLowerCase();
    const equivalentNames = exactName ? [] : names.filter((name) => name.normalize('NFC').toLowerCase() === normalizedName);
    if (equivalentNames.length > 1) throw new LocalFolderError('无法唯一确认曲目的文件系统名称', 409);
    const canonicalName = exactName ?? equivalentNames[0] ?? requestedName;
    return `${parent.dev}:${parent.ino}\0${canonicalName}`;
  }
  private unavailableEntryMessage(role: '重复曲目' | '保留曲目', filePath: string, error: unknown): string {
    let parentCode: string | undefined;
    try {
      this.fs.statBigintSync(path.dirname(filePath));
    } catch (parentError) {
      parentCode = errorCode(parentError);
    }
    if (parentCode === 'ENOENT') return `${role}所在目录已消失，已跳过隔离。`;
    if (parentCode) return `${role}所在目录无法访问（${parentCode}），已跳过隔离。`;
    const code = errorCode(error);
    if (code === 'ENOENT') return `${role}文件已消失，已跳过隔离。`;
    return `${role}无法访问（${code ?? 'UNKNOWN'}），已跳过隔离。`;
  }

  private assertTrackPathWithinFolder(folder: FolderRow, filePath: string): void {
    const realRoot = this.fs.realpathSync(folder.folderPath);
    const realFile = this.fs.realpathSync(filePath);
    if (!isWithin(realRoot, realFile)) throw new LocalFolderError('曲目真实路径超出本地音乐目录', 409);
  }


  private ensureDirectoriesWithinRoot(rootPath: string, directoryPath: string): void {
    const root = this.fs.realpathSync(rootPath);
    const resolvedRoot = path.resolve(rootPath);
    const resolvedDirectory = path.resolve(directoryPath);
    if (resolvedDirectory !== resolvedRoot && !isWithin(resolvedRoot, resolvedDirectory)) {
      throw new LocalFolderError('目标目录超出允许根目录', 400);
    }
    const relative = path.relative(resolvedRoot, resolvedDirectory);
    let current = root;
    for (const part of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      const stat = pathStat(this.fs, current);
      if (!stat) {
        this.fs.mkdirSync(current);
      } else if (!stat.isDirectory()) {
        throw new LocalFolderError('目标路径中的目录组件不是文件夹', 400);
      }
      const real = this.fs.realpathSync(current);
      if (real !== root && !isWithin(root, real)) throw new LocalFolderError('目标目录解析后超出允许根目录', 400);
      current = real;
    }
  }

  private preflightFile(filePath: string): Stat | null {
    try {
      return pathStat(this.fs, filePath);
    } catch (error) {
      if (['EACCES', 'EPERM', 'EIO'].includes(errorCode(error) ?? '')) return null;
      throw error;
    }
  }

  private readableFile(filePath: string): Stat | null {
    const stat = this.preflightFile(filePath);
    if (!stat?.isFile()) return null;
    let fd: number;
    try {
      fd = this.fs.openSync(filePath, 'r');
    } catch (error) {
      if (['EACCES', 'EPERM', 'EIO', 'ENOENT'].includes(errorCode(error) ?? '')) return null;
      throw error;
    }
    this.fs.closeSync(fd);
    return stat;
  }

  private moveNoReplace(
    sourcePath: string,
    targetPath: string,
    expectedSource?: Stat,
    options: MoveOptions = {},
  ): MoveNoReplaceResult {
    let sourceIdentity: BigIntStats;
    try {
      sourceIdentity = this.fs.lstatBigintSync(sourcePath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return 'CHANGED';
      throw error;
    }
    if (options.expectedSourceIdentity && !hasIdentity(options.expectedSourceIdentity, sourceIdentity)) return 'CHANGED';
    try {
      this.fs.linkSync(sourcePath, targetPath);
    } catch (error) {
      const code = errorCode(error);
      if (code === 'EEXIST') return 'EXISTS';
      if (code === 'EXDEV') {
        if (options.allowCrossDeviceCopy === false) throw error;
        return this.copyForTransfer(sourcePath, targetPath, expectedSource, sourceIdentity, options, 'MOVE');
      }
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EACCES') {
        if (pathStat(this.fs, targetPath)) return 'EXISTS';
        if (expectedSource) {
          const currentSource = pathStat(this.fs, sourcePath);
          let currentIdentity: BigIntStats;
          try {
            currentIdentity = this.fs.lstatBigintSync(sourcePath);
          } catch {
            return 'CHANGED';
          }
          if (
            !currentSource ||
            currentSource.size !== expectedSource.size ||
            currentSource.mtimeMs !== expectedSource.mtimeMs ||
            !sameFileIdentity(sourceIdentity, currentIdentity)
          ) return 'CHANGED';
        }
        options.onFallback?.();
        try {
          this.fs.renameSync(sourcePath, targetPath);
        } catch (renameError) {
          if (errorCode(renameError) === 'EEXIST') return 'EXISTS';
          throw renameError;
        }
        options.onPublished?.(this.fs.lstatBigintSync(targetPath));
        return 'MOVED';
      }
      throw error;
    }

    let createdTarget: BigIntStats;
    try {
      createdTarget = this.fs.lstatBigintSync(targetPath);
    } catch (error) {
      throw error;
    }
    if (!createdTarget.isFile() || !sameFileIdentity(sourceIdentity, createdTarget)) return 'CHANGED';

    const unlinkCreatedTarget = () => {
      try {
        const currentTarget = this.fs.lstatBigintSync(targetPath);
        const currentSource = this.fs.lstatBigintSync(sourcePath);
        if (
          sameCreatedLink(createdTarget, currentTarget) &&
          sameFileIdentity(sourceIdentity, currentSource)
        ) this.fs.unlinkSync(targetPath);
      } catch {
        // Preserve a target whose identity cannot be proven to be the link created here.
      }
    };

    try {
      options.onPublished?.(createdTarget);
    } catch (error) {
      unlinkCreatedTarget();
      throw error;
    }
    if (expectedSource) {
      let sourceAfter: Stat | null;
      let targetAfter: Stat | null;
      let sourceIdentityAfter: BigIntStats | null;
      let targetIdentityAfter: BigIntStats | null;
      try {
        sourceAfter = pathStat(this.fs, sourcePath);
        targetAfter = pathStat(this.fs, targetPath);
        sourceIdentityAfter = this.fs.lstatBigintSync(sourcePath);
        targetIdentityAfter = this.fs.lstatBigintSync(targetPath);
      } catch {
        unlinkCreatedTarget();
        return 'CHANGED';
      }
      if (
        !sourceAfter || !targetAfter?.isFile() || !sourceIdentityAfter || !targetIdentityAfter ||
        sourceAfter.size !== expectedSource.size || sourceAfter.mtimeMs !== expectedSource.mtimeMs ||
        !sameFileIdentity(sourceIdentity, sourceIdentityAfter) ||
        targetAfter.size !== expectedSource.size || targetAfter.mtimeMs !== expectedSource.mtimeMs ||
        !sameCreatedLink(createdTarget, targetIdentityAfter)
      ) {
        unlinkCreatedTarget();
        return 'CHANGED';
      }
    }
    try {
      this.fs.unlinkSync(sourcePath);
    } catch (error) {
      unlinkCreatedTarget();
      throw error;
    }
    return 'MOVED';
  }

  private hashFile(filePath: string): string {
    const descriptor = this.fs.openSync(filePath, 'r');
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    try {
      while (true) {
        const bytesRead = this.fs.readSync(descriptor, buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        hash.update(buffer.subarray(0, bytesRead));
      }
      return hash.digest('hex');
    } finally {
      this.fs.closeSync(descriptor);
    }
  }

  private matchesTargetSnapshot(
    targetPath: string,
    snapshot: StoredTargetSnapshot,
    verifyDigest: boolean,
  ): boolean {
    const stat = pathStat(this.fs, targetPath);
    if (!stat?.isFile() || stat.size !== snapshot.fileSizeBytes || stat.mtimeMs !== snapshot.modifiedAtMs) return false;
    const identity = this.fs.lstatBigintSync(targetPath);
    if (!hasIdentity(snapshot.inodeKey, identity)) return false;
    return !verifyDigest || (snapshot.contentSha256 !== undefined && this.hashFile(targetPath) === snapshot.contentSha256);
  }

  private isSafeRestoreTarget(targetPath: string, sourcePath: string, allowedRoot: string | null): boolean {
    if (!allowedRoot) return false;
    try {
      const realRoot = this.fs.realpathSync(allowedRoot);
      const realParent = this.fs.realpathSync(path.dirname(targetPath));
      return (realParent === realRoot || isWithin(realRoot, realParent)) &&
        !this.samePhysicalEntry(targetPath, sourcePath);
    } catch {
      return false;
    }
  }

  private unlinkVerifiedTarget(
    targetPath: string,
    snapshot: StoredTargetSnapshot,
    sourcePath: string,
    expectedSource: SourceFileSnapshot,
    allowedRoot: string | null,
    verifyDigest: boolean,
  ): 'REMOVED' | 'CHANGED' | 'SOURCE_MISSING' | 'SOURCE_CHANGED' | 'UNSAFE_PATH' {
    const sourceMatchesSnapshot = (): 'MATCH' | 'MISSING' | 'CHANGED' => {
      const source = pathStat(this.fs, sourcePath);
      if (!source?.isFile()) return 'MISSING';
      if (
        !expectedSource.inodeKey || expectedSource.fileSizeBytes === undefined || expectedSource.modifiedAtMs === undefined ||
        source.size !== expectedSource.fileSizeBytes || source.mtimeMs !== expectedSource.modifiedAtMs
      ) return 'CHANGED';
      let identity: BigIntStats;
      try {
        identity = this.fs.lstatBigintSync(sourcePath);
      } catch (error) {
        return errorCode(error) === 'ENOENT' ? 'MISSING' : 'CHANGED';
      }
      return hasIdentity(expectedSource.inodeKey, identity) ? 'MATCH' : 'CHANGED';
    };
    const sourceBefore = sourceMatchesSnapshot();
    if (sourceBefore === 'MISSING') return 'SOURCE_MISSING';
    if (sourceBefore === 'CHANGED') return 'SOURCE_CHANGED';

    const before = pathStat(this.fs, targetPath);
    if (!before?.isFile() || before.size !== snapshot.fileSizeBytes || before.mtimeMs !== snapshot.modifiedAtMs) return 'CHANGED';
    const identityBefore = this.fs.lstatBigintSync(targetPath);
    if (!hasIdentity(snapshot.inodeKey, identityBefore)) return 'CHANGED';
    if (verifyDigest && (!snapshot.contentSha256 || this.hashFile(targetPath) !== snapshot.contentSha256)) return 'CHANGED';
    const after = pathStat(this.fs, targetPath);
    const identityAfter = this.fs.lstatBigintSync(targetPath);
    if (
      !after?.isFile() || after.size !== snapshot.fileSizeBytes || after.mtimeMs !== snapshot.modifiedAtMs ||
      !sameFileIdentity(identityBefore, identityAfter) || !hasIdentity(snapshot.inodeKey, identityAfter)
    ) return 'CHANGED';
    if (!this.isSafeRestoreTarget(targetPath, sourcePath, allowedRoot)) return 'UNSAFE_PATH';
    const sourceBeforeUnlink = sourceMatchesSnapshot();
    if (sourceBeforeUnlink === 'MISSING') return 'SOURCE_MISSING';
    if (sourceBeforeUnlink === 'CHANGED') return 'SOURCE_CHANGED';
    this.fs.unlinkSync(targetPath);
    return 'REMOVED';
  }

  private syncDirectory(directoryPath: string): void {
    let descriptor: number | undefined;
    try {
      descriptor = this.fs.openSync(directoryPath, 'r');
      this.fs.fsyncSync(descriptor);
    } catch {
      // Directory fsync is best-effort across filesystems and platforms.
    } finally {
      if (descriptor !== undefined) {
        try {
          this.fs.closeSync(descriptor);
        } catch {
          // The directory has already been synced or rejected by the platform.
        }
      }
    }
  }

  private copyForTransfer(
    sourcePath: string,
    targetPath: string,
    expectedSource: Stat | undefined,
    originalIdentity: BigIntStats,
    options: MoveOptions,
    transferMode: 'MOVE' | 'COPY',
  ): MoveNoReplaceResult {
    const initialSource = pathStat(this.fs, sourcePath);
    if (!initialSource?.isFile()) return 'CHANGED';
    const expected = expectedSource ?? initialSource;
    if (initialSource.size !== expected.size || initialSource.mtimeMs !== expected.mtimeMs) return 'CHANGED';
    if (pathStat(this.fs, targetPath)) return 'EXISTS';

    const temporaryPath = path.join(
      path.dirname(targetPath),
      `.tunesync.tmp.${crypto.randomBytes(8).toString('hex')}`,
    );
    let sourceDescriptor: number | undefined;
    let temporaryDescriptor: number | undefined;
    let temporaryIdentity: BigIntStats | undefined;
    let temporaryExists = false;
    try {
      sourceDescriptor = this.fs.openSync(sourcePath, 'r');
      temporaryDescriptor = this.fs.openSync(temporaryPath, 'wx', 0o600);
      temporaryExists = true;
      temporaryIdentity = this.fs.lstatBigintSync(temporaryPath);
      options.onTemporaryOwned?.({
        path: temporaryPath,
        sourcePath,
        targetPath,
        device: String(temporaryIdentity.dev),
        inode: String(temporaryIdentity.ino),
        sourceDevice: String(originalIdentity.dev),
        sourceInode: String(originalIdentity.ino),
        sourceSize: initialSource.size,
        sourceMtimeMs: initialSource.mtimeMs,
      });
      const sourceHash = crypto.createHash('sha256');
      const sourceBuffer = Buffer.allocUnsafe(256 * 1024);
      let copiedBytes = 0;
      while (true) {
        const bytesRead = this.fs.readSync(sourceDescriptor, sourceBuffer, 0, sourceBuffer.length, null);
        if (bytesRead === 0) break;
        sourceHash.update(sourceBuffer.subarray(0, bytesRead));
        let written = 0;
        while (written < bytesRead) {
          const bytesWritten = this.fs.writeSync(
            temporaryDescriptor,
            sourceBuffer,
            written,
            bytesRead - written,
            null,
          );
          if (bytesWritten <= 0) throw new Error('No bytes were written to the cross-device temporary file');
          written += bytesWritten;
        }
        copiedBytes += bytesRead;
      }
      if (transferMode === 'COPY') {
        this.fs.utimesSync(temporaryPath, initialSource.atimeMs / 1000, initialSource.mtimeMs / 1000);
      }
      const temporaryStat = this.fs.statSync(temporaryPath);
      const temporaryHash = this.hashFile(temporaryPath);
      const sourceDigest = sourceHash.digest('hex');
      if (copiedBytes !== initialSource.size || temporaryStat.size !== copiedBytes || temporaryHash !== sourceDigest) {
        throw new Error('Cross-device copy verification failed');
      }
      this.fs.fsyncSync(temporaryDescriptor);
      this.fs.closeSync(temporaryDescriptor);
      temporaryDescriptor = undefined;
      this.fs.closeSync(sourceDescriptor);
      sourceDescriptor = undefined;
      options.onPrepared?.({
        identity: temporaryIdentity,
        size: copiedBytes,
        modifiedAtMs: temporaryStat.mtimeMs,
        contentSha256: sourceDigest,
      });

      let publishedIdentity: BigIntStats;
      try {
        this.fs.linkSync(temporaryPath, targetPath);
        publishedIdentity = this.fs.lstatBigintSync(targetPath);
      } catch (error) {
        const code = errorCode(error);
        if (code === 'EEXIST') return 'EXISTS';
        if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EACCES') throw error;
        if (pathStat(this.fs, targetPath)) return 'EXISTS';
        options.onFallback?.();
        try {
          this.fs.renameSync(temporaryPath, targetPath);
          temporaryExists = false;
        } catch (renameError) {
          if (errorCode(renameError) === 'EEXIST') return 'EXISTS';
          throw renameError;
        }
        publishedIdentity = this.fs.lstatBigintSync(targetPath);
      }
      if (!sameFileIdentity(temporaryIdentity, publishedIdentity)) return 'TARGET_DRIFT';
      options.onPublished?.(publishedIdentity);
      if (temporaryExists) this.unlinkOwnedTemporary(temporaryPath, temporaryIdentity, options);
      temporaryExists = false;
      this.syncDirectory(path.dirname(targetPath));
      let targetAfter: Stat | null;
      let targetIdentityAfter: BigIntStats;
      try {
        targetAfter = pathStat(this.fs, targetPath);
        targetIdentityAfter = this.fs.lstatBigintSync(targetPath);
        if (
          !targetAfter?.isFile() || targetAfter.size !== copiedBytes ||
          (transferMode === 'COPY' && targetAfter.mtimeMs !== temporaryStat.mtimeMs) ||
          !sameFileIdentity(publishedIdentity, targetIdentityAfter) ||
          this.hashFile(targetPath) !== sourceDigest
        ) return 'TARGET_DRIFT';
      } catch {
        return 'TARGET_DRIFT';
      }

      let sourceAfter: Stat | null;
      let identityAfter: BigIntStats;
      try {
        sourceAfter = pathStat(this.fs, sourcePath);
        identityAfter = this.fs.lstatBigintSync(sourcePath);
      } catch {
        return 'SOURCE_DRIFT';
      }
      if (
        !sourceAfter ||
        sourceAfter.size !== expected.size ||
        sourceAfter.mtimeMs !== expected.mtimeMs ||
        !sameFileIdentity(originalIdentity, identityAfter)
      ) return 'SOURCE_DRIFT';
      if (transferMode === 'COPY') return 'MOVED';
      this.fs.unlinkSync(sourcePath);
      return 'MOVED';
    } finally {
      if (temporaryDescriptor !== undefined) {
        try {
          this.fs.closeSync(temporaryDescriptor);
        } catch {
          // Preserve the original transfer error.
        }
      }
      if (sourceDescriptor !== undefined) {
        try {
          this.fs.closeSync(sourceDescriptor);
        } catch {
          // Preserve the original transfer error.
        }
      }
      if (temporaryExists && temporaryIdentity) this.unlinkOwnedTemporary(temporaryPath, temporaryIdentity, options);
    }
  }

  private copyNoReplace(
    sourcePath: string,
    targetPath: string,
    expectedSource?: Stat,
    options: MoveOptions = {},
  ): MoveNoReplaceResult {
    let sourceIdentity: BigIntStats;
    try {
      sourceIdentity = this.fs.lstatBigintSync(sourcePath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return 'CHANGED';
      throw error;
    }
    if (options.expectedSourceIdentity && !hasIdentity(options.expectedSourceIdentity, sourceIdentity)) return 'CHANGED';
    const sourceStat = pathStat(this.fs, sourcePath);
    if (!sourceStat?.isFile()) return 'CHANGED';
    if (expectedSource && (
      sourceStat.size !== expectedSource.size || sourceStat.mtimeMs !== expectedSource.mtimeMs
    )) return 'CHANGED';
    return this.copyForTransfer(sourcePath, targetPath, expectedSource ?? sourceStat, sourceIdentity, {
      ...options,
      onPrepared: options.onPrepared,
    }, 'COPY');
  }

  private hardlinkNoReplace(
    sourcePath: string,
    targetPath: string,
    expectedSource?: Stat,
    options: MoveOptions = {},
  ): MoveNoReplaceResult {
    let sourceIdentity: BigIntStats;
    try {
      sourceIdentity = this.fs.lstatBigintSync(sourcePath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return 'CHANGED';
      throw error;
    }
    if (options.expectedSourceIdentity && !hasIdentity(options.expectedSourceIdentity, sourceIdentity)) return 'CHANGED';
    const sourceStat = pathStat(this.fs, sourcePath);
    if (!sourceStat?.isFile()) return 'CHANGED';
    if (expectedSource && (
      sourceStat.size !== expectedSource.size || sourceStat.mtimeMs !== expectedSource.mtimeMs
    )) return 'CHANGED';

    const prepared = {
      identity: sourceIdentity,
      size: sourceStat.size,
      modifiedAtMs: sourceStat.mtimeMs,
    };
    options.onPrepared?.(prepared);
    try {
      this.fs.linkSync(sourcePath, targetPath);
    } catch (error) {
      if (errorCode(error) === 'EEXIST') return 'EXISTS';
      throw error;
    }

    let createdTarget: BigIntStats;
    try {
      createdTarget = this.fs.lstatBigintSync(targetPath);
    } catch (error) {
      throw error;
    }
    if (!createdTarget.isFile() || !sameFileIdentity(sourceIdentity, createdTarget)) return 'TARGET_DRIFT';
    const removeCreatedTarget = (): void => {
      try {
        const currentTarget = this.fs.lstatBigintSync(targetPath);
        const currentSource = this.fs.lstatBigintSync(sourcePath);
        if (sameCreatedLink(createdTarget, currentTarget) && sameFileIdentity(sourceIdentity, currentSource)) {
          this.fs.unlinkSync(targetPath);
        }
      } catch {
        // Preserve a target whose identity cannot be proven to be the link created here.
      }
    };
    try {
      options.onPublished?.(createdTarget);
    } catch (error) {
      removeCreatedTarget();
      throw error;
    }

    let sourceAfter: Stat | null;
    let targetAfter: Stat | null;
    let sourceIdentityAfter: BigIntStats;
    let targetIdentityAfter: BigIntStats;
    try {
      sourceAfter = pathStat(this.fs, sourcePath);
      targetAfter = pathStat(this.fs, targetPath);
      sourceIdentityAfter = this.fs.lstatBigintSync(sourcePath);
      targetIdentityAfter = this.fs.lstatBigintSync(targetPath);
    } catch {
      return 'SOURCE_DRIFT';
    }
    if (
      !sourceAfter || sourceAfter.size !== prepared.size || sourceAfter.mtimeMs !== prepared.modifiedAtMs ||
      !sameFileIdentity(sourceIdentity, sourceIdentityAfter)
    ) return 'SOURCE_DRIFT';
    if (
      !targetAfter?.isFile() || targetAfter.size !== prepared.size || targetAfter.mtimeMs !== prepared.modifiedAtMs ||
      !sameCreatedLink(createdTarget, targetIdentityAfter)
    ) return 'TARGET_DRIFT';
    return 'MOVED';
  }

  private unlinkOwnedTemporary(temporaryPath: string, identity: BigIntStats, options: MoveOptions): void {
    try {
      const current = this.fs.lstatBigintSync(temporaryPath);
      if (!sameFileIdentity(identity, current)) return;
      this.fs.unlinkSync(temporaryPath);
      options.onTemporaryRemoved?.(temporaryPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') options.onTemporaryRemoved?.(temporaryPath);
    }
  }

  private sameStemOnFilesystem(leftPath: string, rightPath: string): boolean {
    const left = path.parse(leftPath);
    const right = path.parse(rightPath);
    try {
      if (!sameFileIdentity(
        this.fs.statBigintSync(left.dir),
        this.fs.statBigintSync(right.dir),
      )) return false;
    } catch {
      return false;
    }
    if (left.name === right.name) return true;
    if (left.name.toLowerCase() !== right.name.toLowerCase()) return false;

    let rightIdentity: BigIntStats;
    let directoryNames: string[];
    try {
      rightIdentity = this.fs.lstatBigintSync(rightPath);
      directoryNames = this.fs.readdirSync(left.dir);
    } catch {
      return false;
    }
    for (const name of directoryNames) {
      const candidate = path.parse(name);
      if (candidate.name !== left.name || !SUPPORTED_AUDIO_EXTENSIONS.has(candidate.ext.toLowerCase())) continue;
      try {
        if (!sameFileIdentity(this.fs.lstatBigintSync(path.join(left.dir, name)), rightIdentity)) return false;
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') return false;
      }
    }
    return true;
  }

  private sidecarPaths(audioPath: string): string[] {
    const parsed = path.parse(audioPath);
    return this.fs.readdirSync(parsed.dir)
      .map((name) => path.join(parsed.dir, name))
      .filter((filePath) => {
        const entry = path.parse(filePath);
        return ['.lrc', '.txt'].includes(entry.ext.toLowerCase()) &&
          this.sameStemOnFilesystem(filePath, audioPath) &&
          this.fs.lstatSync(filePath).isFile();
      })
      .sort();
  }

  private findAliasedTrackIds(
    entryKey: string,
    candidates: Array<Pick<TrackRow, 'id' | 'folderId' | 'relativePath'>>,
    folders: Map<string, FolderRow>,
  ): string[] {
    return candidates.flatMap((candidate) => {
      const folder = folders.get(candidate.folderId);
      if (!folder) return [];
      try {
        return this.entryKeyForPath(this.rowPath(candidate, folder)) === entryKey ? [candidate.id] : [];
      } catch {
        return [];
      }
    });
  }

  private async withBatchMutation<T>(batchId: string, action: () => Promise<T>): Promise<T> {
    if (this.activeBatchMutations.has(batchId)) {
      throw new LocalFolderError('文件操作批次正在修改，请稍后重试', 409);
    }
    this.activeBatchMutations.add(batchId);
    try {
      return await action();
    } finally {
      this.activeBatchMutations.delete(batchId);
    }
  }
  private persistBatchWarning(batchId: string, warnings: Set<string>, warning: string): void {
    warnings.add(warning);
    const batch = this.findBatch(batchId);
    const persisted = parseJson<string[]>(batch.warningsJson, []);
    if (persisted.includes(warning)) return;
    this.ctx.db.update(localFileOpBatches)
      .set({ warningsJson: JSON.stringify([...persisted, warning]) })
      .where(eq(localFileOpBatches.id, batchId)).run();
  }

  private persistTemporaryOwnership(itemId: string, ownership: TemporaryFileOwnership): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get()!;
    const entries = parseTemporaryFiles(row.temporaryFilesJson).filter((entry) => path.resolve(entry.path) !== path.resolve(ownership.path));
    entries.push(ownership);
    this.setItem(row, {
      temporaryFilesJson: serializeTemporaryJournal(entries, parseTargetSnapshot(row.temporaryFilesJson)),
    });
  }

  private removeTemporaryOwnership(itemId: string, temporaryPath: string): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get();
    if (!row) return;
    const entries = parseTemporaryFiles(row.temporaryFilesJson).filter((entry) => path.resolve(entry.path) !== path.resolve(temporaryPath));
    this.setItem(row, {
      temporaryFilesJson: serializeTemporaryJournal(entries, parseTargetSnapshot(row.temporaryFilesJson)),
    });
  }

  private persistTargetSnapshot(itemId: string, snapshot: PreparedTransferSnapshot): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get()!;
    const stored: StoredTargetSnapshot = {
      fileSizeBytes: snapshot.size,
      modifiedAtMs: snapshot.modifiedAtMs,
      ...(snapshot.contentSha256 ? { contentSha256: snapshot.contentSha256 } : {}),
    inodeKey: identityKey(snapshot.identity),
    published: false,
  };
    this.setItem(row, {
      ...(snapshot.contentSha256 ? { contentSha256: snapshot.contentSha256 } : {}),
      temporaryFilesJson: serializeTemporaryJournal(parseTemporaryFiles(row.temporaryFilesJson), stored),
    });
  }

  private publishTargetSnapshot(itemId: string, identity: BigIntStats): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get()!;
    const snapshot = parseTargetSnapshot(row.temporaryFilesJson);
    if (!snapshot || !hasIdentity(snapshot.inodeKey, identity)) return;
    this.setItem(row, {
      targetInodeKey: identityKey(identity),
      temporaryFilesJson: serializeTemporaryJournal(parseTemporaryFiles(row.temporaryFilesJson), {
        ...snapshot,
        published: true,
      }),
    });
  }

  private persistReconciledTargetSnapshot(
    row: ItemRow,
    target: Stat,
    identity: BigIntStats,
    contentSha256?: string,
  ): void {
    const current = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, row.id)).get()!;
    const snapshot: StoredTargetSnapshot = {
      fileSizeBytes: target.size,
      modifiedAtMs: target.mtimeMs,
      ...(contentSha256 ? { contentSha256 } : {}),
      inodeKey: identityKey(identity),
      published: true,
    };
    this.setItem(current, {
      targetInodeKey: identityKey(identity),
      temporaryFilesJson: serializeTemporaryJournal(parseTemporaryFiles(current.temporaryFilesJson), snapshot),
    });
  }

  private clearPreparedTargetSnapshot(itemId: string): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get()!;
    const snapshot = parseTargetSnapshot(row.temporaryFilesJson);
    if (!snapshot || snapshot.published) return;
    this.setItem(row, {
      targetInodeKey: null,
      temporaryFilesJson: serializeTemporaryJournal(parseTemporaryFiles(row.temporaryFilesJson), null),
    });
  }

  private targetSnapshot(row: ItemRow): StoredTargetSnapshot | null {
    return parseTargetSnapshot(row.temporaryFilesJson);
  }

  private persistSidecars(itemId: string, sidecars: StoredSidecar[]): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get()!;
    this.setItem(row, { sidecarsJson: JSON.stringify(sidecars) });
  }

  private publishSidecarTargetSnapshot(itemId: string, sourcePath: string, identity: BigIntStats): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get()!;
    const sidecars = parseSidecars(row.sidecarsJson).map((sidecar) => sidecar.sourcePath === sourcePath &&
      sidecar.targetIdentity === identityKey(identity)
      ? { ...sidecar, targetPublished: true }
      : sidecar);
    this.persistSidecars(itemId, sidecars);
  }

  private clearPreparedSidecarSnapshot(itemId: string, sourcePath: string): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get()!;
    const sidecars = parseSidecars(row.sidecarsJson).map((sidecar) => {
      if (sidecar.sourcePath !== sourcePath || sidecar.targetPublished) return sidecar;
      return {
        ...sidecar,
        targetIdentity: undefined,
        targetPublished: undefined,
        fileSizeBytes: undefined,
        modifiedAtMs: undefined,
        contentSha256: undefined,
      };
    });
    this.persistSidecars(itemId, sidecars);
  }

  private persistSidecarTargetSnapshot(
    itemId: string,
    sourcePath: string,
    snapshot: PreparedTransferSnapshot,
  ): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get()!;
    const sidecars = parseSidecars(row.sidecarsJson).map((sidecar) => sidecar.sourcePath === sourcePath
      ? {
          ...sidecar,
          targetIdentity: identityKey(snapshot.identity),
          targetPublished: false,
          fileSizeBytes: snapshot.size,
          modifiedAtMs: snapshot.modifiedAtMs,
          ...(snapshot.contentSha256 ? { contentSha256: snapshot.contentSha256 } : {}),
        }
      : sidecar);
    this.setItem(row, { sidecarsJson: JSON.stringify(sidecars) });
  }

  private setItem(row: ItemRow, patch: Partial<typeof localFileOpItems.$inferInsert>): ItemRow {
    this.ctx.db.update(localFileOpItems).set({ ...patch, updatedAt: Date.now() })
      .where(eq(localFileOpItems.id, row.id)).run();
    return this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, row.id)).get()!;
  }

  private refreshFolderStats(folderIds: Set<string>): void {
    const countTracks = this.ctx.sqlite.prepare(
      `SELECT COUNT(*) AS track_count,
              COALESCE(SUM(CASE WHEN lossless != 0 THEN 1 ELSE 0 END), 0) AS lossless_count,
              COALESCE(SUM(file_size_bytes), 0) AS total_size_bytes
       FROM local_music_tracks WHERE folder_id = ?`,
    );
    const updateFolder = this.ctx.sqlite.prepare(
      `UPDATE local_music_folders
       SET track_count = ?, lossless_count = ?, total_size_bytes = ? WHERE id = ?`,
    );
    for (const folderId of folderIds) {
      const counts = countTracks.get(folderId) as { track_count: number; lossless_count: number; total_size_bytes: number };
      updateFolder.run(counts.track_count, counts.lossless_count, counts.total_size_bytes, folderId);
    }
  }

  private cleanupEmptyDirectories(startPath: string, allowedRoot: string, removeRoot: boolean): void {
    const root = this.fs.realpathSync(allowedRoot);
    const registeredRoots = new Set<string>();
    for (const folder of this.ctx.db.select({ folderPath: localMusicFolders.folderPath }).from(localMusicFolders).all()) {
      try {
        registeredRoots.add(this.fs.realpathSync(folder.folderPath));
      } catch {
        // An unavailable registered root cannot match a directory being removed.
      }
    }
    let current = path.resolve(startPath);
    const resolvedRoot = path.resolve(allowedRoot);
    while (current === resolvedRoot || isWithin(resolvedRoot, current)) {
      if (current === resolvedRoot && !removeRoot) break;
      try {
        const real = this.fs.realpathSync(current);
        if ((real !== root && !isWithin(root, real)) || registeredRoots.has(real)) break;
        this.fs.rmdirSync(current);
      } catch (error) {
        const code = errorCode(error);
        if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT') break;
      }
      if (current === resolvedRoot) break;
      current = path.dirname(current);
    }
  }

  private samePhysicalEntry(leftPath: string, rightPath: string): boolean {
    if (path.basename(leftPath).normalize('NFC').toLowerCase() !== path.basename(rightPath).normalize('NFC').toLowerCase()) return false;
    try {
      const leftParent = this.fs.statBigintSync(path.dirname(leftPath));
      const rightParent = this.fs.statBigintSync(path.dirname(rightPath));
      return leftParent.isDirectory() && rightParent.isDirectory() &&
        leftParent.dev === rightParent.dev && leftParent.ino === rightParent.ino;
    } catch {
      return false;
    }
  }

  private findExistingCaseInsensitive(candidatePath: string): string | null {
    const resolved = path.resolve(candidatePath);
    const parsed = path.parse(resolved);
    const components = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
    let current = parsed.root;
    for (const component of components) {
      let names: string[];
      try {
        names = this.fs.readdirSync(current);
      } catch (error) {
        if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return null;
        throw error;
      }
      const existingName = names.find((name) => name === component) ?? names.find(
        (name) => name.normalize('NFC').toLowerCase() === component.normalize('NFC').toLowerCase(),
      );
      if (!existingName) return null;
      current = path.join(current, existingName);
    }
    return current;
  }

  private planOrganizeMoves(units: OrganizeMoveUnit[]): OrganizeMoveStep[] {
    const ids = units.map((unit) => unit.id);
    const unitsById = new Map(units.map((unit) => [unit.id, unit]));
    const sourceOwners = new Map<string, string>();
    for (const unit of units) {
      for (const pair of unit.pairs) {
        if (!pathStat(this.fs, pair.sourcePath)?.isFile()) continue;
        const sourceKey = normalizedPathKey(pair.sourcePath);
        const owner = sourceOwners.get(sourceKey);
        if (owner && owner !== unit.id) {
          throw new LocalFolderError('A physical source file was selected more than once', 400);
        }
        sourceOwners.set(sourceKey, unit.id);
      }
    }

    const dependencies = new Map(ids.map((id) => [id, new Set<string>()]));
    const dependents = new Map(ids.map((id) => [id, new Set<string>()]));
    for (const unit of units) {
      const unitDependencies = dependencies.get(unit.id)!;
      for (const pair of unit.pairs) {
        const owner = sourceOwners.get(normalizedPathKey(pair.targetPath));
        if (!owner || (owner === unit.id && path.resolve(pair.sourcePath) === path.resolve(pair.targetPath))) continue;
        unitDependencies.add(owner);
        dependents.get(owner)!.add(unit.id);
      }
    }

    const pending = new Set(ids);
    const inDegree = new Map(ids.map((id) => [id, dependencies.get(id)!.size]));
    const ready = ids.filter((id) => inDegree.get(id) === 0);
    const releasedSources = new Set<string>();
    const steps: OrganizeMoveStep[] = [];
    let readyIndex = 0;
    let stageScanIndex = 0;

    const releaseSources = (ownerId: string): void => {
      if (releasedSources.has(ownerId)) return;
      releasedSources.add(ownerId);
      for (const dependentId of dependents.get(ownerId)!) {
        const remainingDependencies = dependencies.get(dependentId)!;
        if (!remainingDependencies.delete(ownerId)) continue;
        const nextDegree = inDegree.get(dependentId)! - 1;
        inDegree.set(dependentId, nextDegree);
        if (nextDegree === 0) ready.push(dependentId);
      }
    };

    while (pending.size > 0) {
      while (readyIndex < ready.length) {
        const id = ready[readyIndex++]!;
        if (!pending.has(id) || inDegree.get(id) !== 0) continue;
        steps.push({ id, stage: false });
        pending.delete(id);
        releaseSources(id);
      }
      if (pending.size === 0) break;

      let toStage: OrganizeMoveUnit | undefined;
      while (stageScanIndex < ids.length) {
        const candidate = unitsById.get(ids[stageScanIndex++]!)!;
        if (pending.has(candidate.id) && !candidate.staged) {
          toStage = candidate;
          break;
        }
      }
      if (!toStage) throw new LocalFolderError('Unable to resolve the organize move dependency cycle', 409);
      steps.push({ id: toStage.id, stage: true });
      toStage.staged = true;
      releaseSources(toStage.id);
    }
    return steps;
  }

  private stagePathFor(sourcePath: string): string {
    let stagePath: string;
    do {
      stagePath = path.join(path.dirname(sourcePath), `.tunesync.stage.${crypto.randomBytes(8).toString('hex')}`);
    } while (pathStat(this.fs, stagePath));
    return stagePath;
  }

  private rememberOrganizeStage(
    itemId: string,
    sourcePath: string,
    targetPath: string,
    stagePath: string,
    sourceStat: Stat,
    sourceIdentity: BigIntStats,
    stageIdentity: BigIntStats,
  ): void {
    this.persistTemporaryOwnership(itemId, {
      path: stagePath,
      sourcePath,
      targetPath,
      device: String(stageIdentity.dev),
      inode: String(stageIdentity.ino),
      sourceDevice: String(sourceIdentity.dev),
      sourceInode: String(sourceIdentity.ino),
      sourceSize: sourceStat.size,
      sourceMtimeMs: sourceStat.mtimeMs,
    });
  }

  private resolveOwnedStage(row: ItemRow, pair: OrganizePathPair): { path: string; identity: string } | null {
    const expectedIdentity = pair.sidecar
      ? pair.sourcePath === pair.sidecar.targetPath
        ? pair.sidecar.targetIdentity ?? pair.sidecar.sourceIdentity
        : pair.sidecar.sourceIdentity
      : pair.sourcePath === row.targetPath
        ? row.targetInodeKey ?? row.inodeKey
        : row.inodeKey;
    const matchingOwnership = parseTemporaryFiles(row.temporaryFilesJson).filter((entry) =>
      path.basename(entry.path).startsWith('.tunesync.stage.') && (
        (path.resolve(entry.sourcePath) === path.resolve(pair.sourcePath) &&
          path.resolve(entry.targetPath) === path.resolve(pair.targetPath)) ||
        (path.resolve(entry.sourcePath) === path.resolve(pair.targetPath) &&
          path.resolve(entry.targetPath) === path.resolve(pair.sourcePath))
      ),
    );
    for (const ownership of matchingOwnership) {
      try {
        const identity = this.fs.lstatBigintSync(ownership.path);
        const ownedIdentity = `${ownership.device}:${ownership.inode}`;
        if (identity.isFile() && hasIdentity(ownedIdentity, identity)) {
          return { path: ownership.path, identity: ownedIdentity };
        }
      } catch {
        // A later journal record may describe the live stage.
      }
    }
    if (matchingOwnership.length > 0 || !expectedIdentity) return null;

    const directories = new Set([path.dirname(pair.sourcePath), path.dirname(pair.targetPath)]);
    for (const directory of directories) {
      let names: string[];
      try {
        names = this.fs.readdirSync(directory);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.startsWith('.tunesync.stage.')) continue;
        const candidate = path.join(directory, name);
        try {
          const identity = this.fs.lstatBigintSync(candidate);
          if (identity.isFile() && identityKey(identity) === expectedIdentity) {
            return { path: candidate, identity: expectedIdentity };
          }
        } catch {
          // Continue until a permitted journal identity is found.
        }
      }
    }
    return null;
  }

  async quarantineDuplicates(input: LocalFolderDedupQuarantineInput): Promise<LocalFileOperationMutationDto> {
    const quarantineDir = this.localFolders.getQuarantineDirectoryForOperation();
    const quarantineStat = this.fs.statBigintSync(quarantineDir);
    if (!quarantineStat.isDirectory()) throw new LocalFolderError('隔离路径不是文件夹', 400);

    const trackIds = input.items.map((item) => item.trackId);
    const keeperIds = new Set(input.keeperTrackIds);
    if (input.items.some((item) => !keeperIds.has(item.keeperTrackId))) {
      throw new LocalFolderError('隔离曲目的保留曲目集合不完整', 400);
    }
    if (trackIds.some((trackId) => keeperIds.has(trackId))) {
      throw new LocalFolderError('不能将任何保留曲目列入隔离名单', 400);
    }
    const folderRows = this.getFolderRows();
    const allIds = [...new Set([...trackIds, ...keeperIds])];
    const trackRows = this.selectTracksByIds(allIds);
    const tracks = new Map(trackRows.map((row) => [row.id, row]));
    const paths = new Map<string, string>();
    for (const id of allIds) {
      const row = tracks.get(id);
      const folder = row ? folderRows.get(row.folderId) : undefined;
      if (!row || !folder) throw new LocalFolderError('隔离曲目或保留曲目已不在索引中', 409);
      paths.set(id, this.rowPath(row, folder));
    }
    const entryKeys = new Map<string, string>();
    const entryErrors = new Map<string, string>();
    for (const id of allIds) {
      try {
        entryKeys.set(id, this.entryKey(paths.get(id)!));
      } catch (error) {
        const role = keeperIds.has(id) ? '保留曲目' : '重复曲目';
        entryErrors.set(id, this.unavailableEntryMessage(role, paths.get(id)!, error));
      }
    }
    const keeperEntryKeys = new Set([...keeperIds].flatMap((id) => entryKeys.has(id) ? [entryKeys.get(id)!] : []));
    const selectedEntryKeys = new Set<string>();
    for (const trackId of trackIds) {
      const key = entryKeys.get(trackId);
      if (!key) continue;
      if (keeperEntryKeys.has(key)) throw new LocalFolderError('不能隔离与保留曲目相同的物理目录项', 400);
      if (selectedEntryKeys.has(key)) throw new LocalFolderError('同一物理曲目不能重复列入隔离名单', 400);
      selectedEntryKeys.add(key);
    }

    const batchId = `lopb_${crypto.randomBytes(8).toString('hex')}`;
    const batchRoot = path.join(quarantineDir, batchId);
    const now = Date.now();
    const itemRows = input.items.map((requestItem) => {
      const track = tracks.get(requestItem.trackId)!;
      const folder = folderRows.get(track.folderId)!;
      const targetPath = path.resolve(batchRoot, folder.id, track.relativePath);
      if (!isWithin(batchRoot, targetPath)) throw new LocalFolderError('隔离目标路径无效', 400);
      return {
        id: `lopi_${crypto.randomBytes(8).toString('hex')}`,
        batchId,
        folderId: folder.id,
        folderName: folder.name,
        sourcePath: paths.get(track.id)!,
        targetPath,
        keeperPath: paths.get(requestItem.keeperTrackId)!,
        fileSizeBytes: requestItem.expectedFileSizeBytes,
        modifiedAtMs: requestItem.expectedModifiedAtMs,
        contentSha256: track.contentSha256,
        inodeKey: null,
        sidecarsJson: '[]',
        status: 'PENDING',
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
      };
    });

    this.ctx.sqlite.transaction(() => {
      this.ctx.db.insert(localFileOpBatches).values({
        id: batchId,
        kind: 'DEDUP_QUARANTINE',
        transferMode: 'MOVE',
        status: 'RUNNING',
        targetRootPath: batchRoot,
        optionsJson: JSON.stringify({ includeSidecars: input.includeSidecars, cleanupEmptyDirs: input.cleanupEmptyDirs }),
        warningsJson: '[]',
        totalItems: itemRows.length,
        movedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        restoredCount: 0,
        purgedCount: 0,
        createdAt: now,
        finishedAt: null,
      }).run();
      this.insertOperationItems(itemRows);
    })();

    return this.withBatchMutation(batchId, async () => {
    const selectedFileNames = new Set(trackIds.map((id) => path.basename(paths.get(id)!).toLowerCase()));
    const candidateRows = this.ctx.db.select({
      id: localMusicTracks.id,
      folderId: localMusicTracks.folderId,
      relativePath: localMusicTracks.relativePath,
      fileName: localMusicTracks.fileName,
    }).from(localMusicTracks).all();
    const aliasCandidatesByName = new Map<string, Array<Pick<TrackRow, 'id' | 'folderId' | 'relativePath'>>>();
    for (let index = 0; index < candidateRows.length; index += 1) {
      const candidate = candidateRows[index]!;
      const normalizedName = candidate.fileName.toLowerCase();
      if (selectedFileNames.has(normalizedName)) {
        const candidates = aliasCandidatesByName.get(normalizedName);
        if (candidates) candidates.push(candidate);
        else aliasCandidatesByName.set(normalizedName, [candidate]);
      }
      if ((index + 1) % 500 === 0) await setImmediate();
    }
    candidateRows.length = 0;
    const movedTrackIds = new Set<string>();
    const affectedFolderIds = new Set<string>();
    const batchWarnings = new Set<string>();
    for (let index = 0; index < input.items.length; index += 1) {
      const requestItem = input.items[index]!;
      const itemRow = itemRows[index]!;
      const track = tracks.get(requestItem.trackId)!;
      const keeperTrack = tracks.get(requestItem.keeperTrackId)!;
      const sourcePath = itemRow.sourcePath;
      const targetPath = itemRow.targetPath;
      const folder = folderRows.get(track.folderId)!;
      let status: 'MOVED' | 'SKIPPED' | 'FAILED' = 'FAILED';
      let message: string | null = null;
      let sidecars: StoredSidecar[] = [];
      let sourceStat: Stat | null = null;
      let sourceIdentityForHistory: BigIntStats | null = null;
      let sourceEntryKey = '';
      let sourceSharesKeeper = false;
      try {
        const admissionError = entryErrors.get(track.id) ?? entryErrors.get(keeperTrack.id);
        if (admissionError) {
          status = 'SKIPPED';
          message = admissionError;
        } else {
        const sourcePathStat = this.preflightFile(sourcePath);
        if (sourcePathStat?.isFile()) this.assertTrackPathWithinFolder(folder, sourcePath);
        sourceStat = this.readableFile(sourcePath);
        if (
          !sourceStat ||
          sourceStat.size <= 0 ||
          sourceStat.size !== requestItem.expectedFileSizeBytes ||
          sourceStat.mtimeMs !== requestItem.expectedModifiedAtMs ||
          track.fileSizeBytes !== requestItem.expectedFileSizeBytes ||
          track.modifiedAtMs !== requestItem.expectedModifiedAtMs
        ) {
          status = 'SKIPPED';
          message = '重复文件为空、缺失、不可读或自去重扫描后已变化，已跳过隔离。';
        } else {
          const keeperPath = paths.get(requestItem.keeperTrackId)!;
          const keeperFolder = folderRows.get(keeperTrack.folderId)!;
          try {
            sourceEntryKey = this.entryKey(sourcePath);
          } catch (error) {
            status = 'SKIPPED';
            message = this.unavailableEntryMessage('重复曲目', sourcePath, error);
          }
          let keeperEntryKey = '';
          if (status !== 'SKIPPED') {
            try {
              keeperEntryKey = this.entryKey(keeperPath);
            } catch (error) {
              status = 'SKIPPED';
              message = this.unavailableEntryMessage('保留曲目', keeperPath, error);
            }
          }
          if (status !== 'SKIPPED' && sourceEntryKey === keeperEntryKey) {
            status = 'SKIPPED';
            message = '重复曲目与保留曲目已指向同一物理目录项，已跳过隔离。';
          }
          const keeperPathStat = this.preflightFile(keeperPath);
          if (keeperPathStat?.isFile()) this.assertTrackPathWithinFolder(keeperFolder, keeperPath);
          const keeperStat = this.readableFile(keeperPath);
          if (status === 'SKIPPED') {
            // The physical directory entry became unavailable or aliased after admission.
          } else if (
            !keeperStat ||
            keeperStat.size <= 0 ||
            keeperStat.size !== requestItem.keeperExpectedFileSizeBytes ||
            keeperStat.mtimeMs !== requestItem.keeperExpectedModifiedAtMs ||
            keeperTrack.fileSizeBytes !== requestItem.keeperExpectedFileSizeBytes ||
            keeperTrack.modifiedAtMs !== requestItem.keeperExpectedModifiedAtMs
          ) {
            status = 'SKIPPED';
            message = '保留曲目缺失、不可读、为空或自扫描后已变化，已跳过隔离。';
          } else {
            let sourceIdentity: BigIntStats | null = null;
            let keeperIdentity: BigIntStats | null = null;
            try {
              sourceIdentity = this.fs.lstatBigintSync(sourcePath);
              keeperIdentity = this.fs.lstatBigintSync(keeperPath);
              sourceIdentityForHistory = sourceIdentity;
            } catch (error) {
              status = 'SKIPPED';
              message = `重复曲目或保留曲目无法验证（${errorCode(error) ?? 'UNKNOWN'}），已跳过隔离。`;
            }
            if (!sourceIdentity || !keeperIdentity) {
              status = 'SKIPPED';
            } else {
              sourceSharesKeeper = sameFileIdentity(sourceIdentity, keeperIdentity);
              const sourceHasOtherLinks = sourceIdentity.nlink > 1n;
              if ((sourceSharesKeeper || sourceHasOtherLinks) && sourceIdentity.dev !== quarantineStat.dev) {
                status = 'SKIPPED';
                message = sourceSharesKeeper
                  ? '不能跨文件系统隔离与保留曲目共享同一 inode 的硬链接。'
                  : '不能跨文件系统隔离与其他路径共享同一 inode 的硬链接。';
              }
            }
            if (status !== 'SKIPPED' && sourceIdentity) {
              const allKeeperPaths = [...keeperIds].map((id) => paths.get(id)!);
              const sidecarSources = input.includeSidecars
                ? this.sidecarPaths(sourcePath).filter((sidecarPath) =>
                    !allKeeperPaths.some((keeperPath) => this.sameStemOnFilesystem(sidecarPath, keeperPath)),
                  )
                : [];
              const aliasedTrackIds = this.findAliasedTrackIds(
                sourceEntryKey,
                aliasCandidatesByName.get(path.basename(sourcePath).toLowerCase()) ?? [],
                folderRows,
              );
              const sidecarPlan: StoredSidecar[] = sidecarSources.map((sidecarSource) => ({
                sourcePath: sidecarSource,
                targetPath: path.join(path.dirname(targetPath), path.relative(path.dirname(sourcePath), sidecarSource)),
                status: 'PENDING',
                sourceIdentity: identityKey(this.fs.lstatBigintSync(sidecarSource)),
              }));
              this.ensureDirectoriesWithinRoot(quarantineDir, path.dirname(targetPath));
              const itemBeforeMove = this.ctx.db.select().from(localFileOpItems)
                .where(eq(localFileOpItems.id, itemRow.id)).get()!;
              this.setItem(itemBeforeMove, {
                sidecarsJson: JSON.stringify(sidecarPlan),
                sourceTrackIdsJson: JSON.stringify(aliasedTrackIds),
              });
              sidecars = sidecarPlan.map((sidecar) => ({ ...sidecar }));
              this.setItem(itemBeforeMove, { inodeKey: sourceIdentity ? identityKey(sourceIdentity) : null });
              const persistFallbackWarning = () => this.persistBatchWarning(batchId, batchWarnings, HARDLINK_FALLBACK_WARNING);
              const moveResult = this.moveNoReplace(sourcePath, targetPath, sourceStat, {
                onFallback: persistFallbackWarning,
                onPrepared: (snapshot) => this.persistTargetSnapshot(itemRow.id, snapshot),
                onPublished: (identity) => {
                  const latestItem = this.ctx.db.select().from(localFileOpItems)
                    .where(eq(localFileOpItems.id, itemRow.id)).get()!;
                  const targetSnapshot = pathStat(this.fs, targetPath);
                  if (!targetSnapshot?.isFile()) throw new Error('Published quarantine target could not be verified');
                  this.persistReconciledTargetSnapshot(
                    latestItem,
                    targetSnapshot,
                    identity,
                    this.targetSnapshot(latestItem)?.contentSha256 ?? latestItem.contentSha256 ?? undefined,
                  );
                },
                allowCrossDeviceCopy: !(sourceSharesKeeper || sourceIdentity.nlink > 1n),
                onTemporaryOwned: (ownership) => this.persistTemporaryOwnership(itemRow.id, ownership),
                onTemporaryRemoved: (temporaryPath) => this.removeTemporaryOwnership(itemRow.id, temporaryPath),
              });
              if (moveResult === 'EXISTS') {
                status = 'SKIPPED';
                message = '隔离目标已存在，未覆盖现有文件。';
              } else if (moveResult === 'CHANGED') {
                status = 'SKIPPED';
                message = '重复文件在隔离落位时发生变化，已跳过隔离。';
              } else if (moveResult === 'SOURCE_DRIFT') {
                status = 'FAILED';
                message = '跨文件系统复制期间源文件发生变化；源文件与目标文件均已保留。';
              } else if (moveResult === 'TARGET_DRIFT') {
                status = 'FAILED';
                message = '跨文件系统移动落位后目标发生变化；源文件与当前目标均已保留。';
              } else {
                status = 'MOVED';
                movedTrackIds.add(track.id);
                for (const aliasId of aliasedTrackIds) {
                  movedTrackIds.add(aliasId);
                  const alias = tracks.get(aliasId) ?? this.ctx.db.select().from(localMusicTracks).where(eq(localMusicTracks.id, aliasId)).get();
                  if (alias) affectedFolderIds.add(alias.folderId);
                }
                affectedFolderIds.add(folder.id);
                const sidecarErrors: string[] = [];
                for (let sidecarIndex = 0; sidecarIndex < sidecarPlan.length; sidecarIndex += 1) {
                  const plannedSidecar = sidecarPlan[sidecarIndex]!;
                  const relativeSidecar = path.relative(path.dirname(sourcePath), plannedSidecar.sourcePath);
                  try {
                    const result = this.moveNoReplace(plannedSidecar.sourcePath, plannedSidecar.targetPath, undefined, {
                      onFallback: persistFallbackWarning,
                      onPublished: (identity) => {
                        const targetStat = pathStat(this.fs, plannedSidecar.targetPath);
                        sidecars[sidecarIndex] = {
                          ...plannedSidecar,
                          targetIdentity: identityKey(identity),
                          ...(targetStat?.isFile() ? {
                            fileSizeBytes: targetStat.size,
                            modifiedAtMs: targetStat.mtimeMs,
                          } : {}),
                        };
                        this.persistSidecars(itemRow.id, sidecars);
                      },
                      onTemporaryOwned: (ownership) => this.persistTemporaryOwnership(itemRow.id, ownership),
                      onTemporaryRemoved: (temporaryPath) => this.removeTemporaryOwnership(itemRow.id, temporaryPath),
                    });
                    if (result === 'MOVED') {
                      sidecars[sidecarIndex] = { ...sidecars[sidecarIndex]!, status: 'MOVED' };
                    } else if (result === 'EXISTS') {
                      sidecars[sidecarIndex] = { ...plannedSidecar, status: 'SKIPPED' };
                      sidecarErrors.push(`伴随文件目标已存在，未覆盖现有文件：${relativeSidecar}`);
                    } else if (result === 'SOURCE_DRIFT') {
                      sidecars[sidecarIndex] = { ...plannedSidecar, status: 'FAILED' };
                      sidecarErrors.push(`伴随文件跨文件系统复制期间发生变化，源文件与目标文件均已保留：${relativeSidecar}`);
                    } else if (result === 'TARGET_DRIFT') {
                      sidecars[sidecarIndex] = { ...plannedSidecar, status: 'FAILED' };
                      sidecarErrors.push(`伴随文件目标落位后发生变化，源文件与当前目标均已保留：${relativeSidecar}`);
                    } else {
                      sidecars[sidecarIndex] = { ...plannedSidecar, status: 'SKIPPED' };
                      sidecarErrors.push(`伴随文件在迁移时发生变化，已跳过：${relativeSidecar}`);
                    }
                  } catch (error) {
                    try {
                      const sourceAfter = this.fs.lstatBigintSync(plannedSidecar.sourcePath);
                      const targetAfter = this.fs.lstatBigintSync(plannedSidecar.targetPath);
                      if (targetAfter.isFile() && sameFileIdentity(sourceAfter, targetAfter)) {
                        sidecars[sidecarIndex] = { ...sidecars[sidecarIndex]!, status: 'MOVED' };
                      }
                    } catch {
                      // Preserve uncertain sidecar state for manual review.
                    }
                    if (sidecars[sidecarIndex]?.status === 'PENDING') {
                      sidecars[sidecarIndex] = { ...sidecars[sidecarIndex]!, status: 'FAILED' };
                    }
                    sidecarErrors.push(`伴随文件迁移失败（${errorCode(error) ?? 'UNKNOWN'}）：${relativeSidecar}`);
                  }
                  const currentItem = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemRow.id)).get()!;
                  this.setItem(currentItem, { sidecarsJson: JSON.stringify(sidecars) });
                }
                if (sidecarErrors.length > 0) {
                  message = sidecarErrors.join('; ');
                  for (const warning of sidecarErrors) batchWarnings.add(warning);
                }
                if (input.cleanupEmptyDirs) this.cleanupEmptyDirectories(path.dirname(sourcePath), folder.folderPath, false);
              }
            }
          }
        }
        }
      } catch (error) {
        if (errorCode(error) === 'EXDEV' && sourceIdentityForHistory &&
          (sourceSharesKeeper || sourceIdentityForHistory.nlink > 1n)) {
          status = 'SKIPPED';
          message = sourceSharesKeeper
            ? '不能跨文件系统隔离与保留曲目共享同一 inode 的硬链接。'
            : '不能跨文件系统隔离与其他路径共享同一 inode 的硬链接。';
        } else {
          status = 'FAILED';
          message = operationFailureMessage(error);
        }
      }
      if (status !== 'MOVED') {
        sidecars = sidecars.map((sidecar) => sidecar.status === 'PENDING' ? { ...sidecar, status: 'SKIPPED' } : sidecar);
      }
      const currentItem = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemRow.id)).get()!;
      this.setItem(currentItem, {
        status,
        errorMessage: message,
        inodeKey: sourceIdentityForHistory ? `${sourceIdentityForHistory.dev}:${sourceIdentityForHistory.ino}` : null,
        sidecarsJson: JSON.stringify(sidecars),
      });
      if ((index + 1) % 10 === 0) await setImmediate();
      if (status === 'SKIPPED' && message) batchWarnings.add(message);
      if (status === 'FAILED' && message) batchWarnings.add(message);
    }

    if (movedTrackIds.size > 0) {
      this.deleteTracksByIds([...movedTrackIds]);
      this.refreshFolderStats(affectedFolderIds);
    }
    const results = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.batchId, batchId)).all();
    const movedCount = results.filter((row) => row.status === 'MOVED').length;
    const skippedCount = results.filter((row) => row.status === 'SKIPPED').length;
    const failedCount = results.filter((row) => row.status === 'FAILED').length;
    const status = movedCount === results.length && batchWarnings.size === 0
      ? 'COMPLETED'
      : movedCount === 0 && failedCount === results.length
        ? 'FAILED'
        : 'PARTIAL';
    this.ctx.db.update(localFileOpBatches).set({
      status,
      movedCount,
      skippedCount,
      failedCount,
      warningsJson: JSON.stringify([...batchWarnings]),
      finishedAt: Date.now(),
    }).where(eq(localFileOpBatches.id, batchId)).run();
    return this.getOperation(batchId);
    });
  }

  async organizeTracks(input: OrganizeInput): Promise<LocalFileOperationMutationDto> {
    const trackIds = input.items.map((item) => item.trackId);
    const rows = this.selectTracksByIds(trackIds);
    const tracks = new Map(rows.map((row) => [row.id, row]));
    if (tracks.size !== trackIds.length) throw new LocalFolderError('A selected track is no longer indexed', 409);
    const folders = this.getFolderRows();
    const targetRootPath = input.locationMode === 'CONSOLIDATE' ? path.resolve(input.targetRootPath!) : null;
    if (targetRootPath) {
      this.localFolders.assertPathDoesNotOverlapQuarantine(targetRootPath);
      try {
        this.fs.mkdirSync(targetRootPath, { recursive: true });
        if (!this.fs.statSync(targetRootPath).isDirectory()) throw new Error('Target root is not a directory');
      } catch (error) {
        throw new LocalFolderError(`Cannot create the target root: ${errorMessage(error)}`, 400);
      }
    }

    const targetKeys = new Set<string>();
    const sourceEntryKeys = new Set<string>();
    const candidateRows = this.ctx.db.select({
      id: localMusicTracks.id,
      folderId: localMusicTracks.folderId,
      relativePath: localMusicTracks.relativePath,
    }).from(localMusicTracks).all();
    const now = Date.now();
    const batchId = `lopb_${crypto.randomBytes(8).toString('hex')}`;
    const orderedItems = [...input.items].sort((left, right) => {
      const leftTrack = tracks.get(left.trackId)!;
      const rightTrack = tracks.get(right.trackId)!;
      const leftFolder = folders.get(leftTrack.folderId)!;
      const rightFolder = folders.get(rightTrack.folderId)!;
      return path.resolve(leftFolder.folderPath, leftTrack.relativePath)
        .localeCompare(path.resolve(rightFolder.folderPath, rightTrack.relativePath));
    });
    const claimedSidecarEntries = new Set<string>();
    const itemRows = orderedItems.map((requestItem) => {
      const track = tracks.get(requestItem.trackId)!;
      const folder = folders.get(track.folderId);
      if (!folder || !input.folderIds.includes(folder.id) || (input.trackIds && !input.trackIds.includes(track.id))) {
        throw new LocalFolderError('A selected track is outside the requested Local Music Folders', 400);
      }
      if (
        requestItem.expectedFileSizeBytes !== track.fileSizeBytes ||
        requestItem.expectedModifiedAtMs !== track.modifiedAtMs
      ) throw new LocalFolderError('The organize preview is stale; preview the selected tracks again', 409);
      const sourcePath = this.rowPath(track, folder);
      const targetPath = path.resolve(requestItem.targetPath);
      const allowedRoot = targetRootPath ?? path.resolve(folder.folderPath);
      if (targetPath === allowedRoot || !isWithin(allowedRoot, targetPath)) {
        throw new LocalFolderError('The requested target path is outside its allowed root', 400);
      }
      const targetKey = normalizedPathKey(targetPath);
      if (targetKeys.has(targetKey)) throw new LocalFolderError('Multiple organize items target the same path', 400);
      targetKeys.add(targetKey);

      let inodeKey: string | null = null;
      let sourceTrackIds = [track.id];
      try {
        const sourceStat = this.readableFile(sourcePath);
        if (sourceStat?.isFile()) {
          const identity = this.fs.lstatBigintSync(sourcePath);
          inodeKey = identityKey(identity);
          const entryKey = this.entryKeyForPath(sourcePath);
          if (sourceEntryKeys.has(entryKey)) throw new LocalFolderError('A physical source file was selected more than once', 400);
          sourceEntryKeys.add(entryKey);
          sourceTrackIds = this.findAliasedTrackIds(entryKey, candidateRows, folders);
        }
      } catch (error) {
        if (error instanceof LocalFolderError) throw error;
        if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTDIR') throw error;
      }

      const sidecars: StoredSidecar[] = [];
      if (input.includeSidecars) {
        try {
          for (const sidecarPath of this.sidecarPaths(sourcePath)) {
            const entryKey = this.entryKeyForPath(sidecarPath);
            if (input.transferMode === 'MOVE') {
              if (claimedSidecarEntries.has(entryKey)) continue;
              claimedSidecarEntries.add(entryKey);
            }
            const sidecarStat = pathStat(this.fs, sidecarPath);
            if (!sidecarStat?.isFile()) continue;
            const extension = path.extname(sidecarPath);
            const targetParsed = path.parse(targetPath);
            sidecars.push({
              sourcePath: sidecarPath,
              targetPath: path.join(targetParsed.dir, `${targetParsed.name}${extension}`),
              status: 'PENDING',
              sourceIdentity: identityKey(this.fs.lstatBigintSync(sidecarPath)),
              sourceFileSizeBytes: sidecarStat.size,
              sourceModifiedAtMs: sidecarStat.mtimeMs,
            });
          }
        } catch (error) {
          if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTDIR') throw error;
        }
      }
      return {
        id: `lopi_${crypto.randomBytes(8).toString('hex')}`,
        batchId,
        folderId: folder.id,
        folderName: folder.name,
        sourcePath,
        targetPath,
        keeperPath: null,
        fileSizeBytes: requestItem.expectedFileSizeBytes,
        modifiedAtMs: requestItem.expectedModifiedAtMs,
        contentSha256: track.contentSha256,
        inodeKey,
        targetInodeKey: null,
        sidecarsJson: JSON.stringify(sidecars),
        temporaryFilesJson: '[]',
        sourceTrackIdsJson: JSON.stringify(sourceTrackIds),
        status: 'PENDING',
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
      };
    });

    this.ctx.sqlite.transaction(() => {
      this.ctx.db.insert(localFileOpBatches).values({
        id: batchId,
        kind: 'ORGANIZE_RENAME',
        transferMode: input.transferMode,
        status: 'RUNNING',
        targetRootPath,
        optionsJson: JSON.stringify({
          locationMode: input.locationMode,
          template: input.template,
          includeSidecars: input.includeSidecars,
          cleanupEmptyDirs: input.cleanupEmptyDirs,
          registerTargetFolderIfMissing: input.registerTargetFolderIfMissing,
        }),
        warningsJson: '[]',
        totalItems: itemRows.length,
        movedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        restoredCount: 0,
        purgedCount: 0,
        createdAt: now,
        finishedAt: null,
      }).run();
      this.insertOperationItems(itemRows);
    })();

    return this.withBatchMutation(batchId, async () => {
      const warnings = new Set<string>();
      const folderRows = this.getFolderRows();
      const units = itemRows.map((row): OrganizeMoveUnit => ({
        id: row.id,
        row,
        staged: false,
        pairs: [
          { sourcePath: row.sourcePath, targetPath: row.targetPath, sourceIdentity: row.inodeKey ?? undefined },
          ...parseSidecars(row.sidecarsJson).map((sidecar) => ({
            sourcePath: sidecar.sourcePath,
            targetPath: sidecar.targetPath,
            sourceIdentity: sidecar.sourceIdentity,
            sidecar,
          })),
        ],
      }));
      const unitsById = new Map(units.map((unit) => [unit.id, unit]));
      const schedule = input.transferMode === 'MOVE'
        ? this.planOrganizeMoves(units)
        : units.map((unit) => ({ id: unit.id, stage: false }));
      const refreshPaths: string[] = [];
      const affectedFolderIds = new Set<string>();

      const stagePair = (unit: OrganizeMoveUnit, pair: OrganizePathPair): void => {
        let sourceStat: Stat | null;
        let sourceIdentity: BigIntStats;
        try {
          sourceStat = this.readableFile(pair.sourcePath);
          if (!sourceStat) return;
          if (!pair.sidecar && (
            sourceStat.size !== unit.row.fileSizeBytes ||
            sourceStat.mtimeMs !== unit.row.modifiedAtMs
          )) return;
          sourceIdentity = this.fs.lstatBigintSync(pair.sourcePath);
        } catch {
          return;
        }
        try {
          const stagePath = this.stagePathFor(pair.sourcePath);
          const result = this.moveNoReplace(pair.sourcePath, stagePath, pair.sidecar ? undefined : sourceStat, {
            onFallback: () => this.persistBatchWarning(batchId, warnings, HARDLINK_FALLBACK_WARNING),
            onPublished: (identity) => this.rememberOrganizeStage(
              unit.row.id,
              pair.sourcePath,
              pair.targetPath,
              stagePath,
              sourceStat!,
              sourceIdentity,
              identity,
            ),
            onTemporaryOwned: (ownership) => this.persistTemporaryOwnership(unit.row.id, ownership),
            onTemporaryRemoved: (temporaryPath) => this.removeTemporaryOwnership(unit.row.id, temporaryPath),
          });
          if (result !== 'MOVED') {
            this.persistBatchWarning(batchId, warnings, `Unable to stage ${path.basename(pair.sourcePath)} safely (${result}).`);
          }
        } catch (error) {
          this.persistBatchWarning(batchId, warnings, `Unable to stage ${path.basename(pair.sourcePath)} safely (${errorCode(error) ?? 'UNKNOWN'}).`);
        }
      };

      const movePair = (unit: OrganizeMoveUnit, pair: OrganizePathPair): MoveNoReplaceResult => {
        const currentRow = this.ctx.db.select().from(localFileOpItems)
          .where(eq(localFileOpItems.id, unit.row.id)).get()!;
        const stagedPath = this.resolveOwnedStage(currentRow, pair);
        const sourcePath = stagedPath?.path ?? pair.sourcePath;
        const sourceStat = pathStat(this.fs, sourcePath);
        if (!sourceStat?.isFile()) return 'CHANGED';
        if (!pair.sidecar && (
          sourceStat.size !== currentRow.fileSizeBytes || sourceStat.mtimeMs !== currentRow.modifiedAtMs
        )) return 'CHANGED';
        const existingTarget = this.findExistingCaseInsensitive(pair.targetPath);
        if (existingTarget && (
          input.transferMode !== 'MOVE' || !this.samePhysicalEntry(existingTarget, sourcePath)
        )) return 'EXISTS';
        const expectedSource = pair.sidecar && input.transferMode === 'MOVE' ? undefined : sourceStat;
        let publicationConfirmed = false;
        const options: MoveOptions = {
          ...(stagedPath ? { expectedSourceIdentity: stagedPath.identity } :
            input.transferMode !== 'MOVE' && pair.sourceIdentity ? { expectedSourceIdentity: pair.sourceIdentity } : {}),
          onFallback: () => this.persistBatchWarning(batchId, warnings, HARDLINK_FALLBACK_WARNING),
          onPrepared: input.transferMode === 'MOVE'
            ? undefined
            : (snapshot) => {
                if (pair.sidecar) {
                  this.persistSidecarTargetSnapshot(unit.row.id, pair.sidecar.sourcePath, snapshot);
                } else {
                  this.persistTargetSnapshot(unit.row.id, snapshot);
                }
              },
          onPublished: (identity) => {
            publicationConfirmed = true;
            if (input.transferMode === 'MOVE') {
              const latestRow = this.ctx.db.select().from(localFileOpItems)
                .where(eq(localFileOpItems.id, unit.row.id)).get()!;
              if (pair.sidecar) {
                const sidecars = parseSidecars(latestRow.sidecarsJson).map((sidecar) =>
                  sidecar.sourcePath === pair.sidecar!.sourcePath
                    ? { ...sidecar, targetIdentity: identityKey(identity) }
                    : sidecar,
                );
                this.persistSidecars(unit.row.id, sidecars);
              } else {
                this.setItem(latestRow, { targetInodeKey: identityKey(identity) });
              }
                    } else if (pair.sidecar) {
              this.publishSidecarTargetSnapshot(unit.row.id, pair.sidecar.sourcePath, identity);
            } else {
              this.publishTargetSnapshot(unit.row.id, identity);
            }
          },
          onTemporaryOwned: (ownership) => this.persistTemporaryOwnership(unit.row.id, ownership),
          onTemporaryRemoved: (temporaryPath) => this.removeTemporaryOwnership(unit.row.id, temporaryPath),
        };
        let result: MoveNoReplaceResult;
        try {
          result = input.transferMode === 'MOVE'
            ? this.moveNoReplace(sourcePath, pair.targetPath, expectedSource, options)
            : input.transferMode === 'COPY'
              ? this.copyNoReplace(sourcePath, pair.targetPath, expectedSource, options)
              : this.hardlinkNoReplace(sourcePath, pair.targetPath, expectedSource, options);
        } catch (error) {
          if (input.transferMode !== 'MOVE' && !publicationConfirmed) {
            if (pair.sidecar) this.clearPreparedSidecarSnapshot(unit.row.id, pair.sidecar.sourcePath);
            else this.clearPreparedTargetSnapshot(unit.row.id);
          }
          throw error;
        }
        if (input.transferMode !== 'MOVE' && !publicationConfirmed) {
          if (pair.sidecar) this.clearPreparedSidecarSnapshot(unit.row.id, pair.sidecar.sourcePath);
          else this.clearPreparedTargetSnapshot(unit.row.id);
        }
        if (result === 'MOVED' && path.basename(sourcePath).startsWith('.tunesync.stage.')) {
          this.removeTemporaryOwnership(unit.row.id, sourcePath);
        }
        return result;
      };

      for (const step of schedule) {
        const unit = unitsById.get(step.id)!;
        if (step.stage) {
          for (const pair of unit.pairs) stagePair(unit, pair);
          continue;
        }

        let status: ItemRow['status'] = 'FAILED';
        let message: string | null = null;
        try {
          const folder = folderRows.get(unit.row.folderId ?? '');
          if (!folder) throw new LocalFolderError('The source Local Music Folder no longer exists', 409);
          const allowedRoot = targetRootPath ?? path.resolve(folder.folderPath);
          this.ensureDirectoriesWithinRoot(allowedRoot, path.dirname(unit.row.targetPath));
          const audioPair = unit.pairs[0]!;
          const currentRow = this.ctx.db.select().from(localFileOpItems)
            .where(eq(localFileOpItems.id, unit.row.id)).get()!;
          const stagedAudio = this.resolveOwnedStage(currentRow, audioPair);
          const audioResult = movePair(unit, audioPair);
          if (audioResult === 'MOVED') {
            status = 'MOVED';
            refreshPaths.push(unit.row.targetPath);
            const currentItem = this.ctx.db.select().from(localFileOpItems)
              .where(eq(localFileOpItems.id, unit.row.id)).get()!;
            if (input.transferMode === 'MOVE') {
              this.removeMovedSourceFromIndex(currentItem, folderRows, affectedFolderIds);
            }
            const sidecarErrors: string[] = [];
            const updatedSidecars = parseSidecars(currentItem.sidecarsJson);
            for (let index = 0; index < updatedSidecars.length; index += 1) {
              const sidecar = updatedSidecars[index]!;
              const sidecarPair = unit.pairs.find((pair) => pair.sidecar?.sourcePath === sidecar.sourcePath)!;
              try {
                const sidecarTargetParent = path.dirname(sidecar.targetPath);
                this.ensureDirectoriesWithinRoot(allowedRoot, sidecarTargetParent);
                const result = movePair(unit, sidecarPair);
                if (result === 'MOVED') {
                  updatedSidecars[index] = { ...sidecar, status: 'MOVED' };
                } else {
                  updatedSidecars[index] = { ...sidecar, status: result === 'EXISTS' ? 'SKIPPED' : 'FAILED' };
                  sidecarErrors.push(`Sidecar transfer did not complete (${result}): ${path.basename(sidecar.sourcePath)}`);
                }
              } catch (error) {
                updatedSidecars[index] = { ...sidecar, status: 'FAILED' };
                sidecarErrors.push(`Sidecar transfer failed: ${path.basename(sidecar.sourcePath)} (${errorCode(error) ?? 'UNKNOWN'}).`);
              }
              const latestSidecars = parseSidecars(this.ctx.db.select().from(localFileOpItems)
                .where(eq(localFileOpItems.id, unit.row.id)).get()!.sidecarsJson);
              updatedSidecars[index] = {
                ...latestSidecars[index]!,
                status: updatedSidecars[index]!.status,
              };
              this.persistSidecars(unit.row.id, updatedSidecars);
            }
            if (sidecarErrors.length > 0) message = sidecarErrors.join('; ');
            if (input.transferMode === 'MOVE' && input.cleanupEmptyDirs) {
              this.cleanupEmptyDirectories(path.dirname(unit.row.sourcePath), folder.folderPath, false);
            }
          } else if (audioResult === 'EXISTS' || audioResult === 'CHANGED') {
            status = stagedAudio ? 'FAILED' : 'SKIPPED';
            message = stagedAudio
              ? 'The staged track could not be placed; its owned stage file has been preserved for Restore.'
              : audioResult === 'EXISTS'
                ? input.transferMode === 'MOVE'
                  ? 'The target path became occupied; the existing file was not overwritten.'
                  : 'The target already exists; no file was overwritten.'
                : input.transferMode === 'MOVE'
                  ? 'The source track changed or disappeared after preview; it was not moved.'
                  : 'The source track changed or disappeared after preview; no file was transferred.';
          } else {
            status = 'FAILED';
            message = audioResult === 'SOURCE_DRIFT'
              ? input.transferMode === 'COPY'
                ? 'The source changed during the copy; both source and target were retained.'
                : input.transferMode === 'HARDLINK'
                  ? 'The source changed during hardlink creation; both paths were retained.'
                  : 'The source changed during a cross-device move; both source and target were retained.'
              : audioResult === 'TARGET_DRIFT'
                ? input.transferMode === 'COPY'
                  ? 'The copied target changed before transfer completed; both paths were retained.'
                  : input.transferMode === 'HARDLINK'
                    ? 'The hardlink target changed before transfer completed; both paths were retained.'
                    : 'The target changed during a cross-device move; both paths were retained.'
                : input.transferMode === 'MOVE'
                  ? `The track move failed (${audioResult}).`
                  : `The track ${input.transferMode.toLowerCase()} failed (${audioResult}).`;
          }
        } catch (error) {
          status = 'FAILED';
          message = input.transferMode === 'MOVE'
            ? operationFailureMessage(error)
            : transferFailureMessage(error, input.transferMode);
        }
        const currentItem = this.ctx.db.select().from(localFileOpItems)
          .where(eq(localFileOpItems.id, unit.row.id)).get()!;
        const currentAudioStage = this.resolveOwnedStage(currentItem, { sourcePath: currentItem.sourcePath, targetPath: currentItem.targetPath });
        if (input.transferMode === 'MOVE' && currentAudioStage && !pathStat(this.fs, currentItem.sourcePath)) {
          this.removeMovedSourceFromIndex(currentItem, folderRows, affectedFolderIds);
        }
        this.setItem(currentItem, { status, errorMessage: message });
        if (message) this.persistBatchWarning(batchId, warnings, message);
      }

      this.refreshFolderStats(affectedFolderIds);
      if (refreshPaths.length > 0 && input.locationMode === 'CONSOLIDATE' && input.registerTargetFolderIfMissing && targetRootPath) {
        const alreadyRegistered = this.localFolders.listFolders().some((folder) => {
          try {
            const targetStat = this.fs.statBigintSync(targetRootPath);
            const folderStat = this.fs.statBigintSync(folder.folderPath);
            return targetStat.isDirectory() && folderStat.isDirectory() &&
              targetStat.dev === folderStat.dev && targetStat.ino === folderStat.ino;
          } catch (error) {
            if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return false;
            throw error;
          }
        });
        if (!alreadyRegistered) {
          try {
            await this.localFolders.addFolder({
              name: path.basename(targetRootPath) || targetRootPath,
              folderPath: targetRootPath,
              scanImmediately: false,
            });
          } catch (error) {
            const failure = input.transferMode === 'MOVE'
              ? operationFailureMessage(error)
              : transferFailureMessage(error, input.transferMode);
            this.persistBatchWarning(batchId, warnings, `Target Local Music Folder registration failed: ${failure}`);
          }
        }
      }
      if (refreshPaths.length > 0) {
        try {
          await this.localFolders.refreshTracksAtPaths(refreshPaths, (target) => this.fs.statBigintSync(target));
        } catch (error) {
          const failure = input.transferMode === 'MOVE'
            ? operationFailureMessage(error)
            : transferFailureMessage(error, input.transferMode);
          this.persistBatchWarning(batchId, warnings, `Index refresh after organize failed: ${failure}`);
        }
      }

      const resultItems = this.findItems(batchId);
      const movedCount = resultItems.filter((item) => item.status === 'MOVED').length;
      const skippedCount = resultItems.filter((item) => item.status === 'SKIPPED').length;
      const failedCount = resultItems.filter((item) => item.status === 'FAILED').length;
      const status = movedCount === resultItems.length && warnings.size === 0
        ? 'COMPLETED'
        : movedCount === 0 && failedCount === resultItems.length
          ? 'FAILED'
          : 'PARTIAL';
      this.ctx.db.update(localFileOpBatches).set({
        status,
        movedCount,
        skippedCount,
        failedCount,
        warningsJson: JSON.stringify([...warnings]),
        finishedAt: Date.now(),
      }).where(eq(localFileOpBatches.id, batchId)).run();
      return this.getOperation(batchId);
    });
  }


  private sameContent(leftPath: string, rightPath: string): boolean {
    const left = pathStat(this.fs, leftPath);
    const right = pathStat(this.fs, rightPath);
    if (!left?.isFile() || !right?.isFile() || left.size !== right.size) return false;
    const leftIdentity = this.fs.lstatBigintSync(leftPath);
    const rightIdentity = this.fs.lstatBigintSync(rightPath);
    return sameFileIdentity(leftIdentity, rightIdentity) || this.hashFile(leftPath) === this.hashFile(rightPath);
  }

  private cleanupInterruptedTemporaries(
    batch: BatchRow,
    items: ItemRow[],
    warnings: Set<string>,
  ): void {
    const directories = new Map<string, boolean>();
    if (batch.targetRootPath) directories.set(path.resolve(batch.targetRootPath), true);
    for (const item of items) {
      directories.set(path.dirname(path.resolve(item.sourcePath)), false);
      directories.set(path.dirname(path.resolve(item.targetPath)), false);
      for (const sidecar of parseSidecars(item.sidecarsJson)) {
        directories.set(path.dirname(path.resolve(sidecar.sourcePath)), false);
        directories.set(path.dirname(path.resolve(sidecar.targetPath)), false);
      }
    }

    const queue = [...directories];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const [directoryPath, recursive] = queue.shift()!;
      if (visited.has(directoryPath)) continue;
      visited.add(directoryPath);
      let directoryStat: Stat | null;
      try {
        directoryStat = pathStat(this.fs, directoryPath);
        if (!directoryStat?.isDirectory()) continue;
      } catch {
        continue;
      }
      let names: string[];
      try {
        names = this.fs.readdirSync(directoryPath);
      } catch {
        continue;
      }
      for (const name of names) {
        const entryPath = path.join(directoryPath, name);
        let entryStat: Stat | null;
        try {
          entryStat = pathStat(this.fs, entryPath);
        } catch {
          continue;
        }
        if (!entryStat) continue;
        if (entryStat.isDirectory() && recursive) {
          queue.push([entryPath, true]);
          continue;
        }
        if (!name.startsWith('.tunesync.tmp.') && !name.startsWith('.tunesync.stage.')) continue;
        const ownership = items.flatMap((item) => parseTemporaryFiles(item.temporaryFilesJson))
          .find((entry) => path.resolve(entry.path) === path.resolve(entryPath));
        let safeToRemove = false;
        if (entryStat.isFile() && ownership) {
          try {
            const identity = this.fs.lstatBigintSync(entryPath);
            const source = pathStat(this.fs, ownership.sourcePath);
            const target = pathStat(this.fs, ownership.targetPath);
            safeToRemove = hasIdentity(`${ownership.device}:${ownership.inode}`, identity) || false;
            const sourceIdentity = source?.isFile() ? this.fs.lstatBigintSync(ownership.sourcePath) : null;
            const sourceUnchanged = sourceIdentity && source && hasIdentity(`${ownership.sourceDevice}:${ownership.sourceInode}`, sourceIdentity) &&
              sourceIdentity.size === BigInt(ownership.sourceSize) && source.mtimeMs === ownership.sourceMtimeMs;
            let publishedTargetIsSameFile = false;
            let publishedTargetHasSameContent = false;
            if (target?.isFile()) {
              try {
                publishedTargetIsSameFile = sameFileIdentity(identity, this.fs.lstatBigintSync(ownership.targetPath));
                if (batch.kind === 'DEDUP_QUARANTINE') {
                  publishedTargetHasSameContent = this.sameContent(entryPath, ownership.targetPath);
                }
              } catch {
                publishedTargetIsSameFile = false;
                publishedTargetHasSameContent = false;
              }
            }
            safeToRemove = safeToRemove && (sourceUnchanged || publishedTargetIsSameFile || publishedTargetHasSameContent);
          } catch {
            safeToRemove = false;
          }
        }
        if (!safeToRemove) {
          warnings.add(`启动对账无法确认临时文件所有权或其他副本，已保留供人工核查：${name}`);
          continue;
        }
        try {
          this.fs.unlinkSync(entryPath);
          const ownerItem = items.find((item) => parseTemporaryFiles(item.temporaryFilesJson)
            .some((entry) => path.resolve(entry.path) === path.resolve(entryPath)));
          if (ownerItem) this.removeTemporaryOwnership(ownerItem.id, entryPath);
        } catch {
          warnings.add(`启动对账无法清理已验证的临时文件：${name}`);
        }
      }
    }
  }

  private reconcileSidecars(
    batch: BatchRow,
    item: ItemRow,
    warnings: Set<string>,
  ): StoredSidecar[] {
    return parseSidecars(item.sidecarsJson).map((record) => {
      const sidecar = batch.transferMode !== 'MOVE' && record.status === 'PENDING' && record.targetPublished === undefined
        ? { ...record, targetPublished: false }
        : record;
      if (sidecar.status !== 'PENDING' && sidecar.status !== 'MOVED') return sidecar;
      try {
        const target = pathStat(this.fs, sidecar.targetPath);
        if (batch.transferMode !== 'MOVE') {
          if (!target) return { ...sidecar, status: 'SKIPPED' };
          if (target.isFile() && batch.transferMode === 'COPY') {
            const digest = sidecar.contentSha256;
            const targetIdentity = this.fs.lstatBigintSync(sidecar.targetPath);
            if (typeof sidecar.fileSizeBytes === 'number' && digest && target.size === sidecar.fileSizeBytes &&
              (sidecar.modifiedAtMs === undefined || target.mtimeMs === sidecar.modifiedAtMs) &&
              Boolean(sidecar.targetIdentity && hasIdentity(sidecar.targetIdentity, targetIdentity)) &&
              this.hashFile(sidecar.targetPath) === digest.toLowerCase()) {
              return {
                ...sidecar,
                status: 'MOVED',
                targetIdentity: identityKey(targetIdentity),
                targetPublished: true,
                fileSizeBytes: target.size,
                modifiedAtMs: target.mtimeMs,
              };
            }
          } else if (target.isFile() && batch.transferMode === 'HARDLINK') {
            const expectedIdentity = sidecar.targetIdentity;
            const targetIdentity = this.fs.lstatBigintSync(sidecar.targetPath);
            if (typeof sidecar.fileSizeBytes === 'number' && target.size === sidecar.fileSizeBytes &&
              (sidecar.modifiedAtMs === undefined || target.mtimeMs === sidecar.modifiedAtMs) &&
              expectedIdentity && hasIdentity(expectedIdentity, targetIdentity)) {
              return {
                ...sidecar,
                status: 'MOVED',
                targetIdentity: identityKey(targetIdentity),
                targetPublished: true,
                fileSizeBytes: target.size,
                modifiedAtMs: target.mtimeMs,
              };
            }
          }
          warnings.add(batch.transferMode === 'COPY'
            ? `Startup reconciliation found a copied Sidecar target with an incorrect snapshot; the file was preserved for review: ${path.basename(sidecar.targetPath)}.`
            : `Startup reconciliation found a hardlink Sidecar target with an incorrect inode or snapshot; the file was preserved for review: ${path.basename(sidecar.targetPath)}.`);
          return { ...sidecar, status: 'FAILED' };
        }
        const ownedStage = parseTemporaryFiles(item.temporaryFilesJson).find((entry) =>
          path.basename(entry.path).startsWith('.tunesync.stage.') &&
          path.resolve(entry.sourcePath) === path.resolve(sidecar.sourcePath) &&
          path.resolve(entry.targetPath) === path.resolve(sidecar.targetPath) &&
          Boolean(pathStat(this.fs, entry.path)?.isFile()),
        );
        if (ownedStage) {
          warnings.add(`Startup reconciliation preserved a staged Sidecar for Restore: ${path.basename(sidecar.sourcePath)}`);
          return { ...sidecar, status: 'FAILED' };
        }
        const source = pathStat(this.fs, sidecar.sourcePath);
        if (batch.transferMode === 'MOVE') {
          if (target?.isFile() && !source) {
            const targetIdentity = this.fs.lstatBigintSync(sidecar.targetPath);
            const owned = sidecar.targetIdentity
              ? hasIdentity(sidecar.targetIdentity, targetIdentity)
              : sidecar.sourceIdentity
                ? hasIdentity(sidecar.sourceIdentity, targetIdentity)
                : sidecar.status === 'MOVED' && item.status === 'MOVED';
            if (owned) {
              return { ...sidecar, status: 'MOVED', targetIdentity: identityKey(targetIdentity) };
            }
            warnings.add(`启动对账无法证明伴随文件目标归属：${path.basename(sidecar.targetPath)}`);
            return { ...sidecar, status: 'FAILED' };
          }
          if (target?.isFile() && source?.isFile()) {
            let targetOwned = false;
            try {
              targetOwned = hasIdentity(sidecar.targetIdentity, this.fs.lstatBigintSync(sidecar.targetPath));
            } catch {
              targetOwned = false;
            }
            if (targetOwned) return { ...sidecar, status: 'MOVED' };
            warnings.add('启动对账发现伴随文件源与目标均存在且无法证明目标归属，未删除任一文件。');
            return { ...sidecar, status: 'FAILED' };
          }
          if (source?.isFile() && !target) return { ...sidecar, status: 'SKIPPED' };
          warnings.add(`启动对账无法验证伴随文件：${path.basename(sidecar.targetPath)}`);
          return { ...sidecar, status: 'FAILED' };
        }
        return sidecar;
      } catch {
        warnings.add(`Startup reconciliation could not verify a Sidecar target; the file was preserved for review: ${path.basename(sidecar.targetPath)}.`);
        return { ...sidecar, status: 'FAILED' };
      }
    });
  }

  private reconcilePendingItem(
    batch: BatchRow,
    item: ItemRow,
    warnings: Set<string>,
    folder: FolderRow | undefined,
  ): { status: 'MOVED' | 'SKIPPED' | 'FAILED'; message: string | null } {
    if (batch.transferMode !== 'MOVE') {
      const snapshot = this.targetSnapshot(item);
      if (snapshot && snapshot.published === undefined) {
        this.setItem(item, {
          temporaryFilesJson: serializeTemporaryJournal(parseTemporaryFiles(item.temporaryFilesJson), {
            ...snapshot,
            published: false,
          }),
        });
      }
    }
    try {
      if (batch.transferMode !== 'MOVE') {
        const target = pathStat(this.fs, item.targetPath);
        if (!target) return { status: 'SKIPPED', message: null };
        const snapshot = this.targetSnapshot(item);
        if (target.isFile() && batch.transferMode === 'COPY') {
          const expectedDigest = item.contentSha256 ?? snapshot?.contentSha256;
          const targetIdentity = this.fs.lstatBigintSync(item.targetPath);
          const expectedIdentity = item.targetInodeKey ?? snapshot?.inodeKey;
          if (
            target.size === item.fileSizeBytes && expectedDigest &&
            (snapshot?.modifiedAtMs === undefined || target.mtimeMs === snapshot.modifiedAtMs) &&
            Boolean(expectedIdentity && hasIdentity(expectedIdentity, targetIdentity)) &&
            this.hashFile(item.targetPath) === expectedDigest.toLowerCase()
          ) {
            this.persistReconciledTargetSnapshot(item, target, targetIdentity, expectedDigest.toLowerCase());
            return { status: 'MOVED', message: null };
          }
        } else if (target.isFile() && batch.transferMode === 'HARDLINK') {
          const expectedIdentity = item.targetInodeKey ?? snapshot?.inodeKey;
          const targetIdentity = this.fs.lstatBigintSync(item.targetPath);
          if (
            target.size === item.fileSizeBytes &&
            (snapshot?.modifiedAtMs === undefined || target.mtimeMs === snapshot.modifiedAtMs) &&
            expectedIdentity && hasIdentity(expectedIdentity, targetIdentity)
          ) {
            this.persistReconciledTargetSnapshot(item, target, targetIdentity, snapshot?.contentSha256 ?? item.contentSha256 ?? undefined);
            return { status: 'MOVED', message: null };
          }
        }
        const message = batch.transferMode === 'COPY'
          ? 'Startup reconciliation found a copied target with an incorrect size, modification time, or SHA-256; the file was preserved for review.'
          : 'Startup reconciliation found a hardlink target with an incorrect inode, size, or modification time; the file was preserved for review.';
        warnings.add(message);
        return { status: 'FAILED', message };
      }
      const source = pathStat(this.fs, item.sourcePath);
      const target = pathStat(this.fs, item.targetPath);
      if (batch.transferMode === 'MOVE') {
        if (batch.kind === 'ORGANIZE_RENAME') {
          const ownedStage = parseTemporaryFiles(item.temporaryFilesJson).find((entry) =>
            path.basename(entry.path).startsWith('.tunesync.stage.') && Boolean(pathStat(this.fs, entry.path)?.isFile()),
          );
          if (ownedStage && target?.isFile()) {
            const targetIdentity = this.fs.lstatBigintSync(item.targetPath);
            if (!item.targetInodeKey || !hasIdentity(item.targetInodeKey, targetIdentity)) {
              const message = 'Startup reconciliation preserved an owned stage file for Restore because its target identity did not match.';
              warnings.add(message);
              return { status: 'FAILED', message };
            }
          } else if (ownedStage && !target?.isFile()) {
            const message = 'Startup reconciliation preserved an owned stage file for Restore; the planned target is not complete.';
            warnings.add(message);
            return { status: 'FAILED', message };
          }
        }
        if (!source) {
          try {
            if (!folder) throw new Error('registered root unavailable');
            this.fs.statBigintSync(folder.folderPath);
            const expectedDevice = item.inodeKey?.split(':', 1)[0];
            const root = path.resolve(folder.folderPath);
            let ancestor = path.dirname(path.resolve(item.sourcePath));
            while (true) {
              try {
                const parentStat = this.fs.statBigintSync(ancestor);
                if (expectedDevice && String(parentStat.dev) !== expectedDevice) {
                  throw new Error('source device changed');
                }
                break;
              } catch (error) {
                if (errorCode(error) !== 'ENOENT' || ancestor === root || !isWithin(root, ancestor)) throw error;
                ancestor = path.dirname(ancestor);
              }
            }
          } catch (error) {
            const message = `启动对账无法确认源挂载仍可用（${errorCode(error) ?? 'UNKNOWN'}），已保留索引并标记失败。`;
            warnings.add(message);
            return { status: 'FAILED', message };
          }
        }
        if (target?.isFile() && item.targetInodeKey) {
          const targetIdentity = this.fs.lstatBigintSync(item.targetPath);
          const targetSnapshot = this.targetSnapshot(item);
          const expectedTargetMtime = targetSnapshot?.modifiedAtMs ??
            (batch.kind === 'DEDUP_QUARANTINE' ? item.modifiedAtMs : undefined);
          const expectedTargetDigest = targetSnapshot?.contentSha256 ?? item.contentSha256;
          const snapshotMatches = target.size === (targetSnapshot?.fileSizeBytes ?? item.fileSizeBytes) &&
            (expectedTargetMtime == null || target.mtimeMs === expectedTargetMtime) &&
            (!expectedTargetDigest || this.hashFile(item.targetPath) === expectedTargetDigest.toLowerCase());
          if (hasIdentity(item.targetInodeKey, targetIdentity) && snapshotMatches) {
            if (!source?.isFile()) {
              if (batch.kind === 'DEDUP_QUARANTINE') {
                this.persistReconciledTargetSnapshot(item, target, targetIdentity,
                  targetSnapshot?.contentSha256 ?? item.contentSha256 ?? undefined);
              }
              return { status: 'MOVED', message: null };
            }
            const sourceIdentity = this.fs.lstatBigintSync(item.sourcePath);
            if (item.inodeKey && identityKey(sourceIdentity) !== item.inodeKey) {
              return { status: 'MOVED', message: null };
            }
            if (normalizedPathKey(item.sourcePath) === normalizedPathKey(item.targetPath)) {
              const actualSource = this.findExistingCaseInsensitive(item.sourcePath);
              const actualTarget = this.findExistingCaseInsensitive(item.targetPath);
              if (
                actualSource && actualTarget && path.resolve(actualSource) === path.resolve(actualTarget) &&
                path.basename(actualTarget) === path.basename(item.targetPath)
              ) return { status: 'MOVED', message: null };
            }
            const message = 'Startup reconciliation found both the original file and its published target; neither was removed.';
            warnings.add(message);
            return { status: 'FAILED', message };
          }
        }

        if (!source && target?.isFile()) {
          const targetIdentity = this.fs.lstatBigintSync(item.targetPath);
          const targetSnapshot = this.targetSnapshot(item);
          const expectedDigest = item.contentSha256 ?? targetSnapshot?.contentSha256;
          const targetIdentityMatches = item.targetInodeKey
            ? hasIdentity(item.targetInodeKey, targetIdentity)
            : Boolean(targetSnapshot?.inodeKey && hasIdentity(targetSnapshot.inodeKey, targetIdentity));
          const sourceIdentityMatches = !item.targetInodeKey && !targetSnapshot?.inodeKey && Boolean(
            item.inodeKey && hasIdentity(item.inodeKey, targetIdentity) &&
            (item.modifiedAtMs === null || target.mtimeMs === item.modifiedAtMs),
          );
          const digestMatches = Boolean(expectedDigest && this.hashFile(item.targetPath) === expectedDigest.toLowerCase());
          const expectedTargetMtime = targetSnapshot?.modifiedAtMs ??
            (batch.kind === 'DEDUP_QUARANTINE' ? item.modifiedAtMs : undefined);
          const recordedSnapshotMatches = target.size === (targetSnapshot?.fileSizeBytes ?? item.fileSizeBytes) &&
            (expectedTargetMtime == null || target.mtimeMs === expectedTargetMtime) &&
            (!targetSnapshot?.contentSha256 || this.hashFile(item.targetPath) === targetSnapshot.contentSha256.toLowerCase());
          const targetIdentityIsRecorded = Boolean(item.targetInodeKey || targetSnapshot?.inodeKey);
          const identityProof = targetIdentityIsRecorded ? targetIdentityMatches : sourceIdentityMatches;
          if (
            target.size !== item.fileSizeBytes || !recordedSnapshotMatches ||
            (item.targetInodeKey && !targetIdentityMatches) ||
            (expectedDigest && !digestMatches) ||
            !(identityProof || digestMatches)
          ) {
            const message = '启动对账无法验证目标文件，已保留供人工核查。';
            warnings.add(message);
            return { status: 'FAILED', message };
          }
          this.persistReconciledTargetSnapshot(item, target, targetIdentity, expectedDigest?.toLowerCase());
          return { status: 'MOVED', message: null };
        }
        if (source?.isFile() && !target) return { status: 'SKIPPED', message: null };
        if (source && target) {
          const message = '启动对账发现源文件与目标文件同时存在，未删除任一文件。';
          warnings.add(message);
          return { status: 'FAILED', message };
        }
        const message = '启动对账未找到源文件或目标文件，需人工核查。';
        warnings.add(message);
        return { status: 'FAILED', message };
      }
      return { status: 'FAILED', message: null };
    } catch (error) {
      const message = batch.transferMode === 'MOVE'
        ? `启动对账读取文件失败（${errorCode(error) ?? 'UNKNOWN'}），已保留供人工核查。`
        : `Startup reconciliation could not verify the target file (${errorCode(error) ?? 'UNKNOWN'}); it was preserved for review.`;
      warnings.add(message);
      return { status: 'FAILED', message };
    }
  }

  private removeIndexedTargetPath(
    targetPath: string,
    folders: Map<string, FolderRow>,
    affectedFolderIds: Set<string>,
  ): void {
    const targetKeys = new Set([normalizedPathKey(targetPath)]);
    try {
      targetKeys.add(normalizedPathKey(path.join(this.fs.realpathSync(path.dirname(targetPath)), path.basename(targetPath))));
    } catch {
      // Keep the lexical target key when its parent is no longer available.
    }
    const rows = this.ctx.db.select({
      id: localMusicTracks.id,
      folderId: localMusicTracks.folderId,
      relativePath: localMusicTracks.relativePath,
    }).from(localMusicTracks).all();
    const matchingIds = rows.flatMap((row) => {
      const folder = folders.get(row.folderId);
      if (!folder) return [];
      const candidatePath = path.resolve(folder.folderPath, row.relativePath);
      if (targetKeys.has(normalizedPathKey(candidatePath))) return [row.id];
      try {
        const canonicalCandidate = path.join(this.fs.realpathSync(path.dirname(candidatePath)), path.basename(candidatePath));
        return targetKeys.has(normalizedPathKey(canonicalCandidate)) ? [row.id] : [];
      } catch {
        return [];
      }
    });
    if (matchingIds.length === 0) return;
    const matchingRows = this.selectTrackFoldersByIds(matchingIds);
    this.deleteTracksByIds(matchingIds);
    for (const row of matchingRows) affectedFolderIds.add(row.folderId);
  }

  private removeMovedSourceFromIndex(item: ItemRow, folders: Map<string, FolderRow>, affectedFolderIds: Set<string>): void {
    if (!item.folderId) return;
    const recordedTrackIds = parseJson<string[]>(item.sourceTrackIdsJson, []);
    if (recordedTrackIds.length > 0) {
      const rows = this.selectTrackFoldersByIds(recordedTrackIds);
      if (rows.length > 0) {
        this.deleteTracksByIds(recordedTrackIds);
        for (const row of rows) affectedFolderIds.add(row.folderId);
      }
      return;
    }
    const sourceFolder = folders.get(item.folderId);
    if (!sourceFolder) return;
    const canonicalIndexedPath = (folder: FolderRow, relativePath: string): string | null => {
      try {
        return path.resolve(this.fs.realpathSync(folder.folderPath), relativePath);
      } catch {
        return null;
      }
    };
    const sourcePath = canonicalIndexedPath(sourceFolder, path.relative(sourceFolder.folderPath, item.sourcePath));
    if (!sourcePath) return;
    const candidates = this.ctx.db.select({
      id: localMusicTracks.id,
      folderId: localMusicTracks.folderId,
      relativePath: localMusicTracks.relativePath,
    }).from(localMusicTracks).all();
    const aliases = candidates.flatMap((candidate) => {
      const folder = folders.get(candidate.folderId);
      return folder && canonicalIndexedPath(folder, candidate.relativePath) === sourcePath ? [candidate.id] : [];
    });
    if (aliases.length === 0) return;
    const aliasRows = this.selectTrackFoldersByIds(aliases);
    this.deleteTracksByIds(aliases);
    for (const alias of aliasRows) affectedFolderIds.add(alias.folderId);
  }

  async reconcileInterruptedBatches(): Promise<void> {
    const batches = this.ctx.db.select().from(localFileOpBatches)
      .where(eq(localFileOpBatches.status, 'RUNNING')).all();
    const folders = this.getFolderRows();
    for (const batch of batches) {
      const items = this.findItems(batch.id);
      const warnings = new Set(parseJson<string[]>(batch.warningsJson, []));
      const affectedFolderIds = new Set<string>();
      const pathsToRefresh: string[] = [];
      warnings.add(batch.transferMode === 'MOVE'
        ? INTERRUPTED_RECONCILE_WARNING
        : TRANSFER_INTERRUPTED_RECONCILE_WARNING);

      for (let index = 0; index < items.length; index += 1) {
        const item = items[index]!;
        let status = item.status as ItemRow['status'];
        let errorMessage = item.errorMessage;
        let sidecars = parseSidecars(item.sidecarsJson);
        if (item.status === 'PENDING') {
          const result = this.reconcilePendingItem(batch, item, warnings, item.folderId ? folders.get(item.folderId) : undefined);
          status = result.status;
          errorMessage = result.message;
        }
        if (item.status === 'PENDING' || status === 'MOVED') {
          sidecars = this.reconcileSidecars(batch, item, warnings);
          this.setItem(item, {
            ...(item.status === 'PENDING' ? { status, errorMessage } : {}),
            sidecarsJson: JSON.stringify(sidecars),
          });
        }
        if (status === 'MOVED') {
          if (batch.transferMode === 'MOVE') this.removeMovedSourceFromIndex(item, folders, affectedFolderIds);
          if (batch.kind === 'ORGANIZE_RENAME') pathsToRefresh.push(item.targetPath);
        } else if (batch.kind === 'ORGANIZE_RENAME' && item.status === 'PENDING') {
          const ownedAudioStage = parseTemporaryFiles(item.temporaryFilesJson).some((entry) =>
            path.basename(entry.path).startsWith('.tunesync.stage.') &&
            path.resolve(entry.sourcePath) === path.resolve(item.sourcePath) &&
            Boolean(pathStat(this.fs, entry.path)?.isFile()) &&
            !pathStat(this.fs, item.sourcePath),
          );
          if (ownedAudioStage) this.removeMovedSourceFromIndex(item, folders, affectedFolderIds);
        }
        if ((index + 1) % 20 === 0) await setImmediate();
      }

      this.cleanupInterruptedTemporaries(batch, items, warnings);
      if (pathsToRefresh.length > 0) {
        try {
          await this.localFolders.refreshTracksAtPaths(pathsToRefresh, (target) => this.fs.statBigintSync(target));
        } catch (error) {
          warnings.add(`启动对账后的目标目录索引刷新失败：${operationFailureMessage(error)}`);
        }
      }
      this.refreshFolderStats(affectedFolderIds);
      const reconciledItems = this.findItems(batch.id);
      const movedCount = reconciledItems.filter((item) => item.status === 'MOVED').length;
      const skippedCount = reconciledItems.filter((item) => item.status === 'SKIPPED').length;
      const failedCount = reconciledItems.filter((item) => item.status === 'FAILED').length;
      this.ctx.db.update(localFileOpBatches).set({
        status: 'INTERRUPTED',
        movedCount,
        skippedCount,
        failedCount,
        warningsJson: JSON.stringify([...warnings]),
        finishedAt: Date.now(),
      }).where(eq(localFileOpBatches.id, batch.id)).run();
    }
  }

  listOperations(limit = 50): LocalFileOperationListDto {
    const batches = this.ctx.db.select().from(localFileOpBatches)
      .orderBy(desc(localFileOpBatches.createdAt), desc(localFileOpBatches.id)).limit(limit).all();
    return { batches: batches.map((row) => this.toBatchDto(row)) };
  }

  getOperation(batchId: string): LocalFileOperationDetailDto {
    const batch = this.findBatch(batchId);
    const items = this.findItems(batchId);
    return { batch: this.toBatchDto(batch), items: items.map((row) => this.toItemDto(row, batch)) };
  }

  private async restoreCopiedOrHardlinkedItems(
    batch: BatchRow,
    selectedItems: ItemRow[],
  ): Promise<LocalFileOperationMutationDto> {
    const transferMode = batch.transferMode as 'COPY' | 'HARDLINK';
    const folders = this.getFolderRows();
    const warnings = new Set(parseJson<string[]>(batch.warningsJson, []));
    const affectedFolderIds = new Set<string>();
    const refreshedSourcePaths = new Set<string>();
    let restoredCount = batch.restoredCount;

    for (const row of selectedItems) {
      const sidecars = parseSidecars(row.sidecarsJson);
      const audioSnapshot = this.targetSnapshot(row);
      const audioActionable = (row.status === 'MOVED' || row.status === 'FAILED') && audioSnapshot !== null && (
        audioSnapshot.published === true || (
          audioSnapshot.published === undefined && row.status === 'MOVED' && row.targetInodeKey === audioSnapshot.inodeKey
        )
      );
      if (!audioActionable && !sidecars.some((sidecar) => {
        const snapshot = sidecarTargetSnapshot(sidecar);
        return (sidecar.status === 'MOVED' || sidecar.status === 'FAILED') && snapshot !== null &&
          (sidecar.targetPublished === true || (sidecar.targetPublished === undefined && sidecar.status === 'MOVED'));
      })) continue;
      const messages: string[] = [];
      let audioStatus = row.status;
      if (audioActionable) {
        try {
          const target = pathStat(this.fs, row.targetPath);
        if (!target) {
          audioStatus = 'RESTORED';
          restoredCount += 1;
          this.removeIndexedTargetPath(row.targetPath, folders, affectedFolderIds);
          if (pathStat(this.fs, row.sourcePath)?.isFile()) refreshedSourcePaths.add(row.sourcePath);
        } else {
          const source = pathStat(this.fs, row.sourcePath);
          if (!source?.isFile()) {
            messages.push(transferMode === 'COPY'
              ? 'The source file is missing; the copied target was left in place.'
              : 'The source file is missing; the hardlink was left in place.');
          } else {
            const snapshot = this.targetSnapshot(row);
            const outcome = snapshot
              ? this.unlinkVerifiedTarget(
                  row.targetPath,
                  snapshot,
                  row.sourcePath,
                  { inodeKey: row.inodeKey ?? undefined, fileSizeBytes: row.fileSizeBytes, modifiedAtMs: row.modifiedAtMs },
                  batch.targetRootPath,
                  transferMode === 'COPY',
                )
              : 'CHANGED';
            if (outcome === 'REMOVED') {
              audioStatus = 'RESTORED';
              restoredCount += 1;
              this.removeIndexedTargetPath(row.targetPath, folders, affectedFolderIds);
              refreshedSourcePaths.add(row.sourcePath);
              if (batch.targetRootPath) {
                this.cleanupEmptyDirectories(path.dirname(row.targetPath), batch.targetRootPath, false);
              }
            } else if (outcome === 'SOURCE_MISSING') {
              messages.push(transferMode === 'COPY'
                ? 'The source file is missing; the copied target was left in place.'
                : 'The source file is missing; the hardlink was left in place.');
            } else if (outcome === 'SOURCE_CHANGED') {
              messages.push(transferMode === 'COPY'
                ? 'The source file no longer matches the recorded track; the copied target was left in place.'
                : 'The source file no longer matches the recorded track; the hardlink was left in place.');
            } else if (outcome === 'UNSAFE_PATH') {
              messages.push('The target path is unsafe to remove; it was left in place.');
            } else {
              messages.push(transferMode === 'COPY'
                ? 'The copied target no longer matches its recorded snapshot; it was left in place.'
                : 'The hardlink no longer matches the recorded source inode; it was left in place.');
            }
          }
        }
        } catch (error) {
          messages.push(transferFailureMessage(error, transferMode));
        }
      }

      const updatedSidecars = [...sidecars];
      for (let index = 0; index < sidecars.length; index += 1) {
        const sidecar = sidecars[index]!;
        const sidecarSnapshot = sidecarTargetSnapshot(sidecar);
        if (
          (sidecar.status !== 'MOVED' && sidecar.status !== 'FAILED') || !sidecarSnapshot ||
          !(sidecar.targetPublished === true || (sidecar.targetPublished === undefined && sidecar.status === 'MOVED'))
        ) continue;
        try {
          const target = pathStat(this.fs, sidecar.targetPath);
          if (!target) {
            updatedSidecars[index] = { ...sidecar, status: 'RESTORED' };
            continue;
          }
          const source = pathStat(this.fs, sidecar.sourcePath);
          if (!source?.isFile()) {
            messages.push(transferMode === 'COPY'
              ? `The Sidecar source is missing; its copied target was left in place: ${path.basename(sidecar.sourcePath)}.`
              : `The Sidecar source is missing; its hardlink was left in place: ${path.basename(sidecar.sourcePath)}.`);
            continue;
          }
          const outcome = sidecarSnapshot
            ? this.unlinkVerifiedTarget(
                sidecar.targetPath,
                sidecarSnapshot,
                sidecar.sourcePath,
                {
                  inodeKey: sidecar.sourceIdentity,
                  fileSizeBytes: sidecar.sourceFileSizeBytes ?? sidecar.fileSizeBytes,
                  modifiedAtMs: sidecar.sourceModifiedAtMs ?? sidecar.modifiedAtMs,
                },
                batch.targetRootPath,
                transferMode === 'COPY',
              )
            : 'CHANGED';
          if (outcome === 'REMOVED') {
            updatedSidecars[index] = { ...sidecar, status: 'RESTORED' };
            if (batch.targetRootPath) {
              this.cleanupEmptyDirectories(path.dirname(sidecar.targetPath), batch.targetRootPath, false);
            }
          } else if (outcome === 'SOURCE_MISSING') {
            messages.push(transferMode === 'COPY'
              ? `The Sidecar source is missing; its copied target was left in place: ${path.basename(sidecar.sourcePath)}.`
              : `The Sidecar source is missing; its hardlink was left in place: ${path.basename(sidecar.sourcePath)}.`);
          } else if (outcome === 'SOURCE_CHANGED') {
            messages.push(transferMode === 'COPY'
              ? `The source Sidecar no longer matches the recorded file; the copied target was left in place: ${path.basename(sidecar.sourcePath)}.`
              : `The source Sidecar no longer matches the recorded file; the hardlink was left in place: ${path.basename(sidecar.sourcePath)}.`);
          } else if (outcome === 'UNSAFE_PATH') {
            messages.push('The target path is unsafe to remove; it was left in place.');
          } else {
            messages.push(transferMode === 'COPY'
              ? `The copied Sidecar no longer matches its recorded snapshot; it was left in place: ${path.basename(sidecar.sourcePath)}.`
              : `The Sidecar hardlink no longer matches the recorded source inode; it was left in place: ${path.basename(sidecar.sourcePath)}.`);
          }
        } catch (error) {
          messages.push(`The Sidecar could not be safely removed (${errorCode(error) ?? 'UNKNOWN'}): ${path.basename(sidecar.sourcePath)}.`);
        }
      }

      const latestRow = this.ctx.db.select().from(localFileOpItems)
        .where(eq(localFileOpItems.id, row.id)).get()!;
      this.setItem(latestRow, {
        status: audioStatus,
        sidecarsJson: JSON.stringify(updatedSidecars),
        errorMessage: messages.join('; ') || null,
      });
      for (const message of messages) warnings.add(message);
    }

    this.refreshFolderStats(affectedFolderIds);
    if (refreshedSourcePaths.size > 0) {
      try {
        await this.localFolders.refreshTracksAtPaths(
          [...refreshedSourcePaths],
          (target) => this.fs.statBigintSync(target),
        );
      } catch (error) {
        warnings.add(`Index refresh after Restore failed: ${transferFailureMessage(error, transferMode)}`);
      }
    }
    this.ctx.db.update(localFileOpBatches).set({
      restoredCount,
      warningsJson: JSON.stringify([...warnings]),
    }).where(eq(localFileOpBatches.id, batch.id)).run();
    return this.getOperation(batch.id);
  }

  private async restoreOrganizeItems(batch: BatchRow, selectedItems: ItemRow[]): Promise<LocalFileOperationMutationDto> {
    if (batch.transferMode === 'COPY' || batch.transferMode === 'HARDLINK') {
      return this.restoreCopiedOrHardlinkedItems(batch, selectedItems);
    }
    const folders = this.getFolderRows();
    const warnings = new Set(parseJson<string[]>(batch.warningsJson, []));
    const units: OrganizeMoveUnit[] = [];
    for (const row of selectedItems) {
      const forwardAudioPair: OrganizePathPair = { sourcePath: row.sourcePath, targetPath: row.targetPath };
      const stagedAudio = this.resolveOwnedStage(row, forwardAudioPair);
      let targetAudio: Stat | null = null;
      try {
        targetAudio = pathStat(this.fs, row.targetPath);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTDIR') throw error;
        if (!stagedAudio) {
          const message = 'The organized track is missing or changed; it was not restored.';
          warnings.add(message);
          this.setItem(row, { errorMessage: message });
        }
      }
      let ownedTargetAudio = false;
      if (row.status === 'MOVED' && targetAudio?.isFile() && row.targetInodeKey && targetAudio.size === row.fileSizeBytes) {
        try {
          ownedTargetAudio = hasIdentity(row.targetInodeKey, this.fs.lstatBigintSync(row.targetPath));
          if (ownedTargetAudio && row.contentSha256) ownedTargetAudio = this.hashFile(row.targetPath) === row.contentSha256.toLowerCase();
        } catch {
          ownedTargetAudio = false;
        }
      }
      const audioSourcePath = stagedAudio?.path ?? (ownedTargetAudio ? row.targetPath : null);
      const pairs: OrganizePathPair[] = [];
      if (row.status !== 'RESTORED' && audioSourcePath) {
        pairs.push({
          sourcePath: audioSourcePath,
          targetPath: row.sourcePath,
          ...(stagedAudio ? { sourceIdentity: stagedAudio.identity } : {}),
        });
      }

      for (const sidecar of parseSidecars(row.sidecarsJson)) {
        const stagedSidecar = this.resolveOwnedStage(row, {
          sourcePath: sidecar.sourcePath,
          targetPath: sidecar.targetPath,
          sidecar,
        });
        if (sidecar.status === 'RESTORED' || sidecar.status === 'PURGED' || (sidecar.status === 'SKIPPED' && !stagedSidecar)) continue;
        let target: Stat | null = null;
        try {
          target = pathStat(this.fs, sidecar.targetPath);
        } catch (error) {
          if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTDIR') throw error;
          if (!stagedSidecar) warnings.add(`The Sidecar could not be restored: ${path.basename(sidecar.sourcePath)}`);
        }
        let ownedTarget = false;
        if ((sidecar.status === 'MOVED' || sidecar.status === 'FAILED') && target?.isFile() && sidecar.targetIdentity) {
          try {
            ownedTarget = hasIdentity(sidecar.targetIdentity, this.fs.lstatBigintSync(sidecar.targetPath));
          } catch {
            ownedTarget = false;
          }
        }
        const sidecarSourcePath = stagedSidecar?.path ?? (ownedTarget ? sidecar.targetPath : null);
        if (sidecarSourcePath) {
          pairs.push({
            sourcePath: sidecarSourcePath,
            targetPath: sidecar.sourcePath,
            sidecar,
            ...(stagedSidecar ? { sourceIdentity: stagedSidecar.identity } : {}),
          });
        }
      }
      if (pairs.length > 0) units.push({ id: row.id, row, pairs, staged: false });
    }

    if (units.length === 0) return this.getOperation(batch.id);
    const schedule = this.planOrganizeMoves(units);
    const unitsById = new Map(units.map((unit) => [unit.id, unit]));
    const candidateRows = this.ctx.db.select({
      id: localMusicTracks.id,
      folderId: localMusicTracks.folderId,
      relativePath: localMusicTracks.relativePath,
    }).from(localMusicTracks).all();
    const indexedIdsByItem = new Map<string, string[]>();
    const affectedFolderIds = new Set<string>();
    const removeIndexedTracks = (itemId: string): void => {
      const indexedIds = indexedIdsByItem.get(itemId) ?? [];
      if (indexedIds.length === 0) return;
      const indexedRows = this.selectTrackFoldersByIds(indexedIds);
      this.deleteTracksByIds(indexedIds);
      for (const indexedRow of indexedRows) affectedFolderIds.add(indexedRow.folderId);
    };
    for (const unit of units) {
      const audioPair = unit.pairs.find((pair) => !pair.sidecar);
      if (!audioPair) continue;
      const forwardPair: OrganizePathPair = { sourcePath: unit.row.sourcePath, targetPath: unit.row.targetPath };
      const verifiedStage = this.resolveOwnedStage(unit.row, forwardPair);
      let publishedTarget: Stat | null = null;
      let publishedParent: BigIntStats | null = null;
      try {
        publishedTarget = pathStat(this.fs, unit.row.targetPath);
        if (!publishedTarget) {
          const parent = this.fs.statBigintSync(path.dirname(unit.row.targetPath));
          if (parent.isDirectory()) publishedParent = parent;
        }
      } catch (error) {
        if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTDIR') throw error;
      }

      if (publishedTarget?.isFile() && unit.row.targetInodeKey) {
        try {
          if (hasIdentity(unit.row.targetInodeKey, this.fs.lstatBigintSync(unit.row.targetPath))) {
            indexedIdsByItem.set(
              unit.id,
              this.findAliasedTrackIds(this.entryKeyForPath(unit.row.targetPath), candidateRows, folders),
            );
            continue;
          }
        } catch {
          // Continue only to a verified reverse stage with an absent published leaf.
        }
      }
      if (!verifiedStage || publishedTarget || !publishedParent) {
        indexedIdsByItem.set(unit.id, []);
        continue;
      }

      const aliases: string[] = [];
      const publishedName = path.basename(unit.row.targetPath);
      for (const candidate of candidateRows) {
        if (path.basename(candidate.relativePath) !== publishedName) continue;
        const folder = folders.get(candidate.folderId);
        if (!folder) continue;
        const candidatePath = path.resolve(folder.folderPath, candidate.relativePath);
        try {
          const candidateParent = this.fs.statBigintSync(path.dirname(candidatePath));
          if (publishedParent.dev === candidateParent.dev && publishedParent.ino === candidateParent.ino) {
            aliases.push(candidate.id);
          }
        } catch {
          // Ignore aliases whose registered parent is no longer accessible.
        }
      }
      indexedIdsByItem.set(unit.id, aliases);
    }

    const persistFallbackWarning = () => this.persistBatchWarning(batch.id, warnings, HARDLINK_FALLBACK_WARNING);
    const stagePair = (unit: OrganizeMoveUnit, pair: OrganizePathPair): void => {
      const currentRow = this.ctx.db.select().from(localFileOpItems)
        .where(eq(localFileOpItems.id, unit.row.id)).get()!;
      const sidecar = pair.sidecar
        ? parseSidecars(currentRow.sidecarsJson).find((entry) => entry.sourcePath === pair.sidecar!.sourcePath)
        : undefined;
      const forwardPair: OrganizePathPair = pair.sidecar
        ? { sourcePath: sidecar?.sourcePath ?? pair.sidecar.sourcePath, targetPath: sidecar?.targetPath ?? pair.sidecar.targetPath, sidecar }
        : { sourcePath: currentRow.sourcePath, targetPath: currentRow.targetPath };
      const ownedStage = this.resolveOwnedStage(currentRow, forwardPair);
      const stageOwnership = ownedStage && path.resolve(ownedStage.path) === path.resolve(pair.sourcePath)
        ? parseTemporaryFiles(currentRow.temporaryFilesJson).find((entry) => path.resolve(entry.path) === path.resolve(ownedStage.path))
        : undefined;
      const expectedIdentity = pair.sourceIdentity ?? (stageOwnership
        ? `${stageOwnership.device}:${stageOwnership.inode}`
        : ownedStage?.identity ?? (pair.sidecar ? sidecar?.targetIdentity : currentRow.targetInodeKey));
      const expectedSize = pair.sidecar ? sidecar?.fileSizeBytes : currentRow.fileSizeBytes;
      let sourceStat: Stat | null;
      let sourceIdentity: BigIntStats;
      try {
        sourceStat = this.readableFile(pair.sourcePath);
        if (!sourceStat) return;
        sourceIdentity = this.fs.lstatBigintSync(pair.sourcePath);
        if (
          !expectedIdentity ||
          !hasIdentity(expectedIdentity, sourceIdentity) ||
          (typeof expectedSize === 'number' && sourceStat.size !== expectedSize)
        ) {
          this.persistBatchWarning(batch.id, warnings, `Unable to stage ${path.basename(pair.sourcePath)} safely during Restore (CHANGED).`);
          return;
        }
      } catch {
        return;
      }
      try {
        const stagePath = this.stagePathFor(pair.sourcePath);
        const result = this.moveNoReplace(pair.sourcePath, stagePath, sourceStat, {
          expectedSourceIdentity: expectedIdentity,
          onFallback: persistFallbackWarning,
          onPublished: (identity) => this.rememberOrganizeStage(
            unit.row.id,
            pair.sourcePath,
            pair.targetPath,
            stagePath,
            sourceStat!,
            sourceIdentity,
            identity,
          ),
          onTemporaryOwned: (ownership) => this.persistTemporaryOwnership(unit.row.id, ownership),
          onTemporaryRemoved: (temporaryPath) => this.removeTemporaryOwnership(unit.row.id, temporaryPath),
        });
        if (result === 'MOVED' && !pair.sidecar) removeIndexedTracks(unit.id);
        if (result !== 'MOVED') {
          this.persistBatchWarning(batch.id, warnings, `Unable to stage ${path.basename(pair.sourcePath)} safely during Restore (${result}).`);
        }
      } catch (error) {
        this.persistBatchWarning(batch.id, warnings, `Unable to stage ${path.basename(pair.sourcePath)} safely during Restore (${errorCode(error) ?? 'UNKNOWN'}).`);
      }
    };

    const movePair = (unit: OrganizeMoveUnit, pair: OrganizePathPair): MoveNoReplaceResult => {
      const currentRow = this.ctx.db.select().from(localFileOpItems)
        .where(eq(localFileOpItems.id, unit.row.id)).get()!;
      const recordedStage = this.resolveOwnedStage(currentRow, pair);
      const sourcePath = recordedStage?.path ?? pair.sourcePath;
      const sourceStat = pathStat(this.fs, sourcePath);
      if (!sourceStat?.isFile()) return 'CHANGED';
      const expectedIdentity = pair.sourceIdentity ?? recordedStage?.identity ??
        (pair.sidecar ? pair.sidecar.targetIdentity : currentRow.targetInodeKey);
      const expectedSize = pair.sidecar ? pair.sidecar.fileSizeBytes : currentRow.fileSizeBytes;
      if (!expectedIdentity) return 'CHANGED';
      if (typeof expectedSize === 'number' && sourceStat.size !== expectedSize) return 'CHANGED';
      try {
        if (!hasIdentity(expectedIdentity, this.fs.lstatBigintSync(sourcePath))) return 'CHANGED';
      } catch {
        return 'CHANGED';
      }
      const existingTarget = this.findExistingCaseInsensitive(pair.targetPath);
      if (existingTarget && !this.samePhysicalEntry(existingTarget, sourcePath)) return 'EXISTS';
      const result = this.moveNoReplace(sourcePath, pair.targetPath, sourceStat, {
        expectedSourceIdentity: expectedIdentity,
        onFallback: persistFallbackWarning,
        onTemporaryOwned: (ownership) => this.persistTemporaryOwnership(unit.row.id, ownership),
        onTemporaryRemoved: (temporaryPath) => this.removeTemporaryOwnership(unit.row.id, temporaryPath),
      });
      if (result === 'MOVED' && path.basename(sourcePath).startsWith('.tunesync.stage.')) {
        this.removeTemporaryOwnership(unit.row.id, sourcePath);
      }
      return result;
    };

    const restoredPaths: string[] = [];
    let restoredCount = batch.restoredCount;
    for (const step of schedule) {
      const unit = unitsById.get(step.id)!;
      if (step.stage) {
        for (const pair of unit.pairs) stagePair(unit, pair);
        continue;
      }
      const audioPair = unit.pairs.find((pair) => !pair.sidecar);
      let audioRestored = false;
      let message: string | null = null;
      const folder = unit.row.folderId ? folders.get(unit.row.folderId) : undefined;
      if (audioPair) {
        const sourceWasStage = path.basename(audioPair.sourcePath).startsWith('.tunesync.stage.');
        let outcome: MoveNoReplaceResult = 'CHANGED';
        try {
          if (!folder) throw new LocalFolderError('The original Local Music Folder no longer exists', 409);
          this.ensureDirectoriesWithinRoot(folder.folderPath, path.dirname(audioPair.targetPath));
          outcome = movePair(unit, audioPair);
        } catch (error) {
          message = operationFailureMessage(error);
        }
        if (outcome === 'MOVED') {
          audioRestored = true;
          restoredCount += 1;
          restoredPaths.push(audioPair.targetPath);
          removeIndexedTracks(unit.id);
        } else if (outcome === 'EXISTS') {
          message = sourceWasStage
            ? 'The original path is occupied; the owned staged track was preserved for a later Restore.'
            : 'The original path has a newer file; the organized track was left in place.';
        } else {
          message ??= 'The organized track is missing or changed; it was not restored.';
        }
      }

      const sidecars = parseSidecars(unit.row.sidecarsJson);
      const updatedSidecars = [...sidecars];
      for (let index = 0; index < sidecars.length; index += 1) {
        const sidecar = sidecars[index]!;
        const sidecarPair = unit.pairs.find((pair) => pair.sidecar?.sourcePath === sidecar.sourcePath);
        if (!sidecarPair) continue;
        let outcome: MoveNoReplaceResult = 'CHANGED';
        try {
          if (!folder) throw new LocalFolderError('The original Local Music Folder no longer exists', 409);
          this.ensureDirectoriesWithinRoot(folder.folderPath, path.dirname(sidecarPair.targetPath));
          outcome = movePair(unit, sidecarPair);
        } catch (error) {
          warnings.add(operationFailureMessage(error));
        }
        if (outcome === 'MOVED') {
          updatedSidecars[index] = { ...sidecar, status: 'RESTORED' };
        } else if (outcome === 'EXISTS') {
          updatedSidecars[index] = { ...sidecar, status: 'MOVED' };
          warnings.add(`The original Sidecar path is occupied; the file was left in place: ${path.basename(sidecar.sourcePath)}`);
        } else {
          updatedSidecars[index] = { ...sidecar, status: 'FAILED' };
          warnings.add(`The Sidecar could not be restored: ${path.basename(sidecar.sourcePath)}`);
        }
      }
      const currentRow = this.ctx.db.select().from(localFileOpItems)
        .where(eq(localFileOpItems.id, unit.row.id)).get()!;
      this.setItem(currentRow, {
        ...(audioRestored ? { status: 'RESTORED' } : {}),
        sidecarsJson: JSON.stringify(updatedSidecars),
        errorMessage: message,
      });
      if (audioRestored && batch.optionsJson) {
        const options = parseJson<{ cleanupEmptyDirs?: boolean }>(batch.optionsJson, {});
        if (options.cleanupEmptyDirs) {
          const folder = unit.row.folderId ? folders.get(unit.row.folderId) : undefined;
          const allowedRoot = batch.targetRootPath ?? folder?.folderPath;
          if (allowedRoot) this.cleanupEmptyDirectories(path.dirname(unit.row.targetPath), allowedRoot, false);
        }
      }
      if (message) warnings.add(message);
    }

    this.refreshFolderStats(affectedFolderIds);
    if (restoredPaths.length > 0) {
      try {
        await this.localFolders.refreshTracksAtPaths(restoredPaths, (target) => this.fs.statBigintSync(target));
      } catch (error) {
        warnings.add(`Index refresh after Restore failed: ${operationFailureMessage(error)}`);
      }
    }
    this.cleanupInterruptedTemporaries(batch, this.findItems(batch.id), warnings);
    this.ctx.db.update(localFileOpBatches).set({
      restoredCount,
      warningsJson: JSON.stringify([...warnings]),
    }).where(eq(localFileOpBatches.id, batch.id)).run();
    return this.getOperation(batch.id);
  }

  async restoreBatchItems(batchId: string, itemIds?: string[]): Promise<LocalFileOperationMutationDto> {
    return this.withBatchMutation(batchId, async () => {
    const batch = this.findBatch(batchId);
    const selectedItems = this.findItems(batchId, itemIds);
    if (batch.kind === 'ORGANIZE_RENAME') return this.restoreOrganizeItems(batch, selectedItems);
    if (batch.kind !== 'DEDUP_QUARANTINE') throw new LocalFolderError('This batch kind cannot be restored', 400);
    const folders = this.getFolderRows();
    const restoredPaths = new Set<string>();
    const warnings = new Set(parseJson<string[]>(batch.warningsJson, []));
    let restoredCount = batch.restoredCount;

    for (let rowIndex = 0; rowIndex < selectedItems.length; rowIndex += 1) {
      const row = selectedItems[rowIndex]!;
      const alreadyRestored = row.status === 'RESTORED';
      const audioWasSkipped = row.status === 'SKIPPED';
      const audioWasPurged = row.status === 'PURGED';
      const sidecars = parseSidecars(row.sidecarsJson);
      const hasPendingSidecars = sidecars.some((sidecar) => sidecar.status === 'MOVED');
      if (row.status !== 'MOVED' && !alreadyRestored && !hasPendingSidecars) continue;
      const folder = row.folderId ? folders.get(row.folderId) : undefined;
      if (!folder) {
        const message = '原始本地音乐目录已移除，无法安全恢复。';
        this.setItem(row, { errorMessage: message });
        warnings.add(message);
        continue;
      }
      const quarantineRoot = batch.targetRootPath;
      if (!quarantineRoot || !isWithin(path.resolve(quarantineRoot), path.resolve(row.targetPath))) {
        throw new LocalFolderError('隔离文件路径超出批次隔离目录', 400);
      }
      const pendingSidecars = sidecars.filter((sidecar) => sidecar.status === 'MOVED');
      const originalRoot = path.resolve(folder.folderPath);
      for (const sidecar of pendingSidecars) {
        if (!isWithin(path.resolve(quarantineRoot), path.resolve(sidecar.targetPath))) {
          throw new LocalFolderError('伴随文件路径超出批次隔离目录', 400);
        }
        if (!isWithin(originalRoot, path.resolve(sidecar.sourcePath))) {
          throw new LocalFolderError('伴随文件恢复路径超出本地音乐目录', 400);
        }
        this.validatePurgePath(quarantineRoot, sidecar.targetPath);
      }
      try {
        let audioOutcome: ItemRow['status'] = alreadyRestored ? 'RESTORED' : audioWasPurged ? 'PURGED' : row.status;
        let audioConflict = false;
        let audioMessage: string | null = audioWasSkipped
          ? '隔离音频文件已缺失；剩余伴随文件仍可恢复或清除。'
          : null;
        this.ensureDirectoriesWithinRoot(folder.folderPath, path.dirname(row.sourcePath));
        for (const sidecar of pendingSidecars) {
          this.ensureDirectoriesWithinRoot(folder.folderPath, path.dirname(sidecar.sourcePath));
        }
        if (!alreadyRestored && !audioWasSkipped && !audioWasPurged) {
          if (pathStat(this.fs, row.sourcePath)) {
            audioConflict = true;
            audioMessage = '原始路径已有新文件，未覆盖。';
          } else if (!this.validatePurgePath(quarantineRoot, row.targetPath)) {
            audioOutcome = 'SKIPPED';
            audioMessage = '隔离音频文件已缺失；剩余伴随文件仍可恢复或清除。';
          } else {
            const audioMove = this.moveNoReplace(row.targetPath, row.sourcePath, undefined, {
              onFallback: () => this.persistBatchWarning(batchId, warnings, HARDLINK_FALLBACK_WARNING),
              onTemporaryOwned: (ownership) => this.persistTemporaryOwnership(row.id, ownership),
              onTemporaryRemoved: (temporaryPath) => this.removeTemporaryOwnership(row.id, temporaryPath),
            });
            if (audioMove === 'MOVED') {
              audioOutcome = 'RESTORED';
              restoredCount += 1;
              restoredPaths.add(row.sourcePath);
            } else {
              audioConflict = true;
              audioMessage = audioMove === 'EXISTS'
                ? '原始路径已有新文件，未覆盖。'
                : audioMove === 'SOURCE_DRIFT'
                  ? '跨文件系统恢复期间源文件发生变化；隔离文件与恢复目标均已保留。'
                  : '隔离音频在恢复时发生变化，已保留；可继续恢复伴随文件。';
            }
          }
        }

        const updatedSidecars = [...sidecars];
        const sidecarErrors: string[] = [];
        if (!audioConflict) {
          for (let index = 0; index < sidecars.length; index += 1) {
            const sidecar = sidecars[index]!;
            if (sidecar.status !== 'MOVED') continue;
            try {
              if (!this.validatePurgePath(quarantineRoot, sidecar.targetPath)) {
                updatedSidecars[index] = { ...sidecar, status: 'SKIPPED' };
                sidecarErrors.push(`隔离伴随文件已缺失：${path.basename(sidecar.sourcePath)}`);
                continue;
              }
              const result = this.moveNoReplace(sidecar.targetPath, sidecar.sourcePath, undefined, {
                onFallback: () => this.persistBatchWarning(batchId, warnings, HARDLINK_FALLBACK_WARNING),
                onTemporaryOwned: (ownership) => this.persistTemporaryOwnership(row.id, ownership),
                onTemporaryRemoved: (temporaryPath) => this.removeTemporaryOwnership(row.id, temporaryPath),
              });
              if (result === 'MOVED') {
                updatedSidecars[index] = { ...sidecar, status: 'RESTORED' };
              } else if (result === 'EXISTS') {
                sidecarErrors.push(`伴随文件恢复目标已存在，未覆盖：${path.basename(sidecar.sourcePath)}`);
              } else if (result === 'SOURCE_DRIFT') {
                sidecarErrors.push(`伴随文件跨文件系统恢复期间发生变化，隔离文件与恢复目标均已保留：${path.basename(sidecar.sourcePath)}`);
              } else if (result === 'TARGET_DRIFT') {
                sidecarErrors.push(`伴随文件恢复目标落位后发生变化，隔离文件与当前目标均已保留：${path.basename(sidecar.sourcePath)}`);
              } else {
                sidecarErrors.push(`伴随文件在恢复时发生变化，已跳过：${path.basename(sidecar.sourcePath)}`);
              }
            } catch (error) {
              sidecarErrors.push(error instanceof LocalFolderError
                ? error.message
                : `伴随文件恢复失败（${errorCode(error) ?? 'UNKNOWN'}）：${path.basename(sidecar.sourcePath)}`);
            }
          }
        }
        this.cleanupEmptyDirectories(path.dirname(row.targetPath), quarantineRoot, true);
        const audioError = audioMessage;
        this.setItem(row, {
          status: audioOutcome,
          sidecarsJson: JSON.stringify(updatedSidecars),
          errorMessage: [audioError, ...sidecarErrors].filter(Boolean).join('; ') || null,
        });
        for (const error of sidecarErrors) warnings.add(error);
        if (audioError) warnings.add(audioError);
      } catch (error) {
        if (error instanceof LocalFolderError && error.statusCode === 400) throw error;
        const message = operationFailureMessage(error);
        this.setItem(row, { errorMessage: message });
        warnings.add(message);
      }
      if ((rowIndex + 1) % 10 === 0) await setImmediate();
    }

    if (restoredPaths.size > 0) {
      try {
        await this.localFolders.refreshTracksAtPaths(
          [...restoredPaths],
          (target) => this.fs.statBigintSync(target),
        );
      } catch (error) {
        warnings.add(`恢复后索引刷新失败（${[...restoredPaths].join(', ')}）：${operationFailureMessage(error)}`);
      }
    }
    this.ctx.db.update(localFileOpBatches).set({
      restoredCount,
      warningsJson: JSON.stringify([...warnings]),
    }).where(eq(localFileOpBatches.id, batchId)).run();
    return this.getOperation(batchId);
    });
  }

  private validatePurgePath(batchRoot: string, targetPath: string): boolean {
    const resolvedRoot = path.resolve(batchRoot);
    const resolvedTarget = path.resolve(targetPath);
    if (!isWithin(resolvedRoot, resolvedTarget)) throw new LocalFolderError('隔离文件路径超出批次隔离目录', 400);
    if (!pathStat(this.fs, targetPath)) return false;
    let realRoot: string;
    let realTarget: string;
    try {
      realRoot = this.fs.realpathSync(batchRoot);
      realTarget = this.fs.realpathSync(targetPath);
    } catch {
      throw new LocalFolderError('无法验证隔离文件的真实路径', 400);
    }
    if (realRoot !== resolvedRoot || !isWithin(realRoot, realTarget)) {
      throw new LocalFolderError('隔离文件真实路径超出批次隔离目录', 400);
    }
    return true;
  }

  private matchesQuarantineSnapshot(
    targetPath: string,
    expectedIdentity: string | undefined,
    expectedSize: number | undefined,
    expectedModifiedAtMs: number | undefined,
    expectedDigest?: string | null,
  ): boolean {
    const target = pathStat(this.fs, targetPath);
    if (
      !target?.isFile() ||
      (expectedSize !== undefined && target.size !== expectedSize) ||
      (expectedModifiedAtMs !== undefined && target.mtimeMs !== expectedModifiedAtMs)
    ) return false;
    const identity = this.fs.lstatBigintSync(targetPath);
    if (expectedIdentity && !hasIdentity(expectedIdentity, identity)) return false;
    return !expectedDigest || this.hashFile(targetPath) === expectedDigest.toLowerCase();
  }

  async purgeQuarantineItems(
    batchId: string,
    input: LocalFileOperationPurgeInput,
  ): Promise<LocalFileOperationMutationDto> {
    return this.withBatchMutation(batchId, async () => {
    const batch = this.findBatch(batchId);
    if (batch.kind !== 'DEDUP_QUARANTINE' || !batch.targetRootPath) {
      throw new LocalFolderError('仅隔离批次可以彻底清除', 400);
    }
    const batchRoot = batch.targetRootPath;
    const selectedItems = this.findItems(batchId, input.itemIds);
    for (const row of selectedItems) {
      const sidecars = parseSidecars(row.sidecarsJson);
      const hasMovedSidecars = sidecars.some((sidecar) => sidecar.status === 'MOVED');
      if (row.status !== 'MOVED' && !hasMovedSidecars) continue;
      if (row.status === 'MOVED') this.validatePurgePath(batchRoot, row.targetPath);
      for (const sidecar of sidecars) {
        if (sidecar.status === 'MOVED') this.validatePurgePath(batchRoot, sidecar.targetPath);
      }
    }
    const warnings = new Set(parseJson<string[]>(batch.warningsJson, []));
    let purgedCount = batch.purgedCount;
    for (let rowIndex = 0; rowIndex < selectedItems.length; rowIndex += 1) {
      let row = selectedItems[rowIndex]!;
      const sidecars = parseSidecars(row.sidecarsJson);
      const hasMovedSidecars = sidecars.some((sidecar) => sidecar.status === 'MOVED');
      if (row.status !== 'MOVED' && !hasMovedSidecars) continue;
      const updatedSidecars = [...sidecars];
      try {
        if (row.status === 'MOVED') {
          if (this.validatePurgePath(batchRoot, row.targetPath)) {
            const targetSnapshot = this.targetSnapshot(row);
            const matchesSnapshot = Boolean(row.targetInodeKey) && this.matchesQuarantineSnapshot(
              row.targetPath,
              row.targetInodeKey ?? undefined,
              targetSnapshot?.fileSizeBytes ?? row.fileSizeBytes,
              targetSnapshot?.modifiedAtMs ?? row.modifiedAtMs,
              targetSnapshot?.contentSha256 ?? row.contentSha256,
            );
            if (!matchesSnapshot) {
              const message = '隔离音频文件已被替换或修改，未执行彻底清除。';
              row = this.setItem(row, { errorMessage: message });
              warnings.add(message);
            } else {
              this.fs.unlinkSync(row.targetPath);
              row = this.ctx.sqlite.transaction(() => {
                const purgedItem = this.setItem(row, {
                  status: 'PURGED',
                  sidecarsJson: JSON.stringify(updatedSidecars),
                  errorMessage: null,
                });
                purgedCount += 1;
                this.ctx.db.update(localFileOpBatches).set({ purgedCount })
                  .where(eq(localFileOpBatches.id, batchId)).run();
                return purgedItem;
              })();
            }
          } else {
            const message = '隔离音频文件已缺失，未计入彻底清除。';
            row = this.setItem(row, { status: 'SKIPPED', errorMessage: message });
            warnings.add(message);
          }
        }

        for (let sidecarIndex = 0; sidecarIndex < sidecars.length; sidecarIndex += 1) {
          const sidecar = sidecars[sidecarIndex]!;
          if (sidecar.status !== 'MOVED') continue;
          if (!this.validatePurgePath(batchRoot, sidecar.targetPath)) {
            updatedSidecars[sidecarIndex] = { ...sidecar, status: 'SKIPPED' };
            const message = `隔离伴随文件已缺失：${path.basename(sidecar.sourcePath)}`;
            warnings.add(message);
            row = this.setItem(row, {
              sidecarsJson: JSON.stringify(updatedSidecars),
              errorMessage: [row.errorMessage, message].filter(Boolean).join('; '),
            });
            continue;
          }
          if (!sidecar.targetIdentity || !this.matchesQuarantineSnapshot(
            sidecar.targetPath,
            sidecar.targetIdentity,
            sidecar.fileSizeBytes,
            sidecar.modifiedAtMs,
          )) {
            const message = `隔离伴随文件已被替换或修改，未执行彻底清除：${path.basename(sidecar.sourcePath)}`;
            warnings.add(message);
            row = this.setItem(row, {
              sidecarsJson: JSON.stringify(updatedSidecars),
              errorMessage: [row.errorMessage, message].filter(Boolean).join('; '),
            });
            continue;
          }
          this.fs.unlinkSync(sidecar.targetPath);
          updatedSidecars[sidecarIndex] = { ...sidecar, status: 'PURGED' };
          row = this.setItem(row, {
            sidecarsJson: JSON.stringify(updatedSidecars),
            errorMessage: row.errorMessage,
          });
        }
        this.cleanupEmptyDirectories(path.dirname(row.targetPath), batchRoot, true);
      } catch (error) {
        const message = operationFailureMessage(error);
        row = this.setItem(row, {
          sidecarsJson: JSON.stringify(updatedSidecars),
          errorMessage: [row.errorMessage, message].filter(Boolean).join('; '),
        });
        warnings.add(message);
        if (error instanceof LocalFolderError && error.statusCode === 400) {
          this.ctx.db.update(localFileOpBatches).set({
            purgedCount,
            warningsJson: JSON.stringify([...warnings]),
          }).where(eq(localFileOpBatches.id, batchId)).run();
          throw error;
        }
      }
      if ((rowIndex + 1) % 10 === 0) await setImmediate();
    }
    this.ctx.db.update(localFileOpBatches).set({
      purgedCount,
      warningsJson: JSON.stringify([...warnings]),
    }).where(eq(localFileOpBatches.id, batchId)).run();
    return this.getOperation(batchId);
    });
  }
}
