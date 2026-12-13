import crypto from 'node:crypto';
import fs, { type BigIntStats, type Stats } from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type {
  LocalFileOperationBatchDto,
  LocalFileOperationDetailDto,
  LocalFileOperationItemDto,
  LocalFileOperationListDto,
  LocalFileOperationMutationDto,
  LocalFileOperationPurgeInput,
  LocalFileOperationSidecarDto,
  LocalFileOperationSidecarStatus,
  LocalFolderDedupQuarantineInput,
} from '@tunesync/shared';
import {
  localFileOpBatches,
  localFileOpItems,
  localMusicFolders,
  localMusicTracks,
  type DbContext,
} from '../db/index.js';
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
  >,
  'statSync'
  > & {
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

function isWithin(parentPath: string, candidatePath: string): boolean {
  const relative = path.relative(parentPath, candidatePath);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}


type StoredSidecar = LocalFileOperationSidecarDto & { sourceIdentity?: string; targetIdentity?: string };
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
  allowCrossDeviceCopy?: boolean;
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
      ...(typeof record.targetIdentity === 'string' ? { targetIdentity: record.targetIdentity } : {}),
    }];
  });
}

function parseTemporaryFiles(value: string): TemporaryFileOwnership[] {
  const parsed = parseJson<unknown>(value, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is TemporaryFileOwnership =>
    !!item && typeof item === 'object' &&
    typeof (item as TemporaryFileOwnership).path === 'string' &&
    typeof (item as TemporaryFileOwnership).sourcePath === 'string' &&
    typeof (item as TemporaryFileOwnership).targetPath === 'string' &&
    typeof (item as TemporaryFileOwnership).device === 'string' &&
    typeof (item as TemporaryFileOwnership).inode === 'string');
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

const HARDLINK_FALLBACK_WARNING = '文件系统不支持硬链接移动，已降级为重命名；并发创建目标文件时，重命名可能覆盖该文件。';
const INTERRUPTED_RECONCILE_WARNING = '服务启动时已按磁盘状态对账；未自动续跑此批次。';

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

  private toItemDto(row: ItemRow): LocalFileOperationItemDto {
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
      sidecars: parseSidecars(row.sidecarsJson).map(({ sourcePath, targetPath, status }) => ({ sourcePath, targetPath, status })),
      status: row.status as LocalFileOperationItemDto['status'],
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
    try {
      this.fs.linkSync(sourcePath, targetPath);
    } catch (error) {
      const code = errorCode(error);
      if (code === 'EEXIST') return 'EXISTS';
      if (code === 'EXDEV') {
        if (options.allowCrossDeviceCopy === false) throw error;
        return this.moveAcrossDevices(sourcePath, targetPath, expectedSource, sourceIdentity, options);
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

  private moveAcrossDevices(
    sourcePath: string,
    targetPath: string,
    expectedSource: Stat | undefined,
    originalIdentity: BigIntStats,
    options: MoveOptions,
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

      try {
        this.fs.linkSync(temporaryPath, targetPath);
      } catch (error) {
        if (errorCode(error) === 'EEXIST') return 'EXISTS';
        throw error;
      }
      const publishedIdentity = this.fs.lstatBigintSync(targetPath);
      if (!sameFileIdentity(temporaryIdentity, publishedIdentity)) return 'TARGET_DRIFT';
      options.onPublished?.(publishedIdentity);
      this.unlinkOwnedTemporary(temporaryPath, temporaryIdentity, options);
      temporaryExists = false;
      this.syncDirectory(path.dirname(targetPath));
      let targetAfter: Stat | null;
      let targetIdentityAfter: BigIntStats;
      try {
        targetAfter = pathStat(this.fs, targetPath);
        targetIdentityAfter = this.fs.lstatBigintSync(targetPath);
        if (
          !targetAfter?.isFile() || targetAfter.size !== copiedBytes ||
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

    const directoryPath = left.dir;
    const alternateName = `${left.name}${right.ext}`;
    if (this.fs.readdirSync(directoryPath).includes(alternateName)) return false;
    try {
      return sameFileIdentity(
        this.fs.lstatBigintSync(path.join(directoryPath, alternateName)),
        this.fs.lstatBigintSync(rightPath),
      );
    } catch {
      return false;
    }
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
    this.setItem(row, { temporaryFilesJson: JSON.stringify(entries) });
  }

  private removeTemporaryOwnership(itemId: string, temporaryPath: string): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get();
    if (!row) return;
    const entries = parseTemporaryFiles(row.temporaryFilesJson).filter((entry) => path.resolve(entry.path) !== path.resolve(temporaryPath));
    this.setItem(row, { temporaryFilesJson: JSON.stringify(entries) });
  }

  private persistSidecars(itemId: string, sidecars: StoredSidecar[]): void {
    const row = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemId)).get()!;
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
    const trackRows = this.ctx.db.select().from(localMusicTracks).where(inArray(localMusicTracks.id, allIds)).all();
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
      this.ctx.db.insert(localFileOpItems).values(itemRows).run();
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
              if (sourceSharesKeeper && sourceIdentity.dev !== quarantineStat.dev) {
                status = 'SKIPPED';
                message = '不能跨文件系统隔离与保留曲目共享同一 inode 的硬链接。';
              }
            }
            if (status !== 'SKIPPED') {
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
                onPublished: (identity) => {
                  this.setItem(itemBeforeMove, { targetInodeKey: identityKey(identity) });
                },
                allowCrossDeviceCopy: !sourceSharesKeeper,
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
                        sidecars[sidecarIndex] = { ...plannedSidecar, targetIdentity: identityKey(identity) };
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
                        sidecars[sidecarIndex] = { ...plannedSidecar, status: 'MOVED' };
                      }
                    } catch {
                      // Preserve uncertain sidecar state for manual review.
                    }
                    if (sidecars[sidecarIndex]?.status === 'PENDING') {
                      sidecars[sidecarIndex] = { ...plannedSidecar, status: 'FAILED' };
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
        if (errorCode(error) === 'EXDEV' && sourceSharesKeeper) {
          status = 'SKIPPED';
          message = '不能跨文件系统隔离与保留曲目共享同一 inode 的硬链接。';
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
      this.ctx.db.delete(localMusicTracks).where(inArray(localMusicTracks.id, [...movedTrackIds])).run();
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
    const counterpartPaths = new Set(items.flatMap((item) => [
      item.sourcePath,
      item.targetPath,
      ...parseSidecars(item.sidecarsJson).flatMap((sidecar) => [sidecar.sourcePath, sidecar.targetPath]),
    ]).map((filePath) => path.resolve(filePath)));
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
            safeToRemove = safeToRemove && (sourceUnchanged || (!!target?.isFile() && this.sameContent(entryPath, ownership.targetPath)));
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
    return parseSidecars(item.sidecarsJson).map((sidecar) => {
      if (sidecar.status !== 'PENDING' && sidecar.status !== 'MOVED') return sidecar;
      try {
        const source = pathStat(this.fs, sidecar.sourcePath);
        const target = pathStat(this.fs, sidecar.targetPath);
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
        if (!source?.isFile() || !target?.isFile()) {
          warnings.add(`启动对账无法验证伴随文件：${path.basename(sidecar.targetPath)}`);
          return { ...sidecar, status: 'SKIPPED' };
        }
        if (batch.transferMode === 'HARDLINK') {
          const sourceIdentity = this.fs.lstatBigintSync(sidecar.sourcePath);
          const targetIdentity = this.fs.lstatBigintSync(sidecar.targetPath);
          if (sameFileIdentity(sourceIdentity, targetIdentity)) return sidecar;
          warnings.add(`启动对账无法验证伴随文件：${path.basename(sidecar.targetPath)}`);
          return { ...sidecar, status: 'SKIPPED' };
        }
        if (this.sameContent(sidecar.sourcePath, sidecar.targetPath)) return sidecar;
        warnings.add(`启动对账无法验证伴随文件：${path.basename(sidecar.targetPath)}`);
        return { ...sidecar, status: 'SKIPPED' };
      } catch {
        warnings.add(`启动对账无法验证伴随文件：${path.basename(sidecar.targetPath)}`);
        return { ...sidecar, status: 'SKIPPED' };
      }
    });
  }

  private reconcilePendingItem(
    batch: BatchRow,
    item: ItemRow,
    warnings: Set<string>,
    folder: FolderRow | undefined,
  ): { status: 'MOVED' | 'SKIPPED' | 'FAILED'; message: string | null } {
    try {
      const source = pathStat(this.fs, item.sourcePath);
      const target = pathStat(this.fs, item.targetPath);
      if (batch.transferMode === 'MOVE') {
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
        if (!source && target?.isFile()) {
          if (
            target.size !== item.fileSizeBytes ||
            (item.targetInodeKey && !hasIdentity(item.targetInodeKey, this.fs.lstatBigintSync(item.targetPath))) ||
            (item.contentSha256 && this.hashFile(item.targetPath) !== item.contentSha256.toLowerCase())
          ) {
            const message = '启动对账无法验证目标文件，已保留供人工核查。';
            warnings.add(message);
            return { status: 'FAILED', message };
          }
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
      if (!target) return { status: 'SKIPPED', message: null };
      if (!target.isFile()) {
        const message = '启动对账无法验证目标文件，已保留供人工核查。';
        warnings.add(message);
        return { status: 'FAILED', message };
      }
      if (target.size !== item.fileSizeBytes) {
        const message = '启动对账发现目标文件大小不匹配，已保留供人工核查。';
        warnings.add(message);
        return { status: 'FAILED', message };
      }
      if (batch.transferMode === 'HARDLINK') {
        const identity = this.fs.lstatBigintSync(item.targetPath);
        const inodeKey = `${identity.dev}:${identity.ino}`;
        if (item.inodeKey && inodeKey === item.inodeKey) return { status: 'MOVED', message: null };
        const message = '启动对账无法验证目标硬链接身份，已保留供人工核查。';
        warnings.add(message);
        return { status: 'FAILED', message };
      }
      if (item.contentSha256 && this.hashFile(item.targetPath) === item.contentSha256.toLowerCase()) {
        return { status: 'MOVED', message: null };
      }
      const message = '启动对账无法验证目标文件的 SHA-256，已保留供人工核查。';
      warnings.add(message);
      return { status: 'FAILED', message };
    } catch (error) {
      const message = `启动对账读取文件失败（${errorCode(error) ?? 'UNKNOWN'}），已保留供人工核查。`;
      warnings.add(message);
      return { status: 'FAILED', message };
    }
  }

  private removeMovedSourceFromIndex(item: ItemRow, folders: Map<string, FolderRow>, affectedFolderIds: Set<string>): void {
    if (!item.folderId) return;
    const recordedTrackIds = parseJson<string[]>(item.sourceTrackIdsJson, []);
    if (recordedTrackIds.length > 0) {
      const rows = this.ctx.db.select({ id: localMusicTracks.id, folderId: localMusicTracks.folderId })
        .from(localMusicTracks).where(inArray(localMusicTracks.id, recordedTrackIds)).all();
      if (rows.length > 0) {
        this.ctx.db.delete(localMusicTracks).where(inArray(localMusicTracks.id, rows.map((row) => row.id))).run();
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
    const aliasRows = this.ctx.db.select({ folderId: localMusicTracks.folderId })
      .from(localMusicTracks).where(inArray(localMusicTracks.id, aliases)).all();
    this.ctx.db.delete(localMusicTracks).where(inArray(localMusicTracks.id, aliases)).run();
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
      warnings.add(INTERRUPTED_RECONCILE_WARNING);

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
    return { batch: this.toBatchDto(batch), items: items.map((row) => this.toItemDto(row)) };
  }

  async restoreBatchItems(batchId: string, itemIds?: string[]): Promise<LocalFileOperationMutationDto> {
    return this.withBatchMutation(batchId, async () => {
    const batch = this.findBatch(batchId);
    if (batch.kind !== 'DEDUP_QUARANTINE') throw new LocalFolderError('此批次类型不支持恢复', 400);
    const selectedItems = this.findItems(batchId, itemIds);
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
      const hasPendingSidecars = sidecars.some((sidecar) => sidecar.status === 'MOVED');
      if (row.status !== 'MOVED' && !hasPendingSidecars) continue;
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
      const hasPendingSidecars = sidecars.some((sidecar) => sidecar.status === 'MOVED');
      if (row.status !== 'MOVED' && !hasPendingSidecars) continue;
      const updatedSidecars = [...sidecars];
      try {
        if (row.status === 'MOVED') {
          if (this.validatePurgePath(batchRoot, row.targetPath)) {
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
              errorMessage: row.status === 'SKIPPED' || row.status === 'FAILED' ? row.errorMessage : message,
            });
            continue;
          }
          this.fs.unlinkSync(sidecar.targetPath);
          updatedSidecars[sidecarIndex] = { ...sidecar, status: 'PURGED' };
          row = this.setItem(row, {
            sidecarsJson: JSON.stringify(updatedSidecars),
            errorMessage: row.status === 'SKIPPED' || row.status === 'FAILED' ? row.errorMessage : null,
          });
        }
        this.cleanupEmptyDirectories(path.dirname(row.targetPath), batchRoot, true);
      } catch (error) {
        const message = operationFailureMessage(error);
        row = this.setItem(row, {
          sidecarsJson: JSON.stringify(updatedSidecars),
          errorMessage: [row.status === 'SKIPPED' || row.status === 'FAILED' ? row.errorMessage : null, message]
            .filter(Boolean)
            .join('; '),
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
