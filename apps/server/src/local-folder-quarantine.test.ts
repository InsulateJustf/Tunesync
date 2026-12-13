import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from './app.js';
import type { LocalFileSystemAdapter } from './core/local-file-ops.js';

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
    try {
      const response = await fixture.bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/quarantine', payload: fixture.payload,
      });
      expect(response.statusCode, response.body).toBe(200);
      const item = response.json().items[0];
      expect(item.status).toBe('SKIPPED');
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
    const realStatSync = fs.statSync;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      statSync: (targetPath) => {
      const stats = realStatSync(targetPath);
      if (path.resolve(String(targetPath)) !== path.resolve(fs.realpathSync(quarantineRoot))) return stats;
        return new Proxy(stats, {
          get(target, property, receiver) {
            if (property === 'dev') return target.dev + 1;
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
});
