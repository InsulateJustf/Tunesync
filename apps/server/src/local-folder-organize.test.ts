import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildServer, type ServerBundle } from './app.js';
import type { LocalFileSystemAdapter } from './core/local-file-ops.js';
import { localFileOpBatches, localFileOpItems, localMusicTracks } from './db/index.js';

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

function replaceFileAtomically(filePath: string, content: Buffer | string, mtime?: Date): void {
  const tempPath = `${filePath}.replace.${process.pid}.${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(tempPath, content);
  if (mtime) fs.utimesSync(tempPath, mtime, mtime);
  fs.renameSync(tempPath, filePath);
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
  transferMode: z.enum(['MOVE', 'COPY', 'HARDLINK']),
  template: z.string(),
  targetRootPath: z.string().nullable(),
  targetFolderRegistered: z.boolean(),
  warnings: z.array(z.string()),
  readyItemsFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  items: z.array(z.object({
    trackId: z.string(),
    folderId: z.string(),
    folderName: z.string(),
    sourcePath: z.string(),
    targetPath: z.string(),
    status: z.enum(['READY', 'CONFLICT', 'SKIPPED_MISSING_TAGS', 'UNCHANGED', 'UNSUPPORTED_HARDLINK']),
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
  expect(response.statusCode, response.body).toBe(200);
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
  it('accepts a maximum-size track selection through the bounded preview route', async () => {
    const dataDir = tempDir('tunesync-organize-large-preview-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const trackIds = Array.from({ length: 100_000 }, (_, index) => `missing-track-${String(index).padStart(6, '0')}`);
    const payload = { folderIds: [folderId], trackIds };
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(1024 * 1024);

    const response = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/preview',
      payload,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: 'A selected track is not in the requested Local Music Folders',
    });
  });

  it('executes a matching compact preview and rejects a changed target fingerprint', async () => {
    const dataDir = tempDir('tunesync-organize-compact-execute-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'loose.flac');
    const audioBytes = taggedFlac('Compact Song');
    fs.writeFileSync(sourcePath, audioBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<AlbumArtist>/<Album>/<Title>' };
    const preview = await previewOrganize(bundle, options);
    expect(preview.readyItemsFingerprint).toMatch(/^[a-f0-9]{64}$/);

    const staleResponse = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/execute',
      payload: {
        folderIds: [folderId],
        template: '<Title>',
        readyItemsFingerprint: preview.readyItemsFingerprint,
      },
    });
    expect(staleResponse.statusCode).toBe(409);
    expect(staleResponse.json()).toMatchObject({
      error: 'The organize preview is stale or the requested target does not match its template.',
    });
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);

    const executeResponse = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/execute',
      payload: { ...options, readyItemsFingerprint: preview.readyItemsFingerprint },
    });
    expect(executeResponse.statusCode, executeResponse.body).toBe(200);
    const mutation = MutationResponseSchema.parse(executeResponse.json());
    expect(mutation.batch.movedCount).toBe(1);
    expect(mutation.items[0]?.targetPath).toBe(preview.items[0]?.targetPath);
    expect(fs.existsSync(sourcePath)).toBe(false);
    expect(fs.readFileSync(preview.items[0]!.targetPath)).toEqual(audioBytes);
  });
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

  it('copies a confirmed release layout without rewriting embedded tags or unselected tracks', async () => {
    const dataDir = tempDir('tunesync-organize-release-copy-');
    const musicRoot = path.join(dataDir, 'music');
    const targetRoot = path.join(dataDir, 'organized');
    fs.mkdirSync(musicRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(musicRoot, 'opening.flac');
    const echoPath = path.join(musicRoot, 'echo.flac');
    const audioBytes = buildFlac({
      TITLE: 'Opening',
      ARTIST: 'Track Performer',
      ALBUMARTIST: 'Embedded Artist',
      ALBUM: 'Embedded Album',
      TRACKNUMBER: '01',
      YEAR: '1998',
    });
    const echoBytes = taggedFlac('Echo', { TRACKNUMBER: '02' });
    fs.writeFileSync(sourcePath, audioBytes);
    fs.writeFileSync(echoPath, echoBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const tracksResponse = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folderId}/tracks` });
    const tracks = z.object({
      tracks: z.array(z.object({
        id: z.string(),
        fileName: z.string(),
        album: z.string(),
      })),
    }).parse(tracksResponse.json()).tracks;
    const openingTrack = tracks.find((track) => track.fileName === 'opening.flac');
    expect(openingTrack?.album).toBe('Embedded Album');
    expect(tracks).toHaveLength(2);

    const options = {
      folderIds: [folderId],
      trackIds: [openingTrack!.id],
      locationMode: 'CONSOLIDATE',
      transferMode: 'COPY',
      targetRootPath: targetRoot,
      template: '<AlbumArtist>/<Year> - <Album>/<Track> - <Title>',
      conflictPolicy: 'APPEND_SUFFIX',
      releaseOverride: {
        mbid: '123e4567-e89b-42d3-a456-426614174000',
        title: 'Confirmed Album',
        artist: 'Release Artist',
        year: '2024',
      },
    };
    const originalTargetPath = path.join(targetRoot, 'Release Artist', '2024 - Confirmed Album', '01 - Opening.flac');
    const existingBytes = Buffer.from('existing target must remain untouched');
    fs.mkdirSync(path.dirname(originalTargetPath), { recursive: true });
    fs.writeFileSync(originalTargetPath, existingBytes);

    const preview = await previewOrganize(bundle, options);
    expect(preview.items).toHaveLength(1);
    expect(preview.items[0]).toMatchObject({
      targetPath: path.join(targetRoot, 'Release Artist', '2024 - Confirmed Album', '01 - Opening (2).flac'),
      status: 'READY',
    });
    const planned = preview.items[0]!;
    const staleExecution = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/execute',
      payload: {
        ...options,
        releaseOverride: { ...options.releaseOverride, title: 'A Different Edition' },
        items: [{
          trackId: planned.trackId,
          targetPath: planned.targetPath,
          expectedFileSizeBytes: planned.expectedFileSizeBytes,
          expectedModifiedAtMs: planned.expectedModifiedAtMs,
        }],
      },
    });
    expect(staleExecution.statusCode).toBe(409);

    await executeReadyItems(bundle, preview, options);
    expect(fs.readFileSync(planned.targetPath)).toEqual(audioBytes);
    expect(fs.readFileSync(originalTargetPath)).toEqual(existingBytes);
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.readFileSync(echoPath)).toEqual(echoBytes);
    expect(fs.existsSync(path.join(targetRoot, 'Release Artist', '2024 - Confirmed Album', '02 - Echo.flac'))).toBe(false);

    const folderList = await bundle.app.inject({ method: 'GET', url: '/api/local-folders' });
    const targetFolder = z.array(z.object({ id: z.string(), folderPath: z.string() }))
      .parse(folderList.json())
      .find((folder) => folder.folderPath === targetRoot);
    expect(targetFolder).toBeDefined();
    const targetTracksResponse = await bundle.app.inject({
      method: 'GET',
      url: `/api/local-folders/${targetFolder!.id}/tracks`,
    });
    const targetTracks = z.object({ tracks: z.array(z.object({ album: z.string() })) })
      .parse(targetTracksResponse.json()).tracks;
    expect(targetTracks).toHaveLength(1);
    expect(targetTracks[0]?.album).toBe('Embedded Album');
  });

  it('cleans a missing release year while keeping the track performer in template paths', async () => {
    const dataDir = tempDir('tunesync-organize-release-empty-year-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    fs.writeFileSync(path.join(musicRoot, 'opening.flac'), buildFlac({
      TITLE: 'Opening',
      ARTIST: 'Track Performer',
      ALBUMARTIST: 'Embedded Artist',
      ALBUM: 'Embedded Album',
      TRACKNUMBER: '01',
    }));
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const tracksResponse = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folderId}/tracks` });
    const trackId = z.object({ tracks: z.array(z.object({ id: z.string() })) })
      .parse(tracksResponse.json()).tracks[0]!.id;

    const preview = await previewOrganize(bundle, {
      folderIds: [folderId],
      trackIds: [trackId],
      locationMode: 'CONSOLIDATE',
      transferMode: 'COPY',
      targetRootPath: path.join(dataDir, 'organized'),
      template: '<Artist>/<AlbumArtist>/<Year> - <Album>/<Track> - <Title>',
      releaseOverride: {
        mbid: '123e4567-e89b-42d3-a456-426614174000',
        title: 'Confirmed Album',
        artist: 'Release Artist',
        year: null,
      },
    });
    expect(preview.items[0]?.targetPath).toBe(path.join(
      dataDir,
      'organized',
      'Track Performer',
      'Release Artist',
      'Confirmed Album',
      '01 - Opening.flac',
    ));
  });

  it('rejects invalid release overrides and overrides without a single folder-scoped track selection', async () => {
    const dataDir = tempDir('tunesync-organize-release-validation-');
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const releaseOverride = {
      mbid: '123e4567-e89b-42d3-a456-426614174000',
      title: 'Edition',
      artist: 'Release Artist',
      year: '2024',
    };
    const base = {
      folderIds: ['folder-one'],
      trackIds: ['track-one'],
      locationMode: 'CONSOLIDATE',
      transferMode: 'COPY',
      targetRootPath: path.join(dataDir, 'organized'),
      template: '<AlbumArtist>/<Year> - <Album>/<Title>',
      releaseOverride,
    };
    const invalidPreviews: Record<string, unknown>[] = [
      { ...base, releaseOverride: { ...releaseOverride, mbid: 'not-a-uuid' } },
      { ...base, releaseOverride: { ...releaseOverride, title: `bad\0title` } },
      { ...base, releaseOverride: { ...releaseOverride, artist: ' '.repeat(1001) } },
      { ...base, releaseOverride: { ...releaseOverride, year: '2024-01-01' } },
      { ...base, trackIds: undefined },
      { ...base, folderIds: ['folder-one', 'folder-two'] },
    ];

    for (const payload of invalidPreviews) {
      const response = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/organize/preview',
        payload,
      });
      expect(response.statusCode).toBe(400);
    }

    const invalidExecution = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/execute',
      payload: {
        ...base,
        trackIds: undefined,
        items: [{
          trackId: 'track-one',
          targetPath: path.join(dataDir, 'organized', 'Release Artist', '2024 - Edition', 'Song.flac'),
          expectedFileSizeBytes: 1,
          expectedModifiedAtMs: 1,
        }],
      },
    });
    expect(invalidExecution.statusCode).toBe(400);
  });

  it('sanitizes Windows reserved device names in preview and execution paths', async () => {
    const dataDir = tempDir('tunesync-organize-reserved-names-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const fixtures = [
      {
        sourceName: 'reserved-title.flac',
        title: 'CON',
        artist: 'com1',
        album: 'NUL',
        expectedPath: path.join(musicRoot, 'NUL_', 'com1_', 'CON_.flac'),
      },
      {
        sourceName: 'reserved-prefix.flac',
        title: 'AUX.demo',
        artist: 'PRN.txt',
        album: 'LPT1',
        expectedPath: path.join(musicRoot, 'LPT1_', 'PRN_.txt', 'AUX_.demo.flac'),
      },
    ];
    for (const fixture of fixtures) {
      fs.writeFileSync(path.join(musicRoot, fixture.sourceName), taggedFlac(fixture.title, {
        ARTIST: fixture.artist,
        ALBUMARTIST: fixture.artist,
        ALBUM: fixture.album,
      }));
    }
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Album>/<Artist>/<Title>' };

    const preview = await previewOrganize(bundle, options);
    for (const fixture of fixtures) {
      expect(preview.items.find((item) => item.sourcePath.endsWith(fixture.sourceName)))
        .toMatchObject({ targetPath: fixture.expectedPath, status: 'READY' });
    }

    const mutation = await executeReadyItems(bundle, preview, options);
    for (const fixture of fixtures) {
      expect(mutation.items.find((item) => item.sourcePath.endsWith(fixture.sourceName))?.status).toBe('MOVED');
      expect(fs.readFileSync(fixture.expectedPath)).toEqual(taggedFlac(fixture.title, {
        ARTIST: fixture.artist,
        ALBUMARTIST: fixture.artist,
        ALBUM: fixture.album,
      }));
      expect(fs.existsSync(path.join(musicRoot, fixture.sourceName))).toBe(false);
    }
  });

  it('strips trailing dots from truncated directory segments in preview and execution', async () => {
    const dataDir = tempDir('tunesync-organize-truncated-directory-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'loose.flac');
    const audioBytes = taggedFlac('Song', { ALBUM: `${'a'.repeat(179)}.suffix` });
    fs.writeFileSync(sourcePath, audioBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Album>/<Title>' };

    const preview = await previewOrganize(bundle, options);
    const item = preview.items[0]!;
    const safeAlbum = 'a'.repeat(179);
    expect(item.targetPath).toBe(path.join(musicRoot, safeAlbum, 'Song.flac'));
    expect(path.basename(path.dirname(item.targetPath))).not.toMatch(/[. ]$/);

    const mutation = await executeReadyItems(bundle, preview, options);
    expect(mutation.items[0]?.status).toBe('MOVED');
    expect(fs.readFileSync(item.targetPath)).toEqual(audioBytes);
  });

  it('rejects Copy and Hardlink for In-Place preview and execution requests', async () => {
    const dataDir = tempDir('tunesync-organize-contract-');
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    for (const transferMode of ['COPY', 'HARDLINK']) {
      const preview = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/organize/preview',
        payload: { folderIds: ['folder'], locationMode: 'IN_PLACE', transferMode },
      });
      expect(preview.statusCode).toBe(400);

      const execute = await bundle.app.inject({
        method: 'POST',
        url: '/api/local-folders/organize/execute',
        payload: {
          folderIds: ['folder'],
          locationMode: 'IN_PLACE',
          transferMode,
          items: [{
            trackId: 'track',
            targetPath: '/music/target.flac',
            expectedFileSizeBytes: 1,
            expectedModifiedAtMs: 1,
          }],
        },
      });
      expect(execute.statusCode).toBe(400);
    }
    const missingRoot = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/preview',
      payload: { folderIds: ['folder'], locationMode: 'CONSOLIDATE' },
    });
    expect(missingRoot.statusCode).toBe(400);
    const missingExecuteRoot = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/execute',
      payload: {
        folderIds: ['folder'],
        locationMode: 'CONSOLIDATE',
        items: [{ trackId: 'track', targetPath: '/music/target.flac', expectedFileSizeBytes: 1, expectedModifiedAtMs: 1 }],
      },
    });
    expect(missingExecuteRoot.statusCode).toBe(400);
  });

  it.each(['COPY', 'HARDLINK'] as const)(
    'treats source-path and selected-source collisions as conflicts for %s',
    async (transferMode) => {
      const dataDir = tempDir(`tunesync-organize-${transferMode.toLowerCase()}-collisions-`);
      const musicRoot = path.join(dataDir, 'music');
      fs.mkdirSync(musicRoot);
      fs.writeFileSync(path.join(musicRoot, 'A.flac'), taggedFlac('B'));
      fs.writeFileSync(path.join(musicRoot, 'B.flac'), taggedFlac('C'));
      fs.writeFileSync(path.join(musicRoot, 'same.flac'), taggedFlac('same'));
      const bundle = await buildServer({ dataDir });
      bundles.push(bundle);
      const folderId = await registerFolder(bundle, musicRoot);
      const options = {
        folderIds: [folderId],
        locationMode: 'CONSOLIDATE',
        targetRootPath: musicRoot,
        template: '<Title>',
        transferMode,
      };

      const skipped = await previewOrganize(bundle, options);
      expect(skipped.items.find((item) => item.sourcePath.endsWith('/A.flac')))
        .toMatchObject({ targetPath: path.join(musicRoot, 'B.flac'), status: 'CONFLICT' });
      expect(skipped.items.find((item) => item.sourcePath.endsWith('/same.flac')))
        .toMatchObject({ targetPath: path.join(musicRoot, 'same.flac'), status: 'CONFLICT' });
      expect(skipped.items.find((item) => item.sourcePath.endsWith('/B.flac'))?.status).toBe('READY');

      const appended = await previewOrganize(bundle, { ...options, conflictPolicy: 'APPEND_SUFFIX' });
      expect(appended.items.find((item) => item.sourcePath.endsWith('/A.flac')))
        .toMatchObject({ targetPath: path.join(musicRoot, 'B (2).flac'), status: 'READY' });
      expect(appended.items.find((item) => item.sourcePath.endsWith('/same.flac')))
        .toMatchObject({ targetPath: path.join(musicRoot, 'same (2).flac'), status: 'READY' });
    },
  );

  it.each(['COPY', 'HARDLINK'] as const)(
    'reports an existing same-inode target as a conflict for %s',
    async (transferMode) => {
      const dataDir = tempDir(`tunesync-organize-${transferMode.toLowerCase()}-hardlink-collision-`);
      const musicRoot = path.join(dataDir, 'music');
      const targetRoot = path.join(dataDir, 'organized');
      fs.mkdirSync(musicRoot);
      fs.mkdirSync(targetRoot);
      const sourcePath = path.join(musicRoot, 'Song.flac');
      const targetPath = path.join(targetRoot, 'Artist', 'Song.flac');
      fs.writeFileSync(sourcePath, taggedFlac('Song'));
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.linkSync(sourcePath, targetPath);
      const bundle = await buildServer({ dataDir });
      bundles.push(bundle);
      const folderId = await registerFolder(bundle, musicRoot);

      const preview = await previewOrganize(bundle, {
        folderIds: [folderId],
        locationMode: 'CONSOLIDATE',
        targetRootPath: targetRoot,
        template: '<Artist>/<Title>',
        transferMode,
      });
      expect(preview.items[0]).toMatchObject({ targetPath, status: 'CONFLICT' });
    },
  );

  it('preflights each selected hardlink against its rendered destination and reports unsupported links without fallback', async () => {
    const dataDir = tempDir('tunesync-organize-hardlink-preflight-');
    const musicRoot = path.join(dataDir, 'music');
    const targetRoot = path.join(dataDir, 'organized');
    fs.mkdirSync(musicRoot);
    fs.mkdirSync(targetRoot);
    fs.writeFileSync(path.join(musicRoot, 'one.flac'), taggedFlac('One'));
    fs.writeFileSync(path.join(musicRoot, 'two.flac'), taggedFlac('Two'));
    const unsupportedFs: Partial<LocalFileSystemAdapter> = {
      linkSync: () => {
        throw Object.assign(new Error('hardlinks unavailable'), { code: 'EPERM' });
      },
    };
    const unsupportedBundle = await buildServer({ dataDir: path.join(dataDir, 'unsupported'), fileSystem: unsupportedFs });
    bundles.push(unsupportedBundle);
    const unsupportedFolderId = await registerFolder(unsupportedBundle, musicRoot);
    const unsupported = await previewOrganize(unsupportedBundle, {
      folderIds: [unsupportedFolderId],
      locationMode: 'CONSOLIDATE',
      targetRootPath: targetRoot,
      template: '<Title>',
      transferMode: 'HARDLINK',
    });
    expect(unsupported.items.map((item) => item.status)).toEqual(['UNSUPPORTED_HARDLINK', 'UNSUPPORTED_HARDLINK']);
    expect(unsupported.items.every(
      (item) => item.reason === 'The target filesystem does not permit hardlinks (EPERM).',
    )).toBe(true);
    expect(fs.readdirSync(musicRoot).sort()).toEqual(['one.flac', 'two.flac']);
    expect(fs.readdirSync(targetRoot)).toEqual([]);
    expect(fs.existsSync(path.join(targetRoot, 'One.flac'))).toBe(false);
    expect(fs.existsSync(path.join(targetRoot, 'Two.flac'))).toBe(false);

    const crossMountDataDir = tempDir('tunesync-organize-hardlink-cross-mount-');
    const crossMusicRoot = path.join(crossMountDataDir, 'music');
    const crossTargetRoot = path.join(crossMountDataDir, 'organized');
    const crossTargetDirectory = path.join(crossTargetRoot, 'Album');
    fs.mkdirSync(crossMusicRoot);
    fs.mkdirSync(crossTargetDirectory, { recursive: true });
    fs.writeFileSync(path.join(crossMusicRoot, 'cross.flac'), taggedFlac('Cross'));
    const crossMountFs: Partial<LocalFileSystemAdapter> = {
      statSync: (filePath) => {
        const stats = fs.statSync(filePath);
        return path.resolve(String(filePath)) === path.resolve(crossTargetDirectory)
          ? Object.assign(stats, { dev: stats.dev + 1 })
          : stats;
      },
      statBigintSync: (filePath) => {
        const stats = fs.statSync(filePath, { bigint: true });
        return path.resolve(String(filePath)) === path.resolve(crossTargetDirectory)
          ? Object.assign(stats, { dev: stats.dev + 1n })
          : stats;
      },
    };
    const crossMountBundle = await buildServer({ dataDir: path.join(crossMountDataDir, 'db'), fileSystem: crossMountFs });
    bundles.push(crossMountBundle);
    const crossFolderId = await registerFolder(crossMountBundle, crossMusicRoot);
    const crossMount = await previewOrganize(crossMountBundle, {
      folderIds: [crossFolderId],
      locationMode: 'CONSOLIDATE',
      targetRootPath: crossTargetRoot,
      template: 'Album/<Title>',
      transferMode: 'HARDLINK',
    });
    expect(crossMount.items[0]).toMatchObject({
      status: 'UNSUPPORTED_HARDLINK',
      reason: 'Source and target are on different filesystems.',
    });
    expect(fs.existsSync(path.join(crossTargetRoot, 'Cross.flac'))).toBe(false);
  });

  it.each([
    { blockedSource: 'Song.flac', expectedStatus: 'UNSUPPORTED_HARDLINK' },
    { blockedSource: 'cover.jpg', expectedStatus: 'READY' },
  ])('checks the selected source file even when an unrelated cover has different link permissions', async ({ blockedSource, expectedStatus }) => {
    const dataDir = tempDir('tunesync-organize-hardlink-selected-source-');
    const musicRoot = path.join(dataDir, 'music');
    const targetRoot = path.join(dataDir, 'organized');
    fs.mkdirSync(musicRoot, { recursive: true });
    fs.mkdirSync(targetRoot);
    fs.writeFileSync(path.join(musicRoot, 'cover.jpg'), Buffer.from('cover'));
    fs.writeFileSync(path.join(musicRoot, 'Song.flac'), taggedFlac('Song'));
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      readdirSync: (directory) => path.resolve(String(directory)) === path.resolve(musicRoot)
        ? ['cover.jpg', 'Song.flac']
        : fs.readdirSync(String(directory)),
      linkSync: (sourcePath, targetPath) => {
        if (path.basename(String(sourcePath)) === blockedSource) {
          throw Object.assign(new Error('hardlinks unavailable for this source'), { code: 'EPERM' });
        }
        fs.linkSync(sourcePath, targetPath);
      },
    };
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'db'), fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);

    const preview = await previewOrganize(bundle, {
      folderIds: [folderId],
      locationMode: 'CONSOLIDATE',
      targetRootPath: targetRoot,
      template: '<Title>',
      transferMode: 'HARDLINK',
    });

    expect(preview.items[0]?.status).toBe(expectedStatus);
    if (expectedStatus === 'UNSUPPORTED_HARDLINK') {
      expect(preview.items[0]?.reason).toBe('The target filesystem does not permit hardlinks (EPERM).');
    }
    expect(fs.readdirSync(targetRoot)).toEqual([]);
    expect(fs.readdirSync(musicRoot).sort()).toEqual(['Song.flac', 'cover.jpg']);
  });

  it('rejects a Copy execution when its preview target becomes occupied', async () => {
    const dataDir = tempDir('tunesync-organize-copy-stale-preview-');
    const musicRoot = path.join(dataDir, 'music');
    const targetRoot = path.join(dataDir, 'organized');
    fs.mkdirSync(musicRoot);
    fs.mkdirSync(targetRoot);
    const sourcePath = path.join(musicRoot, 'loose.flac');
    const audioBytes = taggedFlac('Song');
    fs.writeFileSync(sourcePath, audioBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = {
      folderIds: [folderId],
      locationMode: 'CONSOLIDATE',
      targetRootPath: targetRoot,
      template: '<Title>',
      transferMode: 'COPY',
    };
    const preview = await previewOrganize(bundle, options);
    const planned = preview.items[0]!;
    expect(planned.status).toBe('READY');
    const replacement = Buffer.from('created after preview');
    fs.writeFileSync(planned.targetPath, replacement);

    const execute = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/execute',
      payload: {
        ...options,
        items: [{
          trackId: planned.trackId,
          targetPath: planned.targetPath,
          expectedFileSizeBytes: planned.expectedFileSizeBytes,
          expectedModifiedAtMs: planned.expectedModifiedAtMs,
        }],
      },
    });
    expect(execute.statusCode).toBe(409);
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.readFileSync(planned.targetPath)).toEqual(replacement);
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
    fs.writeFileSync(path.join(musicRoot, 'missing-year-period.flac'), taggedFlac('Title.with.dot'));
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
    const periodPreview = await previewOrganize(bundle, {
      folderIds: [folderId],
      template: '<Artist>.<Year>.<Title>',
    });
    expect(periodPreview.items.find((item) => item.sourcePath.endsWith('missing-year-period.flac'))?.targetPath)
      .toBe(path.join(musicRoot, 'Artist.Title.with.dot.flac'));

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

  it('restores an unjournaled stage left by a rename-fallback interruption', async () => {
    const dataDir = tempDir('tunesync-organize-unjournaled-stage-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'song.flac');
    const publishedPath = path.join(musicRoot, 'Song.flac');
    const audioBytes = taggedFlac('Song');
    fs.writeFileSync(sourcePath, audioBytes);
    let failAfterStageRename = true;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (source, target) => {
        if (path.basename(String(target)).startsWith('.tunesync.stage.')) {
          throw Object.assign(new Error('link denied'), { code: 'EPERM' });
        }
        if (path.basename(String(source)).startsWith('.tunesync.stage.') && path.resolve(String(target)) === publishedPath) {
          throw Object.assign(new Error('publish interrupted'), { code: 'EIO' });
        }
        fs.linkSync(source, target);
      },
      lstatBigintSync: (filePath) => {
        const identity = fs.lstatSync(filePath, { bigint: true });
        if (failAfterStageRename && path.basename(String(filePath)).startsWith('.tunesync.stage.')) {
          failAfterStageRename = false;
          throw Object.assign(new Error('interrupted after fallback rename'), { code: 'EIO' });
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
    expect(mutation.items[0]?.status).toBe('FAILED');
    expect(fs.existsSync(sourcePath)).toBe(false);
    const stage = fs.readdirSync(musicRoot).find((name) => name.startsWith('.tunesync.stage.'));
    expect(stage).toBeDefined();
    const history = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/operations/${mutation.batch.id}` });
    expect(history.statusCode).toBe(200);
    expect(history.json().items[0].restoreAvailable).toBe(true);

    const restore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(restore.statusCode).toBe(200);
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.existsSync(path.join(musicRoot, stage!))).toBe(false);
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
          replaceFileAtomically(targetPath, replacementBytes);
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

  it('recognizes directory aliases and distinguishes case-only roots by filesystem identity', async () => {
    const dataDir = tempDir('tunesync-organize-root-identity-');
    const sourceRoot = path.join(dataDir, 'Music');
    const aliasRoot = path.join(dataDir, 'Music-alias');
    fs.mkdirSync(sourceRoot);
    fs.writeFileSync(path.join(sourceRoot, 'alias.flac'), taggedFlac('NewAlias'));
    fs.symlinkSync(sourceRoot, aliasRoot, 'dir');
    const bundle = await buildServer({ dataDir: path.join(dataDir, 'alias-data') });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceRoot);
    const options = {
      folderIds: [folderId],
      locationMode: 'CONSOLIDATE',
      targetRootPath: aliasRoot,
      template: '<Title>',
    };
    const aliasPreview = await previewOrganize(bundle, options);
    expect(aliasPreview.targetFolderRegistered).toBe(true);
    const aliasMutation = await executeReadyItems(bundle, aliasPreview, options);
    expect(aliasMutation.batch.status, JSON.stringify(aliasMutation)).toBe('COMPLETED');
    expect(bundle.localFolderService.listFolders()).toHaveLength(1);

    const caseRoot = path.join(dataDir, 'case-data');
    const upperRoot = path.join(caseRoot, 'Music');
    const lowerRoot = path.join(caseRoot, 'music');
    fs.mkdirSync(upperRoot, { recursive: true });
    fs.mkdirSync(lowerRoot, { recursive: true });
    if (fs.statSync(upperRoot, { bigint: true }).ino === fs.statSync(lowerRoot, { bigint: true }).ino) return;
    fs.writeFileSync(path.join(upperRoot, 'distinct.flac'), taggedFlac('Distinct'));
    const secondBundle = await buildServer({ dataDir: path.join(caseRoot, 'server-data') });
    bundles.push(secondBundle);
    const upperId = await registerFolder(secondBundle, upperRoot);
    const caseOptions = {
      folderIds: [upperId],
      locationMode: 'CONSOLIDATE',
      targetRootPath: lowerRoot,
      template: '<Title>',
      registerTargetFolderIfMissing: true,
    };
    const casePreview = await previewOrganize(secondBundle, caseOptions);
    expect(casePreview.targetFolderRegistered).toBe(false);
    const caseMutation = await executeReadyItems(secondBundle, casePreview, caseOptions);
    expect(caseMutation.batch.status).toBe('COMPLETED');
    const registered = secondBundle.localFolderService.listFolders();
    expect(registered).toHaveLength(2);
    const targetFolder = registered.find((folder) => folder.folderPath === lowerRoot)!;
    const indexed = await secondBundle.app.inject({ method: 'GET', url: `/api/local-folders/${targetFolder.id}/tracks` });
    expect(indexed.json().tracks.map((track: { title: string }) => track.title)).toEqual(['Distinct']);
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

  it('assigns a shared same-stem Sidecar to one deterministic audio item before journaling', async () => {
    const dataDir = tempDir('tunesync-organize-shared-sidecar-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const flacPath = path.join(musicRoot, 'song.flac');
    const mp3Path = path.join(musicRoot, 'song.mp3');
    const sidecarPath = path.join(musicRoot, 'song.lrc');
    fs.writeFileSync(flacPath, taggedFlac('Flac title'));
    fs.writeFileSync(mp3Path, buildMp3({ TIT2: 'MP3 title', TPE1: 'Artist', TALB: 'Album' }));
    const lyricBytes = Buffer.from('[00:01.00] shared lyric');
    fs.writeFileSync(sidecarPath, lyricBytes);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>', includeSidecars: true };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    expect(mutation.batch.status).toBe('COMPLETED');
    expect(mutation.items.filter((item) => item.sidecars.some((sidecar) => sidecar.status === 'MOVED'))).toHaveLength(1);
    expect(fs.readFileSync(path.join(musicRoot, 'Flac title.lrc'))).toEqual(lyricBytes);
    expect(fs.existsSync(path.join(musicRoot, 'MP3 title.lrc'))).toBe(false);
    expect(fs.existsSync(sidecarPath)).toBe(false);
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

  it('retries cross-directory reverse stages from History without moving the restored counterpart', async () => {
    const dataDir = tempDir('tunesync-organize-reverse-stage-');
    const musicRoot = path.join(dataDir, 'music');
    const firstDir = path.join(musicRoot, 'one');
    const secondDir = path.join(musicRoot, 'two');
    fs.mkdirSync(firstDir, { recursive: true });
    fs.mkdirSync(secondDir, { recursive: true });
    const sourceA = path.join(firstDir, 'Alpha.flac');
    const sourceB = path.join(secondDir, 'Beta.flac');
    const sidecarA = path.join(firstDir, 'Alpha.lrc');
    const sidecarB = path.join(secondDir, 'Beta.lrc');
    const bytesA = taggedFlac('Beta', { ALBUM: 'two' });
    const bytesB = taggedFlac('Alpha', { ALBUM: 'one' });
    const lyricA = Buffer.from('[00:01.00] lyric A');
    const lyricB = Buffer.from('[00:02.00] lyric B');
    fs.writeFileSync(sourceA, bytesA);
    fs.writeFileSync(sourceB, bytesB);
    fs.writeFileSync(sidecarA, lyricA);
    fs.writeFileSync(sidecarB, lyricB);
    let failReversePublish = false;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (source, target) => {
        if (failReversePublish && [sourceA, sidecarA].includes(path.resolve(String(target))) &&
          path.basename(String(source)).startsWith('.tunesync.stage.')) {
          throw Object.assign(new Error('injected reverse publish failure'), { code: 'EIO' });
        }
        fs.linkSync(source, target);
      },
    };
    const bundle = await buildServer({ dataDir, fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Album>/<Title>', includeSidecars: true };
    const preview = await previewOrganize(bundle, options);
    expect(preview.items.every((item) => item.status === 'READY')).toBe(true);
    const mutation = await executeReadyItems(bundle, preview, options);
    const itemA = mutation.items.find((item) => item.sourcePath === sourceA)!;
    const itemB = mutation.items.find((item) => item.sourcePath === sourceB)!;
    const earlier = Date.now() - 10;
    bundle.ctx.sqlite.prepare('UPDATE local_file_op_items SET created_at = ? WHERE id = ?').run(earlier, itemA.id);
    bundle.ctx.sqlite.prepare('UPDATE local_file_op_items SET created_at = ? WHERE id = ?').run(earlier + 1, itemB.id);
    failReversePublish = true;

    const firstRestore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(firstRestore.statusCode).toBe(200);
    expect(fs.readFileSync(sourceB)).toEqual(bytesB);
    expect(fs.readFileSync(path.join(secondDir, 'Beta.flac'))).toEqual(bytesB);
    expect(fs.readFileSync(sidecarB)).toEqual(lyricB);
    expect(fs.readFileSync(path.join(secondDir, 'Beta.lrc'))).toEqual(lyricB);
    expect(fs.existsSync(sourceA)).toBe(false);
    const ownedStages = fs.readdirSync(secondDir).filter((name) => name.startsWith('.tunesync.stage.'));
    expect(ownedStages).toHaveLength(2);
    const itemRow = bundle.ctx.sqlite.prepare('SELECT temporary_files_json FROM local_file_op_items WHERE id = ?')
      .get(itemA.id) as { temporary_files_json: string };
    const stageJournal = JSON.parse(itemRow.temporary_files_json) as Array<Record<string, string>>;
    const staleStage = {
      ...stageJournal[0]!,
      path: path.join(firstDir, '.tunesync.stage.stale'),
      sourcePath: itemA.sourcePath,
      targetPath: itemA.targetPath,
      device: '0',
      inode: '0',
    };
    bundle.ctx.sqlite.prepare('UPDATE local_file_op_items SET temporary_files_json = ? WHERE id = ?')
      .run(JSON.stringify([staleStage, ...stageJournal]), itemA.id);
    const history = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/operations/${mutation.batch.id}` });
    expect(history.json().items.find((item: { id: string }) => item.id === itemA.id).restoreAvailable).toBe(true);
    const indexed = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folderId}/tracks` });
    expect(indexed.json().tracks.map((track: { title: string }) => track.title)).toEqual(['Alpha']);

    failReversePublish = false;
    const retry = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(retry.statusCode).toBe(200);
    expect(fs.readFileSync(sourceA)).toEqual(bytesA);
    expect(fs.readFileSync(sourceB)).toEqual(bytesB);
    expect(fs.readFileSync(sidecarA)).toEqual(lyricA);
    expect(fs.readFileSync(sidecarB)).toEqual(lyricB);
    expect(ownedStages.every((name) => !fs.existsSync(path.join(secondDir, name)))).toBe(true);
    const finalIndex = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folderId}/tracks` });
    expect(finalIndex.json().tracks.map((track: { title: string }) => track.title).sort()).toEqual(['Alpha', 'Beta']);
  });

  it('cleans the published-path index after a reverse stage was unlinked before index cleanup', async () => {
    const dataDir = tempDir('tunesync-organize-reverse-index-race-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const probeA = path.join(musicRoot, 'case-probe');
    const probeB = path.join(musicRoot, 'CASE-PROBE');
    fs.writeFileSync(probeA, 'a');
    fs.writeFileSync(probeB, 'b');
    if (!fs.readdirSync(musicRoot).includes('case-probe') || !fs.readdirSync(musicRoot).includes('CASE-PROBE')) return;

    const sourcePath = path.join(musicRoot, 'song.flac');
    const targetPath = path.join(musicRoot, 'Song.flac');
    const audioBytes = taggedFlac('Song');
    const blockerBytes = Buffer.from('unrelated original-path file');
    fs.writeFileSync(sourcePath, audioBytes);
    fs.unlinkSync(probeA);
    fs.unlinkSync(probeB);
    let restoreStarted = false;
    let injected = false;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      unlinkSync: (filePath) => {
        if (restoreStarted && !injected && path.resolve(String(filePath)) === targetPath) {
          fs.unlinkSync(filePath);
          fs.writeFileSync(sourcePath, blockerBytes);
          injected = true;
          throw Object.assign(new Error('interrupted after reverse stage unlink'), { code: 'EIO' });
        }
        fs.unlinkSync(filePath);
      },
    };
    const bundle = await buildServer({ dataDir, fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>' };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    restoreStarted = true;

    const firstRestore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(firstRestore.statusCode).toBe(200);
    expect(fs.readFileSync(sourcePath)).toEqual(blockerBytes);
    const reverseStage = fs.readdirSync(musicRoot).find((name) => name.startsWith('.tunesync.stage.'));
    expect(reverseStage).toBeDefined();
    const indexedBeforeRetry = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folderId}/tracks` });
    expect(indexedBeforeRetry.json().tracks).toHaveLength(1);

    fs.unlinkSync(sourcePath);
    const retry = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(retry.statusCode).toBe(200);
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.existsSync(targetPath)).toBe(false);
    expect(fs.existsSync(path.join(musicRoot, reverseStage!))).toBe(false);
    const indexedAfterRetry = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folderId}/tracks` });
    expect(indexedAfterRetry.json().tracks).toHaveLength(1);
    expect(indexedAfterRetry.json().tracks[0].title).toBe('Song');
  });

  it('keeps operation history readable when one target parent becomes a file', async () => {
    const dataDir = tempDir('tunesync-organize-parent-replaced-');
    const sourceRoot = path.join(dataDir, 'music');
    const targetRoot = path.join(dataDir, 'organized');
    const firstSource = path.join(sourceRoot, 'first');
    const secondSource = path.join(sourceRoot, 'second');
    fs.mkdirSync(firstSource, { recursive: true });
    fs.mkdirSync(secondSource, { recursive: true });
    const firstAudio = taggedFlac('One', { ALBUM: 'First' });
    const secondAudio = taggedFlac('Two', { ALBUM: 'Second' });
    fs.writeFileSync(path.join(firstSource, 'one.flac'), firstAudio);
    fs.writeFileSync(path.join(secondSource, 'two.flac'), secondAudio);
    const bundle = await buildServer({ dataDir });
    bundles.push(bundle);
    const firstFolderId = await registerFolder(bundle, firstSource);
    const secondFolderId = await registerFolder(bundle, secondSource);
    const options = {
      folderIds: [firstFolderId, secondFolderId],
      locationMode: 'CONSOLIDATE',
      targetRootPath: targetRoot,
      template: '<Album>/<Title>',
    };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    const firstTarget = path.join(targetRoot, 'First', 'One.flac');
    const movedTarget = path.join(targetRoot, 'One.saved');
    fs.renameSync(firstTarget, movedTarget);
    fs.rmdirSync(path.dirname(firstTarget));
    fs.writeFileSync(path.dirname(firstTarget), Buffer.from('unavailable directory'));

    const history = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/operations/${mutation.batch.id}` });
    expect(history.statusCode).toBe(200);
    expect(history.json().items.find((item: { targetPath: string }) => item.targetPath === firstTarget).restoreAvailable).toBe(false);
    expect(history.json().items.find((item: { targetPath: string }) => item.targetPath.endsWith('Second/Two.flac')).restoreAvailable).toBe(true);
    const restore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(restore.statusCode).toBe(200);
    expect(fs.existsSync(path.join(firstSource, 'one.flac'))).toBe(false);
    expect(fs.readFileSync(path.join(secondSource, 'two.flac'))).toEqual(secondAudio);
    expect(restore.json().batch.warnings).toContain('The organized track is missing or changed; it was not restored.');
  });

  it('does not restore a replaced published target and disables history Restore for it', async () => {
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

  it('preserves same-size same-mtime audio and Sidecar replacements during final Restore lookup', async () => {
    const dataDir = tempDir('tunesync-organize-final-restore-race-');
    const sourceDir = path.join(dataDir, 'music', 'album');
    const targetRoot = path.join(dataDir, 'organized');
    fs.mkdirSync(sourceDir, { recursive: true });
    const sourceAudio = path.join(sourceDir, 'loose.flac');
    const sourceSidecar = path.join(sourceDir, 'loose.lrc');
    const targetAudio = path.join(targetRoot, 'Song.flac');
    const targetSidecar = path.join(targetRoot, 'Song.lrc');
    const audioBytes = taggedFlac('Song');
    const sidecarBytes = Buffer.from('[00:01.00] lyric');
    const replacementAudio = Buffer.alloc(audioBytes.length, 0x41);
    const replacementSidecar = Buffer.alloc(sidecarBytes.length, 0x42);
    fs.writeFileSync(sourceAudio, audioBytes);
    fs.writeFileSync(sourceSidecar, sidecarBytes);
    const stableTime = new Date(1_700_000_000_000);
    fs.utimesSync(sourceAudio, stableTime, stableTime);
    fs.utimesSync(sourceSidecar, stableTime, stableTime);
    let restoreStarted = false;
    let destinationWalks = 0;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      readdirSync: (directory) => {
        if (restoreStarted && path.resolve(String(directory)) === sourceDir) {
          destinationWalks += 1;
          if (destinationWalks === 3) {
            replaceFileAtomically(targetAudio, replacementAudio, stableTime);
          } else if (destinationWalks === 4) {
            replaceFileAtomically(targetSidecar, replacementSidecar, stableTime);
          }
        }
        return fs.readdirSync(directory);
      },
    };
    const bundle = await buildServer({ dataDir, fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, sourceDir);
    const options = {
      folderIds: [folderId],
      locationMode: 'CONSOLIDATE',
      targetRootPath: targetRoot,
      template: '<Title>',
      includeSidecars: true,
    };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    restoreStarted = true;

    const restore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(restore.statusCode).toBe(200);
    expect(fs.readFileSync(targetAudio)).toEqual(replacementAudio);
    expect(fs.readFileSync(targetSidecar)).toEqual(replacementSidecar);
    expect(fs.existsSync(sourceAudio)).toBe(false);
    expect(fs.existsSync(sourceSidecar)).toBe(false);
  });

  it('retries an identity-owned failed Sidecar after audio has already been restored', async () => {
    const dataDir = tempDir('tunesync-organize-failed-sidecar-retry-');
    const musicRoot = path.join(dataDir, 'music');
    fs.mkdirSync(musicRoot);
    const sourcePath = path.join(musicRoot, 'loose.flac');
    const sourceSidecar = path.join(musicRoot, 'loose.lrc');
    const targetSidecar = path.join(musicRoot, 'Song.lrc');
    const audioBytes = taggedFlac('Song');
    const lyricBytes = Buffer.from('[00:01.00] lyric');
    fs.writeFileSync(sourcePath, audioBytes);
    fs.writeFileSync(sourceSidecar, lyricBytes);
    let failSidecarRestore = false;
    const fileSystem: Partial<LocalFileSystemAdapter> = {
      linkSync: (source, target) => {
        if (failSidecarRestore && path.resolve(String(target)) === sourceSidecar) {
          throw Object.assign(new Error('injected Sidecar failure'), { code: 'EIO' });
        }
        fs.linkSync(source, target);
      },
    };
    const bundle = await buildServer({ dataDir, fileSystem });
    bundles.push(bundle);
    const folderId = await registerFolder(bundle, musicRoot);
    const options = { folderIds: [folderId], template: '<Title>', includeSidecars: true };
    const preview = await previewOrganize(bundle, options);
    const mutation = await executeReadyItems(bundle, preview, options);
    failSidecarRestore = true;
    const firstRestore = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(firstRestore.statusCode).toBe(200);
    expect(firstRestore.json().items[0]).toMatchObject({ status: 'RESTORED', sidecars: [{ status: 'FAILED' }] });
    expect(fs.readFileSync(sourcePath)).toEqual(audioBytes);
    expect(fs.readFileSync(targetSidecar)).toEqual(lyricBytes);
    const history = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/operations/${mutation.batch.id}` });
    expect(history.json().items[0].restoreAvailable).toBe(true);

    failSidecarRestore = false;
    const retry = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/operations/${mutation.batch.id}/restore`, payload: {} });
    expect(retry.statusCode).toBe(200);
    expect(fs.readFileSync(sourceSidecar)).toEqual(lyricBytes);
    expect(fs.existsSync(targetSidecar)).toBe(false);
    expect(retry.json().batch.restoredCount).toBe(firstRestore.json().batch.restoredCount);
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
