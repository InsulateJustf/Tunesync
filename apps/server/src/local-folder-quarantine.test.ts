import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer, type ServerBundle } from './app.js';
import type { LocalFileSystemAdapter } from './core/local-file-ops.js';
import { localFileOpItems } from './db/index.js';

const QUARANTINE_FALLBACK_WARNING = '文件系统不支持硬链接移动，已降级为重命名；并发创建目标文件时，重命名可能覆盖该文件。';

function buildFlac(title: string): Buffer {
  const streamInfo = Buffer.alloc(34);
  const sampleRate = 44_100;
  const samples = sampleRate * 180;
  streamInfo[10] = (sampleRate >> 12) & 0xff;
  streamInfo[11] = (sampleRate >> 4) & 0xff;
  streamInfo[12] = (sampleRate & 0x0f) << 4;
  streamInfo[13] = Math.floor(samples / 0x100000000) & 0x0f;
  streamInfo.writeUInt32BE(samples >>> 0, 14);
  const entries = [Buffer.from(`TITLE=${title}`), Buffer.from('ARTIST=Northstar')];
  const vendor = Buffer.from('TunesyncTest');
  const comments = [Buffer.alloc(4), vendor, Buffer.alloc(4)];
  comments[0]!.writeUInt32LE(vendor.length);
  comments[2]!.writeUInt32LE(entries.length);
  for (const entry of entries) {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(entry.length);
    comments.push(length, entry);
  }
  const block = Buffer.concat(comments);
  const header = Buffer.from([0x84, (block.length >> 16) & 0xff, (block.length >> 8) & 0xff, block.length & 0xff]);
  return Buffer.concat([Buffer.from('fLaC'), Buffer.from([0, 0, 0, 34]), streamInfo, header, block]);
}

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const result = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(result);
  return result;
}

async function createQuarantineFixture(options: {
  hardlink?: boolean;
  configureQuarantine?: boolean;
  quarantineRoot?: string;
  fileSystem?: Partial<LocalFileSystemAdapter>;
} = {}) {
  const dataDir = tempDir('tunesync-quarantine-case-data-');
  const keeperRoot = tempDir('tunesync-quarantine-case-keeper-');
  const duplicateRoot = tempDir('tunesync-quarantine-case-duplicate-');
  const quarantineRoot = options.quarantineRoot ?? tempDir('tunesync-quarantine-case-target-');
  const duplicateAlbum = path.join(duplicateRoot, 'Album');
  fs.mkdirSync(duplicateAlbum);
  const audio = buildFlac('Signal');
  const keeperPath = path.join(keeperRoot, 'signal.flac');
  const duplicatePath = path.join(duplicateAlbum, 'signal.flac');
  fs.writeFileSync(keeperPath, audio);
  if (options.hardlink) fs.linkSync(keeperPath, duplicatePath);
  else fs.writeFileSync(duplicatePath, audio);

  const bundle = await buildServer({
    dataDir,
    enableScheduler: false,
    ...(options.fileSystem ? { fileSystem: options.fileSystem } : {}),
  });
  const keeperCreated = await bundle.app.inject({
    method: 'POST', url: '/api/local-folders', payload: { name: 'Keeper', folderPath: keeperRoot },
  });
  const duplicateCreated = await bundle.app.inject({
    method: 'POST', url: '/api/local-folders', payload: { name: 'Duplicate', folderPath: duplicateRoot },
  });
  const keeperFolderId = keeperCreated.json().folder.id as string;
  const duplicateFolderId = duplicateCreated.json().folder.id as string;
  if (options.configureQuarantine !== false) {
    const setting = await bundle.app.inject({
      method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: quarantineRoot },
    });
    if (setting.statusCode !== 200) throw new Error(setting.body);
  }
  const scan = await bundle.app.inject({
    method: 'POST', url: '/api/local-folders/dedup/scan',
    payload: { folderIds: [keeperFolderId, duplicateFolderId], keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
  });
  if (scan.statusCode !== 200) throw new Error(scan.body);
  const group = scan.json().exactGroups[0];
  const keeperTrack = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === keeperFolderId).track;
  const duplicateTrack = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === duplicateFolderId).track;
  const payload = {
    keeperTrackIds: [keeperTrack.id],
    items: [{
      trackId: duplicateTrack.id,
      keeperTrackId: keeperTrack.id,
      expectedFileSizeBytes: duplicateTrack.fileSizeBytes,
      expectedModifiedAtMs: duplicateTrack.modifiedAtMs,
      keeperExpectedFileSizeBytes: keeperTrack.fileSizeBytes,
      keeperExpectedModifiedAtMs: keeperTrack.modifiedAtMs,
    }],
    includeSidecars: true,
    cleanupEmptyDirs: false,
  };
  return {
    bundle,
    dataDir,
    keeperRoot,
    duplicateRoot,
    duplicateAlbum,
    quarantineRoot,
    keeperPath,
    duplicatePath,
    keeperFolderId,
    duplicateFolderId,
    keeperTrack,
    duplicateTrack,
    payload,
  };
}

async function createMultipleDuplicateFixture(options: {
  duplicatePaths: string[];
  quarantineRoot?: string;
  nestedRoot?: string;
  nestedRootAlias?: boolean;
  aliasFolderRoot?: string;
  fileSystem?: Partial<LocalFileSystemAdapter>;
}) {
  const dataDir = tempDir('tunesync-quarantine-multiple-data-');
  const keeperRoot = tempDir('tunesync-quarantine-multiple-keeper-');
  const duplicateRoot = tempDir('tunesync-quarantine-multiple-duplicates-');
  const quarantineRoot = options.quarantineRoot ?? tempDir('tunesync-quarantine-multiple-target-');
  const audio = buildFlac('Signal');
  const keeperPath = path.join(keeperRoot, 'signal.flac');
  fs.writeFileSync(keeperPath, audio);
  for (const relativePath of options.duplicatePaths) {
    const targetPath = path.join(duplicateRoot, relativePath);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, audio);
  }

  const bundle = await buildServer({
    dataDir,
    enableScheduler: false,
    ...(options.fileSystem ? { fileSystem: options.fileSystem } : {}),
  });
  const keeperCreate = await bundle.app.inject({
    method: 'POST', url: '/api/local-folders', payload: { name: 'Keeper', folderPath: keeperRoot },
  });
  const duplicateCreate = await bundle.app.inject({
    method: 'POST', url: '/api/local-folders', payload: { name: 'Duplicates', folderPath: duplicateRoot },
  });
  const keeperFolderId = keeperCreate.json().folder.id as string;
  const duplicateFolderId = duplicateCreate.json().folder.id as string;
  let aliasFolderId: string | null = null;
  if (options.aliasFolderRoot) {
    const aliasCreate = await bundle.app.inject({
      method: 'POST', url: '/api/local-folders',
      payload: { name: 'Mounted alias', folderPath: options.aliasFolderRoot, scanImmediately: false },
    });
    aliasFolderId = aliasCreate.json().folder.id as string;
  }
  let nestedFolderId: string | null = null;
  if (options.nestedRoot) {
    const nestedRootPath = path.join(duplicateRoot, options.nestedRoot);
    const nestedFolderPath = options.nestedRootAlias
      ? path.join(duplicateRoot, 'Registered alias')
      : nestedRootPath;
    if (options.nestedRootAlias) fs.symlinkSync(nestedRootPath, nestedFolderPath, 'dir');
    const nestedCreate = await bundle.app.inject({
      method: 'POST', url: '/api/local-folders',
      payload: { name: 'Nested', folderPath: nestedFolderPath },
    });
    nestedFolderId = nestedCreate.json().folder.id as string;
  }
  await bundle.app.inject({
    method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: quarantineRoot },
  });
  const scan = await bundle.app.inject({
    method: 'POST', url: '/api/local-folders/dedup/scan',
    payload: { folderIds: [keeperFolderId, duplicateFolderId], keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
  });
  const group = scan.json().exactGroups[0];
  const keeper = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === keeperFolderId).track;
  const duplicates = group.tracks
    .filter((entry: { track: { folderId: string } }) => entry.track.folderId === duplicateFolderId)
    .map((entry: { track: { id: string; fileSizeBytes: number; modifiedAtMs: number; relativePath: string } }) => entry.track);
  return {
    bundle,
    dataDir,
    keeperRoot,
    duplicateRoot,
    quarantineRoot,
    keeperPath,
    keeperFolderId,
    duplicateFolderId,
    aliasFolderId,
    nestedFolderId,
    keeper,
    duplicates,
    payloadFor: (selected: Array<{ id: string; fileSizeBytes: number; modifiedAtMs: number }>) => ({
      keeperTrackIds: [keeper.id],
      items: selected.map((duplicate) => ({
        trackId: duplicate.id,
        keeperTrackId: keeper.id,
        expectedFileSizeBytes: duplicate.fileSizeBytes,
        expectedModifiedAtMs: duplicate.modifiedAtMs,
        keeperExpectedFileSizeBytes: keeper.fileSizeBytes,
        keeperExpectedModifiedAtMs: keeper.modifiedAtMs,
      })),
      includeSidecars: true,
      cleanupEmptyDirs: false,
    }),
  };
}

type QuarantineRecoveryFixture = {
  bundle: ServerBundle;
  dataDir?: string;
  quarantineRoot: string;
  duplicateFolderId: string;
  duplicateTrack?: { fileSizeBytes: number; modifiedAtMs: number; contentSha256: string | null };
};

function insertRunningQuarantineBatch(
  fixture: QuarantineRecoveryFixture,
  batchId: string,
  totalItems = 1,
  warnings: string[] = [],
): void {
  fixture.bundle.ctx.sqlite.prepare(`
    INSERT INTO local_file_op_batches (
      id, kind, transfer_mode, status, target_root_path, options_json, warnings_json,
      total_items, moved_count, skipped_count, failed_count, restored_count, purged_count,
      created_at, finished_at
    ) VALUES (?, 'DEDUP_QUARANTINE', 'MOVE', 'RUNNING', ?, '{}', ?, ?, 0, 0, 0, 0, 0, ?, NULL)
  `).run(batchId, path.join(fs.realpathSync(fixture.quarantineRoot), batchId), JSON.stringify(warnings), totalItems, Date.now());
}

function insertRunningQuarantineItem(
  fixture: QuarantineRecoveryFixture,
  item: {
    id: string;
    batchId: string;
    sourcePath: string;
    targetPath: string;
    status?: string;
    sidecars?: unknown[];
    inodeKey?: string | null;
  },
): void {
  const sourceStat = fs.existsSync(item.sourcePath) ? fs.lstatSync(item.sourcePath, { bigint: true }) : null;
  const recordedStat = sourceStat ?? (fs.existsSync(item.targetPath) ? fs.lstatSync(item.targetPath, { bigint: true }) : null);
  fixture.bundle.ctx.sqlite.prepare(`
    INSERT INTO local_file_op_items (
      id, batch_id, folder_id, folder_name, source_path, target_path, keeper_path,
      file_size_bytes, modified_at_ms, content_sha256, inode_key, sidecars_json,
      status, error_message, created_at, updated_at
    ) VALUES (?, ?, ?, 'Duplicates', ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
  `).run(
    item.id,
    item.batchId,
    fixture.duplicateFolderId,
    item.sourcePath,
    item.targetPath,
    fixture.duplicateTrack?.fileSizeBytes ?? (recordedStat ? Number(recordedStat.size) : 0),
    fixture.duplicateTrack?.modifiedAtMs ?? (sourceStat ? Number(fs.statSync(item.sourcePath).mtimeMs) : 0),
    fixture.duplicateTrack?.contentSha256 ?? null,
    item.inodeKey === undefined && sourceStat ? `${sourceStat.dev}:${sourceStat.ino}` : item.inodeKey ?? null,
    JSON.stringify(item.sidecars ?? []),
    item.status ?? 'PENDING',
    Date.now(),
    Date.now(),
  );
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('local folder quarantine HTTP API', () => {
  it('moves a duplicate and its same-stem sidecars, keeps shared art, refreshes the index, and records history', async () => {
    const dataDir = tempDir('tunesync-quarantine-data-');
    const keeperRoot = tempDir('tunesync-quarantine-keeper-');
    const duplicateRoot = tempDir('tunesync-quarantine-duplicate-');
    const duplicateAlbum = path.join(duplicateRoot, 'Album');
    const duplicateDisc = path.join(duplicateAlbum, 'Disc');
    const quarantineRoot = tempDir('tunesync-quarantine-target-');
    fs.mkdirSync(duplicateDisc, { recursive: true });
    const audio = buildFlac('Signal');
    fs.writeFileSync(path.join(keeperRoot, 'signal.flac'), audio);
    fs.writeFileSync(path.join(duplicateDisc, 'signal.flac'), audio);
    fs.writeFileSync(path.join(duplicateDisc, 'signal.lrc'), '[00:01.00]Signal');
    fs.writeFileSync(path.join(duplicateDisc, 'signal.txt'), 'Signal notes');
    fs.writeFileSync(path.join(duplicateAlbum, 'cover.jpg'), 'shared art');

    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const keeperCreate = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Keeper', folderPath: keeperRoot },
      });
      const duplicateCreate = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Duplicate', folderPath: duplicateRoot },
      });
      expect(keeperCreate.statusCode, keeperCreate.body).toBe(201);
      expect(duplicateCreate.statusCode, duplicateCreate.body).toBe(201);
      const keeperFolderId = keeperCreate.json().folder.id as string;
      const duplicateFolderId = duplicateCreate.json().folder.id as string;
      const setting = await bundle.app.inject({
        method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: quarantineRoot },
      });
      expect(setting.statusCode, setting.body).toBe(200);

      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds: [keeperFolderId, duplicateFolderId], keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      const group = scan.json().exactGroups[0];
      const keeper = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === keeperFolderId).track;
      const duplicate = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === duplicateFolderId).track;
      const quarantine = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: {
          keeperTrackIds: [keeper.id],
          items: [{
            trackId: duplicate.id,
            keeperTrackId: keeper.id,
            expectedFileSizeBytes: duplicate.fileSizeBytes,
            expectedModifiedAtMs: duplicate.modifiedAtMs,
            keeperExpectedFileSizeBytes: keeper.fileSizeBytes,
            keeperExpectedModifiedAtMs: keeper.modifiedAtMs,
          }],
          includeSidecars: true,
          cleanupEmptyDirs: true,
        },
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      expect(quarantine.json().batch.status).toBe('COMPLETED');
      const item = quarantine.json().items[0];
      expect(item.status).toBe('MOVED');
      expect(fs.existsSync(path.join(quarantineRoot, item.batchId, duplicateFolderId, 'Album', 'Disc', 'signal.flac'))).toBe(true);
      expect(fs.existsSync(path.join(quarantineRoot, item.batchId, duplicateFolderId, 'Album', 'Disc', 'signal.lrc'))).toBe(true);
      expect(fs.existsSync(path.join(quarantineRoot, item.batchId, duplicateFolderId, 'Album', 'Disc', 'signal.txt'))).toBe(true);
      expect(fs.readFileSync(path.join(duplicateAlbum, 'cover.jpg'), 'utf8')).toBe('shared art');
      expect(fs.existsSync(duplicateDisc)).toBe(false);
      expect(fs.existsSync(duplicateAlbum)).toBe(true);

      const indexed = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${duplicateFolderId}/tracks` });
      expect(indexed.statusCode, indexed.body).toBe(200);
      expect(indexed.json().tracks).toHaveLength(0);
      const folders = await bundle.app.inject({ method: 'GET', url: '/api/local-folders' });
      expect(folders.json().find((folder: { id: string }) => folder.id === duplicateFolderId).trackCount).toBe(0);
      const history = await bundle.app.inject({ method: 'GET', url: '/api/local-folders/operations' });
      expect(history.statusCode, history.body).toBe(200);
      expect(history.json().batches[0].id).toBe(quarantine.json().batch.id);
    } finally {
      await bundle.app.close();
    }
  });

  it('matches a case-different Sidecar when its case-sensitive audio sibling is absent', async () => {
    let missingCaseAudioPath = '';
    const fixture = await createQuarantineFixture({
      fileSystem: {
        lstatBigintSync: (targetPath) => {
          if (path.resolve(String(targetPath)) === path.resolve(missingCaseAudioPath)) {
            throw Object.assign(new Error('case-sensitive sibling does not exist'), { code: 'ENOENT' });
          }
          return fs.lstatSync(targetPath, { bigint: true });
        },
      },
    });
    missingCaseAudioPath = path.join(fixture.duplicateAlbum, 'SIGNAL.flac');
    const sidecarPath = path.join(fixture.duplicateAlbum, 'SIGNAL.lrc');
    const sidecarBytes = Buffer.from('case-sensitive lyrics');
    fs.writeFileSync(sidecarPath, sidecarBytes);
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      const item = response.json().items[0];
      expect(item.status).toBe('MOVED');
      expect(item.sidecars).toMatchObject([{ status: 'MOVED' }]);
      expect(fs.existsSync(sidecarPath)).toBe(false);
      expect(fs.readFileSync(item.sidecars[0].targetPath)).toEqual(sidecarBytes);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('preserves a replacement audio file during Purge', async () => {
    const fixture = await createQuarantineFixture();
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      const item = quarantine.json().items[0];
      const replacement = `${item.targetPath}.replacement`;
      const replacementBytes = buildFlac('Replacement track');
      fs.writeFileSync(replacement, replacementBytes);
      fs.renameSync(replacement, item.targetPath);

      const purge = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(purge.statusCode, purge.body).toBe(200);
      expect(purge.json().items[0]).toMatchObject({
        status: 'MOVED',
        errorMessage: '隔离音频文件已被替换或修改，未执行彻底清除。',
      });
      expect(purge.json().batch.purgedCount).toBe(0);
      expect(purge.json().batch.warnings).toContain('隔离音频文件已被替换或修改，未执行彻底清除。');
      expect(fs.readFileSync(item.targetPath)).toEqual(replacementBytes);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('preserves an in-place same-size edit to a fuzzy duplicate during Purge', async () => {
    const fixture = await createQuarantineFixture();
    fixture.bundle.ctx.sqlite.prepare('UPDATE local_music_tracks SET content_sha256 = NULL WHERE id = ?')
      .run(fixture.duplicateTrack.id);
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      const item = quarantine.json().items[0];
      const originalStat = fs.statSync(item.targetPath);
      const changedBytes = Buffer.from(fs.readFileSync(item.targetPath));
      changedBytes[changedBytes.length - 1] = changedBytes[changedBytes.length - 1]! ^ 1;
      fs.writeFileSync(item.targetPath, changedBytes);
      const editedStat = fs.statSync(item.targetPath);
      fs.utimesSync(item.targetPath, editedStat.atime, (originalStat.mtimeMs + 2_000) / 1_000);
      expect(fs.statSync(item.targetPath).ino).toBe(originalStat.ino);

      const purge = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      const warning = '隔离音频文件已被替换或修改，未执行彻底清除。';
      expect(purge.statusCode, purge.body).toBe(200);
      expect(purge.json().items[0].status).toBe('MOVED');
      expect(purge.json().items[0].errorMessage).toBe(warning);
      expect(purge.json().batch.warnings).toContain(warning);
      expect(purge.json().batch.purgedCount).toBe(0);
      expect(fs.readFileSync(item.targetPath)).toEqual(changedBytes);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('preserves a replacement Sidecar during Purge', async () => {
    const fixture = await createQuarantineFixture();
    const sidecarPath = path.join(fixture.duplicateAlbum, 'signal.lrc');
    fs.writeFileSync(sidecarPath, Buffer.from('original lyric'));
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      const item = quarantine.json().items[0];
      const targetSidecar = item.sidecars[0].targetPath;
      const replacement = `${targetSidecar}.replacement`;
      const replacementBytes = Buffer.from('replacement lyric');
      fs.writeFileSync(replacement, replacementBytes);
      fs.renameSync(replacement, targetSidecar);

      const purge = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      const warning = '隔离伴随文件已被替换或修改，未执行彻底清除：signal.lrc';
      expect(purge.statusCode, purge.body).toBe(200);
      expect(purge.json().items[0].sidecars).toMatchObject([{ status: 'MOVED' }]);
      expect(purge.json().items[0].errorMessage).toContain(warning);
      expect(purge.json().batch.warnings).toContain(warning);
      expect(fs.readFileSync(targetSidecar)).toEqual(replacementBytes);
      expect(fs.existsSync(item.targetPath)).toBe(false);
      expect(purge.json().batch.purgedCount).toBe(1);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('requires a configured quarantine and rejects a keeper in the selected list', async () => {
    const fixture = await createQuarantineFixture({ configureQuarantine: false });
    try {
      const missingSetting = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(missingSetting.statusCode).toBe(400);

      const setting = await fixture.bundle.app.inject({
        method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: fixture.quarantineRoot },
      });
      expect(setting.statusCode, setting.body).toBe(200);
      const keeperInSelection = {
        ...fixture.payload,
        items: [{ ...fixture.payload.items[0]!, trackId: fixture.keeperTrack.id, keeperTrackId: fixture.keeperTrack.id }],
      };
      const rejectedKeeper = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: keeperInSelection,
      });
      expect(rejectedKeeper.statusCode).toBe(400);
      expect(fs.existsSync(fixture.duplicatePath)).toBe(true);
      const history = await fixture.bundle.app.inject({ method: 'GET', url: '/api/local-folders/operations' });
      expect(history.json().batches).toHaveLength(0);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('does not overwrite a concurrent target path and keeps the unowned file out of purge', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-race-target-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (sourcePath, targetPath) => {
        if (String(targetPath).startsWith(`${realQuarantineRoot}${path.sep}`)) {
          fs.writeFileSync(String(targetPath), 'concurrent target');
          throw Object.assign(new Error('destination exists'), { code: 'EEXIST' });
        }
        fs.linkSync(sourcePath, targetPath);
      },
    };
    const fixture = await createQuarantineFixture({ quarantineRoot, fileSystem });
    fs.writeFileSync(path.join(fixture.duplicateAlbum, 'signal.lrc'), 'unattempted lyrics');
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      const item = response.json().items[0];
      expect(item.status).toBe('SKIPPED');
      expect(item.sidecars).toMatchObject([{ status: 'SKIPPED' }]);
      expect(fs.readFileSync(path.join(fixture.duplicateAlbum, 'signal.lrc'), 'utf8')).toBe('unattempted lyrics');
      expect(fs.readFileSync(item.targetPath, 'utf8')).toBe('concurrent target');
      expect(fs.existsSync(fixture.duplicatePath)).toBe(true);
      const purge = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${response.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(purge.statusCode, purge.body).toBe(200);
      expect(fs.readFileSync(item.targetPath, 'utf8')).toBe('concurrent target');
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it.each(['EPERM', 'ENOTSUP', 'EACCES'])('falls back from %s hardlink denial and records one batch warning', async (code) => {
    const quarantineRoot = tempDir(`tunesync-quarantine-${code.toLowerCase()}-target-`);
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    let readRunningSidecarPlan: (() => string | null) | null = null;
    let readRunningWarnings: (() => string[]) | null = null;
    let persistedPlanBeforeMove: string | null = null;
    let warningPersistedBeforeRename = false;
    const fixture = await createQuarantineFixture({
      quarantineRoot,
      fileSystem: {
        linkSync: (sourcePath, targetPath) => {
          if (path.resolve(String(targetPath)).startsWith(realQuarantineRoot + path.sep)) {
            persistedPlanBeforeMove ??= readRunningSidecarPlan?.() ?? null;
            throw Object.assign(new Error('hardlinks unavailable'), { code });
          }
          fs.linkSync(sourcePath, targetPath);
        },
        renameSync: (sourcePath, targetPath) => {
          warningPersistedBeforeRename = readRunningWarnings?.().includes(QUARANTINE_FALLBACK_WARNING) ?? false;
          fs.renameSync(sourcePath, targetPath);
        },
      },
    });
    readRunningSidecarPlan = () => {
      const row = fixture.bundle.ctx.sqlite.prepare(`
        SELECT sidecars_json FROM local_file_op_items
        WHERE batch_id = (SELECT id FROM local_file_op_batches WHERE status = 'RUNNING' LIMIT 1)
        LIMIT 1
      `).get() as { sidecars_json: string } | undefined;
      return row?.sidecars_json ?? null;
    };
    readRunningWarnings = () => {
      const row = fixture.bundle.ctx.sqlite.prepare(`
        SELECT warnings_json FROM local_file_op_batches WHERE status = 'RUNNING' LIMIT 1
      `).get() as { warnings_json: string } | undefined;
      return row ? JSON.parse(row.warnings_json) as string[] : [];
    };
    try {
      fs.writeFileSync(path.join(fixture.duplicateAlbum, 'signal.lrc'), 'lyrics');
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0].status).toBe('MOVED');
      expect(response.json().batch.warnings).toEqual([QUARANTINE_FALLBACK_WARNING]);
      expect(warningPersistedBeforeRename).toBe(true);
      expect(JSON.parse(persistedPlanBeforeMove ?? '[]')).toMatchObject([{
        sourcePath: path.join(fixture.duplicateAlbum, 'signal.lrc'),
        status: 'PENDING',
      }]);
      expect(fs.existsSync(fixture.duplicatePath)).toBe(false);
      expect(fs.existsSync(response.json().items[0].targetPath)).toBe(true);
      expect(response.json().items[0].sidecars).toMatchObject([{ status: 'MOVED' }]);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('streams EXDEV moves through a verified and flushed temporary file', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-exdev-target-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    let sourcePathForTest = '';
    let flushCount = 0;
    let flushedTemporaryFiles = 0;
    let directoryFlushes = 0;
    let sourceUnlinkedAfterDirectoryFlush = false;
    let syncedBeforePublication = false;
    let injectedDeviceMismatch = false;
    const fixture = await createQuarantineFixture({
      quarantineRoot,
      fileSystem: {
        linkSync: (sourcePath, targetPath) => {
          if (
            path.resolve(String(targetPath)).startsWith(realQuarantineRoot + path.sep) &&
            !path.basename(String(sourcePath)).startsWith('.tunesync.tmp.')
          ) throw Object.assign(new Error('cross mount'), { code: 'EXDEV' });
          if (path.basename(String(sourcePath)).startsWith('.tunesync.tmp.')) {
            syncedBeforePublication = flushedTemporaryFiles > 0;
          }
          fs.linkSync(sourcePath, targetPath);
        },
        fsyncSync: (fd: number) => {
          flushCount += 1;
          if (fs.fstatSync(fd).isFile()) flushedTemporaryFiles += 1;
          else directoryFlushes += 1;
          fs.fsyncSync(fd);
        },
        unlinkSync: (targetPath) => {
          if (path.resolve(String(targetPath)) === path.resolve(sourcePathForTest)) {
            sourceUnlinkedAfterDirectoryFlush = directoryFlushes > 0;
          }
          fs.unlinkSync(targetPath);
        },
        statBigintSync: (targetPath) => {
          const stat = fs.statSync(targetPath, { bigint: true });
          if (path.resolve(String(targetPath)) !== realQuarantineRoot) return stat;
          injectedDeviceMismatch = stat.dev !== stat.dev + 1n;
          return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { dev: stat.dev + 1n });
        },
      } satisfies Partial<LocalFileSystemAdapter>,
    });
    sourcePathForTest = fixture.duplicatePath;
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0].status).toBe('MOVED');
      expect(fs.existsSync(sourcePathForTest)).toBe(false);
      expect(fs.readFileSync(response.json().items[0].targetPath)).toEqual(buildFlac('Signal'));
      expect(flushCount).toBeGreaterThan(1);
      expect(flushedTemporaryFiles).toBeGreaterThan(0);
      expect(directoryFlushes).toBeGreaterThan(0);
      expect(sourceUnlinkedAfterDirectoryFlush).toBe(true);
      expect(syncedBeforePublication).toBe(true);
      expect(injectedDeviceMismatch).toBe(true);
      expect(fs.readdirSync(path.dirname(response.json().items[0].targetPath)).some((name) => name.startsWith('.tunesync.tmp.'))).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('rejects same-size EXDEV temporary corruption before syncing or publishing it', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-exdev-corrupt-target-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    let sourcePathForTest = '';
    let corrupted = false;
    let readCalls = 0;
    let temporaryFileSyncs = 0;
    const fixture = await createQuarantineFixture({
      quarantineRoot,
      fileSystem: {
        linkSync: (sourcePath, targetPath) => {
          if (
            path.resolve(String(targetPath)).startsWith(realQuarantineRoot + path.sep) &&
            !path.basename(String(sourcePath)).startsWith('.tunesync.tmp.')
          ) throw Object.assign(new Error('cross mount'), { code: 'EXDEV' });
          fs.linkSync(sourcePath, targetPath);
        },
        readSync: (fd, buffer, offset, length, position) => {
          const count = fs.readSync(fd, buffer, offset, length, position);
          readCalls += 1;
          if (!corrupted && readCalls === 2 && count === 0) {
            const tempDirectory = fs.realpathSync(quarantineRoot);
            const findTemporary = (directory: string): string | undefined => {
              for (const name of fs.readdirSync(directory)) {
                const candidate = path.join(directory, name);
                if (name.startsWith('.tunesync.tmp.')) return candidate;
                if (fs.statSync(candidate).isDirectory()) {
                  const nested = findTemporary(candidate);
                  if (nested) return nested;
                }
              }
              return undefined;
            };
            const temporaryPath = findTemporary(tempDirectory);
            if (temporaryPath) {
              const fdToCorrupt = fs.openSync(temporaryPath, 'r+');
              const firstByte = Buffer.alloc(1);
              fs.readSync(fdToCorrupt, firstByte, 0, 1, 0);
              firstByte[0] = firstByte[0]! ^ 0xff;
              fs.writeSync(fdToCorrupt, firstByte, 0, 1, 0);
              fs.closeSync(fdToCorrupt);
              corrupted = true;
            }
          }
          return count;
        },
        fsyncSync: (fd) => {
          if (fs.fstatSync(fd).isFile()) temporaryFileSyncs += 1;
          fs.fsyncSync(fd);
        },
      },
    });
    sourcePathForTest = fixture.duplicatePath;
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(corrupted).toBe(true);
      expect(response.json().items[0].status).toBe('FAILED');
      expect(fs.existsSync(sourcePathForTest)).toBe(true);
      expect(fs.existsSync(response.json().items[0].targetPath)).toBe(false);
      expect(temporaryFileSyncs).toBe(0);
      expect(fs.readdirSync(path.dirname(response.json().items[0].targetPath)).some((name) => name.startsWith('.tunesync.tmp.'))).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('keeps the source and a concurrent replacement when EXDEV target validation detects replacement', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-exdev-target-race-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    let sourcePathForTest = '';
    let publishedTarget = '';
    let replaced = false;
    const fixture = await createQuarantineFixture({
      quarantineRoot,
      fileSystem: {
        linkSync: (sourcePath, targetPath) => {
          if (
            path.resolve(String(targetPath)).startsWith(realQuarantineRoot + path.sep) &&
            !path.basename(String(sourcePath)).startsWith('.tunesync.tmp.')
          ) throw Object.assign(new Error('cross mount'), { code: 'EXDEV' });
          if (path.basename(String(sourcePath)).startsWith('.tunesync.tmp.')) publishedTarget = String(targetPath);
          fs.linkSync(sourcePath, targetPath);
        },
        fsyncSync: (fd) => {
          if (!replaced && publishedTarget && fs.fstatSync(fd).isDirectory()) {
            fs.unlinkSync(publishedTarget);
            fs.writeFileSync(publishedTarget, 'concurrent replacement');
            replaced = true;
          }
          fs.fsyncSync(fd);
        },
      },
    });
    sourcePathForTest = fixture.duplicatePath;
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0].status).toBe('FAILED');
      expect(fs.existsSync(sourcePathForTest)).toBe(true);
      expect(replaced).toBe(true);
      expect(fs.readFileSync(publishedTarget, 'utf8')).toBe('concurrent replacement');
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('preserves both files and reports FAILED when the source changes during an EXDEV copy', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-exdev-drift-target-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    let sourcePathForTest = '';
    let changed = false;
    const fixture = await createQuarantineFixture({
      quarantineRoot,
      fileSystem: {
        linkSync: (sourcePath, targetPath) => {
          if (
            path.resolve(String(targetPath)).startsWith(realQuarantineRoot + path.sep) &&
            !path.basename(String(sourcePath)).startsWith('.tunesync.tmp.')
          ) throw Object.assign(new Error('cross mount'), { code: 'EXDEV' });
          fs.linkSync(sourcePath, targetPath);
        },
        readSync: (fd, buffer, offset, length, position) => {
          const count = fs.readSync(fd, buffer, offset, length, position);
          if (!changed && sourcePathForTest) {
            changed = true;
            const replacement = Buffer.from(fs.readFileSync(sourcePathForTest));
            replacement[replacement.length - 1] = replacement[replacement.length - 1]! ^ 1;
            fs.writeFileSync(sourcePathForTest, replacement);
            const changedStat = fs.statSync(sourcePathForTest);
            fs.utimesSync(sourcePathForTest, changedStat.atime, (changedStat.mtimeMs + 2_000) / 1_000);
          }
          return count;
        },
      } satisfies Partial<LocalFileSystemAdapter>,
    });
    sourcePathForTest = fixture.duplicatePath;
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0].status).toBe('FAILED');
      expect(fs.existsSync(sourcePathForTest)).toBe(true);
      expect(fs.existsSync(response.json().items[0].targetPath)).toBe(true);
      expect(fs.readdirSync(path.dirname(response.json().items[0].targetPath)).some((name) => name.startsWith('.tunesync.tmp.'))).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('cleans the EXDEV temporary file and preserves the source when streaming fails', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-exdev-error-target-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    let sourcePathForTest = '';
    let readCalls = 0;
    const fixture = await createQuarantineFixture({
      quarantineRoot,
      fileSystem: {
        linkSync: (sourcePath, targetPath) => {
          if (
            path.resolve(String(targetPath)).startsWith(realQuarantineRoot + path.sep) &&
            !path.basename(String(sourcePath)).startsWith('.tunesync.tmp.')
          ) throw Object.assign(new Error('cross mount'), { code: 'EXDEV' });
          fs.linkSync(sourcePath, targetPath);
        },
        readSync: (fd, buffer, offset, length, position) => {
          readCalls += 1;
          if (readCalls === 2) throw Object.assign(new Error('stream read failed'), { code: 'EIO' });
          return fs.readSync(fd, buffer, offset, length, position);
        },
      },
    });
    sourcePathForTest = fixture.duplicatePath;
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0].status).toBe('FAILED');
      expect(fs.existsSync(sourcePathForTest)).toBe(true);
      expect(fs.existsSync(response.json().items[0].targetPath)).toBe(false);
      expect(fs.readdirSync(path.dirname(response.json().items[0].targetPath)).some((name) => name.startsWith('.tunesync.tmp.'))).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('reconciles every running quarantine item and its planned sidecars after restart', async () => {
    const fixture = await createQuarantineFixture();
    const movedSourceSnapshot = fs.statSync(fixture.duplicatePath);
    const batchId = 'lopb_reconcile_http';
    const quarantineBatchRoot = path.join(fs.realpathSync(fixture.quarantineRoot), batchId);
    const movedTarget = path.join(quarantineBatchRoot, 'moved.flac');
    const bothSource = path.join(fixture.duplicateAlbum, 'both.flac');
    const bothTarget = path.join(quarantineBatchRoot, 'both.flac');
    const pendingSource = path.join(fixture.duplicateAlbum, 'pending.flac');
    const pendingTarget = path.join(quarantineBatchRoot, 'pending.flac');
    const movedSidecarSource = path.join(fixture.duplicateAlbum, 'moved.lrc');
    const movedSidecarTarget = path.join(quarantineBatchRoot, 'moved.lrc');
    fs.mkdirSync(quarantineBatchRoot, { recursive: true });
    fs.renameSync(fixture.duplicatePath, movedTarget);
    fs.writeFileSync(bothSource, 'source audio');
    fs.writeFileSync(bothTarget, 'target audio');
    fs.writeFileSync(pendingSource, 'pending audio');
    fs.writeFileSync(movedSidecarTarget, 'lyrics');
    const orphanTmp = path.join(quarantineBatchRoot, '.tunesync.tmp.orphan');
    const orphanStage = path.join(quarantineBatchRoot, '.tunesync.stage.orphan');
    const recoverableStage = path.join(quarantineBatchRoot, '.tunesync.stage.recoverable');
    fs.writeFileSync(orphanTmp, buildFlac('Signal'));
    fs.writeFileSync(orphanStage, 'only surviving stage data');
    fs.writeFileSync(recoverableStage, buildFlac('Signal'));
    fixture.bundle.ctx.sqlite.prepare(`
      INSERT INTO local_file_op_batches (
        id, kind, transfer_mode, status, target_root_path, options_json, warnings_json,
        total_items, moved_count, skipped_count, failed_count, restored_count, purged_count,
        created_at, finished_at
      ) VALUES (?, 'DEDUP_QUARANTINE', 'MOVE', 'RUNNING', ?, '{}', '[]', 3, 0, 0, 0, 0, 0, ?, NULL)
    `).run(batchId, quarantineBatchRoot, Date.now());
    const insertItem = fixture.bundle.ctx.sqlite.prepare(`
      INSERT INTO local_file_op_items (
        id, batch_id, folder_id, folder_name, source_path, target_path, keeper_path,
        file_size_bytes, modified_at_ms, content_sha256, inode_key, sidecars_json,
        status, error_message, created_at, updated_at
      ) VALUES (?, ?, ?, 'Duplicates', ?, ?, NULL, ?, ?, NULL, NULL, ?, 'PENDING', NULL, ?, ?)
    `);
    const now = Date.now();
    const movedSidecarIdentity = fs.lstatSync(movedSidecarTarget, { bigint: true });
    insertItem.run('lopi_moved', batchId, fixture.duplicateFolderId, fixture.duplicatePath, movedTarget, movedSourceSnapshot.size, movedSourceSnapshot.mtimeMs, JSON.stringify([{ sourcePath: movedSidecarSource, targetPath: movedSidecarTarget, status: 'MOVED', targetIdentity: `${movedSidecarIdentity.dev}:${movedSidecarIdentity.ino}` }]), now, now);
    insertItem.run('lopi_both', batchId, fixture.duplicateFolderId, bothSource, bothTarget, Buffer.byteLength('target audio'), 1, '[]', now, now);
    insertItem.run('lopi_pending', batchId, fixture.duplicateFolderId, pendingSource, pendingTarget, Buffer.byteLength('pending audio'), 1, '[]', now, now);
    const movedIdentity = fs.lstatSync(movedTarget, { bigint: true });
    fixture.bundle.ctx.sqlite.prepare('UPDATE local_file_op_items SET inode_key = ? WHERE id = ?')
      .run(`${movedIdentity.dev}:${movedIdentity.ino}`, 'lopi_moved');
    const ownedTemporaries = [orphanTmp, recoverableStage].map((temporaryPath) => {
      const identity = fs.lstatSync(temporaryPath, { bigint: true });
      return {
        path: temporaryPath,
        sourcePath: fixture.duplicatePath,
        targetPath: movedTarget,
        device: String(identity.dev),
        inode: String(identity.ino),
      };
    });
    fixture.bundle.ctx.sqlite.prepare(`
      UPDATE local_file_op_items SET temporary_files_json = ? WHERE id = 'lopi_moved'
    `).run(JSON.stringify(ownedTemporaries));
    await fixture.bundle.app.close();
    const restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
    try {
      const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().batch).toMatchObject({ status: 'INTERRUPTED', movedCount: 1, skippedCount: 1, failedCount: 1 });
      expect(detail.json().batch.warnings).toContain('服务启动时已按磁盘状态对账；未自动续跑此批次。');
      const reconciledItems = detail.json().items as Array<{ id: string; status: string; sidecars: Array<{ status: string }> }>;
      expect(reconciledItems.map((item) => item.status).sort()).toEqual(['FAILED', 'MOVED', 'SKIPPED']);
      expect(reconciledItems.find((item) => item.id === 'lopi_moved')?.sidecars).toMatchObject([{ status: 'MOVED' }]);
      const beforeRestore = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/${fixture.duplicateFolderId}/tracks` });
      expect(beforeRestore.json().tracks).toHaveLength(0);
      expect(fs.existsSync(orphanTmp)).toBe(false);
      expect(fs.existsSync(recoverableStage)).toBe(false);
      expect(fs.readFileSync(orphanStage, 'utf8')).toBe('only surviving stage data');
      expect(fs.existsSync(pendingSource)).toBe(true);
      expect(fs.existsSync(pendingTarget)).toBe(false);
      expect(fs.existsSync(bothSource)).toBe(true);
      expect(fs.existsSync(bothTarget)).toBe(true);
      expect(fs.existsSync(fixture.duplicatePath)).toBe(false);
      const restored = await restarted.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${batchId}/restore`, payload: { itemIds: ['lopi_moved'] },
      });
      expect(restored.statusCode, restored.body).toBe(200);
      expect(restored.json().items.find((item: { id: string }) => item.id === 'lopi_moved')?.status).toBe('RESTORED');
      expect(fs.readFileSync(fixture.duplicatePath)).toEqual(buildFlac('Signal'));
      expect(fs.readFileSync(movedSidecarSource, 'utf8')).toBe('lyrics');
      const afterRestore = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/${fixture.duplicateFolderId}/tracks` });
      expect(afterRestore.json().tracks).toHaveLength(1);
    } finally {
      await restarted.app.close();
    }
  });

  it('restores both sidecars from the actual journal checkpoint after the second source unlink', async () => {
    let captureCheckpoint: (() => void) | undefined;
    let checkpoint = '';
    const fixture = await createQuarantineFixture({
      fileSystem: {
        unlinkSync: (filePath) => {
          fs.unlinkSync(filePath);
          if (String(filePath).endsWith('signal.txt')) captureCheckpoint?.();
        },
      },
    });
    const lyricSource = path.join(fixture.duplicateAlbum, 'signal.lrc');
    const noteSource = path.join(fixture.duplicateAlbum, 'signal.txt');
    fs.writeFileSync(lyricSource, 'lyrics');
    fs.writeFileSync(noteSource, 'notes');
    captureCheckpoint = () => {
      const response = fixture.bundle.ctx.db.select().from(localFileOpItems).all()[0];
      checkpoint = response?.sidecarsJson ?? '';
    };
    const moved = await fixture.bundle.app.inject({
      method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(JSON.parse(checkpoint).map((sidecar: { status: string }) => sidecar.status)).toEqual(['MOVED', 'PENDING']);
    const { batch, items } = moved.json();
    fixture.bundle.ctx.sqlite.prepare('UPDATE local_file_op_batches SET status = ? WHERE id = ?').run('RUNNING', batch.id);
    fixture.bundle.ctx.sqlite.prepare('UPDATE local_file_op_items SET status = ?, sidecars_json = ? WHERE id = ?')
      .run('PENDING', checkpoint, items[0].id);
    await fixture.bundle.app.close();
    const restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
    try {
      const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batch.id}` });
      expect(detail.json().batch.status).toBe('INTERRUPTED');
      expect(detail.json().items[0].sidecars.map((sidecar: { status: string }) => sidecar.status)).toEqual(['MOVED', 'MOVED']);
      const restored = await restarted.app.inject({ method: 'POST', url: `/api/local-folders/operations/${batch.id}/restore`, payload: {} });
      expect(restored.statusCode, restored.body).toBe(200);
      expect(fs.readFileSync(fixture.duplicatePath)).toEqual(buildFlac('Signal'));
      expect(fs.readFileSync(lyricSource, 'utf8')).toBe('lyrics');
      expect(fs.readFileSync(noteSource, 'utf8')).toBe('notes');
    } finally {
      await restarted.app.close();
    }
  });

  it.each(['legacy', 'recorded', 'replacement'])('reconciles a moved audio file after empty-parent cleanup (%s)', async (scenario) => {
    const fixture = await createQuarantineFixture();
    fixture.bundle.ctx.sqlite.prepare('CREATE TEMP TABLE crash_index_checkpoint AS SELECT * FROM local_music_tracks WHERE folder_id = ?')
      .run(fixture.duplicateFolderId);
    const moved = await fixture.bundle.app.inject({
      method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: { ...fixture.payload, cleanupEmptyDirs: true },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().items[0].status).toBe('MOVED');
    expect(fs.existsSync(fixture.duplicateAlbum)).toBe(false);
    fixture.bundle.ctx.sqlite.prepare('INSERT INTO local_music_tracks SELECT * FROM crash_index_checkpoint').run();
    fixture.bundle.ctx.sqlite.prepare('UPDATE local_file_op_batches SET status = ? WHERE id = ?').run('RUNNING', moved.json().batch.id);
    fixture.bundle.ctx.sqlite.prepare('UPDATE local_file_op_items SET status = ? WHERE id = ?').run('PENDING', moved.json().items[0].id);
    if (scenario === 'legacy') fixture.bundle.ctx.sqlite.prepare('UPDATE local_file_op_items SET source_track_ids_json = ?, target_inode_key = NULL WHERE id = ?')
      .run('[]', moved.json().items[0].id);
    const targetPath = moved.json().items[0].targetPath;
    if (scenario === 'replacement') {
      fs.renameSync(targetPath, `${targetPath}.original`);
      fs.copyFileSync(`${targetPath}.original`, targetPath);
    }
    await fixture.bundle.app.close();
    const restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
    try {
      const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${moved.json().batch.id}` });
      expect(detail.json().batch.status).toBe('INTERRUPTED');
      expect(detail.json().items[0].status).toBe(scenario === 'replacement' ? 'FAILED' : 'MOVED');
      if (scenario === 'legacy') expect(detail.json().items[0].restoreAvailable).toBe(true);
      const indexed = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/${fixture.duplicateFolderId}/tracks` });
      expect(indexed.statusCode, indexed.body).toBe(200);
      expect(indexed.json().tracks).toHaveLength(scenario === 'replacement' ? 1 : 0);
      if (scenario === 'replacement') {
        const purge = await restarted.app.inject({
          method: 'POST', url: `/api/local-folders/operations/${moved.json().batch.id}/purge`, payload: { confirm: true },
        });
        expect(purge.statusCode, purge.body).toBe(200);
        expect(fs.readFileSync(targetPath)).toEqual(buildFlac('Signal'));
      }
    } finally {
      await restarted.app.close();
    }
  });

  it('does not reconcile an unproven same-size quarantine target after a crash', async () => {
    const fixture = await createQuarantineFixture();
    const sourcePath = fixture.duplicatePath;
    const targetRoot = path.join(fs.realpathSync(fixture.quarantineRoot), 'lopb_unproven_quarantine');
    const targetPath = path.join(targetRoot, 'unrelated.flac');
    const originalIdentity = fs.lstatSync(sourcePath, { bigint: true });
    const unrelatedBytes = Buffer.alloc(fixture.duplicateTrack.fileSizeBytes, 0x61);
    fs.unlinkSync(sourcePath);
    fs.mkdirSync(targetRoot, { recursive: true });
    fs.writeFileSync(targetPath, unrelatedBytes);
    fixture.bundle.ctx.sqlite.prepare('UPDATE local_music_tracks SET content_sha256 = NULL WHERE id = ?')
      .run(fixture.duplicateTrack.id);
    const batchId = 'lopb_unproven_quarantine';
    insertRunningQuarantineBatch(fixture, batchId);
    insertRunningQuarantineItem(fixture, {
      id: 'lopi_unproven_quarantine',
      batchId,
      sourcePath,
      targetPath,
      inodeKey: `${originalIdentity.dev}:${originalIdentity.ino}`,
    });
    fixture.bundle.ctx.sqlite.prepare(`
      UPDATE local_file_op_items SET content_sha256 = NULL WHERE id = ?
    `).run('lopi_unproven_quarantine');
    await fixture.bundle.app.close();
    const restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
    try {
      const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().items[0]).toMatchObject({ status: 'FAILED', restoreAvailable: false });
      expect(detail.json().items[0].errorMessage).toBe('启动对账无法验证目标文件，已保留供人工核查。');

      const purge = await restarted.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${batchId}/purge`,
        payload: { confirm: true, itemIds: ['lopi_unproven_quarantine'] },
      });
      expect(purge.statusCode, purge.body).toBe(200);
      expect(fs.readFileSync(targetPath)).toEqual(unrelatedBytes);
    } finally {
      await restarted.app.close();
    }
  });

  it('reconciles sidecars still pending after a moved item was interrupted', async () => {
    const fixture = await createQuarantineFixture();
    const batchId = 'lopb_reconcile_pending_sidecars';
    const batchRoot = path.join(fs.realpathSync(fixture.quarantineRoot), batchId);
    fs.mkdirSync(batchRoot, { recursive: true });
    const audioTarget = path.join(batchRoot, 'signal.flac');
    fs.renameSync(fixture.duplicatePath, audioTarget);
    const firstSource = path.join(fixture.duplicateAlbum, 'first.lrc');
    const firstTarget = path.join(batchRoot, 'first.lrc');
    const secondSource = path.join(fixture.duplicateAlbum, 'second.txt');
    const secondTarget = path.join(batchRoot, 'second.txt');
    const remainingSource = path.join(fixture.duplicateAlbum, 'remaining.lrc');
    const remainingTarget = path.join(batchRoot, 'remaining.lrc');
    fs.writeFileSync(firstTarget, 'first lyrics');
    fs.writeFileSync(secondTarget, 'second lyrics');
    fs.writeFileSync(remainingSource, 'remaining lyrics');
    const secondTargetIdentity = fs.lstatSync(secondTarget, { bigint: true });
    insertRunningQuarantineBatch(fixture, batchId);
    insertRunningQuarantineItem(fixture, {
      id: 'lopi_pending_sidecars',
      batchId,
      sourcePath: fixture.duplicatePath,
      targetPath: audioTarget,
      status: 'MOVED',
      sidecars: [
        { sourcePath: firstSource, targetPath: firstTarget, status: 'MOVED' },
        {
          sourcePath: secondSource,
          targetPath: secondTarget,
          status: 'PENDING',
          sourceIdentity: '1:2',
          targetIdentity: `${secondTargetIdentity.dev}:${secondTargetIdentity.ino}`,
        },
        { sourcePath: remainingSource, targetPath: remainingTarget, status: 'PENDING' },
      ],
    });
    await fixture.bundle.app.close();
    const restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
    try {
      const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().items[0].sidecars.map((sidecar: { status: string }) => sidecar.status))
        .toEqual(['MOVED', 'MOVED', 'SKIPPED']);
      const restored = await restarted.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${batchId}/restore`, payload: {},
      });
      expect(restored.statusCode, restored.body).toBe(200);
      expect(fs.readFileSync(firstSource, 'utf8')).toBe('first lyrics');
      expect(fs.readFileSync(secondSource, 'utf8')).toBe('second lyrics');
      expect(fs.existsSync(firstTarget)).toBe(false);
      expect(fs.existsSync(secondTarget)).toBe(false);
      expect(fs.readFileSync(remainingSource, 'utf8')).toBe('remaining lyrics');
    } finally {
      await restarted.app.close();
    }
  });

  it.each(['both-present', 'recorded-replacement', 'legacy-plan'])('does not adopt or purge a competing sidecar target after restart (%s)', async (scenario) => {
    const fixture = await createQuarantineFixture();
    const batchId = 'lopb_reconcile_sidecar_conflict';
    const batchRoot = path.join(fs.realpathSync(fixture.quarantineRoot), batchId);
    fs.mkdirSync(batchRoot, { recursive: true });
    const audioTarget = path.join(batchRoot, 'signal.flac');
    fs.renameSync(fixture.duplicatePath, audioTarget);
    const sidecarSource = path.join(fixture.duplicateAlbum, 'signal.lrc');
    const sidecarTarget = path.join(batchRoot, 'signal.lrc');
    fs.writeFileSync(sidecarSource, 'original lyrics');
    fs.writeFileSync(sidecarTarget, 'original target lyrics');
    const originalTarget = fs.lstatSync(sidecarTarget, { bigint: true });
    fs.renameSync(sidecarTarget, `${sidecarTarget}.original`);
    fs.writeFileSync(sidecarTarget, 'unrelated target lyrics');
    if (scenario !== 'both-present') fs.unlinkSync(sidecarSource);
    insertRunningQuarantineBatch(fixture, batchId);
    insertRunningQuarantineItem(fixture, {
      id: 'lopi_sidecar_conflict',
      batchId,
      sourcePath: fixture.duplicatePath,
      targetPath: audioTarget,
      status: scenario === 'legacy-plan' ? 'PENDING' : 'MOVED',
      sidecars: [{
        sourcePath: sidecarSource,
        targetPath: sidecarTarget,
        status: scenario === 'both-present' ? 'PENDING' : 'MOVED',
        ...(scenario === 'recorded-replacement' ? { targetIdentity: `${originalTarget.dev}:${originalTarget.ino}` } : {}),
      }],
    });
    await fixture.bundle.app.close();
    const restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
    try {
      const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().items[0].sidecars).toMatchObject([{ status: 'FAILED' }]);
      const purge = await restarted.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${batchId}/purge`,
        payload: { confirm: true, itemIds: ['lopi_sidecar_conflict'] },
      });
      expect(purge.statusCode, purge.body).toBe(200);
      if (scenario === 'both-present') expect(fs.readFileSync(sidecarSource, 'utf8')).toBe('original lyrics');
      else expect(fs.existsSync(sidecarSource)).toBe(false);
      expect(fs.readFileSync(sidecarTarget, 'utf8')).toBe('unrelated target lyrics');
    } finally {
      await restarted.app.close();
    }
  });

  it.each(['unchanged', 'replaced', 'modified'])('cleans owned partial temporaries only with an intact original source (%s)', async (sourceState) => {
    const fixture = await createQuarantineFixture();
    const batchId = 'lopb_reconcile_owned_temporaries';
    const batchRoot = path.join(fs.realpathSync(fixture.quarantineRoot), batchId);
    fs.mkdirSync(batchRoot, { recursive: true });
    const audioTarget = path.join(batchRoot, 'signal.flac');
    const ownedTemp = path.join(batchRoot, '.tunesync.tmp.owned');
    const unownedTemp = path.join(fixture.duplicateAlbum, '.tunesync.tmp.user');
    const soleStage = path.join(batchRoot, '.tunesync.stage.sole');
    fs.writeFileSync(ownedTemp, 'partial copy bytes');
    fs.writeFileSync(unownedTemp, buildFlac('Signal'));
    fs.writeFileSync(soleStage, 'only surviving stage data');
    const ownedIdentity = fs.lstatSync(ownedTemp, { bigint: true });
    insertRunningQuarantineBatch(fixture, batchId);
    insertRunningQuarantineItem(fixture, {
      id: 'lopi_owned_temporaries',
      batchId,
      sourcePath: fixture.duplicatePath,
      targetPath: audioTarget,
    });
    fixture.bundle.ctx.sqlite.prepare(`
      UPDATE local_file_op_items SET temporary_files_json = ? WHERE id = ?
    `).run(JSON.stringify([{
      path: ownedTemp,
      sourcePath: fixture.duplicatePath,
      targetPath: audioTarget,
      device: String(ownedIdentity.dev),
      inode: String(ownedIdentity.ino),
      sourceDevice: String(fs.lstatSync(fixture.duplicatePath, { bigint: true }).dev),
      sourceInode: String(fs.lstatSync(fixture.duplicatePath, { bigint: true }).ino),
      sourceSize: fs.statSync(fixture.duplicatePath).size,
      sourceMtimeMs: fs.statSync(fixture.duplicatePath).mtimeMs,
    }]), 'lopi_owned_temporaries');
    const originalSource = fs.statSync(fixture.duplicatePath);
    if (sourceState === 'replaced') {
      fs.renameSync(fixture.duplicatePath, `${fixture.duplicatePath}.original`);
      fs.writeFileSync(fixture.duplicatePath, Buffer.alloc(originalSource.size, 65));
      fs.utimesSync(fixture.duplicatePath, originalSource.atime, originalSource.mtime);
    } else if (sourceState === 'modified') {
      fs.writeFileSync(fixture.duplicatePath, Buffer.alloc(originalSource.size, 66));
      fs.utimesSync(fixture.duplicatePath, originalSource.atime, (originalSource.mtimeMs + 2000) / 1000);
    }
    await fixture.bundle.app.close();
    const restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
    try {
      const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().items[0].status).toBe('SKIPPED');
      expect(fs.existsSync(ownedTemp)).toBe(sourceState !== 'unchanged');
      if (sourceState !== 'unchanged') expect(fs.readFileSync(ownedTemp, 'utf8')).toBe('partial copy bytes');
      expect(fs.readFileSync(unownedTemp)).toEqual(buildFlac('Signal'));
      expect(fs.readFileSync(soleStage, 'utf8')).toBe('only surviving stage data');
      expect(detail.json().batch.warnings.some((warning: string) => warning.includes('.tunesync.tmp.user'))).toBe(true);
      expect(detail.json().batch.warnings.some((warning: string) => warning.includes('.tunesync.stage.sole'))).toBe(true);
    } finally {
      await restarted.app.close();
    }
  });

  it('keeps a pending source indexed when its registered root is unavailable during reconciliation', async () => {
    const fixture = await createQuarantineFixture();
    const batchId = 'lopb_reconcile_missing_mount';
    const batchRoot = path.join(fs.realpathSync(fixture.quarantineRoot), batchId);
    fs.mkdirSync(batchRoot, { recursive: true });
    const audioTarget = path.join(batchRoot, 'signal.flac');
    const originalIdentity = fs.lstatSync(fixture.duplicatePath, { bigint: true });
    fs.copyFileSync(fixture.duplicatePath, audioTarget);
    fs.unlinkSync(fixture.duplicatePath);
    insertRunningQuarantineBatch(fixture, batchId);
    insertRunningQuarantineItem(fixture, {
      id: 'lopi_missing_mount',
      batchId,
      sourcePath: fixture.duplicatePath,
      targetPath: audioTarget,
      inodeKey: `${originalIdentity.dev}:${originalIdentity.ino}`,
    });
    fs.rmSync(fixture.duplicateRoot, { recursive: true, force: true });
    await fixture.bundle.app.close();
    const restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
    try {
      const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().items[0].status).toBe('FAILED');
      const tracks = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/${fixture.duplicateFolderId}/tracks` });
      expect(tracks.statusCode, tracks.body).toBe(200);
      expect(tracks.json().tracks.some((track: { id: string }) => track.id === fixture.duplicateTrack.id)).toBe(true);
    } finally {
      await restarted.app.close();
    }
  });

  it('rejects a changed source device when reconciling a missing source', async () => {
    const fixture = await createQuarantineFixture();
    const batchId = 'lopb_reconcile_changed_mount';
    const batchRoot = path.join(fs.realpathSync(fixture.quarantineRoot), batchId);
    fs.mkdirSync(batchRoot, { recursive: true });
    const audioTarget = path.join(batchRoot, 'signal.flac');
    const originalIdentity = fs.lstatSync(fixture.duplicatePath, { bigint: true });
    fs.copyFileSync(fixture.duplicatePath, audioTarget);
    fs.unlinkSync(fixture.duplicatePath);
    insertRunningQuarantineBatch(fixture, batchId);
    insertRunningQuarantineItem(fixture, {
      id: 'lopi_changed_mount',
      batchId,
      sourcePath: fixture.duplicatePath,
      targetPath: audioTarget,
      inodeKey: `${originalIdentity.dev}:${originalIdentity.ino}`,
    });
    const sourceParent = path.dirname(fixture.duplicatePath);
    const restarted = await buildServer({
      dataDir: fixture.dataDir,
      enableScheduler: false,
      fileSystem: {
        statBigintSync: (targetPath) => {
          const stats = fs.statSync(targetPath, { bigint: true });
          if (path.resolve(String(targetPath)) !== path.resolve(sourceParent)) return stats;
          return new Proxy(stats, { get: (target, key, receiver) => key === 'dev'
            ? Reflect.get(target, key, receiver) + 1n
            : Reflect.get(target, key, receiver) });
        },
      },
    });
    try {
      const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().items[0].status).toBe('FAILED');
      const tracks = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/${fixture.duplicateFolderId}/tracks` });
      expect(tracks.json().tracks.some((track: { id: string }) => track.id === fixture.duplicateTrack.id)).toBe(true);
    } finally {
      await restarted.app.close();
    }
  });

  it('persists the rename fallback warning before a crash checkpoint and retains it after restart', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-fallback-restart-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    let readWarningsAtRename: (() => string[]) | null = null;
    let warningWasDurableBeforeRename = false;
    const fixture = await createQuarantineFixture({
      quarantineRoot,
      fileSystem: {
        linkSync: (sourcePath, targetPath) => {
          if (path.resolve(String(targetPath)).startsWith(realQuarantineRoot + path.sep)) {
            throw Object.assign(new Error('hardlinks unavailable'), { code: 'EPERM' });
          }
          fs.linkSync(sourcePath, targetPath);
        },
        renameSync: (sourcePath, targetPath) => {
          warningWasDurableBeforeRename = readWarningsAtRename?.().includes(QUARANTINE_FALLBACK_WARNING) ?? false;
          fs.renameSync(sourcePath, targetPath);
        },
      },
    });
    readWarningsAtRename = () => {
      const row = fixture.bundle.ctx.sqlite.prepare(`
        SELECT warnings_json FROM local_file_op_batches WHERE status = 'RUNNING' LIMIT 1
      `).get() as { warnings_json: string } | undefined;
      return row ? JSON.parse(row.warnings_json) as string[] : [];
    };
    const batchIdHolder: { id?: string } = {};
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(warningWasDurableBeforeRename).toBe(true);
      expect(response.json().batch.warnings).toContain(QUARANTINE_FALLBACK_WARNING);
      batchIdHolder.id = response.json().batch.id;
      fixture.bundle.ctx.sqlite.prepare(`
        UPDATE local_file_op_batches SET status = 'RUNNING', finished_at = NULL WHERE id = ?
      `).run(batchIdHolder.id);
      await fixture.bundle.app.close();
      const restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
      try {
        const detail = await restarted.app.inject({
          method: 'GET', url: `/api/local-folders/operations/${batchIdHolder.id}`,
        });
        expect(detail.statusCode, detail.body).toBe(200);
        expect(detail.json().batch.status).toBe('INTERRUPTED');
        expect(detail.json().batch.warnings).toContain(QUARANTINE_FALLBACK_WARNING);
      } finally {
        await restarted.app.close();
      }
    } finally {
      if (!batchIdHolder.id) await fixture.bundle.app.close();
    }
  });

  it('removes all registered aliases of a moved source while retaining an independent hardlink', async () => {
    const aliasRoot = path.join(os.tmpdir(), `tunesync-quarantine-reconcile-alias-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const fixture = await createMultipleDuplicateFixture({ duplicatePaths: ['Album/signal.flac'] });
    let restarted: ServerBundle | undefined;
    try {
      const independentPath = path.join(fixture.duplicateRoot, 'Album', 'independent.flac');
      fs.linkSync(path.join(fixture.duplicateRoot, 'Album', 'signal.flac'), independentPath);
      const duplicateScan = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/${fixture.duplicateFolderId}/scan`,
      });
      expect(duplicateScan.statusCode, duplicateScan.body).toBe(200);
      const nestedRoot = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders',
        payload: { name: 'Nested alias', folderPath: path.join(fixture.duplicateRoot, 'Album') },
      });
      expect(nestedRoot.statusCode, nestedRoot.body).toBe(201);
      fs.symlinkSync(fixture.duplicateRoot, aliasRoot, 'dir');
      const registeredAlias = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders',
        payload: { name: 'Symlink root alias', folderPath: aliasRoot },
      });
      expect(registeredAlias.statusCode, registeredAlias.body).toBe(201);
      const nestedId = nestedRoot.json().folder.id as string;
      const aliasId = registeredAlias.json().folder.id as string;
      const batchId = 'lopb_reconcile_index_aliases';
      const batchRoot = path.join(fs.realpathSync(fixture.quarantineRoot), batchId);
      fs.mkdirSync(batchRoot, { recursive: true });
      const sourcePath = path.join(fixture.duplicateRoot, 'Album', 'signal.flac');
      const audioTarget = path.join(batchRoot, 'signal.flac');
      fs.renameSync(sourcePath, audioTarget);
      insertRunningQuarantineBatch(fixture, batchId);
      const movedIdentity = fs.lstatSync(audioTarget, { bigint: true });
      insertRunningQuarantineItem(fixture, {
        id: 'lopi_reconcile_index_aliases',
        batchId,
        sourcePath,
        targetPath: audioTarget,
        inodeKey: `${movedIdentity.dev}:${movedIdentity.ino}`,
      });
      fixture.bundle.ctx.sqlite.prepare('UPDATE local_file_op_items SET modified_at_ms = ? WHERE id = ?')
        .run(fs.statSync(audioTarget).mtimeMs, 'lopi_reconcile_index_aliases');
      await fixture.bundle.app.close();
      restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
      const reconciled = await restarted.app.inject({
        method: 'GET', url: `/api/local-folders/operations/${batchId}`,
      });
      expect(reconciled.json().items[0], reconciled.body).toMatchObject({ status: 'MOVED' });
      for (const folderId of [fixture.duplicateFolderId, nestedId, aliasId]) {
        const tracks = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/${folderId}/tracks` });
        expect(tracks.statusCode, tracks.body).toBe(200);
        expect(tracks.json().tracks.map((track: { fileName: string }) => track.fileName).sort())
          .toEqual(['independent.flac']);
      }
    } finally {
      if (restarted) await restarted.app.close();
      else await fixture.bundle.app.close();
      fs.rmSync(aliasRoot, { force: true });
    }
  });

  it('reconciles COPY and HARDLINK pending items using their stored transfer evidence', async () => {
    const fixture = await createQuarantineFixture();
    const targetRoot = tempDir('tunesync-organize-reconcile-target-');
    const copySource = path.join(fixture.duplicateAlbum, 'copy-source.bin');
    const copyTarget = path.join(targetRoot, 'copy-target.bin');
    const hardlinkSource = path.join(fixture.duplicateAlbum, 'hardlink-source.bin');
    const hardlinkTarget = path.join(targetRoot, 'hardlink-target.bin');
    const mismatchTarget = path.join(targetRoot, 'mismatch.bin');
    const copyBytes = Buffer.from('verified copied content');
    const copySha256 = 'c0bfd526b76aba2b0fed02848859ecaa9f87128c380c95b6d85f0d61fc46df30';
    fs.mkdirSync(targetRoot, { recursive: true });
    fs.writeFileSync(copySource, copyBytes);
    fs.writeFileSync(copyTarget, copyBytes);
    fs.writeFileSync(hardlinkSource, 'linked content');
    fs.linkSync(hardlinkSource, hardlinkTarget);
    fs.writeFileSync(mismatchTarget, Buffer.alloc(copyBytes.length, 0x78));
    const copyBatchId = 'lopb_generic_copy';
    const hardlinkBatchId = 'lopb_generic_hardlink';
    const now = Date.now();
    const insertBatch = fixture.bundle.ctx.sqlite.prepare(`
      INSERT INTO local_file_op_batches (
        id, kind, transfer_mode, status, target_root_path, options_json, warnings_json,
        total_items, moved_count, skipped_count, failed_count, restored_count, purged_count,
        created_at, finished_at
      ) VALUES (?, 'ORGANIZE_RENAME', ?, 'RUNNING', ?, '{}', '[]', ?, 0, 0, 0, 0, 0, ?, NULL)
    `);
    insertBatch.run(copyBatchId, 'COPY', targetRoot, 2, now);
    insertBatch.run(hardlinkBatchId, 'HARDLINK', targetRoot, 1, now);
    const insertItem = fixture.bundle.ctx.sqlite.prepare(`
      INSERT INTO local_file_op_items (
        id, batch_id, folder_id, folder_name, source_path, target_path, keeper_path,
        file_size_bytes, modified_at_ms, content_sha256, inode_key, target_inode_key, sidecars_json,
        status, error_message, created_at, updated_at
      ) VALUES (?, ?, ?, 'Duplicates', ?, ?, NULL, ?, ?, ?, ?, ?, '[]', 'PENDING', NULL, ?, ?)
    `);
    const copyTargetIdentity = fs.statSync(copyTarget, { bigint: true });
    const mismatchTargetIdentity = fs.statSync(mismatchTarget, { bigint: true });
    insertItem.run('lopi_copy_ok', copyBatchId, fixture.duplicateFolderId, copySource, copyTarget, copyBytes.length, fs.statSync(copySource).mtimeMs, copySha256, null, `${copyTargetIdentity.dev}:${copyTargetIdentity.ino}`, now, now);
    insertItem.run('lopi_copy_bad', copyBatchId, fixture.duplicateFolderId, copySource, mismatchTarget, copyBytes.length, fs.statSync(copySource).mtimeMs, copySha256, null, `${mismatchTargetIdentity.dev}:${mismatchTargetIdentity.ino}`, now, now);
    const hardlinkIdentity = fs.statSync(hardlinkSource, { bigint: true });
    const hardlinkIdentityKey = `${hardlinkIdentity.dev}:${hardlinkIdentity.ino}`;
    insertItem.run('lopi_hardlink_ok', hardlinkBatchId, fixture.duplicateFolderId, hardlinkSource, hardlinkTarget, fs.statSync(hardlinkSource).size, fs.statSync(hardlinkSource).mtimeMs, null, hardlinkIdentityKey, hardlinkIdentityKey, now, now);
    await fixture.bundle.app.close();
    const restarted = await buildServer({ dataDir: fixture.dataDir, enableScheduler: false });
    try {
      const copyDetail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${copyBatchId}` });
      expect(copyDetail.statusCode, copyDetail.body).toBe(200);
      expect(copyDetail.json().batch.status).toBe('INTERRUPTED');
      expect(copyDetail.json().items.map((item: { status: string }) => item.status)).toEqual(['FAILED', 'MOVED']);
      const hardlinkDetail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${hardlinkBatchId}` });
      expect(hardlinkDetail.statusCode, hardlinkDetail.body).toBe(200);
      expect(hardlinkDetail.json().batch.status).toBe('INTERRUPTED');
      expect(hardlinkDetail.json().items[0].status).toBe('MOVED');
    } finally {
      await restarted.app.close();
    }
  });
  it('keeps the source when it changes while the atomic quarantine link is being placed', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-drift-target-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (sourcePath, targetPath) => {
        fs.linkSync(sourcePath, targetPath);
        if (String(targetPath).startsWith(`${realQuarantineRoot}${path.sep}`)) {
          const changed = Buffer.from(fs.readFileSync(sourcePath));
          changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
          fs.writeFileSync(sourcePath, changed);
          const stat = fs.statSync(sourcePath);
          fs.utimesSync(sourcePath, stat.atime, (stat.mtimeMs + 2_000) / 1_000);
        }
      },
    };
    const fixture = await createQuarantineFixture({ quarantineRoot, fileSystem });
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0].status).toBe('SKIPPED');
      expect(fs.existsSync(fixture.duplicatePath)).toBe(true);
      expect(fs.existsSync(response.json().items[0].targetPath)).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('blocks cross-device quarantine when the duplicate links to a non-keeper path', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-third-link-target-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      statBigintSync: (targetPath) => {
        const stats = fs.statSync(targetPath, { bigint: true });
        if (path.resolve(String(targetPath)) !== realQuarantineRoot) return stats;
        return new Proxy(stats, {
          get(target, property, receiver) {
            if (property === 'dev') return target.dev + 1n;
            return Reflect.get(target, property, receiver);
          },
        });
      },
    };
    const fixture = await createQuarantineFixture({ quarantineRoot, fileSystem });
    const thirdPath = path.join(fixture.duplicateRoot, 'untracked-link.flac');
    fs.linkSync(fixture.duplicatePath, thirdPath);
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      const message = '不能跨文件系统隔离与其他路径共享同一 inode 的硬链接。';
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0]).toMatchObject({ status: 'SKIPPED', errorMessage: message });
      expect(response.json().batch.warnings).toContain(message);
      expect(fs.existsSync(fixture.duplicatePath)).toBe(true);
      expect(fs.statSync(fixture.duplicatePath).ino).toBe(fs.statSync(thirdPath).ino);
      expect(fs.existsSync(response.json().items[0].targetPath)).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('allows same-device hardlink quarantine while blocking a keeper hardlink across devices', async () => {
    const sameDevice = await createQuarantineFixture({ hardlink: true });
    try {
      const response = await sameDevice.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: sameDevice.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0].status).toBe('MOVED');
      expect(fs.existsSync(sameDevice.duplicatePath)).toBe(false);
      expect(fs.statSync(response.json().items[0].targetPath).ino).toBe(fs.statSync(sameDevice.keeperPath).ino);
    } finally {
      await sameDevice.bundle.app.close();
    }

    const quarantineRoot = tempDir('tunesync-quarantine-device-target-');
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      statBigintSync: (targetPath) => {
        const stats = fs.statSync(targetPath, { bigint: true });
        if (path.resolve(String(targetPath)) !== path.resolve(fs.realpathSync(quarantineRoot))) return stats;
        return new Proxy(stats, {
          get(target, property, receiver) {
            if (property === 'dev') return target.dev + 1n;
            return Reflect.get(target, property, receiver);
          },
        });
      },
    };
    const crossDevice = await createQuarantineFixture({ hardlink: true, quarantineRoot, fileSystem });
    try {
      const response = await crossDevice.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: crossDevice.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0].status).toBe('SKIPPED');
      expect(response.json().items[0].errorMessage).toContain('不能跨文件系统隔离');
      expect(fs.existsSync(crossDevice.duplicatePath)).toBe(true);
    } finally {
      await crossDevice.bundle.app.close();
    }
  });

  it('requires explicit confirmation and limits purge to the batch quarantine root', async () => {
    const invalidBatch = await createQuarantineFixture();
    try {
      const otherBatchId = 'lopb_organize_fixture';
      invalidBatch.bundle.ctx.sqlite.prepare(
        `INSERT INTO local_file_op_batches (id, kind, status, created_at) VALUES (?, 'ORGANIZE_RENAME', 'COMPLETED', ?)`,
      ).run(otherBatchId, Date.now());
      const wrongKind = await invalidBatch.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${otherBatchId}/purge`, payload: { confirm: true },
      });
      expect(wrongKind.statusCode).toBe(400);
    } finally {
      await invalidBatch.bundle.app.close();
    }

    const escaped = await createQuarantineFixture();
    const outsidePath = path.join(tempDir('tunesync-quarantine-outside-'), 'keep.txt');
    fs.writeFileSync(outsidePath, 'must remain');
    try {
      const quarantine = await escaped.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: escaped.payload,
      });
      const item = quarantine.json().items[0];
      const unconfirmed = await escaped.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: false, itemIds: [item.id] },
      });
      expect(unconfirmed.statusCode).toBe(400);
      fs.unlinkSync(item.targetPath);
      fs.symlinkSync(outsidePath, item.targetPath);
      const rejected = await escaped.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(rejected.statusCode, rejected.body).toBe(400);
      expect(fs.readFileSync(outsidePath, 'utf8')).toBe('must remain');
      expect(fs.lstatSync(item.targetPath).isSymbolicLink()).toBe(true);
    } finally {
      await escaped.bundle.app.close();
    }

    const purgeFixture = await createQuarantineFixture();
    try {
      const quarantine = await purgeFixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: purgeFixture.payload,
      });
      const targetPath = quarantine.json().items[0].targetPath as string;
      const purged = await purgeFixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true },
      });
      expect(purged.statusCode, purged.body).toBe(200);
      expect(purged.json().batch.purgedCount).toBe(1);
      expect(purged.json().items[0].status).toBe('PURGED');
      expect(fs.existsSync(targetPath)).toBe(false);
    } finally {
      await purgeFixture.bundle.app.close();
    }
  });

  it('rejects a keeper alias that points to the same physical directory entry', async () => {
    const dataDir = tempDir('tunesync-quarantine-alias-data-');
    const keeperRoot = tempDir('tunesync-quarantine-alias-keeper-');
    const duplicateRoot = tempDir('tunesync-quarantine-alias-copy-');
    const quarantineRoot = tempDir('tunesync-quarantine-alias-target-');
    const aliasRoot = path.join(os.tmpdir(), `tunesync-quarantine-alias-link-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const audio = buildFlac('Signal');
    fs.writeFileSync(path.join(keeperRoot, 'signal.flac'), audio);
    fs.writeFileSync(path.join(duplicateRoot, 'signal.flac'), audio);
    fs.symlinkSync(keeperRoot, aliasRoot, 'dir');
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds: string[] = [];
      for (const [name, folderPath] of [['Keeper', keeperRoot], ['Keeper alias', aliasRoot], ['Copy', duplicateRoot]]) {
        const created = await bundle.app.inject({
          method: 'POST', url: '/api/local-folders', payload: { name, folderPath },
        });
        expect(created.statusCode, created.body).toBe(201);
        folderIds.push(created.json().folder.id as string);
      }
      const setting = await bundle.app.inject({
        method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: quarantineRoot },
      });
      expect(setting.statusCode, setting.body).toBe(200);
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      const group = scan.json().exactGroups[0];
      const keeper = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === folderIds[0]).track;
      const alias = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === folderIds[1]).track;
      const response = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: {
          keeperTrackIds: [keeper.id],
          items: [{
            trackId: alias.id,
            keeperTrackId: keeper.id,
            expectedFileSizeBytes: alias.fileSizeBytes,
            expectedModifiedAtMs: alias.modifiedAtMs,
            keeperExpectedFileSizeBytes: keeper.fileSizeBytes,
            keeperExpectedModifiedAtMs: keeper.modifiedAtMs,
          }],
        },
      });
      expect(response.statusCode).toBe(400);
      expect(fs.existsSync(path.join(keeperRoot, 'signal.flac'))).toBe(true);
      expect(fs.existsSync(path.join(duplicateRoot, 'signal.flac'))).toBe(true);
    } finally {
      await bundle.app.close();
      fs.rmSync(aliasRoot, { force: true });
    }
  });
  it('restores an item to its original path and refreshes the folder index immediately', async () => {
    const fixture = await createQuarantineFixture();
    const lyricPath = path.join(fixture.duplicateAlbum, 'signal.lrc');
    fs.writeFileSync(lyricPath, '[00:01.00]Signal');
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      const afterQuarantine = await fixture.bundle.app.inject({
        method: 'GET', url: `/api/local-folders/${fixture.duplicateFolderId}/tracks`,
      });
      expect(afterQuarantine.json().tracks).toHaveLength(0);

      const restore = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/restore`,
        payload: {},
      });
      expect(restore.statusCode, restore.body).toBe(200);
      expect(restore.json().items[0]).toMatchObject({ status: 'RESTORED', sidecars: [{ status: 'RESTORED' }] });
      expect(fs.readFileSync(fixture.duplicatePath).equals(buildFlac('Signal'))).toBe(true);
      expect(fs.readFileSync(lyricPath, 'utf8')).toBe('[00:01.00]Signal');
      const refreshed = await fixture.bundle.app.inject({
        method: 'GET', url: `/api/local-folders/${fixture.duplicateFolderId}/tracks`,
      });
      expect(refreshed.json().tracks.map((track: { fileName: string }) => track.fileName)).toEqual(['signal.flac']);
      const folders = await fixture.bundle.app.inject({ method: 'GET', url: '/api/local-folders' });
      expect(folders.json().find((folder: { id: string }) => folder.id === fixture.duplicateFolderId)).toMatchObject({
        trackCount: 1,
        totalSizeBytes: buildFlac('Signal').length,
      });
      const detail = await fixture.bundle.app.inject({
        method: 'GET', url: `/api/local-folders/operations/${quarantine.json().batch.id}`,
      });
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json().items[0].status).toBe('RESTORED');
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('does not restore sidecars beside replacement audio after a restore conflict', async () => {
    const fixture = await createQuarantineFixture();
    const lyricPath = path.join(fixture.duplicateAlbum, 'signal.lrc');
    fs.writeFileSync(lyricPath, 'original lyric');
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      const item = quarantine.json().items[0];
      fs.writeFileSync(fixture.duplicatePath, 'replacement audio');
      const restore = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/restore`,
        payload: { itemIds: [item.id] },
      });
      expect(restore.statusCode, restore.body).toBe(200);
      expect(restore.json().items[0]).toMatchObject({
        status: 'MOVED',
        errorMessage: expect.stringContaining('原始路径已有新文件'),
        sidecars: [{ status: 'MOVED' }],
      });
      expect(fs.readFileSync(fixture.duplicatePath, 'utf8')).toBe('replacement audio');
      expect(fs.existsSync(lyricPath)).toBe(false);
      expect(fs.existsSync(item.sidecars[0].targetPath)).toBe(true);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('skips a restore conflict without overwriting the new original and keeps the quarantined item purgeable', async () => {
    const fixture = await createQuarantineFixture();
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      const item = quarantine.json().items[0];
      fs.writeFileSync(fixture.duplicatePath, 'new file at original path');
      const restore = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/restore`,
        payload: { itemIds: [item.id] },
      });
      expect(restore.statusCode, restore.body).toBe(200);
      expect(restore.json().items[0].status).toBe('MOVED');
      expect(fs.readFileSync(fixture.duplicatePath, 'utf8')).toBe('new file at original path');
      const purged = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(purged.statusCode, purged.body).toBe(200);
      expect(purged.json().items[0].status).toBe('PURGED');
      expect(fs.readFileSync(fixture.duplicatePath, 'utf8')).toBe('new file at original path');
      expect(fs.existsSync(item.targetPath)).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('refreshes every registered folder alias after restoring a quarantined path', async () => {
    const dataDir = tempDir('tunesync-quarantine-restore-alias-data-');
    const keeperRoot = tempDir('tunesync-quarantine-restore-alias-keeper-');
    const duplicateRoot = tempDir('tunesync-quarantine-restore-alias-copy-');
    const quarantineRoot = tempDir('tunesync-quarantine-restore-alias-target-');
    const aliasRoot = path.join(os.tmpdir(), `tunesync-quarantine-restore-alias-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const audio = buildFlac('Signal');
    fs.writeFileSync(path.join(keeperRoot, 'signal.flac'), audio);
    fs.writeFileSync(path.join(duplicateRoot, 'signal.flac'), audio);
    fs.symlinkSync(duplicateRoot, aliasRoot, 'dir');
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds: string[] = [];
      for (const [name, folderPath] of [['Keeper', keeperRoot], ['Copy', duplicateRoot], ['Alias', aliasRoot]]) {
        const created = await bundle.app.inject({
          method: 'POST', url: '/api/local-folders', payload: { name, folderPath },
        });
        expect(created.statusCode, created.body).toBe(201);
        folderIds.push(created.json().folder.id as string);
      }
      const setting = await bundle.app.inject({
        method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: quarantineRoot },
      });
      expect(setting.statusCode, setting.body).toBe(200);
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      const group = scan.json().exactGroups[0];
      const keeper = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === folderIds[0]).track;
      const duplicate = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === folderIds[1]).track;
      const quarantine = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: {
          keeperTrackIds: [keeper.id],
          items: [{
            trackId: duplicate.id,
            keeperTrackId: keeper.id,
            expectedFileSizeBytes: duplicate.fileSizeBytes,
            expectedModifiedAtMs: duplicate.modifiedAtMs,
            keeperExpectedFileSizeBytes: keeper.fileSizeBytes,
            keeperExpectedModifiedAtMs: keeper.modifiedAtMs,
          }],
        },
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      const removedAliasIndex = await bundle.app.inject({
        method: 'GET', url: `/api/local-folders/${folderIds[2]}/tracks`,
      });
      expect(removedAliasIndex.json().tracks).toHaveLength(0);
      const restore = await bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/restore`, payload: {},
      });
      expect(restore.statusCode, restore.body).toBe(200);
      const restoredAliasIndex = await bundle.app.inject({
        method: 'GET', url: `/api/local-folders/${folderIds[2]}/tracks`,
      });
      expect(restoredAliasIndex.json().tracks.map((track: { fileName: string }) => track.fileName)).toEqual(['signal.flac']);
    } finally {
      await bundle.app.close();
      fs.rmSync(aliasRoot, { force: true });
    }
  });

  it('records a sidecar link left behind after unlink failure and allows later restore or purge', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-sidecar-failure-target-');
    let failSidecarUnlink = true;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      unlinkSync: (targetPath) => {
        if (failSidecarUnlink && path.basename(String(targetPath)).toLowerCase() === 'signal.lrc') {
          throw Object.assign(new Error('sidecar unlink failed'), { code: 'EPERM' });
        }
        fs.unlinkSync(targetPath);
      },
    };
    const fixture = await createQuarantineFixture({ quarantineRoot, fileSystem });
    const lyricPath = path.join(fixture.duplicateAlbum, 'signal.lrc');
    fs.writeFileSync(lyricPath, '[00:01.00]Signal');
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      const item = quarantine.json().items[0];
      expect(item.status).toBe('MOVED');
      expect(item.sidecars).toMatchObject([{ sourcePath: lyricPath, status: 'MOVED' }]);
      const targetLyric = item.sidecars[0].targetPath as string;
      expect(fs.existsSync(lyricPath)).toBe(true);
      expect(fs.existsSync(targetLyric)).toBe(true);

      const restore = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/restore`,
        payload: { itemIds: [item.id] },
      });
      expect(restore.statusCode, restore.body).toBe(200);
      expect(restore.json().items[0].status).toBe('RESTORED');
      expect(restore.json().items[0].sidecars[0].status).toBe('MOVED');
      failSidecarUnlink = false;
      const purge = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(purge.statusCode, purge.body).toBe(200);
      expect(purge.json().items[0].status).toBe('RESTORED');
      expect(purge.json().items[0].sidecars[0].status).toBe('PURGED');
      expect(fs.readFileSync(lyricPath, 'utf8')).toBe('[00:01.00]Signal');
      expect(fs.existsSync(targetLyric)).toBe(false);
      expect(fs.existsSync(fixture.duplicatePath)).toBe(true);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('keeps sidecar conflicts reachable for a later purge after restoring the audio', async () => {
    const fixture = await createQuarantineFixture();
    const lyricPath = path.join(fixture.duplicateAlbum, 'signal.lrc');
    const textPath = path.join(fixture.duplicateAlbum, 'signal.txt');
    fs.writeFileSync(lyricPath, '[00:01.00]Original');
    fs.writeFileSync(textPath, 'Original notes');
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      const item = quarantine.json().items[0];
      fs.writeFileSync(lyricPath, '[00:01.00]New lyric');
      const restore = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/restore`,
        payload: { itemIds: [item.id] },
      });
      expect(restore.statusCode, restore.body).toBe(200);
      expect(restore.json().items[0].status).toBe('RESTORED');
      expect(restore.json().items[0].sidecars.map((sidecar: { status: string }) => sidecar.status).sort())
        .toEqual(['MOVED', 'RESTORED']);
      expect(fs.readFileSync(lyricPath, 'utf8')).toBe('[00:01.00]New lyric');
      expect(fs.readFileSync(textPath, 'utf8')).toBe('Original notes');
      const quarantinedLyric = restore.json().items[0].sidecars[0].targetPath as string;
      const purge = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(purge.statusCode, purge.body).toBe(200);
      expect(purge.json().items[0].status).toBe('RESTORED');
      expect(purge.json().items[0].sidecars.map((sidecar: { status: string }) => sidecar.status).sort())
        .toEqual(['PURGED', 'RESTORED']);
      expect(fs.existsSync(quarantinedLyric)).toBe(false);
      expect(fs.readFileSync(lyricPath, 'utf8')).toBe('[00:01.00]New lyric');
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('rejects configured and live-resolved quarantine paths that overlap a registered folder', async () => {
    const invalidSetting = await createQuarantineFixture({ configureQuarantine: false });
    try {
      const response = await invalidSetting.bundle.app.inject({
        method: 'PUT', url: '/api/local-folders/settings',
        payload: { quarantineDir: invalidSetting.duplicateRoot },
      });
      expect(response.statusCode).toBe(400);
    } finally {
      await invalidSetting.bundle.app.close();
    }

    const changedPath = await createQuarantineFixture();
    try {
      fs.rmSync(changedPath.quarantineRoot, { recursive: true, force: true });
      fs.symlinkSync(changedPath.duplicateRoot, changedPath.quarantineRoot, 'dir');
      const response = await changedPath.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: changedPath.payload,
      });
      expect(response.statusCode).toBe(400);
      expect(fs.existsSync(changedPath.duplicatePath)).toBe(true);
    } finally {
      await changedPath.bundle.app.close();
    }
  });

  it('runs quarantine through the asynchronous job protocol when requested', async () => {
    const fixture = await createQuarantineFixture();
    try {
      const started = await fixture.bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/dedup/quarantine',
        headers: { 'x-tunesync-async': '1' },
        payload: fixture.payload,
      });
      expect(started.statusCode, started.body).toBe(202);
      let job: { status: string; result?: { batch: { status: string } } } | null = null;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const response = await fixture.bundle.app.inject({ method: 'GET', url: `/api/jobs/${started.json().jobId}` });
        job = response.json();
        if (job?.status !== 'RUNNING') break;
        await yieldImmediate();
      }
      expect(job?.status).toBe('COMPLETED');
      expect(job?.result?.batch.status).toBe('COMPLETED');
      expect(fs.existsSync(fixture.duplicatePath)).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('skips duplicate and keeper files whose scan snapshots have drifted', async () => {
    const duplicateDrift = await createQuarantineFixture();
    try {
      const updated = Buffer.from(fs.readFileSync(duplicateDrift.duplicatePath));
      updated[updated.length - 1] = updated[updated.length - 1]! ^ 1;
      fs.writeFileSync(duplicateDrift.duplicatePath, updated);
      const stat = fs.statSync(duplicateDrift.duplicatePath);
      fs.utimesSync(duplicateDrift.duplicatePath, stat.atime, (stat.mtimeMs + 2_000) / 1_000);
      const response = await duplicateDrift.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: duplicateDrift.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0]).toMatchObject({ status: 'SKIPPED' });
      expect(fs.existsSync(duplicateDrift.duplicatePath)).toBe(true);
    } finally {
      await duplicateDrift.bundle.app.close();
    }

    const keeperDrift = await createQuarantineFixture();
    try {
      const updated = Buffer.from(fs.readFileSync(keeperDrift.keeperPath));
      updated[updated.length - 1] = updated[updated.length - 1]! ^ 1;
      fs.writeFileSync(keeperDrift.keeperPath, updated);
      const stat = fs.statSync(keeperDrift.keeperPath);
      fs.utimesSync(keeperDrift.keeperPath, stat.atime, (stat.mtimeMs + 2_000) / 1_000);
      const response = await keeperDrift.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: keeperDrift.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0]).toMatchObject({ status: 'SKIPPED' });
      expect(fs.existsSync(keeperDrift.duplicatePath)).toBe(true);
    } finally {
      await keeperDrift.bundle.app.close();
    }
  });

  it('preserves a replacement target when link cleanup detects a changed destination identity', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-replaced-target-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (sourcePath, targetPath) => {
        fs.linkSync(sourcePath, targetPath);
        if (String(targetPath).startsWith(`${realQuarantineRoot}${path.sep}`)) {
          fs.unlinkSync(String(targetPath));
          fs.writeFileSync(String(targetPath), 'replacement owned by another writer');
        }
      },
    };
    const fixture = await createQuarantineFixture({ quarantineRoot, fileSystem });
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0].status).toBe('SKIPPED');
      expect(fs.existsSync(fixture.duplicatePath)).toBe(true);
      expect(fs.readFileSync(response.json().items[0].targetPath, 'utf8')).toBe('replacement owned by another writer');
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('uses bigint parent identities when adjacent inode values exceed number precision', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-bigint-target-');
    const baseInode = 9_007_199_254_740_992n;
    let keeperParentPath = '';
    let duplicateParentPath = '';
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      statSync: (targetPath) => {
        const stats = fs.statSync(targetPath);
        const resolved = path.resolve(String(targetPath));
        if (![keeperParentPath, duplicateParentPath].includes(resolved)) return stats;
        return new Proxy(stats, {
          get(target, property, receiver) {
            if (property === 'dev') return 1;
            if (property === 'ino') return Number(baseInode);
            return Reflect.get(target, property, receiver);
          },
        });
      },
      statBigintSync: (targetPath) => {
        const stats = fs.statSync(targetPath, { bigint: true });
        const resolved = path.resolve(String(targetPath));
        if (resolved === keeperParentPath) {
          return new Proxy(stats, { get: (target, property, receiver) => property === 'dev' ? 1n : property === 'ino' ? baseInode : Reflect.get(target, property, receiver) });
        }
        if (resolved === duplicateParentPath) {
          return new Proxy(stats, { get: (target, property, receiver) => property === 'dev' ? 1n : property === 'ino' ? baseInode + 1n : Reflect.get(target, property, receiver) });
        }
        return stats;
      },
    };
    const fixture = await createQuarantineFixture({ quarantineRoot, fileSystem });
    keeperParentPath = path.resolve(fixture.keeperRoot);
    duplicateParentPath = path.resolve(fixture.duplicateAlbum);
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0].status).toBe('MOVED');
      expect(fs.existsSync(fixture.keeperPath)).toBe(true);
      expect(fs.existsSync(fixture.duplicatePath)).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('records missing and unreadable selected or keeper parents as item skips', async () => {
    const missingKeeper = await createQuarantineFixture();
    try {
      fs.rmSync(missingKeeper.keeperRoot, { recursive: true, force: true });
      const response = await missingKeeper.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: missingKeeper.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0]).toMatchObject({ status: 'SKIPPED' });
      expect(response.json().items[0].errorMessage).toContain('保留曲目所在目录已消失');
      expect(fs.existsSync(missingKeeper.duplicatePath)).toBe(true);
    } finally {
      await missingKeeper.bundle.app.close();
    }

    let inaccessibleKeeperParent: string | null = null;
    let denyKeeperParent = false;
    const unreadableKeeper = await createQuarantineFixture({
      fileSystem: {
        statBigintSync: (targetPath) => {
          if (denyKeeperParent && path.resolve(String(targetPath)) === inaccessibleKeeperParent) {
            throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
          }
          return fs.statSync(targetPath, { bigint: true });
        },
      },
    });
    inaccessibleKeeperParent = path.resolve(unreadableKeeper.keeperRoot);
    try {
      denyKeeperParent = true;
      const response = await unreadableKeeper.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: unreadableKeeper.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0]).toMatchObject({ status: 'SKIPPED' });
      expect(response.json().items[0].errorMessage).toContain('保留曲目所在目录无法访问');
      expect(fs.existsSync(unreadableKeeper.duplicatePath)).toBe(true);
    } finally {
      await unreadableKeeper.bundle.app.close();
    }

    let inaccessibleParent: string | null = null;
    let denyParent = false;
    const unreadable = await createQuarantineFixture({
      fileSystem: {
        statBigintSync: (targetPath) => {
          if (denyParent && path.resolve(String(targetPath)) === inaccessibleParent) {
            throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
          }
          return fs.statSync(targetPath, { bigint: true });
        },
      },
    });
    inaccessibleParent = path.resolve(unreadable.duplicateAlbum);
    try {
      denyParent = true;
      const response = await unreadable.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: unreadable.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0]).toMatchObject({ status: 'SKIPPED' });
      expect(response.json().items[0].errorMessage).toContain('重复曲目所在目录无法访问');
      expect(fs.existsSync(unreadable.duplicatePath)).toBe(true);
    } finally {
      await unreadable.bundle.app.close();
    }

    const missingSelected = await createQuarantineFixture();
    try {
      fs.rmSync(missingSelected.duplicateAlbum, { recursive: true, force: true });
      const response = await missingSelected.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: missingSelected.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0]).toMatchObject({ status: 'SKIPPED' });
      expect(response.json().items[0].errorMessage).toContain('重复曲目所在目录已消失');
    } finally {
      await missingSelected.bundle.app.close();
    }
  });

  it('skips an EXDEV hardlink quarantine even when injected device numbers match', async () => {
    const quarantineRoot = tempDir('tunesync-quarantine-exdev-target-');
    const realQuarantineRoot = fs.realpathSync(quarantineRoot);
    const fixture = await createQuarantineFixture({
      hardlink: true,
      quarantineRoot,
      fileSystem: {
        linkSync: (sourcePath, targetPath) => {
          if (String(targetPath).startsWith(`${realQuarantineRoot}${path.sep}`)) {
            throw Object.assign(new Error('cross mount'), { code: 'EXDEV' });
          }
          fs.linkSync(sourcePath, targetPath);
        },
      },
    });
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().items[0]).toMatchObject({ status: 'SKIPPED' });
      expect(response.json().items[0].errorMessage).toContain('不能跨文件系统隔离');
      expect(fs.existsSync(fixture.duplicatePath)).toBe(true);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('preflights all selected sidecars before deleting any quarantine audio', async () => {
    const fixture = await createQuarantineFixture();
    const lyricPath = path.join(fixture.duplicateAlbum, 'signal.lrc');
    const outsidePath = path.join(tempDir('tunesync-quarantine-preflight-outside-'), 'keep.txt');
    fs.writeFileSync(lyricPath, 'lyric');
    fs.writeFileSync(outsidePath, 'outside sentinel');
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      const item = quarantine.json().items[0];
      fs.unlinkSync(item.sidecars[0].targetPath);
      fs.symlinkSync(outsidePath, item.sidecars[0].targetPath);
      const purge = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(purge.statusCode).toBe(400);
      expect(fs.existsSync(item.targetPath)).toBe(true);
      expect(fs.lstatSync(item.sidecars[0].targetPath).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(outsidePath, 'utf8')).toBe('outside sentinel');
      const detail = await fixture.bundle.app.inject({
        method: 'GET', url: `/api/local-folders/operations/${quarantine.json().batch.id}`,
      });
      expect(detail.json().batch.purgedCount).toBe(0);
      expect(detail.json().items[0]).toMatchObject({ status: 'MOVED', sidecars: [{ status: 'MOVED' }] });
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('revalidates each purge path after earlier deletions and records the partial result', async () => {
    let armed = false;
    let firstTarget = '';
    let secondParent = '';
    let outsideDirectory = '';
    const fixture = await createMultipleDuplicateFixture({
      duplicatePaths: ['One/signal.flac', 'Two/signal.flac'],
      fileSystem: {
        unlinkSync: (targetPath) => {
          fs.unlinkSync(targetPath);
          if (armed && path.resolve(String(targetPath)) === path.resolve(firstTarget)) {
            fs.rmSync(secondParent, { recursive: true, force: true });
            fs.symlinkSync(outsideDirectory, secondParent, 'dir');
          }
        },
      },
    });
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: fixture.payloadFor(fixture.duplicates),
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      const items = quarantine.json().items as Array<{ id: string; targetPath: string }>;
      firstTarget = items[0]!.targetPath;
      secondParent = path.dirname(items[1]!.targetPath);
      outsideDirectory = tempDir('tunesync-quarantine-redirect-outside-');
      fs.writeFileSync(path.join(outsideDirectory, path.basename(items[1]!.targetPath)), 'outside sentinel');
      armed = true;

      const purge = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true },
      });
      expect(purge.statusCode).toBe(400);
      const detail = await fixture.bundle.app.inject({
        method: 'GET', url: `/api/local-folders/operations/${quarantine.json().batch.id}`,
      });
      expect(detail.json().items.map((item: { status: string }) => item.status)).toEqual(['PURGED', 'MOVED']);
      expect(fs.readFileSync(path.join(outsideDirectory, path.basename(items[1]!.targetPath)), 'utf8')).toBe('outside sentinel');
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('persists each successful purge and retries only remaining sidecars without double counting', async () => {
    let failTextPurge = false;
    const quarantineRoot = tempDir('tunesync-quarantine-partial-purge-target-');
    const fixture = await createQuarantineFixture({
      quarantineRoot,
      fileSystem: {
        unlinkSync: (targetPath) => {
          if (failTextPurge && path.basename(String(targetPath)) === 'signal.txt') {
            throw Object.assign(new Error('sidecar purge failure'), { code: 'EPERM' });
          }
          fs.unlinkSync(targetPath);
        },
      },
    });
    fs.writeFileSync(path.join(fixture.duplicateAlbum, 'signal.lrc'), 'lyric');
    fs.writeFileSync(path.join(fixture.duplicateAlbum, 'signal.txt'), 'notes');
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      const item = quarantine.json().items[0];
      failTextPurge = true;
      const firstPurge = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(firstPurge.statusCode, firstPurge.body).toBe(200);
      expect(firstPurge.json().batch.purgedCount).toBe(1);
      expect(firstPurge.json().items[0]).toMatchObject({
        status: 'PURGED',
        errorMessage: expect.stringContaining('EPERM'),
        sidecars: [{ status: 'PURGED' }, { status: 'MOVED' }],
      });
      expect(fs.existsSync(item.targetPath)).toBe(false);
      expect(fs.existsSync(item.sidecars[0].targetPath)).toBe(false);
      expect(fs.existsSync(item.sidecars[1].targetPath)).toBe(true);

      failTextPurge = false;
      const retry = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(retry.statusCode, retry.body).toBe(200);
      expect(retry.json().batch.purgedCount).toBe(1);
      expect(retry.json().items[0]).toMatchObject({
        status: 'PURGED',
        sidecars: [{ status: 'PURGED' }, { status: 'PURGED' }],
      });
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('keeps purged audio status while restoring a sidecar left by partial purge', async () => {
    let failTextPurge = false;
    const fixture = await createQuarantineFixture({
      fileSystem: {
        unlinkSync: (targetPath) => {
          if (failTextPurge && path.basename(String(targetPath)) === 'signal.txt') {
            throw Object.assign(new Error('sidecar purge failure'), { code: 'EPERM' });
          }
          fs.unlinkSync(targetPath);
        },
      },
    });
    fs.writeFileSync(path.join(fixture.duplicateAlbum, 'signal.lrc'), 'lyric');
    fs.writeFileSync(path.join(fixture.duplicateAlbum, 'signal.txt'), 'notes');
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      const item = quarantine.json().items[0];
      failTextPurge = true;
      const partial = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(partial.json().batch.purgedCount).toBe(1);
      expect(partial.json().items[0]).toMatchObject({ status: 'PURGED', sidecars: [{ status: 'PURGED' }, { status: 'MOVED' }] });

      failTextPurge = false;
      const restoreSidecar = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/restore`,
        payload: { itemIds: [item.id] },
      });
      expect(restoreSidecar.statusCode, restoreSidecar.body).toBe(200);
      expect(restoreSidecar.json().batch.restoredCount).toBe(0);
      expect(restoreSidecar.json().items[0]).toMatchObject({
        status: 'PURGED',
        sidecars: [{ status: 'PURGED' }, { status: 'RESTORED' }],
      });
      expect(fs.readFileSync(path.join(fixture.duplicateAlbum, 'signal.txt'), 'utf8')).toBe('notes');
      expect(fs.existsSync(fixture.duplicatePath)).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('does not recount audio when a pending sidecar disappears before purge retry', async () => {
    let failTextPurge = false;
    const fixture = await createQuarantineFixture({
      fileSystem: {
        unlinkSync: (targetPath) => {
          if (failTextPurge && path.basename(String(targetPath)) === 'signal.txt') {
            throw Object.assign(new Error('sidecar purge failure'), { code: 'EPERM' });
          }
          fs.unlinkSync(targetPath);
        },
      },
    });
    fs.writeFileSync(path.join(fixture.duplicateAlbum, 'signal.lrc'), 'lyric');
    fs.writeFileSync(path.join(fixture.duplicateAlbum, 'signal.txt'), 'notes');
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      const item = quarantine.json().items[0];
      failTextPurge = true;
      const partial = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(partial.json().batch.purgedCount).toBe(1);
      failTextPurge = false;
      fs.unlinkSync(item.sidecars[1].targetPath);
      const retry = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/purge`,
        payload: { confirm: true, itemIds: [item.id] },
      });
      expect(retry.statusCode, retry.body).toBe(200);
      expect(retry.json().batch.purgedCount).toBe(1);
      expect(retry.json().items[0]).toMatchObject({ status: 'PURGED', sidecars: [{ status: 'PURGED' }, { status: 'SKIPPED' }] });
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('restores remaining sidecars and reports missing audio without losing later actions', async () => {
    const fixture = await createQuarantineFixture();
    const lyricPath = path.join(fixture.duplicateAlbum, 'signal.lrc');
    const textPath = path.join(fixture.duplicateAlbum, 'signal.txt');
    fs.writeFileSync(lyricPath, 'lyric');
    fs.writeFileSync(textPath, 'notes');
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      const item = quarantine.json().items[0];
      fs.unlinkSync(item.targetPath);
      const restore = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/restore`,
        payload: { itemIds: [item.id] },
      });
      expect(restore.statusCode, restore.body).toBe(200);
      expect(restore.json().items[0]).toMatchObject({
        status: 'SKIPPED',
        errorMessage: expect.stringContaining('隔离音频文件已缺失'),
        sidecars: [{ status: 'RESTORED' }, { status: 'RESTORED' }],
      });
      expect(fs.readFileSync(lyricPath, 'utf8')).toBe('lyric');
      expect(fs.readFileSync(textPath, 'utf8')).toBe('notes');
      expect(fs.existsSync(fixture.duplicatePath)).toBe(false);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('leaves a same-stem sidecar with a keeper in the selected track directory', async () => {
    const dataDir = tempDir('tunesync-quarantine-keeper-sidecar-data-');
    const folderRoot = tempDir('tunesync-quarantine-keeper-sidecar-library-');
    const quarantineRoot = tempDir('tunesync-quarantine-keeper-sidecar-target-');
    const audio = buildFlac('Signal');
    fs.writeFileSync(path.join(folderRoot, 'song.flac'), audio);
    fs.writeFileSync(path.join(folderRoot, 'song.mp3'), audio);
    fs.writeFileSync(path.join(folderRoot, 'song.lrc'), 'keeper lyric');
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const created = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Library', folderPath: folderRoot },
      });
      const folderId = created.json().folder.id as string;
      await bundle.app.inject({
        method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: quarantineRoot },
      });
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds: [folderId], keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      const group = scan.json().exactGroups[0];
      const keeper = group.tracks.find((entry: { track: { fileName: string } }) => entry.track.fileName === 'song.flac').track;
      const selected = group.tracks.find((entry: { track: { fileName: string } }) => entry.track.fileName === 'song.mp3').track;
      const quarantine = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: {
          keeperTrackIds: [keeper.id],
          items: [{
            trackId: selected.id,
            keeperTrackId: keeper.id,
            expectedFileSizeBytes: selected.fileSizeBytes,
            expectedModifiedAtMs: selected.modifiedAtMs,
            keeperExpectedFileSizeBytes: keeper.fileSizeBytes,
            keeperExpectedModifiedAtMs: keeper.modifiedAtMs,
          }],
        },
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      expect(quarantine.json().items[0].sidecars).toEqual([]);
      expect(fs.readFileSync(path.join(folderRoot, 'song.lrc'), 'utf8')).toBe('keeper lyric');
    } finally {
      await bundle.app.close();
    }
  });

  it('matches sidecar stems case-insensitively only when the filesystem resolves that case alias', async () => {
    const dataDir = tempDir('tunesync-quarantine-case-stem-data-');
    const folderRoot = tempDir('tunesync-quarantine-case-stem-library-');
    const quarantineRoot = tempDir('tunesync-quarantine-case-stem-target-');
    const audio = buildFlac('Signal');
    fs.writeFileSync(path.join(folderRoot, 'Song.flac'), audio);
    fs.writeFileSync(path.join(folderRoot, 'song.mp3'), audio);
    fs.writeFileSync(path.join(folderRoot, 'song.lrc'), 'selected lyric');
    const bundle = await buildServer({
      dataDir,
      enableScheduler: false,
      fileSystem: {
        lstatBigintSync: (targetPath) => {
          if (path.resolve(String(targetPath)) === path.resolve(path.join(folderRoot, 'song.flac'))) {
            throw Object.assign(new Error('case-sensitive miss'), { code: 'ENOENT' });
          }
          return fs.lstatSync(targetPath, { bigint: true });
        },
      },
    });
    try {
      const created = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Library', folderPath: folderRoot },
      });
      const folderId = created.json().folder.id as string;
      await bundle.app.inject({
        method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: quarantineRoot },
      });
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds: [folderId], keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      const group = scan.json().exactGroups[0];
      const keeper = group.tracks.find((entry: { track: { fileName: string } }) => entry.track.fileName === 'Song.flac').track;
      const selected = group.tracks.find((entry: { track: { fileName: string } }) => entry.track.fileName === 'song.mp3').track;
      const quarantine = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: {
          keeperTrackIds: [keeper.id],
          items: [{
            trackId: selected.id,
            keeperTrackId: keeper.id,
            expectedFileSizeBytes: selected.fileSizeBytes,
            expectedModifiedAtMs: selected.modifiedAtMs,
            keeperExpectedFileSizeBytes: keeper.fileSizeBytes,
            keeperExpectedModifiedAtMs: keeper.modifiedAtMs,
          }],
        },
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      expect(quarantine.json().items[0].sidecars).toMatchObject([{ status: 'MOVED' }]);
      expect(fs.existsSync(path.join(folderRoot, 'song.lrc'))).toBe(false);
    } finally {
      await bundle.app.close();
    }
  });

  it('preserves a nested registered folder root during empty-directory cleanup', async () => {
    const fixture = await createMultipleDuplicateFixture({
      duplicatePaths: ['Album/Sub/signal.flac'],
      nestedRoot: 'Album',
      nestedRootAlias: true,
    });
    try {
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: { ...fixture.payloadFor(fixture.duplicates), cleanupEmptyDirs: true },
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      expect(fs.existsSync(path.join(fixture.duplicateRoot, 'Album'))).toBe(true);
      const folders = await fixture.bundle.app.inject({ method: 'GET', url: '/api/local-folders' });
      expect(folders.json().some((folder: { id: string }) => folder.id === fixture.nestedFolderId)).toBe(true);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('refreshes every registered directory identity alias after restore', async () => {
    const aliasRoot = tempDir('tunesync-quarantine-bind-alias-');
    let duplicateRootPaths = new Set<string>();
    let simulateBindAlias = false;
    const sharedDevice = 7_700_123n;
    const sharedInode = 8_800_456n;
    const fixture = await createMultipleDuplicateFixture({
      duplicatePaths: ['Album/Sub/signal.flac'],
      aliasFolderRoot: aliasRoot,
      fileSystem: {
        statBigintSync: (targetPath) => {
          const stats = fs.statSync(targetPath, { bigint: true });
          const resolved = path.resolve(String(targetPath));
          if (simulateBindAlias && (duplicateRootPaths.has(resolved) || resolved === path.resolve(aliasRoot))) {
            return new Proxy(stats, {
              get(target, property, receiver) {
                if (property === 'dev') return sharedDevice;
                if (property === 'ino') return sharedInode;
                return Reflect.get(target, property, receiver);
              },
            });
          }
          return stats;
        },
      },
    });
    duplicateRootPaths = new Set([
      path.resolve(fixture.duplicateRoot),
      fs.realpathSync(fixture.duplicateRoot),
    ]);
    try {
      const targetPath = path.join(aliasRoot, 'Album', 'Sub', 'signal.flac');
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, buildFlac('Signal'));
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: fixture.payloadFor(fixture.duplicates),
      });
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      simulateBindAlias = true;
      const restore = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/restore`, payload: {},
      });
      expect(restore.statusCode, restore.body).toBe(200);
      const aliasTracks = await fixture.bundle.app.inject({
        method: 'GET', url: `/api/local-folders/${fixture.aliasFolderId}/tracks`,
      });
      expect(aliasTracks.statusCode, aliasTracks.body).toBe(200);
      expect(aliasTracks.json().tracks.map((track: { fileName: string }) => track.fileName)).toEqual(['signal.flac']);
      const folders = await fixture.bundle.app.inject({ method: 'GET', url: '/api/local-folders' });
      expect(folders.json().find((folder: { id: string }) => folder.id === fixture.aliasFolderId).trackCount).toBe(1);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('indexes a restored path beyond the normal scan cap and refreshes folder statistics', async () => {
    const previousLimit = process.env.LOCAL_FOLDER_MAX_SCAN_FILES;
    const fixture = await createMultipleDuplicateFixture({ duplicatePaths: ['a-first.flac', 'z-target.flac'] });
    try {
      const target = fixture.duplicates.find((track: {
        id: string;
        fileSizeBytes: number;
        modifiedAtMs: number;
        relativePath: string;
      }) => track.relativePath === 'z-target.flac')!;
      const quarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payloadFor([target]),
      });
      process.env.LOCAL_FOLDER_MAX_SCAN_FILES = '1';
      const restore = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${quarantine.json().batch.id}/restore`, payload: {},
      });
      expect(restore.statusCode, restore.body).toBe(200);
      const tracks = await fixture.bundle.app.inject({
        method: 'GET', url: `/api/local-folders/${fixture.duplicateFolderId}/tracks`,
      });
      expect(tracks.json().tracks.map((track: { fileName: string }) => track.fileName).sort())
        .toEqual(['a-first.flac', 'z-target.flac']);
      const folders = await fixture.bundle.app.inject({ method: 'GET', url: '/api/local-folders' });
      expect(folders.json().find((folder: { id: string }) => folder.id === fixture.duplicateFolderId).trackCount).toBe(2);
    } finally {
      if (previousLimit === undefined) delete process.env.LOCAL_FOLDER_MAX_SCAN_FILES;
      else process.env.LOCAL_FOLDER_MAX_SCAN_FILES = previousLimit;
      await fixture.bundle.app.close();
    }
  });

  it('canonicalizes case aliases but keeps distinct case-sensitive entries separate', async () => {
    const dataDir = tempDir('tunesync-quarantine-case-alias-data-');
    const folderRoot = tempDir('tunesync-quarantine-case-alias-library-');
    const aliasRoot = path.join(os.tmpdir(), `tunesync-quarantine-case-alias-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const quarantineRoot = tempDir('tunesync-quarantine-case-alias-target-');
    const audio = buildFlac('Signal');
    fs.writeFileSync(path.join(folderRoot, 'Song.flac'), audio);
    fs.writeFileSync(path.join(folderRoot, 'song.flac'), audio);
    const names = fs.readdirSync(folderRoot);
    const caseSensitive = names.includes('Song.flac') && names.includes('song.flac');
    fs.symlinkSync(folderRoot, aliasRoot, 'dir');
    tempDirs.push(aliasRoot);
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const actualFolder = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Actual', folderPath: folderRoot },
      });
      const aliasFolder = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Alias', folderPath: aliasRoot },
      });
      const actualFolderId = actualFolder.json().folder.id as string;
      const aliasFolderId = aliasFolder.json().folder.id as string;
      await bundle.app.inject({
        method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: quarantineRoot },
      });
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds: [actualFolderId, aliasFolderId], keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      const group = scan.json().exactGroups[0];
      const keeperName = caseSensitive ? 'Song.flac' : names[0]!;
      const selectedName = caseSensitive ? 'song.flac' : (keeperName === 'Song.flac' ? 'song.flac' : 'Song.flac');
      const keeper = group.tracks.find((entry: { track: { folderId: string; fileName: string } }) =>
        entry.track.folderId === actualFolderId && entry.track.fileName === keeperName,
      ).track;
      const selected = group.tracks.find((entry: { track: { folderId: string; fileName: string } }) =>
        entry.track.folderId === aliasFolderId && entry.track.fileName === keeperName,
      ).track;
      if (!caseSensitive) {
        bundle.ctx.sqlite.prepare(
          'UPDATE local_music_tracks SET relative_path = ?, file_name = ? WHERE id = ?',
        ).run(selectedName, selectedName, selected.id);
      } else {
        const lowerSelected = group.tracks.find((entry: { track: { folderId: string; fileName: string } }) =>
          entry.track.folderId === aliasFolderId && entry.track.fileName === selectedName,
        ).track;
        selected.id = lowerSelected.id;
        selected.fileSizeBytes = lowerSelected.fileSizeBytes;
        selected.modifiedAtMs = lowerSelected.modifiedAtMs;
      }
      const quarantine = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: {
          keeperTrackIds: [keeper.id],
          items: [{
            trackId: selected.id,
            keeperTrackId: keeper.id,
            expectedFileSizeBytes: selected.fileSizeBytes,
            expectedModifiedAtMs: selected.modifiedAtMs,
            keeperExpectedFileSizeBytes: keeper.fileSizeBytes,
            keeperExpectedModifiedAtMs: keeper.modifiedAtMs,
          }],
        },
      });
      if (caseSensitive) {
        expect(quarantine.statusCode, quarantine.body).toBe(200);
        expect(quarantine.json().items[0].status).toBe('MOVED');
        expect(fs.existsSync(path.join(folderRoot, 'Song.flac'))).toBe(true);
        expect(fs.existsSync(path.join(folderRoot, 'song.flac'))).toBe(false);
      } else {
        expect(quarantine.statusCode).toBe(400);
        expect(fs.existsSync(path.join(folderRoot, keeperName))).toBe(true);
      }
    } finally {
      await bundle.app.close();
    }
  });

  it('protects canonically equivalent APFS names across overlapping folder indexes', async () => {
    const dataDir = tempDir('tunesync-quarantine-unicode-alias-data-');
    const folderRoot = tempDir('tunesync-quarantine-unicode-alias-library-');
    const aliasRoot = path.join(os.tmpdir(), `tunesync-quarantine-unicode-alias-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const quarantineRoot = tempDir('tunesync-quarantine-unicode-alias-target-');
    const composedName = '\u00c9.flac';
    const decomposedName = 'E\u0301.flac';
    fs.writeFileSync(path.join(folderRoot, composedName), buildFlac('Signal'));
    let resolvesAsSameEntry = false;
    try {
      const composed = fs.statSync(path.join(folderRoot, composedName), { bigint: true });
      const decomposed = fs.statSync(path.join(folderRoot, decomposedName), { bigint: true });
      resolvesAsSameEntry = composed.dev === decomposed.dev && composed.ino === decomposed.ino;
    } catch {
      // Normalization-sensitive filesystems do not resolve the alternate spelling.
    }
    if (!resolvesAsSameEntry) return;

    fs.symlinkSync(folderRoot, aliasRoot, 'dir');
    tempDirs.push(aliasRoot);
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const actualFolder = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Actual', folderPath: folderRoot },
      });
      const aliasFolder = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Alias', folderPath: aliasRoot },
      });
      const actualFolderId = actualFolder.json().folder.id as string;
      const aliasFolderId = aliasFolder.json().folder.id as string;
      await bundle.app.inject({
        method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: quarantineRoot },
      });
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds: [actualFolderId, aliasFolderId], keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      const group = scan.json().exactGroups[0];
      const keeper = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === actualFolderId).track;
      const selected = group.tracks.find((entry: { track: { folderId: string } }) => entry.track.folderId === aliasFolderId).track;
      bundle.ctx.sqlite.prepare(
        'UPDATE local_music_tracks SET relative_path = ?, file_name = ? WHERE id = ?',
      ).run(decomposedName, decomposedName, selected.id);
      const quarantine = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: {
          keeperTrackIds: [keeper.id],
          items: [{
            trackId: selected.id,
            keeperTrackId: keeper.id,
            expectedFileSizeBytes: selected.fileSizeBytes,
            expectedModifiedAtMs: selected.modifiedAtMs,
            keeperExpectedFileSizeBytes: keeper.fileSizeBytes,
            keeperExpectedModifiedAtMs: keeper.modifiedAtMs,
          }],
        },
      });
      expect(quarantine.statusCode).toBe(400);
      expect(fs.existsSync(path.join(folderRoot, composedName))).toBe(true);
      const history = await bundle.app.inject({ method: 'GET', url: '/api/local-folders/operations' });
      expect(history.json().batches).toHaveLength(0);
    } finally {
      await bundle.app.close();
    }
  });

  it('rejects a selected item found in the full keeper set even when it is not an item keeper', async () => {
    const fixture = await createQuarantineFixture();
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: {
          ...fixture.payload,
          keeperTrackIds: [fixture.keeperTrack.id, fixture.duplicateTrack.id],
        },
      });
      expect(response.statusCode).toBe(400);
      expect(fs.existsSync(fixture.duplicatePath)).toBe(true);
      const history = await fixture.bundle.app.inject({ method: 'GET', url: '/api/local-folders/operations' });
      expect(history.json().batches).toHaveLength(0);
    } finally {
      await fixture.bundle.app.close();
    }
  });

  it('keeps health requests responsive and rejects overlapping mutations for one batch', async () => {
    const duplicatePaths = Array.from({ length: 80 }, (_, index) => `tracks/track-${String(index).padStart(3, '0')}.flac`);
    const fixture = await createMultipleDuplicateFixture({ duplicatePaths });
    try {
      let quarantineFinished = false;
      const quarantinePromise = fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: fixture.payloadFor(fixture.duplicates),
      }).then((response) => {
        quarantineFinished = true;
        return response;
      });
      await yieldImmediate();
      const health = await fixture.bundle.app.inject({ method: 'GET', url: '/api/health' });
      expect(health.statusCode).toBe(200);
      expect(quarantineFinished).toBe(false);
      const quarantine = await quarantinePromise;
      expect(quarantine.statusCode, quarantine.body).toBe(200);
      const batchId = quarantine.json().batch.id as string;

      let restoreFinished = false;
      const restorePromise = fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${batchId}/restore`, payload: {},
      }).then((response) => {
        restoreFinished = true;
        return response;
      });
      await yieldImmediate();
      const overlappingRestore = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${batchId}/restore`, payload: {},
      });
      expect(overlappingRestore.statusCode).toBe(409);
      expect(restoreFinished).toBe(false);
      const restore = await restorePromise;
      expect(restore.statusCode, restore.body).toBe(200);

      const scan = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: {
          folderIds: [fixture.keeperFolderId, fixture.duplicateFolderId],
          keepStrategy: 'FOLDER_PRIORITY',
          refreshBeforeScan: false,
        },
      });
      const group = scan.json().exactGroups[0];
      const keeper = group.tracks.find((entry: { track: { id: string } }) => entry.track.id === group.keeperTrackId).track;
      const duplicateTracks = group.tracks
        .filter((entry: { track: { folderId: string } }) => entry.track.folderId === fixture.duplicateFolderId)
        .map((entry: { track: { id: string; fileSizeBytes: number; modifiedAtMs: number } }) => entry.track);
      const secondQuarantine = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine',
        payload: {
          keeperTrackIds: [keeper.id],
          items: duplicateTracks.map((track: { id: string; fileSizeBytes: number; modifiedAtMs: number }) => ({
            trackId: track.id,
            keeperTrackId: keeper.id,
            expectedFileSizeBytes: track.fileSizeBytes,
            expectedModifiedAtMs: track.modifiedAtMs,
            keeperExpectedFileSizeBytes: keeper.fileSizeBytes,
            keeperExpectedModifiedAtMs: keeper.modifiedAtMs,
          })),
        },
      });
      expect(secondQuarantine.statusCode, secondQuarantine.body).toBe(200);
      const secondBatchId = secondQuarantine.json().batch.id as string;
      let purgeFinished = false;
      const purgePromise = fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${secondBatchId}/purge`,
        payload: { confirm: true },
      }).then((response) => {
        purgeFinished = true;
        return response;
      });
      await yieldImmediate();
      const overlappingPurge = await fixture.bundle.app.inject({
        method: 'POST', url: `/api/local-folders/operations/${secondBatchId}/purge`,
        payload: { confirm: true },
      });
      expect(overlappingPurge.statusCode).toBe(409);
      expect(purgeFinished).toBe(false);
      const purge = await purgePromise;
      expect(purge.statusCode, purge.body).toBe(200);
    } finally {
      await fixture.bundle.app.close();
    }
  });
});
