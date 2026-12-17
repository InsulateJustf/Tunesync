import { once } from 'node:events';
import fs from 'node:fs';
import http, { type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildServer, type ServerBundle } from './app.js';
import { encryptJson } from './db/crypto.js';
import { appSettings } from './db/index.js';

const bundles: ServerBundle[] = [];
const tempDirs: string[] = [];
const musicBrainzServers: Server[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createFixture(options: { scanImmediately?: boolean; registeredPath?: string } = {}) {
  const dataDir = tempDir('tunesync-local-browser-data-');
  const root = tempDir('tunesync-local-browser-root-');
  const bundle = await buildServer({ dataDir, enableScheduler: false });
  bundles.push(bundle);
  const created = await bundle.app.inject({
    method: 'POST',
    url: '/api/local-folders',
    payload: {
      name: 'Browser root',
      folderPath: options.registeredPath ?? root,
      scanImmediately: options.scanImmediately ?? false,
    },
  });
  expect(created.statusCode).toBe(201);
  return { bundle, dataDir, root, folder: created.json().folder as { id: string; trackCount: number } };
}

function entriesUrl(folderId: string, relativePath = '', page = 1): string {
  const query = new URLSearchParams({ relativePath, page: String(page) });
  return `/api/local-folders/${encodeURIComponent(folderId)}/entries?${query.toString()}`;
}

function extractSessionCookie(setCookie: string | string[] | undefined): string {
  const cookies = Array.isArray(setCookie) ? setCookie : [setCookie ?? ''];
  const sessionCookie = cookies.find((cookie) => cookie.startsWith('tunesync_session='));
  if (!sessionCookie) throw new Error('Missing Tunesync session cookie');
  return sessionCookie.split(';')[0]!;
}

function buildFlac(tags: Record<string, string>): Buffer {
  const streamInfo = Buffer.alloc(34);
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

async function startMusicBrainzStub(
  handler: (requestUrl: URL) => { statusCode?: number; body: unknown },
): Promise<void> {
  const server = http.createServer((request, response) => {
    const requestUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`);
    const result = handler(requestUrl);
    response.statusCode = result.statusCode ?? 200;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(result.body));
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('MusicBrainz test server did not bind a TCP port');
  vi.stubEnv('MUSICBRAINZ_API_BASE', `http://127.0.0.1:${address.port}/ws/2`);
  musicBrainzServers.push(server);
}

afterEach(async () => {
  for (const server of musicBrainzServers.splice(0)) {
    const closed = once(server, 'close');
    server.close();
    await closed;
  }
  vi.unstubAllEnvs();
  await Promise.all(bundles.splice(0).map((bundle) => bundle.app.close()));
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('Local Music Folder filesystem browser', () => {
  it('lists real mixed directory entries without indexing them', async () => {
    const outside = tempDir('tunesync-local-browser-outside-');
    const { bundle, root, folder } = await createFixture();
    fs.mkdirSync(path.join(root, 'Empty'));
    fs.mkdirSync(path.join(root, 'Disc 10'));
    fs.mkdirSync(path.join(root, 'Disc 2'));
    fs.writeFileSync(path.join(root, '._Song1.flac'), 'sidecar');
    fs.writeFileSync(path.join(root, 'notes.pdf'), 'document');
    fs.writeFileSync(path.join(root, 'track.flac'), 'audio');
    fs.symlinkSync(outside, path.join(root, 'outside-link'), 'dir');

    const tracksUrl = `/api/local-folders/${folder.id}/tracks`;
    const indexedBefore = await bundle.app.inject({ method: 'GET', url: tracksUrl });
    expect(indexedBefore.statusCode).toBe(200);
    expect(indexedBefore.json()).toMatchObject({ total: 0, tracks: [] });

    const response = await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id) });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      relativePath: '',
      entries: [
        { name: 'Disc 2', kind: 'DIRECTORY' },
        { name: 'Disc 10', kind: 'DIRECTORY' },
        { name: 'Empty', kind: 'DIRECTORY' },
        { name: '._Song1.flac', kind: 'FILE' },
        { name: 'notes.pdf', kind: 'FILE' },
        { name: 'outside-link', kind: 'SYMLINK' },
        { name: 'track.flac', kind: 'FILE' },
      ],
      total: 7,
      page: 1,
      pageSize: 100,
    });
    const indexedAfter = await bundle.app.inject({ method: 'GET', url: tracksUrl });
    expect(indexedAfter.statusCode).toBe(200);
    expect(indexedAfter.json()).toMatchObject({ total: 0, tracks: [] });
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('uses natural ordering before fixed-size pagination and returns an empty out-of-range page', async () => {
    const { bundle, root, folder } = await createFixture();
    fs.mkdirSync(path.join(root, 'Disk 10'));
    fs.mkdirSync(path.join(root, 'Disk 2'));
    for (let index = 1; index <= 102; index += 1) {
      fs.writeFileSync(path.join(root, `Track ${index}.flac`), 'audio');
    }

    const firstPage = await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id) });
    const secondPage = await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id, '', 2) });
    const lastPage = await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id, '', 3) });

    expect(firstPage.statusCode).toBe(200);
    expect(firstPage.json().entries).toHaveLength(100);
    expect(firstPage.json().entries.slice(0, 2)).toEqual([
      { name: 'Disk 2', kind: 'DIRECTORY' },
      { name: 'Disk 10', kind: 'DIRECTORY' },
    ]);
    expect(secondPage.json()).toMatchObject({
      total: 104,
      page: 2,
      pageSize: 100,
      entries: [
        { name: 'Track 99.flac', kind: 'FILE' },
        { name: 'Track 100.flac', kind: 'FILE' },
        { name: 'Track 101.flac', kind: 'FILE' },
        { name: 'Track 102.flac', kind: 'FILE' },
      ],
    });
    expect(lastPage.json()).toMatchObject({ total: 104, page: 3, pageSize: 100, entries: [] });
  });

  it('rejects malformed relative paths and maps missing directories to sanitized errors', async () => {
    const { bundle, root, folder } = await createFixture();
    fs.writeFileSync(path.join(root, 'notes.pdf'), 'document');
    const invalidPaths = ['/etc', '../outside', '.', 'child/', 'child//nested', 'child/../outside', '\u0000'];
    for (const relativePath of invalidPaths) {
      const response = await bundle.app.inject({
        method: 'GET',
        url: entriesUrl(folder.id, relativePath),
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'Local folder path is invalid' });
      expect(response.body).not.toContain(root);
    }
    if (process.platform === 'win32') {
      for (const relativePath of ['child\\nested', 'C:outside']) {
        const response = await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id, relativePath) });
        expect(response.statusCode).toBe(400);
      }
    }

    const badPage = await bundle.app.inject({
      method: 'GET',
      url: `/api/local-folders/${folder.id}/entries?page=0`,
    });
    expect(badPage.statusCode).toBe(400);
    expect(badPage.json()).toEqual({ error: 'Local folder path is invalid' });

    const unknownFolder = await bundle.app.inject({ method: 'GET', url: entriesUrl('missing-folder') });
    expect(unknownFolder.statusCode).toBe(404);
    expect(unknownFolder.json()).toEqual({ error: 'Local folder directory was not found' });

    const fileEntry = await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id, 'notes.pdf') });
    expect(fileEntry.statusCode).toBe(404);
    expect(fileEntry.json()).toEqual({ error: 'Local folder directory was not found' });
    const childOfFile = await bundle.app.inject({
      method: 'GET',
      url: entriesUrl(folder.id, 'notes.pdf/child'),
    });
    expect(childOfFile.statusCode).toBe(404);
    expect(childOfFile.json()).toEqual({ error: 'Local folder directory was not found' });
    expect(childOfFile.body).not.toContain(root);

    const oversizedPath = await bundle.app.inject({
      method: 'GET',
      url: entriesUrl(folder.id, 'x'.repeat(4001)),
    });
    expect(oversizedPath.statusCode).toBe(400);
    expect(oversizedPath.json()).toEqual({ error: 'Local folder path is invalid' });
    const missingChild = await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id, 'missing') });
    expect(missingChild.statusCode).toBe(404);
    expect(missingChild.json()).toEqual({ error: 'Local folder directory was not found' });
    expect(missingChild.body).not.toContain(root);
  });

  it('blocks links and quarantine directories while allowing a registered root symlink', async () => {
    const actualRoot = tempDir('tunesync-local-browser-actual-');
    const linkedRoot = path.join(tempDir('tunesync-local-browser-link-parent-'), 'root-link');
    fs.symlinkSync(actualRoot, linkedRoot, 'dir');
    const { bundle, dataDir, folder } = await createFixture({ registeredPath: linkedRoot });
    fs.mkdirSync(path.join(actualRoot, 'Quarantine'));
    fs.mkdirSync(path.join(actualRoot, 'Linked quarantine target'));
    fs.symlinkSync(path.join(actualRoot, 'Linked quarantine target'), path.join(actualRoot, 'inside-link'), 'dir');
    bundle.ctx.db.insert(appSettings).values({
      key: 'local_folder_quarantine_dir',
      valueEncrypted: encryptJson({ quarantineDir: path.join(actualRoot, 'Quarantine') }, dataDir),
      updatedAt: Date.now(),
    }).run();

    const rootResponse = await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id) });
    const linkedDirectory = await bundle.app.inject({
      method: 'GET',
      url: entriesUrl(folder.id, 'inside-link'),
    });
    const quarantine = await bundle.app.inject({
      method: 'GET',
      url: entriesUrl(folder.id, 'Quarantine'),
    });
    bundle.ctx.db.update(appSettings)
      .set({ valueEncrypted: 'invalid ciphertext' })
      .where(eq(appSettings.key, 'local_folder_quarantine_dir'))
      .run();
    const isolationFailure = await bundle.app.inject({
      method: 'GET',
      url: entriesUrl(folder.id),
    });

    expect(rootResponse.statusCode).toBe(200);
    expect(linkedDirectory.statusCode).toBe(403);
    expect(linkedDirectory.json()).toEqual({ error: 'Local folder entry is not accessible' });
    expect(quarantine.statusCode).toBe(403);
    expect(quarantine.json()).toEqual({ error: 'Local folder entry is not accessible' });
    expect(quarantine.body).not.toContain(actualRoot);
    expect(isolationFailure.statusCode).toBe(500);
    expect(isolationFailure.json()).toEqual({ error: 'Could not read local directory' });
    expect(isolationFailure.body).not.toContain(actualRoot);
  });

  it.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)(
    'browses a readable nested directory through a search-only registered root',
    async () => {
      const { bundle, root, folder } = await createFixture();
      const nestedPath = path.join(root, 'Readable');
      fs.mkdirSync(nestedPath);
      fs.writeFileSync(path.join(nestedPath, 'song.flac'), 'audio');
      const originalRootMode = fs.statSync(root).mode & 0o777;
      const originalNestedMode = fs.statSync(nestedPath).mode & 0o777;

      try {
        fs.chmodSync(nestedPath, 0o755);
        fs.chmodSync(root, 0o111);

        const nested = await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id, 'Readable') });
        expect(nested.statusCode).toBe(200);
        expect(nested.json()).toMatchObject({
          relativePath: 'Readable',
          entries: [{ name: 'song.flac', kind: 'FILE' }],
          total: 1,
          page: 1,
          pageSize: 100,
        });

        const rootListing = await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id) });
        expect(rootListing.statusCode).toBe(403);
        expect(rootListing.json()).toEqual({ error: 'Local folder entry is not accessible' });
        expect(rootListing.body).not.toContain(root);
      } finally {
        fs.chmodSync(nestedPath, originalNestedMode);
        fs.chmodSync(root, originalRootMode);
      }
    },
  );

  it.skipIf(process.platform !== 'linux')(
    'preserves a directory read HTTP error when closing its handle also fails',
    async () => {
      const { bundle, root, folder } = await createFixture();
      const open = fs.promises.open.bind(fs.promises);
      const readdir = fs.promises.readdir.bind(fs.promises);
      let rootHandleFd: number | undefined;
      let listingFailed = false;
      let closeFailed = false;
      const openSpy = vi.spyOn(fs.promises, 'open').mockImplementation(async (filePath, flags, mode) => {
        const handle = await open(filePath, flags, mode);
        if (path.resolve(String(filePath)) !== path.resolve(root)) return handle;
        rootHandleFd = handle.fd;
        const close = handle.close.bind(handle);
        return new Proxy(handle, {
          get(target, property) {
            if (property === 'close') {
              return async () => {
                await close();
                closeFailed = true;
                throw Object.assign(new Error('Synthetic close failure'), { code: 'EIO' });
              };
            }
            const value = Reflect.get(target, property, target) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      });
      const readdirSpy = vi.spyOn(fs.promises, 'readdir').mockImplementation((directory, options) => {
        if (rootHandleFd !== undefined && String(directory) === `/proc/self/fd/${rootHandleFd}`) {
          listingFailed = true;
          return Promise.reject(Object.assign(new Error('Synthetic listing failure'), { code: 'EACCES' }));
        }
        return readdir(directory, options);
      });

      const response = await (async () => {
        try {
          return await bundle.app.inject({ method: 'GET', url: entriesUrl(folder.id) });
        } finally {
          readdirSpy.mockRestore();
          openSpy.mockRestore();
        }
      })();

      expect(listingFailed).toBe(true);
      expect(closeFailed).toBe(true);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: 'Local folder entry is not accessible' });
      expect(response.body).not.toContain(root);
    },
  );

  it('returns 404 when the registered root disappears or becomes a file', async () => {
    const missingFixture = await createFixture();
    fs.rmdirSync(missingFixture.root);
    const missing = await missingFixture.bundle.app.inject({
      method: 'GET',
      url: entriesUrl(missingFixture.folder.id),
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: 'Local folder directory was not found' });

    const fileFixture = await createFixture();
    fs.rmdirSync(fileFixture.root);
    fs.writeFileSync(fileFixture.root, 'replacement file');
    const replaced = await fileFixture.bundle.app.inject({
      method: 'GET',
      url: entriesUrl(fileFixture.folder.id),
    });
    expect(replaced.statusCode).toBe(404);
    expect(replaced.json()).toEqual({ error: 'Local folder directory was not found' });
    expect(replaced.body).not.toContain(fileFixture.root);
  });

  it('ignores empty, dot, nested, linked, and non-audio entries during release identification', async () => {
    let requestCount = 0;
    await startMusicBrainzStub(() => {
      requestCount += 1;
      return { body: { releases: [], count: 0, offset: 0 } };
    });
    const { bundle, root, folder } = await createFixture();
    fs.mkdirSync(path.join(root, 'Nested'));
    fs.writeFileSync(path.join(root, '._Song1.flac'), buildFlac({ ALBUM: 'Sidecar', ARTIST: 'Artist' }));
    fs.writeFileSync(path.join(root, 'notes.pdf'), 'not audio');
    fs.writeFileSync(path.join(root, 'Nested', 'nested.flac'), buildFlac({ ALBUM: 'Nested', ARTIST: 'Artist' }));
    fs.symlinkSync(path.join(root, 'Nested', 'nested.flac'), path.join(root, 'linked.flac'));

    const empty = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '' },
    });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({
      groups: [],
      unidentifiedAudioCount: 0,
      untaggedArtistAlbums: [],
      groupKey: null,
      lookupStatus: 'NOT_REQUESTED',
      candidates: [],
    });
    expect(requestCount).toBe(0);

    const invalid = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: 'bad//path' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual({ error: 'Local folder path is invalid' });

    fs.writeFileSync(path.join(root, 'untagged-one.flac'), buildFlac({ ALBUM: 'No Artist Album' }));
    fs.writeFileSync(path.join(root, 'untagged-two.flac'), buildFlac({ ALBUM: 'No Artist Album' }));
    fs.writeFileSync(path.join(root, 'unknown.flac'), buildFlac({ ALBUM: 'Unknown Artist Album', ARTIST: 'uNkNoWn ArTiSt' }));
    const untagged = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '' },
    });
    expect(untagged.statusCode).toBe(200);
    expect(untagged.json()).toMatchObject({
      groups: [],
      unidentifiedAudioCount: 3,
      untaggedArtistAlbums: ['No Artist Album', 'Unknown Artist Album'],
      lookupStatus: 'NOT_REQUESTED',
      candidates: [],
    });
    expect(requestCount).toBe(0);
    expect((await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folder.id}/tracks` })).json())
      .toMatchObject({ total: 0, tracks: [] });
  });

  it('lists multiple local releases without querying MusicBrainz and queries the chosen comma-artist group', async () => {
    const requests: URL[] = [];
    await startMusicBrainzStub((requestUrl) => {
      requests.push(requestUrl);
      return {
        body: {
          count: 11,
          offset: 0,
          releases: [
            {
              id: '123e4567-e89b-12d3-a456-426614174000',
              title: 'First edition',
              date: '1987-10-10',
              country: 'US',
              disambiguation: 'Original CD',
              'artist-credit': [{ name: 'Earth, Wind & Fire' }],
              media: [{ format: 'CD' }, { format: ' CD ' }, { format: '' }, { format: 'Digital Media' }],
              'track-count': 9,
              'release-group': { 'primary-type': 'Album' },
            },
            {
              id: '123e4567-e89b-12d3-a456-426614174000',
              title: 'Duplicate MBID',
              'artist-credit': [{ name: 'Earth, Wind & Fire' }],
            },
            {
              id: '123e4567-e89b-12d3-a456-426614174001',
              title: 'Short release',
              'artist-credit': [{ artist: { name: 'Earth, Wind & Fire' } }],
              media: [{ format: 'Digital Media' }],
              'track-count': 4,
              'release-group': { 'primary-type': 'EP' },
            },
            { id: 'invalid-mbid', title: 'Invalid id', 'artist-credit': [{ name: 'Artist' }] },
            { id: '123e4567-e89b-12d3-a456-426614174002', title: '   ', 'artist-credit': [{ name: 'Artist' }] },
            {
              id: '123e4567-e89b-12d3-a456-426614174003',
              title: `Bad\u0000Title`,
              'artist-credit': [{ name: 'Artist' }],
            },
            {
              id: '123e4567-e89b-12d3-a456-426614174004',
              title: 'Single release',
              'artist-credit': [{ name: 'Earth, Wind & Fire' }],
              'track-count': -1,
              'release-group': { 'primary-type': 'Single' },
            },
            {
              id: '123e4567-e89b-12d3-a456-426614174005',
              title: 'Other release',
              'artist-credit': [{ name: 'Earth, Wind & Fire' }],
              'release-group': { 'primary-type': 'Compilation' },
            },
            {
              id: '123e4567-e89b-12d3-a456-426614174006',
              title: 'Unknown type release',
              'artist-credit': [{ name: 'Earth, Wind & Fire' }],
            },
            {
              id: '123e4567-e89b-12d3-a456-426614174007',
              title: 'Artist missing',
              'artist-credit': [{}],
            },
            {
              id: '123e4567-e89b-12d3-a456-426614174008',
              title: 'T'.repeat(1001),
              'artist-credit': [{ name: 'Earth, Wind & Fire' }],
            },
          ],
        },
      };
    });
    const { bundle, root, folder } = await createFixture();
    fs.writeFileSync(path.join(root, 'z-song.flac'), buildFlac({ ALBUM: 'Zulu', ARTIST: 'Zulu Artist' }));
    fs.writeFileSync(path.join(root, 'b-song.flac'), buildFlac({ ALBUM: 'Album "Blue"', ARTIST: 'Earth, Wind & Fire' }));
    fs.writeFileSync(path.join(root, 'a-song.flac'), buildFlac({ ALBUM: 'Album "Blue"', ARTIST: 'earth, wind & fire' }));

    const unselected = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '' },
    });
    expect(unselected.statusCode).toBe(200);
    expect(unselected.json()).toMatchObject({
      groups: [
        {
          album: 'Album "Blue"',
          artist: 'earth, wind & fire',
          fileCount: 2,
          groupKey: '195b572254c6ae9b9efae519fc312fe2ac40864eecbac79c65b972d48842d534',
          snapshot: '8f4956d32438c90e83ecd3758c8f54f1fd4341c920649a27fc22c4ea0f8c9920',
        },
        { album: 'Zulu', artist: 'Zulu Artist', fileCount: 1 },
      ],
      unidentifiedAudioCount: 0,
      groupKey: null,
      lookupStatus: 'NOT_REQUESTED',
      candidates: [],
    });
    expect(requests).toHaveLength(0);

    const selectedGroup = unselected.json().groups[0];
    const missingGroup = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '', groupKey: '0'.repeat(64) },
    });
    expect(missingGroup.statusCode).toBe(409);
    expect(missingGroup.json()).toEqual({
      error: 'Local release selection changed. Identify the directory again.',
    });
    expect(requests).toHaveLength(0);

    const selected = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '', groupKey: selectedGroup.groupKey },
    });
    expect(selected.statusCode).toBe(200);
    expect(selected.json()).toMatchObject({
      groupKey: selectedGroup.groupKey,
      lookupStatus: 'MATCHES',
      candidates: [
        {
          mbid: '123e4567-e89b-12d3-a456-426614174000',
          title: 'First edition',
          artist: 'Earth, Wind & Fire',
          date: '1987-10-10',
          country: 'US',
          formats: ['CD', 'Digital Media'],
          trackCount: 9,
          disambiguation: 'Original CD',
          type: 'ALBUM',
        },
        {
          mbid: '123e4567-e89b-12d3-a456-426614174001',
          title: 'Short release',
          artist: 'Earth, Wind & Fire',
          formats: ['Digital Media'],
          trackCount: 4,
          type: 'EP',
        },
        {
          mbid: '123e4567-e89b-12d3-a456-426614174004',
          title: 'Single release',
          artist: 'Earth, Wind & Fire',
          type: 'SINGLE',
          trackCount: null,
        },
        {
          mbid: '123e4567-e89b-12d3-a456-426614174005',
          title: 'Other release',
          artist: 'Earth, Wind & Fire',
          type: 'OTHER',
          trackCount: null,
        },
        {
          mbid: '123e4567-e89b-12d3-a456-426614174006',
          title: 'Unknown type release',
          artist: 'Earth, Wind & Fire',
          type: 'UNKNOWN',
          trackCount: null,
        },
      ],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.pathname).toBe('/ws/2/release');
    expect(requests[0]!.searchParams.get('query'))
      .toBe('release:"Album \\"Blue\\"" AND artist:"earth, wind & fire"');
    expect([...requests[0]!.searchParams.keys()].sort()).toEqual(['fmt', 'limit', 'offset', 'query']);
    expect(requests[0]!.searchParams.get('fmt')).toBe('json');
    expect(requests[0]!.searchParams.get('limit')).toBe('25');
    expect(requests[0]!.searchParams.get('offset')).toBe('0');
    expect((await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folder.id}/tracks` })).json())
      .toMatchObject({ total: 0, tracks: [] });
  });

  it('loads MusicBrainz release pages and rejects a stale local snapshot before querying upstream', async () => {
    const requests: URL[] = [];
    await startMusicBrainzStub((requestUrl) => {
      requests.push(requestUrl);
      const offset = Number(requestUrl.searchParams.get('offset'));
      const releases = offset === 25 ? [25] : Array.from({ length: 25 }, (_, index) => index);
      return {
        body: {
          count: 26,
          offset,
          releases: releases.map((index) => ({
            id: `123e4567-e89b-12d3-a456-${index.toString(16).padStart(12, '0')}`,
            title: `Edition ${index + 1}`,
            'artist-credit': [{ name: 'Page Artist' }],
          })),
        },
      };
    });
    const { bundle, root, folder } = await createFixture();
    fs.writeFileSync(path.join(root, 'song.flac'), buildFlac({ ALBUM: 'Paged Album', ARTIST: 'Page Artist' }));

    const firstPage = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '' },
    });
    expect(firstPage.statusCode).toBe(200);
    expect(firstPage.json().candidates).toHaveLength(25);
    expect(firstPage.json()).toMatchObject({ nextOffset: 25, lookupStatus: 'MATCHES' });
    const selectedGroup = firstPage.json().groups[0];

    const nextPage = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: {
        relativePath: '',
        groupKey: selectedGroup.groupKey,
        snapshot: selectedGroup.snapshot,
        offset: 25,
      },
    });
    expect(nextPage.statusCode).toBe(200);
    expect(nextPage.json()).toMatchObject({
      groupKey: selectedGroup.groupKey,
      lookupStatus: 'MATCHES',
      candidates: [{ mbid: '123e4567-e89b-12d3-a456-000000000019', title: 'Edition 26' }],
      nextOffset: null,
    });
    expect(requests.map((requestUrl) => requestUrl.searchParams.get('offset'))).toEqual(['0', '25']);

    fs.writeFileSync(path.join(root, 'new-song.flac'), buildFlac({ ALBUM: 'Paged Album', ARTIST: 'Page Artist' }));
    const stalePage = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: {
        relativePath: '',
        groupKey: selectedGroup.groupKey,
        snapshot: selectedGroup.snapshot,
        offset: 25,
      },
    });
    expect(stalePage.statusCode).toBe(409);
    expect(stalePage.json()).toEqual({ error: 'Local release selection changed. Identify the directory again.' });
    expect(requests).toHaveLength(2);

    for (const payload of [
      { relativePath: '', offset: -1 },
      { relativePath: '', offset: Number.MAX_SAFE_INTEGER + 1 },
      { relativePath: '', offset: 1 },
      { relativePath: '', snapshot: 'a'.repeat(64) },
    ]) {
      const invalid = await bundle.app.inject({
        method: 'POST',
        url: `/api/local-folders/${folder.id}/entries/identify-release`,
        payload,
      });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toEqual({ error: 'Local folder path is invalid' });
    }
    expect(requests).toHaveLength(2);
  });

  it('keeps the local album tag group for empty and unavailable MusicBrainz results', async () => {
    let statusCode = 200;
    let body: unknown = { releases: [], count: 0, offset: 0 };
    await startMusicBrainzStub(() => ({ statusCode, body }));
    const { bundle, root, folder } = await createFixture();
    fs.writeFileSync(path.join(root, 'song.flac'), buildFlac({ ALBUM: 'Local Album', ARTIST: 'Local Artist' }));

    const noMatch = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '' },
    });
    expect(noMatch.statusCode).toBe(200);
    expect(noMatch.json()).toMatchObject({
      groups: [{ album: 'Local Album', artist: 'Local Artist', fileCount: 1 }],
      groupKey: expect.any(String),
      lookupStatus: 'NO_MATCH',
      candidates: [],
    });

    const asyncStart = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      headers: { 'x-tunesync-async': '1' },
      payload: { relativePath: '' },
    });
    expect(asyncStart.statusCode).toBe(202);
    const { jobId } = asyncStart.json<{ jobId: string }>();
    let completedJob: { status: string; result?: { lookupStatus: string } } | null = null;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await delay(20);
      const jobResponse = await bundle.app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
      completedJob = jobResponse.json<{ status: string; result?: { lookupStatus: string } }>();
      if (completedJob.status !== 'RUNNING') break;
    }
    expect(completedJob?.status).toBe('COMPLETED');
    expect(completedJob?.result).toMatchObject({ lookupStatus: 'NO_MATCH' });

    statusCode = 503;
    body = { error: 'busy' };
    const unavailable = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '' },
    });
    expect(unavailable.statusCode).toBe(200);
    expect(unavailable.json()).toMatchObject({
      groups: [{ album: 'Local Album', artist: 'Local Artist', fileCount: 1 }],
      lookupStatus: 'UNAVAILABLE',
      candidates: [],
    });
  });

  it('prepares only the selected local release from an unscanned folder and returns its exact track IDs', async () => {
    const { bundle, root, folder } = await createFixture({ scanImmediately: false });
    fs.writeFileSync(path.join(root, 'track 02.flac'), buildFlac({
      TITLE: 'Second Song', ARTIST: 'Selected Artist', ALBUM: 'Selected Album', TRACKNUMBER: '2',
    }));
    fs.writeFileSync(path.join(root, 'track 01.flac'), buildFlac({
      TITLE: 'First Song', ARTIST: 'Selected Artist', ALBUM: 'Selected Album', TRACKNUMBER: '1',
    }));
    fs.writeFileSync(path.join(root, 'other.flac'), buildFlac({
      TITLE: 'Other Song', ARTIST: 'Other Artist', ALBUM: 'Other Album',
    }));

    const identification = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '' },
    });
    expect(identification.statusCode, identification.body).toBe(200);
    const localGroup = identification.json().groups.find((group: { album: string }) => group.album === 'Selected Album');
    expect(localGroup).toBeDefined();
    expect(Object.keys(localGroup).sort()).toEqual(['album', 'artist', 'fileCount', 'groupKey', 'snapshot']);

    const prepared = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/organize-selection`,
      payload: { relativePath: '', groupKey: localGroup.groupKey, snapshot: localGroup.snapshot },
    });

    expect(prepared.statusCode).toBe(200);
    expect(prepared.json().folderIds).toEqual([folder.id]);
    const indexed = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folder.id}/tracks?pageSize=200` });
    expect(indexed.statusCode).toBe(200);
    const selectedTracks = indexed.json().tracks.filter((track: { album: string }) => track.album === 'Selected Album');
    expect(selectedTracks.map((track: { relativePath: string }) => track.relativePath)).toEqual([
      'track 01.flac',
      'track 02.flac',
    ]);
    expect(indexed.json().tracks.map((track: { album: string }) => track.album)).toEqual([
      'Selected Album',
      'Selected Album',
    ]);
    expect(prepared.json().trackIds).toEqual(selectedTracks.map((track: { id: string }) => track.id));

    const preview = await bundle.app.inject({
      method: 'POST',
      url: '/api/local-folders/organize/preview',
      payload: {
        folderIds: prepared.json().folderIds,
        trackIds: prepared.json().trackIds,
        locationMode: 'IN_PLACE',
        transferMode: 'MOVE',
        template: '<Album>/<Track> - <Title>',
        skipMissingCoreTags: false,
      },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().items.map((item: { targetPath: string }) => path.basename(path.dirname(item.targetPath))))
      .toEqual(['Selected Album', 'Selected Album']);
  });

  it('returns 409 when refreshing a selected member observed as a directory', async () => {
    await startMusicBrainzStub(() => ({ body: { count: 0, releases: [] } }));
    const { bundle, root, folder } = await createFixture();
    const firstFile = path.join(root, 'first.flac');
    const laterFile = path.join(root, 'later.flac');
    const tags = { TITLE: 'Song', ARTIST: 'Artist', ALBUM: 'Album' };
    fs.writeFileSync(firstFile, buildFlac(tags));
    fs.writeFileSync(laterFile, buildFlac(tags));
    const firstBytes = fs.readFileSync(firstFile);
    const laterBytes = fs.readFileSync(laterFile);

    const scanned = await bundle.app.inject({ method: 'POST', url: `/api/local-folders/${folder.id}/scan` });
    expect(scanned.statusCode).toBe(200);
    const indexedBefore = await bundle.app.inject({ method: 'GET', url: `/api/local-folders/${folder.id}/tracks?pageSize=200` });
    expect(indexedBefore.statusCode).toBe(200);
    expect(indexedBefore.json().tracks.map((track: { relativePath: string }) => track.relativePath).sort())
      .toEqual(['first.flac', 'later.flac']);

    const identification = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '' },
    });
    expect(identification.statusCode).toBe(200);
    const localGroup = identification.json().groups[0];
    const realLstat = fs.promises.lstat.bind(fs.promises);
    const directoryStat = await realLstat(root, { bigint: true });
    let observedAsDirectory = false;
    const lstatSpy = vi.spyOn(fs.promises, 'lstat').mockImplementation((filePath, options) => {
      if (!observedAsDirectory && path.basename(String(filePath)) === 'first.flac') {
        observedAsDirectory = true;
        return Promise.resolve(directoryStat);
      }
      return realLstat(filePath, options);
    });

    const prepared = await (async () => {
      try {
        return await bundle.app.inject({
          method: 'POST',
          url: `/api/local-folders/${folder.id}/entries/organize-selection`,
          payload: { relativePath: '', groupKey: localGroup.groupKey, snapshot: localGroup.snapshot },
        });
      } finally {
        lstatSpy.mockRestore();
      }
    })();

    expect(observedAsDirectory).toBe(true);
    expect(prepared.statusCode).toBe(409);
    expect(prepared.json()).toEqual({ error: 'Local release selection changed. Identify the directory again.' });
    expect(fs.readFileSync(firstFile)).toEqual(firstBytes);
    expect(fs.readFileSync(laterFile)).toEqual(laterBytes);
  });

  it('rejects a changed release snapshot and a vanished selection before preparation', async () => {
    await startMusicBrainzStub(() => ({ body: { count: 0, releases: [] } }));
    const { bundle, root, folder } = await createFixture();
    fs.writeFileSync(path.join(root, 'first.flac'), buildFlac({ TITLE: 'First', ARTIST: 'Artist', ALBUM: 'Album' }));
    fs.writeFileSync(path.join(root, 'second.flac'), buildFlac({ TITLE: 'Second', ARTIST: 'Artist', ALBUM: 'Album' }));
    const identification = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '' },
    });
    const localGroup = identification.json().groups[0];
    fs.unlinkSync(path.join(root, 'second.flac'));

    const stale = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/organize-selection`,
      payload: { relativePath: '', groupKey: localGroup.groupKey, snapshot: localGroup.snapshot },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({
      error: 'Local release selection changed. Identify the directory again.',
    });

    const invalid = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/organize-selection`,
      payload: { relativePath: '', groupKey: 'INVALID', snapshot: localGroup.snapshot },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual({ error: 'Local folder path is invalid' });
  });

  it.each(['removed', 'added', 'retagged'] as const)(
    'returns 409 when a release member is %s during preparation',
    async (change) => {
      await startMusicBrainzStub(() => ({ body: { count: 0, releases: [] } }));
      const { bundle, root, folder } = await createFixture();
      const firstFile = path.join(root, 'first.flac');
      const secondFile = path.join(root, 'second.flac');
      const tags = { TITLE: 'Song', ARTIST: 'Artist', ALBUM: 'Album' };
      fs.writeFileSync(firstFile, buildFlac(tags));
      fs.writeFileSync(secondFile, buildFlac(tags));
      const identification = await bundle.app.inject({
        method: 'POST',
        url: `/api/local-folders/${folder.id}/entries/identify-release`,
        payload: {},
      });
      expect(identification.statusCode).toBe(200);
      const localGroup = identification.json().groups[0];
      expect(localGroup.fileCount).toBe(2);

      const lstat = fs.promises.lstat.bind(fs.promises);
      let changePending = true;
      const lstatSpy = vi.spyOn(fs.promises, 'lstat').mockImplementation((filePath, options) => {
        if (changePending && path.basename(String(filePath)) === 'second.flac') {
          changePending = false;
          if (change === 'removed') fs.unlinkSync(secondFile);
          else if (change === 'added') fs.writeFileSync(path.join(root, 'third.flac'), buildFlac(tags));
          else fs.writeFileSync(firstFile, buildFlac({ ...tags, ALBUM: 'Another Album' }));
        }
        return lstat(filePath, options);
      });
      try {
        const response = await bundle.app.inject({
          method: 'POST',
          url: `/api/local-folders/${folder.id}/entries/organize-selection`,
          payload: { groupKey: localGroup.groupKey, snapshot: localGroup.snapshot },
        });
        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({ error: 'Local release selection changed. Identify the directory again.' });
      } finally {
        lstatSpy.mockRestore();
      }
    },
  );

  it('returns a continuation offset through consecutive pages of invalid release candidates', async () => {
    await startMusicBrainzStub((url) => ({ body: {
      count: 3,
      releases: url.searchParams.get('offset') === '2'
        ? [{ id: '123e4567-e89b-42d3-a456-426614174000', title: 'Later release', 'artist-credit': [{ name: 'Artist' }] }]
        : [{ id: 'invalid' }],
    } }));
    const { bundle, root, folder } = await createFixture();
    fs.writeFileSync(path.join(root, 'song.flac'), buildFlac({ ARTIST: 'Artist', ALBUM: 'Album' }));
    const url = `/api/local-folders/${folder.id}/entries/identify-release`;
    const firstPage = await bundle.app.inject({ method: 'POST', url, payload: {} });
    expect(firstPage.statusCode).toBe(200);
    expect(firstPage.json()).toMatchObject({ lookupStatus: 'NO_MATCH', candidates: [], nextOffset: 1 });
    const { groupKey, snapshot } = firstPage.json().groups[0];
    const secondPage = await bundle.app.inject({ method: 'POST', url, payload: { groupKey, snapshot, offset: 1 } });
    expect(secondPage.statusCode).toBe(200);
    expect(secondPage.json()).toMatchObject({ lookupStatus: 'NO_MATCH', candidates: [], nextOffset: 2 });
    const lastPage = await bundle.app.inject({ method: 'POST', url, payload: { groupKey, snapshot, offset: 2 } });
    expect(lastPage.statusCode).toBe(200);
    expect(lastPage.json()).toMatchObject({
      lookupStatus: 'MATCHES', candidates: [{ title: 'Later release' }], nextOffset: null,
    });
  });

  it.each(['identify-release', 'organize-selection'])('sanitizes %s storage failures in both response modes', async (endpoint) => {
    const { bundle, folder } = await createFixture();
    bundle.ctx.sqlite.exec('ALTER TABLE local_music_folders RENAME TO unavailable_folders');
    const url = `/api/local-folders/${folder.id}/entries/${endpoint}`;
    const payload = { groupKey: 'a'.repeat(64), snapshot: 'b'.repeat(64) };
    const direct = await bundle.app.inject({ method: 'POST', url, payload });
    expect(direct.statusCode).toBe(500);
    expect(direct.json()).toEqual({ error: 'Could not read local directory' });

    const started = await bundle.app.inject({ method: 'POST', url, payload, headers: { 'x-tunesync-async': '1' } });
    expect(started.statusCode).toBe(202);
    const { jobId } = started.json<{ jobId: string }>();
    let job: { status: string; error?: string; errorStatusCode?: number } | undefined;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const result = await bundle.app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
      job = result.json();
      if (job?.status !== 'RUNNING') break;
      await delay(20);
    }
    expect(job).toMatchObject({ status: 'FAILED', errorStatusCode: 500, error: 'Could not read local directory' });
  });

  it('returns asynchronous release preparation through the shared job protocol', async () => {
    await startMusicBrainzStub(() => ({ body: { count: 0, releases: [] } }));
    const { bundle, root, folder } = await createFixture({ scanImmediately: false });
    fs.writeFileSync(path.join(root, 'song.flac'), buildFlac({ TITLE: 'Song', ARTIST: 'Artist', ALBUM: 'Album' }));
    const identification = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/identify-release`,
      payload: { relativePath: '' },
    });
    const localGroup = identification.json().groups[0];
    const started = await bundle.app.inject({
      method: 'POST',
      url: `/api/local-folders/${folder.id}/entries/organize-selection`,
      headers: { 'x-tunesync-async': '1' },
      payload: { relativePath: '', groupKey: localGroup.groupKey, snapshot: localGroup.snapshot },
    });
    expect(started.statusCode).toBe(202);
    const { jobId } = started.json<{ jobId: string }>();
    let completedJob: { status: string; result?: { folderIds: string[]; trackIds: string[] } } | null = null;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await delay(20);
      const jobResponse = await bundle.app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
      completedJob = jobResponse.json();
      if (completedJob?.status !== 'RUNNING') break;
    }
    expect(completedJob?.status).toBe('COMPLETED');
    expect(completedJob?.result).toMatchObject({ folderIds: [folder.id], trackIds: [expect.any(String)] });
  });

  it('denies every protected entries endpoint method to members and permits browser GET and HEAD for admins', async () => {
    const { bundle, root, folder } = await createFixture();
    const configured = await bundle.app.inject({
      method: 'POST',
      url: '/api/auth/configure',
      payload: { action: 'enable', newPassword: 'admin-password-123' },
    });
    const adminCookie = extractSessionCookie(configured.headers['set-cookie']);
    const enabled = await bundle.app.inject({
      method: 'PUT',
      url: '/api/auth/multi-user',
      headers: { cookie: adminCookie },
      payload: { enabled: true },
    });
    expect(enabled.statusCode).toBe(200);
    const memberCreated = await bundle.app.inject({
      method: 'POST',
      url: '/api/users',
      headers: { cookie: adminCookie },
      payload: { username: 'browser-member', displayName: 'Browser member', password: 'member-password-123', role: 'member' },
    });
    expect(memberCreated.statusCode).toBe(201);
    const login = await bundle.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'browser-member', password: 'member-password-123' },
    });
    const memberCookie = extractSessionCookie(login.headers['set-cookie']);

    const adminGet = await bundle.app.inject({
      method: 'GET',
      url: entriesUrl(folder.id),
      headers: { cookie: adminCookie },
    });
    const adminHead = await bundle.app.inject({
      method: 'HEAD',
      url: entriesUrl(folder.id),
      headers: { cookie: adminCookie },
    });
    expect(adminGet.statusCode).toBe(200);
    expect(adminHead.statusCode).toBe(200);

    for (const request of [
      { method: 'GET', url: entriesUrl(folder.id) },
      { method: 'HEAD', url: entriesUrl(folder.id) },
      { method: 'OPTIONS', url: entriesUrl(folder.id) },
      { method: 'POST', url: `/api/local-folders/${folder.id}/entries/identify-release` },
      { method: 'POST', url: `/api/local-folders/${folder.id}/entries/organize-selection` },
    ] as const) {
      const denied = await bundle.app.inject({
        ...request,
        headers: { cookie: memberCookie },
      });
      expect(denied.statusCode).toBe(403);
      if (request.method !== 'HEAD') {
        expect(denied.json().code).toBe('ADMIN_REQUIRED');
        expect(denied.body).not.toContain(root);
      }
    }
  });
});
