import { useEffect, useMemo, useRef, useState } from 'react';
import { HardDrive, RefreshCw } from 'lucide-react';
import type {
  LocalFolderDedupGroupDto,
  LocalFolderDedupKeepStrategy,
  LocalFolderDedupScanResultDto,
  LocalFolderDedupScope,
  LocalFolderDedupTrackDto,
  LocalFolderDedupVersionBucket,
  LocalFolderDedupQuarantineInput,
  LocalMusicFolderDto,
} from '@tunesync/shared';
import { api } from '../api';
import { localizeAlertMessage, useI18n, type TranslationKey } from '../lib/i18n';
import { AlertBanner, Button, Modal, Pill, Switch, type SelectOption } from './ui';

interface LocalFolderDedupViewProps {
  folders: LocalMusicFolderDto[];
  onNotify: (msg: string, isError?: boolean) => void;
  onQuarantined?: (handoff: { folderIds: string[]; trackIds: string[] }) => void;
}

type ResultTab = 'exact' | 'fuzzy';
type GroupSelection = { keeperTrackId: string; selectedTrackIds: string[] };

const VERSION_BUCKETS: LocalFolderDedupVersionBucket[] = [
  'MAIN',
  'LIVE',
  'REMIX',
  'INSTRUMENTAL',
  'ACOUSTIC',
];

const VERSION_BUCKET_KEYS: Record<LocalFolderDedupVersionBucket, TranslationKey> = {
  MAIN: 'localFolders.dedup.bucket.MAIN',
  LIVE: 'localFolders.dedup.bucket.LIVE',
  REMIX: 'localFolders.dedup.bucket.REMIX',
  INSTRUMENTAL: 'localFolders.dedup.bucket.INSTRUMENTAL',
  ACOUSTIC: 'localFolders.dedup.bucket.ACOUSTIC',
};

const SCOPE_KEYS: Record<LocalFolderDedupScope, TranslationKey> = {
  CROSS_FOLDER: 'localFolders.dedup.scope.CROSS_FOLDER',
  INTRA_FOLDER: 'localFolders.dedup.scope.INTRA_FOLDER',
};

function formatSizeBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function initialSelections(result: LocalFolderDedupScanResultDto): Record<string, GroupSelection> {
  const selections: Record<string, GroupSelection> = {};
  for (const group of [...result.exactGroups, ...result.fuzzyGroups]) {
    selections[group.id] = {
      keeperTrackId: group.keeperTrackId,
      selectedTrackIds: group.tracks
        .filter((entry) => entry.track.id !== group.keeperTrackId && entry.defaultSelectedForQuarantine)
        .map((entry) => entry.track.id),
    };
  }
  return selections;
}

function uniquePhysicalEntries(
  group: LocalFolderDedupGroupDto,
  preferredTrackId?: string,
): LocalFolderDedupTrackDto[] {
  const entriesByKey = new Map<string, LocalFolderDedupTrackDto>();
  for (const entry of group.tracks) {
    const existing = entriesByKey.get(entry.entryKey);
    if (!existing || entry.track.id === preferredTrackId) entriesByKey.set(entry.entryKey, entry);
  }
  return [...entriesByKey.values()];
}

function defaultSelectedTrackIds(group: LocalFolderDedupGroupDto, keeperTrackId: string): string[] {
  const entries = uniquePhysicalEntries(group, keeperTrackId);
  const entriesByInode = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (!entry.inodeKey) continue;
    const entryKeys = entriesByInode.get(entry.inodeKey) ?? new Set<string>();
    entryKeys.add(entry.entryKey);
    entriesByInode.set(entry.inodeKey, entryKeys);
  }
  const keeper = entries.find((entry) => entry.track.id === keeperTrackId);
  return entries
    .filter((entry) => entry.track.id !== keeperTrackId)
    .filter((entry) => !keeper?.inodeKey || entry.inodeKey !== keeper.inodeKey)
    .filter((entry) => entry.inodeKey
      ? (entriesByInode.get(entry.inodeKey)?.size ?? 0) === entry.linkCount
      : entry.defaultSelectedForQuarantine)
    .map((entry) => entry.track.id);
}

function getKeeperEntry(
  group: LocalFolderDedupGroupDto,
  keeperTrackId: string,
): LocalFolderDedupTrackDto | undefined {
  return group.tracks.find((entry) => entry.track.id === keeperTrackId);
}


function getGroupReclaimableBytes(
  group: LocalFolderDedupGroupDto,
  selection: GroupSelection | undefined,
): number {
  if (!selection) return 0;
  const selectedTrackIds = new Set(selection.selectedTrackIds);
  const entries = uniquePhysicalEntries(group, selection.keeperTrackId);
  const selectedKeeper = entries.find((entry) => entry.track.id === selection.keeperTrackId);
  const keeperInodeKey = selectedKeeper?.inodeKey ?? null;
  const entriesByIdentity = new Map<string, LocalFolderDedupTrackDto[]>();
  for (const entry of entries) {
    if (entry.track.id === selection.keeperTrackId) continue;
    const sameAsKeeper = keeperInodeKey && entry.inodeKey
      ? entry.inodeKey === keeperInodeKey
      : Boolean(selectedKeeper?.isHardlink && entry.isHardlink);
    if (sameAsKeeper) continue;
    const identity = entry.inodeKey ?? `track:${entry.track.id}`;
    const siblings = entriesByIdentity.get(identity);
    if (siblings) siblings.push(entry);
    else entriesByIdentity.set(identity, [entry]);
  }

  let reclaimableBytes = 0;
  for (const entries of entriesByIdentity.values()) {
    const physicalEntries = new Set(entries.map((entry) => entry.entryKey));
    if (
      entries.every((entry) => selectedTrackIds.has(entry.track.id)) &&
      physicalEntries.size === (entries[0]?.linkCount ?? physicalEntries.size)
    ) {
      reclaimableBytes += entries[0]?.track.fileSizeBytes ?? 0;
    }
  }
  return reclaimableBytes;
}

export function LocalFolderDedupView({ folders, onNotify, onQuarantined }: LocalFolderDedupViewProps) {
  const { t, isEn } = useI18n();
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);
  const initializedFolders = useRef(false);
  const [keepStrategy, setKeepStrategy] = useState<LocalFolderDedupKeepStrategy>('QUALITY_FIRST');
  const [refreshBeforeScan, setRefreshBeforeScan] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState<LocalFolderDedupScanResultDto | null>(null);
  const [selections, setSelections] = useState<Record<string, GroupSelection>>({});
  const [resultTab, setResultTab] = useState<ResultTab>('exact');
  const [versionFilter, setVersionFilter] = useState<LocalFolderDedupVersionBucket | 'ALL'>('ALL');
  const [quarantineOpen, setQuarantineOpen] = useState(false);
  const [includeSidecars, setIncludeSidecars] = useState(true);
  const [cleanupEmptyDirs, setCleanupEmptyDirs] = useState(false);
  const [quarantining, setQuarantining] = useState(false);

  useEffect(() => {
    if (folders.length === 0) return;
    setSelectedFolderIds((current) => {
      if (!initializedFolders.current) {
        initializedFolders.current = true;
        return folders.map((folder) => folder.id);
      }
      return current.filter((id) => folders.some((folder) => folder.id === id));
    });
  }, [folders]);

  const groups = useMemo(() => {
    if (!result) return [];
    const source = resultTab === 'exact' ? result.exactGroups : result.fuzzyGroups;
    return resultTab === 'fuzzy' && versionFilter !== 'ALL'
      ? source.filter((group) => group.versionBucket === versionFilter)
      : source;
  }, [result, resultTab, versionFilter]);

  const exactReclaimableBytes = useMemo(
    () =>
      (result?.exactGroups ?? []).reduce(
        (total, group) => total + getGroupReclaimableBytes(group, selections[group.id]),
        0,
      ),
    [result, selections],
  );

  const selectedQuarantine = useMemo(() => {
    const byTrackId = new Map<string, LocalFolderDedupQuarantineInput['items'][number]>();
    const conflicts = new Set<string>();
    const allGroups = result ? [...result.exactGroups, ...result.fuzzyGroups] : [];
    const allKeepers = allGroups.flatMap((group) => {
      const keeperTrackId = (selections[group.id] ?? { keeperTrackId: group.keeperTrackId }).keeperTrackId;
      const keeper = getKeeperEntry(group, keeperTrackId);
      return keeper ? [keeper] : [];
    });
    const allKeeperIds = new Set(allKeepers.map((keeper) => keeper.track.id));
    const allKeeperEntryKeys = new Set(allKeepers.map((keeper) => keeper.entryKey));
    for (const group of groups) {
      const selection = selections[group.id] ?? {
        keeperTrackId: group.keeperTrackId,
        selectedTrackIds: group.tracks
          .filter((entry) => entry.defaultSelectedForQuarantine)
          .map((entry) => entry.track.id),
      };
      const keeper = getKeeperEntry(group, selection.keeperTrackId);
      if (!keeper) continue;
      const selectedIds = new Set(selection.selectedTrackIds);
      for (const entry of group.tracks) {
        if (!selectedIds.has(entry.track.id) || entry.track.id === selection.keeperTrackId) continue;
        if (entry.entryKey === keeper.entryKey) {
          conflicts.add(entry.track.id);
          continue;
        }
        const item = {
          trackId: entry.track.id,
          keeperTrackId: keeper.track.id,
          expectedFileSizeBytes: entry.track.fileSizeBytes,
          expectedModifiedAtMs: entry.track.modifiedAtMs,
          keeperExpectedFileSizeBytes: keeper.track.fileSizeBytes,
          keeperExpectedModifiedAtMs: keeper.track.modifiedAtMs,
        };
        const previous = byTrackId.get(entry.track.id);
        if (previous && previous.keeperTrackId !== keeper.track.id) conflicts.add(entry.track.id);
        else if (!previous) byTrackId.set(entry.track.id, item);
      }
    }
    const selectedIdsByEntry = new Map<string, string>();
    for (const group of groups) {
      const selection = selections[group.id] ?? {
        keeperTrackId: group.keeperTrackId,
        selectedTrackIds: group.tracks
          .filter((entry) => entry.defaultSelectedForQuarantine)
          .map((entry) => entry.track.id),
      };
      for (const entry of group.tracks) {
        if (!selection.selectedTrackIds.includes(entry.track.id) || !byTrackId.has(entry.track.id)) continue;
        if (allKeeperEntryKeys.has(entry.entryKey)) {
          conflicts.add(entry.track.id);
          continue;
        }
        const previous = selectedIdsByEntry.get(entry.entryKey);
        if (previous && previous !== entry.track.id) {
          conflicts.add(previous);
          conflicts.add(entry.track.id);
        } else {
          selectedIdsByEntry.set(entry.entryKey, entry.track.id);
        }
      }
    }
    for (const trackId of byTrackId.keys()) {
      if (allKeeperIds.has(trackId)) conflicts.add(trackId);
    }
    return {
      items: [...byTrackId.values()].filter((item) => !conflicts.has(item.trackId)),
      keeperTrackIds: [...allKeeperIds],
      conflictCount: conflicts.size,
    };
  }, [groups, result, selections]);

  const scan = async () => {
    if (selectedFolderIds.length === 0 || scanning) return;
    setScanning(true);
    try {
      const scanResult = await api.scanLocalFolderDedup({
        folderIds: selectedFolderIds,
        keepStrategy,
        refreshBeforeScan,
      });
      setResult(scanResult);
      setSelections(initialSelections(scanResult));
      setResultTab('exact');
      setVersionFilter('ALL');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setScanning(false);
    }
  };

  const quarantine = async () => {
    if (selectedQuarantine.items.length === 0 || selectedQuarantine.conflictCount > 0 || quarantining) return;
    const scanResult = result;
    const keeperTrackIds = [...selectedQuarantine.keeperTrackIds];
    const keeperIdSet = new Set(keeperTrackIds);
    const keeperFolderIds = scanResult
      ? [...new Set([...scanResult.exactGroups, ...scanResult.fuzzyGroups].flatMap((group) =>
          group.tracks.filter((entry) => keeperIdSet.has(entry.track.id)).map((entry) => entry.track.folderId),
        ))]
      : [...selectedFolderIds];
    setQuarantining(true);
    try {
      const result = await api.quarantineLocalFolderDuplicates({
        keeperTrackIds: selectedQuarantine.keeperTrackIds,
        items: selectedQuarantine.items,
        includeSidecars,
        cleanupEmptyDirs,
      });
      setQuarantineOpen(false);
      onNotify(t('localFolders.dedup.quarantineFinished', {
        moved: result.batch.movedCount,
        skipped: result.batch.skippedCount,
        failed: result.batch.failedCount,
      }), result.batch.failedCount > 0);
      if (result.batch.movedCount > 0) {
        onQuarantined?.({ folderIds: keeperFolderIds, trackIds: keeperTrackIds });
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setQuarantining(false);
    }
  };

  const changeKeeper = (group: LocalFolderDedupGroupDto, keeperTrackId: string) => {
    setSelections((current) => {
      const selectedTrackIds = defaultSelectedTrackIds(group, keeperTrackId);
      return {
        ...current,
        [group.id]: { keeperTrackId, selectedTrackIds },
      };
    });
  };

  const toggleSelected = (group: LocalFolderDedupGroupDto, trackId: string, checked: boolean) => {
    setSelections((current) => {
      const existing = current[group.id] ?? {
        keeperTrackId: group.keeperTrackId,
        selectedTrackIds: group.tracks
          .filter((entry) => entry.defaultSelectedForQuarantine)
          .map((entry) => entry.track.id),
      };
      const selected = new Set(existing.selectedTrackIds);
      if (checked) selected.add(trackId);
      else selected.delete(trackId);
      selected.delete(existing.keeperTrackId);
      return {
        ...current,
        [group.id]: { ...existing, selectedTrackIds: [...selected] },
      };
    });
  };

  const strategyOptions: SelectOption[] = [
    { value: 'QUALITY_FIRST', label: t('localFolders.dedup.strategyQuality') },
    { value: 'FOLDER_PRIORITY', label: t('localFolders.dedup.strategyPriority') },
  ];

  return (
    <div className="space-y-5">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(260px,0.6fr)]">
        <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-zinc-100">
            <HardDrive className="size-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            {t('localFolders.dedup.foldersLabel')}
          </div>
          {folders.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-zinc-400">{t('localFolders.emptyDesc')}</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {folders.map((folder) => (
                <label
                  key={folder.id}
                  className="flex min-w-0 items-start gap-2 rounded-lg border border-slate-200 dark:border-zinc-800 px-3 py-2.5 text-sm cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={selectedFolderIds.includes(folder.id)}
                    onChange={(event) =>
                      setSelectedFolderIds((current) =>
                        event.target.checked
                          ? [...current, folder.id]
                          : current.filter((id) => id !== folder.id),
                      )
                    }
                    className="mt-0.5 accent-blue-600"
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-900 dark:text-zinc-100">
                      {folder.name}
                    </span>
                    <span className="block truncate font-mono text-[11px] text-slate-500 dark:text-zinc-400">
                      {folder.folderPath}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-zinc-400">
              {t('localFolders.dedup.strategyLabel')}
            </label>
            <select
              value={keepStrategy}
              onChange={(event) => setKeepStrategy(event.target.value as LocalFolderDedupKeepStrategy)}
              className="w-full rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-sm text-slate-800 dark:text-zinc-100"
            >
              {strategyOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-zinc-300 cursor-pointer">
            <Switch checked={refreshBeforeScan} onChange={setRefreshBeforeScan} />
            {t('localFolders.dedup.refreshBeforeScan')}
          </label>
          <Button
            variant="primary"
            size="sm"
            loading={scanning}
            disabled={selectedFolderIds.length === 0}
            onClick={() => void scan()}
          >
            {!scanning && <RefreshCw className="size-3.5" aria-hidden="true" />}
            {scanning ? t('localFolders.dedup.scanning') : t('localFolders.dedup.scan')}
          </Button>
        </div>
      </div>

      {result && (
        <div className="space-y-4">
          {keepStrategy !== result.keepStrategy && (
            <AlertBanner
              tone="info"
              title={t('localFolders.dedup.strategyChangedTitle')}
              description={t('localFolders.dedup.strategyChangedDesc')}
            />
          )}
          {result.truncated && (
            <AlertBanner
              tone="warning"
              title={t('localFolders.dedup.truncatedTitle')}
              description={t('localFolders.dedup.truncatedDesc')}
            />
          )}
          {result.folders.filter((folder) => folder.truncated).map((folder) => (
            <AlertBanner
              key={folder.folderId}
              tone="warning"
              title={t('localFolders.truncatedWarningTitle', { name: folder.folderName })}
              description={t('localFolders.truncatedWarningDesc', {
                max: folder.maxScanFiles ?? t('localFolders.dedup.unknownLimit'),
              })}
            />
          ))}
          {result.warnings.length > 0 && (
            <AlertBanner
              tone="warning"
              title={t('localFolders.dedup.warningsTitle')}
              description={result.warnings.map((warning) => localizeAlertMessage(warning, isEn)).join(' ')}
            />
          )}

          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 dark:border-zinc-800 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="text-xs text-slate-500 dark:text-zinc-400">
                {t('localFolders.dedup.scanStrategy', {
                  strategy: result.keepStrategy === 'QUALITY_FIRST'
                    ? t('localFolders.dedup.strategyQuality')
                    : t('localFolders.dedup.strategyPriority'),
                })}
              </div>
              <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-zinc-100">
                {t('localFolders.dedup.exactReclaimable', { bytes: formatSizeBytes(exactReclaimableBytes) })}
              </div>
            </div>
            <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 dark:bg-zinc-900 p-1" role="tablist" aria-label={t('localFolders.dedup.resultsLabel')}>
              <button
                type="button"
                role="tab"
                aria-selected={resultTab === 'exact'}
                onClick={() => setResultTab('exact')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${resultTab === 'exact' ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-sm' : 'text-slate-500 dark:text-zinc-400'}`}
              >
                {t('localFolders.dedup.exactTab', { count: result.exactGroups.length })}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={resultTab === 'fuzzy'}
                onClick={() => setResultTab('fuzzy')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${resultTab === 'fuzzy' ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-sm' : 'text-slate-500 dark:text-zinc-400'}`}
              >
                {t('localFolders.dedup.fuzzyTab', { count: result.fuzzyGroups.length })}
              </button>
            </div>
          </div>
          <div className="flex flex-col gap-2 rounded-xl border border-slate-200 dark:border-zinc-800 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-slate-600 dark:text-zinc-300">
              {t('localFolders.dedup.quarantineCount', { count: selectedQuarantine.items.length })}
            </p>
            <Button
              variant="primary"
              size="sm"
              disabled={selectedQuarantine.items.length === 0 || selectedQuarantine.conflictCount > 0}
              onClick={() => setQuarantineOpen(true)}
            >
              <HardDrive className="size-3.5" aria-hidden="true" />
              {t('localFolders.dedup.quarantineAction')}
            </Button>
          </div>
          {selectedQuarantine.conflictCount > 0 && (
            <AlertBanner
              tone="warning"
              title={t('localFolders.dedup.selectionConflictTitle')}
              description={t('localFolders.dedup.selectionConflictDesc', { count: selectedQuarantine.conflictCount })}
            />
          )}

          {resultTab === 'fuzzy' && (
            <div className="flex flex-wrap gap-2" aria-label={t('localFolders.dedup.versionBucketLabel')}>
              <button
                type="button"
                aria-pressed={versionFilter === 'ALL'}
                onClick={() => setVersionFilter('ALL')}
                className={`rounded-full border px-3 py-1 text-xs ${versionFilter === 'ALL' ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300' : 'border-slate-200 dark:border-zinc-700 text-slate-600 dark:text-zinc-300'}`}
              >
                {t('localFolders.dedup.bucketAll')}
              </button>
              {VERSION_BUCKETS.map((bucket) => (
                <button
                  key={bucket}
                  type="button"
                  aria-pressed={versionFilter === bucket}
                  onClick={() => setVersionFilter(bucket)}
                  className={`rounded-full border px-3 py-1 text-xs ${versionFilter === bucket ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300' : 'border-slate-200 dark:border-zinc-700 text-slate-600 dark:text-zinc-300'}`}
                >
                  {t(VERSION_BUCKET_KEYS[bucket])}
                </button>
              ))}
            </div>
          )}

          {groups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-zinc-700 py-9 text-center text-sm text-slate-500 dark:text-zinc-400">
              {t('localFolders.dedup.noGroups')}
            </div>
          ) : (
            <div className="space-y-3">
              {groups.map((group) => {
                const selection = selections[group.id] ?? {
                  keeperTrackId: group.keeperTrackId,
                  selectedTrackIds: group.tracks
                    .filter((entry) => entry.defaultSelectedForQuarantine)
                    .map((entry) => entry.track.id),
                };
                const keeperEntry = getKeeperEntry(group, selection.keeperTrackId);
                const selectedTrackIds = new Set(selection.selectedTrackIds);
                const groupReclaimable = getGroupReclaimableBytes(group, selection);
                const bucketKey = group.versionBucket
                  ? VERSION_BUCKET_KEYS[group.versionBucket]
                  : null;
                return (
                  <section key={group.id} className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-zinc-100">
                          {keeperEntry?.track.title || t('localFolders.dedup.unknownTitle')}
                        </h3>
                        <p className="truncate text-xs text-slate-500 dark:text-zinc-400">
                          {keeperEntry?.track.artists.join(' / ') || t('localFolders.dedup.unknownArtist')}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Pill tone={group.scope === 'CROSS_FOLDER' ? 'info' : 'neutral'}>
                          {t(SCOPE_KEYS[group.scope])}
                        </Pill>
                        {bucketKey && <Pill tone="neutral">{t(bucketKey)}</Pill>}
                        {resultTab === 'exact' && (
                          <Pill tone="success" mono>
                            {formatSizeBytes(groupReclaimable)}
                          </Pill>
                        )}
                      </div>
                    </div>

                    <div className="divide-y divide-slate-100 dark:divide-zinc-800 border-y border-slate-100 dark:border-zinc-800">
                      {uniquePhysicalEntries(group, selection.keeperTrackId).map((entry) => {
                        const track = entry.track;
                        const isKeeper = selection.keeperTrackId === track.id;
                        const isHardlink = entry.track.id !== selection.keeperTrackId && (
                          keeperEntry?.inodeKey && entry.inodeKey
                            ? keeperEntry.inodeKey === entry.inodeKey
                            : selection.keeperTrackId === group.keeperTrackId && entry.isHardlink
                        );
                        const isSelected = selectedTrackIds.has(track.id) && !isKeeper;
                        return (
                          <div key={track.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:gap-3">
                            <label className="flex min-w-0 flex-1 items-start gap-2 cursor-pointer">
                              <input
                                type="radio"
                                name={`keeper-${group.id}`}
                                checked={isKeeper}
                                onChange={() => changeKeeper(group, track.id)}
                                className="mt-1 accent-blue-600"
                                aria-label={t('localFolders.dedup.chooseKeeper', { title: track.title })}
                              />
                              <span className="min-w-0 flex-1">
                                <span className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-slate-900 dark:text-zinc-100">
                                  <span>{track.title || t('localFolders.dedup.unknownTitle')}</span>
                                  {isKeeper && <Pill tone="success">{t('localFolders.dedup.keeper')}</Pill>}
                                  {isHardlink && <Pill tone="warning">{t('localFolders.dedup.hardlink')}</Pill>}
                                </span>
                                <span className="mt-0.5 block truncate text-[11px] text-slate-500 dark:text-zinc-400">
                                  {track.artists.join(' / ')} · {track.format} · {formatSizeBytes(track.fileSizeBytes)}
                                </span>
                                <span className="mt-0.5 block truncate font-mono text-[10.5px] text-slate-400 dark:text-zinc-500">
                                  {track.absolutePath}
                                </span>
                                {isHardlink && (
                                  <span className="mt-1 block text-[10.5px] text-amber-700 dark:text-amber-300">
                                    {t('localFolders.dedup.hardlinkReclaimable', { bytes: formatSizeBytes(0) })}
                                  </span>
                                )}
                              </span>
                            </label>
                            <label className="inline-flex shrink-0 items-center gap-2 pl-6 text-xs text-slate-600 dark:text-zinc-300 sm:pl-0">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                disabled={isKeeper}
                                onChange={(event) => toggleSelected(group, track.id, event.target.checked)}
                                className="accent-blue-600"
                              />
                              {t('localFolders.dedup.selectTrack')}
                            </label>
                          </div>
                        );
                      })}
                    </div>
                    {resultTab === 'exact' && (
                      <p className="text-right text-[11px] text-slate-500 dark:text-zinc-400">
                        {t('localFolders.dedup.groupReclaimable', { bytes: formatSizeBytes(groupReclaimable) })}
                      </p>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}
      <Modal
        open={quarantineOpen}
        onClose={() => setQuarantineOpen(false)}
        title={t('localFolders.dedup.quarantineTitle')}
        description={t('localFolders.dedup.quarantineDescription')}
        size="md"
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-700 dark:text-zinc-300">
            {t('localFolders.dedup.quarantineCount', { count: selectedQuarantine.items.length })}
          </p>
          <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-zinc-300 cursor-pointer">
            <Switch checked={includeSidecars} onChange={setIncludeSidecars} />
            <span>{t('localFolders.dedup.includeSidecars')}</span>
          </label>
          <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-zinc-300 cursor-pointer">
            <Switch checked={cleanupEmptyDirs} onChange={setCleanupEmptyDirs} />
            <span>{t('localFolders.dedup.cleanupEmptyDirs')}</span>
          </label>
          <div className="flex justify-end gap-2 border-t border-slate-100 dark:border-zinc-800 pt-3">
            <Button variant="secondary" disabled={quarantining} onClick={() => setQuarantineOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={quarantining}
              disabled={selectedQuarantine.items.length === 0 || selectedQuarantine.conflictCount > 0}
              onClick={() => void quarantine()}
            >
              {!quarantining && <HardDrive className="size-3.5" aria-hidden="true" />}
              {quarantining ? t('localFolders.dedup.quarantining') : t('localFolders.dedup.quarantineConfirm')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
