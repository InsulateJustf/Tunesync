import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildServer, type ServerBundle } from './app.js';
import type { LocalFileSystemAdapter } from './core/local-file-ops.js';
import { localFileOpBatches, localFileOpItems, localMusicTracks } from './db/index.js';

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

const PreviewResponseSchema = z.object({
  locationMode: z.enum(['IN_PLACE', 'CONSOLIDATE']),
  transferMode: z.literal('MOVE'),
  template: z.string(),
  targetRootPath: z.string().nullable(),
  targetFolderRegistered: z.boolean(),
  warnings: z.array(z.string()),
  items: z.array(z.object({
    trackId: z.string(),
    folderId: z.string(),
    folderName: z.string(),
    sourcePath: z.string(),
    targetPath: z.string(),
    status: z.enum(['READY', 'CONFLICT', 'SKIPPED_MISSING_TAGS', 'UNCHANGED']),
    expectedFileSizeBytes: z.number(),
    expectedModifiedAtMs: z.number(),
    reason: z.string().nullable(),
  })),
});
type PreviewResponse = z.infer<typeof PreviewResponseSchema>;

const MutationResponseSchema = z.object({
  batch: z.object({ id: z.string(), kind: z.string(), status: z.string(), movedCount: z.number() }),
  items: z.array(z.object({
    id: z.string(),
    sourcePath: z.string(),
    targetPath: z.string(),
    status: z.string(),
    restoreAvailable: z.boolean(),
    sidecars: z.array(z.object({ sourcePath: z.string(), targetPath: z.string(), status: z.string() })),
    errorMessage: z.string().nullable(),
  })),
});
type MutationResponse = z.infer<typeof MutationResponseSchema>;

async function previewOrganize(bundle: ServerBundle, payload: Record<string, unknown>): Promise<PreviewResponse> {
  const response = await bundle.app.inject({
    method: 'POST',
    url: '/api/local-folders/organize/preview',
    payload,
  });
  expect(response.statusCode).toBe(200);
  return PreviewResponseSchema.parse(response.json());
}

async function executeReadyItems(
  bundle: ServerBundle,
  preview: PreviewResponse,
  options: Record<string, unknown>,
): Promise<MutationResponse> {
  const response = await bundle.app.inject({
    method: 'POST',
    url: '/api/local-folders/organize/execute',
    payload: {
      ...options,
      items: preview.items.filter((item) => item.status === 'READY').map((item) => ({
        trackId: item.trackId,
        targetPath: item.targetPath,
        expectedFileSizeBytes: item.expectedFileSizeBytes,
        expectedModifiedAtMs: item.expectedModifiedAtMs,
      })),
    },
  });
  expect(response.statusCode).toBe(200);
  return MutationResponseSchema.parse(response.json());
}

function taggedFlac(title: string, extra: Record<string, string> = {}): Buffer {
  return buildFlac({ TITLE: title, ARTIST: 'Artist', ALBUMARTIST: 'Artist', ALBUM: 'Album', ...extra });
}

async function completedAsyncJob(bundle: ServerBundle, jobId: string): Promise<unknown> {
  const jobSchema = z.object({
    status: z.enum(['RUNNING', 'COMPLETED', 'FAILED']),
    result: z.unknown().optional(),
    error: z.string().optional(),
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const response = await bundle.app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
    const job = jobSchema.parse(response.json());
    if (job.status === 'FAILED') throw new Error(job.error ?? 'The organize job failed');
    if (job.status === 'COMPLETED') return job.result;
    await yieldImmediate();
  }
  throw new Error('The organize job did not complete');
}

describe('local folder organize HTTP API', () => {
  it('previews tag-derived paths, moves unchanged audio bytes, and restores the original path', async () => {
    const dataDir = tempDir('tunesync-organize-data-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'loose.flac');
    const audioBytes = buildFlac({
      TITLE: 'Song',
      ARTIST: 'Artist',
      ALBUMARTIST: 'Artist',
      ALBUM: 'Album',
      TRACKNUMBER: '03/12',
    });
    fs.writeFileSync(sourcePath, audioBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);

    const options = { folderIds: [folderId] };
    const previewResponse = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/preview',
      payload: options,
    });
    expect(previewResponse.statusCode).toBe(200);
    const preview = z.object({
      items: z.array(z.object({
        trackId: z.string(),
        targetPath: z.string(),
        status: z.string(),
        expectedFileSizeBytes: z.number(),
        expectedModifiedAtMs: z.number(),
      })),
    }).parse(previewResponse.json());
    expect(preview.items).toHaveLength(1);
    expect(preview.items[0]).toMatchObject({
      targetPath: path.join(musicRoot, 'Artist', 'Album', '03 - Song.flac'),
      status: 'READY',
    });

    const item = preview.items[0]!;
    const executeResponse = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/execute',
      payload: {
        ...options,
        items: [{
          trackId: item.trackId,
          targetPath: item.targetPath,
          expectedFileSizeBytes: item.expectedFileSizeBytes,
          expectedModifiedAtMs: item.expectedModifiedAtMs,
        }],
      },
    });
    expect(executeResponse.statusCode).toBe(200);
    const mutation = z.object({
      batch: z.object({ id: z.string(), status: z.string() }),
      items: z.array(z.object({ status: z.string() })),
    }).parse(executeResponse.json());
    expect(mutation.batch.status).toBe('COMPLETED');
    expect(mutation.items[0]?.status).toBe('MOVED');
    expect(fs.existsSync(sourcePath)).toBe(false);
    expect(fs.readFileSync(item.targetPath)).toEqual(audioBytes);

    const restoreResponse = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restoreResponse.statusCode).toBe(200);
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.existsSync(item.targetPath)).toBe(false);
  });

  it('requires MOVE and requires a root for Consolidate at the HTTP boundary', async () => {
    const dataDir = tempDir('tunesync-organize-contract-');
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    for (const transferMode of ['COPY', 'HARDLINK']) {
      const response = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/organize/preview',
        payload: { folderIds: ['folder'], transferMode },
      });
      expect(response.statusCode).toBe(400);
    }
    const missingRoot = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/preview',
      payload: { folderIds: ['folder'], locationMode: 'CONSOLIDATE' },
    });
    expect(missingRoot.statusCode).toBe(400);
  });

  it('supports asynchronous preview and execute job responses', async () => {
    const dataDir = tempDir('tunesync-organize-async-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const audioBytes = taggedFlac('Song');
    fs.writeFileSync(path.join(musicRoot, 'loose.flac'), audioBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>' };
    const previewStarted = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/preview',
      headers: { 'x-tunesync-async': '1' },
      payload: options,
    });
    expect(previewStarted.statusCode).toBe(202);
    const startedPreview = z.object({ jobId: z.string(), status: z.literal('RUNNING') }).parse(previewStarted.json());
    const preview = PreviewResponseSchema.parse(await completedAsyncJob(bundle, startedPreview.jobId));
    const item = preview.items[0]!;

    const executeStarted = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/execute',
      headers: { 'x-tunesync-async': '1' },
      payload: {
        ...options,
        items: [{
          trackId: item.trackId,
          targetPath: item.targetPath,
          expectedFileSizeBytes: item.expectedFileSizeBytes,
          expectedModifiedAtMs: item.expectedModifiedAtMs,
        }],
      },
    });
    expect(executeStarted.statusCode).toBe(202);
    const startedExecute = z.object({ jobId: z.string(), status: z.literal('RUNNING') }).parse(executeStarted.json());
    const mutation = MutationResponseSchema.parse(await completedAsyncJob(bundle, startedExecute.jobId));
    expect(mutation.batch.status).toBe('COMPLETED');
    expect(fs.readFileSync(item.targetPath)).toEqual(audioBytes);
  });

  it('sanitizes every rendered path segment and keeps long filenames within 180 characters', async () => {
    const dataDir = tempDir('tunesync-organize-sanitize-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    fs.writeFileSync(path.join(musicRoot, 'messy.flac'), buildFlac({
      TITLE: 'Song: /?* End.',
      ARTIST: 'Singer',
      ALBUMARTIST: 'Various/Artists.',
      ALBUM: 'Record...',
      DATE: '1998',
      DISCNUMBER: '1',
      TRACKNUMBER: '2',
    }));
    fs.writeFileSync(path.join(musicRoot, 'long.flac'), taggedFlac('L'.repeat(240)));
    fs.writeFileSync(path.join(musicRoot, 'optional.flac'), taggedFlac('-Intro-', { YEAR: '' }));
    fs.writeFileSync(path.join(musicRoot, 'underscore.flac'), taggedFlac('_Intro_'));
    fs.writeFileSync(path.join(musicRoot, 'leading-dot.flac'), taggedFlac('.Hidden'));
    fs.writeFileSync(path.join(musicRoot, 'dot-only.flac'), taggedFlac('..'));
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = {
      folderIds: [folderId],
      template: '<AlbumArtist>/<Year> - <Album>/<Disc>-<Track> - <Title> (<Format>)',
    };
    const rendered = await previewOrganize(bundle, options);
    const messy = rendered.items.find((item) => item.sourcePath.endsWith('messy.flac'))!;
    expect(messy.targetPath).toBe(path.join(musicRoot, 'VariousArtists', '1998 - Record', '01-02 - Song End. (flac).flac'));
    const longPreview = await previewOrganize(bundle, { folderIds: [folderId], template: '<Title>' });
    const longItem = longPreview.items.find((item) => item.sourcePath.endsWith('long.flac'))!;
    expect(path.basename(longItem.targetPath)).toHaveLength(180);
    expect(longItem.targetPath.endsWith('.flac')).toBe(true);
    const optionalPreview = await previewOrganize(bundle, {
      folderIds: [folderId],
      template: '<Artist> - <Year> - <Title>',
    });
    expect(optionalPreview.items.find((item) => item.sourcePath.endsWith('optional.flac'))?.targetPath)
      .toBe(path.join(musicRoot, 'Artist - -Intro-.flac'));
    const punctuationPreview = await previewOrganize(bundle, { folderIds: [folderId], template: '<Title>' });
    expect(punctuationPreview.items.find((item) => item.sourcePath.endsWith('underscore.flac'))?.targetPath)
      .toBe(path.join(musicRoot, '_Intro_.flac'));
    expect(punctuationPreview.items.find((item) => item.sourcePath.endsWith('leading-dot.flac'))?.targetPath)
      .toBe(path.join(musicRoot, '.Hidden.flac'));
    expect(punctuationPreview.items.find((item) => item.sourcePath.endsWith('dot-only.flac'))?.targetPath)
      .toBe(path.join(musicRoot, '.flac'));

    const occupiedLongTarget = path.join(musicRoot, `${'L'.repeat(176)}.flac`);
    fs.mkdirSync(occupiedLongTarget);
    const suffixed = await previewOrganize(bundle, {
      folderIds: [folderId],
      template: '<Title>',
      conflictPolicy: 'APPEND_SUFFIX',
    });
    const suffixedLongItem = suffixed.items.find((item) => item.sourcePath.endsWith('long.flac'))!;
    expect(suffixedLongItem.status).toBe('READY');
    expect(Array.from(path.basename(suffixedLongItem.targetPath)).length).toBeLessThanOrEqual(180);
    expect(path.basename(suffixedLongItem.targetPath).endsWith('.flac')).toBe(true);
    expect(fs.existsSync(suffixedLongItem.targetPath)).toBe(false);
  });

  it('skips tracks without embedded Core Tags and applies both conflict policies', async () => {
    const dataDir = tempDir('tunesync-organize-conflict-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const songBytes = taggedFlac('Song');
    fs.writeFileSync(path.join(musicRoot, 'song.flac'), songBytes);
    fs.writeFileSync(path.join(musicRoot, 'untagged.flac'), buildFlac({ ALBUM: 'Album' }));
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const conflictPath = path.join(musicRoot, 'Artist', 'Song.flac');
    fs.mkdirSync(path.dirname(conflictPath));
    fs.writeFileSync(conflictPath, Buffer.from('keep-existing'));
    const options = { folderIds: [folderId], template: '<Artist>/<Title>' };

    const skipPreview = await previewOrganize(bundle, options);
    expect(skipPreview.items.find((item) => item.sourcePath.endsWith('untagged.flac'))?.status).toBe('SKIPPED_MISSING_TAGS');
    expect(skipPreview.items.find((item) => item.sourcePath.endsWith('song.flac'))?.status).toBe('CONFLICT');

    const suffixOptions = { ...options, conflictPolicy: 'APPEND_SUFFIX' };
    const suffixPreview = await previewOrganize(bundle, suffixOptions);
    const readySong = suffixPreview.items.find((item) => item.sourcePath.endsWith('song.flac'))!;
    expect(readySong.status).toBe('READY');
    expect(readySong.targetPath).toBe(path.join(musicRoot, 'Artist', 'Song (2).flac'));
    const mutation = await executeReadyItems(bundle, suffixPreview, suffixOptions);
    expect(mutation.items[0]?.status).toBe('MOVED');
    expect(fs.readFileSync(conflictPath)).toEqual(Buffer.from('keep-existing'));
    expect(fs.readFileSync(readySong.targetPath)).toEqual(songBytes);
  });

  it('treats an independent case-folded target as a conflict on case-sensitive filesystems', async () => {
    const dataDir = tempDir('tunesync-organize-case-conflict-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    fs.writeFileSync(path.join(musicRoot, 'a.flac'), taggedFlac('A'));
    fs.writeFileSync(path.join(musicRoot, 'A.flac'), taggedFlac('Other'));
    if (!fs.readdirSync(musicRoot).includes('a.flac') || !fs.readdirSync(musicRoot).includes('A.flac')) return;

    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const preview = await previewOrganize(bundle, { folderIds: [folderId], template: '<Title>' });
    expect(preview.items.find((item) => item.sourcePath.endsWith('/a.flac'))?.status).toBe('CONFLICT');
  });

  it('moves chains, swaps, and case-only renames through the dependency planner and restores them', async () => {
    const dataDir = tempDir('tunesync-organize-planner-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const audio = new Map<string, Buffer>([
      ['A.flac', taggedFlac('B')],
      ['B.flac', taggedFlac('C')],
      ['X.flac', taggedFlac('Y')],
      ['Y.flac', taggedFlac('X')],
      ['song.flac', taggedFlac('Song')],
    ]);
    for (const [name, bytes] of audio) fs.writeFileSync(path.join(musicRoot, name), bytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>' };
    const preview = await previewOrganize(bundle, options);
    expect(preview.items).toHaveLength(audio.size);
    expect(preview.items.every((item) => item.status === 'READY')).toBe(true);
    const mutation = await executeReadyItems(bundle, preview, options);
    expect(mutation.batch.status).toBe('COMPLETED');
    expect(fs.readFileSync(path.join(musicRoot, 'B.flac'))).toEqual(audio.get('A.flac'));
    expect(fs.readFileSync(path.join(musicRoot, 'C.flac'))).toEqual(audio.get('B.flac'));
    expect(fs.readFileSync(path.join(musicRoot, 'Y.flac'))).toEqual(audio.get('X.flac'));
    expect(fs.readFileSync(path.join(musicRoot, 'X.flac'))).toEqual(audio.get('Y.flac'));
    expect(fs.readFileSync(path.join(musicRoot, 'Song.flac'))).toEqual(audio.get('song.flac'));
    expect(fs.readdirSync(musicRoot)).toContain('Song.flac');

    const restored = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restored.statusCode).toBe(200);
    const restoredMutation = MutationResponseSchema.parse(restored.json());
    expect(restoredMutation.items.map((item) => item.status)).toEqual(Array(audio.size).fill('RESTORED'));
    expect(restoredMutation.items.every((item) => item.status === 'RESTORED' && item.errorMessage === null)).toBe(true);
    expect(fs.readdirSync(musicRoot).some((name) => name.startsWith('.tunesync.stage.'))).toBe(false);
    expect(fs.readdirSync(musicRoot)).toEqual(expect.arrayContaining([...audio.keys()]));
    const restoredAudio = [...audio.keys()].map((name) => [name, fs.readFileSync(path.join(musicRoot, name))]);
    expect(restoredAudio).toEqual([...audio.entries()]);
    expect(fs.readdirSync(musicRoot)).toContain('song.flac');
  });

  it('restores a uniquely staged Sidecar after an unrelated directory blocks its planned target', async () => {
    const dataDir = tempDir('tunesync-organize-staged-sidecar-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const audioA = taggedFlac('B');
    const audioB = taggedFlac('A');
    const lyricA = Buffer.from('[00:01.00] A lyric');
    fs.writeFileSync(path.join(musicRoot, 'A.flac'), audioA);
    fs.writeFileSync(path.join(musicRoot, 'A.lrc'), lyricA);
    fs.writeFileSync(path.join(musicRoot, 'B.flac'), audioB);
    fs.mkdirSync(path.join(musicRoot, 'B.lrc'));
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>', includeSidecars: true };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    const stagedSidecar = fs.readdirSync(musicRoot).find((name) => name.startsWith('.tunesync.stage.'));
    expect(stagedSidecar).toBeDefined();
    expect(fs.statSync(path.join(musicRoot, 'B.lrc')).isDirectory()).toBe(true);
    const stagedOwner = mutation.items.find((item) => item.sourcePath.endsWith('A.flac'))!;
    expect(stagedOwner.sidecars[0]?.status).toBe('SKIPPED');
    const history = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/operations/${mutation.batch.id}` });
    expect(history.json().items.find((item: { id: string }) => item.id === stagedOwner.id).restoreAvailable).toBe(true);

    const restore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(restore.statusCode).toBe(200);
    expect(fs.readFileSync(path.join(musicRoot, 'A.flac'))).toEqual(audioA);
    expect(fs.readFileSync(path.join(musicRoot, 'A.lrc'))).toEqual(lyricA);
    expect(fs.statSync(path.join(musicRoot, 'B.lrc')).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(musicRoot, stagedSidecar!))).toBe(false);
  });

  it('restores cross-device Sidecars using their published identity after journal writes', async () => {
    const dataDir = tempDir('tunesync-organize-sidecar-identity-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'loose.flac');
    const sidecarPath = path.join(musicRoot, 'loose.lrc');
    const audioBytes = taggedFlac('Song');
    const lyricBytes = Buffer.from('[00:01.00] lyric');
    fs.writeFileSync(sourcePath, audioBytes);
    fs.writeFileSync(sidecarPath, lyricBytes);
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (source, target) => {
        if (path.basename(String(source)).startsWith('.tunesync.tmp.')) fs.linkSync(source, target);
        else throw Object.assign(new Error('cross mount'), { code: 'EXDEV' });
      },
    };
    const bundle = await buildServer({ dataDir, fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>', includeSidecars: true };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    expect(mutation.items[0]?.errorMessage).toBeNull();
    expect(mutation.items[0]).toMatchObject({ status: 'MOVED', sidecars: [{ status: 'MOVED' }] });
    const sidecarTarget = path.join(musicRoot, 'Song.lrc');
    expect(fs.readFileSync(sidecarTarget)).toEqual(lyricBytes);

    const restore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(restore.statusCode).toBe(200);
    expect(fs.readFileSync(sidecarPath)).toEqual(lyricBytes);
    expect(fs.existsSync(sidecarTarget)).toBe(false);
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
  });

  it('removes staged sources from the index and exposes Restore after publication failure', async () => {
    const dataDir = tempDir('tunesync-organize-failed-stage-index-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'song.flac');
    const targetPath = path.join(musicRoot, 'Song.flac');
    const audioBytes = taggedFlac('Song');
    fs.writeFileSync(sourcePath, audioBytes);
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (source, target) => {
        if (path.resolve(String(target)) === targetPath) throw Object.assign(new Error('injected publish failure'), { code: 'EIO' });
        fs.linkSync(source, target);
      },
    };
    const bundle = await buildServer({ dataDir, fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>' };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    expect(mutation.items[0]?.status).toBe('FAILED');
    expect(fs.existsSync(sourcePath)).toBe(false);
    const stagedPath = fs.readdirSync(musicRoot).find((name) => name.startsWith('.tunesync.stage.'));
    expect(stagedPath).toBeDefined();
    const indexed = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folderId}/tracks` });
    expect(indexed.json().tracks).toHaveLength(0);
    const history = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/operations/${mutation.batch.id}` });
    expect(history.json().items[0]?.restoreAvailable).toBe(true);

    const restore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(restore.statusCode).toBe(200);
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.existsSync(path.join(musicRoot, stagedPath!))).toBe(false);
  });

  it('does not stage a replacement that appears after Restore admission', async () => {
    const dataDir = tempDir('tunesync-organize-stage-identity-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'song.flac');
    const targetPath = path.join(musicRoot, 'Song.flac');
    const audioBytes = taggedFlac('Song');
    const replacementBytes = Buffer.from('replacement during restore planning');
    fs.writeFileSync(sourcePath, audioBytes);
    let restoreStarted = false;
    let targetIdentityReads = 0;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      lstatBigintSync: (filePath) => {
        const identity = fs.lstatSync(filePath, { bigint: true });
        if (restoreStarted && path.resolve(String(filePath)) === targetPath && ++targetIdentityReads === 2) {
          fs.unlinkSync(targetPath);
          fs.writeFileSync(targetPath, replacementBytes);
        }
        return identity;
      },
    };
    const bundle = await buildServer({ dataDir, fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>' };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    restoreStarted = true;

    const restore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(restore.statusCode).toBe(200);
    expect(fs.readFileSync(targetPath)).toEqual(replacementBytes);
    expect(fs.readdirSync(musicRoot).some((name) => name.startsWith('.tunesync.stage.'))).toBe(false);
  });

  it('does not overwrite a newer file at the original path during Restore', async () => {
    const dataDir = tempDir('tunesync-organize-restore-conflict-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'loose.flac');
    const audioBytes = taggedFlac('Song');
    const newerBytes = Buffer.from('new file created after organize');
    fs.writeFileSync(sourcePath, audioBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>' };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    const targetPath = path.join(musicRoot, 'Song.flac');
    fs.writeFileSync(sourcePath, newerBytes);

    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    const restored = MutationResponseSchema.parse(restore.json());
    expect(restored.items[0]?.status).toBe('MOVED');
    expect(restored.items[0]?.errorMessage).toBe('The original path has a newer file; the organized track was left in place.');
    expect(fs.readFileSync(sourcePath)).toEqual(newerBytes);
    expect(fs.readFileSync(targetPath)).toEqual(audioBytes);
  });

  it('consolidates, auto-registers and immediately indexes a target while rejecting unsafe roots and paths', async () => {
    const dataDir = tempDir('tunesync-organize-consolidate-');
    const musicRoot = path.join(dataDir, 'music');
    const targetRoot = path.join(dataDir, 'organized');
    const quarantineRoot = path.join(dataDir, 'quarantine');
    fs.mkdirSync(musicRoot);
    const audioBytes = taggedFlac('Song');
    fs.writeFileSync(path.join(musicRoot, 'loose.flac'), audioBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const setting = await bundle.app.inject({
      method: 'PUT',
      url: '/api/local-folders/settings',
      payload: { quarantineDir: quarantineRoot },
    });
    expect(setting.statusCode).toBe(200);
    const invalidRoot = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/preview',
      payload: { folderIds: [folderId], locationMode: 'CONSOLIDATE', targetRootPath: path.join(quarantineRoot, 'inside') },
    });
    expect(invalidRoot.statusCode).toBe(400);

    const options = {
      folderIds: [folderId],
      locationMode: 'CONSOLIDATE',
      targetRootPath: targetRoot,
      template: '<Artist>/<Title>',
    };
    const preview = await previewOrganize(bundle, options);
    expect(preview.targetFolderRegistered).toBe(false);
    const selected = preview.items[0]!;
    const traversalAttempt = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/execute',
      payload: {
        ...options,
        items: [{
          trackId: selected.trackId,
          targetPath: path.join(dataDir, 'escaped.flac'),
          expectedFileSizeBytes: selected.expectedFileSizeBytes,
          expectedModifiedAtMs: selected.expectedModifiedAtMs,
        }],
      },
    });
    expect(traversalAttempt.statusCode).toBe(400);
    expect(fs.existsSync(path.join(dataDir, 'escaped.flac'))).toBe(false);

    const mutation = await executeReadyItems(bundle, preview, options);
    const targetPath = path.join(targetRoot, 'Artist', 'Song.flac');
    expect(mutation.batch.status).toBe('COMPLETED');
    expect(fs.readFileSync(targetPath)).toEqual(audioBytes);
    expect(fs.existsSync(path.join(musicRoot, 'loose.flac'))).toBe(false);
    const foldersResponse = await bundle.app.inject({ method: 'GET', url: '/api/local-folders' });
    const registeredFolders = z.array(z.object({ id: z.string(), folderPath: z.string() })).parse(foldersResponse.json());
    const targetFolder = registeredFolders.find((folder) => folder.folderPath === targetRoot);
    expect(targetFolder).toBeDefined();
    const tracksResponse = await bundle.app.inject({
      method: 'GET',
      url: `/api/local-folders/${targetFolder!.id}/tracks`,
    });
    const tracks = z.object({ tracks: z.array(z.object({ relativePath: z.string(), title: z.string() })) }).parse(tracksResponse.json()).tracks;
    expect(tracks).toEqual([{ relativePath: path.join('Artist', 'Song.flac'), title: 'Song' }]);
  });

  it('moves only same-stem Sidecars, never overwrites them, and cleans empty child directories only', async () => {
    const dataDir = tempDir('tunesync-organize-sidecars-');
    const musicRoot = path.join(dataDir, 'music');
    const sourceDir = path.join(musicRoot, 'old-with-sidecars');
    const emptySourceDir = path.join(musicRoot, 'old-empty', 'deep');
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.mkdirSync(emptySourceDir, { recursive: true });
    const audioBytes = taggedFlac('Song');
    const cleanupBytes = taggedFlac('Clean');
    fs.writeFileSync(path.join(sourceDir, 'source.flac'), audioBytes);
    fs.writeFileSync(path.join(sourceDir, 'source.lrc'), Buffer.from('source lyric'));
    fs.writeFileSync(path.join(sourceDir, 'source.txt'), Buffer.from('source notes'));
    fs.writeFileSync(path.join(sourceDir, 'cover.jpg'), Buffer.from('shared cover'));
    fs.writeFileSync(path.join(emptySourceDir, 'cleanup.flac'), cleanupBytes);
    const targetSidecar = path.join(musicRoot, 'Song.lrc');
    fs.writeFileSync(targetSidecar, Buffer.from('keep target lyric'));
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>', cleanupEmptyDirs: true };
    const preview = await previewOrganize(bundle, options);
    expect(preview.items.every((item) => item.status === 'READY')).toBe(true);
    const mutation = await executeReadyItems(bundle, preview, options);
    const song = mutation.items.find((item) => item.targetPath.endsWith('Song.flac'))!;
    expect(song.sidecars.find((sidecar) => sidecar.targetPath.endsWith('Song.lrc'))?.status).toBe('SKIPPED');
    expect(song.sidecars.find((sidecar) => sidecar.targetPath.endsWith('Song.txt'))?.status).toBe('MOVED');
    expect(fs.readFileSync(targetSidecar)).toEqual(Buffer.from('keep target lyric'));
    expect(fs.readFileSync(path.join(sourceDir, 'source.lrc'))).toEqual(Buffer.from('source lyric'));
    expect(fs.readFileSync(path.join(musicRoot, 'Song.txt'))).toEqual(Buffer.from('source notes'));
    expect(fs.readFileSync(path.join(sourceDir, 'cover.jpg'))).toEqual(Buffer.from('shared cover'));
    expect(fs.existsSync(path.join(dataDir, 'music', 'old-empty'))).toBe(false);
    expect(fs.statSync(musicRoot).isDirectory()).toBe(true);

    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    expect(fs.readFileSync(path.join(sourceDir, 'source.flac'))).toEqual(audioBytes);
    expect(fs.readFileSync(path.join(sourceDir, 'source.txt'))).toEqual(Buffer.from('source notes'));
    expect(fs.readFileSync(path.join(sourceDir, 'source.lrc'))).toEqual(Buffer.from('source lyric'));
    expect(fs.readFileSync(targetSidecar)).toEqual(Buffer.from('keep target lyric'));
    expect(fs.readFileSync(path.join(emptySourceDir, 'cleanup.flac'))).toEqual(cleanupBytes);
    expect(fs.existsSync(path.join(musicRoot, 'Song.txt'))).toBe(false);
    expect(fs.existsSync(path.join(musicRoot, 'Song.flac'))).toBe(false);
    expect(fs.statSync(musicRoot).isDirectory()).toBe(true);
  });

  it('reconciles a crash during a swap and restores its uniquely staged file through HTTP', async () => {
    const dataDir = tempDir('tunesync-organize-reconcile-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const bytesA = taggedFlac('B');
    const bytesB = taggedFlac('A');
    const sourceA = path.join(musicRoot, 'A.flac');
    const sourceB = path.join(musicRoot, 'B.flac');
    const targetA = path.join(musicRoot, 'B.flac');
    const targetB = path.join(musicRoot, 'A.flac');
    fs.writeFileSync(sourceA, bytesA);
    fs.writeFileSync(sourceB, bytesB);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const trackRows = bundle.ctx.db.select().from(localMusicTracks).all();
    const trackA = trackRows.find((row) => row.fileName === 'A.flac')!;
    const trackB = trackRows.find((row) => row.fileName === 'B.flac')!;
    const identityA = fs.statSync(sourceA);
    const identityB = fs.statSync(sourceB);
    const stagePath = path.join(musicRoot, '.tunesync.stage.crash-owned');
    fs.renameSync(sourceA, stagePath);
    fs.renameSync(sourceB, targetB);
    const batchId = 'lopb_crash_swap';
    const now = Date.now();
    bundle.ctx.db.insert(localFileOpBatches).values({
      id: batchId,
      kind: 'ORGANIZE_RENAME',
      transferMode: 'MOVE',
      status: 'RUNNING',
      targetRootPath: null,
      optionsJson: JSON.stringify({ locationMode: 'IN_PLACE', template: '<Title>', includeSidecars: true }),
      warningsJson: '[]',
      totalItems: 2,
      movedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      restoredCount: 0,
      purgedCount: 0,
      createdAt: now,
      finishedAt: null,
    }).run();
    bundle.ctx.db.insert(localFileOpItems).values([
      {
        id: 'lopi_crash_a', batchId, folderId, folderName: 'music', sourcePath: sourceA, targetPath: targetA,
        keeperPath: null, fileSizeBytes: trackA.fileSizeBytes, modifiedAtMs: trackA.modifiedAtMs,
        contentSha256: trackA.contentSha256, inodeKey: `${identityA.dev}:${identityA.ino}`, targetInodeKey: null,
        sidecarsJson: '[]', temporaryFilesJson: JSON.stringify([{
          path: stagePath, sourcePath: sourceA, targetPath: targetA,
          device: String(identityA.dev), inode: String(identityA.ino),
          sourceDevice: String(identityA.dev), sourceInode: String(identityA.ino),
          sourceSize: identityA.size, sourceMtimeMs: identityA.mtimeMs,
        }]),
        sourceTrackIdsJson: JSON.stringify([trackA.id]), status: 'PENDING', errorMessage: null,
        createdAt: now, updatedAt: now,
      },
      {
        id: 'lopi_crash_b', batchId, folderId, folderName: 'music', sourcePath: sourceB, targetPath: targetB,
        keeperPath: null, fileSizeBytes: trackB.fileSizeBytes, modifiedAtMs: trackB.modifiedAtMs,
        contentSha256: trackB.contentSha256, inodeKey: `${identityB.dev}:${identityB.ino}`,
        targetInodeKey: `${identityB.dev}:${identityB.ino}`,
        sidecarsJson: '[]', temporaryFilesJson: '[]', sourceTrackIdsJson: JSON.stringify([trackB.id]),
        status: 'PENDING', errorMessage: null, createdAt: now, updatedAt: now,
      },
    ]).run();

    await bundle.app.close();
    bundles.pop();
    const restarted = await buildServer({ dataDir });
    bundles.push(restarted);
    const detailResponse = await restarted.app.inject({ method: 'GET', url: `/api/local-folders/operations/${batchId}` });
    const detail = z.object({
      batch: z.object({ status: z.string() }),
      items: z.array(z.object({ id: z.string(), status: z.string(), restoreAvailable: z.boolean() })),
    }).parse(detailResponse.json());
    expect(detail.batch.status).toBe('INTERRUPTED');
    expect(detail.items.find((item) => item.id === 'lopi_crash_a')).toMatchObject({ status: 'FAILED', restoreAvailable: true });
    expect(detail.items.find((item) => item.id === 'lopi_crash_b')?.status).toBe('MOVED');
    expect(fs.existsSync(stagePath)).toBe(true);

    const restoreResponse = await restarted.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${batchId}/restore`,
      payload: {},
    });
    expect(restoreResponse.statusCode).toBe(200);
    expect(fs.readFileSync(sourceA)).toEqual(bytesA);
    expect(fs.readFileSync(sourceB)).toEqual(bytesB);
    expect(fs.existsSync(stagePath)).toBe(false);
  });

  it('does not restore a replaced published target and disables history recovery for it', async () => {
    const dataDir = tempDir('tunesync-organize-target-identity-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'loose.flac');
    const audioBytes = taggedFlac('Song');
    const replacementBytes = Buffer.from('unrelated replacement');
    fs.writeFileSync(sourcePath, audioBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>' };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    const publishedPath = path.join(musicRoot, 'Song.flac');
    fs.writeFileSync(publishedPath, replacementBytes);

    const history = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/operations/${mutation.batch.id}` });
    expect(history.statusCode).toBe(200);
    expect(history.json().items[0]?.restoreAvailable).toBe(false);
    const restore = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/operations/${mutation.batch.id}/restore`,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
    expect(fs.existsSync(sourcePath)).toBe(false);
    expect(fs.readFileSync(publishedPath)).toEqual(replacementBytes);
  });

  it('retries a sidecar-only Restore without recounting already restored audio', async () => {
    const dataDir = tempDir('tunesync-organize-sidecar-retry-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'loose.flac');
    const sourceSidecar = path.join(musicRoot, 'loose.lrc');
    const audioBytes = taggedFlac('Song');
    const lyricBytes = Buffer.from('[00:01.00] lyric');
    fs.writeFileSync(sourcePath, audioBytes);
    fs.writeFileSync(sourceSidecar, lyricBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>', includeSidecars: true };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    const publishedSidecar = path.join(musicRoot, 'Song.lrc');
    const occupiedAudio = Buffer.from('new audio at original path');
    const occupiedSidecar = Buffer.from('new lyric at original path');
    fs.writeFileSync(sourcePath, occupiedAudio);
    fs.writeFileSync(sourceSidecar, occupiedSidecar);

    const firstRestore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(firstRestore.statusCode).toBe(200);
    expect(fs.readFileSync(sourcePath)).toEqual(occupiedAudio);
    expect(fs.readFileSync(sourceSidecar)).toEqual(occupiedSidecar);
    fs.unlinkSync(sourceSidecar);

    const secondRestore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(secondRestore.statusCode).toBe(200);
    expect(fs.readFileSync(sourcePath)).toEqual(occupiedAudio);
    expect(fs.readFileSync(sourceSidecar)).toEqual(lyricBytes);
    expect(fs.existsSync(publishedSidecar)).toBe(false);
    expect(secondRestore.json().batch.restoredCount).toBe(firstRestore.json().batch.restoredCount);
  });
});
