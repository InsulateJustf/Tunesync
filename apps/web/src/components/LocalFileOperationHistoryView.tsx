import { useEffect, useRef, useState } from 'react';
import { History, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import type {
  LocalFileOperationBatchDto,
  LocalFileOperationBatchStatus,
  LocalFileOperationDetailDto,
  LocalFileOperationItemDto,
  LocalFileOperationItemStatus,
  LocalFileOperationTransferMode,
  LocalFileOperationMutationDto,
  LocalFileOperationSidecarStatus,
} from '@tunesync/shared';
import { api } from '../api';
import { localizeAlertMessage, useI18n, type TranslationKey } from '../lib/i18n';
import { AlertBanner, Button, Modal, Pill } from './ui';

interface LocalFileOperationHistoryViewProps {
  onNotify: (message: string, isError?: boolean) => void;
  onFoldersChanged: () => void;
}

type PendingPurge = { batchId: string; itemId?: string };

const BATCH_STATUS_KEYS: Record<LocalFileOperationBatchStatus, TranslationKey> = {
  RUNNING: 'localFolders.history.statusRunning',
  COMPLETED: 'localFolders.history.statusCompleted',
  PARTIAL: 'localFolders.history.statusPartial',
  INTERRUPTED: 'localFolders.history.statusInterrupted',
  FAILED: 'localFolders.history.statusFailed',
};

const ITEM_STATUS_KEYS: Record<LocalFileOperationItemStatus, TranslationKey> = {
  PENDING: 'localFolders.history.itemStatusPending',
  MOVED: 'localFolders.history.itemStatusMoved',
  SKIPPED: 'localFolders.history.itemStatusSkipped',
  FAILED: 'localFolders.history.itemStatusFailed',
  RESTORED: 'localFolders.history.itemStatusRestored',
  PURGED: 'localFolders.history.itemStatusPurged',
};

const BATCH_KIND_KEYS: Record<LocalFileOperationBatchDto['kind'], TranslationKey> = {
  DEDUP_QUARANTINE: 'localFolders.history.kindQuarantine',
  ORGANIZE_RENAME: 'localFolders.history.kindOrganize',
};

const TRANSFER_MODE_KEYS: Record<LocalFileOperationTransferMode, TranslationKey> = {
  MOVE: 'localFolders.history.transferMove',
  COPY: 'localFolders.history.transferCopy',
  HARDLINK: 'localFolders.history.transferHardlink',
};

const TRANSFER_RESULT_KEYS: Record<LocalFileOperationTransferMode, TranslationKey> = {
  MOVE: 'localFolders.history.resultMove',
  COPY: 'localFolders.history.resultCopy',
  HARDLINK: 'localFolders.history.resultHardlink',
};

const SIDECAR_STATUS_KEYS: Record<LocalFileOperationSidecarStatus, TranslationKey> = {
  PENDING: 'localFolders.history.sidecarStatusPending',
  MOVED: 'localFolders.history.sidecarStatusMoved',
  FAILED: 'localFolders.history.sidecarStatusFailed',
  RESTORED: 'localFolders.history.sidecarStatusRestored',
  PURGED: 'localFolders.history.sidecarStatusPurged',
  SKIPPED: 'localFolders.history.sidecarStatusSkipped',
};

function formatDate(value: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(value);
}

function hasPendingSidecars(item: LocalFileOperationItemDto): boolean {
  return item.sidecars.some((sidecar) => sidecar.status === 'MOVED');
}

function itemStatusKey(
  status: LocalFileOperationItemStatus,
  batch: LocalFileOperationBatchDto,
): TranslationKey {
  if (status === 'MOVED' && batch.kind === 'ORGANIZE_RENAME') {
    if (batch.transferMode === 'COPY') return 'localFolders.history.itemStatusCopied';
    if (batch.transferMode === 'HARDLINK') return 'localFolders.history.itemStatusHardlinked';
  }
  return ITEM_STATUS_KEYS[status];
}

function sidecarStatusKey(
  status: LocalFileOperationSidecarStatus,
  transferMode: LocalFileOperationTransferMode,
): TranslationKey {
  if (status === 'MOVED') {
    if (transferMode === 'COPY') return 'localFolders.history.sidecarStatusCopied';
    if (transferMode === 'HARDLINK') return 'localFolders.history.sidecarStatusHardlinked';
  }
  return SIDECAR_STATUS_KEYS[status];
}

function canPurge(item: LocalFileOperationItemDto): boolean {
  return item.status === 'MOVED' || (
    (item.status === 'RESTORED' || item.status === 'SKIPPED' || item.status === 'FAILED' || item.status === 'PURGED') && hasPendingSidecars(item)
  );
}

export function LocalFileOperationHistoryView({ onNotify, onFoldersChanged }: LocalFileOperationHistoryViewProps) {
  const { t, isEn } = useI18n();
  const [batches, setBatches] = useState<LocalFileOperationBatchDto[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [detail, setDetail] = useState<LocalFileOperationDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pendingPurge, setPendingPurge] = useState<PendingPurge | null>(null);
  const requestGeneration = useRef(0);
  const selectedBatchIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  const loadBatches = async (preferredId?: string | null) => {
    const generation = ++requestGeneration.current;
    setLoading(true);
    try {
      const result = await api.getLocalFolderOperations();
      if (!mountedRef.current || generation !== requestGeneration.current) return;
      setBatches(result.batches);
      const nextId = preferredId ?? selectedBatchIdRef.current;
      const availableId = nextId && result.batches.some((batch) => batch.id === nextId)
        ? nextId
        : result.batches[0]?.id ?? null;
      if (availableId !== selectedBatchIdRef.current) setPendingPurge(null);
      selectedBatchIdRef.current = availableId;
      setSelectedBatchId(availableId);
      setDetail(null);
      if (availableId) {
        const nextDetail = await api.getLocalFolderOperation(availableId);
        if (mountedRef.current && generation === requestGeneration.current && selectedBatchIdRef.current === availableId) {
          setDetail(nextDetail);
        }
      }
    } catch (error) {
      if (mountedRef.current && generation === requestGeneration.current) {
        onNotify(localizeAlertMessage(error instanceof Error ? error.message : String(error), isEn), true);
      }
    } finally {
      if (mountedRef.current && generation === requestGeneration.current) setLoading(false);
    }
  };

  const loadBatchDetail = async (batchId: string) => {
    const generation = ++requestGeneration.current;
    setLoading(false);
    selectedBatchIdRef.current = batchId;
    setSelectedBatchId(batchId);
    setDetail(null);
    setPendingPurge(null);
    try {
      const nextDetail = await api.getLocalFolderOperation(batchId);
      if (mountedRef.current && generation === requestGeneration.current && selectedBatchIdRef.current === batchId) {
        setDetail(nextDetail);
      }
    } catch (error) {
      if (mountedRef.current && generation === requestGeneration.current && selectedBatchIdRef.current === batchId) {
        onNotify(localizeAlertMessage(error instanceof Error ? error.message : String(error), isEn), true);
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void loadBatches(null);
    return () => {
      mountedRef.current = false;
      requestGeneration.current += 1;
    };
  }, []);

  const updateFromMutation = async (
    result: LocalFileOperationMutationDto,
    generation: number,
  ): Promise<boolean> => {
    onFoldersChanged();
    if (!mountedRef.current || generation !== requestGeneration.current || selectedBatchIdRef.current !== result.batch.id) return false;
    setPendingPurge(null);
    setDetail(result);
    await loadBatches(result.batch.id);
    return mountedRef.current && selectedBatchIdRef.current === result.batch.id;
  };

  const refreshAfterMutationError = async (batchId: string, generation: number, error: unknown) => {
    onFoldersChanged();
    if (!mountedRef.current || generation !== requestGeneration.current || selectedBatchIdRef.current !== batchId) return;
    setPendingPurge(null);
    onNotify(error instanceof Error ? error.message : String(error), true);
    await loadBatches(batchId);
  };

  const handleRestore = async (batchId: string, itemId?: string) => {
    const generation = requestGeneration.current;
    setBusy(true);
    try {
      const result = await api.restoreLocalFolderOperation(batchId, itemId ? [itemId] : undefined);
      const isCurrent = await updateFromMutation(result, generation);
      if (isCurrent) onNotify(t('localFolders.history.restoreFinished', { count: result.batch.restoredCount }));
    } catch (error) {
      await refreshAfterMutationError(batchId, generation, error);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handlePurge = async () => {
    const batch = batches.find((entry) => entry.id === pendingPurge?.batchId);
    if (!pendingPurge || batch?.kind !== 'DEDUP_QUARANTINE' || selectedBatchIdRef.current !== pendingPurge.batchId) return;
    const target = pendingPurge;
    const generation = requestGeneration.current;
    setBusy(true);
    try {
      const result = await api.purgeLocalFolderOperation(target.batchId, {
        confirm: true,
        ...(target.itemId ? { itemIds: [target.itemId] } : {}),
      });
      const isCurrent = await updateFromMutation(result, generation);
      if (isCurrent) onNotify(t('localFolders.history.purgeFinished', { count: result.batch.purgedCount }));
    } catch (error) {
      await refreshAfterMutationError(target.batchId, generation, error);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const selectedBatch = batches.find((batch) => batch.id === selectedBatchId) ?? null;
  const visibleDetail = detail?.batch.id === selectedBatchId ? detail : null;
  const activePendingPurge = pendingPurge && selectedBatch?.kind === 'DEDUP_QUARANTINE' && visibleDetail?.batch.id === pendingPurge.batchId &&
    (pendingPurge.itemId
      ? visibleDetail.items.some((item) => item.id === pendingPurge.itemId && canPurge(item))
      : visibleDetail.items.some(canPurge))
    ? pendingPurge
    : null;
  const itemCount = visibleDetail?.items.length ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-zinc-100">
          <History className="size-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          {t('localFolders.history.title')}
        </div>
        <Button variant="secondary" size="sm" loading={loading} onClick={() => void loadBatches()}>
          {!loading && <RefreshCw className="size-3.5" aria-hidden="true" />}
          {t('common.refresh')}
        </Button>
      </div>

      {visibleDetail?.batch.status === 'INTERRUPTED' && (
        <AlertBanner
          tone="warning"
          title={t('localFolders.history.interruptedTitle')}
          description={t('localFolders.history.interruptedDesc')}
        />
      )}
      {(visibleDetail?.batch.warnings.length ?? 0) > 0 && (
        <AlertBanner
          tone="warning"
          title={t('localFolders.history.warningsTitle')}
          description={visibleDetail!.batch.warnings.map((warning) => localizeAlertMessage(warning, isEn)).join(' ')}
        />
      )}
      {visibleDetail?.batch.kind === 'ORGANIZE_RENAME' && visibleDetail.batch.transferMode === 'COPY' && (
        <AlertBanner
          tone="info"
          title={t('localFolders.history.copyRestoreTitle')}
          description={t('localFolders.history.copyRestoreDesc')}
        />
      )}
      {visibleDetail?.batch.kind === 'ORGANIZE_RENAME' && visibleDetail.batch.transferMode === 'HARDLINK' && (
        <AlertBanner
          tone="info"
          title={t('localFolders.history.hardlinkRestoreTitle')}
          description={t('localFolders.history.hardlinkRestoreDesc')}
        />
      )}

      {batches.length === 0 && !loading ? (
        <div className="rounded-xl border border-dashed border-slate-300 dark:border-zinc-700 py-10 text-center text-sm text-slate-500 dark:text-zinc-400">
          {t('localFolders.history.empty')}
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(250px,0.75fr)_minmax(0,1.5fr)]">
          <div className="space-y-2">
            {batches.map((batch) => (
              <button
                key={batch.id}
                type="button"
                aria-pressed={selectedBatchId === batch.id}
                onClick={() => void loadBatchDetail(batch.id)}
                className={`w-full rounded-xl border p-3 text-left ${selectedBatchId === batch.id ? 'border-blue-400 bg-blue-50/70 dark:border-blue-700 dark:bg-blue-950/30' : 'border-slate-200 dark:border-zinc-800'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 truncate text-xs font-semibold text-slate-900 dark:text-zinc-100">{batch.id}</span>
                  <Pill tone={batch.status === 'COMPLETED' ? 'success' : batch.status === 'PARTIAL' || batch.status === 'INTERRUPTED' ? 'warning' : 'neutral'}>
                    {t(BATCH_STATUS_KEYS[batch.status])}
                  </Pill>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-zinc-400">
                  <span>{t(BATCH_KIND_KEYS[batch.kind])}</span>
                  <span>{t(TRANSFER_MODE_KEYS[batch.transferMode])}</span>
                  <span>{t('localFolders.history.batchCounts', {
                    total: batch.totalItems,
                    completed: batch.movedCount,
                    completedVerb: t(TRANSFER_RESULT_KEYS[batch.transferMode]),
                    skipped: batch.skippedCount,
                    failed: batch.failedCount,
                  })}</span>
                </div>
                <div className="mt-1 text-[10.5px] text-slate-400 dark:text-zinc-500">{formatDate(batch.createdAt, isEn ? 'en-US' : 'zh-CN')}</div>
                {batch.warnings.length > 0 && (
                  <p className="mt-2 line-clamp-2 text-[10.5px] text-amber-700 dark:text-amber-300">
                    {batch.warnings.slice(0, 2).map((warning, index) => (
                      <span key={`${batch.id}-warning-${index}`}>
                        {index > 0 && ' · '}{localizeAlertMessage(warning, isEn)}
                      </span>
                    ))}
                    {batch.warnings.length > 2 && ` ${t('localFolders.history.warningCount', { count: batch.warnings.length - 2 })}`}
                  </p>
                )}
              </button>
            ))}
          </div>

          {visibleDetail && selectedBatch ? (
            <section className="min-w-0 rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="break-all text-sm font-semibold text-slate-900 dark:text-zinc-100">{visibleDetail.batch.id}</h3>
                  {visibleDetail.batch.targetRootPath && <p className="mt-1 break-all font-mono text-[11px] text-slate-500 dark:text-zinc-400">{visibleDetail.batch.targetRootPath}</p>}
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                    {visibleDetail.batch.kind === 'ORGANIZE_RENAME'
                      ? t('localFolders.history.organizeBatchDetails', {
                        mode: t(TRANSFER_MODE_KEYS[visibleDetail.batch.transferMode]),
                        total: visibleDetail.batch.totalItems,
                        restored: visibleDetail.batch.restoredCount,
                      })
                      : t('localFolders.history.batchDetails', {
                        kind: t(BATCH_KIND_KEYS[visibleDetail.batch.kind]),
                        mode: t(TRANSFER_MODE_KEYS[visibleDetail.batch.transferMode]),
                        total: visibleDetail.batch.totalItems,
                        restored: visibleDetail.batch.restoredCount,
                        purged: visibleDetail.batch.purgedCount,
                      })}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busy}
                    disabled={!visibleDetail.items.some((item) => item.restoreAvailable)}
                    onClick={() => void handleRestore(visibleDetail.batch.id)}
                  >
                    {!busy && <RotateCcw className="size-3.5" aria-hidden="true" />}
                    {t('localFolders.history.restoreBatch')}
                  </Button>
                  {visibleDetail.batch.kind === 'DEDUP_QUARANTINE' && (
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={!visibleDetail.items.some(canPurge)}
                      onClick={() => setPendingPurge({ batchId: visibleDetail.batch.id })}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      {t('localFolders.history.purgeBatch')}
                    </Button>
                  )}
                </div>
              </div>

                {visibleDetail.items.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-zinc-400">{t('localFolders.history.noItems')}</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-zinc-800 border-y border-slate-100 dark:border-zinc-800">
                  {visibleDetail.items.map((item) => (
                    <div key={item.id} className="py-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <Pill tone={item.status === 'MOVED' || item.status === 'RESTORED' ? 'success' : item.status === 'FAILED' || item.status === 'SKIPPED' ? 'warning' : 'neutral'}>
                            {t(itemStatusKey(item.status, visibleDetail.batch))}
                          </Pill>
                          <span className="text-xs font-medium text-slate-900 dark:text-zinc-100">{item.folderName}</span>
                        </div>
                        <div className="flex gap-1.5">
                          {item.restoreAvailable && (
                            <Button variant="secondary" size="xs" disabled={busy}                             onClick={() => void handleRestore(visibleDetail.batch.id, item.id)}>
                              <RotateCcw className="size-3" aria-hidden="true" />
                              {t('localFolders.history.restoreItem')}
                            </Button>
                          )}
                          {visibleDetail.batch.kind === 'DEDUP_QUARANTINE' && canPurge(item) && (
                            <Button variant="danger" size="xs" disabled={busy} onClick={() => setPendingPurge({ batchId: visibleDetail.batch.id, itemId: item.id })}>
                              <Trash2 className="size-3" aria-hidden="true" />
                              {t('localFolders.history.purgeItem')}
                            </Button>
                          )}
                        </div>
                      </div>
                      <div className="grid gap-1 text-[10.5px] sm:grid-cols-2">
                        <div className="min-w-0"><span className="text-slate-500 dark:text-zinc-400">{t('localFolders.history.source')}: </span><span className="break-all font-mono text-slate-700 dark:text-zinc-300">{item.sourcePath}</span></div>
                        <div className="min-w-0"><span className="text-slate-500 dark:text-zinc-400">{t('localFolders.history.target')}: </span><span className="break-all font-mono text-slate-700 dark:text-zinc-300">{item.targetPath}</span></div>
                        {item.keeperPath && <div className="min-w-0 sm:col-span-2"><span className="text-slate-500 dark:text-zinc-400">{t('localFolders.history.keeper')}: </span><span className="break-all font-mono text-slate-700 dark:text-zinc-300">{item.keeperPath}</span></div>}
                      </div>
                      {item.sidecars.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10.5px] text-slate-500 dark:text-zinc-400">
                            {t('localFolders.history.sidecars', { count: item.sidecars.length })}
                          </div>
                          {item.sidecars.map((sidecar) => (
                            <div key={sidecar.targetPath} className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                              <Pill tone={sidecar.status === 'MOVED' ? 'warning' : sidecar.status === 'RESTORED' ? 'success' : 'neutral'}>
                                {t(sidecarStatusKey(sidecar.status, visibleDetail.batch.transferMode))}
                              </Pill>
                              <span className="break-all font-mono text-slate-600 dark:text-zinc-400">{sidecar.sourcePath}</span>
                              <span aria-hidden="true" className="text-slate-400">→</span>
                              <span className="break-all font-mono text-slate-600 dark:text-zinc-400">{sidecar.targetPath}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {item.errorMessage && <p className="text-[11px] text-amber-700 dark:text-amber-300">{localizeAlertMessage(item.errorMessage, isEn)}</p>}
                    </div>
                  ))}
                </div>
              )}
              <div className="text-[10.5px] text-slate-400 dark:text-zinc-500">
                {t('localFolders.history.batchCreated', {
                  date: formatDate(visibleDetail.batch.createdAt, isEn ? 'en-US' : 'zh-CN'),
                  items: itemCount,
                })}
              </div>
            </section>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-zinc-700 py-10 text-center text-sm text-slate-500 dark:text-zinc-400">
              {loading ? t('localFolders.history.loading') : t('localFolders.history.selectBatch')}
            </div>
          )}
        </div>
      )}

      <Modal
        open={Boolean(activePendingPurge)}
        onClose={() => setPendingPurge(null)}
        title={t('localFolders.history.purgeConfirmTitle')}
        description={t('localFolders.history.purgeConfirmDesc')}
      >
        <div className="space-y-4">
          <p className="text-sm text-rose-700 dark:text-rose-300">
            {t(activePendingPurge?.itemId ? 'localFolders.history.purgeConfirmItem' : 'localFolders.history.purgeConfirmBatch')}
          </p>
          <div className="flex justify-end gap-2 border-t border-slate-100 dark:border-zinc-800 pt-3">
            <Button variant="secondary" onClick={() => setPendingPurge(null)} disabled={busy}>{t('common.cancel')}</Button>
            <Button variant="danger" loading={busy} onClick={() => void handlePurge()}>
              <Trash2 className="size-3.5" aria-hidden="true" />
              {t('localFolders.history.purgeConfirmButton')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
