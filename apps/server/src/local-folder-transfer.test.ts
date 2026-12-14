import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildServer, type ServerBundle } from './app.js';
import type { LocalFileSystemAdapter } from './core/local-file-ops.js';
import { localFileOpBatches, localFileOpItems, localMusicTracks } from './db/index.js';

const TRANSFER_FALLBACK_WARNING = '文件系统不支持硬链接移动，已降级为重命名；并发创建目标文件时，重命名可能覆盖该文件。';

function encodeSynchsafe(size: number): Buffer {
  return Buffer.from([
    (size >> 21) & 0x7f,
    (size >> 14) & 0x7f,
    (size >> 7) & 0x7f,
    size & 0x7f,
  ]);
}

function buildMp3(tags: Record<string, string>): Buffer {
  const frames = Object.entries(tags).map(([frameId, value]) => {
    const payload = Buffer.concat([Buffer.from([3]), Buffer.from(value)]);
    return Buffer.concat([
      Buffer.from(frameId),
      encodeSynchsafe(payload.length),
      Buffer.from([0, 0]),
      payload,
    ]);
  });
  const body = Buffer.concat(frames);
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0]), encodeSynchsafe(body.length), body, Buffer.alloc(64)]);
}

function buildFlac(tags: Record<string, string>): Buffer {
  const streamInfo = Buffer.alloc(34);
  const sampleRate = 44_100;
  const samples = sampleRate * 180;
  streamInfo[10] = (sampleRate >> 12) & 0xff;
  streamInfo[11] = (sampleRate >> 4) & 0xff;
  streamInfo[12] = (sampleRate & 0x0f) << 4;
  streamInfo[13] = Math.floor(samples / 0x100000000) & 0x0f;
  streamInfo.writeUInt32BE(samples >>> 0, 14);
  const entries = Object.entries(tags).map(([key, value]) => Buffer.from(`${key}=${value}`));
  const vendor = Buffer.from('TunesyncTransferTest');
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

function taggedFlac(title: string): Buffer {
  return buildFlac({ TITLE: title, ARTIST: 'Artist', ALBUMARTIST: 'Artist', ALBUM: 'Album', TRACKNUMBER: '01' });
}

const tempDirs: string[] = [];
const bundles: ServerBundle[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (bundles.length) await bundles.pop()!.app.close();
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function registerFolder(bundle: ServerBundle, folderPath: string): Promise<string> {
  const response = await bundle.app.inject({
    method: 'POST',
    url: '/api/local-folders',
    payload: { name: path.basename(folderPath), folderPath },
  });
  expect(response.statusCode).toBe(201);
  return z.object({ folder: z.object({ id: z.string() }) }).parse(response.json()).folder.id;
}

const PreviewSchema = z.object({
  transferMode: z.enum(['MOVE', 'COPY', 'HARDLINK']),
  items: z.array(z.object({
    trackId: z.string(),
    folderId: z.string(),
    sourcePath: z.string(),
    targetPath: z.string(),
    status: z.enum(['READY', 'CONFLICT', 'SKIPPED_MISSING_TAGS', 'UNCHANGED', 'UNSUPPORTED_HARDLINK']),
    expectedFileSizeBytes: z.number(),
    expectedModifiedAtMs: z.number(),
    reason: z.string().nullable(),
  })),
});
type Preview = z.infer<typeof PreviewSchema>;

const MutationSchema = z.object({
  batch: z.object({ id: z.string(), status: z.string(), transferMode: z.enum(['MOVE', 'COPY', 'HARDLINK']), restoredCount: z.number() }),
  items: z.array(z.object({
    id: z.string(),
    sourcePath: z.string(),
    targetPath: z.string(),
    status: z.string(),
    restoreAvailable: z.boolean(),
    errorMessage: z.string().nullable(),
    sidecars: z.array(z.object({ sourcePath: z.string(), targetPath: z.string(), status: z.string() })),
  })),
});
type Mutation = z.infer<typeof MutationSchema>;

async function previewConsolidate(
  bundle: ServerBundle,
  folderId: string,
  targetRootPath: string,
  transferMode: 'MOVE' | 'COPY' | 'HARDLINK',
  includeSidecars = true,
  template = '<Title>',
): Promise<Preview> {
  const response = await bundle.app.inject({
    method: 'POST',
    url: '/api/local-folders/organize/preview',
    payload: {
      folderIds: [folderId],
      locationMode: 'CONSOLIDATE',
      targetRootPath,
      template,
      transferMode,
      includeSidecars,
    },
  });
  expect(response.statusCode, response.body).toBe(200);
  return PreviewSchema.parse(response.json());
}

async function executePreview(
  bundle: ServerBundle,
  preview: Preview,
  targetRootPath: string,
  transferMode: 'MOVE' | 'COPY' | 'HARDLINK',
  extra: Record<string, unknown> = {},
): Promise<Mutation> {
  const item = preview.items[0]!;
  const response = await bundle.app.inject({
    method: 'POST',
    url: '/api/local-folders/organize/execute',
    payload: {
      folderIds: [item.folderId],
      locationMode: 'CONSOLIDATE',
      targetRootPath,
      template: typeof extra.template === 'string' ? extra.template : '<Title>',
      transferMode,
      ...extra,
      items: preview.items.filter((candidate) => candidate.status === 'READY').map((candidate) => ({
        trackId: candidate.trackId,
        targetPath: candidate.targetPath,
        expectedFileSizeBytes: candidate.expectedFileSizeBytes,
        expectedModifiedAtMs: candidate.expectedModifiedAtMs,
      })),
    },
  });
  expect(response.statusCode, response.body).toBe(200);
  return MutationSchema.parse(response.json());
}

async function executeConsolidate(
  bundle: ServerBundle,
  folderId: string,
  targetRootPath: string,
  transferMode: 'MOVE' | 'COPY' | 'HARDLINK',
  extra: Record<string, unknown> = {},
): Promise<{ preview: Preview; mutation: Mutation }> {
  const preview = await previewConsolidate(bundle, folderId, targetRootPath, transferMode, extra.includeSidecars !== false);
  expect(preview.items.every((item) => item.status === 'READY'), JSON.stringify(preview.items)).toBe(true);
  const mutation = await executePreview(bundle, preview, targetRootPath, transferMode, extra);
  return { preview, mutation };
}

describe('local folder transfer HTTP API', () => {
  it('copies audio and Sidecars with verified content, retains the source, and safely restores the targets', async () => {
    const dataDir = tempDir('tunesync-copy-transfer-');
    const sourceRoot = path.join(dataDir, 'source');
    const sourceDirectory = path.join(sourceRoot, 'nested');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceDirectory, { recursive: true });
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceDirectory, 'loose.flac');
    const lyricPath = path.join(sourceDirectory, 'loose.lrc');
    const notePath = path.join(sourceDirectory, 'loose.txt');
    const audioBytes = taggedFlac('Song');
    const lyricBytes = Buffer.from('[00:01.00] lyric');
    const noteBytes = Buffer.from('track notes');
    fs.writeFileSync(sourcePath, audioBytes);
    fs.writeFileSync(lyricPath, lyricBytes);
    fs.writeFileSync(notePath, noteBytes);
    fs.writeFileSync(path.join(sourceDirectory, 'cover.jpg'), Buffer.from('shared cover'));
    let bundleForAdapter: ServerBundle | undefined;
    let audioTargetPath: string | undefined;
    let snapshotWasPersistedBeforePublish = false;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (source, target) => {
        if (audioTargetPath && path.resolve(String(target)) === audioTargetPath) {
          const activeBundle = bundleForAdapter;
          const itemRow = activeBundle?.ctx.db.select().from(localFileOpItems).all()
            .find((row) => row.sourcePath === sourcePath);
          const journalSchema = z.array(z.object({
            journalType: z.string().optional(),
            fileSizeBytes: z.number().optional(),
            modifiedAtMs: z.number().optional(),
            contentSha256: z.string().optional(),
            inodeKey: z.string().optional(),
          }).passthrough());
          const journal = itemRow ? journalSchema.parse(JSON.parse(itemRow.temporaryFilesJson)) : [];
          const snapshot = journal.find((entry) => entry.journalType === 'TARGET_SNAPSHOT');
          const expectedDigest = crypto.createHash('sha256').update(audioBytes).digest('hex');
          snapshotWasPersistedBeforePublish = Boolean(
            itemRow && snapshot && itemRow.contentSha256 === expectedDigest &&
            itemRow.targetInodeKey === null &&
            snapshot.fileSizeBytes === audioBytes.length &&
            snapshot.contentSha256 === expectedDigest &&
            snapshot.modifiedAtMs === fs.statSync(source).mtimeMs &&
            !fs.existsSync(audioTargetPath),
          );
        }
        fs.linkSync(source, target);
      },
    };
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data'), fileSystem });
    bundleForAdapter = bundle;
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const targetFolderId = await registerFolder(bundle, targetRoot);
    const preview = await previewConsolidate(bundle, folderId, targetRoot, 'COPY');
    const targetPath = preview.items[0]!.targetPath;
    audioTargetPath = path.resolve(targetPath);
    const targetLyricPath = path.join(targetRoot, 'Song.lrc');
    const targetNotePath = path.join(targetRoot, 'Song.txt');
    const mutation = await executePreview(bundle, preview, targetRoot, 'COPY', { cleanupEmptyDirs: true });

    expect(snapshotWasPersistedBeforePublish).toBe(true);
    expect(mutation.batch).toMatchObject({ status: 'COMPLETED', transferMode: 'COPY' });
    expect(mutation.items[0]).toMatchObject({ status: 'MOVED', errorMessage: null, sidecars: [
      { sourcePath: lyricPath, targetPath: targetLyricPath, status: 'MOVED' },
      { sourcePath: notePath, targetPath: targetNotePath, status: 'MOVED' },
    ] });
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.readFileSync(targetPath)).toEqual(audioBytes);
    expect(fs.readFileSync(lyricPath)).toEqual(lyricBytes);
    expect(fs.readFileSync(targetLyricPath)).toEqual(lyricBytes);
    expect(fs.readFileSync(notePath)).toEqual(noteBytes);
    expect(fs.readFileSync(targetNotePath)).toEqual(noteBytes);
    expect(fs.statSync(sourcePath).ino).not.toBe(fs.statSync(targetPath).ino);
    expect(fs.statSync(lyricPath).ino).not.toBe(fs.statSync(targetLyricPath).ino);
    expect(fs.statSync(notePath).ino).not.toBe(fs.statSync(targetNotePath).ino);
    expect(fs.existsSync(path.join(sourceDirectory, 'cover.jpg'))).toBe(true);
    expect(fs.existsSync(sourceDirectory)).toBe(true);
    const storedItem = bundle.ctx.db.select().from(localFileOpItems).all()
      .find((row) => row.sourcePath === sourcePath)!;
    const storedJournal = z.array(z.object({
      journalType: z.string().optional(),
      modifiedAtMs: z.number().optional(),
    }).passthrough()).parse(JSON.parse(storedItem.temporaryFilesJson));
    const storedTargetSnapshot = storedJournal.find((entry) => entry.journalType === 'TARGET_SNAPSHOT');
    expect(storedTargetSnapshot).toBeDefined();
    expect(fs.statSync(targetPath).mtimeMs).toBe(storedTargetSnapshot?.modifiedAtMs);

    const operations = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/operations/${mutation.batch.id}` });
    expect(operations.statusCode).toBe(200);
    expect(operations.json().items[0].contentSha256).toBe(crypto.createHash('sha256').update(audioBytes).digest('hex'));
    const targetTracks = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${targetFolderId}/tracks` });
    expect(targetTracks.json().tracks).toHaveLength(1);

    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.readFileSync(lyricPath)).toEqual(lyricBytes);
    expect(fs.readFileSync(notePath)).toEqual(noteBytes);
    expect(fs.existsSync(targetPath)).toBe(false);
    expect(fs.existsSync(targetLyricPath)).toBe(false);
    expect(fs.existsSync(targetNotePath)).toBe(false);
    const sourceTracks = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folderId}/tracks` });
    const refreshedTargetTracks = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${targetFolderId}/tracks` });
    expect(sourceTracks.json().tracks).toHaveLength(1);
    expect(refreshedTargetTracks.json().tracks).toHaveLength(0);
  });

  it('creates and restores same-filesystem hardlinks without touching the source entries', async () => {
    const dataDir = tempDir('tunesync-hardlink-transfer-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'loose.flac');
    const lyricPath = path.join(sourceRoot, 'loose.lrc');
    const audioBytes = taggedFlac('Song');
    const lyricBytes = Buffer.from('[00:01.00] lyric');
    fs.writeFileSync(sourcePath, audioBytes);
    fs.writeFileSync(lyricPath, lyricBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const preview = await previewConsolidate(bundle, folderId, targetRoot, 'HARDLINK');
    expect(preview.items[0]).toMatchObject({ status: 'READY', reason: null });
    expect(fs.readdirSync(targetRoot).some((name) => name.startsWith('.tunesync.probe.'))).toBe(false);
    const targetPath = preview.items[0]!.targetPath;
    const targetLyricPath = path.join(targetRoot, 'Song.lrc');
    const mutation = await executePreview(bundle, preview, targetRoot, 'HARDLINK');

    expect(mutation.batch).toMatchObject({ status: 'COMPLETED', transferMode: 'HARDLINK' });
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.readFileSync(targetPath)).toEqual(audioBytes);
    expect(fs.statSync(sourcePath).ino).toBe(fs.statSync(targetPath).ino);
    expect(fs.statSync(lyricPath).ino).toBe(fs.statSync(targetLyricPath).ino);

    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.readFileSync(lyricPath)).toEqual(lyricBytes);
    expect(fs.existsSync(targetPath)).toBe(false);
    expect(fs.existsSync(targetLyricPath)).toBe(false);
  });

  it.each([
    { probe: 'cross-filesystem', reason: 'Source and target are on different filesystems.' },
    { probe: 'link denied', reason: 'The target filesystem does not permit hardlinks (EPERM).' },
  ] as const)('marks hardlink preview unsupported when $probe', async ({ probe, reason }) => {
    const dataDir = tempDir(`tunesync-hardlink-probe-${probe.replaceAll(' ', '-')}-`);
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    fs.writeFileSync(path.join(sourceRoot, 'song.flac'), taggedFlac('Song'));
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      ...(probe === 'cross-filesystem' ? {
        statBigintSync: (target) => {
          const stat = fs.statSync(target, { bigint: true });
          if (path.resolve(String(target)) !== targetRoot) return stat;
          return new Proxy(stat, {
            get(value, property, receiver) {
              return property === 'dev' ? value.dev + 1n : Reflect.get(value, property, receiver);
            },
          });
        },
      } : {}),
      ...(probe === 'link denied' ? {
        linkSync: (source, target) => {
          if (path.basename(String(target)).startsWith('.tunesync.probe.')) {
            throw Object.assign(new Error('injected hardlink denial'), { code: 'EPERM' });
          }
          fs.linkSync(source, target);
        },
      } : {}),
    };
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data'), fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const preview = await previewConsolidate(bundle, folderId, targetRoot, 'HARDLINK');

    expect(preview.items[0]).toMatchObject({ status: 'UNSUPPORTED_HARDLINK', reason });
    expect(fs.readdirSync(targetRoot).some((name) => name.startsWith('.tunesync.probe.'))).toBe(false);
  });

  it.each(['COPY', 'HARDLINK'] as const)('does not overwrite a target raced into place during %s publication', async (transferMode) => {
    const dataDir = tempDir(`tunesync-${transferMode.toLowerCase()}-race-`);
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const targetPath = path.join(targetRoot, 'Song.flac');
    const sourceBytes = taggedFlac('Song');
    const competingBytes = Buffer.from('created by a concurrent writer');
    fs.writeFileSync(sourcePath, sourceBytes);
    let raced = false;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (source, target) => {
        if (path.resolve(String(target)) === targetPath && !raced) {
          raced = true;
          fs.writeFileSync(targetPath, competingBytes);
          throw Object.assign(new Error('injected target race'), { code: 'EEXIST' });
        }
        fs.linkSync(source, target);
      },
    };
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data'), fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const preview = await previewConsolidate(bundle, folderId, targetRoot, transferMode);
    expect(preview.items[0]?.status).toBe('READY');
    const mutation = await executePreview(bundle, preview, targetRoot, transferMode);

    expect(raced).toBe(true);
    expect(mutation.items[0]).toMatchObject({ status: 'SKIPPED', errorMessage: 'The target already exists; no file was overwritten.' });
    expect(fs.readFileSync(sourcePath)).toEqual(sourceBytes);
    expect(fs.readFileSync(targetPath)).toEqual(competingBytes);
    expect(fs.readdirSync(targetRoot).some((name) => name.startsWith('.tunesync.tmp.'))).toBe(false);
  });

  it.each(['COPY', 'HARDLINK'] as const)('transfers one shared Sidecar to each target for %s', async (transferMode) => {
    const dataDir = tempDir(`tunesync-shared-sidecar-${transferMode.toLowerCase()}-`);
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const flacPath = path.join(sourceRoot, 'song.flac');
    const mp3Path = path.join(sourceRoot, 'song.mp3');
    const sidecarPath = path.join(sourceRoot, 'song.lrc');
    const lyricBytes = Buffer.from('[00:01.00] shared lyric');
    fs.writeFileSync(flacPath, taggedFlac('Shared Song'));
    fs.writeFileSync(mp3Path, buildMp3({
      TIT2: 'Shared Song',
      TPE1: 'Artist',
      TPE2: 'Artist',
      TALB: 'Album',
    }));
    fs.writeFileSync(sidecarPath, lyricBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const template = '<Format>/<Title>';
    const previewResponse = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/preview',
      payload: {
        folderIds: [folderId],
        locationMode: 'CONSOLIDATE',
        targetRootPath: targetRoot,
        template,
        transferMode,
        includeSidecars: true,
      },
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = PreviewSchema.parse(previewResponse.json());
    expect(preview.items).toHaveLength(2);
    const mutation = await executePreview(bundle, preview, targetRoot, transferMode, { template });
    const targets = preview.items.map((item) => path.join(path.dirname(item.targetPath), `${path.parse(item.targetPath).name}.lrc`));

    expect(mutation.batch.status).toBe('COMPLETED');
    expect(mutation.items).toHaveLength(2);
    expect(mutation.items.every((item) => item.sidecars.length === 1 && item.sidecars[0]?.status === 'MOVED')).toBe(true);
    expect(targets).toHaveLength(2);
    for (const target of targets) expect(fs.readFileSync(target)).toEqual(lyricBytes);
    expect(fs.readFileSync(sidecarPath)).toEqual(lyricBytes);
    if (transferMode === 'HARDLINK') {
      expect(targets.map((target) => fs.statSync(target).ino)).toEqual([
        fs.statSync(sidecarPath).ino,
        fs.statSync(sidecarPath).ino,
      ]);
    } else {
      expect(targets.every((target) => fs.statSync(target).ino !== fs.statSync(sidecarPath).ino)).toBe(true);
    }

    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    for (const target of targets) expect(fs.existsSync(target)).toBe(false);
    expect(fs.readFileSync(sidecarPath)).toEqual(lyricBytes);
  });

  it('rejects COPY and HARDLINK for both In-Place preview and execution', async () => {
    const dataDir = tempDir('tunesync-in-place-transfer-');
    const sourceRoot = path.join(dataDir, 'source');
    fs.mkdirSync(sourceRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sourceBytes = taggedFlac('Song');
    fs.writeFileSync(sourcePath, sourceBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const movePreviewResponse = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/preview',
      payload: { folderIds: [folderId], template: '<Title>' },
    });
    const moveItem = PreviewSchema.parse(movePreviewResponse.json()).items[0]!;

    for (const transferMode of ['COPY', 'HARDLINK'] as const) {
      const options = { folderIds: [folderId], locationMode: 'IN_PLACE', template: '<Title>', transferMode };
      const previewResponse = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/organize/preview',
        payload: options,
      });
      expect(previewResponse.statusCode).toBe(400);
      const executeResponse = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/organize/execute',
        payload: {
          ...options,
          items: [{
            trackId: moveItem.trackId,
            targetPath: moveItem.targetPath,
            expectedFileSizeBytes: moveItem.expectedFileSizeBytes,
            expectedModifiedAtMs: moveItem.expectedModifiedAtMs,
          }],
        },
      });
      expect(executeResponse.statusCode).toBe(400);
    }
    expect(fs.readFileSync(sourcePath)).toEqual(sourceBytes);
  });

  it('streams a cross-filesystem copy and fails a runtime hardlink denial without fallback', async () => {
    const dataDir = tempDir('tunesync-runtime-transfer-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sourceBytes = taggedFlac('Song');
    fs.writeFileSync(sourcePath, sourceBytes);
    let denyHardlinkPublication = false;
    const hardlinkTarget = path.join(dataDir, 'hardlink-target', 'Song.flac');
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (source, target) => {
        const sourceName = path.basename(String(source));
        const targetPath = path.resolve(String(target));
        if (path.basename(targetPath).startsWith('.tunesync.probe.')) {
          fs.linkSync(source, target);
          return;
        }
        if (denyHardlinkPublication && targetPath === hardlinkTarget) {
          throw Object.assign(new Error('injected target hardlink denial'), { code: 'ENOTSUP' });
        }
        if (sourceName === 'song.flac') {
          throw Object.assign(new Error('injected cross-filesystem link'), { code: 'EXDEV' });
        }
        fs.linkSync(source, target);
      },
    };
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data'), fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const copyPreview = await previewConsolidate(bundle, folderId, targetRoot, 'COPY');
    const copyTarget = copyPreview.items[0]!.targetPath;
    const copied = await executePreview(bundle, copyPreview, targetRoot, 'COPY');
    expect(copied.batch.status).toBe('COMPLETED');
    expect(fs.readFileSync(sourcePath)).toEqual(sourceBytes);
    expect(fs.readFileSync(copyTarget)).toEqual(sourceBytes);
    expect(fs.readdirSync(targetRoot).some((name) => name.startsWith('.tunesync.tmp.'))).toBe(false);

    const hardlinkRoot = path.join(dataDir, 'hardlink-target');
    fs.mkdirSync(hardlinkRoot);
    denyHardlinkPublication = true;
    const hardlinkPreview = await previewConsolidate(bundle, folderId, hardlinkRoot, 'HARDLINK');
    expect(hardlinkPreview.items[0]?.status).toBe('READY');
    const hardlinkMutation = await executePreview(bundle, hardlinkPreview, hardlinkRoot, 'HARDLINK');
    expect(hardlinkMutation.items[0]).toMatchObject({
      status: 'FAILED',
      errorMessage: 'The filesystem does not permit hardlinks (ENOTSUP).',
    });
    expect(fs.readFileSync(sourcePath)).toEqual(sourceBytes);
    expect(fs.existsSync(path.join(hardlinkRoot, 'Song.flac'))).toBe(false);
    expect(fs.readdirSync(hardlinkRoot).some((name) => name.startsWith('.tunesync.tmp.'))).toBe(false);
  });

  it.each(['COPY', 'MOVE'] as const)('falls back to rename for %s when target hardlinks are denied', async (transferMode) => {
    const dataDir = tempDir(`tunesync-${transferMode.toLowerCase()}-fallback-`);
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const targetPath = path.join(targetRoot, 'Song.flac');
    const sourceBytes = taggedFlac('Song');
    fs.writeFileSync(sourcePath, sourceBytes);
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (source, target) => {
        if (path.resolve(String(target)) === targetPath) {
          if (transferMode === 'MOVE' && path.resolve(String(source)) === sourcePath) {
            throw Object.assign(new Error('injected cross-mount move'), { code: 'EXDEV' });
          }
          throw Object.assign(new Error('target filesystem forbids hardlinks'), { code: 'EPERM' });
        }
        fs.linkSync(source, target);
      },
    };
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'db'), fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const preview = await previewConsolidate(bundle, folderId, targetRoot, transferMode, false);
    const mutation = await executePreview(bundle, preview, targetRoot, transferMode, { includeSidecars: false });
    const history = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/operations/${mutation.batch.id}` });

    expect(mutation.batch).toMatchObject({ status: 'PARTIAL', transferMode });
    expect(mutation.items[0]).toMatchObject({ status: 'MOVED', errorMessage: null });
    expect(history.json().batch.warnings).toContain(TRANSFER_FALLBACK_WARNING);
    expect(fs.readFileSync(targetPath)).toEqual(sourceBytes);
    expect(fs.existsSync(sourcePath)).toBe(transferMode === 'COPY');
    expect(fs.readdirSync(targetRoot).some((name) => name.startsWith('.tunesync.tmp.'))).toBe(false);
  });

  it('retains a verified copy when the source drifts during the streamed transfer', async () => {
    const dataDir = tempDir('tunesync-copy-source-drift-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sourceBytes = taggedFlac('Song');
    const changedSourceBytes = Buffer.from('source changed during copy');
    fs.writeFileSync(sourcePath, sourceBytes);
    let changed = false;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      readSync: (descriptor, buffer, offset, length, position) => {
        const bytesRead = fs.readSync(descriptor, buffer, offset, length, position);
        if (!changed) {
          changed = true;
          fs.writeFileSync(sourcePath, changedSourceBytes);
        }
        return bytesRead;
      },
    };
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data'), fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const preview = await previewConsolidate(bundle, folderId, targetRoot, 'COPY');
    const targetPath = preview.items[0]!.targetPath;
    const mutation = await executePreview(bundle, preview, targetRoot, 'COPY');

    expect(mutation.items[0]).toMatchObject({
      status: 'FAILED',
      errorMessage: 'The source changed during the copy; both source and target were retained.',
    });
    expect(fs.readFileSync(sourcePath)).toEqual(changedSourceBytes);
    expect(fs.readFileSync(targetPath)).toEqual(sourceBytes);
    expect(fs.readdirSync(targetRoot).some((name) => name.startsWith('.tunesync.tmp.'))).toBe(false);
  });

  it.each(['COPY', 'HARDLINK'] as const)('preserves audio and Sidecars when a target parent escapes its root during %s Restore', async (transferMode) => {
    const dataDir = tempDir('tunesync-transfer-restore-root-escape-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sourceSidecar = path.join(sourceRoot, 'song.lrc');
    const audioBytes = taggedFlac('Song');
    const sidecarBytes = Buffer.from('original lyric');
    fs.writeFileSync(sourcePath, audioBytes);
    fs.writeFileSync(sourceSidecar, sidecarBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'db') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const preview = await previewConsolidate(bundle, folderId, targetRoot, transferMode, true, '<Artist>/<Title>');
    const mutation = await executePreview(bundle, preview, targetRoot, transferMode, { template: '<Artist>/<Title>' });
    const targetDirectory = path.dirname(preview.items[0]!.targetPath);
    const relocatedDirectory = path.join(dataDir, 'relocated');
    fs.renameSync(targetDirectory, relocatedDirectory);
    fs.symlinkSync(relocatedDirectory, targetDirectory, 'dir');

    const restored = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(restored.statusCode, restored.body).toBe(200);
    const item = MutationSchema.parse(restored.json()).items[0]!;
    expect(item.errorMessage).toContain('The target path is unsafe to remove; it was left in place.');
    expect(item.restoreAvailable).toBe(false);
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.readFileSync(sourceSidecar)).toEqual(sidecarBytes);
    expect(fs.readFileSync(path.join(relocatedDirectory, 'Song.flac'))).toEqual(audioBytes);
    expect(fs.readFileSync(path.join(relocatedDirectory, 'Song.lrc'))).toEqual(sidecarBytes);
  });

  it('does not unlink a Hardlink target that aliases the original source directory entry', async () => {
    const dataDir = tempDir('tunesync-transfer-restore-source-alias-');
    const targetRoot = path.join(dataDir, 'target');
    const sourceRoot = path.join(targetRoot, 'source');
    fs.mkdirSync(sourceRoot, { recursive: true });
    const sourcePath = path.join(sourceRoot, 'Song.flac');
    const sourceSidecar = path.join(sourceRoot, 'Song.lrc');
    fs.writeFileSync(sourcePath, taggedFlac('Song'));
    fs.writeFileSync(sourceSidecar, Buffer.from('lyrics'));
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'db') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const preview = await previewConsolidate(bundle, folderId, targetRoot, 'HARDLINK', true, '<Artist>/<Title>');
    const mutation = await executePreview(bundle, preview, targetRoot, 'HARDLINK', { template: '<Artist>/<Title>', registerTargetFolderIfMissing: false });
    const targetDirectory = path.dirname(preview.items[0]!.targetPath);
    fs.renameSync(targetDirectory, path.join(targetRoot, 'relocated'));
    fs.symlinkSync(sourceRoot, targetDirectory, 'dir');

    const restored = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(MutationSchema.parse(restored.json()).items[0]?.errorMessage).toContain('The target path is unsafe to remove; it was left in place.');
    expect(fs.existsSync(sourcePath)).toBe(true);
    expect(fs.readFileSync(preview.items[0]!.targetPath)).toEqual(taggedFlac('Song'));
    expect(fs.existsSync(sourceSidecar)).toBe(true);
    expect(fs.readFileSync(path.join(targetDirectory, 'Song.lrc'))).toEqual(Buffer.from('lyrics'));
  });

  it.each([
    { transferMode: 'COPY' as const, itemSelection: 'whole' as const },
    { transferMode: 'COPY' as const, itemSelection: 'item' as const },
    { transferMode: 'HARDLINK' as const, itemSelection: 'whole' as const },
    { transferMode: 'HARDLINK' as const, itemSelection: 'item' as const },
  ])('preserves %s Sidecar targets when a missing source is replaced (%s)', async ({ transferMode, itemSelection }) => {
    const dataDir = tempDir('tunesync-transfer-repeat-restore-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sidecarPath = path.join(sourceRoot, 'song.lrc');
    const audioBytes = taggedFlac('Song');
    const sidecarBytes = Buffer.from('lyrics');
    fs.writeFileSync(sourcePath, audioBytes);
    fs.writeFileSync(sidecarPath, sidecarBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'db') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const { preview, mutation } = await executeConsolidate(bundle, folderId, targetRoot, transferMode);
    const targetPath = preview.items[0]!.targetPath;
    const targetSidecar = path.join(targetRoot, 'Song.lrc');
    fs.unlinkSync(sidecarPath);
    const selection = itemSelection === 'whole' ? {} : { itemIds: [mutation.items[0]!.id] };
    const first = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: selection });
    expect(first.statusCode, first.body).toBe(200);
    expect(fs.existsSync(targetPath)).toBe(false);
    expect(fs.existsSync(targetSidecar)).toBe(true);

    fs.writeFileSync(sidecarPath, sidecarBytes);
    if (transferMode === 'COPY') fs.copyFileSync(sourcePath, targetPath);
    else fs.linkSync(sourcePath, targetPath);
    const second = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: selection });
    expect(second.statusCode, second.body).toBe(200);
    const secondResult = MutationSchema.parse(second.json());
    expect(secondResult.batch.restoredCount).toBe(1);
    expect(secondResult.items[0]?.status).toBe('RESTORED');
    expect(secondResult.items[0]?.sidecars).toMatchObject([{ status: 'MOVED' }]);
    const sourceChangedMessage = transferMode === 'COPY'
      ? 'The source Sidecar no longer matches the recorded file; the copied target was left in place: song.lrc.'
      : 'The source Sidecar no longer matches the recorded file; the hardlink was left in place: song.lrc.';
    expect(secondResult.items[0]?.errorMessage).toContain(sourceChangedMessage);
    expect(second.json().batch.warnings).toContain(sourceChangedMessage);
    expect(fs.existsSync(targetPath)).toBe(true);
    expect(fs.existsSync(targetSidecar)).toBe(true);
    const repeated = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: selection });
    expect(MutationSchema.parse(repeated.json()).batch.restoredCount).toBe(1);
    expect(fs.existsSync(targetPath)).toBe(true);
    expect(fs.existsSync(targetSidecar)).toBe(true);
  });

  it.each(['COPY', 'HARDLINK'] as const)('preserves %s targets when source paths are replaced with another track', async (transferMode) => {
    const dataDir = tempDir('tunesync-transfer-source-replaced-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sidecarPath = path.join(sourceRoot, 'song.lrc');
    const audioBytes = taggedFlac('Song');
    const replacementAudio = taggedFlac('Replacement Track');
    const sidecarBytes = Buffer.from('lyrics');
    fs.writeFileSync(sourcePath, audioBytes);
    fs.writeFileSync(sidecarPath, sidecarBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'db') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const { preview, mutation } = await executeConsolidate(bundle, folderId, targetRoot, transferMode);
    const targetPath = preview.items[0]!.targetPath;
    const targetSidecar = path.join(targetRoot, 'Song.lrc');
    const replacePath = (filePath: string, bytes: Buffer): void => {
      const replacement = `${filePath}.replacement`;
      fs.writeFileSync(replacement, bytes);
      fs.renameSync(replacement, filePath);
    };
    replacePath(sourcePath, replacementAudio);
    replacePath(sidecarPath, sidecarBytes);

    const restored = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(restored.statusCode, restored.body).toBe(200);
    const result = MutationSchema.parse(restored.json());
    const audioWarning = transferMode === 'COPY'
      ? 'The source file no longer matches the recorded track; the copied target was left in place.'
      : 'The source file no longer matches the recorded track; the hardlink was left in place.';
    const sidecarWarning = transferMode === 'COPY'
      ? 'The source Sidecar no longer matches the recorded file; the copied target was left in place: song.lrc.'
      : 'The source Sidecar no longer matches the recorded file; the hardlink was left in place: song.lrc.';
    expect(result.items[0]?.status).toBe('MOVED');
    expect(result.items[0]?.errorMessage).toContain(audioWarning);
    expect(result.items[0]?.errorMessage).toContain(sidecarWarning);
    expect(restored.json().batch.warnings).toContain(audioWarning);
    expect(restored.json().batch.warnings).toContain(sidecarWarning);
    expect(fs.readFileSync(sourcePath)).toEqual(replacementAudio);
    expect(fs.readFileSync(sidecarPath)).toEqual(sidecarBytes);
    expect(fs.readFileSync(targetPath)).toEqual(audioBytes);
    expect(fs.readFileSync(targetSidecar)).toEqual(sidecarBytes);
  });

  it('preserves changed Copy targets and missing-source Sidecar targets during Restore', async () => {
    const dataDir = tempDir('tunesync-copy-safe-restore-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const lyricPath = path.join(sourceRoot, 'song.lrc');
    const notePath = path.join(sourceRoot, 'song.txt');
    const sourceBytes = taggedFlac('Song');
    const lyricBytes = Buffer.from('[00:01.00] original lyric');
    const noteBytes = Buffer.from('original notes');
    fs.writeFileSync(sourcePath, sourceBytes);
    fs.writeFileSync(lyricPath, lyricBytes);
    fs.writeFileSync(notePath, noteBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const { preview, mutation } = await executeConsolidate(bundle, folderId, targetRoot, 'COPY');
    const targetPath = preview.items[0]!.targetPath;
    const targetLyricPath = path.join(targetRoot, 'Song.lrc');
    const targetNotePath = path.join(targetRoot, 'Song.txt');
    const changedTargetBytes = Buffer.from('edited copied audio');
    const changedLyricBytes = Buffer.from('edited copied lyric');
    fs.writeFileSync(targetPath, changedTargetBytes);
    fs.writeFileSync(targetLyricPath, changedLyricBytes);
    fs.unlinkSync(notePath);

    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    const restored = MutationSchema.parse(restore.json());
    expect(restored.items[0]?.errorMessage).toContain('The copied target no longer matches its recorded snapshot; it was left in place.');
    expect(restored.items[0]?.errorMessage).toContain('The copied Sidecar no longer matches its recorded snapshot; it was left in place: song.lrc.');
    expect(restored.items[0]?.errorMessage).toContain('The Sidecar source is missing; its copied target was left in place: song.txt.');
    expect(fs.readFileSync(sourcePath)).toEqual(sourceBytes);
    expect(fs.readFileSync(lyricPath)).toEqual(lyricBytes);
    expect(fs.readFileSync(targetPath)).toEqual(changedTargetBytes);
    expect(fs.readFileSync(targetLyricPath)).toEqual(changedLyricBytes);
    expect(fs.readFileSync(targetNotePath)).toEqual(noteBytes);
  });

  it.each(['Song.flac', 'Song.lrc'] as const)('does not grant Restore ownership when a racing Hardlink wins EEXIST for %s', async (racedTarget) => {
    const dataDir = tempDir('tunesync-hardlink-eexist-owner-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sidecarPath = path.join(sourceRoot, 'song.lrc');
    fs.writeFileSync(sourcePath, taggedFlac('Song'));
    fs.writeFileSync(sidecarPath, Buffer.from('lyrics'));
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (from, to) => {
        if (path.basename(String(to)) === racedTarget) {
          fs.linkSync(from, to);
          throw Object.assign(new Error('target already exists'), { code: 'EEXIST' });
        }
        fs.linkSync(from, to);
      },
    };
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'db'), fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const { mutation } = await executeConsolidate(bundle, folderId, targetRoot, 'HARDLINK');
    expect(mutation.items[0]).toMatchObject(racedTarget === 'Song.flac'
      ? { status: 'SKIPPED', restoreAvailable: false }
      : { status: 'MOVED', restoreAvailable: true });
    expect(mutation.items[0]?.sidecars).toMatchObject([{ status: racedTarget === 'Song.flac' ? 'PENDING' : 'SKIPPED' }]);
    expect(fs.existsSync(sourcePath)).toBe(true);
    expect(fs.existsSync(sidecarPath)).toBe(true);

    if (racedTarget === 'Song.lrc') {
      const restored = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
      expect(restored.statusCode, restored.body).toBe(200);
      expect(restored.json().items[0]).toMatchObject({ status: 'RESTORED', restoreAvailable: false, sidecars: [{ status: 'SKIPPED' }] });
      expect(fs.existsSync(path.join(targetRoot, 'Song.flac'))).toBe(false);
      expect(fs.existsSync(path.join(targetRoot, 'Song.lrc'))).toBe(true);
      return;
    }

    bundle.ctx.sqlite.prepare("UPDATE local_file_op_batches SET status = 'RUNNING', finished_at = NULL WHERE id = ?").run(mutation.batch.id);
    bundle.ctx.sqlite.prepare("UPDATE local_file_op_items SET status = 'PENDING', error_message = NULL WHERE batch_id = ?").run(mutation.batch.id);
    await bundle.app.close();
    bundles.pop();
    const restarted = await buildServer({ dataDir: path.join(dataDir, 'db') });
    bundles.push(restarted);
    const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${mutation.batch.id}` });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().items[0]).toMatchObject({ status: 'FAILED', restoreAvailable: false, sidecars: [{ status: 'SKIPPED' }] });
    expect(fs.existsSync(sourcePath)).toBe(true);
    expect(fs.existsSync(sidecarPath)).toBe(true);
  });

  it('leaves Copy targets in place when their original audio source has disappeared', async () => {
    const dataDir = tempDir('tunesync-copy-missing-source-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sourceBytes = taggedFlac('Song');
    fs.writeFileSync(sourcePath, sourceBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const { preview, mutation } = await executeConsolidate(bundle, folderId, targetRoot, 'COPY', { includeSidecars: false });
    const targetPath = preview.items[0]!.targetPath;
    fs.unlinkSync(sourcePath);

    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    expect(restore.json().items[0].errorMessage).toBe('The source file is missing; the copied target was left in place.');
    expect(fs.readFileSync(targetPath)).toEqual(sourceBytes);
  });

  it('preserves a Hardlink when its shared audio bytes changed after organize', async () => {
    const dataDir = tempDir('tunesync-hardlink-changed-restore-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sourceBytes = taggedFlac('Song');
    const changedBytes = Buffer.from('edited through the hardlink target');
    fs.writeFileSync(sourcePath, sourceBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const { preview, mutation } = await executeConsolidate(bundle, folderId, targetRoot, 'HARDLINK', { includeSidecars: false });
    const targetPath = preview.items[0]!.targetPath;
    fs.writeFileSync(targetPath, changedBytes);
    expect(fs.readFileSync(sourcePath)).toEqual(changedBytes);

    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    expect(restore.json().items[0].errorMessage)
      .toBe('The source file no longer matches the recorded track; the hardlink was left in place.');
    expect(fs.readFileSync(sourcePath)).toEqual(changedBytes);
    expect(fs.readFileSync(targetPath)).toEqual(changedBytes);
    expect(fs.statSync(sourcePath).ino).toBe(fs.statSync(targetPath).ino);
  });

  it('preserves a changed Hardlink Sidecar while restoring its unchanged audio target', async () => {
    const dataDir = tempDir('tunesync-hardlink-sidecar-restore-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sidecarPath = path.join(sourceRoot, 'song.lrc');
    const audioBytes = taggedFlac('Song');
    const lyricBytes = Buffer.from('[00:01.00] original lyric');
    const editedLyric = Buffer.from('edited through the hardlink target');
    fs.writeFileSync(sourcePath, audioBytes);
    fs.writeFileSync(sidecarPath, lyricBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const { preview, mutation } = await executeConsolidate(bundle, folderId, targetRoot, 'HARDLINK');
    const targetAudioPath = preview.items[0]!.targetPath;
    const targetSidecarPath = path.join(targetRoot, 'Song.lrc');
    fs.writeFileSync(targetSidecarPath, editedLyric);

    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    expect(restore.json().items[0].status).toBe('RESTORED');
    expect(restore.json().items[0].errorMessage)
      .toBe('The source Sidecar no longer matches the recorded file; the hardlink was left in place: song.lrc.');
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.existsSync(targetAudioPath)).toBe(false);
    expect(fs.readFileSync(sidecarPath)).toEqual(editedLyric);
    expect(fs.readFileSync(targetSidecarPath)).toEqual(editedLyric);
    expect(fs.statSync(sidecarPath).ino).toBe(fs.statSync(targetSidecarPath).ino);
  });

  it('leaves a Hardlink target in place when its original source path disappears', async () => {
    const dataDir = tempDir('tunesync-hardlink-missing-source-');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sourceBytes = taggedFlac('Song');
    fs.writeFileSync(sourcePath, sourceBytes);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'server-data') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const { preview, mutation } = await executeConsolidate(bundle, folderId, targetRoot, 'HARDLINK', { includeSidecars: false });
    const targetPath = preview.items[0]!.targetPath;
    fs.unlinkSync(sourcePath);

    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    expect(restore.json().items[0].errorMessage).toBe('The source file is missing; the hardlink was left in place.');
    expect(fs.readFileSync(targetPath)).toEqual(sourceBytes);
  });

  it.each(['COPY', 'HARDLINK'] as const)('classifies %s targets without traversing an inaccessible source ancestor', async (transferMode) => {
    const dataDir = tempDir('tunesync-transfer-source-independent-reconcile-');
    const serverDataDir = path.join(dataDir, 'db');
    const sourceRoot = path.join(dataDir, 'source');
    const sourceDirectory = path.join(sourceRoot, 'Album');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceDirectory, { recursive: true });
    fs.mkdirSync(targetRoot);
    const names = transferMode === 'HARDLINK' ? ['valid', 'missing', 'truncated'] : ['valid', 'missing'];
    for (const name of names) {
      fs.writeFileSync(path.join(sourceDirectory, `${name}.flac`), taggedFlac(name));
      fs.writeFileSync(path.join(sourceDirectory, `${name}.lrc`), Buffer.from(`${name} lyric`));
    }
    const bundle = await buildServer({ dataDir: serverDataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const batchId = `lopb_source_independent_${transferMode.toLowerCase()}`;
    const now = Date.now();
    bundle.ctx.db.insert(localFileOpBatches).values({
      id: batchId, kind: 'ORGANIZE_RENAME', transferMode, status: 'RUNNING', targetRootPath: targetRoot,
      optionsJson: '{}', warningsJson: '[]', totalItems: names.length, movedCount: 0, skippedCount: 0,
      failedCount: 0, restoredCount: 0, purgedCount: 0, createdAt: now, finishedAt: null,
    }).run();
    for (const name of names) {
      const sourcePath = path.join(sourceDirectory, `${name}.flac`);
      const sourceSidecarPath = path.join(sourceDirectory, `${name}.lrc`);
      const targetPath = path.join(targetRoot, `${name}.flac`);
      const targetSidecarPath = path.join(targetRoot, `${name}.lrc`);
      const sourceIdentity = fs.statSync(sourcePath, { bigint: true });
      const sidecarIdentity = fs.statSync(sourceSidecarPath, { bigint: true });
      const bytes = fs.readFileSync(sourcePath);
      const sidecarBytes = fs.readFileSync(sourceSidecarPath);
      const digest = crypto.createHash('sha256').update(bytes).digest('hex');
      const sidecarDigest = crypto.createHash('sha256').update(sidecarBytes).digest('hex');
      let targetIdentity = `${sourceIdentity.dev}:${sourceIdentity.ino}`;
      let targetSidecarIdentity = `${sidecarIdentity.dev}:${sidecarIdentity.ino}`;
      if (name !== 'missing') {
        if (transferMode === 'COPY') {
          fs.copyFileSync(sourcePath, targetPath);
          fs.copyFileSync(sourceSidecarPath, targetSidecarPath);
          const copied = fs.statSync(targetPath, { bigint: true });
          const copiedSidecar = fs.statSync(targetSidecarPath, { bigint: true });
          targetIdentity = `${copied.dev}:${copied.ino}`;
          targetSidecarIdentity = `${copiedSidecar.dev}:${copiedSidecar.ino}`;
        } else {
          fs.linkSync(sourcePath, targetPath);
          fs.linkSync(sourceSidecarPath, targetSidecarPath);
          if (name === 'truncated') {
            fs.truncateSync(targetPath, bytes.length - 1);
            fs.truncateSync(targetSidecarPath, sidecarBytes.length - 1);
          }
        }
      }
      bundle.ctx.db.insert(localFileOpItems).values({
        id: `lopi_${transferMode.toLowerCase()}_${name}`, batchId, folderId, folderName: 'source',
        sourcePath, targetPath, keeperPath: null, fileSizeBytes: bytes.length,
        modifiedAtMs: fs.statSync(sourcePath).mtimeMs, contentSha256: digest,
        inodeKey: `${sourceIdentity.dev}:${sourceIdentity.ino}`, targetInodeKey: name === 'valid' ? targetIdentity : null,
        sidecarsJson: JSON.stringify([{
          sourcePath: sourceSidecarPath, targetPath: targetSidecarPath, status: 'PENDING',
          sourceIdentity: `${sidecarIdentity.dev}:${sidecarIdentity.ino}`, targetIdentity: name === 'valid' ? targetSidecarIdentity : undefined,
          fileSizeBytes: sidecarBytes.length, contentSha256: sidecarDigest,
        }]),
        temporaryFilesJson: '[]', sourceTrackIdsJson: '[]', status: 'PENDING', errorMessage: null,
        createdAt: now, updatedAt: now,
      }).run();
    }
    const inaccessible = path.join(sourceRoot, 'Album-hidden');
    fs.renameSync(sourceDirectory, inaccessible);
    fs.writeFileSync(sourceDirectory, Buffer.from('ancestor is now a file'));

    await bundle.app.close();
    bundles.pop();
    const restarted = await buildServer({ dataDir: serverDataDir });
    bundles.push(restarted);
    const response = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
    expect(response.statusCode, response.body).toBe(200);
    const items = response.json().items as Array<{ sourcePath: string; status: string; sidecars: Array<{ status: string }> }>;
    expect(items.find((item) => item.sourcePath.endsWith('valid.flac'))).toMatchObject({ status: 'MOVED', sidecars: [{ status: 'MOVED' }] });
    expect(items.find((item) => item.sourcePath.endsWith('missing.flac'))).toMatchObject({ status: 'SKIPPED', sidecars: [{ status: 'SKIPPED' }] });
    if (transferMode === 'HARDLINK') {
      expect(items.find((item) => item.sourcePath.endsWith('truncated.flac')))
        .toMatchObject({ status: 'FAILED', sidecars: [{ status: 'FAILED' }] });
    }
  });

  it('inserts more than two thousand organize items without exceeding SQLite parameter limits', async () => {
    const dataDir = tempDir('tunesync-organize-large-batch-');
    const sourceRoot = path.join(dataDir, 'source');
    fs.mkdirSync(sourceRoot);
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'db') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const itemCount = 2_001;
    const insertTrack = bundle.ctx.sqlite.prepare(`
      INSERT INTO local_music_tracks (
        id, folder_id, relative_path, file_name, format, file_size_bytes, modified_at_ms,
        title, artists_json, updated_at
      ) VALUES (?, ?, ?, ?, 'FLAC', 0, 0, ?, '[]', ?)
    `);
    bundle.ctx.sqlite.transaction(() => {
      for (let index = 0; index < itemCount; index += 1) {
        const fileName = `track-${index}.flac`;
        insertTrack.run(`track_${index}`, folderId, fileName, fileName, `Track ${index}`, Date.now());
      }
    })();

    const previewResponse = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/preview',
      payload: {
        folderIds: [folderId],
        locationMode: 'IN_PLACE',
        template: '<Title>',
        transferMode: 'MOVE',
        includeSidecars: false,
        skipMissingCoreTags: false,
      },
    });
    expect(previewResponse.statusCode, previewResponse.body).toBe(200);
    const previewItems = previewResponse.json().items as Array<{
      trackId: string;
      targetPath: string;
      expectedFileSizeBytes: number;
      expectedModifiedAtMs: number;
    }>;
    expect(previewItems).toHaveLength(itemCount);

    const response = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/execute',
      payload: {
        folderIds: [folderId],
        locationMode: 'IN_PLACE',
        template: '<Title>',
        transferMode: 'MOVE',
        includeSidecars: false,
        skipMissingCoreTags: false,
        cleanupEmptyDirs: false,
        items: previewItems.map((item) => ({
          trackId: item.trackId,
          targetPath: item.targetPath,
          expectedFileSizeBytes: item.expectedFileSizeBytes,
          expectedModifiedAtMs: item.expectedModifiedAtMs,
        })),
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().batch.totalItems).toBe(itemCount);
    expect(response.json().items).toHaveLength(itemCount);
    expect(response.json().items.every((item: { status: string }) => item.status === 'SKIPPED')).toBe(true);
  });

  it('reconciles completed, damaged, and absent Copy and Hardlink targets at startup', async () => {
    const dataDir = tempDir('tunesync-transfer-reconcile-');
    const serverDataDir = path.join(dataDir, 'server-data');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const fixtures = [
      { mode: 'COPY' as const, name: 'copy-good', target: true, link: false, damaged: false },
      { mode: 'COPY' as const, name: 'copy-bad', target: true, link: false, damaged: true },
      { mode: 'COPY' as const, name: 'copy-missing', target: false, link: false, damaged: false },
      { mode: 'HARDLINK' as const, name: 'hardlink-good', target: true, link: true, damaged: false },
      { mode: 'HARDLINK' as const, name: 'hardlink-bad', target: true, link: false, damaged: false },
      { mode: 'HARDLINK' as const, name: 'hardlink-missing', target: false, link: false, damaged: false },
    ];
    for (const fixture of fixtures) {
      const bytes = taggedFlac(fixture.name);
      fs.writeFileSync(path.join(sourceRoot, `${fixture.name}.flac`), bytes);
      fs.writeFileSync(path.join(sourceRoot, `${fixture.name}.lrc`), Buffer.from(`${fixture.name} lyric`));
    }
    const bundle = await buildServer({ dataDir: serverDataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const rows = bundle.ctx.db.select().from(localMusicTracks).all();
    const now = Date.now();
    const batchIds = new Map<'COPY' | 'HARDLINK', string>([
      ['COPY', 'lopb_reconcile_copy'],
      ['HARDLINK', 'lopb_reconcile_hardlink'],
    ]);
    for (const mode of ['COPY', 'HARDLINK'] as const) {
      const batchId = batchIds.get(mode)!;
      bundle.ctx.db.insert(localFileOpBatches).values({
        id: batchId,
        kind: 'ORGANIZE_RENAME',
        transferMode: mode,
        status: 'RUNNING',
        targetRootPath: targetRoot,
        optionsJson: JSON.stringify({ locationMode: 'CONSOLIDATE', includeSidecars: true }),
        warningsJson: '[]',
        totalItems: 3,
        movedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        restoredCount: 0,
        purgedCount: 0,
        createdAt: now,
        finishedAt: null,
      }).run();
      const batchFixtures = fixtures.filter((fixture) => fixture.mode === mode);
      const items = batchFixtures.map((fixture) => {
        const sourcePath = path.join(sourceRoot, `${fixture.name}.flac`);
        const sourceSidecarPath = path.join(sourceRoot, `${fixture.name}.lrc`);
        const targetPath = path.join(targetRoot, `${fixture.name}.flac`);
        const targetSidecarPath = path.join(targetRoot, `${fixture.name}.lrc`);
        const sourceStat = fs.statSync(sourcePath);
        const sourceSidecarStat = fs.statSync(sourceSidecarPath);
        const sourceIdentity = fs.statSync(sourcePath, { bigint: true });
        const sourceSidecarIdentity = fs.statSync(sourceSidecarPath, { bigint: true });
        const indexedTrack = rows.find((row) => row.relativePath === `${fixture.name}.flac`)!;
        let expectedTargetIdentity = `${sourceIdentity.dev}:${sourceIdentity.ino}`;
        let expectedSidecarTargetIdentity = `${sourceSidecarIdentity.dev}:${sourceSidecarIdentity.ino}`;
        if (fixture.target) {
          if (fixture.link) {
            fs.linkSync(sourcePath, targetPath);
            fs.linkSync(sourceSidecarPath, targetSidecarPath);
          } else {
            const targetBytes = fs.readFileSync(sourcePath);
            const sidecarBytes = fs.readFileSync(sourceSidecarPath);
            if (fixture.damaged) {
              targetBytes.writeUInt8(targetBytes[targetBytes.length - 1]! ^ 1, targetBytes.length - 1);
              sidecarBytes.writeUInt8(sidecarBytes[sidecarBytes.length - 1]! ^ 1, sidecarBytes.length - 1);
            }
            fs.writeFileSync(targetPath, targetBytes);
            fs.writeFileSync(targetSidecarPath, sidecarBytes);
            fs.utimesSync(targetPath, sourceStat.atime, sourceStat.mtime);
            fs.utimesSync(targetSidecarPath, sourceSidecarStat.atime, sourceSidecarStat.mtime);
            if (mode === 'COPY') {
              const targetIdentity = fs.statSync(targetPath, { bigint: true });
              const targetSidecarIdentity = fs.statSync(targetSidecarPath, { bigint: true });
              expectedTargetIdentity = `${targetIdentity.dev}:${targetIdentity.ino}`;
              expectedSidecarTargetIdentity = `${targetSidecarIdentity.dev}:${targetSidecarIdentity.ino}`;
            }
          }
        }
        const sourceDigest = crypto.createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
        const sidecarDigest = crypto.createHash('sha256').update(fs.readFileSync(sourceSidecarPath)).digest('hex');
        const sourceSize = sourceStat.size;
        const sourceMtimeMs = sourceStat.mtimeMs;
        const targetModifiedAtMs = fixture.target ? fs.statSync(targetPath).mtimeMs : sourceMtimeMs;
        const targetSidecarModifiedAtMs = fixture.target ? fs.statSync(targetSidecarPath).mtimeMs : sourceSidecarStat.mtimeMs;
        const targetSnapshot = {
          journalType: 'TARGET_SNAPSHOT',
          fileSizeBytes: sourceSize,
          modifiedAtMs: targetModifiedAtMs,
          contentSha256: sourceDigest,
          inodeKey: expectedTargetIdentity,
        };
        return {
          id: `lopi_${fixture.name}`,
          batchId,
          folderId,
          folderName: 'source',
          sourcePath,
          targetPath,
          keeperPath: null,
          fileSizeBytes: sourceSize,
          modifiedAtMs: sourceMtimeMs,
          contentSha256: sourceDigest,
          inodeKey: `${sourceIdentity.dev}:${sourceIdentity.ino}`,
          targetInodeKey: expectedTargetIdentity,
          sidecarsJson: JSON.stringify([{
            sourcePath: sourceSidecarPath,
            targetPath: targetSidecarPath,
            status: 'PENDING',
            sourceIdentity: `${sourceSidecarIdentity.dev}:${sourceSidecarIdentity.ino}`,
            targetIdentity: expectedSidecarTargetIdentity,
            fileSizeBytes: sourceSidecarStat.size,
            modifiedAtMs: targetSidecarModifiedAtMs,
            contentSha256: sidecarDigest,
          }]),
          temporaryFilesJson: JSON.stringify([targetSnapshot]),
          sourceTrackIdsJson: JSON.stringify([indexedTrack.id]),
          status: 'PENDING',
          errorMessage: null,
          createdAt: now,
          updatedAt: now,
        };
      });
      bundle.ctx.db.insert(localFileOpItems).values(items).run();
    }

    await bundle.app.close();
    bundles.pop();
    const restarted = await buildServer({ dataDir: serverDataDir });
    bundles.push(restarted);
    for (const mode of ['COPY', 'HARDLINK'] as const) {
      const batchId = batchIds.get(mode)!;
      const response = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
      expect(response.statusCode).toBe(200);
      const detail = z.object({
        batch: z.object({ status: z.string(), transferMode: z.string(), warnings: z.array(z.string()) }),
        items: z.array(z.object({
          sourcePath: z.string(),
          status: z.string(),
          sidecars: z.array(z.object({ sourcePath: z.string(), status: z.string() })),
        })),
      }).parse(response.json());
      expect(detail.batch).toMatchObject({ status: 'INTERRUPTED', transferMode: mode });
      expect(detail.items.find((item) => item.sourcePath.endsWith(`${mode === 'COPY' ? 'copy-good' : 'hardlink-good'}.flac`)))
        .toMatchObject({ status: 'MOVED', sidecars: [{ status: 'MOVED' }] });
      expect(detail.items.find((item) => item.sourcePath.endsWith(`${mode === 'COPY' ? 'copy-bad' : 'hardlink-bad'}.flac`)))
        .toMatchObject({ status: 'FAILED', sidecars: [{ status: 'FAILED' }] });
      expect(detail.items.find((item) => item.sourcePath.endsWith(`${mode === 'COPY' ? 'copy-missing' : 'hardlink-missing'}.flac`)))
        .toMatchObject({ status: 'SKIPPED', sidecars: [{ status: 'SKIPPED' }] });
      expect(detail.batch.warnings).toContain('The batch was reconciled against disk state at startup; unfinished work was not resumed.');
      for (const fixture of fixtures.filter((candidate) => candidate.mode === mode)) {
        expect(fs.existsSync(path.join(sourceRoot, `${fixture.name}.flac`))).toBe(true);
        expect(fs.existsSync(path.join(targetRoot, `${fixture.name}.flac`))).toBe(fixture.target);
      }
    }
  });

  it('does not claim an identical Copy target without recorded publication identity', async () => {
    const dataDir = tempDir('tunesync-copy-unproven-target-');
    const serverDataDir = path.join(dataDir, 'server-data');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const sourceBytes = taggedFlac('Song');
    fs.writeFileSync(sourcePath, sourceBytes);
    const bundle = await buildServer({ dataDir: serverDataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const preview = await previewConsolidate(bundle, folderId, targetRoot, 'COPY', false);
    const targetPath = preview.items[0]!.targetPath;
    let track = bundle.ctx.db.select().from(localMusicTracks).all()
      .find((row) => row.relativePath === 'song.flac')!;
    const indexedDigest = crypto.createHash('sha256').update(sourceBytes).digest('hex');
    bundle.ctx.sqlite.prepare('UPDATE local_music_tracks SET content_sha256 = ? WHERE id = ?')
      .run(indexedDigest, track.id);
    track = bundle.ctx.db.select().from(localMusicTracks).all()
      .find((row) => row.id === track.id)!;
    expect(track.contentSha256).toBe(indexedDigest);
    const sourceIdentity = fs.statSync(sourcePath, { bigint: true });
    fs.writeFileSync(targetPath, sourceBytes);
    fs.unlinkSync(sourcePath);
    const batchId = 'lopb_copy_unproven_identity';
    const now = Date.now();
    bundle.ctx.db.insert(localFileOpBatches).values({
      id: batchId,
      kind: 'ORGANIZE_RENAME',
      transferMode: 'COPY',
      status: 'RUNNING',
      targetRootPath: targetRoot,
      optionsJson: '{}',
      warningsJson: '[]',
      totalItems: 1,
      movedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      restoredCount: 0,
      purgedCount: 0,
      createdAt: now,
      finishedAt: null,
    }).run();
    bundle.ctx.db.insert(localFileOpItems).values({
      id: 'lopi_copy_unproven_identity',
      batchId,
      folderId,
      folderName: path.basename(sourceRoot),
      sourcePath,
      targetPath,
      keeperPath: null,
      fileSizeBytes: sourceBytes.length,
      modifiedAtMs: track.modifiedAtMs,
      contentSha256: track.contentSha256,
      inodeKey: `${sourceIdentity.dev}:${sourceIdentity.ino}`,
      targetInodeKey: null,
      sidecarsJson: '[]',
      temporaryFilesJson: '[]',
      sourceTrackIdsJson: JSON.stringify([track.id]),
      status: 'PENDING',
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    }).run();

    await bundle.app.close();
    bundles.pop();
    const restarted = await buildServer({ dataDir: serverDataDir });
    bundles.push(restarted);
    const detail = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().items[0]).toMatchObject({ status: 'FAILED', restoreAvailable: false });
    expect(restarted.ctx.db.select().from(localFileOpItems).all()
      .find((row) => row.id === 'lopi_copy_unproven_identity')?.targetInodeKey).toBeNull();

    const restore = await restarted.app.inject({
      method: 'POST', url: `/api/local-folders/operations/${batchId}/restore`, payload: {},
    });
    expect(restore.statusCode, restore.body).toBe(200);
    expect(fs.readFileSync(targetPath)).toEqual(sourceBytes);
  });

  it('reconciles a published Copy target as restorable after a crash before journal publication', async () => {
    const dataDir = tempDir('tunesync-copy-publish-crash-');
    const serverDataDir = path.join(dataDir, 'server-data');
    const sourceRoot = path.join(dataDir, 'source');
    const targetRoot = path.join(dataDir, 'target');
    fs.mkdirSync(sourceRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(sourceRoot, 'song.flac');
    const targetPath = path.join(targetRoot, 'Song.flac');
    const sourceBytes = taggedFlac('Song');
    fs.writeFileSync(sourcePath, sourceBytes);
    let linkedBeforeJournalPublication = false;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (source, target) => {
        if (
          path.resolve(String(target)) === targetPath &&
          path.basename(String(source)).startsWith('.tunesync.tmp.')
        ) {
          fs.linkSync(source, target);
          linkedBeforeJournalPublication = true;
          throw Object.assign(new Error('simulated process interruption'), { code: 'EIO' });
        }
        fs.linkSync(source, target);
      },
    };
    const bundle = await buildServer({ dataDir: serverDataDir, fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const preview = await previewConsolidate(bundle, folderId, targetRoot, 'COPY', false);
    const failedAttempt = await executePreview(bundle, preview, targetRoot, 'COPY', { includeSidecars: false });
    expect(linkedBeforeJournalPublication).toBe(true);
    expect(failedAttempt.items[0]?.status).toBe('FAILED');
    expect(fs.readFileSync(targetPath)).toEqual(sourceBytes);

    const item = bundle.ctx.db.select().from(localFileOpItems).all()
      .find((row) => row.sourcePath === sourcePath)!;
    const targetStat = fs.statSync(targetPath);
    const targetIdentity = fs.statSync(targetPath, { bigint: true });
    const digest = crypto.createHash('sha256').update(sourceBytes).digest('hex');
    const unpublishedSnapshot = JSON.stringify([{
      journalType: 'TARGET_SNAPSHOT',
      fileSizeBytes: targetStat.size,
      modifiedAtMs: targetStat.mtimeMs,
      contentSha256: digest,
      inodeKey: `${targetIdentity.dev}:${targetIdentity.ino}`,
      published: false,
    }]);
    bundle.ctx.sqlite.prepare(`
      UPDATE local_file_op_batches
      SET status = 'RUNNING', finished_at = NULL, moved_count = 0, skipped_count = 0, failed_count = 0
      WHERE id = ?
    `).run(failedAttempt.batch.id);
    bundle.ctx.sqlite.prepare(`
      UPDATE local_file_op_items
      SET status = 'PENDING', error_message = NULL, target_inode_key = NULL, temporary_files_json = ?
      WHERE id = ?
    `).run(unpublishedSnapshot, item.id);

    await bundle.app.close();
    bundles.pop();
    const restarted = await buildServer({ dataDir: serverDataDir });
    bundles.push(restarted);
    const detailResponse = await restarted.app.inject({
      method: 'GET', url: `/api/local-folders/operations/${failedAttempt.batch.id}`,
    });
    expect(detailResponse.statusCode, detailResponse.body).toBe(200);
    expect(detailResponse.json().batch.status).toBe('INTERRUPTED');
    expect(detailResponse.json().items[0]).toMatchObject({ status: 'MOVED', restoreAvailable: true });
    const reconciled = restarted.ctx.db.select().from(localFileOpItems).all()
      .find((row) => row.sourcePath === sourcePath)!;
    expect(reconciled.targetInodeKey).toBe(`${targetIdentity.dev}:${targetIdentity.ino}`);
    expect(JSON.parse(reconciled.temporaryFilesJson)).toMatchObject([{ published: true }]);

    const restore = await restarted.app.inject({
      method: 'POST', url: `/api/local-folders/operations/${failedAttempt.batch.id}/restore`, payload: {},
    });
    expect(restore.statusCode, restore.body).toBe(200);
    expect(restore.json().items[0].status).toBe('RESTORED');
    expect(fs.readFileSync(sourcePath)).toEqual(sourceBytes);
    expect(fs.existsSync(targetPath)).toBe(false);
  });
});
