import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  GitCompareArrows,
  HardDrive,
  ListMusic,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  LocalMusicFolderDto,
  LocalMusicFolderTracksResponseDto,
  LocalFolderOrganizeHandoff,
  MatchPlaylistToLocalFolderResultDto,
  ParsedTransferTrack,
  PlatformAccountDto,
  PlaylistSummary,
} from '@tunesync/shared';
import { api } from '../api';
import { formatSizeBytes } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { LocalFolderBrowserModal } from './LocalFolderBrowserModal';
import { LocalFolderDedupView } from './LocalFolderDedupView';
import { LocalFolderOrganizeView } from './LocalFolderOrganizeView';
import { LocalFileOperationHistoryView } from './LocalFileOperationHistoryView';
import { formatDuration, getPlatformLabel } from './Badges';
import {
  AlertBanner,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  FormField,
  Input,
  Modal,
  Pill,
  Select,
  Switch,
  type SelectOption,
} from './ui';

interface LocalMusicFolderPanelProps {
  accounts: PlatformAccountDto[];
  canBrowseLocalFiles: boolean;
  onNotify: (msg: string, isError?: boolean) => void;
  onImportFolderTracks: (folderName: string, tracks: ParsedTransferTrack[]) => void;
}

export type LocalMusicFolderView = 'manage' | 'dedup' | 'organize' | 'history';

export function parseLocalMusicFolderView(value: string | null): LocalMusicFolderView | null {
  return value === 'manage' || value === 'dedup' || value === 'organize' || value === 'history'
    ? value
    : null;
}

function localViewFromLocation(): LocalMusicFolderView {
  return parseLocalMusicFolderView(new URLSearchParams(window.location.search).get('localView')) ?? 'manage';
}

function downloadTextFile(fileName: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LocalMusicFolderPanel({
  accounts,
  canBrowseLocalFiles,
  onNotify,
  onImportFolderTracks,
}: LocalMusicFolderPanelProps) {
  const { t, isEn } = useI18n();
  const [folders, setFolders] = useState<LocalMusicFolderDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [quarantineDirInput, setQuarantineDirInput] = useState('');
  const [savingQuarantineDir, setSavingQuarantineDir] = useState(false);
  const [priorityUpdating, setPriorityUpdating] = useState(false);
  const [truncatedScanLimits, setTruncatedScanLimits] = useState<Record<string, number>>({});
  const [organizeHandoff, setOrganizeHandoff] = useState<LocalFolderOrganizeHandoff | null>(null);
  const [activeView, setActiveView] = useState<LocalMusicFolderView>(localViewFromLocation);

  // Add folder modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [folderPathInput, setFolderPathInput] = useState('');
  const [folderNameInput, setFolderNameInput] = useState('');
  const [adding, setAdding] = useState(false);

  // Browse tracks modal
  const [browseFolder, setBrowseFolder] = useState<LocalMusicFolderDto | null>(null);
  const [browseFilesFolder, setBrowseFilesFolder] = useState<LocalMusicFolderDto | null>(null);
  const [browseQuery, setBrowseQuery] = useState('');
  const [browseLosslessOnly, setBrowseLosslessOnly] = useState(false);
  const [browsePage, setBrowsePage] = useState(1);
  const [browseData, setBrowseData] = useState<LocalMusicFolderTracksResponseDto | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);

  useEffect(() => {
    if (!canBrowseLocalFiles) setBrowseFilesFolder(null);
  }, [canBrowseLocalFiles]);

  // Match streaming playlist modal
  const [matchFolder, setMatchFolder] = useState<LocalMusicFolderDto | null>(null);
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [sourcePlaylists, setSourcePlaylists] = useState<PlaylistSummary[]>([]);
  const [loadingSourcePlaylists, setLoadingSourcePlaylists] = useState(false);
  const [sourcePlaylistId, setSourcePlaylistId] = useState('');
  const [pathMode, setPathMode] = useState<'absolute' | 'relative'>('absolute');
  const [matching, setMatching] = useState(false);
  const [matchResult, setMatchResult] = useState<MatchPlaylistToLocalFolderResultDto | null>(null);

  const loadFolders = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.getLocalFolders();
      setFolders(list);
      return true;
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
      return false;
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  const loadFolderSettings = useCallback(async () => {
    try {
      const settings = await api.getLocalFolderSettings();
      setQuarantineDirInput(settings.quarantineDir ?? '');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);

  useEffect(() => {
    void loadFolderSettings();
  }, [loadFolderSettings]);

  useEffect(() => {
    const onPopState = () => {
      setOrganizeHandoff(null);
      setActiveView(localViewFromLocation());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!browseFolder) return;
    let cancelled = false;
    setBrowseLoading(true);
    api
      .getLocalFolderTracks(browseFolder.id, {
        q: browseQuery,
        losslessOnly: browseLosslessOnly,
        page: browsePage,
        pageSize: 50,
      })
      .then((res) => {
        if (!cancelled) setBrowseData(res);
      })
      .catch((err) => {
        if (!cancelled) onNotify(err instanceof Error ? err.message : String(err), true);
      })
      .finally(() => {
        if (!cancelled) setBrowseLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [browseFolder, browseQuery, browseLosslessOnly, browsePage, onNotify]);

  useEffect(() => {
    if (!matchFolder || !sourceAccountId) {
      setSourcePlaylists([]);
      return;
    }
    let cancelled = false;
    setLoadingSourcePlaylists(true);
    api
      .getPlaylists(sourceAccountId)
      .then((list) => {
        if (!cancelled) {
          setSourcePlaylists(list);
          setSourcePlaylistId((prev) =>
            list.some((p) => p.id === prev) ? prev : (list[0]?.id ?? ''),
          );
        }
      })
      .catch(() => {
        if (!cancelled) setSourcePlaylists([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingSourcePlaylists(false);
      });
    return () => {
      cancelled = true;
    };
  }, [matchFolder, sourceAccountId]);

  const handleAddFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderPathInput.trim()) return;
    setAdding(true);
    try {
      const res = await api.addLocalFolder({
        folderPath: folderPathInput.trim(),
        name: folderNameInput.trim() || undefined,
        scanImmediately: true,
      });
      await loadFolders();
      const scanResult = res.scanResult;
      if (scanResult?.truncated) {
        setTruncatedScanLimits((current) => ({ ...current, [res.folder.id]: scanResult.maxScanFiles }));
      }
      setAddModalOpen(false);
      setFolderPathInput('');
      setFolderNameInput('');
      onNotify(
        t('localFolders.addedMsg', {
          name: res.folder.name,
          tracks: res.folder.trackCount,
          lossless: res.folder.losslessCount,
        }),
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setAdding(false);
    }
  };

  const handleScan = async (folder: LocalMusicFolderDto) => {
    setScanningId(folder.id);
    try {
      const res = await api.scanLocalFolder(folder.id);
      await loadFolders();
      setTruncatedScanLimits((current) => {
        const next = { ...current };
        if (res.truncated) next[folder.id] = res.maxScanFiles;
        else delete next[folder.id];
        return next;
      });
      onNotify(
        t('localFolders.scannedMsg', {
          total: res.folder.trackCount,
          updated: res.addedOrUpdated,
          skipped: res.skippedUnchanged,
          ms: res.durationMs,
        }),
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setScanningId(null);
    }
  };

  const handleDelete = async (folder: LocalMusicFolderDto) => {
    if (!confirm(t('localFolders.removeConfirm', { name: folder.name }))) return;
    try {
      await api.deleteLocalFolder(folder.id);
      setTruncatedScanLimits((current) => {
        const next = { ...current };
        delete next[folder.id];
        return next;
      });
      await loadFolders();
      onNotify(t('localFolders.removedMsg', { name: folder.name }));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleSaveQuarantineDir = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quarantineDirInput.trim()) return;
    setSavingQuarantineDir(true);
    try {
      const settings = await api.updateLocalFolderSettings(quarantineDirInput.trim());
      setQuarantineDirInput(settings.quarantineDir ?? '');
      onNotify(t('localFolders.quarantineSaved'));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSavingQuarantineDir(false);
    }
  };

  const handleMovePriority = async (folderIndex: number, direction: -1 | 1) => {
    const targetIndex = folderIndex + direction;
    if (targetIndex < 0 || targetIndex >= folders.length || priorityUpdating) return;
    const folderIds = folders.map((folder) => folder.id);
    const currentId = folderIds[folderIndex];
    const targetId = folderIds[targetIndex];
    if (currentId === undefined || targetId === undefined) return;
    folderIds[folderIndex] = targetId;
    folderIds[targetIndex] = currentId;
    setPriorityUpdating(true);
    try {
      setFolders(await api.reorderLocalFolders(folderIds));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setPriorityUpdating(false);
    }
  };
  const handleViewChange = (
    nextView: LocalMusicFolderView,
    handoff?: LocalFolderOrganizeHandoff,
  ) => {
    setOrganizeHandoff(handoff ?? null);
    setActiveView(nextView);
    const url = new URL(window.location.href);
    url.searchParams.set('transferTab', 'local_folders');
    if (nextView === 'manage') url.searchParams.delete('localView');
    else url.searchParams.set('localView', nextView);
    window.history.pushState({}, '', `${url.pathname}${url.search}${url.hash}`);
  };
  const handleReleaseOrganizeHandoff = async (
    handoff: LocalFolderOrganizeHandoff,
    isCurrent: () => boolean,
  ) => {
    const refreshed = await loadFolders();
    if (!refreshed || !isCurrent()) return;
    setBrowseFilesFolder(null);
    handleViewChange('organize', handoff);
  };
  const handleImportToStreaming = async (folder: LocalMusicFolderDto) => {
    try {
      const res = await api.getLocalFolderTransferTracks(folder.id);
      if (res.tracks.length === 0) {
        onNotify(t('localFolders.emptyDesc'), true);
        return;
      }
      onImportFolderTracks(res.folderName, res.tracks);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    }
  };

  const openMatchModal = (folder: LocalMusicFolderDto) => {
    setMatchFolder(folder);
    setSourceAccountId(accounts[0]?.id ?? '');
    setSourcePlaylistId('');
    setMatchResult(null);
  };

  const handleRunMatch = async () => {
    if (!matchFolder || !sourceAccountId || !sourcePlaylistId) return;
    const chosen = sourcePlaylists.find((p) => p.id === sourcePlaylistId);
    setMatching(true);
    try {
      const res = await api.matchPlaylistToLocalFolder(matchFolder.id, {
        accountId: sourceAccountId,
        playlistId: sourcePlaylistId,
        playlistName: chosen?.name,
        pathMode,
      });
      setMatchResult(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setMatching(false);
    }
  };

  const accountOptions: SelectOption[] = useMemo(
    () =>
      accounts.map((a) => ({
        value: a.id,
        label: `${a.displayName} (${getPlatformLabel(a.platform, isEn)})`,
      })),
    [accounts, isEn],
  );

  const playlistOptions: SelectOption[] = useMemo(
    () =>
      sourcePlaylists.map((p) => ({
        value: p.id,
        label: p.trackCount !== undefined ? `${p.name} (${p.trackCount})` : p.name,
      })),
    [sourcePlaylists],
  );

  const pathModeOptions: SelectOption[] = [
    { value: 'absolute', label: t('localFolders.pathAbsolute') },
    { value: 'relative', label: t('localFolders.pathRelative') },
  ];

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          className="flex-col items-stretch sm:flex-row sm:items-center"
          icon={<HardDrive className="size-4 text-blue-600 dark:text-blue-400" />}
          title={t('localFolders.title')}
          description={t('localFolders.desc')}
          action={
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => void loadFolders()} loading={loading}>
                {!loading && <RefreshCw className="size-3.5" />}
                {t('common.refresh')}
              </Button>
              <Button variant="primary" size="sm" onClick={() => setAddModalOpen(true)}>
                <FolderPlus className="size-3.5" />
                {t('localFolders.addBtn')}
              </Button>
            </div>
          }
        />
        <CardBody>
          <div className="mb-4 grid grid-cols-2 gap-1 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/60 p-1 sm:grid-cols-4" role="tablist" aria-label={t('localFolders.viewsLabel')}>
            {([
              { id: 'manage', label: t('localFolders.viewManage') },
              { id: 'dedup', label: t('localFolders.viewDedup') },
              { id: 'organize', label: t('localFolders.viewOrganize') },
              { id: 'history', label: t('localFolders.viewHistory') },
            ] as const).map((view) => (
                <button
                  key={view.id}
                  type="button"
                  role="tab"
                  aria-selected={view.id === activeView}
                  onClick={() => handleViewChange(view.id)}
                  className={`min-w-0 break-words rounded-lg px-3 py-2 text-xs font-medium ${view.id === activeView ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-sm' : 'text-slate-600 dark:text-zinc-400 hover:bg-white/70 dark:hover:bg-zinc-800/60'}`}
                >
                  {view.label}
                </button>
              ))}
          </div>
          {activeView === 'dedup' && organizeHandoff && (
            <Button
              variant="secondary"
              size="sm"
              className="mb-4"
              onClick={() => handleViewChange('organize', organizeHandoff)}
            >
              {t('localFolders.dedup.continueOrganizingKeepers')}
            </Button>
          )}

          {activeView === 'dedup' ? (
            <LocalFolderDedupView
              folders={folders}
              onNotify={onNotify}
              onQuarantined={(handoff) => {
                void loadFolders();
                setOrganizeHandoff(handoff);
              }}
            />
          ) : activeView === 'history' ? (
            <LocalFileOperationHistoryView onNotify={onNotify} onFoldersChanged={() => void loadFolders()} />
          ) : activeView === 'organize' ? (
            <LocalFolderOrganizeView
              folders={folders}
              handoff={organizeHandoff}
              onNotify={onNotify}
              onFoldersChanged={() => void loadFolders()}
              onHandoffConsumed={() => setOrganizeHandoff(null)}
            />
          ) : (
            <>
          <form onSubmit={handleSaveQuarantineDir} className="mb-4 flex flex-col gap-3 rounded-xl border border-slate-200 dark:border-zinc-800 p-4 sm:flex-row sm:items-end">
            <FormField label={t('localFolders.quarantineDirLabel')} className="flex-1">
              <Input
                mono
                value={quarantineDirInput}
                onChange={(e) => setQuarantineDirInput(e.target.value)}
                placeholder={t('localFolders.quarantineDirPh')}
                required
              />
            </FormField>
            <Button type="submit" variant="secondary" loading={savingQuarantineDir} disabled={!quarantineDirInput.trim()}>
              {t('localFolders.saveQuarantineDir')}
            </Button>
            <p className="text-xs text-slate-500 dark:text-zinc-400 sm:max-w-sm">{t('localFolders.quarantineDirDesc')}</p>
          </form>

          {Object.entries(truncatedScanLimits).map(([folderId, maxScanFiles]) => {
            const folder = folders.find((entry) => entry.id === folderId);
            if (!folder) return null;
            return (
              <AlertBanner
                key={folderId}
                tone="warning"
                className="mb-3"
                title={t('localFolders.truncatedWarningTitle', { name: folder.name })}
                description={t('localFolders.truncatedWarningDesc', { max: maxScanFiles })}
              />
            );
          })}

          {!loading && folders.length === 0 ? (
            <EmptyState
              icon={<FolderOpen className="size-5" />}
              title={t('localFolders.emptyTitle')}
              description={t('localFolders.emptyDesc')}
              action={
                <Button variant="primary" size="sm" onClick={() => setAddModalOpen(true)}>
                  <FolderPlus className="size-3.5" />
                  {t('localFolders.addBtn')}
                </Button>
              }
            />
          ) : (
            <div className="space-y-3">
              {folders.map((folder, folderIndex) => {
                const isScanning = scanningId === folder.id;
                return (
                  <div
                    key={folder.id}
                    className="rounded-xl border border-slate-200 dark:border-zinc-800 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[14.5px] text-slate-900 dark:text-zinc-100">
                          {folder.name}
                        </span>
                        <Pill tone="neutral" mono>
                          {t('localFolders.priorityBadge', { order: folder.priorityOrder + 1 })}
                        </Pill>
                        <Pill tone="info" mono>
                          {t('localFolders.statsBadge', {
                            tracks: folder.trackCount,
                            lossless: folder.losslessCount,
                          })}
                        </Pill>
                        <Pill tone="neutral" mono>
                          {formatSizeBytes(folder.totalSizeBytes)}
                        </Pill>
                      </div>
                      <div className="text-[12px] font-mono text-slate-500 dark:text-zinc-400 truncate">
                        {folder.folderPath}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={priorityUpdating || folderIndex === 0}
                        aria-label={t('localFolders.moveUp')}
                        title={t('localFolders.moveUp')}
                        onClick={() => void handleMovePriority(folderIndex, -1)}
                      >
                        <ArrowUp className="size-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={priorityUpdating || folderIndex === folders.length - 1}
                        aria-label={t('localFolders.moveDown')}
                        title={t('localFolders.moveDown')}
                        onClick={() => void handleMovePriority(folderIndex, 1)}
                      >
                        <ArrowDown className="size-3.5" />
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={isScanning}
                        onClick={() => void handleScan(folder)}
                      >
                        {!isScanning && <RefreshCw className="size-3.5" />}
                        {t('localFolders.scanNow')}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setBrowseFolder(folder);
                          setBrowseQuery('');
                          setBrowseLosslessOnly(false);
                          setBrowsePage(1);
                        }}
                      >
                        <ListMusic className="size-3.5" />
                        {t('localFolders.browseTracks')}
                      </Button>
                        {canBrowseLocalFiles && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setBrowseFilesFolder(folder)}
                          >
                            <FolderOpen className="size-3.5" />
                            {t('localFolders.browseFiles')}
                          </Button>
                        )}
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={accounts.length === 0 || folder.trackCount === 0}
                        onClick={() => openMatchModal(folder)}
                      >
                        <GitCompareArrows className="size-3.5" />
                        {t('localFolders.matchPlaylist')}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={folder.trackCount === 0}
                        onClick={() => void handleImportToStreaming(folder)}
                      >
                        <Upload className="size-3.5" />
                        {t('localFolders.importToStreaming')}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => void handleDelete(folder)}>
                        <Trash2 className="size-3.5 text-rose-500" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
            </>
          )}
        </CardBody>
      </Card>

      {/* Add Local Folder Modal */}
      <Modal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        title={t('localFolders.addModalTitle')}
        size="md"
      >
        <form onSubmit={handleAddFolder} className="space-y-4">
          <FormField label={t('localFolders.folderPathLabel')}>
            <Input
              mono
              value={folderPathInput}
              onChange={(e) => setFolderPathInput(e.target.value)}
              placeholder={t('localFolders.folderPathPh')}
              required
            />
          </FormField>
          <FormField label={t('localFolders.folderNameLabel')}>
            <Input
              value={folderNameInput}
              onChange={(e) => setFolderNameInput(e.target.value)}
              placeholder={t('localFolders.folderNamePh')}
            />
          </FormField>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-zinc-800">
            <Button type="button" variant="secondary" onClick={() => setAddModalOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" loading={adding}>
              <CheckCircle2 className="size-3.5" />
              {t('localFolders.addBtn')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Browse Indexed Tracks Modal */}
      <Modal
        open={Boolean(browseFolder)}
        onClose={() => setBrowseFolder(null)}
        title={
          browseFolder
            ? `${t('localFolders.tracksModalTitle')} · ${browseFolder.name}`
            : t('localFolders.tracksModalTitle')
        }
        size="xl"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-[200px] relative">
              <Search className="size-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={browseQuery}
                onChange={(e) => {
                  setBrowseQuery(e.target.value);
                  setBrowsePage(1);
                }}
                placeholder={t('localFolders.searchTracksPh')}
                className="pl-8"
              />
            </div>
            <label className="inline-flex items-center gap-2 text-[12.5px] text-slate-700 dark:text-zinc-300 cursor-pointer">
              <Switch
                checked={browseLosslessOnly}
                onChange={(v) => {
                  setBrowseLosslessOnly(v);
                  setBrowsePage(1);
                }}
              />
              {t('localFolders.losslessOnly')}
            </label>
          </div>

          <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800 text-[12.5px] border border-slate-200 dark:border-zinc-800 rounded-xl px-3">
            {browseLoading && !browseData ? (
              <div className="py-8 text-center text-slate-400">...</div>
            ) : (browseData?.tracks ?? []).length === 0 ? (
              <div className="py-8 text-center text-slate-400">0</div>
            ) : (
              (browseData?.tracks ?? []).map((tr) => (
                <div key={tr.id} className="py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-slate-900 dark:text-zinc-100 truncate">
                      {tr.title}
                    </div>
                    <div className="text-[11.5px] text-slate-500 dark:text-zinc-400 truncate">
                      {tr.artists.join(' / ')}
                      {tr.album ? ` · ${tr.album}` : ''}
                      {tr.year ? ` (${tr.year})` : ''}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 dark:text-zinc-500 truncate">
                      {tr.relativePath}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Pill tone={tr.lossless ? 'success' : 'neutral'} mono>
                      {tr.format}
                      {tr.bitDepth && tr.sampleRateHz
                        ? ` ${tr.bitDepth}b/${Math.round(tr.sampleRateHz / 1000)}k`
                        : ''}
                    </Pill>
                    {tr.durationMs && (
                      <span className="font-mono text-[11.5px] text-slate-400">
                        {formatDuration(tr.durationMs)}
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </Modal>

      {canBrowseLocalFiles && browseFilesFolder && (
        <LocalFolderBrowserModal
          folder={browseFilesFolder}
          onClose={() => setBrowseFilesFolder(null)}
          onOrganizeSelection={handleReleaseOrganizeHandoff}
        />
      )}

      {/* Match Streaming Playlist <-> Local Folder Modal */}
      <Modal
        open={Boolean(matchFolder)}
        onClose={() => setMatchFolder(null)}
        title={
          matchFolder
            ? `${t('localFolders.matchModalTitle')} · ${matchFolder.name}`
            : t('localFolders.matchModalTitle')
        }
        size="xl"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <FormField label={t('localFolders.sourceAccount')}>
              <Select
                value={sourceAccountId}
                options={accountOptions}
                onChange={(e) => setSourceAccountId(e.target.value)}
              />
            </FormField>
            <FormField label={t('localFolders.sourcePlaylist')}>
              <Select
                value={sourcePlaylistId}
                options={playlistOptions}
                disabled={loadingSourcePlaylists}
                onChange={(e) => setSourcePlaylistId(e.target.value)}
              />
            </FormField>
            <FormField label={t('localFolders.pathMode')}>
              <Select
                value={pathMode}
                options={pathModeOptions}
                onChange={(e) => setPathMode(e.target.value as 'absolute' | 'relative')}
              />
            </FormField>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="primary"
              size="sm"
              loading={matching}
              disabled={!sourceAccountId || !sourcePlaylistId}
              onClick={() => void handleRunMatch()}
            >
              {!matching && <GitCompareArrows className="size-3.5" />}
              {t('localFolders.runMatchBtn')}
            </Button>

            {matchResult && (
              <div className="flex flex-wrap items-center gap-2">
                {matchResult.matchedCount > 0 && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() =>
                      downloadTextFile(
                        matchResult.m3u8FileName,
                        matchResult.m3u8Content,
                        'audio/x-mpegurl; charset=utf-8',
                      )
                    }
                  >
                    <Download className="size-3.5" />
                    {t('localFolders.exportM3u8Btn')}
                  </Button>
                )}
                {matchResult.missingCount > 0 && (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        downloadTextFile(
                          `${matchResult.sourcePlaylistName}-wishlist.md`,
                          matchResult.wishlistMarkdown,
                          'text/markdown; charset=utf-8',
                        )
                      }
                    >
                      <Download className="size-3.5" />
                      {t('localFolders.exportWishlistMdBtn')}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        downloadTextFile(
                          `${matchResult.sourcePlaylistName}-wishlist.csv`,
                          matchResult.wishlistCsv,
                          'text/csv; charset=utf-8',
                        )
                      }
                    >
                      <Download className="size-3.5" />
                      {t('localFolders.exportWishlistCsvBtn')}
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>

          {matchResult && (
            <div className="space-y-3">
              <AlertBanner
                tone={matchResult.matchRate >= 80 ? 'success' : 'info'}
                title={matchResult.sourcePlaylistName}
                description={t('localFolders.matchSummary', {
                  matched: matchResult.matchedCount,
                  total: matchResult.totalTracks,
                  rate: matchResult.matchRate,
                  missing: matchResult.missingCount,
                })}
              />

              <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800 text-[12.5px] border border-slate-200 dark:border-zinc-800 rounded-xl px-3">
                {matchResult.items.map((item) => (
                  <div
                    key={item.index}
                    className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-slate-900 dark:text-zinc-100 truncate">
                        {item.sourceTrack.title}
                      </div>
                      <div className="text-[11.5px] text-slate-500 dark:text-zinc-400 truncate">
                        {item.sourceTrack.artists.join(' / ')}
                      </div>
                      {item.localTrack && (
                        <div className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400 truncate">
                          {item.localTrack.relativePath}
                        </div>
                      )}
                      {!item.matched && item.purchaseLinks && (
                        <div className="flex flex-wrap items-center gap-2 pt-1 text-[11.5px]">
                          <span className="text-slate-400">{t('localFolders.storeLinks')}</span>
                          <a
                            href={item.purchaseLinks.bandcamp}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            Bandcamp <ExternalLink className="size-2.5" />
                          </a>
                          <a
                            href={item.purchaseLinks.qobuzStore}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            Qobuz <ExternalLink className="size-2.5" />
                          </a>
                          <a
                            href={item.purchaseLinks.discogs}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            Discogs <ExternalLink className="size-2.5" />
                          </a>
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {item.matched && item.localTrack ? (
                        <Pill tone="success" mono>
                          {t('localFolders.matchedBadge')} · {item.localTrack.format}
                        </Pill>
                      ) : (
                        <Pill tone="warning">{t('localFolders.missingBadge')}</Pill>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
