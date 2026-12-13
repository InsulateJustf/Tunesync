import crypto from 'node:crypto';
import fs, { type Stats } from 'node:fs';
import path from 'node:path';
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
  >,
  'statSync'
> & { statSync(path: fs.PathLike): Stats };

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

function parseSidecars(value: string): LocalFileOperationSidecarDto[] {
  const parsed = parseJson<unknown>(value, []);
  if (!Array.isArray(parsed)) return [];
  const statuses: LocalFileOperationSidecarStatus[] = ['MOVED', 'RESTORED', 'PURGED', 'SKIPPED'];
  return parsed.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as { sourcePath?: unknown; targetPath?: unknown; status?: unknown };
    if (typeof record.sourcePath !== 'string' || typeof record.targetPath !== 'string') return [];
    return [{
      sourcePath: record.sourcePath,
      targetPath: record.targetPath,
      status: statuses.includes(record.status as LocalFileOperationSidecarStatus)
        ? record.status as LocalFileOperationSidecarStatus
        : 'MOVED',
    }];
  });
}

function pathStat(fsAdapter: LocalFileSystemAdapter, target: string): Stat | null {
  try {
    return fsAdapter.lstatSync(target);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

export class LocalFileOpsService {
  private readonly fs: LocalFileSystemAdapter;

  constructor(
    private readonly ctx: DbContext,
    private readonly localFolders: LocalMusicFolderService,
    fsAdapter?: Partial<LocalFileSystemAdapter>,
  ) {
    this.fs = { ...fs, ...fsAdapter };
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
      sidecars: parseSidecars(row.sidecarsJson),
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

  private foldersContainingFile(filePath: string, folders: Map<string, FolderRow>): string[] {
    const realFile = this.fs.realpathSync(filePath);
    return [...folders.values()].flatMap((folder) => {
      try {
        return isWithin(this.fs.realpathSync(folder.folderPath), realFile) ? [folder.id] : [];
      } catch {
        return [];
      }
    });
  }

  private rowPath(track: TrackRow, folder: FolderRow): string {
    if (path.isAbsolute(track.relativePath)) throw new LocalFolderError('索引曲目路径无效', 400);
    const root = path.resolve(folder.folderPath);
    const target = path.resolve(root, track.relativePath);
    if (target === root || !isWithin(root, target)) throw new LocalFolderError('索引曲目路径超出本地音乐目录', 400);
    return target;
  }

  private entryKey(filePath: string): string {
    const parent = this.fs.statSync(path.dirname(filePath));
    return `${parent.dev}:${parent.ino}\0${path.basename(filePath)}`;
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
  ): 'MOVED' | 'EXISTS' | 'CHANGED' {
    try {
      this.fs.linkSync(sourcePath, targetPath);
    } catch (error) {
      if (errorCode(error) === 'EEXIST') return 'EXISTS';
      throw error;
    }
    if (expectedSource) {
      let sourceAfter: Stat | null;
      let targetAfter: Stat | null;
      try {
        sourceAfter = pathStat(this.fs, sourcePath);
        targetAfter = pathStat(this.fs, targetPath);
      } catch (error) {
        try {
          this.fs.unlinkSync(targetPath);
        } catch {
          // Keep a possible destination for manual review; never unlink a changed source.
        }
        throw error;
      }
      if (
        !sourceAfter || !targetAfter?.isFile() ||
        sourceAfter.size !== expectedSource.size || sourceAfter.mtimeMs !== expectedSource.mtimeMs ||
        sourceAfter.dev !== expectedSource.dev || sourceAfter.ino !== expectedSource.ino ||
        targetAfter.size !== expectedSource.size || targetAfter.mtimeMs !== expectedSource.mtimeMs ||
        targetAfter.dev !== sourceAfter.dev || targetAfter.ino !== sourceAfter.ino
      ) {
        try {
          this.fs.unlinkSync(targetPath);
        } catch {
          // Keep a possible destination for manual review; never unlink a changed source.
        }
        return 'CHANGED';
      }
    }
    try {
      this.fs.unlinkSync(sourcePath);
    } catch (error) {
      try {
        this.fs.unlinkSync(targetPath);
      } catch {
        // Keep the source and retain a possible destination for manual review.
      }
      throw error;
    }
    return 'MOVED';
  }

  private sidecarPaths(audioPath: string): string[] {
    const parsed = path.parse(audioPath);
    const stem = parsed.name.toLocaleLowerCase();
    return this.fs.readdirSync(parsed.dir)
      .filter((name) => {
        const entry = path.parse(name);
        return entry.name.toLocaleLowerCase() === stem && ['.lrc', '.txt'].includes(entry.ext.toLocaleLowerCase());
      })
      .map((name) => path.join(parsed.dir, name))
      .filter((filePath) => this.fs.lstatSync(filePath).isFile())
      .sort();
  }

  private findAliasedTrackIds(entryKey: string, fileName: string, folders: Map<string, FolderRow>): string[] {
    const candidates = this.ctx.db
      .select()
      .from(localMusicTracks)
      .where(eq(localMusicTracks.fileName, fileName))
      .all();
    return candidates.flatMap((candidate) => {
      const folder = folders.get(candidate.folderId);
      if (!folder) return [];
      try {
        return this.entryKey(this.rowPath(candidate, folder)) === entryKey ? [candidate.id] : [];
      } catch {
        return [];
      }
    });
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
    let current = path.resolve(startPath);
    const resolvedRoot = path.resolve(allowedRoot);
    while (current === resolvedRoot || isWithin(resolvedRoot, current)) {
      if (current === resolvedRoot && !removeRoot) break;
      try {
        const real = this.fs.realpathSync(current);
        if (real !== root && !isWithin(root, real)) break;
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
    const quarantineStat = this.fs.statSync(quarantineDir);
    if (!quarantineStat.isDirectory()) throw new LocalFolderError('隔离路径不是文件夹', 400);

    const trackIds = input.items.map((item) => item.trackId);
    const keeperIds = new Set(input.items.map((item) => item.keeperTrackId));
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
    const keeperEntryKeys = new Set<string>();
    for (const keeperId of keeperIds) keeperEntryKeys.add(this.entryKey(paths.get(keeperId)!));
    const selectedEntryKeys = new Set<string>();
    for (const trackId of trackIds) {
      const key = this.entryKey(paths.get(trackId)!);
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
      let sidecars: LocalFileOperationSidecarDto[] = [];
      let sourceStat: Stat | null = null;
      let sourceEntryKey = '';
      try {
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
          sourceEntryKey = this.entryKey(sourcePath);
          const keeperPath = paths.get(requestItem.keeperTrackId)!;
          const keeperFolder = folderRows.get(keeperTrack.folderId)!;
          const keeperPathStat = this.preflightFile(keeperPath);
          if (keeperPathStat?.isFile()) this.assertTrackPathWithinFolder(keeperFolder, keeperPath);
          const keeperStat = this.readableFile(keeperPath);
          if (
            !keeperStat ||
            keeperStat.size <= 0 ||
            keeperStat.size !== requestItem.keeperExpectedFileSizeBytes ||
            keeperStat.mtimeMs !== requestItem.keeperExpectedModifiedAtMs ||
            keeperTrack.fileSizeBytes !== requestItem.keeperExpectedFileSizeBytes ||
            keeperTrack.modifiedAtMs !== requestItem.keeperExpectedModifiedAtMs
          ) {
            status = 'SKIPPED';
            message = '保留曲目缺失、不可读、为空或自扫描后已变化，已跳过隔离。';
          } else if (
            sourceStat.dev === keeperStat.dev && sourceStat.ino === keeperStat.ino &&
            sourceStat.dev !== quarantineStat.dev
          ) {
            status = 'SKIPPED';
            message = '不能跨文件系统隔离与保留曲目共享同一 inode 的硬链接。';
          } else {
            const sidecarSources = input.includeSidecars ? this.sidecarPaths(sourcePath) : [];
            this.ensureDirectoriesWithinRoot(quarantineDir, path.dirname(targetPath));
            const moveResult = this.moveNoReplace(sourcePath, targetPath, sourceStat);
            if (moveResult === 'EXISTS') {
              status = 'SKIPPED';
              message = '隔离目标已存在，未覆盖现有文件。';
            } else if (moveResult === 'CHANGED') {
              status = 'SKIPPED';
              message = '重复文件在隔离落位时发生变化，已跳过隔离。';
            } else {
              status = 'MOVED';
              movedTrackIds.add(track.id);
              for (const aliasId of this.findAliasedTrackIds(sourceEntryKey, path.basename(sourcePath), folderRows)) {
                movedTrackIds.add(aliasId);
                const alias = tracks.get(aliasId) ?? this.ctx.db.select().from(localMusicTracks).where(eq(localMusicTracks.id, aliasId)).get();
                if (alias) affectedFolderIds.add(alias.folderId);
              }
              affectedFolderIds.add(folder.id);
              const movedSidecars: LocalFileOperationSidecarDto[] = [];
              const sidecarErrors: string[] = [];
              for (const sidecarSource of sidecarSources) {
                const relativeSidecar = path.relative(path.dirname(sourcePath), sidecarSource);
                const sidecarTarget = path.join(path.dirname(targetPath), relativeSidecar);
                try {
                  const result = this.moveNoReplace(sidecarSource, sidecarTarget);
                  if (result === 'MOVED') {
                    movedSidecars.push({ sourcePath: sidecarSource, targetPath: sidecarTarget, status: 'MOVED' });
                  } else if (result === 'EXISTS') {
                    sidecarErrors.push(`伴随文件目标已存在，未覆盖现有文件：${relativeSidecar}`);
                  } else {
                    sidecarErrors.push(`伴随文件在迁移时发生变化，已跳过：${relativeSidecar}`);
                  }
                } catch (error) {
                  try {
                    const sourceAfter = pathStat(this.fs, sidecarSource);
                    const targetAfter = pathStat(this.fs, sidecarTarget);
                    if (
                      targetAfter?.isFile() &&
                      (!sourceAfter || (sourceAfter.dev === targetAfter.dev && sourceAfter.ino === targetAfter.ino))
                    ) {
                      movedSidecars.push({
                        sourcePath: sidecarSource,
                        targetPath: sidecarTarget,
                        status: 'MOVED',
                      });
                    }
                  } catch {
                    // Leave failed sidecars out of the batch unless the remaining target is verifiable.
                  }
                  sidecarErrors.push(`伴随文件迁移失败（${errorCode(error) ?? 'UNKNOWN'}）：${relativeSidecar}`);
                }
              }
              sidecars = movedSidecars;
              if (sidecarErrors.length > 0) {
                message = sidecarErrors.join('; ');
                for (const warning of sidecarErrors) batchWarnings.add(warning);
              }
              if (input.cleanupEmptyDirs) this.cleanupEmptyDirectories(path.dirname(sourcePath), folder.folderPath, false);
            }
          }
        }
      } catch (error) {
        status = 'FAILED';
        message = operationFailureMessage(error);
      }
      const currentItem = this.ctx.db.select().from(localFileOpItems).where(eq(localFileOpItems.id, itemRow.id)).get()!;
      this.setItem(currentItem, {
        status,
        errorMessage: message,
        inodeKey: sourceStat ? `${sourceStat.dev}:${sourceStat.ino}` : null,
        sidecarsJson: JSON.stringify(sidecars),
      });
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
    const batch = this.findBatch(batchId);
    if (batch.kind !== 'DEDUP_QUARANTINE') throw new LocalFolderError('此批次类型不支持恢复', 400);
    const selectedItems = this.findItems(batchId, itemIds);
    const folders = this.getFolderRows();
    const affectedFolderIds = new Set<string>();
    const warnings = new Set(parseJson<string[]>(batch.warningsJson, []));
    let restoredCount = batch.restoredCount;

    for (const row of selectedItems) {
      const alreadyRestored = row.status === 'RESTORED';
      if (row.status !== 'MOVED' && !alreadyRestored) continue;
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
      const sidecars = parseSidecars(row.sidecarsJson);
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
        if (!alreadyRestored && pathStat(this.fs, row.sourcePath)) {
          const message = '原始路径已有新文件，未覆盖。';
          this.setItem(row, { errorMessage: message });
          warnings.add(message);
          continue;
        }
        if (!alreadyRestored && !this.validatePurgePath(quarantineRoot, row.targetPath)) {
          this.setItem(row, { status: 'SKIPPED', errorMessage: '隔离音频文件已缺失。' });
          continue;
        }
        this.ensureDirectoriesWithinRoot(folder.folderPath, path.dirname(row.sourcePath));
        for (const sidecar of pendingSidecars) {
          this.ensureDirectoriesWithinRoot(folder.folderPath, path.dirname(sidecar.sourcePath));
        }
        if (!alreadyRestored) {
          if (this.moveNoReplace(row.targetPath, row.sourcePath) !== 'MOVED') {
            const message = '原始路径已有新文件，未覆盖。';
            this.setItem(row, { errorMessage: message });
            warnings.add(message);
            continue;
          }
          restoredCount += 1;
          for (const folderId of this.foldersContainingFile(row.sourcePath, folders)) {
            affectedFolderIds.add(folderId);
          }
        }

        const updatedSidecars = [...sidecars];
        const sidecarErrors: string[] = [];
        for (let index = 0; index < sidecars.length; index += 1) {
          const sidecar = sidecars[index]!;
          if (sidecar.status !== 'MOVED') continue;
          try {
            if (!this.validatePurgePath(quarantineRoot, sidecar.targetPath)) {
              updatedSidecars[index] = { ...sidecar, status: 'SKIPPED' };
              sidecarErrors.push(`隔离伴随文件已缺失：${path.basename(sidecar.sourcePath)}`);
              continue;
            }
            const result = this.moveNoReplace(sidecar.targetPath, sidecar.sourcePath);
            if (result === 'MOVED') {
              updatedSidecars[index] = { ...sidecar, status: 'RESTORED' };
            } else if (result === 'EXISTS') {
              sidecarErrors.push(`伴随文件恢复目标已存在，未覆盖：${path.basename(sidecar.sourcePath)}`);
            } else {
              sidecarErrors.push(`伴随文件在恢复时发生变化，已跳过：${path.basename(sidecar.sourcePath)}`);
            }
          } catch (error) {
            sidecarErrors.push(error instanceof LocalFolderError
              ? error.message
              : `伴随文件恢复失败（${errorCode(error) ?? 'UNKNOWN'}）：${path.basename(sidecar.sourcePath)}`);
          }
        }
        this.cleanupEmptyDirectories(path.dirname(row.targetPath), quarantineRoot, true);
        this.setItem(row, {
          status: 'RESTORED',
          sidecarsJson: JSON.stringify(updatedSidecars),
          errorMessage: sidecarErrors.length > 0 ? sidecarErrors.join('; ') : null,
        });
        for (const error of sidecarErrors) warnings.add(error);
      } catch (error) {
        if (error instanceof LocalFolderError && error.statusCode === 400) throw error;
        const message = operationFailureMessage(error);
        this.setItem(row, { errorMessage: message });
        warnings.add(message);
      }
    }

    for (const folderId of affectedFolderIds) {
      try {
        await this.localFolders.scanFolder(folderId);
      } catch (error) {
        warnings.add(`恢复后索引刷新失败（${folderId}）：${operationFailureMessage(error)}`);
      }
    }
    this.ctx.db.update(localFileOpBatches).set({
      restoredCount,
      warningsJson: JSON.stringify([...warnings]),
    }).where(eq(localFileOpBatches.id, batchId)).run();
    return this.getOperation(batchId);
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
    const batch = this.findBatch(batchId);
    if (batch.kind !== 'DEDUP_QUARANTINE' || !batch.targetRootPath) {
      throw new LocalFolderError('仅隔离批次可以彻底清除', 400);
    }
    const batchRoot = batch.targetRootPath;
    const selectedItems = this.findItems(batchId, input.itemIds);
    const pathSets = selectedItems.map((row) => {
      const mayPurge = row.status === 'MOVED' || row.status === 'RESTORED';
      const audioExists = row.status === 'MOVED'
        ? this.validatePurgePath(batchRoot, row.targetPath)
        : false;
      const sidecars = parseSidecars(row.sidecarsJson).map((sidecar) => ({
        sidecar,
        exists: mayPurge && sidecar.status === 'MOVED'
          ? this.validatePurgePath(batchRoot, sidecar.targetPath)
          : false,
      }));
      return { row, audioExists, sidecars };
    });
    const warnings = new Set(parseJson<string[]>(batch.warningsJson, []));
    let purgedCount = batch.purgedCount;
    for (const target of pathSets) {
      const { row, audioExists, sidecars } = target;
      if (row.status !== 'MOVED' && row.status !== 'RESTORED') continue;
      const hasSidecarsToDelete = sidecars.some(({ exists }) => exists);
      if (!audioExists && !hasSidecarsToDelete) {
        if (row.status === 'MOVED') {
          const message = '隔离音频及伴随文件均已不存在，无文件可清除。';
          this.setItem(row, {
            status: 'SKIPPED',
            sidecarsJson: JSON.stringify(sidecars.map(({ sidecar }) =>
              sidecar.status === 'MOVED' ? { ...sidecar, status: 'SKIPPED' } : sidecar,
            )),
            errorMessage: message,
          });
          warnings.add(message);
        }
        continue;
      }
      try {
        if (audioExists) this.fs.unlinkSync(row.targetPath);
        const updatedSidecars = sidecars.map(({ sidecar, exists }) => {
          if (sidecar.status !== 'MOVED') return sidecar;
          return { ...sidecar, status: exists ? 'PURGED' as const : 'SKIPPED' as const };
        });
        for (const { sidecar, exists } of sidecars) {
          if (exists) this.fs.unlinkSync(sidecar.targetPath);
        }
        this.cleanupEmptyDirectories(path.dirname(row.targetPath), batchRoot, true);
        if (row.status === 'MOVED') {
          this.setItem(row, {
            status: 'PURGED',
            sidecarsJson: JSON.stringify(updatedSidecars),
            errorMessage: null,
          });
          purgedCount += 1;
        } else {
          this.setItem(row, {
            sidecarsJson: JSON.stringify(updatedSidecars),
            errorMessage: null,
          });
        }
      } catch (error) {
        const message = operationFailureMessage(error);
        this.setItem(row, { errorMessage: message });
        warnings.add(message);
      }
    }
    this.ctx.db.update(localFileOpBatches).set({
      purgedCount,
      warningsJson: JSON.stringify([...warnings]),
    }).where(eq(localFileOpBatches.id, batchId)).run();
    return this.getOperation(batchId);
  }
}
