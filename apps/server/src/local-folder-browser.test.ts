import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildServer, type ServerBundle } from './app.js';
import { encryptJson } from './db/crypto.js';
import { appSettings } from './db/index.js';

const bundles: ServerBundle[] = [];
const tempDirs: string[] = [];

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

afterEach(async () => {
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
