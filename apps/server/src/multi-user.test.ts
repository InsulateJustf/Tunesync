import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AdapterRegistry,
  type MusicPlatformAdapter,
  type PlatformCredentials,
} from './adapters/index.js';
import { buildServer } from './app.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

function createTempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunesync-multi-user-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function extractSessionCookie(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error('Missing Set-Cookie header');
  return raw.split(';')[0]!;
}

function createMinimalFakeAdapter(platform: 'qqmusic'): MusicPlatformAdapter<PlatformCredentials> {
  return {
    platform,
    async checkAuthHealth() {
      return { status: 'ACTIVE', message: 'ok' };
    },
    async listUserPlaylists() {
      return [];
    },
    async getPlaylistFingerprint() {
      return 'fp';
    },
    async getPlaylistTracks() {
      return [];
    },
    async searchByIsrc() {
      return new Map();
    },
    async searchTracks() {
      return [];
    },
    async addTracks() {},
    async removeTracks() {},
  };
}

describe('Lightweight Multi-User / Household Spaces', () => {
  it('keeps single-user default intact, isolates member spaces, enforces admin guards, and cascades on delete', async () => {
    const dataDir = createTempDataDir();
    const bundle = await buildServer({
      dataDir,
      adapters: new AdapterRegistry({ qqmusic: createMinimalFakeAdapter('qqmusic') }),
      enableScheduler: false,
    });
    cleanups.push(async () => {
      await bundle.app.close();
    });

    // 1. Default single-user mode: multiUserEnabled is false
    const status0 = await bundle.app.inject({ method: 'GET', url: '/api/auth/status' });
    expect(status0.statusCode).toBe(200);
    expect(status0.json().enabled).toBe(false);
    expect(status0.json().multiUserEnabled).toBe(false);

    // Enabling multi-user before password protection fails cleanly
    const earlyEnable = await bundle.app.inject({
      method: 'PUT',
      url: '/api/auth/multi-user',
      payload: { enabled: true },
    });
    expect(earlyEnable.statusCode).toBe(400);

    // 2. Enable admin password + enable multi-user mode
    const enablePwd = await bundle.app.inject({
      method: 'POST',
      url: '/api/auth/configure',
      payload: { action: 'enable', newPassword: 'admin-password-123' },
    });
    expect(enablePwd.statusCode).toBe(200);
    const adminCookie = extractSessionCookie(enablePwd.headers['set-cookie']);

    const enableMulti = await bundle.app.inject({
      method: 'PUT',
      url: '/api/auth/multi-user',
      headers: { cookie: adminCookie },
      payload: { enabled: true },
    });
    expect(enableMulti.statusCode).toBe(200);
    expect(enableMulti.json().status.multiUserEnabled).toBe(true);

    // 3. Admin creates an account & a member 'alice'
    const adminAccRes = await bundle.app.inject({
      method: 'POST',
      url: '/api/accounts/qqmusic',
      headers: { cookie: adminCookie },
      payload: { displayName: 'Admin QQ', mode: 'public_only' },
    });
    expect(adminAccRes.statusCode).toBe(201);
    const adminAccId = adminAccRes.json().id;

    const createAlice = await bundle.app.inject({
      method: 'POST',
      url: '/api/users',
      headers: { cookie: adminCookie },
      payload: {
        username: 'alice',
        displayName: 'Alice',
        password: 'alice-password-123',
        role: 'member',
      },
    });
    expect(createAlice.statusCode).toBe(201);
    const aliceId = createAlice.json().id;

    // 4. Alice logs in and sees an isolated empty space
    const aliceLogin = await bundle.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'alice-password-123', rememberMe: true },
    });
    expect(aliceLogin.statusCode).toBe(200);
    expect(aliceLogin.json().status.currentUser.username).toBe('alice');
    expect(aliceLogin.json().status.currentUser.role).toBe('member');
    const aliceCookie = extractSessionCookie(aliceLogin.headers['set-cookie']);

    const aliceAccounts0 = await bundle.app.inject({
      method: 'GET',
      url: '/api/accounts',
      headers: { cookie: aliceCookie },
    });
    expect(aliceAccounts0.statusCode).toBe(200);
    expect(aliceAccounts0.json()).toHaveLength(0);

    // Alice cannot delete or access Admin's account
    const crossDelete = await bundle.app.inject({
      method: 'DELETE',
      url: `/api/accounts/${adminAccId}`,
      headers: { cookie: aliceCookie },
    });
    expect(crossDelete.statusCode).toBe(404);

    // Alice cannot call admin-only endpoints
    const forbiddenUsers = await bundle.app.inject({
      method: 'GET',
      url: '/api/users',
      headers: { cookie: aliceCookie },
    });
    expect(forbiddenUsers.statusCode).toBe(403);
    expect(forbiddenUsers.json().code).toBe('ADMIN_REQUIRED');

    const forbiddenSettings = await bundle.app.inject({
      method: 'PUT',
      url: '/api/settings/ai',
      headers: { cookie: aliceCookie },
      payload: { mode: 'disabled' },
    });
    expect(forbiddenSettings.statusCode).toBe(403);

    for (const { url, payload } of [
      { url: '/api/local-folders/settings', payload: { quarantineDir: '/tmp/tunesync-quarantine' } },
      { url: '/api/local-folders/priority', payload: { folderIds: ['folder-a'] } },
    ]) {
      const denied = await bundle.app.inject({
        method: 'PUT',
        url,
        headers: { cookie: aliceCookie },
        payload,
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().code).toBe('ADMIN_REQUIRED');
    }

    for (const { url, payload } of [
      { url: '/api/local-folders/dedup/quarantine', payload: { items: [] } },
      { url: '/api/local-folders/organize/execute', payload: { items: [] } },
      { url: '/api/local-folders/operations/lopb_member/restore', payload: {} },
      { url: '/api/local-folders/operations/lopb_member/purge', payload: { confirm: true } },
    ]) {
      const denied = await bundle.app.inject({
        method: 'POST',
        url,
        headers: { cookie: aliceCookie },
        payload,
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().code).toBe('ADMIN_REQUIRED');
    }

    for (const restrictedPath of [
      '/api/backup/export',
      '/api/settings/notifications',
      '/api/settings/auto-backup',
      '/api/mcp/settings',
    ]) {
      const restrictedRes = await bundle.app.inject({
        method: 'GET',
        url: restrictedPath,
        headers: { cookie: aliceCookie },
      });
      expect(restrictedRes.statusCode).toBe(403);
      expect(restrictedRes.json().code).toBe('ADMIN_REQUIRED');
    }

    // Alice creates her own account; Admin does NOT see Alice's account
    const aliceAccRes = await bundle.app.inject({
      method: 'POST',
      url: '/api/accounts/qqmusic',
      headers: { cookie: aliceCookie },
      payload: { displayName: 'Alice QQ', mode: 'public_only' },
    });
    expect(aliceAccRes.statusCode).toBe(201);

    const aliceAccounts1 = await bundle.app.inject({
      method: 'GET',
      url: '/api/accounts',
      headers: { cookie: aliceCookie },
    });
    expect(aliceAccounts1.json()).toHaveLength(1);
    expect(aliceAccounts1.json()[0].displayName).toBe('Alice QQ');

    const adminAccounts = await bundle.app.inject({
      method: 'GET',
      url: '/api/accounts',
      headers: { cookie: adminCookie },
    });
    expect(adminAccounts.json()).toHaveLength(1);
    expect(adminAccounts.json()[0].displayName).toBe('Admin QQ');

    // 5. Alice changes her own password
    const changePwd = await bundle.app.inject({
      method: 'POST',
      url: '/api/auth/change-my-password',
      headers: { cookie: aliceCookie },
      payload: { currentPassword: 'alice-password-123', newPassword: 'alice-new-password-456' },
    });
    expect(changePwd.statusCode).toBe(200);

    const reLogin = await bundle.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'alice-new-password-456' },
    });
    expect(reLogin.statusCode).toBe(200);
    const aliceNewCookie = extractSessionCookie(reLogin.headers['set-cookie']);

    // 6. Disabling Alice immediately invalidates her session cookie
    const disableRes = await bundle.app.inject({
      method: 'PATCH',
      url: `/api/users/${aliceId}`,
      headers: { cookie: adminCookie },
      payload: { disabled: true },
    });
    expect(disableRes.statusCode).toBe(200);

    const rejectedAfterDisable = await bundle.app.inject({
      method: 'GET',
      url: '/api/accounts',
      headers: { cookie: aliceNewCookie },
    });
    expect(rejectedAfterDisable.statusCode).toBe(401);

    // 7. Deleting Alice cascades her accounts while preserving Admin's account
    const delAlice = await bundle.app.inject({
      method: 'DELETE',
      url: `/api/users/${aliceId}`,
      headers: { cookie: adminCookie },
    });
    expect(delAlice.statusCode).toBe(200);

    const adminAccountsAfter = await bundle.app.inject({
      method: 'GET',
      url: '/api/accounts',
      headers: { cookie: adminCookie },
    });
    expect(adminAccountsAfter.json()).toHaveLength(1);
    expect(adminAccountsAfter.json()[0].id).toBe(adminAccId);
  });
});
