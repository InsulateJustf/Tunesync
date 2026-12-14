import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { and, eq, inArray } from 'drizzle-orm';
import type {
  CanonicalTrack,
  LocalFolderDedupGroupDto,
  LocalFolderDedupScanInput,
  LocalFolderDedupScanResultDto,
  LocalFolderDedupTrackDto,
  LocalFolderDedupVersionBucket,
  LocalMusicScanResultDto,
  LocalMusicTrackDto,
} from '@tunesync/shared';
import { localMusicTracks, type DbContext } from '../db/index.js';
import { classifyTrackByRules, cleanTrackTitle, extractTitleVariants, normalizeComparable } from './classifier/rules.js';
import { artistSimilarity, normalizeChineseNumeralsToArabic, titleSimilarity } from './matcher.js';
import { LocalFolderError } from './local-folder.js';
import type { LocalMusicFolderService } from './local-folder.js';

type IndexedTrack = {
  track: LocalMusicTrackDto;
  inodeKey: string;
  entryKey: string;
  device: bigint;
  inode: bigint;
  size: bigint;
  mtimeNs: bigint;
  linkCount: number;
  tagSchemaVersion: number;
};

const PLACEHOLDER_TRACK_NAME = /^(?:unknown(?: track| title)?|track(?: \d+)?|audio(?: \d+)?|untitled(?: \d+)?|\d{1,3})$/;
function mtimeMsFromNanoseconds(mtimeNs: bigint): number {
  return Number(mtimeNs / 1_000_000n) + Number(mtimeNs % 1_000_000n) / 1_000_000;
}

function matchesIndexedMtime(tagSchemaVersion: number, track: LocalMusicTrackDto, mtimeMs: number): boolean {
  return tagSchemaVersion === 0
    ? Math.round(track.modifiedAtMs) === Math.round(mtimeMs)
    : track.modifiedAtMs === mtimeMs;
}

function isFuzzyEligible(track: LocalMusicTrackDto): boolean {
  const normalizedTitle = normalizeComparable(track.title);
  const normalizedFileName = normalizeComparable(path.basename(track.fileName, path.extname(track.fileName)));
  const normalizedArtists = track.artists.map(normalizeComparable);
  const unknownArtists = normalizedArtists.length === 0 || normalizedArtists.every((artist) =>
    UNKNOWN_ARTIST_NAMES[artist] === true,
  );
  return track.hasEmbeddedTags || !(
    PLACEHOLDER_TRACK_NAME.test(normalizedTitle) ||
    PLACEHOLDER_TRACK_NAME.test(normalizedFileName) ||
    unknownArtists
  );
}

const UNKNOWN_ARTIST_NAMES: Record<string, true> = {
  '': true,
  unknown: true,
  'unknown artist': true,
  'unknown performer': true,
  'various artists': true,
  'n a': true,
  na: true,
  'track artist': true,
};

const LOCAL_BARE_LIVE_TITLE_FALSE_POSITIVES = [
  /\blong\s+live$/i,
  /\bi\s+live$/i,
  /\bwe\s+live$/i,
];

function localVersionBucket(track: CanonicalTrack): LocalFolderDedupVersionBucket {
  const classification = classifyTrackByRules(track);
  const isLocalBareLiveLabel = classification.versionType === 'STUDIO' &&
    /\blive$/i.test(track.title.trim()) &&
    !LOCAL_BARE_LIVE_TITLE_FALSE_POSITIVES.some((pattern) => pattern.test(track.title));
  const versionType = isLocalBareLiveLabel ? 'LIVE' : classification.versionType;
  return versionType === 'LIVE' ? 'LIVE' :
    versionType === 'REMIX' ? 'REMIX' :
    versionType === 'INSTRUMENTAL' ? 'INSTRUMENTAL' :
    versionType === 'ACOUSTIC' ? 'ACOUSTIC' : 'MAIN';
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareQuality(left: LocalMusicTrackDto, right: LocalMusicTrackDto): number {
  const losslessDifference = Number(right.lossless) - Number(left.lossless);
  if (losslessDifference !== 0) return losslessDifference;
  const leftFirst = left.lossless ? left.sampleRateHz ?? 0 : left.bitrateKbps ?? 0;
  const rightFirst = right.lossless ? right.sampleRateHz ?? 0 : right.bitrateKbps ?? 0;
  if (rightFirst !== leftFirst) return rightFirst - leftFirst;
  const leftSecond = left.lossless ? left.bitDepth ?? 0 : left.sampleRateHz ?? 0;
  const rightSecond = right.lossless ? right.bitDepth ?? 0 : right.sampleRateHz ?? 0;
  if (rightSecond !== leftSecond) return rightSecond - leftSecond;
  const leftThird = left.lossless ? left.bitrateKbps ?? 0 : left.bitDepth ?? 0;
  const rightThird = right.lossless ? right.bitrateKbps ?? 0 : right.bitDepth ?? 0;
  if (rightThird !== leftThird) return rightThird - leftThird;
  return right.fileSizeBytes - left.fileSizeBytes;
}

export class LocalFolderDedupService {
  constructor(
    private readonly ctx: DbContext,
    private readonly localFolders: LocalMusicFolderService,
  ) {}

  async scan(input: LocalFolderDedupScanInput): Promise<LocalFolderDedupScanResultDto> {
    const registeredFolders = this.localFolders.listFolders();
    const selectedIds = new Set(input.folderIds);
    const folders = registeredFolders.filter((folder) => selectedIds.has(folder.id));
    if (folders.length !== selectedIds.size) {
      throw new LocalFolderError('所选本地音乐目录不存在', 404);
    }

    const warnings: string[] = [];
    const scanResults: LocalMusicScanResultDto[] = [];
    if (input.refreshBeforeScan) {
      for (const folder of folders) scanResults.push(await this.localFolders.scanFolder(folder.id));
    }
    for (const result of scanResults) {
      for (const warning of result.warnings) warnings.push(warning);
    }

    const folderById = new Map(folders.map((folder) => [folder.id, folder]));
    const indexedTracks = this.localFolders.listTracksForFolders(folders.map((folder) => folder.id));
    const tagSchemaVersions = new Map<string, number>();
    for (let offset = 0; offset < indexedTracks.length; offset += 500) {
      const rows = this.ctx.db
        .select({ id: localMusicTracks.id, tagSchemaVersion: localMusicTracks.tagSchemaVersion })
        .from(localMusicTracks)
        .where(inArray(localMusicTracks.id, indexedTracks.slice(offset, offset + 500).map((track) => track.id)))
        .all();
      for (const row of rows) tagSchemaVersions.set(row.id, row.tagSchemaVersion);
    }
    const currentTracks: IndexedTrack[] = [];
    const parentDirectoryKeys = new Map<string, string | null>();
    let staleTrackCount = 0;
    for (let index = 0; index < indexedTracks.length; index += 1) {
      const track = indexedTracks[index]!;
      try {
        const stat = await fs.promises.lstat(track.absolutePath, { bigint: true });
        const parentPath = path.dirname(track.absolutePath);
        if (!parentDirectoryKeys.has(parentPath)) {
          try {
            const parentStat = await fs.promises.stat(parentPath, { bigint: true });
            parentDirectoryKeys.set(parentPath, `${parentStat.dev}:${parentStat.ino}`);
          } catch {
            parentDirectoryKeys.set(parentPath, null);
          }
        }
        const parentKey = parentDirectoryKeys.get(parentPath);
        if (
          !parentKey ||
          !stat.isFile() ||
          Number(stat.size) !== track.fileSizeBytes ||
          !matchesIndexedMtime(tagSchemaVersions.get(track.id) ?? Number.MAX_SAFE_INTEGER, track, mtimeMsFromNanoseconds(stat.mtimeNs))
        ) {
          staleTrackCount += 1;
          continue;
        }
        currentTracks.push({
          track,
          inodeKey: `${stat.dev}:${stat.ino}`,
          entryKey: JSON.stringify([parentKey, path.basename(track.relativePath)]),
          device: stat.dev,
          inode: stat.ino,
          size: stat.size,
          mtimeNs: stat.mtimeNs,
          linkCount: Number(stat.nlink),
          tagSchemaVersion: tagSchemaVersions.get(track.id) ?? Number.MAX_SAFE_INTEGER,
        });
      } catch {
        staleTrackCount += 1;
      }
      if ((index + 1) % 100 === 0) await setImmediate();
    }
    if (staleTrackCount > 0) {
      warnings.push(`${staleTrackCount} indexed track(s) changed or missing since the last scan and were skipped.`);
    }

    const bySize = new Map<number, IndexedTrack[]>();
    for (const indexed of currentTracks) {
      const size = indexed.track.fileSizeBytes;
      if (size <= 0) continue;
      const bucket = bySize.get(size);
      if (bucket) bucket.push(indexed);
      else bySize.set(size, [indexed]);
    }

    const exactByDigest = new Map<string, IndexedTrack[]>();
    let candidatesVisited = 0;
    let skippedDuringHash = 0;
    const failedTrackIds = new Set<string>();
    for (const candidates of bySize.values()) {
      if (candidates.length < 2) continue;
      for (const indexed of candidates) {
        candidatesVisited += 1;
        if (candidatesVisited % 10 === 0) await setImmediate();
        let digest = indexed.tagSchemaVersion === 0 ? '' : indexed.track.contentSha256?.toLowerCase() ?? '';
        if (!/^[a-f0-9]{64}$/.test(digest)) {
          try {
            const hash = crypto.createHash('sha256');
            for await (const chunk of fs.createReadStream(indexed.track.absolutePath)) {
              hash.update(chunk);
            }
            digest = hash.digest('hex');
            const stat = await fs.promises.lstat(indexed.track.absolutePath, { bigint: true });
            if (
              !stat.isFile() ||
              stat.size !== indexed.size ||
              stat.mtimeNs !== indexed.mtimeNs ||
              stat.dev !== indexed.device ||
              stat.ino !== indexed.inode
            ) {
              skippedDuringHash += 1;
              failedTrackIds.add(indexed.track.id);
              continue;
            }
            const updateResult = this.ctx.db
              .update(localMusicTracks)
              .set({ contentSha256: digest })
              .where(and(
                eq(localMusicTracks.id, indexed.track.id),
                eq(localMusicTracks.folderId, indexed.track.folderId),
                eq(localMusicTracks.fileSizeBytes, indexed.track.fileSizeBytes),
                eq(localMusicTracks.modifiedAtMs, indexed.track.modifiedAtMs),
              ))
              .run();
            if (updateResult.changes === 0) {
              skippedDuringHash += 1;
              failedTrackIds.add(indexed.track.id);
              continue;
            }
            indexed.track.contentSha256 = digest;
          } catch {
            skippedDuringHash += 1;
            failedTrackIds.add(indexed.track.id);
            continue;
          }
        }
        const sameDigest = exactByDigest.get(digest);
        if (sameDigest) sameDigest.push(indexed);
        else exactByDigest.set(digest, [indexed]);
      }
    }
    if (skippedDuringHash > 0) {
      warnings.push(`${skippedDuringHash} track(s) changed or could not be read while calculating duplicate hashes.`);
    }

    const compareKeeper = (left: IndexedTrack, right: IndexedTrack): number => {
      const leftFolder = folderById.get(left.track.folderId);
      const rightFolder = folderById.get(right.track.folderId);
      if (!leftFolder || !rightFolder) return compareText(left.track.id, right.track.id);
      const priorityDifference = leftFolder.priorityOrder - rightFolder.priorityOrder;
      const qualityDifference = compareQuality(left.track, right.track);
      const preferredFirst = input.keepStrategy === 'FOLDER_PRIORITY'
        ? priorityDifference || qualityDifference
        : qualityDifference || priorityDifference;
      return preferredFirst ||
        compareText(left.track.relativePath, right.track.relativePath) ||
        compareText(left.track.id, right.track.id);
    };

    const orderedTrack = (left: IndexedTrack, right: IndexedTrack): number => {
      const leftFolder = folderById.get(left.track.folderId);
      const rightFolder = folderById.get(right.track.folderId);
      return (leftFolder?.priorityOrder ?? 0) - (rightFolder?.priorityOrder ?? 0) ||
        compareText(left.track.relativePath, right.track.relativePath) ||
        compareText(left.track.id, right.track.id);
    };

    const makeGroup = (
      kind: 'EXACT' | 'FUZZY',
      members: IndexedTrack[],
      versionBucket: LocalFolderDedupGroupDto['versionBucket'],
    ): LocalFolderDedupGroupDto => {
      const ordered = [...members].sort(orderedTrack);
      const selectedEntriesByInode = new Map<string, Set<string>>();
      const selectedEntryIdByPath = new Map<string, string>();
      for (const member of ordered) {
        const entries = selectedEntriesByInode.get(member.inodeKey) ?? new Set<string>();
        entries.add(member.entryKey);
        selectedEntriesByInode.set(member.inodeKey, entries);
        if (!selectedEntryIdByPath.has(member.entryKey)) selectedEntryIdByPath.set(member.entryKey, member.track.id);
      }
      let keeper = members[0]!;
      for (let index = 1; index < members.length; index += 1) {
        const candidate = members[index]!;
        if (compareKeeper(candidate, keeper) < 0) keeper = candidate;
      }
      const tracks: LocalFolderDedupTrackDto[] = ordered.map((indexed) => {
        const isHardlink = indexed.track.id !== keeper.track.id && indexed.inodeKey === keeper.inodeKey;
          return {
          track: indexed.track,
          inodeKey: indexed.inodeKey,
          entryKey: indexed.entryKey,
          linkCount: indexed.linkCount,
          isHardlink,
          defaultSelectedForQuarantine: indexed.track.id !== keeper.track.id && !isHardlink &&
            selectedEntryIdByPath.get(indexed.entryKey) === indexed.track.id &&
            (selectedEntriesByInode.get(indexed.inodeKey)?.size ?? 0) === indexed.linkCount,
        };
      });
      let exactReclaimableBytes = 0;
      if (kind === 'EXACT') {
        const countedInodes = new Set<string>([keeper.inodeKey]);
        for (const item of tracks) {
          if (!item.defaultSelectedForQuarantine) continue;
          const inodeKey = item.inodeKey ?? item.track.id;
          if (countedInodes.has(inodeKey)) continue;
          countedInodes.add(inodeKey);
          exactReclaimableBytes += item.track.fileSizeBytes;
        }
      }
      const trackIds = tracks.map((item) => item.track.id).sort(compareText);
      const idHash = crypto.createHash('sha256').update(trackIds.join('\0')).digest('hex').slice(0, 16);
      const scope = new Set(tracks.map((item) => item.track.folderId)).size > 1
        ? 'CROSS_FOLDER'
        : 'INTRA_FOLDER';
      return {
        id: `${kind.toLowerCase()}_${idHash}`,
        scope,
        versionBucket,
        tracks,
        keeperTrackId: keeper.track.id,
        keeperTrack: keeper.track,
        exactReclaimableBytes,
      };
    };

    const exactDuplicateMembers = [...exactByDigest.values()].filter((group) => group.length > 1);
    const exactGroups = exactDuplicateMembers
      .map((group) => makeGroup('EXACT', group, null))
      .sort((left, right) => compareText(left.id, right.id));
    const exactReclaimableBytes = exactGroups.reduce((sum, group) => sum + group.exactReclaimableBytes, 0);

    const exactMemberIds = new Set<string>();
    const fuzzyCandidates: IndexedTrack[] = [];
    let exactTracksVisited = 0;
    for (const group of exactDuplicateMembers) {
      let representative: IndexedTrack | undefined;
      for (const indexed of group) {
        exactMemberIds.add(indexed.track.id);
        if (isFuzzyEligible(indexed.track) && (!representative || compareKeeper(indexed, representative) < 0)) {
          representative = indexed;
        }
        exactTracksVisited += 1;
        if (exactTracksVisited % 100 === 0) await setImmediate();
      }
      if (representative) fuzzyCandidates.push(representative);
    }
    for (let index = 0; index < currentTracks.length; index += 1) {
      const indexed = currentTracks[index]!;
      if (!exactMemberIds.has(indexed.track.id) && !failedTrackIds.has(indexed.track.id)) {
        fuzzyCandidates.push(indexed);
      }
      if ((index + 1) % 100 === 0) await setImmediate();
    }

    const canonicalById = new Map<string, CanonicalTrack>();
    const versionById = new Map<string, LocalFolderDedupVersionBucket>();
    const isrcByKey = new Map<string, IndexedTrack[]>();
    const fuzzyTitleGroupsByVersion = new Map<LocalFolderDedupVersionBucket, Map<string, IndexedTrack[]>>();
    const versionBuckets: LocalFolderDedupVersionBucket[] = ['MAIN', 'LIVE', 'REMIX', 'INSTRUMENTAL', 'ACOUSTIC'];
    for (const versionBucket of versionBuckets) {
      fuzzyTitleGroupsByVersion.set(versionBucket, new Map());
    }
    for (const indexed of fuzzyCandidates) {
      const track = indexed.track;
      if (!isFuzzyEligible(track)) continue;

      const canonical: CanonicalTrack = {
        platform: 'navidrome',
        trackId: track.id,
        title: track.title,
        artists: track.artists,
        ...(track.album ? { album: track.album } : {}),
        ...(track.durationMs !== null ? { durationMs: track.durationMs } : {}),
        ...(track.isrc ? { isrc: track.isrc } : {}),
      };
      const versionBucket = localVersionBucket(canonical);
      canonicalById.set(track.id, canonical);
      versionById.set(track.id, versionBucket);
      const titleKey = normalizeComparable(cleanTrackTitle(track.title));
      const titleGroups = fuzzyTitleGroupsByVersion.get(versionBucket)!;
      const titleGroup = titleGroups.get(titleKey);
      if (titleGroup) titleGroup.push(indexed);
      else titleGroups.set(titleKey, [indexed]);
      if ((canonicalById.size % 100) === 0) await setImmediate();

      const normalizedIsrc = track.isrc?.toUpperCase().replace(/[^A-Z0-9]/g, '') ?? '';
      if (normalizedIsrc) {
        const key = `${versionBucket}\\0${normalizedIsrc}`;
        const existing = isrcByKey.get(key);
        if (existing) existing.push(indexed);
        else isrcByKey.set(key, [indexed]);
      }
    }

    const fuzzyGroups: LocalFolderDedupGroupDto[] = [];
    const matchedByIsrcIds = new Set<string>();
    for (const group of isrcByKey.values()) {
      if (group.length < 2) continue;
      const versionBucket = versionById.get(group[0]!.track.id)!;
      fuzzyGroups.push(makeGroup('FUZZY', group, versionBucket));
      for (const indexed of group) matchedByIsrcIds.add(indexed.track.id);
    }

    for (const versionBucket of versionBuckets) {
      const titleGroups = fuzzyTitleGroupsByVersion.get(versionBucket)!;
      const identityGroups = new Map<string, {
        identityTitleKey: string;
        tracks: IndexedTrack[];
        canonical: CanonicalTrack;
      }>();
      for (const [titleKey, indexedGroup] of titleGroups) {
        for (let memberIndex = 0; memberIndex < indexedGroup.length; memberIndex += 1) {
          const indexed = indexedGroup[memberIndex]!;
          if (matchedByIsrcIds.has(indexed.track.id)) continue;
          const canonical = canonicalById.get(indexed.track.id)!;
          const artistsKey = JSON.stringify(canonical.artists.map(normalizeComparable).sort());
          const rawTitleKey = canonical.title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
          const identityKey = JSON.stringify([rawTitleKey, artistsKey, canonical.durationMs ?? null]);
          const identityGroup = identityGroups.get(identityKey);
          if (identityGroup) identityGroup.tracks.push(indexed);
          else identityGroups.set(identityKey, { identityTitleKey: rawTitleKey, tracks: [indexed], canonical });
          if ((memberIndex + 1) % 100 === 0) await setImmediate();
        }
      }

      const nodes = [...identityGroups.values()].sort((left, right) =>
        compareText(left.identityTitleKey, right.identityTitleKey),
      );
      const adjacentCandidates = nodes.map(() => new Set<number>());
      const titleIndex = new Map<string, number[]>();
      let comparisons = 0;
      for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index]!;
        const signatures = new Set<string>();
        for (const variant of extractTitleVariants(node.canonical.title)) {
          const normalized = normalizeComparable(variant).replace(/\s/g, '');
          const numeralNormalized = normalizeComparable(normalizeChineseNumeralsToArabic(variant)).replace(/\s/g, '');
          for (const titleVariant of [normalized, numeralNormalized]) {
            if (!titleVariant) continue;
            signatures.add(titleVariant);
            if (titleVariant.length < 3) continue;
            for (let offset = 0; offset < titleVariant.length - 1; offset += 1) {
              signatures.add(titleVariant.slice(offset, offset + 2));
            }
          }
        }
        const candidateIndices = new Set<number>();
        for (const signature of signatures) {
          for (const previousIndex of titleIndex.get(signature) ?? []) candidateIndices.add(previousIndex);
        }
        for (const previousIndex of candidateIndices) {
          comparisons += 1;
          if (comparisons % 250 === 0) await setImmediate();
          const sourceTrack = nodes[previousIndex]!.canonical;
          const candidateTrack = node.canonical;
          if (artistSimilarity(sourceTrack.artists, candidateTrack.artists) < 0.7) continue;
          if (titleSimilarity(sourceTrack, candidateTrack) < 0.9) continue;
          if (
            sourceTrack.durationMs !== undefined &&
            candidateTrack.durationMs !== undefined &&
            Math.abs(sourceTrack.durationMs - candidateTrack.durationMs) > 10_000
          ) continue;
          adjacentCandidates[index]!.add(previousIndex);
          adjacentCandidates[previousIndex]!.add(index);
        }
        for (const signature of signatures) {
          const indexedNodes = titleIndex.get(signature) ?? [];
          indexedNodes.push(index);
          titleIndex.set(signature, indexedNodes);
        }
        if ((index + 1) % 100 === 0) await setImmediate();
      }

      const assignedNodes = new Set<number>();
      for (let index = 0; index < nodes.length; index += 1) {
        if (assignedNodes.has(index)) continue;
        const cluster = [index];
        assignedNodes.add(index);
        const clusterCandidates = [...adjacentCandidates[index]!].sort((left, right) => left - right);
        for (const candidateIndex of clusterCandidates) {
          if (assignedNodes.has(candidateIndex)) continue;
          if (!cluster.every((memberIndex) => adjacentCandidates[memberIndex]!.has(candidateIndex))) continue;
          cluster.push(candidateIndex);
          assignedNodes.add(candidateIndex);
        }
        const group: IndexedTrack[] = [];
        for (const memberIndex of cluster) {
          for (const indexed of nodes[memberIndex]!.tracks) group.push(indexed);
        }
        if (group.length > 1) fuzzyGroups.push(makeGroup('FUZZY', group, versionBucket));
        if ((index + 1) % 100 === 0) await setImmediate();
      }
    }
    fuzzyGroups.sort((left, right) => compareText(left.id, right.id));

    const scanByFolder = new Map(scanResults.map((result) => [result.folder.id, result]));

    return {
      keepStrategy: input.keepStrategy,
      folders: folders.map((folder) => {
        const result = scanByFolder.get(folder.id);
        return {
          folderId: folder.id,
          folderName: folder.name,
          truncated: result?.truncated ?? false,
          maxScanFiles: result?.maxScanFiles ?? null,
        };
      }),
      truncated: scanResults.some((result) => result.truncated),
      warnings,
      exactGroups,
      fuzzyGroups,
      exactReclaimableBytes,
    };
  }
}
