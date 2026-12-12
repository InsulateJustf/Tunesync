# Local Music Multi-Directory Deduplication & MusicBee-Style Organize Plan

## Context

TuneSync (`1.0.0-beta.6`) currently scans individual mounted local music folders for browsing and streaming-playlist matching, with no cross-directory duplicate detection, quarantine/restore workflow, or tag-based file organization. This plan adds two-tier local music deduplication (exact content SHA-256 + strict version-bucketed fuzzy tag matching), a reversible quarantine/restore/purge workflow, and MusicBee-style read-only-tag file/folder organization (`Move` / `Copy` / `Hardlink`) inside the existing「本地音乐目录」panel, sharing one crash-safe, overwrite-proof, cross-mount (`EXDEV`) file-operations and SQLite batch-history engine.

## Repository & Workflow Constraints

- **Git branching**:
  - `main` remains untouched as the clean upstream-tracking branch (`listill/Tunesync`).
  - All implementation, documentation, and verification commits happen on local branch `dev`.
  - Push to `origin/localmusic` (`git push origin dev:localmusic`) **only** after explicit user approval.
- **Documentation layout**:
  - All project documentation lives under `docs/` (`docs/GLOSSARY.md`, `docs/adr/`, `docs/plan/`). Do not place Markdown documents in the repository root except `README*`.
  - Reference domain terms in [docs/GLOSSARY.md](../GLOSSARY.md) and architectural trade-offs in [docs/adr/](../adr/).

## Approach

Execute steps in order so TypeScript compilation and existing tests stay green after each step. Steps 4 and 5 depend on Step 3 and are independent of each other.

### Step 1: SQLite schema, idempotent migrations, and shared contracts

1. **Extend `apps/server/src/db/schema.ts` and `apps/server/src/db/index.ts`**:
   - Add columns to `local_music_folders`:
     - `priority_order INTEGER NOT NULL DEFAULT 0` (lower number = higher keep priority).
   - Add columns to `local_music_tracks`:
     - `content_sha256 TEXT` (nullable; populated on demand for same-size dedup candidates, cleared whenever `file_size_bytes` or `modified_at_ms` changes)
     - `album_artist TEXT`
     - `track_number INTEGER`
     - `disc_number INTEGER`
     - `has_embedded_tags INTEGER NOT NULL DEFAULT 0`
     - `tag_schema_version INTEGER NOT NULL DEFAULT 0` (explicit backfill version; current parser emits `1` so upgraded legacy rows re-parse once even when `size`/`mtimeMs` are unchanged)
   - Add two tables to `INIT_SQL` in `apps/server/src/db/index.ts` and Drizzle schema in `apps/server/src/db/schema.ts`:
     - `local_file_op_batches`:
       - `id TEXT PRIMARY KEY` (`lopb_<hex>`)
       - `kind TEXT NOT NULL` (`'DEDUP_QUARANTINE' | 'ORGANIZE_RENAME'`)
       - `transfer_mode TEXT NOT NULL DEFAULT 'MOVE'` (`'MOVE' | 'COPY' | 'HARDLINK'`)
       - `status TEXT NOT NULL` (`'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'INTERRUPTED' | 'FAILED'`)
       - `target_root_path TEXT` (quarantine root or consolidate root; null for in-place organize)
       - `options_json TEXT NOT NULL DEFAULT '{}'`
       - `warnings_json TEXT NOT NULL DEFAULT '[]'` (records linkSync fallback notices, startup reconciliation notes, etc.)
       - `total_items INTEGER NOT NULL DEFAULT 0`
       - `moved_count INTEGER NOT NULL DEFAULT 0`
       - `skipped_count INTEGER NOT NULL DEFAULT 0`
       - `failed_count INTEGER NOT NULL DEFAULT 0`
       - `restored_count INTEGER NOT NULL DEFAULT 0`
       - `purged_count INTEGER NOT NULL DEFAULT 0`
       - `created_at INTEGER NOT NULL`
       - `finished_at INTEGER`
     - `local_file_op_items`:
       - `id TEXT PRIMARY KEY` (`lopi_<hex>`)
       - `batch_id TEXT NOT NULL REFERENCES local_file_op_batches(id) ON DELETE CASCADE`
       - `folder_id TEXT` (source `local_music_folders.id`, nullable if folder later deleted)
       - `folder_name TEXT NOT NULL`
       - `source_path TEXT NOT NULL`
       - `target_path TEXT NOT NULL`
       - `keeper_path TEXT` (for `DEDUP_QUARANTINE`: the kept copy's path verified before move)
       - `file_size_bytes INTEGER NOT NULL DEFAULT 0`
       - `modified_at_ms INTEGER NOT NULL DEFAULT 0`
       - `content_sha256 TEXT` (persisted for `EXDEV` moves, `COPY` items, and dedup batches)
       - `inode_key TEXT` (persisted `dev:ino` for `HARDLINK` items so Restore verifies target identity)
       - `sidecars_json TEXT NOT NULL DEFAULT '[]'` (JSON array of `{ sourcePath: string; targetPath: string }`)
       - `status TEXT NOT NULL` (`'PENDING' | 'MOVED' | 'SKIPPED' | 'FAILED' | 'RESTORED' | 'PURGED'`)
       - `error_message TEXT`
       - `created_at INTEGER NOT NULL`
       - `updated_at INTEGER NOT NULL`
     - Indexes: `idx_local_music_tracks_size ON local_music_tracks(file_size_bytes)`, `idx_local_music_tracks_sha256 ON local_music_tracks(content_sha256)`, `idx_local_file_op_items_batch ON local_file_op_items(batch_id)`, `idx_local_file_op_batches_created ON local_file_op_batches(created_at DESC)`.
   - Add idempotent `PRAGMA table_info(...)` + `ALTER TABLE` blocks in `createDb()` (`apps/server/src/db/index.ts`), following the existing migration pattern for `ai_curated_playlists` and `daily_discovery_configs`.
   - Store the global default quarantine directory in existing `app_settings` under key `'local_folder_quarantine_dir'`.

2. **Add Zod schemas and DTOs in `packages/shared/src/schemas.ts` and `packages/shared/src/types.ts`**:
   - Extend `LocalMusicFolderDto` with `priorityOrder: number`.
   - Extend `LocalMusicTrackDto` with `albumArtist: string | null`, `trackNumber: number | null`, `discNumber: number | null`, `hasEmbeddedTags: boolean`, `contentSha256: string | null`.
   - Extend `LocalMusicScanResultDto` with `truncated: boolean` and `maxScanFiles: number`.
   - Add schemas/types:
     - `LocalFolderSettingsDto` / `UpdateLocalFolderSettingsSchema`: `{ quarantineDir: string | null; maxScanFiles: number }` (update accepts `{ quarantineDir: string | null }`).
     - `ReorderLocalFoldersSchema`: `{ folderIds: z.array(z.string().min(1)).min(1) }`.
     - `LocalDedupKeepStrategySchema`: `z.enum(['QUALITY_FIRST', 'FOLDER_PRIORITY'])`.
     - `LocalDedupScanSchema`: `{ folderIds: z.array(z.string().min(1)).min(1), keepStrategy: LocalDedupKeepStrategySchema.default('QUALITY_FIRST'), refreshBeforeScan: z.boolean().default(true) }`.
     - `LocalDedupQuarantineSchema`: `{ quarantineDir?: string, moveSidecars: z.boolean().default(true), pruneEmptyDirs: z.boolean().default(false), items: z.array(z.object({ trackId: z.string().min(1), keeperTrackId: z.string().min(1), expectedSizeBytes: z.number().int().nonnegative(), expectedModifiedAtMs: z.number().int().nonnegative(), keeperExpectedSizeBytes: z.number().int().nonnegative(), keeperExpectedModifiedAtMs: z.number().int().nonnegative() })).min(1) }`.
     - `LocalOrganizeModeSchema`: `z.enum(['IN_PLACE', 'CONSOLIDATE'])`.
     - `LocalOrganizeTransferModeSchema`: `z.enum(['MOVE', 'COPY', 'HARDLINK'])`.
     - `LocalOrganizeConflictPolicySchema`: `z.enum(['SKIP', 'APPEND_SUFFIX'])`.
     - `LocalOrganizePreviewSchema`: `{ folderIds: z.array(z.string().min(1)).min(1), mode: LocalOrganizeModeSchema, transferMode: LocalOrganizeTransferModeSchema.default('MOVE'), targetRootPath?: string, registerTargetFolderIfMissing: z.boolean().default(true), template: z.string().min(1).max(240), skipMissingCoreTags: z.boolean().default(true), conflictPolicy: LocalOrganizeConflictPolicySchema.default('SKIP'), moveSidecars: z.boolean().default(true), refreshBeforePreview: z.boolean().default(false) }`.
     - `LocalOrganizeExecuteSchema`: `{ mode: LocalOrganizeModeSchema, transferMode: LocalOrganizeTransferModeSchema.default('MOVE'), targetRootPath?: string, registerTargetFolderIfMissing: z.boolean().default(true), template: z.string().min(1).max(240), moveSidecars: z.boolean().default(true), pruneEmptyDirs: z.boolean().default(false), items: z.array(z.object({ trackId: z.string().min(1), targetPath: z.string().min(1), expectedSizeBytes: z.number().int().nonnegative(), expectedModifiedAtMs: z.number().int().nonnegative() })).min(1) }`.
     - `LocalFileOpBatchActionSchema`: `{ itemIds?: z.array(z.string().min(1)).optional() }`.
     - Matching response DTOs: `LocalDedupItemDto`, `LocalDedupGroupDto`, `LocalDedupScanResultDto`, `LocalOrganizePreviewItemDto` (statuses: `'READY' | 'CONFLICT' | 'SKIPPED_MISSING_TAGS' | 'UNCHANGED' | 'UNSUPPORTED_HARDLINK'`), `LocalOrganizePreviewResultDto` (includes `targetFolderRegistered: boolean`), `LocalFileOpItemDto`, `LocalFileOpBatchDto` (includes `transferMode`, `warnings`, `'INTERRUPTED'` status), `LocalFileOpBatchDetailDto`.

### Step 2: Audio tag parser extension & non-blocking scanner with safe truncation

1. **Extend `apps/server/src/core/audio-tags.ts`** (read-only parsing, never modifies audio files; see [ADR-0001](../adr/0001-read-only-audio-tags.md)):
   - Export `CURRENT_TAG_SCHEMA_VERSION = 1`.
   - Add `albumArtist: string | null`, `trackNumber: number | null`, `discNumber: number | null`, `hasEmbeddedTags: boolean` to `ParsedAudioTags` and `RawMetaAccumulator`.
   - Parse integer track/disc numbers (`parseSlashIndex(raw)`: parses `"03/12"` → `3`, rejects `<= 0` or `> 999`):
     - `parseVorbisCommentBlock`: `TRACKNUMBER`, `DISCNUMBER`.
     - `parseId3v2`: ID3v2.3/2.4 `TRCK`, `TPOS`; ID3v2.2 `TRK`, `TPA`.
     - `parseMp4Atoms`: add `'trkn'` and `'disk'` binary `data` atoms (big-endian `uint16` at payload offset `data + 16 + 2`).
   - Tighten `hasEmbeddedTags` to Core Tags: `Boolean(acc.title || acc.artists.length > 0 || acc.albumArtist)` (a file carrying only an embedded `album` or `isrc` without embedded title/artist does **not** qualify as having Core Tags).
   - Return `albumArtist: acc.albumArtist ?? null`, `trackNumber: acc.trackNumber ?? null`, `discNumber: acc.discNumber ?? null`, `hasEmbeddedTags`.

2. **Update `apps/server/src/core/local-folder.ts`**:
   - Replace hardcoded `MAX_SCAN_FILES = 25_000` with `resolveMaxScanFiles(): number`: reads `process.env.LOCAL_FOLDER_MAX_SCAN_FILES`; default `25_000`; `0` means unlimited (`Number.POSITIVE_INFINITY`); invalid/negative falls back to `25_000`.
   - When `walk()` reaches `maxScanFiles` and another audio file exists, set `truncated = true`, push explicit warning `达到单目录扫描上限 (${maxScanFiles})，超出部分未纳入索引，已有索引保持不变；可拆分子目录或设置环境变量 LOCAL_FOLDER_MAX_SCAN_FILES` to `warnings`, and return `{ ..., truncated, maxScanFiles }`.
   - **Truncated Scan preservation**: when `truncated === true`, skip the missing-row deletion phase completely (`toRemoveIds = []`, `removedMissing = 0`) so previously indexed tracks beyond the scan cutoff are preserved rather than wiped.
   - Make `scanFolder()` yield to the event loop via `await new Promise<void>((r) => setImmediate(r))` every 100 walked entries and every 100 tag reads, and commit `toUpsert` / `toRemoveIds` in SQLite transaction chunks of 500 rows so `/api/health` never stalls on cold scans.
   - Accept optional quarantine exclusion root (resolved via `LocalFileOpsService.getQuarantineDir()`): during `walk()`, skip any directory whose `realpathSync` equals or is inside the configured quarantine root.
   - In `addFolder()`: reject (`400`) if the resolved path equals, contains, or is contained by the configured quarantine root; initialize `priorityOrder` to `max(priorityOrder) + 1`.
   - In `listFolders()`: order by `asc(localMusicFolders.priorityOrder), asc(localMusicFolders.createdAt)`.
   - Add `reorderFolders(folderIds: string[]): LocalMusicFolderDto[]` updating `priorityOrder` in a transaction.
   - In incremental scan loop: skip re-parsing only when `prev.fileSizeBytes === file.size && prev.modifiedAtMs === file.mtimeMs && prev.tagSchemaVersion >= CURRENT_TAG_SCHEMA_VERSION`. When re-parsing a legacy row whose `size` and `mtimeMs` did not change, preserve its cached `contentSha256`; when `size` or `mtimeMs` changed (or on insert), clear `contentSha256: null`. Always persist `albumArtist`, `trackNumber`, `discNumber`, `hasEmbeddedTags`, and `tagSchemaVersion: CURRENT_TAG_SCHEMA_VERSION`.

### Step 3: Shared crash-safe, overwrite-proof local file operations & quarantine/history engine

Create `apps/server/src/core/local-file-ops.ts` (see [ADR-0002](../adr/0002-quarantine-and-reconcile-only-recovery.md) and [ADR-0003](../adr/0003-overwrite-proof-move-and-hardlink-boundaries.md)).

1. **Path & quarantine settings management**:
   - `getQuarantineDir(): string | null` / `setQuarantineDir(rawPath: string | null): LocalFolderSettingsDto` persisted in `app_settings` (`key = 'local_folder_quarantine_dir'`).
   - `assertPathNotOverlapping(targetPath: string, otherRoots: string[], label: string)`: resolves existing ancestor via `fs.realpathSync` + remaining relative tail so non-existent target paths are normalized safely; rejects (`400`) if `target === root`, `target` is inside `root`, or `root` is inside `target`.
   - Setting `quarantineDir` validates it does not overlap any existing `local_music_folders.folder_path`, creates the directory if missing (`fs.mkdirSync(..., { recursive: true })`), and checks write access via `fs.accessSync(dir, fs.constants.W_OK)`.
   - Helper `getDeviceId(targetPath: string): number` (resolving nearest existing ancestor) and `probeHardlinkSupport(srcSamplePath: string, targetRootDir: string): { supported: boolean; reason?: string }` for upfront `HARDLINK` preview validation and cross-mount checks.

2. **Streaming SHA-256 & best-effort directory `fsync` helpers**:
   - `computeFileSha256(filePath: string): Promise<string>`: streams via `fs.createReadStream(filePath, { highWaterMark: 256 * 1024 })` into `crypto.createHash('sha256')`.
   - `bestEffortFsyncDir(dirPath: string): void`: opens `dirPath` read-only and calls `fs.fsyncSync(fd)`, silently ignoring `EINVAL`/`EBADF`/`EPERM`/`ENOTSUP` on filesystems (e.g. certain SMB mounts) that do not support directory `fsync`.

3. **Sidecar discovery & empty directory pruning**:
   - `SIDECAR_EXTENSIONS = new Set(['.lrc', '.txt'])`.
   - `findSameStemSidecars(audioPath: string): string[]`: reads `path.dirname(audioPath)` once, matches files with identical lowercase basename stem (`path.parse(audioPath).name.toLowerCase()`) and extension in `SIDECAR_EXTENSIONS`. Never matches shared album art (`cover.jpg`, `folder.jpg`, etc.).
   - `pruneEmptyParentDirs(startDir: string, stopAtRootDir: string): void`: resolves both paths; loops upward deleting `dir` only while `dir` is strictly inside `stopAtRootDir` (`dir !== stopRoot && dir.startsWith(stopRoot + path.sep)`) and `fs.readdirSync(dir).length === 0`.

4. **Overwrite-proof transfer primitives (`safeMoveFile`, `safeCopyFile`, `safeHardlinkFile`)**:
   - Common pre-check: if `opts.expected` is provided, `fs.statSync(srcPath)`; if `stat.size !== expected.size || Math.round(stat.mtimeMs) !== expected.mtimeMs`, return `{ ok: false, skipped: true, reason: '源文件在执行前已被修改，已跳过' }`.
   - Helper `placeFileWithoutOverwrite(fromPath, destPath, warnings)`:
     - Ensures `path.dirname(destPath)` exists (`fs.mkdirSync(..., { recursive: true })`).
     - Prefers `fs.linkSync(fromPath, destPath)`:
       - `EEXIST` → return `{ ok: false, skipped: true, reason: '目标路径已存在文件，已跳过' }` (atomic, zero TOCTOU overwrite).
       - `EXDEV` → propagate `EXDEV` to caller.
       - `EPERM` / `ENOTSUP` / `EACCES` (FS without hardlink support, e.g. FAT/some SMB) → fall back to `if (fs.existsSync(destPath)) return SKIPPED; fs.renameSync(fromPath, destPath);` and push a once-per-batch downgrade warning.
   - **`safeMoveFile(srcPath, destPath, opts)`**:
     - Same-FS fast path: `placeFileWithoutOverwrite(srcPath, destPath)` → if linked, `fs.unlinkSync(srcPath)` (if fell back to `renameSync`, already moved).
     - On `EXDEV` (cross-mount):
       1. Stream-copy `srcPath` → sibling `tmpPath = ${destPath}.tunesync.tmp.${crypto.randomBytes(6).toString('hex')}` while hashing the read stream (`srcSha256`) and written/copied stream (`destSha256`, verified against `opts.knownSha256` if provided).
       2. Verify `fs.statSync(tmpPath).size === srcStat.size` AND `destSha256 === srcSha256`.
       3. `fs.fsyncSync(tmpFd)` then close `tmpFd`.
       4. Place `tmpPath` → `destPath` via `placeFileWithoutOverwrite(tmpPath, destPath)` (if linked, `fs.unlinkSync(tmpPath)`; if `SKIPPED`, unlink `tmpPath` and return `SKIPPED`).
       5. `bestEffortFsyncDir(path.dirname(destPath))`.
       6. **Re-stat `srcPath` immediately before unlinking**: if `srcPath` changed `(size, mtimeMs)` during copy, **do not unlink `srcPath`**; return `{ ok: false, skipped: false, reason: '源文件在跨盘复制期间被外部修改，两边均已保留，请人工核对' }` (marked `FAILED`).
       7. `fs.unlinkSync(srcPath)`.
       8. In `catch`: unlink `tmpPath` if it exists; leave `srcPath` untouched and rethrow.
   - **`safeCopyFile(srcPath, destPath, opts)`**:
     - Same verified pipeline as `EXDEV` steps 1–5 without unlinking `srcPath`; returns `{ ok: true, contentSha256 }`.
   - **`safeHardlinkFile(srcPath, destPath, opts)`**:
     - Ensures parent dir exists and executes `fs.linkSync(srcPath, destPath)` directly. `EEXIST` → `SKIPPED`; `EXDEV`/`EPERM`/`ENOTSUP` → `FAILED` with explicit reason (never silently copies); returns `{ ok: true, inodeKey }`.

5. **Dependency-aware Move Planner (`planBatchExecutionOrder`)**:
   - Used for both `ORGANIZE_RENAME` (`MOVE`) execution and `Restore` of `MOVE` batches.
   - Normalizes paths via `path.resolve(p).toLowerCase()` to build a source → target dependency graph.
   - **Acyclic chains** (`A → B`, `B → C`): emitted in reverse topological order (`B → C` before `A → B`).
   - **Cycles** (`A ↔ B`) and **case-only renames** (`song.flac → Song.flac`): automatically broken via a 2-phase sibling staging path (`src → .tunesync.stage.<rand> → target`).
   - Matching same-stem sidecars follow the exact same order and staging steps.

6. **Batch persistence, startup crash reconciliation, restore/undo, and purge**:
   - `reconcileInterruptedBatches()` (invoked once on server startup in `apps/server/src/app.ts`):
     - Finds all `local_file_op_batches` with `status = 'RUNNING'`.
     - Removes orphan `.tunesync.tmp.*` / `.tunesync.stage.*` files in touched target directories.
     - Reconciles each `PENDING` item strictly against disk facts without auto-resuming:
       - `MOVE` batches: `!exists(src) && exists(target)` → `MOVED` (also reconciles sidecars); `exists(src) && exists(target)` → `FAILED` ("批次中断导致源与目标并存，请人工核对，未自动删源"); `exists(src) && !exists(target)` → `SKIPPED` ("服务中断未执行").
       - `COPY` / `HARDLINK` batches: `exists(target)` matching expected size/hash/inode → `MOVED`; mismatched/partial target → `FAILED`; `!exists(target)` → `SKIPPED`.
     - Recomputes counts and sets batch `status = 'INTERRUPTED'`, `finished_at = now`.
   - `executeBatch(params)`: creates `local_file_op_batches` (`status = 'RUNNING'`) and all `local_file_op_items` (`status = 'PENDING'`) in one SQLite transaction before touching disk; plans move order when `transferMode === 'MOVE'`; yields via `setImmediate`; runs optional `preCheck(item)`; executes audio + sidecar transfer; updates each item row immediately; optionally prunes empty source parent dirs (only for `MOVE`); finalizes batch counts, `warnings_json`, and status (`COMPLETED` / `PARTIAL` / `FAILED`).
   - `listBatches(limit = 50): LocalFileOpBatchDto[]` and `getBatchDetail(batchId: string): LocalFileOpBatchDetailDto`.
   - `restoreBatchItems(batchId: string, itemIds?: string[], onRestoredFolders?: (folderIds: Set<string>, touchedRoots: Set<string>) => Promise<void>)`:
     - Targets `MOVED` items in `batchId` (filtered by `itemIds` when provided).
     - When `batch.transfer_mode === 'MOVE'` (including `DEDUP_QUARANTINE`): uses `planBatchExecutionOrder` in reverse (`target_path → source_path`) + `safeMoveFile` (conflict at `source_path` skips without overwriting; missing `target_path` skips with clear hint that a subsequent batch or external action moved it); restores recorded `sidecars_json` pairs best-effort; marks restored items `RESTORED` and prunes empty dirs under `batch.target_root_path` (for quarantine).
     - When `batch.transfer_mode === 'COPY' | 'HARDLINK'`: verifies `source_path` still exists on disk AND `target_path` still matches recorded `(file_size_bytes, modified_at_ms)` plus `inode_key` (for `HARDLINK`) or `content_sha256` (for `COPY`). If source is missing or target was modified by the user, skips with explicit warning; otherwise unlinks target audio + unmodified sidecars, prunes empty dirs under `batch.target_root_path`, and marks `RESTORED`.
     - **Immediate DB re-index**: after restore completes, triggers fast incremental re-index on every affected registered `local_music_folders` so `local_music_tracks` and folder totals reflect restored files immediately without manual rescan.
   - `purgeQuarantineItems(batchId: string, itemIds?: string[])`:
     - Rejects (`400`) unless `batch.kind === 'DEDUP_QUARANTINE'` and `batch.target_root_path` is set.
     - Targets `MOVED` items only. Before unlinking each file or sidecar, verifies `realpathSync` / `path.resolve` is strictly inside `batch.target_root_path` (prevents arbitrary path deletion).
     - Unlinks audio + sidecars, prunes empty parent dirs up to `batch.target_root_path`, marks items `PURGED`, updates batch `purged_count`.

### Step 4: Two-tier cross-directory & intra-folder deduplication service

Create `apps/server/src/core/local-folder-dedup.ts` (depends on Steps 1–3; independent of Step 5). Reuses `classifyTrackByRules`, `cleanTrackTitle`, `normalizeComparable`, `toSimplifiedChinese` from `apps/server/src/core/classifier/rules.ts` and `artistSimilarity`, `titleSimilarity` from `apps/server/src/core/matcher.js`.

1. **`scanDuplicates(input: LocalDedupScanInput): Promise<LocalDedupScanResultDto>`**:
   - Validate all `folderIds` exist; if `input.refreshBeforeScan`, call `localFolderService.scanFolder(id)` for each folder and collect any scan warnings / truncation flags.
   - Load all `local_music_tracks` belonging to `folderIds` joined with folder `name`, `folderPath`, `priorityOrder`.
   - **Tier 1 (`EXACT`)**:
     - Bucket tracks by `fileSizeBytes` (skip `fileSizeBytes <= 0`).
     - For buckets with `>= 2` tracks: for any track missing `content_sha256`, compute `computeFileSha256(absPath)` (skipping missing/unreadable files with warning) and persist `content_sha256` back to `local_music_tracks`. Yield via `setImmediate` every 10 files.
     - Re-bucket by `content_sha256`; buckets with `>= 2` tracks become `EXACT` groups.
   - **Tier 2 (`FUZZY`)**:
     - Take 1 representative keeper from each `EXACT` group plus all non-exact tracks so identical byte copies don't create duplicate noise in the fuzzy list.
     - Compute version bucket via `classifyTrackByRules({ platform: 'navidrome', trackId: tr.id, title: tr.title, artists: tr.artists, album: tr.album ?? undefined, durationMs: tr.durationMs ?? undefined, isrc: tr.isrc ?? undefined })` mapped into `'LIVE' | 'REMIX' | 'INSTRUMENTAL' | 'ACOUSTIC' | 'MAIN'` (matching `playlist-polish.ts:normalizeTrackDedupeKey`).
     - Skip fuzzy candidate if `!tr.hasEmbeddedTags` AND (`tr.artists` is `['Unknown Artist']` OR `/^(?:track|audio|song|untitled|录音|音轨)\s*\d*$/i.test(tr.title.trim())`).
     - First group by `(normalizedIsrc, versionBucket)` (when `>= 2` tracks share both ISRC and version bucket — prevents dirty ISRC tags from merging `LIVE`/`REMIX`/`INSTRUMENTAL`/`ACOUSTIC` into `MAIN`).
     - For remaining tracks, bucket by normalized core title (`normalizeComparable(toSimplifiedChinese(cleanTrackTitle(tr.title)))`) + version bucket (skip empty or 1-char core titles); within each bucket, cluster tracks where `artistSimilarity(a.artists, b.artists) >= 0.70`, `titleSimilarity >= 0.90`, and (if both have `durationMs`) `Math.abs(a.durationMs - b.durationMs) <= 10_000`.
     - Emit clusters of size `>= 2` as `FUZZY` groups with human-readable match reason (`ISRC_MATCH` or `TAG_AND_DURATION_MATCH`).
   - **Scope, keeper selection, and hardlink handling**:
     - `scope = new Set(group.items.map(i => i.folderId)).size > 1 ? 'CROSS_FOLDER' : 'INTRA_FOLDER'`.
     - Sort items within each group to select `defaultKeeperTrackId`:
       - Folder comparator: `folderPriorityOrder ASC` → `relativePath.length ASC` → `modifiedAtMs ASC` → `relativePath ASC`.
       - Quality comparator: `lossless (1 > 0)` → `bitDepth DESC` → `sampleRateHz DESC` → `bitrateKbps DESC` → `fileSizeBytes DESC`.
       - `EXACT` groups always sort by Folder comparator.
       - `FUZZY` groups sort by Quality comparator then Folder comparator when `keepStrategy === 'QUALITY_FIRST'`, else Folder comparator then Quality comparator.
     - For every item in every emitted group, call `fs.statSync(absPath)` once to record `inodeKey = "${st.dev}:${st.ino}"`. Mark `isHardlink = (item.trackId !== keeper.trackId && item.inodeKey === keeper.inodeKey)`.
     - Set `defaultSelectedForQuarantine = (item.trackId !== keeper.trackId && !item.isHardlink)` (hardlinks default to unchecked + warning badge).
     - **Exclude hardlinks from `exactReclaimableBytes`** (removing a hardlink while its keeper remains reclaims 0 bytes).
   - Return summary counts (`exactGroupCount`, `exactRedundantCount`, `exactReclaimableBytes`, `fuzzyGroupCount`, `fuzzyRedundantCount`, `hardlinkCount`, `warnings`, `truncatedFolderIds`) and `groups`.

2. **`executeQuarantine(input: LocalDedupQuarantineInput): Promise<LocalFileOpBatchDetailDto>`**:
   - Resolve quarantine dir (`input.quarantineDir?.trim() || fileOps.getQuarantineDir()`); reject (`400`) if empty or overlapping any registered `local_music_folders`.
   - Reject (`400`) if any item sets `trackId === keeperTrackId` or if a `keeperTrackId` is also scheduled for quarantine in the same request (guarantees at least 1 copy per group survives).
   - Build target path per item: `path.join(quarantineDir, batchId, folderSubdirName, track.relativePath)` where `folderSubdirName` sanitizes `folder.name` and appends `_${folder.id.slice(-4)}` if two folders in the batch share the same sanitized name.
   - Pass `preCheck` per item verifying:
     1. **Keeper integrity**: `keeperAbsPath` is readable, `size > 0`, and `stat.size === item.keeperExpectedSizeBytes && Math.round(stat.mtimeMs) === item.keeperExpectedModifiedAtMs` (ensures match & quality assumptions have not drifted since scan).
     2. **Cross-mount hardlink guard**: if `srcStat.dev === keeperStat.dev && srcStat.ino === keeperStat.ino` (hardlink to keeper) AND `srcStat.dev !== quarantineDev` (cross-mount), reject/skip that item with explicit error (`硬链接禁止跨挂载点隔离，否则会复制数据并增加磁盘占用`).
   - Delegate execution to `fileOps.executeBatch({ kind: 'DEDUP_QUARANTINE', transferMode: 'MOVE', ... })`.
   - Delete successfully `MOVED` rows from `local_music_tracks` and recompute `trackCount`, `losslessCount`, `totalSizeBytes` on affected `local_music_folders`.

### Step 5: MusicBee-style tag-template organizer & renamer service

Create `apps/server/src/core/local-folder-organize.ts` (depends on Steps 1–3; independent of Step 4).

1. **Built-in presets and template renderer**:
   - Export `ORGANIZE_TEMPLATE_PRESETS`:
     - `classic`: `<AlbumArtist>/<Album>/<Track> - <Title>`
     - `year_album`: `<AlbumArtist>/<Year> - <Album>/<Track> - <Title>`
     - `multi_disc`: `<AlbumArtist>/<Album>/<Disc>-<Track> - <Title>`
     - `flat`: `<Artist> - <Title>`
     - `by_format`: `<Format>/<AlbumArtist>/<Album>/<Track> - <Title>`
   - Supported tokens: `<AlbumArtist>`, `<Artist>`, `<Album>`, `<Year>`, `<Disc>`, `<Track>`, `<Title>`, `<Format>`.
   - Token resolution:
     - `<AlbumArtist>` → `track.albumArtist || track.artists[0] || fallback`
     - `<Artist>` → `track.artists[0] || fallback`
     - `<Album>` → `track.album || fallback`
     - `<Year>` → `track.year || ''`
     - `<Disc>` → `track.discNumber ? String(track.discNumber) : ''`
     - `<Track>` → `track.trackNumber ? String(track.trackNumber).padStart(2, '0') : ''`
     - `<Title>` → `track.title`
     - `<Format>` → `track.format`
   - Clean omission of empty optional tokens (`<Track>`, `<Disc>`, `<Year>`): strip adjacent separator patterns around empty tokens (e.g. `<Track> - <Title>` with missing track → `<Title>`, `<Year> - <Album>` with missing year → `<Album>`, `<Disc>-<Track> - <Title>` with missing disc → `<Track> - <Title>`).
   - Segment sanitization: split template on `/` (reject `..` or absolute leading `/`); per segment replace `[\\/:*?"<>|\u0000-\u001f]+` with `_`, collapse whitespace, trim leading/trailing spaces and trailing dots (SMB/Windows safe), cap segment length at 180 chars; drop empty intermediate directory segments; append original file extension (`path.extname(track.fileName)`).

2. **`previewOrganize(input: LocalOrganizePreviewInput): Promise<LocalOrganizePreviewResultDto>`**:
   - Validate `folderIds`. Reject (`400`) if `mode === 'IN_PLACE' && transferMode !== 'MOVE'`.
   - If `mode === 'CONSOLIDATE'`, require `targetRootPath` and validate via `fileOps.assertPathNotOverlapping` against quarantine dir (target MAY be an existing registered local music folder or another mounted directory); compute `targetFolderRegistered` by matching resolved `targetRootPath` against `local_music_folders`.
   - If `input.refreshBeforePreview`, run `localFolderService.scanFolder` for each selected folder first.
   - When `transferMode === 'HARDLINK'`, probe each source folder against `targetRootPath` using `fileOps.probeHardlinkSupport`; for any folder that crosses mounts or lacks hardlink support, mark its non-skipped items `status: 'UNSUPPORTED_HARDLINK'` with explicit reason (never silently fall back to `COPY`).
   - For each track:
     - Determine `missingCoreTags = !track.hasEmbeddedTags || !track.title.trim() || (track.artists.length === 0 || (track.artists.length === 1 && track.artists[0] === 'Unknown Artist'))`.
     - If `input.skipMissingCoreTags && missingCoreTags`, emit item with `status: 'SKIPPED_MISSING_TAGS'`.
     - Otherwise render relative path and join with `root = mode === 'IN_PLACE' ? folder.folderPath : path.resolve(targetRootPath)`.
     - If `path.resolve(targetPath) === path.resolve(sourcePath)` (exact case-sensitive equality), emit `status: 'UNCHANGED'`.
   - Collision detection across all non-unchanged/non-skipped/non-unsupported items (case-insensitive key `targetPath.toLowerCase()` for SMB/Windows safety):
     - For `transferMode === 'MOVE'`, `fs.existsSync(targetPath)` is NOT treated as an external collision when `targetPath` is another track's `sourcePath` moving away in the same batch (or the same track's case-only rename), because Step 3's Move Planner executes chains/swaps/case-only renames safely.
     - For `transferMode === 'COPY' | 'HARDLINK'`, source files stay in place, so any existing `targetPath` (including another track's `sourcePath`) is a real collision.
     - On collision:
       - `conflictPolicy === 'SKIP'` → mark `status: 'CONFLICT'` with clear reason.
       - `conflictPolicy === 'APPEND_SUFFIX'` → append ` (2)`, ` (3)`, ... before extension until unused on disk and within batch, mark `status: 'READY'` with `conflictResolved: true`.
   - Report matching same-stem sidecar count (`sidecarCount`) per item when `moveSidecars` is enabled.

3. **`executeOrganize(input: LocalOrganizeExecuteInput): Promise<LocalFileOpBatchDetailDto>`**:
   - Reject (`400`) if `mode === 'IN_PLACE' && transferMode !== 'MOVE'`.
   - Re-validate `targetRootPath` (when `CONSOLIDATE`), verify every item's `targetPath` lies strictly inside its allowed root (prevents path traversal).
   - Delegate execution to `fileOps.executeBatch({ kind: 'ORGANIZE_RENAME', transferMode: input.transferMode, ... })` (which applies `planBatchExecutionOrder` for `MOVE`, `safeCopyFile` for `COPY`, and `safeHardlinkFile` for `HARDLINK`; sidecars use the same `transferMode`; `pruneEmptyDirs` applies only when `transferMode === 'MOVE'`).
   - If `mode === 'CONSOLIDATE' && input.registerTargetFolderIfMissing` and `targetRootPath` is not yet registered in `local_music_folders`, automatically register it via `localFolderService.addFolder({ folderPath: targetRootPath, scanImmediately: false })`.
   - Re-index affected registered source & target folders immediately so `local_music_tracks` reflects the new paths/copies/hardlinks right away.

### Step 6: API routes, server wiring, and multi-user admin gate

1. **Wire services in `apps/server/src/app.ts`**:
   - Instantiate `LocalFileOpsService`, `LocalFolderDedupService`, `LocalFolderOrganizeService` alongside `LocalMusicFolderService` and expose them on `ServerBundle`.
   - Call `localFileOpsService.reconcileInterruptedBatches()` once during `buildServer()` startup so any `RUNNING` batch left by a prior crash is immediately reconciled to `INTERRUPTED`.
   - Extend the `authManager.isMultiUserEnabled() && authUser.role !== 'admin'` check in `apps/server/src/app.ts` to block non-admin writes to local filesystem endpoints:
     - `PUT /api/local-folders/settings`
     - `PUT /api/local-folders/priority`
     - `POST /api/local-folders/dedup/quarantine`
     - `POST /api/local-folders/organize/execute`
     - `POST /api/local-folders/operations/:batchId/restore`
     - `POST /api/local-folders/operations/:batchId/purge`

2. **Register routes in `apps/server/src/routes/local-folders.ts`**:
   - `GET /api/local-folders/settings`
   - `PUT /api/local-folders/settings`
   - `PUT /api/local-folders/priority`
   - `POST /api/local-folders/dedup/scan` (`runMaybeAsync`)
   - `POST /api/local-folders/dedup/quarantine` (`runMaybeAsync`)
   - `POST /api/local-folders/organize/preview` (`runMaybeAsync`)
   - `POST /api/local-folders/organize/execute` (`runMaybeAsync`)
   - `GET /api/local-folders/operations`
   - `GET /api/local-folders/operations/:batchId`
   - `POST /api/local-folders/operations/:batchId/restore` (`runMaybeAsync`)
   - `POST /api/local-folders/operations/:batchId/purge` (`runMaybeAsync`)
   - All routes validate bodies with the Step 1 Zod schemas and map `LocalFolderError` to its `statusCode`.

### Step 7: Web UI sub-views, audit shortcut, and bilingual i18n

1. **Extend `apps/web/src/api.ts`**:
   - Add typed methods for all Step 6 endpoints, using `requestAsync` for `/dedup/scan`, `/dedup/quarantine`, `/organize/preview`, `/organize/execute`, `/operations/:batchId/restore`, `/operations/:batchId/purge`.

2. **Split and extend `LocalMusicFolderPanel`**:
   - Add a 4-item sub-view switcher (`SegmentedControl`) at top of `apps/web/src/components/LocalMusicFolderPanel.tsx`:
     - `folders`: 目录与曲目 (existing add/scan/browse/match + folder priority up/down buttons + global default quarantine directory config bar + scan truncation warning banner).
     - `dedup` (`apps/web/src/components/LocalDedupSubView.tsx`): multi-folder checkboxes, `refreshBeforeScan` switch, `keepStrategy` switch (`QUALITY_FIRST` / `FOLDER_PRIORITY`), scan action, summary metrics (with `exactReclaimableBytes` excluding hardlinks), `EXACT` / `FUZZY` tabs, `ALL` / `CROSS_FOLDER` / `INTRA_FOLDER` filter, per-group keeper radio + duplicate checkboxes (hardlinks show "硬链接 · 不占额外空间" badge, start unchecked, and display cross-mount restriction notice), quarantine path override input, `moveSidecars` / `pruneEmptyDirs` switches, confirmation modal listing exact count & destination (sending both item and keeper expected `size`/`mtimeMs`), and post-move "继续整理保留曲目 →" button switching to `organize` with the same selected folders.
     - `organize` (`apps/web/src/components/LocalOrganizeSubView.tsx`): multi-folder checkboxes, `IN_PLACE` / `CONSOLIDATE` mode switcher, `TransferMode` selector (`MOVE` / `COPY` / `HARDLINK`, with `COPY`/`HARDLINK` disabled in `IN_PLACE` mode), target directory input (with quick-pick from registered folders + unregistered-target warning and default-checked `registerTargetFolderIfMissing` toggle), preset buttons + custom MusicBee template input + clickable variable pills, `skipMissingCoreTags` / `conflictPolicy` / `moveSidecars` / `pruneEmptyDirs` (enabled only for `MOVE`) controls, dry-run preview table with status filter (`READY` / `CONFLICT` / `SKIPPED_MISSING_TAGS` / `UNCHANGED` / `UNSUPPORTED_HARDLINK`) showing old → new paths, and execute confirmation modal.
     - `history` (`apps/web/src/components/LocalOpsHistorySubView.tsx`): batch history cards (`DEDUP_QUARANTINE` / `ORGANIZE_RENAME`, showing `transferMode`, `INTERRUPTED` highlight badge, and any batch warnings), expandable per-item table with statuses (`MOVED` / `RESTORED` / `PURGED` / `SKIPPED` / `FAILED`), per-item & whole-batch "恢复原路径 / 撤销" action (with clear explanation when undoing `COPY`/`HARDLINK` batches), and explicit double-confirm modal for "彻底删除已隔离文件" (enabled only for `DEDUP_QUARANTINE` batches).

3. **Add shortcut from「曲库审计」to「本地跨目录去重」**:
   - In `apps/web/src/App.tsx`: add navigation state `transferInitialTab?: 'import' | 'export' | 'local_folders'` and `localFolderInitialSubView?: 'folders' | 'dedup' | 'organize' | 'history'`, pass `onOpenLocalDedup` to `LibraryPage` → `LibraryAuditPanel`, and pass initial tab/sub-view props to `PlaylistTransferPage` → `LocalMusicFolderPanel`.
   - In `apps/web/src/components/LibraryAuditPanel.tsx`: add a compact button in the audit header toolbar opening local cross-directory dedup.

4. **Update locales (`apps/web/src/locales/zh-CN.json` and `apps/web/src/locales/en-US.json`)**:
   - Add every new UI label, tooltip, badge, modal title, and error message to BOTH locale files with identical keys and `{{placeholder}}` names.
   - Zero hardcoded CJK characters anywhere in `apps/web/src/**/*.{ts,tsx}` outside `locales/` and `lib/i18n.tsx`; zero em-dash (`—`) or CJK leaks in `en-US.json` (enforced by `apps/server/src/i18n-locales.test.ts`).

## Critical files & anchors

- `apps/server/src/db/index.ts` (`INIT_SQL` lines 219–254 & `createDb()` idempotent `PRAGMA table_info` migrations): defines `local_music_folders` / `local_music_tracks` and live DB upgrade path.
- `apps/server/src/core/audio-tags.ts` (`parseVorbisCommentBlock`, `parseId3v2`, `parseMp4Atoms`, `readAudioFileTags`): extend here for `albumArtist`, `trackNumber`, `discNumber`, `hasEmbeddedTags`, `CURRENT_TAG_SCHEMA_VERSION`.
- `apps/server/src/core/local-folder.ts` (`MAX_SCAN_FILES`, `scanFolder`, `addFolder`, `listFolders`): add env-configurable limit, explicit truncation warning with existing-index preservation, `tag_schema_version` backfill, event-loop yields, quarantine exclusion, and folder priority.
- `apps/server/src/core/playlist-polish.ts` (`normalizeTrackDedupeKey`, lines 58–70) & `apps/server/src/core/classifier/rules.ts` (`classifyTrackByRules`, `cleanTrackTitle`): exact version-bucketing pattern to mirror in `local-folder-dedup.ts`.
- `apps/server/src/app.ts` (lines 198–221 multi-user admin gate & route registration): register new services, run `reconcileInterruptedBatches()` at startup, and enforce admin-only on mutating local file routes.

## Verification

1. **Automated unit & integration tests (create `apps/server/src/local-folder-dedup-organize.test.ts`)** covering every behavior and edge case end-to-end against real temp directories and `buildServer({ dataDir, enableScheduler: false })`:
   - **Truncated scan preservation & legacy tag backfill**:
     - Index 3 audio files cleanly, then rescan with `LOCAL_FOLDER_MAX_SCAN_FILES=2` → `scanResult.truncated === true`, `warnings.length > 0`, and the 3rd track **remains preserved** in `local_music_tracks`.
     - Simulate upgraded legacy rows (`tag_schema_version = 0`, unchanged `size`/`mtimeMs`) → rescan re-parses and populates `album_artist`, `track_number`, `disc_number`, `has_embedded_tags`, and `tag_schema_version = 1` without discarding cached `content_sha256`.
     - File with only embedded `album` tag (no embedded `title`/`artist`/`albumArtist`) has `hasEmbeddedTags === false`.
   - **Exact dedup + folder priority + hardlink boundaries**:
     - 3 byte-identical FLAC files across 2 folders → `POST /api/local-folders/dedup/scan` reports 1 `EXACT` group, 2 redundant files, selects highest-priority folder as keeper, caches `content_sha256` in SQLite.
     - `fs.linkSync(a, b)` → dedup scan marks `isHardlink: true`, `defaultSelectedForQuarantine: false`, excludes hardlink from `exactReclaimableBytes`, and cross-mount hardlink quarantine is blocked with an explicit error (simulated via mocked `dev` mismatch).
   - **Fuzzy dedup + strict version bucketing + keeper drift guard**:
     - Same song in FLAC vs MP3 (`MAIN` bucket, duration within 10s) → grouped in `FUZZY`, `QUALITY_FIRST` keeps FLAC while `FOLDER_PRIORITY` respects folder order; a `LIVE` version of the same song is NOT merged into `MAIN`, **even when both share the same dirty ISRC**.
     - Mutating the keeper's `mtime`/content before quarantine skips moving the duplicate safely.
   - **Overwrite-proof move + `EXDEV` safeguards + startup crash reconciliation + restore + purge**:
     - Quarantine moves duplicate audio + matching `.lrc`, leaves shared `cover.jpg` untouched, prunes emptied leaf subdir without touching root, persists batch in SQLite.
     - Concurrent target arrival: `linkSync` returns `EEXIST` → item `SKIPPED`, newly arrived target file untouched; `EPERM`/`ENOTSUP` fallback to `existsSync` + `renameSync` succeeds and logs a batch warning.
     - `EXDEV` fallback unit test verifies temp-copy + `size` & `SHA-256` verification + `fsync(tmp)` + `linkSync` placement + best-effort parent dir `fsync` + re-stat source before unlink; mutating source mid-copy keeps both files and marks item `FAILED`; copy error cleans up `.tunesync.tmp.*`.
     - Startup crash reconciliation: seed a `RUNNING` batch with `PENDING` items covering (a) target moved & source gone → `MOVED`, (b) both source & target exist → `FAILED` (source preserved), (c) only source exists → `SKIPPED`, plus orphan `.tunesync.tmp.*` deleted, batch transitions to `INTERRUPTED` without auto-resuming.
     - Restoring moves audio + `.lrc` back AND **immediately restores `local_music_tracks` rows & folder totals**; if a new file occupies the original path, restore skips and reports conflict without overwriting.
     - Purging removes quarantined files strictly under `target_root_path` and marks items `PURGED`.
   - **MusicBee-style organize (`MOVE` / `COPY` / `HARDLINK`), Move Planner, and auto-registration**:
     - FLAC + MP3 + M4A with `albumArtist`, `trackNumber`, `discNumber` tags → preview renders `<AlbumArtist>/<Album>/<Track> - <Title>.<ext>` cleanly, omits missing `<Track>` separator cleanly, skips missing Core Tags when enabled, detects collisions (`SKIP` vs `APPEND_SUFFIX`).
     - Move Planner: `A → B, B → C` chain, `A ↔ B` swap, and `song.flac → Song.flac` case-only rename all preview `READY`, execute cleanly, and **Restore cleanly** (including sidecars).
     - `COPY` mode preserves source files, copies `.lrc` sidecars, and Restore deletes unmodified copies while skipping a copy modified by the user.
     - `HARDLINK` mode creates same-inode links on same mount, flags `UNSUPPORTED_HARDLINK` at preview when crossing mounts or unsupported (never silently copies), rejects `IN_PLACE + HARDLINK`/`COPY` (`400`), and Restore unlinks unmodified links while source remains intact.
     - `CONSOLIDATE` to an unregistered target directory reports `targetFolderRegistered: false` at preview and auto-registers + indexes it when `registerTargetFolderIfMissing: true`.
   - **Security & overlap guards**: reject quarantine path overlapping a music folder (`400`); in multi-user mode, non-admin receives `403` on quarantine/organize-execute/restore/purge/settings-put/priority-put.

2. **Commands to run from repo root (`/Users/hiro.hong/Documents/workdir/Tunesync`, on branch `dev`)**:
   - `pnpm --filter @tunesync/shared build`
   - `pnpm -r typecheck`
   - `pnpm --filter @tunesync/server test -- src/local-folder-dedup-organize.test.ts src/phase10-local-folder-xml.test.ts src/i18n-locales.test.ts`
   - `pnpm build`

3. **Live UI smoke check**:
   - Start dev/built server against a throwaway temp music directory with duplicates + `.lrc` sidecars, open Web UI in browser, verify all 4 sub-views in「本地音乐目录」and the shortcut from「我的曲库 → 曲库审计」, exercise scan → quarantine → restore and organize (`MOVE`/`COPY`/`HARDLINK`) preview → execute → undo in both `zh-CN` and `en-US`.

## Assumptions & contingencies

- **MP4 `trkn`/`disk` atom layout**: standard iTunes MP4 stores `uint16` track/disc number at byte offset 2 of the `data` payload (bytes 16..20 of the `data` box). If a fixture/file uses a shorter `data` payload (< 20 bytes), treat `trackNumber`/`discNumber` as `null` rather than throwing.
- **Unraid/Docker cross-mount behavior**: in container environments where multiple music shares and the quarantine folder are separate bind mounts, `linkSync`/`renameSync` return `EXDEV`; Step 3's streaming copy + SHA-256 verify + `fsync` + overwrite-proof placement + source re-stat + unlink path handles `MOVE` automatically, while `HARDLINK` Organize and cross-mount hardlink Quarantine fail fast rather than silently copying.
- **Case-insensitive SMB/macOS filesystems**: `source.toLowerCase() === target.toLowerCase() && source !== target` is handled as a 2-phase staged rename (`source → .tunesync.stage.<rand> → target`) inside the shared Move Planner rather than treated as a collision.
