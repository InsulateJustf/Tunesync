# 本地音乐多目录去重与 MusicBee 风格整理计划

## 背景

TuneSync（`1.0.0-beta.6`）目前仅扫描单个已挂载的本地音乐目录，用于浏览和匹配流媒体播放列表，尚不支持跨目录重复检测、隔离/恢复工作流或基于标签的文件整理。本计划在现有「本地音乐目录」面板中加入两层本地音乐去重（精确内容 SHA-256 + 严格版本分桶的模糊标签匹配）、可逆的隔离/恢复/清除工作流，以及 MusicBee 风格的只读标签文件/目录整理（支持「移动 / 复制 / 硬链接」三种传输方式）；所有文件操作共用一套崩溃安全、防覆盖、支持跨挂载点（`EXDEV`）的执行与 SQLite 批次历史引擎。

## 仓库分支与文档约束

- **Git 分支流程**：
  - `main` 分支保持干净，专门用于同步上游仓库（`listill/Tunesync`）。
  - 所有文档、开发、集成与验收提交均在本地 `dev` 分支完成。
  - **必须经用户明确批准后**，才执行 `git push origin dev:localmusic` 推送至 `origin/localmusic`。
- **文档归集目录**：
  - 除仓库根目录的 `README*` 外，所有文档统一归集在 `docs/` 下（[docs/GLOSSARY.md](../GLOSSARY.md)、[docs/adr/](../adr/)、`docs/plan/`），不在仓库根目录散落文档。

## 实施方案

按顺序执行各步骤，使 TypeScript 编译与现有测试在每一步完成后均保持通过。步骤 4 与步骤 5 依赖步骤 3，两者彼此独立。

### 步骤 1：SQLite schema、幂等迁移与共享契约

1. **扩展 `apps/server/src/db/schema.ts` 和 `apps/server/src/db/index.ts`**：
   - 为 `local_music_folders` 添加列：
     - `priority_order INTEGER NOT NULL DEFAULT 0`（数值越小，保留优先级越高）。
   - 为 `local_music_tracks` 添加列：
     - `content_sha256 TEXT`（可为空；按需为同大小去重候选计算；`file_size_bytes` 或 `modified_at_ms` 变化时清空）
     - `album_artist TEXT`
     - `track_number INTEGER`
     - `disc_number INTEGER`
     - `has_embedded_tags INTEGER NOT NULL DEFAULT 0`
     - `tag_schema_version INTEGER NOT NULL DEFAULT 0`（显式标签回填版本号；当前解析器版本为 `1`，确保旧库升级后即使文件 `size`/`mtimeMs` 未变也会自动回填一次新标签字段）
   - 在 `apps/server/src/db/index.ts` 的 `INIT_SQL` 和 `apps/server/src/db/schema.ts` 中新增两张表：
     - `local_file_op_batches`：
       - `id TEXT PRIMARY KEY`（`lopb_<hex>`）
       - `kind TEXT NOT NULL`（`'DEDUP_QUARANTINE' | 'ORGANIZE_RENAME'`）
       - `transfer_mode TEXT NOT NULL DEFAULT 'MOVE'`（`'MOVE' | 'COPY' | 'HARDLINK'`）
       - `status TEXT NOT NULL`（`'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'INTERRUPTED' | 'FAILED'`）
       - `target_root_path TEXT`（隔离根目录或归集目标根目录；原地整理时为 null）
       - `options_json TEXT NOT NULL DEFAULT '{}'`
       - `warnings_json TEXT NOT NULL DEFAULT '[]'`（记录 `linkSync` 降级提示、启动对账说明等批次级告警）
       - `total_items INTEGER NOT NULL DEFAULT 0`
       - `moved_count INTEGER NOT NULL DEFAULT 0`
       - `skipped_count INTEGER NOT NULL DEFAULT 0`
       - `failed_count INTEGER NOT NULL DEFAULT 0`
       - `restored_count INTEGER NOT NULL DEFAULT 0`
       - `purged_count INTEGER NOT NULL DEFAULT 0`
       - `created_at INTEGER NOT NULL`
       - `finished_at INTEGER`
     - `local_file_op_items`：
       - `id TEXT PRIMARY KEY`（`lopi_<hex>`）
       - `batch_id TEXT NOT NULL REFERENCES local_file_op_batches(id) ON DELETE CASCADE`
       - `folder_id TEXT`（源 `local_music_folders.id`；若目录后续被删除则可为空）
       - `folder_name TEXT NOT NULL`
       - `source_path TEXT NOT NULL`
       - `target_path TEXT NOT NULL`
       - `keeper_path TEXT`（`DEDUP_QUARANTINE` 专用：移动前校验过的保留曲目路径）
       - `file_size_bytes INTEGER NOT NULL DEFAULT 0`
       - `modified_at_ms INTEGER NOT NULL DEFAULT 0`
       - `content_sha256 TEXT`（用于 `EXDEV` 移动、`COPY` 整理及去重批次）
       - `inode_key TEXT`（`HARDLINK` 整理记录 `dev:ino`，撤销时核对目标身份）
       - `sidecars_json TEXT NOT NULL DEFAULT '[]'`（`{ sourcePath: string; targetPath: string }` 对象数组）
       - `status TEXT NOT NULL`（`'PENDING' | 'MOVED' | 'SKIPPED' | 'FAILED' | 'RESTORED' | 'PURGED'`）
       - `error_message TEXT`
       - `created_at INTEGER NOT NULL`
       - `updated_at INTEGER NOT NULL`
     - 索引：`idx_local_music_tracks_size ON local_music_tracks(file_size_bytes)`、`idx_local_music_tracks_sha256 ON local_music_tracks(content_sha256)`、`idx_local_file_op_items_batch ON local_file_op_items(batch_id)`、`idx_local_file_op_batches_created ON local_file_op_batches(created_at DESC)`。
   - 在 `createDb()`（`apps/server/src/db/index.ts`）中沿用现有 `PRAGMA table_info(...)` + `ALTER TABLE` 幂等迁移模式。
   - 使用 `app_settings` 表以 `'local_folder_quarantine_dir'` 为键保存全局默认隔离目录。

2. **在 `packages/shared/src/schemas.ts` 和 `packages/shared/src/types.ts` 添加 Zod schemas 与 DTO**：
   - `LocalMusicFolderDto` 增加 `priorityOrder: number`。
   - `LocalMusicTrackDto` 增加 `albumArtist: string | null`、`trackNumber: number | null`、`discNumber: number | null`、`hasEmbeddedTags: boolean`、`contentSha256: string | null`。
   - `LocalMusicScanResultDto` 增加 `truncated: boolean` 和 `maxScanFiles: number`。
   - 新增 schemas/types：
     - `LocalFolderSettingsDto` / `UpdateLocalFolderSettingsSchema`：`{ quarantineDir: string | null; maxScanFiles: number }`（更新接口接收 `{ quarantineDir: string | null }`）。
     - `ReorderLocalFoldersSchema`：`{ folderIds: z.array(z.string().min(1)).min(1) }`。
     - `LocalDedupKeepStrategySchema`：`z.enum(['QUALITY_FIRST', 'FOLDER_PRIORITY'])`。
     - `LocalDedupScanSchema`：`{ folderIds: z.array(z.string().min(1)).min(1), keepStrategy: LocalDedupKeepStrategySchema.default('QUALITY_FIRST'), refreshBeforeScan: z.boolean().default(true) }`。
     - `LocalDedupQuarantineSchema`：`{ quarantineDir?: string, moveSidecars: z.boolean().default(true), pruneEmptyDirs: z.boolean().default(false), items: z.array(z.object({ trackId: z.string().min(1), keeperTrackId: z.string().min(1), expectedSizeBytes: z.number().int().nonnegative(), expectedModifiedAtMs: z.number().int().nonnegative(), keeperExpectedSizeBytes: z.number().int().nonnegative(), keeperExpectedModifiedAtMs: z.number().int().nonnegative() })).min(1) }`。
     - `LocalOrganizeModeSchema`：`z.enum(['IN_PLACE', 'CONSOLIDATE'])`。
     - `LocalOrganizeTransferModeSchema`：`z.enum(['MOVE', 'COPY', 'HARDLINK'])`。
     - `LocalOrganizeConflictPolicySchema`：`z.enum(['SKIP', 'APPEND_SUFFIX'])`。
     - `LocalOrganizePreviewSchema`：`{ folderIds: z.array(z.string().min(1)).min(1), mode: LocalOrganizeModeSchema, transferMode: LocalOrganizeTransferModeSchema.default('MOVE'), targetRootPath?: string, registerTargetFolderIfMissing: z.boolean().default(true), template: z.string().min(1).max(240), skipMissingCoreTags: z.boolean().default(true), conflictPolicy: LocalOrganizeConflictPolicySchema.default('SKIP'), moveSidecars: z.boolean().default(true), refreshBeforePreview: z.boolean().default(false) }`。
     - `LocalOrganizeExecuteSchema`：`{ mode: LocalOrganizeModeSchema, transferMode: LocalOrganizeTransferModeSchema.default('MOVE'), targetRootPath?: string, registerTargetFolderIfMissing: z.boolean().default(true), template: z.string().min(1).max(240), moveSidecars: z.boolean().default(true), pruneEmptyDirs: z.boolean().default(false), items: z.array(z.object({ trackId: z.string().min(1), targetPath: z.string().min(1), expectedSizeBytes: z.number().int().nonnegative(), expectedModifiedAtMs: z.number().int().nonnegative() })).min(1) }`。
     - `LocalFileOpBatchActionSchema`：`{ itemIds?: z.array(z.string().min(1)).optional() }`。
     - 配套响应 DTO：`LocalDedupItemDto`、`LocalDedupGroupDto`、`LocalDedupScanResultDto`、`LocalOrganizePreviewItemDto`（状态含 `'READY' | 'CONFLICT' | 'SKIPPED_MISSING_TAGS' | 'UNCHANGED' | 'UNSUPPORTED_HARDLINK'`）、`LocalOrganizePreviewResultDto`（含 `targetFolderRegistered: boolean`）、`LocalFileOpItemDto`、`LocalFileOpBatchDto`（含 `transferMode`、`warnings`、`'INTERRUPTED'` 状态）、`LocalFileOpBatchDetailDto`。

### 步骤 2：只读音频标签解析扩展与安全截断的非阻塞扫描器

1. **扩展 `apps/server/src/core/audio-tags.ts`**（严格只读，永不改写音频文件，见 [ADR-0001](../adr/0001-read-only-audio-tags.md)）：
   - 导出 `CURRENT_TAG_SCHEMA_VERSION = 1`。
   - 为 `ParsedAudioTags` 和 `RawMetaAccumulator` 增加 `albumArtist`、`trackNumber`、`discNumber`、`hasEmbeddedTags`。
   - 解析整数曲目号/碟片号（`parseSlashIndex(raw)`：如 `"03/12"` → `3`，拒绝 `<= 0` 或 `> 999`）：
     - `parseVorbisCommentBlock`：`TRACKNUMBER`、`DISCNUMBER`。
     - `parseId3v2`：ID3v2.3/2.4 `TRCK`、`TPOS`；ID3v2.2 `TRK`、`TPA`。
     - `parseMp4Atoms`：新增 `'trkn'` 与 `'disk'` 二进制 `data` atom（大端 `uint16`，位于 `data + 16 + 2`）。
   - 收紧 `hasEmbeddedTags` 为核心标签判定：`Boolean(acc.title || acc.artists.length > 0 || acc.albumArtist)`（仅含 `album` 或 `isrc` 而无内嵌标题/艺人时视为 `false`，避免文件名推断绕过 `skipMissingCoreTags`）。

2. **更新 `apps/server/src/core/local-folder.ts`**：
   - 将硬编码 `MAX_SCAN_FILES = 25_000` 替换为 `resolveMaxScanFiles()`：读取 `process.env.LOCAL_FOLDER_MAX_SCAN_FILES`；默认 `25_000`；`0` 表示不限制（`Infinity`）；非法值/负数回退 `25_000`。
   - `walk()` 触及上限且目录中仍有音频文件时，置 `truncated = true` 并推送显式告警：`达到单目录扫描上限 (${maxScanFiles})，超出部分未纳入索引，已有索引保持不变；可拆分子目录或设置环境变量 LOCAL_FOLDER_MAX_SCAN_FILES`。
   - **截断扫描保留旧索引**：只要 `truncated === true`，整体跳过“删除本次未遍历旧索引行”阶段（`toRemoveIds = []`，`removedMissing = 0`），仅 upsert 本次扫到的曲目，防止截断重扫误删超限目录外的既有曲目。
   - 事件循环让出与分批事务：每遍历 100 项或读取 100 个标签执行 `await new Promise<void>((r) => setImmediate(r))`，SQLite 按每 500 行分批提交，避免阻塞 `/api/health`。
   - 隔离目录排除：`walk()` 跳过 `realpathSync` 等于或位于已配置隔离目录内的任何子目录；`addFolder()` 拒绝与隔离目录重叠的新目录（`400`），并初始化 `priorityOrder` 为 `max(priorityOrder) + 1`。
   - `listFolders()` 按 `priorityOrder ASC, createdAt ASC` 排序，新增事务化的 `reorderFolders(folderIds)`。
   - 增量扫描仅在 `prev.fileSizeBytes === file.size && prev.modifiedAtMs === file.mtimeMs && prev.tagSchemaVersion >= CURRENT_TAG_SCHEMA_VERSION` 时跳过重解析；若仅因旧库 `tagSchemaVersion < 1` 触发回填而文件大小与修改时间未变，保留已有 `contentSha256`，否则清空为 `null`；写入 `tagSchemaVersion: CURRENT_TAG_SCHEMA_VERSION`。

### 步骤 3：共享的崩溃安全、防覆盖本地文件操作与历史引擎

新建 `apps/server/src/core/local-file-ops.ts`（参见 [ADR-0002](../adr/0002-quarantine-and-reconcile-only-recovery.md) 与 [ADR-0003](../adr/0003-overwrite-proof-move-and-hardlink-boundaries.md)）。

1. **路径、隔离目录与硬链接探测**：
   - `getQuarantineDir()` / `setQuarantineDir()` 持久化在 `app_settings`（`key = 'local_folder_quarantine_dir'`），校验不与任何已注册 `local_music_folders` 重叠、必要时创建目录并校验 `W_OK`。
   - `assertPathNotOverlapping(targetPath, otherRoots, label)`：对最近已存在祖先做 `realpathSync` + 拼接相对尾路径，双向拒绝包含与相等（`400`）。
   - `getDeviceId(targetPath)` 与 `probeHardlinkSupport(srcSamplePath, targetRootDir)`：供硬链接整理预览与跨盘硬链接隔离提前探测同盘和硬链接支持能力。

2. **流式 SHA-256 与目录 `fsync` 辅助**：
   - `computeFileSha256(filePath)`：256 KiB 分块流式计算 SHA-256。
   - `bestEffortFsyncDir(dirPath)`：只读打开目标父目录并调用 `fs.fsyncSync(fd)`，对不支持目录 `fsync` 的挂载点（如部分 SMB）静默忽略 `EINVAL`/`EBADF`/`EPERM`/`ENOTSUP`。

3. **同源 Sidecar 与空目录清理**：
   - `SIDECAR_EXTENSIONS = new Set(['.lrc', '.txt'])`，`findSameStemSidecars(audioPath)` 严格按小写无扩展文件名匹配，绝不误动 `cover.jpg` 等共享封面文件。
   - `pruneEmptyParentDirs(startDir, stopAtRootDir)`：仅向上清理严格位于 `stopAtRootDir` 之内的空子目录，永不删除根目录本身。

4. **防覆盖原子传输原语（`safeMoveFile`、`safeCopyFile`、`safeHardlinkFile`）**：
   - 公共前置校验：核对源文件当前 `(size, mtimeMs)` 与预期值一致，不一致则返回 `SKIPPED`（“源文件在执行前已被修改，已跳过”）。
   - `placeFileWithoutOverwrite(fromPath, destPath, warnings)`：
     - 优先执行 `fs.linkSync(fromPath, destPath)`：目标已存在时内核原子返回 `EEXIST` → 直接 `SKIPPED`（消除 `existsSync → renameSync` 覆盖窗口）；
     - `EXDEV` 向外抛出交由跨盘路径处理；
     - 仅当底层文件系统不支持硬链接（返回 `EPERM`/`ENOTSUP`/`EACCES`）时，降级回 `existsSync` + `renameSync` 并在批次 `warnings_json` 记录一次降级告警。
   - **`safeMoveFile(srcPath, destPath, opts)`**：
     - **同盘**：调用 `placeFileWithoutOverwrite(srcPath, destPath)`，硬链成功后 `fs.unlinkSync(srcPath)`（降级 `renameSync` 时已完成移动）。
     - **跨盘（`EXDEV`）**：
       1. 流式复制到目标同目录临时文件 `*.tunesync.tmp.<rand>`，同时计算源流与复制流 SHA-256；
       2. 校验 `tmpStat.size === srcStat.size` **且** `destSha256 === srcSha256`；
       3. 对临时文件执行 `fs.fsyncSync(tmpFd)` 刷盘；
       4. 通过 `placeFileWithoutOverwrite(tmpPath, destPath)` 防覆盖落位并清理 `tmpPath`；
       5. 调用 `bestEffortFsyncDir(path.dirname(destPath))` 刷盘目录项；
       6. **删源前二次核对源文件**：再次 `statSync(srcPath)` 核对 `(size, mtimeMs)` 未在复制途中被外部改写；若已被改动则**绝不删源**，保留两边并标 `FAILED`（提示人工核对）；
       7. `fs.unlinkSync(srcPath)`；任何异常在 `catch` 中清理临时文件且不动源文件。
   - **`safeCopyFile(srcPath, destPath, opts)`**：复用上述跨盘 1–5 步（SHA-256 校验 + `fsync` + 防覆盖落位 + 目录 `fsync`），保留源文件不动，返回 `contentSha256`。
   - **`safeHardlinkFile(srcPath, destPath, opts)`**：直接 `fs.linkSync(srcPath, destPath)`，`EEXIST` 跳过，`EXDEV`/`EPERM`/`ENOTSUP` 明确失败（绝不静默降级复制），返回 `inodeKey`。

5. **依赖图移动规划器（`planBatchExecutionOrder`）**：
   - 同时服务于 `ORGANIZE_RENAME (MOVE)` 执行与 `MOVE` 批次的撤销/恢复。
   - 使用大小写不敏感的规范路径键构建源 → 目标依赖图：
     - **无环链（`A→B, B→C`）**：按逆拓扑序执行（先 `B→C`，再 `A→B`）；
     - **环路（`A↔B`）与仅大小写改名（`song.flac→Song.flac`）**：自动拆为两步同目录临时中转（`src → .tunesync.stage.<rand> → target`）；
     - 同源 `.lrc`/`.txt` sidecar 遵循同一顺序与中转步骤。

6. **批次持久化、启动崩溃对账、撤销/恢复与彻底清除**：
   - **`reconcileInterruptedBatches()`**（在 `apps/server/src/app.ts` 服务启动时执行一次）：
     - 查找所有 `status = 'RUNNING'` 的未结束批次，清理相关目标目录下残留的 `.tunesync.tmp.*` / `.tunesync.stage.*` 孤儿临时文件；
     - **绝不自动续跑剩余项**，逐项按磁盘事实核对 `PENDING` 项：
       - `MOVE` 批次：源无目标有 → `MOVED`（同步核对 sidecar）；源与目标并存 → `FAILED`（提示中断导致两边并存，绝不自动删源）；源有目标无 → `SKIPPED`（原因“服务中断未执行”）；
       - `COPY`/`HARDLINK` 批次：目标存在且匹配预期尺寸/哈希/inode → `MOVED`；残缺不匹配 → `FAILED`；目标不存在 → `SKIPPED`；
     - 更新统计计数并将批次状态置为 `INTERRUPTED`。
   - `executeBatch(params)`：先在单事务写入 `RUNNING` 批次与全部 `PENDING` 项，再按规划顺序执行、实时更新每项状态，最后汇总计数、`warnings_json` 与最终状态（`COMPLETED` / `PARTIAL` / `FAILED`）。
   - `restoreBatchItems(batchId, itemIds)`：
     - `DEDUP_QUARANTINE` 与 `ORGANIZE_RENAME (MOVE)`：经 `planBatchExecutionOrder` 反向执行 `target_path → source_path`（原路径若已有新文件则跳过报错不覆盖；若 `target_path` 已消失则提示可能被后续批次移动），恢复 sidecar，标记 `RESTORED`。
     - `ORGANIZE_RENAME (COPY | HARDLINK)`：先确认 `source_path` 仍在，且 `target_path` 仍匹配记录的 `(size, mtimeMs)` 及 `inode_key`（硬链）或 `content_sha256`（复制）；若源缺失或目标被用户改动则跳过并告警，否则安全删除目标副本/硬链接与未改动 sidecar，并清理空目录。
     - **恢复后立即刷新索引**：对受影响的已注册 `local_music_folders` 执行快速增量索引更新，确保曲目列表与统计立即恢复。
   - `purgeQuarantineItems(batchId, itemIds)`：仅允许 `DEDUP_QUARANTINE` 批次，逐项校验 `realpathSync` 严格位于 `batch.target_root_path` 内后再删除音频与 sidecar、清理隔离空目录、标记 `PURGED`。

### 步骤 4：两层跨目录与目录内去重服务

新建 `apps/server/src/core/local-folder-dedup.ts`（依赖步骤 1–3，与步骤 5 独立）。复用 `classifier/rules.ts` 与 `matcher.ts`。

1. **`scanDuplicates(input)`**：
   - 校验 `folderIds`；`refreshBeforeScan` 时先逐目录扫描并汇总截断标记与告警。
   - **第一层（`EXACT`）**：按 `fileSizeBytes > 0` 分桶，同大小 ≥ 2 首按需流式计算并缓存 `content_sha256`（每 10 首 `setImmediate` 让出），按 `content_sha256` 聚组。
   - **第二层（`FUZZY`）**：每个 `EXACT` 组取 1 首代表曲目 + 其余非精确重复曲目参与；按 `classifyTrackByRules` 归入 `LIVE | REMIX | INSTRUMENTAL | ACOUSTIC | MAIN` 五类版本桶；无核心内嵌标签且为通用占位名/未知艺人时跳过模糊分组；
     - **ISRC 分组受版本桶约束**：按 `(normalizedIsrc, versionBucket)` 分组，防止脏 ISRC 标签把 `LIVE`/`REMIX` 等不同版本与 `MAIN` 合并；
     - 其余按规范化核心标题 + 版本桶聚类（`artistSimilarity >= 0.70`、`titleSimilarity >= 0.90`、双有时长时差值 `<= 10_000ms`）。
   - **范围、保留项与硬链接边界**：
     - 标记 `CROSS_FOLDER` / `INTRA_FOLDER`，按 `QUALITY_FIRST` 或 `FOLDER_PRIORITY` 选出 `defaultKeeperTrackId`。
     - 记录每项 `inodeKey = "${st.dev}:${st.ino}"`，与 keeper 同 inode 的标为 `isHardlink: true`、`defaultSelectedForQuarantine: false`，且**不计入 `exactReclaimableBytes`**（删除硬链接释放 0 字节）。

2. **`executeQuarantine(input)`**：
   - 校验隔离目录存在且不与已注册音乐目录重叠；禁止把 `keeperTrackId` 纳入同批隔离名单。
   - 隔离路径为 `path.join(quarantineDir, batchId, folderSubdirName, track.relativePath)`。
   - 逐项 `preCheck` 强制校验两件事：
     1. **Keeper 完整性复核**：校验 keeper 可读、非空且 `(size, mtimeMs)` 与扫描时传入的 `(keeperExpectedSizeBytes, keeperExpectedModifiedAtMs)` 一致；
     2. **禁止跨盘隔离硬链接**：若待隔离项与 keeper 共享同一 inode 且与隔离目录不在同一挂载点（`dev` 不同），跳过并报错（避免跨盘复制硬链接导致磁盘空间反增）。
   - 委托 `fileOps.executeBatch({ kind: 'DEDUP_QUARANTINE', transferMode: 'MOVE', ... })`，成功后从 `local_music_tracks` 删除已 `MOVED` 行并重算目录统计。

### 步骤 5：MusicBee 风格只读标签整理与重命名服务

新建 `apps/server/src/core/local-folder-organize.ts`（依赖步骤 1–3，与步骤 4 独立）。

1. **内置模板预设与路径渲染**：
   - 预设：`classic`（`<AlbumArtist>/<Album>/<Track> - <Title>`）、`year_album`（`<AlbumArtist>/<Year> - <Album>/<Track> - <Title>`）、`multi_disc`（`<AlbumArtist>/<Album>/<Disc>-<Track> - <Title>`）、`flat`（`<Artist> - <Title>`）、`by_format`（`<Format>/<AlbumArtist>/<Album>/<Track> - <Title>`）。
   - 支持变量：`<AlbumArtist>`、`<Artist>`、`<Album>`、`<Year>`、`<Disc>`、`<Track>`、`<Title>`、`<Format>`；空可选变量自动清理相邻分隔符；逐段过滤 Windows/SMB 非法字符与末尾点号并限制段长 180 字符。

2. **`previewOrganize(input)`**：
   - 校验参数：`IN_PLACE` 模式下仅允许 `transferMode === 'MOVE'`（否则 `400`）。
   - `CONSOLIDATE` 模式下校验 `targetRootPath` 不与隔离目录重叠，并计算 `targetFolderRegistered`（目标目录是否已注册为 `local_music_folders`）。
   - 当 `transferMode === 'HARDLINK'` 时，提前调用 `fileOps.probeHardlinkSupport` 探测每个源目录与目标目录是否同挂载点且支持硬链接；不支持的目录曲目直接标为 `UNSUPPORTED_HARDLINK` 并说明原因（绝不静默降级复制）。
   - 逐曲判断缺失核心标签（`SKIPPED_MISSING_TAGS`）、目标与源完全一致（`UNCHANGED`）与大小写不敏感路径碰撞：
     - `MOVE` 模式下，目标命中本批其他曲目的待移走源路径（链式 `A→B, B→C` / 互换 `A↔B`）或自身仅大小写改名时，标为 `READY`（由步骤 3 移动规划器安全执行）；
     - `COPY` / `HARDLINK` 模式下源文件留在原地，目标路径已存在一律视为冲突；
     - 冲突按 `conflictPolicy` 标为 `CONFLICT`（`SKIP`）或追加 ` (2)`/` (3)`（`APPEND_SUFFIX`）。

3. **`executeOrganize(input)`**：
   - 复核 `IN_PLACE` 仅限 `MOVE` 以及每项 `targetPath` 严格位于允许根目录下（防路径穿越）。
   - 委托 `fileOps.executeBatch({ kind: 'ORGANIZE_RENAME', transferMode: input.transferMode, ... })`（sidecar 跟随同一种 `transferMode`；`pruneEmptyDirs` 仅在 `MOVE` 时生效）。
   - 若 `mode === 'CONSOLIDATE' && input.registerTargetFolderIfMissing` 且目标目录尚未注册，执行完成后自动注册为新的 `local_music_folders`；随后立即对受影响的已注册源目录与目标目录刷新索引。

### 步骤 6：API 路由、服务装配与多用户管理员限制

1. **在 `apps/server/src/app.ts` 装配服务**：
   - 实例化 `LocalFileOpsService`、`LocalFolderDedupService`、`LocalFolderOrganizeService` 并挂载到 `ServerBundle`。
   - 启动时调用一次 `localFileOpsService.reconcileInterruptedBatches()` 完成遗留 `RUNNING` 批次的对账定态。
   - 多用户模式下限制非管理员调用所有本地文件变更接口（`PUT /api/local-folders/settings`、`PUT /api/local-folders/priority`、`POST /api/local-folders/dedup/quarantine`、`POST /api/local-folders/organize/execute`、`POST /api/local-folders/operations/:batchId/restore`、`POST /api/local-folders/operations/:batchId/purge`）。

2. **在 `apps/server/src/routes/local-folders.ts` 注册全部 11 条路由**（扫描/隔离/预览/执行/恢复/清除均支持 `runMaybeAsync`），统一用 Step 1 Zod schema 校验并映射 `LocalFolderError`。

### 步骤 7：Web UI 子视图、曲库审计入口与双语 i18n

1. **扩展 `apps/web/src/api.ts`**：接入全部新接口，异步任务路由使用 `requestAsync`。
2. **拆分扩展 `LocalMusicFolderPanel`**（顶部 4 项 `SegmentedControl`）：
   - `folders`：目录管理、优先级上下移、全局默认隔离目录配置条、截断扫描告警条。
   - `dedup`（`LocalDedupSubView.tsx`）：多目录选择、策略切换、精确/模糊分标签展示（可回收空间排除硬链接；硬链接默认不选且展示 0 字节与跨盘限制提示）、隔离确认弹窗（提交 item 与 keeper 预期 `size`/`mtimeMs`）以及“继续整理保留曲目 →”快捷跳转。
   - `organize`（`LocalOrganizeSubView.tsx`）：位置模式（`IN_PLACE`/`CONSOLIDATE`）与传输方式（`MOVE`/`COPY`/`HARDLINK`，原地整理时禁用复制/硬链）选择、目标目录快选与未注册目录自动加入索引默认勾选开关、模板预设与变量胶囊、含 `UNSUPPORTED_HARDLINK` 的 5 态预览表与执行确认弹窗。
   - `history`（`LocalOpsHistorySubView.tsx`）：批次卡片展示传输方式、`INTERRUPTED` 中断告警态与批次警告列表，支持逐项/整批“恢复原路径 / 撤销”（区分说明复制/硬链撤销条件），以及仅限 `DEDUP_QUARANTINE` 批次的二次确认“彻底清除”。
3. **在「我的曲库 → 曲库审计」增加一键跳转「本地跨目录去重」按钮**（`App.tsx`、`LibraryAuditPanel.tsx`）。
4. **同步完善 `zh-CN.json` 与 `en-US.json`**，确保零硬编码中文、双语键与占位符完全一致并通过 `i18n-locales.test.ts`。

## 关键文件与锚点

- `apps/server/src/db/index.ts`（`INIT_SQL` 第 219–254 行及 `createDb()` 幂等迁移）
- `apps/server/src/core/audio-tags.ts`（`parseVorbisCommentBlock`、`parseId3v2`、`parseMp4Atoms`、`readAudioFileTags`）
- `apps/server/src/core/local-folder.ts`（`MAX_SCAN_FILES`、`scanFolder`、`addFolder`、`listFolders`）
- `apps/server/src/core/playlist-polish.ts`（`normalizeTrackDedupeKey` 第 58–70 行）与 `apps/server/src/core/classifier/rules.ts`
- `apps/server/src/app.ts`（第 198–221 行多用户权限门控与启动初始化）

## 验证方案

1. **自动化单元与集成测试（新建 `apps/server/src/local-folder-dedup-organize.test.ts`）**：
   - **截断保留与旧库回填**：先完整索引 3 首，再以 `LOCAL_FOLDER_MAX_SCAN_FILES=2` 重扫 → `truncated: true` 且第 3 首保留在索引中；模拟 `tag_schema_version = 0` 旧行在 `size`/`mtimeMs` 不变下自动回填新标签并保留 `content_sha256`；仅有 `album` 标签的文件 `hasEmbeddedTags === false`。
   - **精确去重 + 硬链接边界**：2 目录 3 份相同 FLAC → 精确分组按目录优先级选 keeper 并缓存 SHA-256；硬链接默认不勾选、不计入 `exactReclaimableBytes`，跨挂载点隔离硬链接被明确阻止。
   - **模糊去重 + ISRC 版本桶 + Keeper 漂移保护**：同歌 FLAC vs MP3 归入模糊组；同歌 `MAIN` 与 `LIVE` 即使携带相同脏 ISRC 也不合并；隔离前修改 keeper 会安全跳过重复项移动。
   - **防覆盖移动 + 跨盘加固 + 启动崩溃对账 + 恢复即刷新索引 + 彻底清除**：
     - 隔离移动音频与 `.lrc`、保留 `cover.jpg`、清理空子目录；
     - `linkSync` 遇并发目标 `EEXIST` 原子跳过不覆盖；不支持硬链（`EPERM`/`ENOTSUP`）降级 `existsSync + renameSync` 并记录批次告警；
     - `EXDEV` 验证流式复制 + 大小与 SHA-256 校验 + `fsync` + 防覆盖落位 + 目录 `fsync` + 删源前二次核对源文件（复制中途改动源文件则两边保留并标 `FAILED`；复制出错自动删 `.tmp`）；
     - 预置 `RUNNING` 批次含 3 类 `PENDING` 项与孤儿 `.tmp`，验证启动对账将其定态为 `INTERRUPTED`、准确分类 `MOVED`/`FAILED`/`SKIPPED` 且不自动续跑；
     - 恢复操作把音频和 `.lrc` 移回并立即恢复 `local_music_tracks` 与目录统计，目标冲突不覆盖；清除仅限 `target_root_path` 内并标 `PURGED`。
   - **MusicBee 整理（`MOVE`/`COPY`/`HARDLINK`）、移动规划器与自动注册**：
     - 模板渲染、缺标签跳过、碰撞策略（`SKIP` / `APPEND_SUFFIX`）；
     - `A→B, B→C` 链式移动、`A↔B` 路径互换、`song.flac→Song.flac` 仅大小写改名均在预览显示 `READY`，执行与撤销全部成功；
     - `COPY` 保留源文件，撤销仅删未改动副本、跳过用户改过的副本；
     - `HARDLINK` 同盘生成同 inode 硬链、跨盘在预览标 `UNSUPPORTED_HARDLINK` 不静默复制、`IN_PLACE + COPY/HARDLINK` 返回 `400`、撤销安全解链；
     - `CONSOLIDATE` 至未注册目录在 `registerTargetFolderIfMissing: true` 下自动注册并索引。
   - **安全与权限门控**：隔离目录与音乐目录重叠返回 `400`；多用户非管理员调用变更接口返回 `403`。

2. **在 `dev` 分支运行验证命令**：
   - `pnpm --filter @tunesync/shared build`
   - `pnpm -r typecheck`
   - `pnpm --filter @tunesync/server test -- src/local-folder-dedup-organize.test.ts src/phase10-local-folder-xml.test.ts src/i18n-locales.test.ts`
   - `pnpm build`

3. **浏览器在线 UI 冒烟检查**：
   - 使用含重复文件与 `.lrc` sidecar 的临时目录验证「本地音乐目录」4 个子视图及「曲库审计」入口，在 `zh-CN` / `en-US` 双语下实测去重隔离/恢复与整理（移动/复制/硬链接）预览/执行/撤销。
