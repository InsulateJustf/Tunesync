import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  HardDrive,
  Loader2,
  Music2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  LibraryAuditCategory,
  LibraryAuditGroupDto,
  LibraryAuditRemoveItem,
  LibraryAuditResponseDto,
  LibraryAuditScope,
  LibraryFiltersDto,
  LibraryTrackDto,
  Platform,
  PlatformAccountDto,
  PlaylistSummary,
  SyncRuleDto,
} from '@tunesync/shared';
import { api } from '../api';
import { localizeAuditMessage, useI18n } from '../lib/i18n';
import { formatDuration, getPlatformLabel, VersionBadge } from './Badges';
import { PlatformLogo } from './PlatformLogos';
import { TrackOpenLinks } from './TrackOpenLinks';
import {
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  Pill,
  SegmentedControl,
  Select,
  Switch,
  cn,
  type SelectOption,
} from './ui';

interface Props {
  accounts: PlatformAccountDto[];
  rules: SyncRuleDto[];
  filtersMeta: LibraryFiltersDto | null;
  activePreviewKey: string | null;
  previewLoadingKey: string | null;
  isPlaying: boolean;
  onPlayPreview: (track: LibraryTrackDto) => void;
  onNotify: (msg: string, isError?: boolean) => void;
  onOpenLocalDedup: () => void;
  onLibraryChanged?: () => Promise<void> | void;
}

type CategoryFilter = 'ALL' | LibraryAuditCategory;

function auditTrackToLibraryDto(t: LibraryAuditGroupDto['tracks'][number]): LibraryTrackDto {
  return {
    cacheKey: `${t.platform}:${t.trackId}`,
    platform: t.platform,
    trackId: t.trackId,
    title: t.title,
    artists: t.artists,
    album: t.album,
    durationMs: t.durationMs,
    isrc: t.isrc,
    previewUrl: t.previewUrl,
    coverUrl: t.coverUrl,
    externalUrl: t.externalUrl,
    versionType: t.versionType,
    classifierSource: 'RULE',
    versionConfidence: 0.9,
    updatedAt: Date.now(),
    isDead: false,
    deadReason: null,
    rules: t.ruleId ? [{ id: t.ruleId, name: t.ruleName ?? '', playlistName: t.playlistName ?? null }] : [],
    mappedPlatforms: [t.platform],
    mappings: [],
    otherVersions: [],
    tags: [],
    starred: false,
    archived: false,
    language: 'other',
    decade: 'unknown',
  };
}

export function LibraryAuditPanel({
  accounts,
  rules,
  filtersMeta,
  activePreviewKey,
  previewLoadingKey,
  isPlaying,
  onPlayPreview,
  onNotify,
  onOpenLocalDedup,
  onLibraryChanged,
}: Props) {
  const { t, isEn } = useI18n();
  const [scope, setScope] = useState<LibraryAuditScope>('library_cache');
  const [platformFilter, setPlatformFilter] = useState<string>('');
  const [ruleFilter, setRuleFilter] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('ALL');
  const [searchInput, setSearchInput] = useState('');

  // Live playlist scan state
  const [liveAccountId, setLiveAccountId] = useState<string>('');
  const [livePlaylists, setLivePlaylists] = useState<PlaylistSummary[]>([]);
  const [loadingLivePlaylists, setLoadingLivePlaylists] = useState(false);
  const [livePlaylistId, setLivePlaylistId] = useState<string>('');

  // Audit result & selection state
  const [auditData, setAuditData] = useState<LibraryAuditResponseDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resetMappings, setResetMappings] = useState(true);
  const [removing, setRemoving] = useState(false);
  const [dismissingGroupId, setDismissingGroupId] = useState<string | null>(null);
  const [restoringDismissed, setRestoringDismissed] = useState(false);

  // Accounts sorted so accounts referenced by sync rules appear first
  const sortedAccounts = useMemo(() => {
    const inRule = new Set<string>();
    for (const r of rules) {
      inRule.add(r.targetAccountId);
      inRule.add(r.sourceAccountId);
    }
    return [...accounts].sort((a, b) => Number(inRule.has(b.id)) - Number(inRule.has(a.id)));
  }, [accounts, rules]);

  useEffect(() => {
    if (!liveAccountId && sortedAccounts.length > 0) {
      setLiveAccountId(sortedAccounts[0]!.id);
    }
  }, [liveAccountId, sortedAccounts]);

  const rulePlaylistIdsForLiveAcc = useMemo(() => {
    const ids = new Set<string>();
    if (!liveAccountId) return ids;
    for (const r of rules) {
      if (r.targetAccountId === liveAccountId) ids.add(r.targetPlaylistId);
      if (r.sourceAccountId === liveAccountId) ids.add(r.sourcePlaylistId);
      for (const s of r.extraSources ?? []) {
        if (s.accountId === liveAccountId) ids.add(s.playlistId);
      }
    }
    return ids;
  }, [rules, liveAccountId]);

  const rulePlaylistIdsRef = useRef<Set<string>>(rulePlaylistIdsForLiveAcc);
  rulePlaylistIdsRef.current = rulePlaylistIdsForLiveAcc;

  const sortedLivePlaylists = useMemo(() => {
    if (rulePlaylistIdsForLiveAcc.size === 0) return livePlaylists;
    return [...livePlaylists].sort(
      (a, b) =>
        Number(rulePlaylistIdsForLiveAcc.has(b.id)) - Number(rulePlaylistIdsForLiveAcc.has(a.id)),
    );
  }, [livePlaylists, rulePlaylistIdsForLiveAcc]);

  // Fetch playlists when user switches to live playlist scope or changes account
  useEffect(() => {
    if (scope !== 'live_playlist' || !liveAccountId) return;
    let cancelled = false;
    setLoadingLivePlaylists(true);
    api
      .getPlaylists(liveAccountId)
      .then((list) => {
        if (cancelled) return;
        setLivePlaylists(list);
        const ruleIds = rulePlaylistIdsRef.current;
        const preferred = list.find((p) => ruleIds.has(p.id))?.id ?? list[0]?.id ?? '';
        setLivePlaylistId((prev) => (prev && list.some((p) => p.id === prev) ? prev : preferred));
      })
      .catch((err) => {
        if (cancelled) return;
        setLivePlaylists([]);
        onNotify(err instanceof Error ? err.message : String(err), true);
      })
      .finally(() => {
        if (!cancelled) setLoadingLivePlaylists(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, liveAccountId, onNotify]);

  const activeLivePlaylist = useMemo(
    () => sortedLivePlaylists.find((p) => p.id === livePlaylistId) ?? null,
    [sortedLivePlaylists, livePlaylistId],
  );

  const runScan = useCallback(
    async (opts?: { overrideScope?: LibraryAuditScope }) => {
      const targetScope = opts?.overrideScope ?? scope;
      if (targetScope === 'live_playlist' && (!liveAccountId || !livePlaylistId)) {
        return;
      }
      setLoading(true);
      try {
        const res = await api.getLibraryAudit(
          targetScope === 'live_playlist'
            ? {
                scope: 'live_playlist',
                accountId: liveAccountId,
                playlistId: livePlaylistId,
                playlistName: activeLivePlaylist?.name,
              }
            : {
                scope: 'library_cache',
                platform: (platformFilter || undefined) as Platform | undefined,
                ruleId: ruleFilter || undefined,
              },
        );
        setAuditData(res);
        setSelectedKeys(new Set());
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err), true);
      } finally {
        setLoading(false);
      }
    },
    [
      scope,
      liveAccountId,
      livePlaylistId,
      activeLivePlaylist?.name,
      platformFilter,
      ruleFilter,
      onNotify,
    ],
  );

  // Auto-run fast library cache audit whenever cache filters change
  useEffect(() => {
    if (scope === 'library_cache') {
      void runScan({ overrideScope: 'library_cache' });
    }
  }, [scope, platformFilter, ruleFilter, runScan]);

  // Client-side search + category filtering over fetched audit result for instant responsiveness
  const visibleGroups = useMemo(() => {
    if (!auditData) return [];
    const q = searchInput.trim().toLowerCase();
    return auditData.groups.filter((g) => {
      if (categoryFilter !== 'ALL' && g.category !== categoryFilter) return false;
      if (!q) return true;
      if (
        g.title.toLowerCase().includes(q) ||
        g.summary.toLowerCase().includes(q) ||
        localizeAuditMessage(g.summary, isEn).toLowerCase().includes(q) ||
        (g.playlistName ?? '').toLowerCase().includes(q)
      ) {
        return true;
      }
      return g.tracks.some(
        (tr) =>
          tr.title.toLowerCase().includes(q) ||
          tr.artists.some((a) => a.toLowerCase().includes(q)) ||
          (tr.album ?? '').toLowerCase().includes(q) ||
          (tr.pairedSource?.title ?? '').toLowerCase().includes(q),
      );
    });
  }, [auditData, categoryFilter, searchInput]);

  // Lookup removable tracks by key
  const removableTrackMap = useMemo(() => {
    const map = new Map<string, LibraryAuditGroupDto['tracks'][number]>();
    for (const g of visibleGroups) {
      for (const tr of g.tracks) {
        if (tr.canRemove && tr.accountId && tr.playlistId) {
          map.set(tr.key, tr);
        }
      }
    }
    return map;
  }, [visibleGroups]);

  const suggestedRemovableKeys = useMemo(() => {
    const keys: string[] = [];
    for (const [k, tr] of removableTrackMap.entries()) {
      if (tr.recommendedAction === 'REMOVE') {
        keys.push(k);
      }
    }
    return keys;
  }, [removableTrackMap]);

  const toggleSelectKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSelectAllSuggested = () => {
    setSelectedKeys(new Set(suggestedRemovableKeys));
  };

  const handleClearSelection = () => {
    setSelectedKeys(new Set());
  };

  const handleConfirmRemove = async () => {
    const items: LibraryAuditRemoveItem[] = [];
    for (const key of selectedKeys) {
      const tr = removableTrackMap.get(key);
      if (!tr || !tr.accountId || !tr.playlistId) continue;
      items.push({
        accountId: tr.accountId,
        playlistId: tr.playlistId,
        platform: tr.platform,
        trackId: tr.trackId,
        ruleId: tr.ruleId,
        mappingId: tr.mappingId,
      });
    }
    if (items.length === 0) return;

    setRemoving(true);
    try {
      const res = await api.removeLibraryAuditItems({ items, resetMappings });
      setConfirmOpen(false);
      await runScan();
      await onLibraryChanged?.();
      if (res.failedItems.length > 0) {
        onNotify(
          t('library.audit.removePartialToast', {
            removed: res.removedCount,
            failed: res.failedItems.length,
            error: res.failedItems[0]?.error ?? '',
          }),
          true,
        );
      } else {
        onNotify(
          t('library.audit.removeSuccessToast', {
            removed: res.removedCount,
            reset: res.resetMappingsCount,
          }),
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setRemoving(false);
    }
  };

  const handleDismissGroup = async (group: LibraryAuditGroupDto) => {
    setDismissingGroupId(group.id);
    try {
      const tr = group.tracks[0];
      const hasArtistMismatchFlag =
        group.category === 'MAPPING_MISMATCH' &&
        Boolean(tr?.flags.some((f) => localizeAuditMessage(f, true).startsWith('Artist mismatch')));
      const srcArtist = tr?.pairedSource?.artists[0]?.trim();
      const tgtArtist = tr?.artists[0]?.trim();
      const learnArtistAlias =
        hasArtistMismatchFlag && srcArtist && tgtArtist && srcArtist !== tgtArtist
          ? { sourceArtist: srcArtist, targetArtist: tgtArtist }
          : undefined;

      const res = await api.dismissLibraryAuditGroups({
        groupIds: [group.id],
        ...(learnArtistAlias ? { learnArtistAlias } : {}),
      });
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const tItem of group.tracks) next.delete(tItem.key);
        return next;
      });
      await runScan();
      if (res.learnedAlias && learnArtistAlias) {
        onNotify(
          t('library.audit.confirmedAndLearnedToast', {
            source: learnArtistAlias.sourceArtist,
            target: learnArtistAlias.targetArtist,
          }),
        );
      } else {
        onNotify(
          group.category === 'MAPPING_MISMATCH'
            ? t('library.audit.confirmedNoIssueToast')
            : t('library.audit.dismissedToast'),
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setDismissingGroupId(null);
    }
  };

  const handleRestoreAllDismissed = async () => {
    setRestoringDismissed(true);
    try {
      await api.restoreLibraryAuditDismissed();
      await runScan();
      onNotify(t('library.audit.restoredDismissedToast'));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setRestoringDismissed(false);
    }
  };

  const platformOptions: SelectOption[] = useMemo(() => {
    const opts: SelectOption[] = [{ value: '', label: t('common.allPlatforms') }];
    for (const p of filtersMeta?.platforms ?? []) {
      opts.push({
        value: p.platform,
        label: getPlatformLabel(p.platform, isEn),
        icon: <PlatformLogo platform={p.platform} className="size-3.5" />,
        badge: String(p.count),
      });
    }
    return opts;
  }, [filtersMeta, isEn, t]);

  const ruleOptions: SelectOption[] = useMemo(() => {
    const opts: SelectOption[] = [{ value: '', label: t('library.allRulesPlaylists') }];
    for (const r of filtersMeta?.rules ?? []) {
      opts.push({
        value: r.id,
        label: r.name,
        icon: <PlatformLogo platform={r.targetPlatform} className="size-3.5" />,
        badge: String(r.trackCount),
      });
    }
    return opts;
  }, [filtersMeta, t]);

  const liveAccountOptions: SelectOption[] = useMemo(
    () =>
      sortedAccounts.map((acc) => ({
        value: acc.id,
        label: acc.displayName,
        icon: <PlatformLogo platform={acc.platform} className="size-4" />,
      })),
    [sortedAccounts],
  );

  const livePlaylistOptions: SelectOption[] = useMemo(
    () =>
      sortedLivePlaylists.map((pl) => {
        const inRule = rulePlaylistIdsForLiveAcc.has(pl.id);
        const countStr = typeof pl.trackCount === 'number' ? String(pl.trackCount) : undefined;
        const badge = inRule
          ? countStr
            ? `${t('library.audit.inRuleBadge')} · ${countStr}`
            : t('library.audit.inRuleBadge')
          : countStr;
        return { value: pl.id, label: pl.name, badge };
      }),
    [sortedLivePlaylists, rulePlaylistIdsForLiveAcc, t],
  );

  const getCategoryMeta = (cat: LibraryAuditCategory) => {
    switch (cat) {
      case 'EXACT_DUPLICATE':
        return { label: t('library.audit.catExact'), tone: 'error' as const };
      case 'MAPPING_MISMATCH':
        return { label: t('library.audit.catMismatch'), tone: 'warning' as const };
      case 'SUSPECT_COVER_SPAM':
        return { label: t('library.audit.catSuspect'), tone: 'warning' as const };
      case 'SIMILAR_VARIANT':
        return { label: t('library.audit.catSimilar'), tone: 'info' as const };
    }
  };

  const selectedRemovableCount = useMemo(() => {
    let n = 0;
    for (const k of selectedKeys) {
      if (removableTrackMap.has(k)) n += 1;
    }
    return n;
  }, [selectedKeys, removableTrackMap]);

  return (
    <div className="space-y-4">
      {/* Scope & Filter Controls */}
      <Card padded className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <SegmentedControl
            value={scope}
            onChange={(next) => {
              setScope(next);
              setCategoryFilter('ALL');
              setSelectedKeys(new Set());
              if (next === 'live_playlist') {
                setAuditData(null);
              }
            }}
            options={[
              { value: 'library_cache', label: t('library.audit.scopeCache') },
              { value: 'live_playlist', label: t('library.audit.scopeLive') },
            ]}
          />

          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onOpenLocalDedup}>
              <HardDrive className="size-3.5" aria-hidden="true" />
              {t('library.audit.openLocalDedup')}
            </Button>
            {scope === 'live_playlist' ? (
              <Button
                variant="primary"
                size="sm"
                loading={loading}
                disabled={!liveAccountId || !livePlaylistId}
                onClick={() => void runScan({ overrideScope: 'live_playlist' })}
              >
                {!loading && <Sparkles className="size-3.5" aria-hidden="true" />}
                {t('library.audit.startLiveScan')}
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                loading={loading}
                onClick={() => void runScan({ overrideScope: 'library_cache' })}
              >
                {!loading && <RefreshCw className="size-3.5" aria-hidden="true" />}
                {t('library.audit.rescan')}
              </Button>
            )}
          </div>
        </div>

        {/* Scope-specific filter row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-center">
          {scope === 'library_cache' ? (
            <>
              <div className="lg:col-span-3">
                <Select
                  size="sm"
                  value={platformFilter}
                  options={platformOptions}
                  placeholder={t('common.allPlatforms')}
                  onValueChange={setPlatformFilter}
                />
              </div>
              <div className="lg:col-span-4">
                <Select
                  size="sm"
                  value={ruleFilter}
                  options={ruleOptions}
                  placeholder={t('library.allRulesPlaylists')}
                  onValueChange={setRuleFilter}
                />
              </div>
            </>
          ) : (
            <>
              <div className="lg:col-span-3">
                <Select
                  size="sm"
                  value={liveAccountId}
                  options={liveAccountOptions}
                  placeholder={t('library.audit.selectAccount')}
                  onValueChange={(val) => {
                    setLiveAccountId(val);
                    setLivePlaylistId('');
                    setAuditData(null);
                  }}
                />
              </div>
              <div className="lg:col-span-4">
                <Select
                  size="sm"
                  value={livePlaylistId}
                  disabled={loadingLivePlaylists || livePlaylists.length === 0}
                  options={
                    livePlaylists.length > 0
                      ? livePlaylistOptions
                      : [
                          {
                            value: '',
                            label: loadingLivePlaylists
                              ? t('library.audit.loadingPlaylists')
                              : t('library.audit.noPlaylists'),
                          },
                        ]
                  }
                  placeholder={t('library.audit.selectPlaylist')}
                  onValueChange={setLivePlaylistId}
                />
              </div>
            </>
          )}

          <div className="sm:col-span-2 lg:col-span-5 relative">
            <Search
              className="size-3.5 text-slate-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <Input
              size="sm"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t('library.audit.searchPlaceholder')}
              className="pl-8 pr-8"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                aria-label={t('library.clearSearch')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:text-zinc-500 dark:hover:text-zinc-300 cursor-pointer"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Category Filter Tabs + Batch Action Toolbar */}
        {auditData && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-slate-100 dark:border-zinc-800/80">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'ALL', label: t('library.audit.catAll'), count: auditData.counts.totalGroups },
                  {
                    id: 'EXACT_DUPLICATE',
                    label: t('library.audit.catExact'),
                    count: auditData.counts.exactDuplicate,
                  },
                  {
                    id: 'MAPPING_MISMATCH',
                    label: t('library.audit.catMismatch'),
                    count: auditData.counts.mappingMismatch,
                  },
                  {
                    id: 'SUSPECT_COVER_SPAM',
                    label: t('library.audit.catSuspect'),
                    count: auditData.counts.suspectCoverSpam,
                  },
                  {
                    id: 'SIMILAR_VARIANT',
                    label: t('library.audit.catSimilar'),
                    count: auditData.counts.similarVariant,
                  },
                ] as const
              ).map((tab) => {
                const active = categoryFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategoryFilter(tab.id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer border',
                      active
                        ? 'bg-slate-900 text-white border-slate-900 dark:bg-zinc-100 dark:text-zinc-900 dark:border-zinc-100'
                        : 'bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-300 border-slate-200 dark:border-zinc-700 hover:bg-slate-50 dark:hover:bg-zinc-800',
                    )}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={cn(
                        'font-mono text-[11px] tabular-nums',
                        active
                          ? 'text-slate-300 dark:text-zinc-600'
                          : 'text-slate-400 dark:text-zinc-500',
                      )}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {suggestedRemovableKeys.length > 0 && (
                <Button variant="secondary" size="xs" onClick={handleSelectAllSuggested}>
                  <Check className="size-3.5" aria-hidden="true" />
                  {t('library.audit.selectAllSuggested', { count: suggestedRemovableKeys.length })}
                </Button>
              )}
              {selectedRemovableCount > 0 && (
                <>
                  <Button variant="ghost" size="xs" onClick={handleClearSelection}>
                    {t('library.audit.clearSelection')}
                  </Button>
                  <Button
                    variant="danger"
                    size="xs"
                    onClick={() => setConfirmOpen(true)}
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    {t('library.audit.removeSelectedBtn', { count: selectedRemovableCount })}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}

        {auditData && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-500 dark:text-zinc-400 tabular-nums">
            <span>
              {t('library.audit.scannedStat', {
                tracks: auditData.scannedTrackCount,
                groups: auditData.counts.totalGroups,
                suggested: auditData.counts.suggestedRemoveCount,
              })}
            </span>
            {(auditData.dismissedCount ?? 0) > 0 && (
              <div className="inline-flex items-center gap-2">
                <span>
                  {t('library.audit.dismissedCountLabel', { count: auditData.dismissedCount ?? 0 })}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  loading={restoringDismissed}
                  onClick={() => void handleRestoreAllDismissed()}
                >
                  {t('library.audit.restoreDismissedBtn')}
                </Button>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Content Area */}
      {loading ? (
        <Card padded>
          <div className="py-12 flex flex-col items-center justify-center gap-2.5 text-slate-500 dark:text-zinc-400">
            <Loader2 className="size-6 animate-spin text-blue-500" />
            <span className="text-xs">{t('library.audit.loading')}</span>
          </div>
        </Card>
      ) : !auditData && scope === 'live_playlist' ? (
        <Card padded>
          <EmptyState
            icon={<Copy className="size-5" />}
            title={t('library.audit.emptyNeedPlaylistTitle')}
            description={t('library.audit.emptyNeedPlaylistDesc')}
            action={
              <Button
                variant="primary"
                size="sm"
                disabled={!liveAccountId || !livePlaylistId}
                onClick={() => void runScan({ overrideScope: 'live_playlist' })}
              >
                <Sparkles className="size-3.5" aria-hidden="true" />
                {t('library.audit.startLiveScan')}
              </Button>
            }
          />
        </Card>
      ) : visibleGroups.length === 0 ? (
        <Card padded>
          <EmptyState
            icon={<CheckCircle2 className="size-5 text-emerald-500" />}
            title={t('library.audit.emptyCleanTitle')}
            description={t('library.audit.emptyCleanDesc')}
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {visibleGroups.map((group) => {
            const catMeta = getCategoryMeta(group.category);
            return (
              <div
                key={group.id}
                className="rounded-xl border border-slate-200/90 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden"
              >
                {/* Group Header */}
                <div className="px-4 py-2.5 bg-slate-50/80 dark:bg-zinc-950/60 border-b border-slate-100 dark:border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Pill tone={catMeta.tone}>{catMeta.label}</Pill>
                    <PlatformLogo platform={group.platform} className="size-4 shrink-0" />
                    <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                      {group.title}
                    </span>
                    {group.playlistName && (
                      <span className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                        · {group.playlistName}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className="text-[11.5px] text-slate-500 dark:text-zinc-400">
                      {localizeAuditMessage(group.summary, isEn)}
                    </span>
                    <Button
                      variant="secondary"
                      size="xs"
                      loading={dismissingGroupId === group.id}
                      onClick={() => void handleDismissGroup(group)}
                    >
                      {dismissingGroupId !== group.id && (
                        <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      )}
                      {group.category === 'MAPPING_MISMATCH'
                        ? t('library.audit.confirmNoIssueBtn')
                        : t('library.audit.dismissGroupBtn')}
                    </Button>
                  </div>
                </div>

                {/* Group Tracks */}
                <div className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                  {group.tracks.map((tr) => {
                    const checked = selectedKeys.has(tr.key);
                    const cacheKey = `${tr.platform}:${tr.trackId}`;
                    const isThisPlaying = activePreviewKey === cacheKey && isPlaying;
                    const isThisLoading = previewLoadingKey === cacheKey;

                    return (
                      <div
                        key={tr.key}
                        className={cn(
                          'px-4 py-3 flex flex-col gap-2 transition-colors',
                          checked && 'bg-rose-50/40 dark:bg-rose-950/15',
                        )}
                      >
                        <div className="flex items-center gap-3">
                          {/* Selection checkbox */}
                          <button
                            type="button"
                            disabled={!tr.canRemove}
                            onClick={() => toggleSelectKey(tr.key)}
                            title={
                              tr.canRemove
                                ? undefined
                                : t('library.audit.readOnlyCannotRemove')
                            }
                            aria-label={tr.title}
                            className={cn(
                              'size-4.5 rounded border grid place-items-center shrink-0 transition-colors',
                              !tr.canRemove
                                ? 'border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-800/50 cursor-not-allowed opacity-50'
                                : checked
                                  ? 'border-rose-500 bg-rose-500 text-white cursor-pointer'
                                  : 'border-slate-300 dark:border-zinc-600 bg-white dark:bg-zinc-900 hover:border-slate-400 cursor-pointer',
                            )}
                          >
                            {checked && <Check className="size-3 stroke-[2.5]" />}
                          </button>

                          {/* Cover + Play Preview */}
                          <button
                            type="button"
                            onClick={() => onPlayPreview(auditTrackToLibraryDto(tr))}
                            className="relative size-10 rounded-lg overflow-hidden bg-slate-100 dark:bg-zinc-800 shrink-0 group cursor-pointer"
                            title={t('library.play')}
                          >
                            {tr.coverUrl ? (
                              <img
                                src={tr.coverUrl}
                                alt=""
                                referrerPolicy="no-referrer"
                                loading="lazy"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full grid place-items-center text-slate-400 dark:text-zinc-500">
                                <Music2 className="size-4" />
                              </div>
                            )}
                            <span
                              className={cn(
                                'absolute inset-0 bg-black/45 text-white grid place-items-center transition-opacity',
                                isThisPlaying || isThisLoading
                                  ? 'opacity-100'
                                  : 'opacity-0 group-hover:opacity-100',
                              )}
                            >
                              {isThisLoading ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : isThisPlaying ? (
                                <Pause className="size-3.5 fill-current" />
                              ) : (
                                <Play className="size-3.5 fill-current ml-0.5" />
                              )}
                            </span>
                          </button>

                          {/* Main Track Info */}
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[13px] font-medium text-slate-900 dark:text-zinc-100 truncate">
                                {tr.title}
                              </span>
                              {tr.versionType && tr.versionType !== 'UNKNOWN' && (
                                <VersionBadge version={tr.versionType} />
                              )}
                              {tr.recommendedAction === 'KEEP' && (
                                <Pill tone="success">{t('library.audit.actionKeep')}</Pill>
                              )}
                              {tr.recommendedAction === 'REMOVE' && (
                                <Pill tone="error">{t('library.audit.actionRemove')}</Pill>
                              )}
                              {tr.recommendedAction === 'REVIEW' && (
                                <Pill tone="info">{t('library.audit.actionReview')}</Pill>
                              )}
                            </div>

                            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400 flex-wrap">
                              <span className="truncate">{tr.artists.join(' / ')}</span>
                              {tr.album && <span className="truncate">· {tr.album}</span>}
                              {tr.durationMs ? (
                                <span className="font-mono text-[11px] tabular-nums shrink-0">
                                  · {formatDuration(tr.durationMs)}
                                </span>
                              ) : null}
                              {tr.isrc && (
                                <span className="font-mono text-[10.5px] text-slate-400 dark:text-zinc-500">
                                  · {tr.isrc}
                                </span>
                              )}
                            </div>

                            {tr.flags.length > 0 && (
                              <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                                {tr.flags.map((flag, i) => (
                                  <span
                                    key={i}
                                    className="inline-flex items-center gap-1 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 px-1.5 py-0.5 text-[11px] text-amber-800 dark:text-amber-200"
                                  >
                                    <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                                    {localizeAuditMessage(flag, isEn)}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* Quick Links */}
                          <div className="shrink-0">
                            <TrackOpenLinks
                              compact
                              track={{
                                platform: tr.platform,
                                trackId: tr.trackId,
                                title: tr.title,
                                artists: tr.artists,
                                externalUrl: tr.externalUrl,
                              }}
                            />
                          </div>
                        </div>

                        {/* Paired Source Track Comparison Strip (for Mapping Mismatch) */}
                        {tr.pairedSource && (
                          <div className="ml-7 rounded-lg bg-slate-50 dark:bg-zinc-950/70 border border-slate-200/70 dark:border-zinc-800 px-3 py-1.5 flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-300 flex-wrap">
                            <PlatformLogo
                              platform={tr.pairedSource.platform}
                              className="size-3.5 shrink-0"
                            />
                            <span className="text-slate-400 dark:text-zinc-500">
                              {t('library.audit.pairedSourcePrefix')}
                            </span>
                            <span className="font-medium text-slate-800 dark:text-zinc-100">
                              {tr.pairedSource.title}
                            </span>
                            <span>- {tr.pairedSource.artists.join(' / ')}</span>
                            {tr.pairedSource.durationMs ? (
                              <span className="font-mono text-[11px] text-slate-400 dark:text-zinc-500 tabular-nums">
                                ({formatDuration(tr.pairedSource.durationMs)})
                              </span>
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Removal Confirmation Modal */}
      <Modal
        open={confirmOpen}
        onClose={() => !removing && setConfirmOpen(false)}
        title={t('library.audit.confirmRemoveTitle')}
        description={t('library.audit.confirmRemoveDesc', { count: selectedRemovableCount })}
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 dark:bg-zinc-950/70 border border-slate-200/80 dark:border-zinc-800 px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-800 dark:text-zinc-200">
                {t('library.audit.resetMappingsLabel')}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-zinc-400">
                {t('library.audit.resetMappingsDesc')}
              </div>
            </div>
            <Switch
              checked={resetMappings}
              onChange={setResetMappings}
              ariaLabel={t('library.audit.resetMappingsLabel')}
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={removing}
              onClick={() => setConfirmOpen(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              size="sm"
              loading={removing}
              onClick={() => void handleConfirmRemove()}
            >
              {!removing && <Trash2 className="size-3.5" aria-hidden="true" />}
              {t('library.audit.confirmRemoveBtn')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
