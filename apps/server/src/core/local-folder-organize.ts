import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LOCAL_FOLDER_ORGANIZE_TRACK_LIMIT } from '@tunesync/shared';
import type {
  LocalFileOperationMutationDto,
  LocalFolderOrganizeExecuteInput,
  LocalFolderOrganizeExecuteRequestInput,
  LocalFolderOrganizePreviewInput,
  LocalFolderOrganizePreviewItemDto,
  LocalFolderOrganizePreviewResultDto,
  LocalMusicTrackDto,
} from '@tunesync/shared';
import { LocalFolderError, type LocalMusicFolderService } from './local-folder.js';
import type { LocalFileOpsService } from './local-file-ops.js';

const TEMPLATE_VARIABLES: Record<string, true> = {
  AlbumArtist: true,
  Artist: true,
  Album: true,
  Year: true,
  Disc: true,
  Track: true,
  Title: true,
  Format: true,
};

function pathKey(value: string): string {
  return path.resolve(value).normalize('NFC').toLowerCase();
}

function isWithin(rootPath: string, candidatePath: string): boolean {
  const relative = path.relative(path.resolve(rootPath), path.resolve(candidatePath));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function truncateSegment(value: string, maxLength = 180): string {
  return Array.from(value).slice(0, maxLength).join('');
}

const WINDOWS_RESERVED_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function neutralizeReservedDeviceName(value: string): string {
  const dotIndex = value.indexOf('.');
  const baseName = dotIndex === -1 ? value : value.slice(0, dotIndex);
  if (!WINDOWS_RESERVED_DEVICE_NAME.test(baseName)) return value;
  return `${baseName}_${value.slice(baseName.length)}`;
}

function cleanSegment(value: string): string {
  const cleaned = value
    .replace(/[\u0000-\u001f<>:"\/\\|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return '';
  const truncated = truncateSegment(neutralizeReservedDeviceName(cleaned)).replace(/[. ]+$/g, '');
  if (truncated === '' || truncated === '.' || truncated === '..') return '';
  return neutralizeReservedDeviceName(truncated);
}

function renderTemplate(
  template: string,
  track: LocalMusicTrackDto,
  extension: string,
  releaseOverride: LocalFolderOrganizePreviewInput['releaseOverride'],
): string {
  const values: Record<string, string> = {
    AlbumArtist: releaseOverride?.artist ?? track.albumArtist ?? '',
    Artist: track.artists[0] ?? '',
    Album: releaseOverride?.title ?? track.album ?? '',
    Year: releaseOverride ? releaseOverride.year ?? '' : track.year ?? '',
    Disc: track.discNumber === null ? '' : String(track.discNumber).padStart(2, '0'),
    Track: track.trackNumber === null ? '' : String(track.trackNumber).padStart(2, '0'),
    Title: track.title,
    Format: track.format.toLowerCase(),
  };
  for (const match of template.matchAll(/<([^<>]+)>/g)) {
    if (!TEMPLATE_VARIABLES[match[1]!]) {
      throw new LocalFolderError(`Unsupported template variable: <${match[1]}>`, 400);
    }
  }
  let renderedTemplate = template;
  for (const [key, value] of Object.entries(values)) {
    if (value) continue;
    renderedTemplate = renderedTemplate.replace(
      new RegExp(`([\\s._-]*)<${key}>([\\s._-]*)`, 'g'),
      (_match, before: string, after: string) => {
        if (!before || !after) return '';
        return before.includes('-') || after.includes('-') ? ' - '
          : before.includes('_') || after.includes('_') ? '_'
            : before.includes('.') || after.includes('.') ? '.'
              : ' ';
      },
    );
  }
  const segments = renderedTemplate.split(/[\\/]+/).flatMap((segment) => {
    const substituted = segment.replace(/<([^<>]+)>/g, (_placeholder, key: string) => values[key] ?? '');
    const cleaned = cleanSegment(substituted);
    return cleaned ? [cleaned] : [];
  });
  if (segments.length === 0) segments.push('');
  const safeExtension = truncateSegment(extension, 180);
  const extensionLength = Array.from(safeExtension).length;
  const maxStemLength = 180 - extensionLength;
  let finalStem = truncateSegment(segments[segments.length - 1]!, maxStemLength).replace(/[. ]+$/g, '');
  finalStem = neutralizeReservedDeviceName(finalStem);
  if (Array.from(finalStem).length > maxStemLength) {
    finalStem = maxStemLength === 0 ? '' : `_${truncateSegment(finalStem, maxStemLength - 1)}`;
  }
  segments[segments.length - 1] = `${finalStem}${safeExtension}`;
  return segments.join(path.sep);
}

function samePhysicalEntry(leftPath: string, rightPath: string): boolean {
  if (path.basename(leftPath) !== path.basename(rightPath)) return false;
  try {
    const leftParent = fs.statSync(path.dirname(leftPath), { bigint: true });
    const rightParent = fs.statSync(path.dirname(rightPath), { bigint: true });
    return leftParent.isDirectory() && rightParent.isDirectory() &&
      leftParent.dev === rightParent.dev && leftParent.ino === rightParent.ino;
  } catch {
    return false;
  }
}

function findExistingCaseInsensitive(candidatePath: string, directoryEntries: Map<string, string[]>): string | null {
  const resolved = path.resolve(candidatePath);
  const parsed = path.parse(resolved);
  const components = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (const component of components) {
    let names = directoryEntries.get(current);
    try {
      names ??= fs.readdirSync(current);
      directoryEntries.set(current, names);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw new LocalFolderError(`Cannot inspect target directory: ${current}`, 400);
    }
    const match = names.find((name) => name === component) ?? names.find(
      (name) => name.normalize('NFC').toLowerCase() === component.normalize('NFC').toLowerCase(),
    );
    if (!match) return null;
    current = path.join(current, match);
  }
  return current;
}

function withSuffix(filePath: string, suffix: number): string {
  const parsed = path.parse(filePath);
  const suffixText = ` (${suffix})`;
  const extension = truncateSegment(parsed.ext, Math.max(0, 180 - Array.from(suffixText).length));
  const ending = `${suffixText}${extension}`;
  const available = Math.max(0, 180 - Array.from(ending).length);
  const base = truncateSegment(parsed.name, available).replace(/[. ]+$/g, '');
  return path.join(parsed.dir, `${base}${ending}`);
}

function fingerprintReadyItems(items: readonly LocalFolderOrganizePreviewItemDto[]): string {
  const readyCount = items.reduce((count, item) => count + Number(item.status === 'READY'), 0);
  const hash = createHash('sha256');
  hash.update('tunesync-organize-ready-v1\0');
  const count = Buffer.allocUnsafe(4);
  count.writeUInt32BE(readyCount);
  hash.update(count);
  const fieldLength = Buffer.allocUnsafe(4);
  const addField = (value: string): void => {
    fieldLength.writeUInt32BE(Buffer.byteLength(value, 'utf8'));
    hash.update(fieldLength);
    hash.update(value, 'utf8');
  };
  for (const item of items) {
    if (item.status !== 'READY') continue;
    addField(item.trackId);
    addField(item.targetPath);
    addField(String(item.expectedFileSizeBytes));
    addField(String(item.expectedModifiedAtMs));
  }
  return hash.digest('hex');
}

type Candidate = {
  track: LocalMusicTrackDto;
  folderName: string;
  sourceKey: string;
  targetPath: string;
  item: LocalFolderOrganizePreviewItemDto;
};

function assertTransferMode(
  locationMode: LocalFolderOrganizePreviewInput['locationMode'],
  transferMode: LocalFolderOrganizePreviewInput['transferMode'],
): void {
  if (locationMode === 'IN_PLACE' && transferMode !== 'MOVE') {
    throw new LocalFolderError('IN_PLACE organization only supports MOVE transfer mode', 400);
  }
}

export class LocalFolderOrganizeService {
  constructor(
    private readonly localFolders: LocalMusicFolderService,
    private readonly fileOps: LocalFileOpsService,
  ) {}

  async preview(input: LocalFolderOrganizePreviewInput): Promise<LocalFolderOrganizePreviewResultDto> {
    assertTransferMode(input.locationMode, input.transferMode);
    const folders = this.localFolders.listFolders();
    const folderById = new Map(folders.map((folder) => [folder.id, folder]));
    const tracks = this.localFolders.listTracksForFolders(input.folderIds);
    const selectedTrackIds = input.trackIds ? new Set(input.trackIds) : null;
    const selectedTracks = selectedTrackIds
      ? tracks.filter((track) => selectedTrackIds.has(track.id))
      : tracks;
    if (input.trackIds && selectedTracks.length !== input.trackIds.length) {
      throw new LocalFolderError('A selected track is not in the requested Local Music Folders', 400);
    }

    const targetRootPath = input.locationMode === 'CONSOLIDATE'
      ? path.resolve(input.targetRootPath!)
      : null;
    if (targetRootPath) this.localFolders.assertPathDoesNotOverlapQuarantine(targetRootPath);

    const candidates: Candidate[] = selectedTracks.map((track): Candidate => {
      const folder = folderById.get(track.folderId);
      if (!folder) throw new LocalFolderError('A selected track no longer belongs to a Local Music Folder', 409);
      const sourcePath = path.resolve(track.absolutePath);
      const allowedRoot = targetRootPath ?? path.resolve(folder.folderPath);
      const extension = path.extname(track.fileName);
      const relativeTarget = renderTemplate(input.template, track, extension, input.releaseOverride);
      const targetPath = path.resolve(allowedRoot, relativeTarget);
      if (!isWithin(allowedRoot, targetPath)) {
        throw new LocalFolderError('The rendered target path escaped its allowed root', 400);
      }
      return {
        track,
        folderName: folder.name,
        sourceKey: pathKey(sourcePath),
        targetPath,
        item: {
          trackId: track.id,
          folderId: track.folderId,
          folderName: folder.name,
          sourcePath,
          targetPath,
          status: 'READY',
          expectedFileSizeBytes: track.fileSizeBytes,
          expectedModifiedAtMs: track.modifiedAtMs,
          reason: null,
        },
      };
    }).sort((left, right) => left.item.sourcePath.localeCompare(right.item.sourcePath));

    const hardlinkPreflight = new Map<string, { supported: boolean; reason: string | null }>();
    if (input.transferMode === 'HARDLINK' && targetRootPath) {
      for (const candidate of candidates) {
        hardlinkPreflight.set(candidate.item.trackId, this.fileOps.probeHardlink(
          candidate.item.sourcePath,
          path.dirname(candidate.item.targetPath),
        ));
      }
    }

    const directoryEntries = new Map<string, string[]>();
    const sourceOwner = new Map<string, Candidate>();
    for (const candidate of candidates) {
      if (!sourceOwner.has(candidate.sourceKey)) sourceOwner.set(candidate.sourceKey, candidate);
      else {
        candidate.item.status = 'CONFLICT';
        candidate.item.reason = 'The same physical source path was selected more than once.';
      }
    }

    for (const candidate of candidates) {
      if (input.skipMissingCoreTags && !candidate.track.hasEmbeddedTags) {
        candidate.item.status = 'SKIPPED_MISSING_TAGS';
        candidate.item.reason = 'The track has no embedded Core Tags.';
      } else if (input.transferMode === 'HARDLINK' && !hardlinkPreflight.get(candidate.item.trackId)?.supported) {
        candidate.item.status = 'UNSUPPORTED_HARDLINK';
        candidate.item.reason = hardlinkPreflight.get(candidate.item.trackId)?.reason ?? 'Hardlink is not supported from this source directory to the target root.';
      } else if (
        input.transferMode === 'MOVE' &&
        path.resolve(candidate.item.sourcePath) === path.resolve(candidate.targetPath)
      ) {
        candidate.item.status = 'UNCHANGED';
        candidate.item.reason = 'The source path already matches the template.';
      }
    }

    const scheduledSources = new Map<string, Candidate>();
    for (const candidate of candidates) {
      if (candidate.item.status === 'READY') scheduledSources.set(candidate.sourceKey, candidate);
    }
    const targetOwners = new Set<string>();
    const assignCollisionStatus = (candidate: Candidate, initialTarget: string): void => {
      let targetPath = initialTarget;
      let existing = findExistingCaseInsensitive(targetPath, directoryEntries);
      const existingKey = existing ? pathKey(existing) : null;
      const movableOwner = existingKey ? scheduledSources.get(existingKey) : undefined;
      const mayReplaceExistingSource = input.transferMode === 'MOVE';
      const selfCaseRename = mayReplaceExistingSource && existing !== null &&
        samePhysicalEntry(existing, candidate.item.sourcePath);
      const movableOwnerOwnsEntry = mayReplaceExistingSource && existing !== null && movableOwner !== undefined &&
        samePhysicalEntry(existing, movableOwner.item.sourcePath);
      const duplicateTarget = targetOwners.has(pathKey(targetPath));
      if (!duplicateTarget && (!existing || selfCaseRename || (movableOwnerOwnsEntry && movableOwner.item.status === 'READY'))) {
        candidate.item.targetPath = targetPath;
        targetOwners.add(pathKey(targetPath));
        return;
      }
      if (input.conflictPolicy === 'APPEND_SUFFIX') {
        for (let suffix = 2; suffix <= 9999; suffix += 1) {
          const suffixed = withSuffix(initialTarget, suffix);
          const suffixedKey = pathKey(suffixed);
          if (targetOwners.has(suffixedKey) || findExistingCaseInsensitive(suffixed, directoryEntries)) continue;
          targetPath = suffixed;
          candidate.item.targetPath = targetPath;
          candidate.item.status = 'READY';
          candidate.item.reason = null;
          targetOwners.add(suffixedKey);
          return;
        }
      }
      candidate.item.status = 'CONFLICT';
      candidate.item.reason = 'The target path already exists.';
    };

    for (const candidate of candidates) {
      if (candidate.item.status !== 'READY') continue;
      assignCollisionStatus(candidate, candidate.targetPath);
    }

    let changed = true;
    while (changed) {
      changed = false;
      for (const candidate of candidates) {
        if (candidate.item.status !== 'READY') continue;
        const existing = findExistingCaseInsensitive(candidate.item.targetPath, directoryEntries);
        if (!existing || pathKey(existing) === candidate.sourceKey) continue;
        const owner = scheduledSources.get(pathKey(existing));
        if (owner && owner.item.status !== 'READY') {
          const previousTarget = candidate.item.targetPath;
          targetOwners.delete(pathKey(previousTarget));
          if (input.conflictPolicy === 'APPEND_SUFFIX') {
            candidate.item.status = 'READY';
            assignCollisionStatus(candidate, previousTarget);
          } else {
            candidate.item.status = 'CONFLICT';
            candidate.item.reason = 'The target path belongs to a track that will not move.';
          }
          changed = candidate.item.status === 'CONFLICT';
        }
      }
    }

    const targetFolderRegistered = targetRootPath !== null && folders.some((folder) => {
      try {
        const targetStat = fs.statSync(targetRootPath, { bigint: true });
        const folderStat = fs.statSync(folder.folderPath, { bigint: true });
        return targetStat.isDirectory() && folderStat.isDirectory() &&
          targetStat.dev === folderStat.dev && targetStat.ino === folderStat.ino;
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === 'ENOENT' || code === 'ENOTDIR') return false;
        throw new LocalFolderError(`Cannot inspect target directory: ${folder.folderPath}`, 400);
      }
    });
    const items = candidates.map((candidate) => candidate.item);
    const result: LocalFolderOrganizePreviewResultDto = {
      locationMode: input.locationMode,
      transferMode: input.transferMode,
      template: input.template,
      targetRootPath,
      targetFolderRegistered,
      items,
      readyItemsFingerprint: fingerprintReadyItems(items),
      warnings: [],
    };
    return result;
  }

  async execute(input: LocalFolderOrganizeExecuteRequestInput): Promise<LocalFileOperationMutationDto> {
    assertTransferMode(input.locationMode, input.transferMode);
    const preview = await this.preview(input);
    let operationInput: LocalFolderOrganizeExecuteInput;
    if ('items' in input) {
      const previewByTrack = new Map(preview.items.map((item) => [item.trackId, item]));
      const foldersById = new Map(this.localFolders.listFolders().map((folder) => [folder.id, folder]));
      for (const item of input.items) {
        const planned = previewByTrack.get(item.trackId);
        if (!planned) throw new LocalFolderError('A selected track is not in the organize preview', 400);
        const folder = foldersById.get(planned.folderId);
        if (!folder) throw new LocalFolderError('A selected track no longer belongs to a Local Music Folder', 409);
        const allowedRoot = preview.targetRootPath ?? folder.folderPath;
        const requestedTarget = path.resolve(item.targetPath);
        if (requestedTarget === path.resolve(allowedRoot) || !isWithin(allowedRoot, requestedTarget)) {
          throw new LocalFolderError('The requested target path is outside its allowed root', 400);
        }
        if (
          planned.status !== 'READY' || planned.targetPath !== item.targetPath ||
          planned.expectedFileSizeBytes !== item.expectedFileSizeBytes ||
          planned.expectedModifiedAtMs !== item.expectedModifiedAtMs
        ) {
          throw new LocalFolderError('The organize preview is stale or the requested target does not match its template.', 409);
        }
      }
      operationInput = input;
    } else {
      const { readyItemsFingerprint, ...options } = input;
      if (readyItemsFingerprint !== preview.readyItemsFingerprint) {
        throw new LocalFolderError('The organize preview is stale or the requested target does not match its template.', 409);
      }
      const items: LocalFolderOrganizeExecuteInput['items'] = [];
      for (const item of preview.items) {
        if (item.status !== 'READY') continue;
        if (items.length === LOCAL_FOLDER_ORGANIZE_TRACK_LIMIT) {
          throw new LocalFolderError('Organize execution request is invalid', 400);
        }
        items.push({
          trackId: item.trackId,
          targetPath: item.targetPath,
          expectedFileSizeBytes: item.expectedFileSizeBytes,
          expectedModifiedAtMs: item.expectedModifiedAtMs,
        });
      }
      if (items.length === 0) {
        throw new LocalFolderError('The organize preview is stale or the requested target does not match its template.', 409);
      }
      operationInput = { ...options, items };
    }
    return this.fileOps.organizeTracks({
      ...operationInput,
      cleanupEmptyDirs: input.transferMode === 'MOVE' && input.cleanupEmptyDirs,
    });
  }
}
