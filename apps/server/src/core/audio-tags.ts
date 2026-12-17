import fs from 'node:fs';
import path from 'node:path';
import { splitArtistNames } from './playlist-formats.js';

export interface ParsedAudioTags {
  format: string;
  lossless: boolean;
  title: string;
  artists: string[];
  albumArtist: string | null;
  trackNumber: number | null;
  discNumber: number | null;
  hasEmbeddedTags: boolean;
  album: string | null;
  year: string | null;
  durationMs: number | null;
  isrc: string | null;
  sampleRateHz: number | null;
  bitDepth: number | null;
  bitrateKbps: number | null;
}

export const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  '.flac',
  '.mp3',
  '.m4a',
  '.alac',
  '.aac',
  '.ogg',
  '.opus',
  '.wav',
  '.aiff',
  '.aif',
  '.wv',
  '.ape',
  '.dsf',
]);

const LOSSLESS_EXTENSIONS = new Set(['.flac', '.alac', '.wav', '.aiff', '.aif', '.wv', '.ape', '.dsf']);

const HEADER_READ_BYTES = 512 * 1024;

export const TAG_SCHEMA_VERSION = 1;

function cleanTagString(raw: string | undefined | null): string {
  if (!raw) return '';
  return raw.replace(/\u0000+$/g, '').replace(/\u0000/g, ' ').trim();
}

function extractYear(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const m = raw.match(/\b(19\d{2}|20[0-2]\d)\b/);
  return m?.[1] ?? null;
}

function normalizeIsrc(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\s-]/g, '').trim().toUpperCase();
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(cleaned) ? cleaned : null;
}

function decodeId3Text(encoding: number, payload: Buffer): string {
  if (payload.length === 0) return '';
  if (encoding === 0) {
    return cleanTagString(payload.toString('latin1'));
  }
  if (encoding === 1) {
    // UTF-16 with BOM
    if (payload.length >= 2 && payload[0] === 0xfe && payload[1] === 0xff) {
      const swapped = Buffer.allocUnsafe(payload.length - 2);
      for (let i = 2; i + 1 < payload.length; i += 2) {
        swapped[i - 2] = payload[i + 1]!;
        swapped[i - 1] = payload[i]!;
      }
      return cleanTagString(swapped.toString('utf16le'));
    }
    const start = payload.length >= 2 && payload[0] === 0xff && payload[1] === 0xfe ? 2 : 0;
    return cleanTagString(payload.subarray(start).toString('utf16le'));
  }
  if (encoding === 2) {
    // UTF-16BE without BOM
    const len = payload.length - (payload.length % 2);
    const swapped = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i += 2) {
      swapped[i] = payload[i + 1]!;
      swapped[i + 1] = payload[i]!;
    }
    return cleanTagString(swapped.toString('utf16le'));
  }
  return cleanTagString(payload.toString('utf8'));
}

function readSynchsafeInt(buf: Buffer, offset: number): number {
  return (
    ((buf[offset]! & 0x7f) << 21) |
    ((buf[offset + 1]! & 0x7f) << 14) |
    ((buf[offset + 2]! & 0x7f) << 7) |
    (buf[offset + 3]! & 0x7f)
  );
}

interface RawMetaAccumulator {
  title?: string;
  artists: string[];
  rawArtists: string[];
  albumArtist?: string;
  album?: string;
  year?: string;
  durationMs?: number;
  isrc?: string;
  sampleRateHz?: number;
  bitDepth?: number;
  bitrateKbps?: number;
  trackNumber?: number;
  discNumber?: number;
  codecLossless?: boolean;
  codecFormat?: string;
}

function recordArtist(acc: RawMetaAccumulator, rawArtist: string): void {
  acc.rawArtists.push(rawArtist);
  acc.artists.push(...splitArtistNames(rawArtist));
}

function parsePositionNumber(raw: string): number | undefined {
  const match = raw.trim().match(/^(\d{1,3})(?:\s*\/\s*(\d{1,3}))?$/);
  if (!match) return undefined;
  const position = Number(match[1]);
  const total = match[2] === undefined ? undefined : Number(match[2]);
  if (position < 1 || position > 999 || (total !== undefined && (total < position || total > 999))) {
    return undefined;
  }
  return position;
}

function parseVorbisCommentBlock(buf: Buffer, acc: RawMetaAccumulator): void {
  if (buf.length < 8) return;
  let offset = 0;
  const vendorLen = buf.readUInt32LE(offset);
  offset += 4 + vendorLen;
  if (offset + 4 > buf.length) return;
  const count = buf.readUInt32LE(offset);
  offset += 4;

  for (let i = 0; i < count && offset + 4 <= buf.length; i += 1) {
    const len = buf.readUInt32LE(offset);
    offset += 4;
    if (len <= 0 || offset + len > buf.length) break;
    const entry = buf.subarray(offset, offset + len).toString('utf8');
    offset += len;
    const eqIdx = entry.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = entry.slice(0, eqIdx).trim().toUpperCase();
    const val = cleanTagString(entry.slice(eqIdx + 1));
    if (!val) continue;

    if (key === 'TITLE' && !acc.title) acc.title = val;
    else if (key === 'ARTIST') {
      recordArtist(acc, val);
    }
    else if (key === 'ALBUMARTIST' || key === 'ALBUM ARTIST') acc.albumArtist ??= val;
    else if (key === 'TRACKNUMBER' && acc.trackNumber === undefined) acc.trackNumber = parsePositionNumber(val);
    else if (key === 'DISCNUMBER' && acc.discNumber === undefined) acc.discNumber = parsePositionNumber(val);
    else if (key === 'ALBUM' && !acc.album) acc.album = val;
    else if ((key === 'DATE' || key === 'YEAR' || key === 'ORIGINALDATE') && !acc.year) {
      acc.year = extractYear(val) ?? undefined;
    } else if (key === 'ISRC' && !acc.isrc) {
      acc.isrc = normalizeIsrc(val) ?? undefined;
    }
  }
}

function parseFlac(buf: Buffer, fileSizeBytes: number, acc: RawMetaAccumulator): void {
  if (buf.length < 42 || buf.subarray(0, 4).toString('ascii') !== 'fLaC') return;
  acc.codecFormat = 'FLAC';
  acc.codecLossless = true;

  let offset = 4;
  while (offset + 4 <= buf.length) {
    const header = buf[offset]!;
    const isLast = (header & 0x80) !== 0;
    const blockType = header & 0x7f;
    const blockLen = (buf[offset + 1]! << 16) | (buf[offset + 2]! << 8) | buf[offset + 3]!;
    offset += 4;
    if (offset + blockLen > buf.length) break;

    if (blockType === 0 && blockLen >= 18) {
      // STREAMINFO: bytes 10..17 contain 20-bit sampleRate, 3-bit channels-1, 5-bit bps-1, 36-bit totalSamples
      const b10 = buf[offset + 10]!;
      const b11 = buf[offset + 11]!;
      const b12 = buf[offset + 12]!;
      const b13 = buf[offset + 13]!;
      const b14 = buf[offset + 14]!;
      const b15 = buf[offset + 15]!;
      const b16 = buf[offset + 16]!;
      const b17 = buf[offset + 17]!;

      const sampleRate = (b10 << 12) | (b11 << 4) | (b12 >> 4);
      const bitsPerSample = (((b12 & 0x01) << 4) | (b13 >> 4)) + 1;
      const totalSamplesHigh = b13 & 0x0f;
      const totalSamplesLow =
        ((b14 << 24) >>> 0) + ((b15 << 16) >>> 0) + ((b16 << 8) >>> 0) + b17;
      const totalSamples = totalSamplesHigh * 0x100000000 + totalSamplesLow;

      if (sampleRate > 0) {
        acc.sampleRateHz = sampleRate;
        acc.bitDepth = bitsPerSample;
        if (totalSamples > 0) {
          acc.durationMs = Math.round((totalSamples / sampleRate) * 1000);
          if (acc.durationMs > 0) {
            acc.bitrateKbps = Math.round((fileSizeBytes * 8) / acc.durationMs);
          }
        }
      }
    } else if (blockType === 4) {
      parseVorbisCommentBlock(buf.subarray(offset, offset + blockLen), acc);
    }

    offset += blockLen;
    if (isLast) break;
  }
}

function parseId3v2(buf: Buffer, acc: RawMetaAccumulator): void {
  if (buf.length < 10 || buf.subarray(0, 3).toString('ascii') !== 'ID3') return;
  const major = buf[3]!;
  const flags = buf[5]!;
  const tagSize = readSynchsafeInt(buf, 6);
  const tagEnd = Math.min(buf.length, 10 + tagSize);

  let offset = 10;
  // Skip optional extended header
  if ((flags & 0x40) !== 0 && offset + 4 <= tagEnd) {
    const extSize = major === 4 ? readSynchsafeInt(buf, offset) : buf.readUInt32BE(offset);
    offset += major === 4 ? extSize : extSize + 4;
  }

  while (offset < tagEnd) {
    if (major === 2) {
      if (offset + 6 > tagEnd) break;
      const frameId = buf.subarray(offset, offset + 3).toString('ascii');
      const frameSize = (buf[offset + 3]! << 16) | (buf[offset + 4]! << 8) | buf[offset + 5]!;
      offset += 6;
      if (!/^[A-Z0-9]{3}$/.test(frameId) || frameSize <= 0 || offset + frameSize > tagEnd) break;
      const body = buf.subarray(offset, offset + frameSize);
      offset += frameSize;
      const val = body.length > 1 ? decodeId3Text(body[0]!, body.subarray(1)) : '';
      if (!val) continue;
      if (frameId === 'TT2' && !acc.title) acc.title = val;
      else if (frameId === 'TP1') {
        recordArtist(acc, val);
      }
      else if (frameId === 'TP2') acc.albumArtist ??= val;
      else if (frameId === 'TRK' && acc.trackNumber === undefined) acc.trackNumber = parsePositionNumber(val);
      else if (frameId === 'TPA' && acc.discNumber === undefined) acc.discNumber = parsePositionNumber(val);
      else if (frameId === 'TAL' && !acc.album) acc.album = val;
      else if (frameId === 'TYE' && !acc.year) acc.year = extractYear(val) ?? undefined;
    } else {
      if (offset + 10 > tagEnd) break;
      const frameId = buf.subarray(offset, offset + 4).toString('ascii');
      if (frameId === '\u0000\u0000\u0000\u0000' || !/^[A-Z0-9]{4}$/.test(frameId)) break;
      const frameSize =
        major === 4 ? readSynchsafeInt(buf, offset + 4) : buf.readUInt32BE(offset + 4);
      offset += 10;
      if (frameSize <= 0 || offset + frameSize > tagEnd) break;
      const body = buf.subarray(offset, offset + frameSize);
      offset += frameSize;
      if (frameId.startsWith('T') && body.length > 1) {
        const val = decodeId3Text(body[0]!, body.subarray(1));
        if (!val) continue;
        if (frameId === 'TIT2' && !acc.title) acc.title = val;
        else if (frameId === 'TPE1') {
          recordArtist(acc, val);
        }
        else if (frameId === 'TPE2') acc.albumArtist ??= val;
        else if (frameId === 'TRCK' && acc.trackNumber === undefined) acc.trackNumber = parsePositionNumber(val);
        else if (frameId === 'TPOS' && acc.discNumber === undefined) acc.discNumber = parsePositionNumber(val);
        else if (frameId === 'TALB' && !acc.album) acc.album = val;
        else if ((frameId === 'TDRC' || frameId === 'TYER' || frameId === 'TDOR') && !acc.year) {
          acc.year = extractYear(val) ?? undefined;
        } else if (frameId === 'TSRC' && !acc.isrc) {
          acc.isrc = normalizeIsrc(val) ?? undefined;
        } else if (frameId === 'TLEN' && !acc.durationMs) {
          const ms = Number(val);
          if (Number.isFinite(ms) && ms > 0) acc.durationMs = Math.round(ms);
        }
      }
    }
  }
}

function parseId3v1Tail(tail: Buffer, acc: RawMetaAccumulator): void {
  if (tail.length < 128 || tail.subarray(0, 3).toString('ascii') !== 'TAG') return;
  const title = cleanTagString(tail.subarray(3, 33).toString('latin1'));
  const artist = cleanTagString(tail.subarray(33, 63).toString('latin1'));
  const album = cleanTagString(tail.subarray(63, 93).toString('latin1'));
  const year = extractYear(tail.subarray(93, 97).toString('latin1'));
  if (title && !acc.title) acc.title = title;
  if (artist && acc.artists.length === 0) {
    recordArtist(acc, artist);
  }
  if (album && !acc.album) acc.album = album;
  if (year && !acc.year) acc.year = year;
}

function parseMp4Atoms(
  buf: Buffer,
  start: number,
  end: number,
  acc: RawMetaAccumulator,
  depth = 0,
): void {
  if (depth > 8) return;
  let offset = start;
  while (offset + 8 <= end) {
    let size = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('latin1');
    let headerLen = 8;
    if (size === 1 && offset + 16 <= end) {
      size = Number(buf.readBigUInt64BE(offset + 8));
      headerLen = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerLen || offset + size > end) break;

    const payloadStart = offset + headerLen;
    const payloadEnd = offset + size;

    if (type === 'moov' || type === 'udta' || type === 'ilst' || type === 'trak' || type === 'mdia' || type === 'minf' || type === 'stbl') {
      parseMp4Atoms(buf, payloadStart, payloadEnd, acc, depth + 1);
    } else if (type === 'meta') {
      // FullBox: 4 bytes version+flags before children
      if (payloadStart + 4 <= payloadEnd) {
        parseMp4Atoms(buf, payloadStart + 4, payloadEnd, acc, depth + 1);
      }
    } else if (type === 'mvhd') {
      const version = buf[payloadStart]!;
      if (version === 0 && payloadStart + 20 <= payloadEnd) {
        const timescale = buf.readUInt32BE(payloadStart + 12);
        const duration = buf.readUInt32BE(payloadStart + 16);
        if (timescale > 0 && duration > 0 && !acc.durationMs) {
          acc.durationMs = Math.round((duration / timescale) * 1000);
        }
      } else if (version === 1 && payloadStart + 32 <= payloadEnd) {
        const timescale = buf.readUInt32BE(payloadStart + 20);
        const duration = Number(buf.readBigUInt64BE(payloadStart + 24));
        if (timescale > 0 && duration > 0 && !acc.durationMs) {
          acc.durationMs = Math.round((duration / timescale) * 1000);
        }
      }
    } else if (type === 'stsd' && payloadStart + 16 <= payloadEnd) {
      const codec = buf.subarray(payloadStart + 12, payloadStart + 16).toString('ascii');
      if (codec === 'alac') {
        acc.codecFormat = 'ALAC';
        acc.codecLossless = true;
      } else if (codec === 'mp4a') {
        acc.codecFormat ??= 'AAC/M4A';
        acc.codecLossless ??= false;
      }
    } else if (type === 'trkn' || type === 'disk') {
      let childOffset = payloadStart;
      while (childOffset + 8 <= payloadEnd) {
        const childSize = buf.readUInt32BE(childOffset);
        const childType = buf.subarray(childOffset + 4, childOffset + 8).toString('latin1');
        if (childSize < 8 || childOffset + childSize > payloadEnd) break;
        if (childType === 'data' && childSize >= 22) {
          const number = buf.readUInt16BE(childOffset + 18);
          const total = buf.readUInt16BE(childOffset + 20);
          const parsed = parsePositionNumber(total > 0 ? `${number}/${total}` : String(number));
          if (type === 'trkn' && acc.trackNumber === undefined) acc.trackNumber = parsed;
          if (type === 'disk' && acc.discNumber === undefined) acc.discNumber = parsed;
        }
        childOffset += childSize;
      }
    } else if (
      type === '\u00a9nam' ||
      type === '\u00a9ART' ||
      type === 'aART' ||
      type === '\u00a9alb' ||
      type === '\u00a9day' ||
      type === '----'
    ) {
      // Walk child atoms looking for `data` (and `name` for freeform `----`)
      let freeformName = '';
      let valueText = '';
      let cOff = payloadStart;
      while (cOff + 8 <= payloadEnd) {
        const cSize = buf.readUInt32BE(cOff);
        const cType = buf.subarray(cOff + 4, cOff + 8).toString('latin1');
        if (cSize < 8 || cOff + cSize > payloadEnd) break;
        if (cType === 'name' && cOff + 12 <= cOff + cSize) {
          freeformName = cleanTagString(buf.subarray(cOff + 12, cOff + cSize).toString('utf8'));
        } else if (cType === 'data' && cOff + 16 <= cOff + cSize) {
          valueText = cleanTagString(buf.subarray(cOff + 16, cOff + cSize).toString('utf8'));
        }
        cOff += cSize;
      }
      if (valueText) {
        if (type === '\u00a9nam' && !acc.title) acc.title = valueText;
        else if (type === '\u00a9ART') {
          recordArtist(acc, valueText);
        }
        else if (type === 'aART') acc.albumArtist ??= valueText;
        else if (type === '\u00a9alb' && !acc.album) acc.album = valueText;
        else if (type === '\u00a9day' && !acc.year) acc.year = extractYear(valueText) ?? undefined;
        else if (type === '----' && /isrc/i.test(freeformName) && !acc.isrc) {
          acc.isrc = normalizeIsrc(valueText) ?? undefined;
        }
      }
    }

    offset += size;
  }
}

function parseOgg(buf: Buffer, acc: RawMetaAccumulator): void {
  if (buf.length < 32 || buf.subarray(0, 4).toString('ascii') !== 'OggS') return;
  const opusTagsIdx = buf.indexOf(Buffer.from('OpusTags', 'ascii'));
  if (opusTagsIdx >= 0) {
    acc.codecFormat = 'OPUS';
    acc.codecLossless = false;
    parseVorbisCommentBlock(buf.subarray(opusTagsIdx + 8), acc);
    return;
  }
  const vorbisIdx = buf.indexOf(Buffer.from('\x03vorbis', 'latin1'));
  if (vorbisIdx >= 0) {
    acc.codecFormat = 'OGG';
    acc.codecLossless = false;
    parseVorbisCommentBlock(buf.subarray(vorbisIdx + 7), acc);
  }
}

function parseWav(buf: Buffer, acc: RawMetaAccumulator): void {
  if (
    buf.length < 44 ||
    buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buf.subarray(8, 12).toString('ascii') !== 'WAVE'
  ) {
    return;
  }
  acc.codecFormat = 'WAV';
  acc.codecLossless = true;

  let byteRate = 0;
  let dataSize = 0;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    offset += 8;
    const chunkEnd = Math.min(buf.length, offset + size);

    if (id === 'fmt ' && offset + 16 <= chunkEnd) {
      acc.sampleRateHz = buf.readUInt32LE(offset + 4);
      byteRate = buf.readUInt32LE(offset + 8);
      acc.bitDepth = buf.readUInt16LE(offset + 14);
      if (byteRate > 0) acc.bitrateKbps = Math.round((byteRate * 8) / 1000);
    } else if (id === 'data') {
      dataSize = size;
    } else if (id === 'LIST' && offset + 4 <= chunkEnd && buf.subarray(offset, offset + 4).toString('ascii') === 'INFO') {
      let infoOff = offset + 4;
      while (infoOff + 8 <= chunkEnd) {
        const key = buf.subarray(infoOff, infoOff + 4).toString('ascii');
        const valSize = buf.readUInt32LE(infoOff + 4);
        infoOff += 8;
        if (infoOff + valSize > chunkEnd) break;
        const val = cleanTagString(buf.subarray(infoOff, infoOff + valSize).toString('utf8'));
        if (key === 'INAM' && val && !acc.title) acc.title = val;
        else if (key === 'IART' && val) {
          recordArtist(acc, val);
        }
        else if (key === 'IPRD' && val && !acc.album) acc.album = val;
        else if (key === 'ICRD' && val && !acc.year) acc.year = extractYear(val) ?? undefined;
        infoOff += valSize + (valSize % 2);
      }
    }

    offset += size + (size % 2);
  }

  if (byteRate > 0 && dataSize > 0 && !acc.durationMs) {
    acc.durationMs = Math.round((dataSize / byteRate) * 1000);
  }
}

function inferFromRelativePath(relativePath: string): {
  title: string;
  artists: string[];
  album: string | null;
} {
  const parts = relativePath.split(/[\\/]/).filter(Boolean);
  const fileName = parts[parts.length - 1] ?? relativePath;
  const stem = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/^\s*(?:\d{1,3}\s*[-._)]\s*)+/, '')
    .trim();

  const dashSplit = stem.match(/^(.+?)\s+[-–]\s+(.+)$/);
  let artists: string[] = [];
  let title = stem || fileName;
  if (dashSplit?.[1] && dashSplit?.[2]) {
    artists = splitArtistNames(dashSplit[1]);
    title = dashSplit[2].trim();
  }

  let album: string | null = null;
  if (parts.length >= 3) {
    album = parts[parts.length - 2]?.trim() || null;
    if (artists.length === 0) {
      const parentArtist = parts[parts.length - 3]?.trim();
      if (parentArtist) artists = splitArtistNames(parentArtist);
    }
  } else if (parts.length === 2 && artists.length === 0) {
    album = parts[0]?.trim() || null;
  }

  return { title, artists, album };
}

function assertAudioFileSnapshot(fd: number, expected: fs.BigIntStats): void {
  const opened = fs.fstatSync(fd, { bigint: true });
  if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino ||
    opened.size !== expected.size || opened.mtimeNs !== expected.mtimeNs || opened.ctimeNs !== expected.ctimeNs) {
    throw Object.assign(new Error('Audio file changed while reading tags'), { code: 'ESTALE' });
  }
}

function readTagBytes(fd: number, length: number, position: number): Buffer {
  const buffer = Buffer.allocUnsafe(length);
  const bytesRead = fs.readSync(fd, buffer, 0, length, position);
  return bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
}

function readRawAudioTags(absolutePath: string, expectedFile?: fs.BigIntStats): {
  ext: string;
  acc: RawMetaAccumulator;
  readFailed: boolean;
} {
  const ext = path.extname(absolutePath).toLowerCase();
  const fileSizeBytes = expectedFile ? Number(expectedFile.size) : fs.statSync(absolutePath).size;
  const acc: RawMetaAccumulator = { artists: [], rawArtists: [] };
  let readFailed = false;

  let fd: number | null = null;
  try {
    fd = fs.openSync(absolutePath, expectedFile
      ? fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
      : 'r');
    if (expectedFile) assertAudioFileSnapshot(fd, expectedFile);
    const headBuf = readTagBytes(fd, Math.min(fileSizeBytes, HEADER_READ_BYTES), 0);

    if (ext === '.flac') {
      parseFlac(headBuf, fileSizeBytes, acc);
    } else if (ext === '.mp3') {
      acc.codecFormat = 'MP3';
      acc.codecLossless = false;
      parseId3v2(headBuf, acc);
      if ((!acc.title || acc.artists.length === 0) && fileSizeBytes >= 128) {
        parseId3v1Tail(readTagBytes(fd, 128, fileSizeBytes - 128), acc);
      }
    } else if (ext === '.m4a' || ext === '.alac' || ext === '.aac') {
      parseMp4Atoms(headBuf, 0, headBuf.length, acc);
      if (!acc.title && fileSizeBytes > HEADER_READ_BYTES) {
        const tailSize = Math.min(fileSizeBytes, HEADER_READ_BYTES);
        const tailBuf = readTagBytes(fd, tailSize, fileSizeBytes - tailSize);
        const moovIdx = tailBuf.indexOf(Buffer.from('moov', 'ascii'));
        if (moovIdx >= 4) parseMp4Atoms(tailBuf, moovIdx - 4, tailBuf.length, acc);
      }
    } else if (ext === '.ogg' || ext === '.opus') {
      parseOgg(headBuf, acc);
    } else if (ext === '.wav') {
      parseWav(headBuf, acc);
    } else {
      const id3Idx = headBuf.indexOf(Buffer.from('ID3', 'ascii'));
      if (id3Idx >= 0) parseId3v2(headBuf.subarray(id3Idx), acc);
    }
    if (expectedFile) assertAudioFileSnapshot(fd, expectedFile);
  } catch (error) {
    if (expectedFile) throw error;
    readFailed = true;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }

  return { ext, acc, readFailed };
}

export function readEmbeddedReleaseTags(absolutePath: string): { album: string | null; artist: string | null } {
  try {
    const file = fs.lstatSync(absolutePath, { bigint: true });
    if (!file.isFile()) return { album: null, artist: null };
    const { acc, readFailed } = readRawAudioTags(absolutePath, file);
    if (readFailed) return { album: null, artist: null };

    const album = acc.album?.trim() || null;
    let artist: string | null = null;
    if (acc.albumArtist !== undefined) {
      artist = acc.albumArtist.trim() || null;
    } else {
      const seen = new Set<string>();
      const rawArtists: string[] = [];
      for (const rawArtist of acc.rawArtists) {
        const value = rawArtist.trim();
        const key = value.toLowerCase();
        if (value && key !== 'unknown artist' && !seen.has(key)) {
          seen.add(key);
          rawArtists.push(value);
        }
      }
      artist = rawArtists.length > 0 ? rawArtists.join(' & ') : null;
    }
    if (artist?.toLowerCase() === 'unknown artist') artist = null;
    return { album, artist };
  } catch {
    return { album: null, artist: null };
  }
}

export function readAudioFileTags(absolutePath: string, relativePath: string, expectedFile?: fs.BigIntStats): ParsedAudioTags {
  const { ext, acc } = readRawAudioTags(absolutePath, expectedFile);
  const fallback = inferFromRelativePath(relativePath);
  const dedupArtists: string[] = [];
  const seenArtists = new Set<string>();
  const rawArtists =
    acc.artists.length > 0
      ? acc.artists
      : acc.albumArtist
        ? splitArtistNames(acc.albumArtist)
        : fallback.artists;
  for (const a of rawArtists) {
    const k = a.toLowerCase();
    if (a && !seenArtists.has(k)) {
      seenArtists.add(k);
      dedupArtists.push(a);
    }
  }

  const format = acc.codecFormat ?? ext.replace(/^\./, '').toUpperCase();
  const lossless = acc.codecLossless ?? LOSSLESS_EXTENSIONS.has(ext);

  return {
    format,
    lossless,
    title: acc.title || fallback.title,
    artists: dedupArtists.length > 0 ? dedupArtists : ['Unknown Artist'],
    albumArtist: acc.albumArtist ?? null,
    trackNumber: acc.trackNumber ?? null,
    discNumber: acc.discNumber ?? null,
    hasEmbeddedTags: Boolean(acc.title || acc.artists.some((artist) => artist.trim()) || acc.albumArtist),
    album: acc.album ?? fallback.album,
    year: acc.year ?? null,
    durationMs: acc.durationMs ?? null,
    isrc: acc.isrc ?? null,
    sampleRateHz: acc.sampleRateHz ?? null,
    bitDepth: acc.bitDepth ?? null,
    bitrateKbps: acc.bitrateKbps ?? null,
  };
}
