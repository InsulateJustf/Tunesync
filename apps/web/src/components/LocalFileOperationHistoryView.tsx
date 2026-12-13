import { useEffect, useState } from 'react';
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

const TRANSFER_MODE_KEYS: Record<LocalFileOperationTransferMode, TranslationKey> = {
  MOVE: 'localFolders.history.transferMove',
  COPY: 'localFolders.history.transferCopy',
  HARDLINK: 'localFolders.history.transferHardlink',
};

const SIDECAR_STATUS_KEYS: Record<LocalFileOperationSidecarStatus, TranslationKey> = {
  MOVED: 'localFolders.history.sidecarStatusMoved',
  RESTORED: 'localFolders.history.sidecarStatusRestored',
  PURGED: 'localFolders.history.sidecarStatusPurged',
  SKIPPED: 'localFolders.history.sidecarStatusSkipped',
};

function formatDate(value: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(value);
}

function canRestore(item: LocalFileOperationItemDto): boolean {
  return item.status === 'MOVED' || (
    item.status === 'RESTORED' && item.sidecars.some((sidecar) => sidecar.status === 'MOVED')
  );
}

function canPurge(item: LocalFileOperationItemDto): boolean {
  return item.status === 'MOVED' || (
    item.status === 'RESTORED' && item.sidecars.some((sidecar) => sidecar.status === 'MOVED')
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

  const loadBatches = async (preferredId?: string | null) => {
    setLoading(true);
    try {
      const result = await api.getLocalFolderOperations();
      setBatches(result.batches);
      const nextId = preferredId ?? selectedBatchId;
      const availableId = nextId && result.batches.some((batch) => batch.id === nextId)
        ? nextId
        : result.batches[0]?.id ?? null;
      setSelectedBatchId(availableId);
      if (!availableId) setDetail(null);
      else setDetail(await api.getLocalFolderOperation(availableId));
    } catch (error) {
      onNotify(error instanceof Error ? error.message : String(error), true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadBatches(null);
  }, []);

  const updateFromMutation = async (result: LocalFileOperationMutationDto) => {
    setDetail(result);
    await loadBatches(result.batch.id);
    onFoldersChanged();
  };

  const handleRestore = async (batchId: string, itemId?: string) => {
    setBusy(true);
    try {
      const result = await api.restoreLocalFolderOperation(batchId, itemId ? [itemId] : undefined);
      await updateFromMutation(result);
      onNotify(t('localFolders.history.restoreFinished', { count: result.batch.restoredCount }));
    } catch (error) {
      onNotify(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const handlePurge = async () => {
    if (!pendingPurge) return;
    setBusy(true);
    try {
      const result = await api.purgeLocalFolderOperation(pendingPurge.batchId, {
        confirm: true,
        ...(pendingPurge.itemId ? { itemIds: [pendingPurge.itemId] } : {}),
      });
      setPendingPurge(null);
      await updateFromMutation(result);
      onNotify(t('localFolders.history.purgeFinished', { count: result.batch.purgedCount }));
    } catch (error) {
      onNotify(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  const selectedBatch = batches.find((batch) => batch.id === selectedBatchId) ?? null;
  const itemCount = detail?.items.length ?? 0;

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

      {detail?.batch.status === 'INTERRUPTED' && (
        <AlertBanner
          tone="warning"
          title={t('localFolders.history.interruptedTitle')}
          description={t('localFolders.history.interruptedDesc')}
        />
      )}
      {(detail?.batch.warnings.length ?? 0) > 0 && (
        <AlertBanner
          tone="warning"
          title={t('localFolders.history.warningsTitle')}
          description={detail!.batch.warnings.map((warning) => localizeAlertMessage(warning, isEn)).join(' ')}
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
                onClick={() => {
                  setSelectedBatchId(batch.id);
                  setDetail(null);
                  void api.getLocalFolderOperation(batch.id)
                    .then(setDetail)
                    .catch((error) => onNotify(error instanceof Error ? error.message : String(error), true));
                }}
                className={`w-full rounded-xl border p-3 text-left ${selectedBatchId === batch.id ? 'border-blue-400 bg-blue-50/70 dark:border-blue-700 dark:bg-blue-950/30' : 'border-slate-200 dark:border-zinc-800'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 truncate text-xs font-semibold text-slate-900 dark:text-zinc-100">{batch.id}</span>
                  <Pill tone={batch.status === 'COMPLETED' ? 'success' : batch.status === 'PARTIAL' || batch.status === 'INTERRUPTED' ? 'warning' : 'neutral'}>
                    {t(BATCH_STATUS_KEYS[batch.status])}
                  </Pill>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-zinc-400">
                  <span>{t('localFolders.history.quarantineBatch')}</span>
                  <span>{t(TRANSFER_MODE_KEYS[batch.transferMode])}</span>
                  <span>{t('localFolders.history.batchCounts', { total: batch.totalItems, moved: batch.movedCount, skipped: batch.skippedCount, failed: batch.failedCount })}</span>
                </div>
                <div className="mt-1 text-[10.5px] text-slate-400 dark:text-zinc-500">{formatDate(batch.createdAt, isEn ? 'en-US' : 'zh-CN')}</div>
              </button>
            ))}
          </div>

          {detail && selectedBatch ? (
            <section className="min-w-0 rounded-xl border border-slate-200 dark:border-zinc-800 p-4 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="break-all text-sm font-semibold text-slate-900 dark:text-zinc-100">{detail.batch.id}</h3>
                  <p className="mt-1 break-all font-mono text-[11px] text-slate-500 dark:text-zinc-400">{detail.batch.targetRootPath}</p>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
                    {t('localFolders.history.batchDetails', {
                      mode: t(TRANSFER_MODE_KEYS[detail.batch.transferMode]),
                      total: detail.batch.totalItems,
                      restored: detail.batch.restoredCount,
                      purged: detail.batch.purgedCount,
                    })}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busy}
                    disabled={!detail.items.some(canRestore)}
                    onClick={() => void handleRestore(detail.batch.id)}
                  >
                    {!busy && <RotateCcw className="size-3.5" aria-hidden="true" />}
                    {t('localFolders.history.restoreBatch')}
                  </Button>
                  {detail.batch.kind === 'DEDUP_QUARANTINE' && (
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={!detail.items.some(canPurge)}
                      onClick={() => setPendingPurge({ batchId: detail.batch.id })}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      {t('localFolders.history.purgeBatch')}
                    </Button>
                  )}
                </div>
              </div>

              {detail.items.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-zinc-400">{t('localFolders.history.noItems')}</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-zinc-800 border-y border-slate-100 dark:border-zinc-800">
                  {detail.items.map((item) => (
                    <div key={item.id} className="py-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <Pill tone={item.status === 'MOVED' || item.status === 'RESTORED' ? 'success' : item.status === 'FAILED' || item.status === 'SKIPPED' ? 'warning' : 'neutral'}>
                            {t(ITEM_STATUS_KEYS[item.status])}
                          </Pill>
                          <span className="text-xs font-medium text-slate-900 dark:text-zinc-100">{item.folderName}</span>
                        </div>
                        <div className="flex gap-1.5">
                          {canRestore(item) && (
                            <Button variant="secondary" size="xs" disabled={busy} onClick={() => void handleRestore(detail.batch.id, item.id)}>
                              <RotateCcw className="size-3" aria-hidden="true" />
                              {t('localFolders.history.restoreItem')}
                            </Button>
                          )}
                          {detail.batch.kind === 'DEDUP_QUARANTINE' && canPurge(item) && (
                            <Button variant="danger" size="xs" disabled={busy} onClick={() => setPendingPurge({ batchId: detail.batch.id, itemId: item.id })}>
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
                                {t(SIDECAR_STATUS_KEYS[sidecar.status])}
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
                {t('localFolders.history.batchCreated', { date: formatDate(detail.batch.createdAt, isEn ? 'en-US' : 'zh-CN'), items: itemCount })}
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
        open={Boolean(pendingPurge)}
        onClose={() => setPendingPurge(null)}
        title={t('localFolders.history.purgeConfirmTitle')}
        description={t('localFolders.history.purgeConfirmDesc')}
      >
        <div className="space-y-4">
          <p className="text-sm text-rose-700 dark:text-rose-300">
            {t(pendingPurge?.itemId ? 'localFolders.history.purgeConfirmItem' : 'localFolders.history.purgeConfirmBatch')}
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
