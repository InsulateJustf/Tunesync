import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import type { CanonicalTrack, Platform, PlaylistSummary } from '@tunesync/shared';
import { buildServer } from './app.js';
import {
  AdapterRegistry,
  type AccountContext,
  type MusicPlatformAdapter,
  type PlatformCredentials,
  type SearchQuery,
} from './adapters/index.js';
import { appSettings, platformAccounts } from './db/index.js';
import { encryptJson } from './db/crypto.js';
import { MCP_TOOL_COUNT } from './core/mcp-server.js';

function buildMinimalFlacBuffer(tags: Record<string, string>): Buffer {
  // fLaC magic (4) + STREAMINFO block (4 + 34) + VORBIS_COMMENT block (4 + body)
  const magic = Buffer.from('fLaC', 'ascii');

  // STREAMINFO: 96000 Hz (20-bit), 2 channels (1 in 3-bit), 24-bit (23 in 5-bit), 96000*240 samples (240s)
  const streamInfo = Buffer.alloc(34);
  const sampleRate = 96000;
  const channelsMinus1 = 1;
  const bpsMinus1 = 23;
  const totalSamples = 96000 * 240; // 23,040,000 samples = 240,000 ms
  streamInfo[10] = (sampleRate >> 12) & 0xff;
  streamInfo[11] = (sampleRate >> 4) & 0xff;
  streamInfo[12] = ((sampleRate & 0x0f) << 4) | ((channelsMinus1 & 0x07) << 1) | ((bpsMinus1 >> 4) & 0x01);
  streamInfo[13] = ((bpsMinus1 & 0x0f) << 4) | (Math.floor(totalSamples / 0x100000000) & 0x0f);
  streamInfo.writeUInt32BE(totalSamples >>> 0, 14);
  const streamHeader = Buffer.from([0x00, 0x00, 0x00, 34]); // type 0, not last, length 34

  // VORBIS_COMMENT
  const vendor = Buffer.from('TunesyncTest', 'utf8');
  const entries = Object.entries(tags).map(([k, v]) => Buffer.from(`${k}=${v}`, 'utf8'));
  const vcParts: Buffer[] = [];
  const vLen = Buffer.alloc(4);
  vLen.writeUInt32LE(vendor.length, 0);
  vcParts.push(vLen, vendor);
  const cBuf = Buffer.alloc(4);
  cBuf.writeUInt32LE(entries.length, 0);
  vcParts.push(cBuf);
  for (const e of entries) {
    const eLen = Buffer.alloc(4);
    eLen.writeUInt32LE(e.length, 0);
    vcParts.push(eLen, e);
  }
  const vcBody = Buffer.concat(vcParts);
  const vcHeader = Buffer.from([
    0x84, // isLast (0x80) | blockType 4
    (vcBody.length >> 16) & 0xff,
    (vcBody.length >> 8) & 0xff,
    vcBody.length & 0xff,
  ]);

  return Buffer.concat([magic, streamHeader, streamInfo, vcHeader, vcBody]);
}

function encodeSynchsafe(n: number): Buffer {
  return Buffer.from([
    (n >> 21) & 0x7f,
    (n >> 14) & 0x7f,
    (n >> 7) & 0x7f,
    n & 0x7f,
  ]);
}

function buildMinimalId3v24Mp3(frames: Record<string, string>): Buffer {
  const frameBuffers: Buffer[] = [];
  for (const [id, text] of Object.entries(frames)) {
    const payload = Buffer.concat([Buffer.from([0x03]), Buffer.from(text, 'utf8')]); // encoding 3 = UTF-8
    const header = Buffer.concat([
      Buffer.from(id, 'ascii'),
      encodeSynchsafe(payload.length),
      Buffer.from([0x00, 0x00]),
    ]);
    frameBuffers.push(header, payload);
  }
  const body = Buffer.concat(frameBuffers);
  const tagHeader = Buffer.concat([
    Buffer.from('ID3', 'ascii'),
    Buffer.from([4, 0, 0]),
    encodeSynchsafe(body.length),
  ]);
  return Buffer.concat([tagHeader, body, Buffer.alloc(64)]);
}

class StubSpotifyAdapter implements MusicPlatformAdapter<PlatformCredentials> {
  readonly platform: Platform = 'spotify';
  tracks: CanonicalTrack[] = [];

  async checkAuthHealth() {
    return { status: 'ACTIVE' as const, message: 'OK' };
  }
  async listUserPlaylists(): Promise<PlaylistSummary[]> {
    return [{ id: 'pl_1', name: 'Lossless Check', trackCount: this.tracks.length, editable: true }];
  }
  async getPlaylistFingerprint(): Promise<string | null> {
    return 'fp1';
  }
  async getPlaylistTracks(_acc: AccountContext, _pid: string): Promise<CanonicalTrack[]> {
    return this.tracks;
  }
  async searchByIsrc(): Promise<Map<string, CanonicalTrack[]>> {
    return new Map();
  }
  async searchTracks(_acc: AccountContext, _q: SearchQuery): Promise<CanonicalTrack[]> {
    return [];
  }
  async addTracks(): Promise<void> {}
}

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 10: Local Music Folder Direct Scanner & Apple Music XML Interop', () => {
  it('10.1 scans real binary FLAC & MP3 tags incrementally, matches a streaming playlist, exports M3U8 and purchase wishlist', async () => {
    const dataDir = makeTempDir('tunesync-p10-data-');
    const musicDir = makeTempDir('tunesync-p10-music-');

    // Create nested local music directory with real tagged FLAC, MP3, and path-inferred M4A
    const jayDir = path.join(musicDir, '周杰伦', '叶惠美');
    fs.mkdirSync(jayDir, { recursive: true });
    fs.writeFileSync(
      path.join(jayDir, '03 - 晴天.flac'),
      buildMinimalFlacBuffer({
        TITLE: '晴天',
        ARTIST: '周杰伦',
        ALBUM: '叶惠美',
        DATE: '2003-07-31',
        ISRC: 'TWK970300303',
      }),
    );

    const mp3Dir = path.join(musicDir, 'Daft Punk', 'Random Access Memories');
    fs.mkdirSync(mp3Dir, { recursive: true });
    fs.writeFileSync(
      path.join(mp3Dir, '05 - Instant Crush.mp3'),
      buildMinimalId3v24Mp3({
        TIT2: 'Instant Crush',
        TPE1: 'Daft Punk',
        TALB: 'Random Access Memories',
        TDRC: '2013',
        TLEN: '337000',
      }),
    );

    const fallbackDir = path.join(musicDir, 'Coldplay', 'Parachutes');
    fs.mkdirSync(fallbackDir, { recursive: true });
    fs.writeFileSync(path.join(fallbackDir, '05 - Yellow.m4a'), Buffer.alloc(32));

    const spotify = new StubSpotifyAdapter();
    spotify.tracks = [
      {
        platform: 'spotify',
        trackId: 'sp_1',
        title: '晴天',
        artists: ['周杰伦'],
        album: '叶惠美',
        isrc: 'TWK970300303',
        durationMs: 240_000,
      },
      {
        platform: 'spotify',
        trackId: 'sp_2',
        title: 'Instant Crush',
        artists: ['Daft Punk'],
        durationMs: 337_000,
      },
      {
        platform: 'spotify',
        trackId: 'sp_3',
        title: 'Midnight City',
        artists: ['M83'],
        album: "Hurry Up, We're Dreaming",
        durationMs: 243_000,
      },
    ];

    const bundle = await buildServer({
      dataDir,
      adapters: new AdapterRegistry({ spotify }),
      enableScheduler: false,
    });
    const { app, ctx } = bundle;

    ctx.db
      .insert(platformAccounts)
      .values({
        id: 'acc_sp',
        platform: 'spotify',
        displayName: 'Spotify Main',
        authMode: 'oauth',
        credentialsEncrypted: encryptJson({ accessToken: 'tok' }, dataDir),
        healthStatus: 'ACTIVE',
        createdAt: Date.now(),
      })
      .run();

    // 1. Add and scan local folder
    const addRes = await app.inject({
      method: 'POST',
      url: '/api/local-folders',
      payload: {
        name: 'My Lossless NAS',
        folderPath: musicDir,
        scanImmediately: true,
      },
    });
    expect(addRes.statusCode).toBe(201);
    const added = addRes.json();
    expect(added.folder.trackCount).toBe(3);
    expect(added.folder.losslessCount).toBe(1);
    expect(added.scanResult.addedOrUpdated).toBe(3);

    // 2. Verify FLAC & MP3 tags parsed accurately
    const tracksRes = await app.inject({
      method: 'GET',
      url: `/api/local-folders/${added.folder.id}/tracks`,
    });
    expect(tracksRes.statusCode).toBe(200);
    const tracksBody = tracksRes.json();
    const flacTrack = tracksBody.tracks.find((t: { format: string }) => t.format === 'FLAC');
    expect(flacTrack).toMatchObject({
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      year: '2003',
      isrc: 'TWK970300303',
      lossless: true,
      sampleRateHz: 96000,
      bitDepth: 24,
      durationMs: 240000,
    });
    const mp3Track = tracksBody.tracks.find((t: { format: string }) => t.format === 'MP3');
    expect(mp3Track).toMatchObject({
      title: 'Instant Crush',
      artists: ['Daft Punk'],
      album: 'Random Access Memories',
      year: '2013',
      durationMs: 337000,
      lossless: false,
    });

    // 3. Incremental rescan skips all unchanged files
    const rescanRes = await app.inject({
      method: 'POST',
      url: `/api/local-folders/${added.folder.id}/scan`,
    });
    expect(rescanRes.statusCode).toBe(200);
    expect(rescanRes.json().skippedUnchanged).toBe(3);
    expect(rescanRes.json().addedOrUpdated).toBe(0);

    // 4. Match Spotify playlist against local folder -> 2/3 matched, 1 missing with store purchase links & M3U8
    const matchRes = await app.inject({
      method: 'POST',
      url: `/api/local-folders/${added.folder.id}/match-playlist`,
      payload: {
        accountId: 'acc_sp',
        playlistId: 'pl_1',
        playlistName: 'Lossless Check',
        pathMode: 'relative',
      },
    });
    expect(matchRes.statusCode).toBe(200);
    const matchBody = matchRes.json();
    expect(matchBody.matchedCount).toBe(2);
    expect(matchBody.missingCount).toBe(1);
    expect(matchBody.m3u8Content).toContain('#EXTM3U');
    expect(matchBody.m3u8Content).toContain('03 - 晴天.flac');
    expect(matchBody.m3u8Content).toContain('05 - Instant Crush.mp3');
    expect(matchBody.wishlistMarkdown).toContain('Midnight City');
    expect(matchBody.wishlistMarkdown).toContain('bandcamp.com');
    expect(matchBody.wishlistCsv).toContain('qobuz.com');

    // 5. Reverse-import tracks list works
    const transferRes = await app.inject({
      method: 'GET',
      url: `/api/local-folders/${added.folder.id}/transfer-tracks`,
    });
    expect(transferRes.statusCode).toBe(200);
    expect(transferRes.json().tracks).toHaveLength(3);

    await app.close();
  });

  it('10.2 exports and imports Apple Music / iTunes Library XML bidirectionally with multi-playlist switching', async () => {
    const dataDir = makeTempDir('tunesync-p10-xml-');
    const bundle = await buildServer({ dataDir, enableScheduler: false });
    const { app } = bundle;

    // 1. Export tracks to standard Apple Music XML
    const exportRes = await app.inject({
      method: 'POST',
      url: '/api/transfer/export',
      payload: {
        format: 'xml',
        playlistName: 'Late Night Jazz & Mandopop',
        tracks: [
          {
            index: 0,
            title: '七里香',
            artists: ['周杰伦'],
            album: '七里香',
            durationMs: 299000,
            isrc: 'TWK970400401',
          },
          {
            index: 1,
            title: 'Take Five',
            artists: ['The Dave Brubeck Quartet'],
            album: 'Time Out',
            durationMs: 324000,
          },
        ],
      },
    });
    expect(exportRes.statusCode).toBe(200);
    const exported = exportRes.json();
    expect(exported.fileName).toBe('Late Night Jazz & Mandopop.xml');
    expect(exported.content).toContain('<plist version="1.0">');
    expect(exported.content).toContain('<key>Name</key><string>七里香</string>');
    expect(exported.content).toContain('<key>Name</key><string>Late Night Jazz &amp; Mandopop</string>');

    // 2. Round-trip parse exported XML cleanly
    const roundTripRes = await app.inject({
      method: 'POST',
      url: '/api/transfer/parse-file',
      payload: {
        content: exported.content,
        fileName: exported.fileName,
        format: 'auto',
      },
    });
    expect(roundTripRes.statusCode).toBe(200);
    const roundTrip = roundTripRes.json();
    expect(roundTrip.detectedFormat).toBe('xml');
    expect(roundTrip.playlistName).toBe('Late Night Jazz & Mandopop');
    expect(roundTrip.tracks).toHaveLength(2);
    expect(roundTrip.tracks[0]).toMatchObject({
      title: '七里香',
      artists: ['周杰伦'],
      album: '七里香',
      durationMs: 299000,
      isrc: 'TWK970400401',
    });

    // 3. Multi-playlist macOS Music Library.xml allows switching playlists
    const multiPlaylistXml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Tracks</key>
  <dict>
    <key>101</key>
    <dict>
      <key>Track ID</key><integer>101</integer>
      <key>Name</key><string>Track Alpha</string>
      <key>Artist</key><string>Artist One</string>
      <key>Total Time</key><integer>200000</integer>
    </dict>
    <key>102</key>
    <dict>
      <key>Track ID</key><integer>102</integer>
      <key>Name</key><string>Track Beta</string>
      <key>Artist</key><string>Artist Two</string>
      <key>Total Time</key><integer>210000</integer>
    </dict>
  </dict>
  <key>Playlists</key>
  <array>
    <dict>
      <key>Name</key><string>Library</string>
      <key>Master</key><true/>
      <key>Playlist Items</key>
      <array>
        <dict><key>Track ID</key><integer>101</integer></dict>
        <dict><key>Track ID</key><integer>102</integer></dict>
      </array>
    </dict>
    <dict>
      <key>Name</key><string>Commute Mix</string>
      <key>Playlist Items</key>
      <array>
        <dict><key>Track ID</key><integer>101</integer></dict>
      </array>
    </dict>
    <dict>
      <key>Name</key><string>Study Focus</string>
      <key>Playlist Items</key>
      <array>
        <dict><key>Track ID</key><integer>102</integer></dict>
      </array>
    </dict>
  </array>
</dict>
</plist>`;

    const firstParse = await app.inject({
      method: 'POST',
      url: '/api/transfer/parse-file',
      payload: { content: multiPlaylistXml, fileName: 'Library.xml', format: 'auto' },
    });
    expect(firstParse.statusCode).toBe(200);
    const firstBody = firstParse.json();
    expect(firstBody.playlistName).toBe('Commute Mix');
    expect(firstBody.tracks.map((t: { title: string }) => t.title)).toEqual(['Track Alpha']);
    expect(firstBody.availablePlaylists.length).toBe(3);

    const switchedParse = await app.inject({
      method: 'POST',
      url: '/api/transfer/parse-file',
      payload: {
        content: multiPlaylistXml,
        fileName: 'Library.xml',
        format: 'xml',
        xmlPlaylistName: 'Study Focus',
      },
    });
    expect(switchedParse.statusCode).toBe(200);
    expect(switchedParse.json().playlistName).toBe('Study Focus');
    expect(switchedParse.json().tracks.map((t: { title: string }) => t.title)).toEqual([
      'Track Beta',
    ]);

    expect(MCP_TOOL_COUNT).toBeGreaterThanOrEqual(61);

    await app.close();
  });
});

describe('Ticket 01: Local Music Folder foundations', () => {
  it('indexes core tags and track positions from FLAC, ID3v2.2/2.3/2.4, and MP4 without changing audio bytes', async () => {
    const dataDir = makeTempDir('tunesync-ticket01-tags-data-');
    const musicDir = makeTempDir('tunesync-ticket01-tags-music-');
    const fixtures: Array<{ name: string; bytes: Buffer }> = [];

    const makeId3 = (major: 2 | 3 | 4, frames: Record<string, string>) => {
      const encoded = Object.entries(frames).map(([id, text]) => {
        const payload = Buffer.concat([Buffer.from([major === 2 ? 0 : 3]), Buffer.from(text, major === 2 ? 'latin1' : 'utf8')]);
        const size = Buffer.alloc(major === 2 ? 3 : 4);
        if (major === 2) {
          size[0] = (payload.length >> 16) & 0xff;
          size[1] = (payload.length >> 8) & 0xff;
          size[2] = payload.length & 0xff;
        } else if (major === 4) {
          encodeSynchsafe(payload.length).copy(size);
        } else {
          size.writeUInt32BE(payload.length);
        }
        return Buffer.concat([Buffer.from(id, 'ascii'), size, ...(major === 2 ? [] : [Buffer.alloc(2)]), payload]);
      });
      const body = Buffer.concat(encoded);
      return Buffer.concat([
        Buffer.from('ID3', 'ascii'),
        Buffer.from([major, 0, 0]),
        encodeSynchsafe(body.length),
        body,
      ]);
    };
    const atom = (type: string, body: Buffer) => {
      const header = Buffer.alloc(8);
      header.writeUInt32BE(body.length + 8);
      header.write(type, 4, 'latin1');
      return Buffer.concat([header, body]);
    };
    const mp4Text = (type: string, text: string) =>
      atom(type, atom('data', Buffer.concat([Buffer.alloc(8), Buffer.from(text, 'utf8')])));
    const mp4Position = (type: string, index: number, total: number, padded = true) => {
      const body = Buffer.alloc(padded ? 16 : 14);
      body.writeUInt16BE(index, 10);
      body.writeUInt16BE(total, 12);
      return atom(type, atom('data', body));
    };
    const makeMp4Bytes = (diskPadded: boolean) => {
      const mp4Tags = Buffer.concat([
        mp4Text('©nam', 'MP4 Song'),
        mp4Text('aART', 'MP4 Album Artist'),
        mp4Position('trkn', 5, 12),
        mp4Position('disk', 2, 3, diskPadded),
      ]);
      return Buffer.concat([
        atom('moov', atom('udta', atom('meta', Buffer.concat([Buffer.alloc(4), atom('ilst', mp4Tags)])))),
      ]);
    };
    const mp4Bytes = makeMp4Bytes(false);
    const paddedMp4Bytes = makeMp4Bytes(true);

    const flacBytes = buildMinimalFlacBuffer({
      TITLE: 'FLAC Song',
      ARTIST: 'FLAC Artist',
      ALBUMARTIST: 'FLAC Album Artist',
      ALBUM: 'Album',
      TRACKNUMBER: '03/12',
      DISCNUMBER: '02/03',
    });
    const albumOnlyBytes = buildMinimalFlacBuffer({ ALBUM: 'Album' });
    const isrcOnlyBytes = buildMinimalFlacBuffer({ ISRC: 'USABC1234567' });
    const albumArtistOnlyBytes = buildMinimalFlacBuffer({ ALBUMARTIST: 'Album Artist Only' });
    const invalidPositionsBytes = buildMinimalFlacBuffer({ TITLE: 'Invalid', TRACKNUMBER: '0/3', DISCNUMBER: '1000/1001' });
    const negativePositionsBytes = buildMinimalFlacBuffer({ TITLE: 'Negative', TRACKNUMBER: '-1/3', DISCNUMBER: '1/-2' });
    fixtures.push(
      { name: 'flac.flac', bytes: flacBytes },
      { name: 'album-only.flac', bytes: albumOnlyBytes },
      { name: 'isrc-only.flac', bytes: isrcOnlyBytes },
      { name: 'album-artist-only.flac', bytes: albumArtistOnlyBytes },
      { name: 'invalid-positions.flac', bytes: invalidPositionsBytes },
      { name: 'negative-positions.flac', bytes: negativePositionsBytes },
      { name: 'id3-22.mp3', bytes: makeId3(2, { TT2: 'ID3 2.2', TP1: 'Artist', TP2: 'Album Artist', TRK: '7/9', TPA: '1/2' }) },
      { name: 'id3-23.mp3', bytes: makeId3(3, { TIT2: 'ID3 2.3', TPE1: 'Artist', TPE2: 'Album Artist', TRCK: '8/9', TPOS: '2/2' }) },
      { name: 'id3-24.mp3', bytes: makeId3(4, { TIT2: 'ID3 2.4', TPE1: 'Artist', TPE2: 'Album Artist', TRCK: '9/10', TPOS: '1/2' }) },
      { name: 'mp4.m4a', bytes: mp4Bytes },
      { name: 'mp4-padded-disk.m4a', bytes: paddedMp4Bytes },
    );
    for (const fixture of fixtures) fs.writeFileSync(path.join(musicDir, fixture.name), fixture.bytes);

    const { app } = await buildServer({ dataDir, enableScheduler: false });
    const add = await app.inject({ method: 'POST', url: '/api/local-folders', payload: { folderPath: musicDir } });
    expect(add.statusCode).toBe(201);
    const folderId = add.json().folder.id as string;
    const tracks = (await app.inject({ method: 'GET', url: `/api/local-folders/${folderId}/tracks?pageSize=50` })).json().tracks as Array<Record<string, unknown>>;
    const byName = new Map(tracks.map((track) => [track.fileName, track]));
    expect(byName.get('flac.flac')).toMatchObject({ albumArtist: 'FLAC Album Artist', trackNumber: 3, discNumber: 2, hasEmbeddedTags: true });
    expect(byName.get('album-only.flac')).toMatchObject({ album: 'Album', hasEmbeddedTags: false });
    expect(byName.get('isrc-only.flac')).toMatchObject({ isrc: 'USABC1234567', hasEmbeddedTags: false });
    expect(byName.get('album-artist-only.flac')).toMatchObject({ albumArtist: 'Album Artist Only', hasEmbeddedTags: true });
    expect(byName.get('invalid-positions.flac')).toMatchObject({ trackNumber: null, discNumber: null });
    expect(byName.get('negative-positions.flac')).toMatchObject({ trackNumber: null, discNumber: null });
    expect(byName.get('id3-22.mp3')).toMatchObject({ albumArtist: 'Album Artist', trackNumber: 7, discNumber: 1, hasEmbeddedTags: true });
    expect(byName.get('id3-23.mp3')).toMatchObject({ albumArtist: 'Album Artist', trackNumber: 8, discNumber: 2, hasEmbeddedTags: true });
    expect(byName.get('id3-24.mp3')).toMatchObject({ albumArtist: 'Album Artist', trackNumber: 9, discNumber: 1, hasEmbeddedTags: true });
    expect(byName.get('mp4.m4a')).toMatchObject({ albumArtist: 'MP4 Album Artist', trackNumber: 5, discNumber: 2, hasEmbeddedTags: true });
    expect(byName.get('mp4-padded-disk.m4a')).toMatchObject({ discNumber: 2 });
    for (const fixture of fixtures) {
      expect(fs.readFileSync(path.join(musicDir, fixture.name))).toEqual(fixture.bytes);
    }
    await app.close();
  });

  it('preserves indexed overflow and hash on schema backfill while applying scan limit edge cases', async () => {
    const dataDir = makeTempDir('tunesync-ticket01-scan-data-');
    const musicDir = makeTempDir('tunesync-ticket01-scan-music-');
    const oneTrackDir = makeTempDir('tunesync-ticket01-one-track-');
    fs.writeFileSync(path.join(musicDir, 'first.flac'), buildMinimalFlacBuffer({ TITLE: 'First', ALBUMARTIST: 'Album Artist', TRACKNUMBER: '03/12', DISCNUMBER: '02/03' }));
    fs.writeFileSync(path.join(musicDir, 'second.flac'), buildMinimalFlacBuffer({ TITLE: 'Second', ARTIST: 'Artist' }));
    fs.writeFileSync(path.join(oneTrackDir, 'only.flac'), buildMinimalFlacBuffer({ TITLE: 'Only' }));

    const priorLimit = process.env.LOCAL_FOLDER_MAX_SCAN_FILES;
    process.env.LOCAL_FOLDER_MAX_SCAN_FILES = '0';
    const { app, ctx } = await buildServer({ dataDir, enableScheduler: false });
    try {
      const added = await app.inject({ method: 'POST', url: '/api/local-folders', payload: { folderPath: musicDir } });
      expect(added.statusCode).toBe(201);
      const folderId = added.json().folder.id as string;
      expect(added.json().scanResult).toMatchObject({ scannedFiles: 2, truncated: false, maxScanFiles: 0 });

      ctx.sqlite.prepare(`UPDATE local_music_tracks SET tag_schema_version = 0, album_artist = NULL, track_number = NULL, disc_number = NULL, has_embedded_tags = 0, modified_at_ms = ROUND(modified_at_ms), content_sha256 = ? WHERE folder_id = ? AND file_name = ?`).run('cached-digest', folderId, 'first.flac');
      const backfill = await app.inject({ method: 'POST', url: `/api/local-folders/${folderId}/scan` });
      expect(backfill.statusCode).toBe(200);
      expect(backfill.json()).toMatchObject({ addedOrUpdated: 1, skippedUnchanged: 1 });
      const backfilled = ctx.sqlite.prepare(`SELECT content_sha256, album_artist, track_number, disc_number, has_embedded_tags, tag_schema_version FROM local_music_tracks WHERE folder_id = ? AND file_name = ?`).get(folderId, 'first.flac') as Record<string, unknown>;
      expect(backfilled).toMatchObject({ content_sha256: 'cached-digest', album_artist: 'Album Artist', track_number: 3, disc_number: 2, has_embedded_tags: 1, tag_schema_version: 1 });

      fs.appendFileSync(path.join(musicDir, 'first.flac'), Buffer.from('changed'));
      const changed = await app.inject({ method: 'POST', url: `/api/local-folders/${folderId}/scan` });
      expect(changed.statusCode).toBe(200);
      const changedRow = ctx.sqlite.prepare(`SELECT content_sha256 FROM local_music_tracks WHERE folder_id = ? AND file_name = ?`).get(folderId, 'first.flac') as { content_sha256: string | null };
      expect(changedRow.content_sha256).toBeNull();

      process.env.LOCAL_FOLDER_MAX_SCAN_FILES = '1';
      const limited = await app.inject({ method: 'POST', url: `/api/local-folders/${folderId}/scan` });
      expect(limited.statusCode).toBe(200);
      expect(limited.json()).toMatchObject({ truncated: true, maxScanFiles: 1, removedMissing: 0 });
      expect(limited.json().warnings.join(' ')).toContain('1');
      const indexed = ctx.sqlite.prepare(`SELECT COUNT(*) AS count FROM local_music_tracks WHERE folder_id = ?`).get(folderId) as { count: number };
      expect(indexed.count).toBe(2);

      const exactLimit = await app.inject({ method: 'POST', url: '/api/local-folders', payload: { folderPath: oneTrackDir } });
      expect(exactLimit.statusCode).toBe(201);
      expect(exactLimit.json().scanResult).toMatchObject({ scannedFiles: 1, truncated: false, maxScanFiles: 1 });

      for (const invalidLimit of ['invalid', '-1']) {
        process.env.LOCAL_FOLDER_MAX_SCAN_FILES = invalidLimit;
        const fallback = await app.inject({ method: 'POST', url: `/api/local-folders/${exactLimit.json().folder.id}/scan` });
        expect(fallback.statusCode).toBe(200);
        expect(fallback.json().maxScanFiles).toBe(25_000);
        expect(fallback.json().truncated).toBe(false);
      }
    } finally {
      await app.close();
      if (priorLimit === undefined) delete process.env.LOCAL_FOLDER_MAX_SCAN_FILES;
      else process.env.LOCAL_FOLDER_MAX_SCAN_FILES = priorLimit;
    }
  });
});

  it('migrates a pre-upgrade local-folder schema before scanning through HTTP', async () => {
    const dataDir = makeTempDir('tunesync-ticket01-legacy-db-');
    const musicDir = makeTempDir('tunesync-ticket01-legacy-music-');
    const trackPath = path.join(musicDir, 'legacy.flac');
    fs.writeFileSync(trackPath, buildMinimalFlacBuffer({ TITLE: 'Legacy Track', ALBUMARTIST: 'Legacy Album Artist', TRACKNUMBER: '04/09' }));
    const fileStat = fs.statSync(trackPath);
    const legacyFolderId = 'legacy-folder';
    const sqlite = new Database(path.join(dataDir, 'tunesync.db'));
    sqlite.exec(`
      CREATE TABLE local_music_folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        folder_path TEXT NOT NULL,
        track_count INTEGER NOT NULL DEFAULT 0,
        lossless_count INTEGER NOT NULL DEFAULT 0,
        total_size_bytes INTEGER NOT NULL DEFAULT 0,
        last_scanned_at INTEGER,
        last_scan_duration_ms INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE local_music_tracks (
        id TEXT PRIMARY KEY,
        folder_id TEXT NOT NULL REFERENCES local_music_folders(id) ON DELETE CASCADE,
        relative_path TEXT NOT NULL,
        file_name TEXT NOT NULL,
        format TEXT NOT NULL,
        lossless INTEGER NOT NULL DEFAULT 0,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        modified_at_ms INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        artists_json TEXT NOT NULL,
        album TEXT,
        year TEXT,
        duration_ms INTEGER,
        isrc TEXT,
        sample_rate_hz INTEGER,
        bit_depth INTEGER,
        bitrate_kbps INTEGER,
        updated_at INTEGER NOT NULL
      );
    `);
    sqlite.prepare(`INSERT INTO local_music_folders (id, name, folder_path, track_count, lossless_count, total_size_bytes, created_at) VALUES (?, ?, ?, 1, 1, ?, ?)`).run(legacyFolderId, 'Legacy Music', musicDir, fileStat.size, Date.now());
    sqlite.prepare(`INSERT INTO local_music_tracks (id, folder_id, relative_path, file_name, format, lossless, file_size_bytes, modified_at_ms, title, artists_json, updated_at) VALUES (?, ?, ?, ?, 'FLAC', 1, ?, ?, 'Old Title', '[]', ?)`).run('legacy-track', legacyFolderId, 'legacy.flac', 'legacy.flac', fileStat.size, Math.round(fileStat.mtimeMs), Date.now());
    const legacyColumns = (sqlite.prepare(`PRAGMA table_info(local_music_tracks)`).all() as Array<{ name: string }>).map((column) => column.name);
    expect(legacyColumns).not.toContain('tag_schema_version');
    expect(legacyColumns).not.toContain('content_sha256');
    sqlite.close();

    const { app, ctx } = await buildServer({ dataDir, enableScheduler: false });
    try {
      const scan = await app.inject({ method: 'POST', url: `/api/local-folders/${legacyFolderId}/scan` });
      expect(scan.statusCode).toBe(200);
      expect(scan.json()).toMatchObject({ scannedFiles: 1, addedOrUpdated: 1, skippedUnchanged: 0 });
      const folders = await app.inject({ method: 'GET', url: '/api/local-folders' });
      expect(folders.statusCode).toBe(200);
      expect(folders.json()[0]).toMatchObject({ id: legacyFolderId, priorityOrder: 0 });
      const tracks = await app.inject({ method: 'GET', url: `/api/local-folders/${legacyFolderId}/tracks` });
      expect(tracks.statusCode).toBe(200);
      expect(tracks.json().tracks[0]).toMatchObject({ title: 'Legacy Track', albumArtist: 'Legacy Album Artist', trackNumber: 4, hasEmbeddedTags: true });
      const migrated = ctx.sqlite.prepare(`SELECT content_sha256, modified_at_ms, tag_schema_version FROM local_music_tracks WHERE id = ?`).get('legacy-track') as { content_sha256: string | null; modified_at_ms: number; tag_schema_version: number };
      expect(migrated).toMatchObject({ content_sha256: null, modified_at_ms: fs.statSync(trackPath).mtimeMs, tag_schema_version: 1 });

      const unchanged = await app.inject({ method: 'POST', url: `/api/local-folders/${legacyFolderId}/scan` });
      expect(unchanged.statusCode).toBe(200);
      expect(unchanged.json()).toMatchObject({ addedOrUpdated: 0, skippedUnchanged: 1 });
    } finally {
      await app.close();
    }
  });
  it('invalidates a cached digest when a same-size file changes mtime within one rounded millisecond', async ({ skip }) => {
    const dataDir = makeTempDir('tunesync-ticket01-precise-mtime-data-');
    const musicDir = makeTempDir('tunesync-ticket01-precise-mtime-music-');
    const trackPath = path.join(musicDir, 'track.flac');
    fs.writeFileSync(trackPath, buildMinimalFlacBuffer({ TITLE: 'Precise Time' }));

    const { app, ctx } = await buildServer({ dataDir, enableScheduler: false });
    try {
      const added = await app.inject({ method: 'POST', url: '/api/local-folders', payload: { folderPath: musicDir } });
      expect(added.statusCode).toBe(201);
      const folderId = added.json().folder.id as string;
      const before = fs.statSync(trackPath);
      ctx.sqlite.prepare(`UPDATE local_music_tracks SET content_sha256 = ? WHERE folder_id = ?`).run('cached-digest', folderId);

      const targetMtimeMs = Math.round(before.mtimeMs) + 0.125;
      fs.utimesSync(trackPath, before.atime, targetMtimeMs / 1000);
      const after = fs.statSync(trackPath);
      if (after.mtimeMs === before.mtimeMs || Math.round(after.mtimeMs) !== Math.round(before.mtimeMs)) skip();

      const scanned = await app.inject({ method: 'POST', url: `/api/local-folders/${folderId}/scan` });
      expect(scanned.statusCode).toBe(200);
      const row = ctx.sqlite.prepare(`SELECT content_sha256, modified_at_ms FROM local_music_tracks WHERE folder_id = ?`).get(folderId) as { content_sha256: string | null; modified_at_ms: number };
      expect(row.content_sha256).toBeNull();
      expect(row.modified_at_ms).toBe(after.mtimeMs);
    } finally {
      await app.close();
    }
  });

  it('persists folder priority and validates quarantine paths through HTTP', async () => {
    const dataDir = makeTempDir('tunesync-ticket01-path-data-');
    const baseDir = makeTempDir('tunesync-ticket01-paths-');
    const musicDir = path.join(baseDir, 'music-a');
    const secondMusicDir = path.join(baseDir, 'music-b');
    const thirdMusicDir = path.join(baseDir, 'music-c');
    fs.mkdirSync(musicDir);
    fs.mkdirSync(secondMusicDir);
    fs.mkdirSync(thirdMusicDir);
    fs.writeFileSync(path.join(musicDir, 'normal.flac'), buildMinimalFlacBuffer({ TITLE: 'Normal' }));

    const { app, ctx } = await buildServer({ dataDir, enableScheduler: false });
    try {
      const addFolder = async (folderPath: string) => app.inject({
        method: 'POST',
        url: '/api/local-folders',
        payload: { folderPath, scanImmediately: false },
      });
      const first = await addFolder(musicDir);
      const second = await addFolder(secondMusicDir);
      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);
      const firstId = first.json().folder.id as string;
      const secondId = second.json().folder.id as string;
      expect((await app.inject({ method: 'GET', url: '/api/local-folders/settings' })).json()).toEqual({ quarantineDir: null });
      expect((await app.inject({ method: 'GET', url: '/api/local-folders' })).json().map((folder: { id: string }) => folder.id)).toEqual([firstId, secondId]);

      const descendant = path.join(musicDir, 'future', 'quarantine');
      const nestedRejected = await app.inject({ method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: descendant } });
      expect(nestedRejected.statusCode).toBe(400);
      expect(nestedRejected.json().error).toContain('重叠');
      expect(fs.existsSync(path.join(musicDir, 'future'))).toBe(false);

      const musicAlias = path.join(baseDir, 'music-alias');
      fs.symlinkSync(musicDir, musicAlias, 'dir');
      const symlinkRejected = await app.inject({ method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: path.join(musicAlias, 'missing', 'quarantine') } });
      expect(symlinkRejected.statusCode).toBe(400);

      const quarantineDir = path.join(baseDir, 'reserved', 'quarantine');
      const saved = await app.inject({ method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir } });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toEqual({ quarantineDir: fs.realpathSync(path.resolve(quarantineDir)) });
      const queried = await app.inject({ method: 'GET', url: '/api/local-folders/settings' });
      expect(queried.json()).toEqual(saved.json());
      expect(fs.statSync(quarantineDir).isDirectory()).toBe(true);
      expect(() => fs.accessSync(quarantineDir, fs.constants.W_OK)).not.toThrow();
      for (const overlappingPath of [musicDir, baseDir]) {
        const rejected = await app.inject({ method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: overlappingPath } });
        expect(rejected.statusCode).toBe(400);
        expect(rejected.json().error).toContain('重叠');
      }
      expect((await addFolder(quarantineDir)).statusCode).toBe(400);
      expect((await addFolder(baseDir)).statusCode).toBe(400);

      const nestedQuarantine = path.join(musicDir, 'managed-quarantine');
      fs.mkdirSync(nestedQuarantine);
      fs.writeFileSync(path.join(nestedQuarantine, 'hidden.flac'), buildMinimalFlacBuffer({ TITLE: 'Hidden' }));
      const encryptedLegacySetting = encryptJson({ quarantineDir: nestedQuarantine }, dataDir);
      ctx.db.insert(appSettings).values({ key: 'local_folder_quarantine_dir', valueEncrypted: encryptedLegacySetting, updatedAt: Date.now() }).onConflictDoUpdate({ target: appSettings.key, set: { valueEncrypted: encryptedLegacySetting, updatedAt: Date.now() } }).run();
      const scanned = await app.inject({ method: 'POST', url: `/api/local-folders/${firstId}/scan` });
      expect(scanned.statusCode).toBe(200);
      expect(scanned.json().scannedFiles).toBe(1);
      const indexedTracks = await app.inject({ method: 'GET', url: `/api/local-folders/${firstId}/tracks?pageSize=50` });
      expect(indexedTracks.json().tracks.map((track: { fileName: string }) => track.fileName)).toEqual(['normal.flac']);

      const reordered = await app.inject({ method: 'PUT', url: '/api/local-folders/priority', payload: { folderIds: [secondId, firstId] } });
      expect(reordered.statusCode).toBe(200);
      expect(reordered.json().map((folder: { id: string; priorityOrder: number }) => [folder.id, folder.priorityOrder])).toEqual([[secondId, 0], [firstId, 1]]);
      const third = await addFolder(thirdMusicDir);
      expect(third.statusCode).toBe(201);
      const refreshed = await app.inject({ method: 'GET', url: '/api/local-folders' });
      expect(refreshed.json().map((folder: { id: string; priorityOrder: number }) => [folder.id, folder.priorityOrder])).toEqual([[secondId, 0], [firstId, 1], [third.json().folder.id, 2]]);
      const invalidOrder = await app.inject({ method: 'PUT', url: '/api/local-folders/priority', payload: { folderIds: [secondId, secondId] } });
      expect(invalidOrder.statusCode).toBe(400);

      const upperCaseDir = path.join(baseDir, 'Music');
      const lowerCaseDir = path.join(baseDir, 'music');
      fs.mkdirSync(upperCaseDir);
      if (!fs.existsSync(lowerCaseDir)) fs.mkdirSync(lowerCaseDir);
      const upperCaseIdentity = fs.statSync(upperCaseDir);
      const lowerCaseIdentity = fs.statSync(lowerCaseDir);
      if (upperCaseIdentity.dev !== lowerCaseIdentity.dev || upperCaseIdentity.ino !== lowerCaseIdentity.ino) {
        expect(fs.realpathSync(upperCaseDir)).not.toBe(fs.realpathSync(lowerCaseDir));
        const upperCaseFolder = await addFolder(upperCaseDir);
        expect(upperCaseFolder.statusCode).toBe(201);
        const caseDistinctQuarantine = await app.inject({ method: 'PUT', url: '/api/local-folders/settings', payload: { quarantineDir: lowerCaseDir } });
        expect(caseDistinctQuarantine.statusCode).toBe(200);
        expect((await addFolder(lowerCaseDir)).statusCode).toBe(400);
      }
    } finally {
      await app.close();
    }
  });

  it('reorders more than 1000 registered folders through the HTTP API', async () => {
    const dataDir = makeTempDir('tunesync-ticket01-large-order-data-');
    const { app, ctx } = await buildServer({ dataDir, enableScheduler: false });
    try {
      const folderIds = Array.from({ length: 1_001 }, (_, index) => `folder-${index}`);
      const insertFolder = ctx.sqlite.prepare(`
        INSERT INTO local_music_folders
          (id, name, folder_path, priority_order, track_count, lossless_count, total_size_bytes, created_at)
        VALUES (?, ?, ?, ?, 0, 0, 0, ?)
      `);
      const insertFolders = ctx.sqlite.transaction(() => {
        folderIds.forEach((id, index) => {
          insertFolder.run(id, id, `/music/${id}`, index, Date.now());
        });
      });
      insertFolders();

      const reordered = await app.inject({ method: 'PUT', url: '/api/local-folders/priority', payload: { folderIds: [...folderIds].reverse() } });
      expect(reordered.statusCode).toBe(200);
      const listed = await app.inject({ method: 'GET', url: '/api/local-folders' });
      expect(listed.statusCode).toBe(200);
      expect(listed.json()).toHaveLength(1_001);
      expect(listed.json()[0]).toMatchObject({ id: folderIds[1_000], priorityOrder: 0 });
      expect(listed.json()[1_000]).toMatchObject({ id: folderIds[0], priorityOrder: 1_000 });
    } finally {
      await app.close();
    }
  });
  it('answers health requests after a scan has committed a database batch and before the scan finishes', async () => {
    const priorLimit = process.env.LOCAL_FOLDER_MAX_SCAN_FILES;
    process.env.LOCAL_FOLDER_MAX_SCAN_FILES = '0';
    const dataDir = makeTempDir('tunesync-ticket01-yield-data-');
    const musicDir = makeTempDir('tunesync-ticket01-yield-music-');
    const fixture = buildMinimalFlacBuffer({ TITLE: 'Yielded Track' });
    for (let index = 0; index < 2_500; index += 1) {
      fs.writeFileSync(path.join(musicDir, `track-${index}.flac`), fixture);
    }
    const { app, ctx } = await buildServer({ dataDir, enableScheduler: false });
    try {
      const added = await app.inject({ method: 'POST', url: '/api/local-folders', payload: { folderPath: musicDir, scanImmediately: false } });
      const folderId = added.json().folder.id as string;
      let scanFinished = false;
      const scanPromise = app.inject({ method: 'POST', url: `/api/local-folders/${folderId}/scan` }).then((response) => {
        scanFinished = true;
        return response;
      });
      const countRows = ctx.sqlite.prepare(`SELECT COUNT(*) AS count FROM local_music_tracks WHERE folder_id = ?`);
      const getIndexedTrackCount = () => {
        const row = countRows.get(folderId) as { count: number };
        return row.count;
      };
      const deadline = Date.now() + 15_000;
      while (getIndexedTrackCount() < 500 && !scanFinished && Date.now() < deadline) {
        await yieldImmediate();
      }
      expect(getIndexedTrackCount()).toBeGreaterThanOrEqual(500);
      expect(scanFinished).toBe(false);
      const health = await app.inject({ method: 'GET', url: '/api/health' });
      expect(health.statusCode).toBe(200);
      expect(health.json().status).toBe('ok');
      expect(scanFinished).toBe(false);
      const result = await scanPromise;
      expect(result.statusCode).toBe(200);
      expect(result.json()).toMatchObject({ scannedFiles: 2_500, truncated: false });
    } finally {
      if (priorLimit === undefined) delete process.env.LOCAL_FOLDER_MAX_SCAN_FILES;
      else process.env.LOCAL_FOLDER_MAX_SCAN_FILES = priorLimit;
      await app.close();
    }
  });

  it('rejects folder deletion during an active scan without corrupting the scan or index', async () => {
    const priorLimit = process.env.LOCAL_FOLDER_MAX_SCAN_FILES;
    process.env.LOCAL_FOLDER_MAX_SCAN_FILES = '0';
    const dataDir = makeTempDir('tunesync-ticket01-delete-scan-data-');
    const musicDir = makeTempDir('tunesync-ticket01-delete-scan-music-');
    const fixture = buildMinimalFlacBuffer({ TITLE: 'Active Scan' });
    for (let index = 0; index < 2_500; index += 1) {
      fs.writeFileSync(path.join(musicDir, `track-${index}.flac`), fixture);
    }

    const { app, ctx } = await buildServer({ dataDir, enableScheduler: false });
    try {
      const added = await app.inject({ method: 'POST', url: '/api/local-folders', payload: { folderPath: musicDir, scanImmediately: false } });
      expect(added.statusCode).toBe(201);
      const folderId = added.json().folder.id as string;
      let scanFinished = false;
      const scanPromise = app.inject({ method: 'POST', url: `/api/local-folders/${folderId}/scan` }).then((response) => {
        scanFinished = true;
        return response;
      });
      const countRows = ctx.sqlite.prepare(`SELECT COUNT(*) AS count FROM local_music_tracks WHERE folder_id = ?`);
      const getIndexedTrackCount = () => {
        const row = countRows.get(folderId) as { count: number };
        return row.count;
      };
      const deadline = Date.now() + 15_000;
      while (getIndexedTrackCount() < 500 && !scanFinished && Date.now() < deadline) {
        await yieldImmediate();
      }
      expect(getIndexedTrackCount()).toBeGreaterThanOrEqual(500);
      expect(scanFinished).toBe(false);

      const rejectedConcurrentScan = await app.inject({ method: 'POST', url: `/api/local-folders/${folderId}/scan` });
      expect(rejectedConcurrentScan.statusCode).toBe(409);
      const rejectedDelete = await app.inject({ method: 'DELETE', url: `/api/local-folders/${folderId}` });
      expect(rejectedDelete.statusCode).toBe(409);
      const scanResult = await scanPromise;
      expect(scanResult.statusCode).toBe(200);
      expect(scanResult.json()).toMatchObject({ scannedFiles: 2_500, truncated: false });
      expect(getIndexedTrackCount()).toBe(2_500);

      const deleted = await app.inject({ method: 'DELETE', url: `/api/local-folders/${folderId}` });
      expect(deleted.statusCode).toBe(200);
      expect(deleted.json()).toMatchObject({ deleted: true, id: folderId });
    } finally {
      if (priorLimit === undefined) delete process.env.LOCAL_FOLDER_MAX_SCAN_FILES;
      else process.env.LOCAL_FOLDER_MAX_SCAN_FILES = priorLimit;
      await app.close();
    }
  });
