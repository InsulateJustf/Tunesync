import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from './app.js';

function buildFlac(tags: Record<string, string>, durationSeconds = 180): Buffer {
  const streamInfo = Buffer.alloc(34);
  const sampleRate = 44_100;
  const samples = sampleRate * durationSeconds;
  streamInfo[10] = (sampleRate >> 12) & 0xff;
  streamInfo[11] = (sampleRate >> 4) & 0xff;
  streamInfo[12] = (sampleRate & 0x0f) << 4;
  streamInfo[13] = Math.floor(samples / 0x100000000) & 0x0f;
  streamInfo.writeUInt32BE(samples >>> 0, 14);
  const entries = Object.entries(tags).map(([key, value]) => Buffer.from(`${key}=${value}`));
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

function encodeSynchsafe(size: number): Buffer {
  return Buffer.from([
    (size >> 21) & 0x7f,
    (size >> 14) & 0x7f,
    (size >> 7) & 0x7f,
    size & 0x7f,
  ]);
}

function buildMp3(tags: Record<string, string>): Buffer {
  const frames: Buffer[] = [];
  for (const [frameId, value] of Object.entries(tags)) {
    const payload = Buffer.concat([Buffer.from([3]), Buffer.from(value)]);
    frames.push(
      Buffer.concat([
        Buffer.from(frameId),
        encodeSynchsafe(payload.length),
        Buffer.from([0, 0]),
        payload,
      ]),
    );
  }
  const body = Buffer.concat(frames);
  return Buffer.concat([
    Buffer.from('ID3'),
    Buffer.from([4, 0, 0]),
    encodeSynchsafe(body.length),
    body,
    Buffer.alloc(64),
  ]);
}
const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const result = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(result);
  return result;
}

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('local folder dedup scan', () => {
  it('finds Exact Duplicate tracks across folders and keeps the highest-priority folder', async () => {
    const dataDir = tempDir('tunesync-dedup-data-');
    const firstRoot = tempDir('tunesync-dedup-first-');
    const secondRoot = tempDir('tunesync-dedup-second-');
    const track = buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar', ALBUM: 'Night Drive' });
    fs.writeFileSync(path.join(firstRoot, 'signal.flac'), track);
    fs.linkSync(path.join(firstRoot, 'signal.flac'), path.join(firstRoot, 'signal-hardlink.flac'));
    fs.writeFileSync(path.join(secondRoot, 'signal.flac'), track);
    fs.linkSync(path.join(secondRoot, 'signal.flac'), path.join(secondRoot, 'signal-hardlink.flac'));
    fs.writeFileSync(
      path.join(firstRoot, 'unique.flac'),
      buildFlac({ TITLE: 'A unique song with a much longer title', ARTIST: 'Northstar' }),
    );
    const bundle = await buildServer({ dataDir, enableScheduler: false });

    try {
      const first = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders',
        payload: { name: 'Primary', folderPath: firstRoot },
      });
      const second = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders',
        payload: { name: 'Archive', folderPath: secondRoot },
      });
      const firstFolderId = first.json().folder.id as string;
      const secondFolderId = second.json().folder.id as string;

      const scan = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/dedup/scan',
        payload: {
          folderIds: [firstFolderId, secondFolderId],
          keepStrategy: 'FOLDER_PRIORITY',
          refreshBeforeScan: false,
        },
      });

      expect(scan.statusCode, scan.body).toBe(200);
      const result = scan.json();
      expect(result.exactGroups).toHaveLength(1);
      expect(result.exactGroups[0]).toMatchObject({ scope: 'CROSS_FOLDER' });
      expect(result.exactGroups[0].keeperTrack.folderId).toBe(firstFolderId);
      expect(result.exactGroups[0].tracks.map((item: { track: { folderId: string }; defaultSelectedForQuarantine: boolean }) => ({
        folderId: item.track.folderId,
        selected: item.defaultSelectedForQuarantine,
      }))).toEqual([
        { folderId: firstFolderId, selected: false },
        { folderId: firstFolderId, selected: false },
        { folderId: secondFolderId, selected: true },
        { folderId: secondFolderId, selected: true },
      ]);
      expect(result.exactGroups[0].tracks.filter((item: { isHardlink: boolean }) => item.isHardlink)).toHaveLength(1);
      expect(result.exactGroups[0].exactReclaimableBytes).toBe(track.length);
      expect(result.exactGroups[0].tracks.every((item: { track: { contentSha256: string | null } }) => item.track.contentSha256 === crypto.createHash('sha256').update(track).digest('hex'))).toBe(true);
      const indexed = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${firstFolderId}/tracks` });
      expect(indexed.json().tracks.find((item: { fileName: string }) => item.fileName === 'signal.flac').contentSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(indexed.json().tracks.find((item: { fileName: string }) => item.fileName === 'unique.flac').contentSha256).toBeNull();
      expect(result.exactReclaimableBytes).toBe(track.length);
      expect(result.fuzzyGroups).toEqual([]);
    } finally {
      await bundle.app.close();
    }
  });

  it('reuses a current-schema digest without reading a now-unreadable file', async (context) => {
    if (process.getuid?.() === 0) context.skip('root can read files regardless of mode bits');
    const dataDir = tempDir('tunesync-dedup-cache-data-');
    const musicRoot = tempDir('tunesync-dedup-cache-music-');
    const firstPath = path.join(musicRoot, 'first.flac');
    const content = buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' });
    fs.writeFileSync(firstPath, content);
    fs.writeFileSync(path.join(musicRoot, 'second.flac'), content);
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    const originalMode = fs.statSync(firstPath).mode & 0o777;
    try {
      const created = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Cached digest', folderPath: musicRoot },
      });
      const payload = {
        folderIds: [created.json().folder.id as string],
        keepStrategy: 'QUALITY_FIRST',
        refreshBeforeScan: false,
      };
      const firstScan = await bundle.app.inject({ method: 'POST', url: '/api/local-folders/dedup/scan', payload });
      expect(firstScan.statusCode, firstScan.body).toBe(200);
      expect(firstScan.json().exactGroups).toHaveLength(1);
      fs.chmodSync(firstPath, 0);
      let fileRemainsReadable = true;
      try {
        fs.accessSync(firstPath, fs.constants.R_OK);
      } catch {
        fileRemainsReadable = false;
      }
      if (fileRemainsReadable) context.skip('filesystem permissions do not deny owner reads');
      const cachedScan = await bundle.app.inject({ method: 'POST', url: '/api/local-folders/dedup/scan', payload });
      expect(cachedScan.statusCode, cachedScan.body).toBe(200);
      expect(cachedScan.json().exactGroups).toHaveLength(1);
    } finally {
      fs.chmodSync(firstPath, originalMode);
      await bundle.app.close();
    }
  });

  it('accepts more than one thousand selected folders through the HTTP endpoint', async () => {
    const dataDir = tempDir('tunesync-dedup-many-folders-data-');
    const root = tempDir('tunesync-dedup-many-folders-music-');
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const insertFolder = bundle.ctx.sqlite.prepare(
        `INSERT INTO local_music_folders (id, name, folder_path, priority_order, created_at) VALUES (?, ?, ?, ?, ?)`,
      );
      const folderIds = Array.from({ length: 1001 }, (_, index) => `dedup-folder-${index}`);
      bundle.ctx.sqlite.transaction(() => {
        folderIds.forEach((id, index) => insertFolder.run(id, `Folder ${index}`, root, index, Date.now()));
      })();
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().folders).toHaveLength(1001);
    } finally {
      await bundle.app.close();
    }
  });

  it('recognizes symlinked folder aliases as one physical entry', async () => {
    const dataDir = tempDir('tunesync-dedup-alias-data-');
    const primaryRoot = tempDir('tunesync-dedup-alias-primary-');
    const realRoot = tempDir('tunesync-dedup-alias-real-');
    const aliasRoot = path.join(os.tmpdir(), `tunesync-dedup-alias-link-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const outsideRoot = tempDir('tunesync-dedup-alias-outside-');
    const content = buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' });
    const realFile = path.join(realRoot, 'signal.flac');
    fs.writeFileSync(path.join(primaryRoot, 'keeper.flac'), content);
    fs.writeFileSync(realFile, content);
    fs.symlinkSync(realRoot, aliasRoot, 'dir');
    fs.linkSync(realFile, path.join(outsideRoot, 'outside.flac'));
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds: string[] = [];
      for (const [name, folderPath] of [['Primary', primaryRoot], ['Real', realRoot], ['Alias', aliasRoot]]) {
        const created = await bundle.app.inject({ method: 'POST', url: '/api/local-folders', payload: { name, folderPath } });
        expect(created.statusCode, created.body).toBe(201);
        folderIds.push(created.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      const group = scan.json().exactGroups[0];
      const aliasEntries = group.tracks.filter((entry: { track: { folderId: string } }) => entry.track.folderId !== folderIds[0]);
      expect(aliasEntries).toHaveLength(2);
      expect(new Set(aliasEntries.map((entry: { entryKey: string }) => entry.entryKey)).size).toBe(1);
      expect(scan.json().exactReclaimableBytes).toBe(0);
      expect(group.tracks.filter((entry: { defaultSelectedForQuarantine: boolean }) => entry.defaultSelectedForQuarantine))
        .toHaveLength(0);
    } finally {
      await bundle.app.close();
      fs.rmSync(aliasRoot, { force: true });
    }
  });

  it('counts an overlapping parent and child path as one selected directory entry', async () => {
    const dataDir = tempDir('tunesync-dedup-parent-child-data-');
    const primaryRoot = tempDir('tunesync-dedup-parent-child-primary-');
    const parentRoot = tempDir('tunesync-dedup-parent-child-parent-');
    const childRoot = path.join(parentRoot, 'Album');
    fs.mkdirSync(childRoot);
    const content = buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' });
    fs.writeFileSync(path.join(primaryRoot, 'keeper.flac'), content);
    fs.writeFileSync(path.join(childRoot, 'signal.flac'), content);
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds: string[] = [];
      for (const [name, folderPath] of [['Primary', primaryRoot], ['Parent', parentRoot], ['Child', childRoot]]) {
        const created = await bundle.app.inject({ method: 'POST', url: '/api/local-folders', payload: { name, folderPath } });
        expect(created.statusCode, created.body).toBe(201);
        folderIds.push(created.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().exactReclaimableBytes).toBe(content.length);
      const aliases = scan.json().exactGroups[0].tracks.filter((entry: { track: { folderId: string } }) => entry.track.folderId !== folderIds[0]);
      expect(new Set(aliases.map((entry: { entryKey: string }) => entry.entryKey)).size).toBe(1);
      expect(aliases.filter((entry: { defaultSelectedForQuarantine: boolean }) => entry.defaultSelectedForQuarantine)).toHaveLength(1);
    } finally {
      await bundle.app.close();
    }
  });

  it('does not count bytes for an unselected hardlink outside the selected folder', async () => {
    const dataDir = tempDir('tunesync-dedup-external-link-data-');
    const musicRoot = tempDir('tunesync-dedup-external-link-music-');
    const outsideRoot = tempDir('tunesync-dedup-external-link-outside-');
    const content = buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' });
    fs.writeFileSync(path.join(musicRoot, 'a-keeper.flac'), content);
    fs.writeFileSync(path.join(musicRoot, 'b-copy.flac'), content);
    fs.linkSync(path.join(musicRoot, 'b-copy.flac'), path.join(outsideRoot, 'outside.flac'));
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const created = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Music', folderPath: musicRoot },
      });
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds: [created.json().folder.id], keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().exactGroups, JSON.stringify(scan.json().warnings)).toHaveLength(1);
      expect(scan.json().exactGroups[0].tracks.find((entry: { track: { fileName: string } }) => entry.track.fileName === 'b-copy.flac'))
        .toMatchObject({ linkCount: 2, defaultSelectedForQuarantine: false });
      expect(scan.json().exactReclaimableBytes).toBe(0);
    } finally {
      await bundle.app.close();
    }
  });

  it('indexes numeral variants and titles with multiple inserted characters', async () => {
    const dataDir = tempDir('tunesync-dedup-candidates-data-');
    const roots = [
      tempDir('tunesync-dedup-candidates-one-'),
      tempDir('tunesync-dedup-candidates-two-'),
      tempDir('tunesync-dedup-candidates-three-'),
      tempDir('tunesync-dedup-candidates-four-'),
    ];
    const longTitle = 'A long and winding road can bring us together';
    fs.writeFileSync(path.join(roots[0]!, 'seventeen.flac'), buildFlac({ TITLE: '17岁', ARTIST: 'Northstar' }));
    fs.writeFileSync(path.join(roots[1]!, 'seventeen-cn.flac'), buildFlac({ TITLE: '十七岁', ARTIST: 'Northstar' }));
    fs.writeFileSync(path.join(roots[2]!, 'road.flac'), buildFlac({ TITLE: longTitle, ARTIST: 'Northstar' }));
    fs.writeFileSync(path.join(roots[3]!, 'road-extended.flac'), buildFlac({ TITLE: `${longTitle} now`, ARTIST: 'Northstar' }));
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds: string[] = [];
      for (let index = 0; index < roots.length; index += 1) {
        const created = await bundle.app.inject({
          method: 'POST', url: '/api/local-folders', payload: { name: `Numeral ${index}`, folderPath: roots[index] },
        });
        folderIds.push(created.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().fuzzyGroups).toHaveLength(2);
      expect(scan.json().fuzzyGroups.map((group: { tracks: unknown[] }) => group.tracks.length).sort()).toEqual([2, 2]);
    } finally {
      await bundle.app.close();
    }
  });

  it('uses one eligible member when an exact group keeper has a placeholder title', async () => {
    const dataDir = tempDir('tunesync-dedup-representative-data-');
    const placeholderRoot = tempDir('tunesync-dedup-representative-placeholder-');
    const meaningfulRoot = tempDir('tunesync-dedup-representative-meaningful-');
    const taggedRoot = tempDir('tunesync-dedup-representative-tagged-');
    const albumPaths = [
      path.join(placeholderRoot, 'Northstar', 'Album'),
      path.join(meaningfulRoot, 'Northstar', 'Album'),
      path.join(taggedRoot, 'Northstar', 'Album'),
    ];
    for (const albumPath of albumPaths) fs.mkdirSync(albumPath, { recursive: true });
    const untagged = buildFlac({});
    fs.writeFileSync(path.join(albumPaths[0]!, 'Track 01.flac'), untagged);
    fs.writeFileSync(path.join(albumPaths[1]!, 'Northstar - Signal.flac'), untagged);
    fs.writeFileSync(path.join(albumPaths[2]!, 'Signal.mp3'), buildMp3({ TIT2: 'Signal', TPE1: 'Northstar' }));
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds: string[] = [];
      for (let index = 0; index < albumPaths.length; index += 1) {
        const created = await bundle.app.inject({
          method: 'POST', url: '/api/local-folders', payload: { name: `Representative ${index}`, folderPath: path.dirname(path.dirname(albumPaths[index]!)) },
        });
        folderIds.push(created.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().exactGroups).toHaveLength(1);
      expect(scan.json().exactGroups[0].keeperTrack.fileName).toBe('Track 01.flac');
      expect(scan.json().fuzzyGroups).toHaveLength(1);
      expect(scan.json().fuzzyGroups[0].tracks.map((entry: { track: { fileName: string } }) => entry.track.fileName).sort())
        .toEqual(['Northstar - Signal.flac', 'Signal.mp3']);
    } finally {
      await bundle.app.close();
    }
  });

  it('recalculates a legacy digest after a same-size fractional-mtime edit', async () => {
    const dataDir = tempDir('tunesync-dedup-stale-legacy-digest-data-');
    const musicRoot = tempDir('tunesync-dedup-stale-legacy-digest-music-');
    const firstPath = path.join(musicRoot, 'first.flac');
    const secondPath = path.join(musicRoot, 'second.flac');
    const content = buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' });
    fs.writeFileSync(firstPath, content);
    fs.writeFileSync(secondPath, content);
    const initialMtime = Math.floor(Date.now()) + 0.125;
    for (const filePath of [firstPath, secondPath]) fs.utimesSync(filePath, initialMtime / 1000, initialMtime / 1000);
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const created = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Legacy digest', folderPath: musicRoot },
      });
      const folderId = created.json().folder.id as string;
      const payload = { folderIds: [folderId], keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false };
      const firstScan = await bundle.app.inject({ method: 'POST', url: '/api/local-folders/dedup/scan', payload });
      expect(firstScan.statusCode, firstScan.body).toBe(200);
      expect(firstScan.json().exactGroups).toHaveLength(1);
      const before = fs.statSync(firstPath);
      bundle.ctx.sqlite.prepare(
        `UPDATE local_music_tracks SET tag_schema_version = 0, modified_at_ms = ? WHERE folder_id = ? AND file_name = ?`,
      ).run(Math.round(before.mtimeMs), folderId, 'first.flac');
      const changedContent = Buffer.from(content);
      changedContent[changedContent.length - 1] = changedContent[changedContent.length - 1]! ^ 1;
      fs.writeFileSync(firstPath, changedContent);
      const afterTargetMs = Math.floor(before.mtimeMs) + 0.375;
      fs.utimesSync(firstPath, before.atime, afterTargetMs / 1000);
      const after = fs.statSync(firstPath);
      expect(after.size).toBe(before.size);
      expect(Math.round(after.mtimeMs)).toBe(Math.round(before.mtimeMs));
      expect(after.mtimeMs).not.toBe(before.mtimeMs);
      const secondScan = await bundle.app.inject({ method: 'POST', url: '/api/local-folders/dedup/scan', payload });
      expect(secondScan.statusCode, secondScan.body).toBe(200);
      expect(secondScan.json().exactGroups).toEqual([]);
    } finally {
      await bundle.app.close();
    }
  });

  it('accepts rounded timestamps only for legacy tag schema rows', async () => {
    const dataDir = tempDir('tunesync-dedup-legacy-mtime-data-');
    const musicRoot = tempDir('tunesync-dedup-legacy-mtime-music-');
    const content = buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' });
    const legacyPath = path.join(musicRoot, 'a.flac');
    const currentPath = path.join(musicRoot, 'b.flac');
    fs.writeFileSync(legacyPath, content);
    fs.writeFileSync(currentPath, content);
    fs.writeFileSync(path.join(musicRoot, 'c.flac'), content);
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const created = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders', payload: { name: 'Legacy', folderPath: musicRoot },
      });
      const folderId = created.json().folder.id as string;
      const before = fs.statSync(legacyPath);
      const currentBefore = fs.statSync(currentPath);
      const fractionalMtime = (Math.round(currentBefore.mtimeMs) + 0.375) / 1000;
      fs.utimesSync(legacyPath, before.atime, fractionalMtime);
      fs.utimesSync(currentPath, currentBefore.atime, fractionalMtime);
      const current = fs.statSync(legacyPath);
      expect(current.mtimeMs).not.toBe(before.mtimeMs);
      bundle.ctx.sqlite.prepare(
        `UPDATE local_music_tracks SET tag_schema_version = 0, modified_at_ms = ? WHERE folder_id = ? AND file_name = ?`,
      ).run(Math.round(current.mtimeMs), folderId, 'a.flac');
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds: [folderId], keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().exactGroups).toHaveLength(1);
      expect(scan.json().exactGroups[0].tracks.map((entry: { track: { fileName: string } }) => entry.track.fileName).sort())
        .toEqual(['a.flac', 'c.flac']);
    } finally {
      await bundle.app.close();
    }
  });

  it('marks same-folder copies as intra-folder and ignores zero-byte hash candidates', async () => {
    const dataDir = tempDir('tunesync-dedup-intra-data-');
    const musicRoot = tempDir('tunesync-dedup-intra-music-');
    const content = buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' });
    fs.writeFileSync(path.join(musicRoot, 'signal-a.flac'), content);
    fs.writeFileSync(path.join(musicRoot, 'signal-b.flac'), content);
    fs.writeFileSync(path.join(musicRoot, 'empty-a.flac'), Buffer.alloc(0));
    fs.writeFileSync(path.join(musicRoot, 'empty-b.flac'), Buffer.alloc(0));
    const bundle = await buildServer({ dataDir, enableScheduler: false });

    try {
      const added = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders',
        payload: { name: 'Single Library', folderPath: musicRoot },
      });
      const folderId = added.json().folder.id as string;
      const scan = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/dedup/scan',
        payload: { folderIds: [folderId], keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().exactGroups).toHaveLength(1);
      expect(scan.json().exactGroups[0]).toMatchObject({ scope: 'INTRA_FOLDER' });
      expect(scan.json().exactGroups[0].tracks).toHaveLength(2);
      expect(scan.json().exactReclaimableBytes).toBe(content.length);
    } finally {
      await bundle.app.close();
    }
  });

  it('omits indexed tracks whose files disappeared or changed after the last scan', async () => {
    const dataDir = tempDir('tunesync-dedup-stale-data-');
    const roots = [
      tempDir('tunesync-dedup-stale-one-'),
      tempDir('tunesync-dedup-stale-two-'),
      tempDir('tunesync-dedup-stale-three-'),
    ];
    const content = buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' });
    const changedContent = buildFlac({ TITLE: 'S1gnal', ARTIST: 'Northstar' });
    for (const root of roots) fs.writeFileSync(path.join(root, 'signal.flac'), content);
    const bundle = await buildServer({ dataDir, enableScheduler: false });

    try {
      const folderIds: string[] = [];
      for (let index = 0; index < roots.length; index += 1) {
        const added = await bundle.app.inject({
          method: 'POST',
          url: '/api/local-folders',
          payload: { name: `Folder ${index}`, folderPath: roots[index] },
        });
        folderIds.push(added.json().folder.id as string);
      }
      fs.unlinkSync(path.join(roots[1]!, 'signal.flac'));
      const changedPath = path.join(roots[2]!, 'signal.flac');
      fs.writeFileSync(changedPath, changedContent);
      const changedAt = new Date(Date.now() + 5000);
      fs.utimesSync(changedPath, changedAt, changedAt);
      const scan = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().exactGroups).toEqual([]);
      expect(scan.json().fuzzyGroups).toEqual([]);
      expect(scan.json().warnings).toHaveLength(1);
      expect(scan.json().warnings[0]).toContain('2 indexed track(s)');
    } finally {
      await bundle.app.close();
    }
  });

  it('groups format variants by version bucket even when ISRC values are reused across versions', async () => {
    const dataDir = tempDir('tunesync-dedup-fuzzy-data-');
    const roots = [
      tempDir('tunesync-dedup-main-flac-'),
      tempDir('tunesync-dedup-main-mp3-'),
      tempDir('tunesync-dedup-live-flac-'),
      tempDir('tunesync-dedup-live-mp3-'),
      tempDir('tunesync-dedup-remix-flac-'),
      tempDir('tunesync-dedup-remix-mp3-'),
      tempDir('tunesync-dedup-instrumental-flac-'),
      tempDir('tunesync-dedup-instrumental-mp3-'),
      tempDir('tunesync-dedup-acoustic-flac-'),
      tempDir('tunesync-dedup-acoustic-mp3-'),
      tempDir('tunesync-dedup-main-exact-copy-'),
    ];
    const sharedIsrc = 'USABC1234567';
    const mainTags = { TITLE: 'Signal', ARTIST: 'Northstar', ALBUM: 'Night Drive', ISRC: sharedIsrc };
    const liveTags = { TITLE: 'Signal Live', ARTIST: 'Northstar', ALBUM: 'Night Drive', ISRC: sharedIsrc };
    const remixTags = { TITLE: 'Signal (Remix)', ARTIST: 'Northstar', ALBUM: 'Night Drive', ISRC: sharedIsrc };
    const instrumentalTags = { TITLE: 'Signal (Instrumental)', ARTIST: 'Northstar', ALBUM: 'Night Drive', ISRC: sharedIsrc };
    const acousticTags = { TITLE: 'Signal (Acoustic)', ARTIST: 'Northstar', ALBUM: 'Night Drive', ISRC: sharedIsrc };
    const files = [
      buildFlac(mainTags),
      buildMp3({ TIT2: 'An Entirely Different Song Name', TPE1: mainTags.ARTIST, TALB: mainTags.ALBUM, TSRC: sharedIsrc }),
      buildFlac(liveTags),
      buildMp3({ TIT2: liveTags.TITLE, TPE1: liveTags.ARTIST, TALB: liveTags.ALBUM, TSRC: sharedIsrc }),
      buildFlac(remixTags),
      buildMp3({ TIT2: remixTags.TITLE, TPE1: remixTags.ARTIST, TALB: remixTags.ALBUM, TSRC: sharedIsrc }),
      buildFlac(instrumentalTags),
      buildMp3({ TIT2: instrumentalTags.TITLE, TPE1: instrumentalTags.ARTIST, TALB: instrumentalTags.ALBUM, TSRC: sharedIsrc }),
      buildFlac(acousticTags),
      buildMp3({ TIT2: acousticTags.TITLE, TPE1: acousticTags.ARTIST, TALB: acousticTags.ALBUM, TSRC: sharedIsrc }),
      buildFlac(mainTags),
    ];
    const bundle = await buildServer({ dataDir, enableScheduler: false });

    try {
      const folderIds: string[] = [];
      for (let index = 0; index < roots.length; index += 1) {
        fs.writeFileSync(path.join(roots[index]!, `track-${index}.${index % 2 === 0 ? 'flac' : 'mp3'}`), files[index]!);
      }
      for (const index of [1, 0, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
        const added = await bundle.app.inject({
          method: 'POST',
          url: '/api/local-folders',
          payload: { name: `Folder ${index}`, folderPath: roots[index] },
        });
        folderIds.push(added.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      const result = scan.json();
      expect(result.exactGroups).toHaveLength(1);
      expect(result.fuzzyGroups.map((group: { versionBucket: string }) => group.versionBucket).sort()).toEqual([
        'ACOUSTIC', 'INSTRUMENTAL', 'LIVE', 'MAIN', 'REMIX',
      ]);
      expect(result.fuzzyGroups.find((group: { versionBucket: string }) => group.versionBucket === 'MAIN').tracks).toHaveLength(2);
      expect(result.fuzzyGroups.find((group: { versionBucket: string }) => group.versionBucket === 'MAIN').keeperTrack.format).toBe('FLAC');
      for (const versionBucket of ['LIVE', 'REMIX', 'INSTRUMENTAL', 'ACOUSTIC']) {
        expect(result.fuzzyGroups.find((group: { versionBucket: string }) => group.versionBucket === versionBucket).tracks).toHaveLength(2);
      }
      const priorityScan = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'FOLDER_PRIORITY', refreshBeforeScan: false },
      });
      expect(priorityScan.statusCode, priorityScan.body).toBe(200);
      expect(priorityScan.json().fuzzyGroups.find((group: { versionBucket: string }) => group.versionBucket === 'MAIN').keeperTrack.format).toBe('MP3');
    } finally {
      await bundle.app.close();
    }
  });

  it('matches format variants by normalized title and artist when ISRC is absent', async () => {
    const dataDir = tempDir('tunesync-dedup-title-data-');
    const flacRoot = tempDir('tunesync-dedup-title-flac-');
    const mp3Root = tempDir('tunesync-dedup-title-mp3-');
    fs.writeFileSync(
      path.join(flacRoot, 'signal.flac'),
      buildFlac({ TITLE: 'Complication', ARTIST: 'Northstar', ALBUM: 'Night Drive' }),
    );
    fs.writeFileSync(
      path.join(mp3Root, 'signal.mp3'),
      buildMp3({ TIT2: 'Complications', TPE1: 'Northstar', TALB: 'Night Drive' }),
    );
    const bundle = await buildServer({ dataDir, enableScheduler: false });

    try {
      const folderIds: string[] = [];
      for (const [name, folderPath] of [['Lossless', flacRoot], ['Portable', mp3Root]]) {
        const added = await bundle.app.inject({
          method: 'POST',
          url: '/api/local-folders',
          payload: { name, folderPath },
        });
        folderIds.push(added.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      const result = scan.json();
      expect(result.fuzzyGroups).toHaveLength(1);
      expect(result.fuzzyGroups[0]).toMatchObject({ versionBucket: 'MAIN', scope: 'CROSS_FOLDER' });
      expect(result.fuzzyGroups[0].tracks).toHaveLength(2);
      expect(result.fuzzyGroups[0].keeperTrack.format).toBe('FLAC');
    } finally {
      await bundle.app.close();
    }
  });

  it('keeps a compressed same-title identity when it contains multiple file formats', async () => {
    const dataDir = tempDir('tunesync-dedup-compressed-identity-data-');
    const flacRoot = tempDir('tunesync-dedup-compressed-identity-flac-');
    const mp3Root = tempDir('tunesync-dedup-compressed-identity-mp3-');
    fs.writeFileSync(path.join(flacRoot, 'signal.flac'),
      buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' }, 180));
    fs.writeFileSync(path.join(mp3Root, 'signal.mp3'),
      buildMp3({ TIT2: 'Signal', TPE1: 'Northstar', TLEN: '180000' }));
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds: string[] = [];
      for (const [name, folderPath] of [['Lossless', flacRoot], ['Portable', mp3Root]]) {
        const created = await bundle.app.inject({
          method: 'POST', url: '/api/local-folders', payload: { name, folderPath },
        });
        folderIds.push(created.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().fuzzyGroups).toHaveLength(1);
      expect(scan.json().fuzzyGroups[0].versionBucket).toBe('MAIN');
      expect(scan.json().fuzzyGroups[0].tracks).toHaveLength(2);
    } finally {
      await bundle.app.close();
    }
  });

  it('keeps three bilingual variants from joining when Chinese and English titles disagree', async () => {
    const dataDir = tempDir('tunesync-dedup-bilingual-complete-data-');
    const roots = [
      tempDir('tunesync-dedup-bilingual-first-'),
      tempDir('tunesync-dedup-bilingual-second-'),
      tempDir('tunesync-dedup-bilingual-third-'),
    ];
    const titles = ['晴天 (Sunny Day)', '晴天', 'Sunny Day'];
    for (let index = 0; index < roots.length; index += 1) {
      fs.writeFileSync(path.join(roots[index]!, `title-${index}.flac`),
        buildFlac({ TITLE: titles[index]!, ARTIST: 'Northstar' }));
    }
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds: string[] = [];
      for (let index = 0; index < roots.length; index += 1) {
        const created = await bundle.app.inject({
          method: 'POST', url: '/api/local-folders', payload: { name: `Bilingual ${index}`, folderPath: roots[index] },
        });
        folderIds.push(created.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().fuzzyGroups).toHaveLength(1);
      expect(scan.json().fuzzyGroups[0].tracks.map((entry: { track: { title: string } }) => entry.track.title).sort())
        .toEqual(['Sunny Day', '晴天 (Sunny Day)']);
    } finally {
      await bundle.app.close();
    }
  });

  it('keeps a literal Live song separate from its live recording when ISRC is reused', async () => {
    const dataDir = tempDir('tunesync-dedup-live-title-data-');
    const roots = [
      tempDir('tunesync-dedup-live-title-main-one-'),
      tempDir('tunesync-dedup-live-title-main-two-'),
      tempDir('tunesync-dedup-live-title-performance-one-'),
      tempDir('tunesync-dedup-live-title-performance-two-'),
    ];
    const isrc = 'USABC1234568';
    const titles = ['How Do I Live', 'How Do I Live (Remastered)', 'How Do I Live (Live)', 'How Do I Live (Live at Wembley)'];
    for (let index = 0; index < roots.length; index += 1) {
      fs.writeFileSync(path.join(roots[index]!, `track-${index}.flac`),
        buildFlac({ TITLE: titles[index]!, ARTIST: 'Northstar', ISRC: isrc }));
    }
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds: string[] = [];
      for (let index = 0; index < roots.length; index += 1) {
        const created = await bundle.app.inject({
          method: 'POST', url: '/api/local-folders', payload: { name: `Live title ${index}`, folderPath: roots[index] },
        });
        folderIds.push(created.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().fuzzyGroups.map((group: { versionBucket: string; tracks: unknown[] }) => [group.versionBucket, group.tracks.length]).sort())
        .toEqual([['LIVE', 2], ['MAIN', 2]]);
    } finally {
      await bundle.app.close();
    }
  });

  it('does not form a fuzzy group when a transitive member exceeds the duration threshold', async () => {
    const dataDir = tempDir('tunesync-dedup-complete-link-data-');
    const roots = [
      tempDir('tunesync-dedup-complete-link-a-'),
      tempDir('tunesync-dedup-complete-link-b-'),
      tempDir('tunesync-dedup-complete-link-c-'),
    ];
    [180, 190, 200].forEach((seconds, index) => {
      fs.writeFileSync(path.join(roots[index]!, `signal-${seconds}.flac`),
        buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' }, seconds));
    });
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds: string[] = [];
      for (let index = 0; index < roots.length; index += 1) {
        const created = await bundle.app.inject({
          method: 'POST', url: '/api/local-folders', payload: { name: `Duration ${index}`, folderPath: roots[index] },
        });
        folderIds.push(created.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST', url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().fuzzyGroups).toHaveLength(1);
      expect(scan.json().fuzzyGroups[0].tracks).toHaveLength(2);
    } finally {
      await bundle.app.close();
    }
  });

  it('keeps same-title tracks apart when artist similarity or known duration drift is too low', async () => {
    const dataDir = tempDir('tunesync-dedup-threshold-data-');
    const roots = [
      tempDir('tunesync-dedup-threshold-source-'),
      tempDir('tunesync-dedup-threshold-duration-'),
      tempDir('tunesync-dedup-threshold-artist-'),
    ];
    fs.writeFileSync(path.join(roots[0]!, 'signal.flac'), buildFlac({ TITLE: 'Signal', ARTIST: 'Northstar' }));
    fs.writeFileSync(
      path.join(roots[1]!, 'signal.mp3'),
      buildMp3({ TIT2: 'Signal', TPE1: 'Northstar', TLEN: '300000' }),
    );
    fs.writeFileSync(
      path.join(roots[2]!, 'signal.mp3'),
      buildMp3({ TIT2: 'Signal', TPE1: 'Baroque Ensemble', TLEN: '180000' }),
    );
    const bundle = await buildServer({ dataDir, enableScheduler: false });

    try {
      const folderIds: string[] = [];
      for (let index = 0; index < roots.length; index += 1) {
        const added = await bundle.app.inject({
          method: 'POST',
          url: '/api/local-folders',
          payload: { name: `Folder ${index}`, folderPath: roots[index] },
        });
        folderIds.push(added.json().folder.id as string);
      }
      const scan = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().fuzzyGroups).toEqual([]);
    } finally {
      await bundle.app.close();
    }
  });

  it('excludes untagged placeholder titles and unknown artists from fuzzy groups', async () => {
    const dataDir = tempDir('tunesync-dedup-untagged-data-');
    const roots = [
      tempDir('tunesync-dedup-placeholder-flac-'),
      tempDir('tunesync-dedup-placeholder-mp3-'),
      tempDir('tunesync-dedup-unknown-flac-'),
      tempDir('tunesync-dedup-unknown-mp3-'),
    ];
    const isrc = 'USABC1234567';
    fs.mkdirSync(path.join(roots[0]!, 'Artist', 'Album'), { recursive: true });
    fs.mkdirSync(path.join(roots[1]!, 'Artist', 'Album'), { recursive: true });
    fs.writeFileSync(path.join(roots[0]!, 'Artist', 'Album', 'Track 01.flac'), buildFlac({ ALBUM: 'Album', ISRC: isrc }));
    fs.writeFileSync(path.join(roots[1]!, 'Artist', 'Album', 'Track 02.mp3'), buildMp3({ TALB: 'Album', TSRC: isrc }));
    fs.writeFileSync(path.join(roots[2]!, 'Road Song.flac'), buildFlac({ ALBUM: 'Other Album', ISRC: isrc }));
    fs.writeFileSync(path.join(roots[3]!, 'Road Song.mp3'), buildMp3({ TALB: 'Other Album', TSRC: isrc }));
    const bundle = await buildServer({ dataDir, enableScheduler: false });

    try {
      const folderIds: string[] = [];
      for (let index = 0; index < roots.length; index += 1) {
        const added = await bundle.app.inject({
          method: 'POST',
          url: '/api/local-folders',
          payload: { name: `Folder ${index}`, folderPath: roots[index] },
        });
        folderIds.push(added.json().folder.id as string);
      }
      const indexed = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folderIds[0]}/tracks` });
      expect(indexed.json().tracks[0].hasEmbeddedTags).toBe(false);
      const scan = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/dedup/scan',
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: false },
      });
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.json().fuzzyGroups).toEqual([]);
    } finally {
      await bundle.app.close();
    }
  });

  it('polls async scans and aggregates truncated refresh warnings without dropping indexed tracks', async () => {
    const dataDir = tempDir('tunesync-dedup-truncated-data-');
    const roots = [tempDir('tunesync-dedup-truncated-one-'), tempDir('tunesync-dedup-truncated-two-')];
    for (let folderIndex = 0; folderIndex < roots.length; folderIndex += 1) {
      for (let trackIndex = 0; trackIndex < 2; trackIndex += 1) {
        fs.writeFileSync(
          path.join(roots[folderIndex]!, `track-${trackIndex}.flac`),
          buildFlac({ TITLE: `Track ${folderIndex}-${trackIndex}`, ARTIST: 'Northstar' }),
        );
      }
    }
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    const previousLimit = process.env.LOCAL_FOLDER_MAX_SCAN_FILES;

    try {
      const folderIds: string[] = [];
      for (let index = 0; index < roots.length; index += 1) {
        const added = await bundle.app.inject({
          method: 'POST',
          url: '/api/local-folders',
          payload: { name: `Folder ${index}`, folderPath: roots[index] },
        });
        folderIds.push(added.json().folder.id as string);
      }
      process.env.LOCAL_FOLDER_MAX_SCAN_FILES = '1';
      const started = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/dedup/scan',
        headers: { 'x-tunesync-async': '1' },
        payload: { folderIds, keepStrategy: 'QUALITY_FIRST', refreshBeforeScan: true },
      });
      expect(started.statusCode, started.body).toBe(202);
      const jobId = started.json().jobId as string;
      let job: Record<string, unknown> | null = null;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        await yieldImmediate();
        const poll = await bundle.app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
        job = poll.json() as Record<string, unknown>;
        if (job.status !== 'RUNNING') break;
      }
      expect(job?.status).toBe('COMPLETED');
      const result = job?.result as {
        truncated: boolean;
        warnings: string[];
        folders: Array<{ folderId: string; truncated: boolean; maxScanFiles: number | null }>;
      };
      expect(result.truncated).toBe(true);
      expect(result.folders).toEqual([
        { folderId: folderIds[0], folderName: 'Folder 0', truncated: true, maxScanFiles: 1 },
        { folderId: folderIds[1], folderName: 'Folder 1', truncated: true, maxScanFiles: 1 },
      ]);
      expect(result.warnings).toHaveLength(2);
      const foldersAfterRefresh = await bundle.app.inject({ method: 'GET', url: '/api/local-folders' });
      expect(foldersAfterRefresh.json().map((folder: { trackCount: number }) => folder.trackCount)).toEqual([2, 2]);
    } finally {
      if (previousLimit === undefined) delete process.env.LOCAL_FOLDER_MAX_SCAN_FILES;
      else process.env.LOCAL_FOLDER_MAX_SCAN_FILES = previousLimit;
      await bundle.app.close();
    }
  });
});
