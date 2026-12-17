import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ExternalLink, FolderOpen, Play, RefreshCw } from 'lucide-react';
import type {
  LocalFolderOrganizeConflictPolicy,
  LocalFolderOrganizeHandoff,
  LocalFolderOrganizeExecuteInput,
  LocalFolderOrganizeLocationMode,
  LocalFolderOrganizePreviewInput,
  LocalFolderOrganizePreviewResultDto,
  LocalFolderOrganizePreviewStatus,
  LocalFileOperationTransferMode,
  LocalMusicFolderDto,
} from '@tunesync/shared';
import { api } from '../api';
import { localizeAlertMessage, useI18n, type TranslationKey } from '../lib/i18n';
import {
  AlertBanner,
  Button,
  FormField,
  Input,
  Modal,
  Pill,
  Select,
  Switch,
  type SelectOption,
} from './ui';

interface LocalFolderOrganizeViewProps {
  folders: LocalMusicFolderDto[];
  handoff?: LocalFolderOrganizeHandoff | null;
  onNotify: (message: string, isError?: boolean) => void;
  onFoldersChanged: () => void;
  onHandoffConsumed: () => void;
}

type PresetId = 'classic' | 'year_album' | 'multi_disc' | 'flat' | 'by_format' | 'custom';

type OrganizeForm = {
  folderIds: string[];
  trackIds: string[] | null;
  source: LocalFolderOrganizeHandoff['source'] | null;
  releaseOverride: LocalFolderOrganizeHandoff['releaseOverride'];
  locationMode: LocalFolderOrganizeLocationMode;
  transferMode: LocalFileOperationTransferMode;
  targetRootPath: string;
  preset: PresetId;
  template: string;
  conflictPolicy: LocalFolderOrganizeConflictPolicy;
  skipMissingCoreTags: boolean;
  includeSidecars: boolean;
  cleanupEmptyDirs: boolean;
  registerTargetFolderIfMissing: boolean;
};

const TEMPLATE_PRESETS: Record<Exclude<PresetId, 'custom'>, string> = {
  classic: '<AlbumArtist>/<Album>/<Track> - <Title>',
  year_album: '<AlbumArtist>/<Year> - <Album>/<Track> - <Title>',
  multi_disc: '<AlbumArtist>/<Album>/<Disc>-<Track> - <Title>',
  flat: '<Artist> - <Title>',
  by_format: '<Format>/<AlbumArtist>/<Album>/<Track> - <Title>',
};

const TEMPLATE_VARIABLES = [
  'AlbumArtist',
  'Artist',
  'Album',
  'Year',
  'Disc',
  'Track',
  'Title',
  'Format',
] as const;

const ORGANIZE_STATUS_KEYS: Record<LocalFolderOrganizePreviewStatus, TranslationKey> = {
  READY: 'localFolders.organize.status.READY',
  CONFLICT: 'localFolders.organize.status.CONFLICT',
  SKIPPED_MISSING_TAGS: 'localFolders.organize.status.SKIPPED_MISSING_TAGS',
  UNCHANGED: 'localFolders.organize.status.UNCHANGED',
  UNSUPPORTED_HARDLINK: 'localFolders.organize.status.UNSUPPORTED_HARDLINK',
};

const ORGANIZE_STATUS_REASON_KEYS: Record<LocalFolderOrganizePreviewStatus, TranslationKey> = {
  READY: 'localFolders.organize.reason.READY',
  CONFLICT: 'localFolders.organize.reason.CONFLICT',
  SKIPPED_MISSING_TAGS: 'localFolders.organize.reason.SKIPPED_MISSING_TAGS',
  UNCHANGED: 'localFolders.organize.reason.UNCHANGED',
  UNSUPPORTED_HARDLINK: 'localFolders.organize.reason.UNSUPPORTED_HARDLINK',
};

const ORGANIZE_STATUS_ENTRIES = Object.entries(ORGANIZE_STATUS_KEYS) as Array<
  [LocalFolderOrganizePreviewStatus, TranslationKey]
>;

const TRANSFER_MODE_KEYS: Record<LocalFileOperationTransferMode, TranslationKey> = {
  MOVE: 'localFolders.history.transferMove',
  COPY: 'localFolders.history.transferCopy',
  HARDLINK: 'localFolders.history.transferHardlink',
};

function makeInitialForm(
  folders: LocalMusicFolderDto[],
  handoff?: LocalFolderOrganizeViewProps['handoff'],
): OrganizeForm {
  const handoffTrackIds = handoff?.trackIds.length ? [...handoff.trackIds] : null;
  return {
    folderIds: handoff?.folderIds.length ? [...handoff.folderIds] : folders.map((folder) => folder.id),
    trackIds: handoffTrackIds,
    source: handoff?.source ?? null,
    releaseOverride: handoff?.releaseOverride,
    locationMode: 'IN_PLACE',
    transferMode: 'MOVE',
    targetRootPath: '',
    preset: 'classic',
    template: TEMPLATE_PRESETS.classic,
    conflictPolicy: 'SKIP',
    skipMissingCoreTags: true,
    includeSidecars: true,
    cleanupEmptyDirs: false,
    registerTargetFolderIfMissing: true,
  };
}

function toPreviewInput(form: OrganizeForm): LocalFolderOrganizePreviewInput {
  return {
    folderIds: form.folderIds,
    ...(form.trackIds ? { trackIds: form.trackIds } : {}),
    ...(form.releaseOverride ? { releaseOverride: form.releaseOverride } : {}),
    locationMode: form.locationMode,
    transferMode: form.transferMode,
    ...(form.locationMode === 'CONSOLIDATE' ? { targetRootPath: form.targetRootPath.trim() } : {}),
    template: form.template,
    conflictPolicy: form.conflictPolicy,
    skipMissingCoreTags: form.skipMissingCoreTags,
  };
}

function statusTone(status: LocalFolderOrganizePreviewStatus): 'success' | 'warning' | 'neutral' {
  if (status === 'READY') return 'success';
  if (status === 'CONFLICT' || status === 'SKIPPED_MISSING_TAGS' || status === 'UNSUPPORTED_HARDLINK') return 'warning';
  return 'neutral';
}

function OrganizeExceptionDisclosure({ items }: { items: LocalFolderOrganizePreviewResultDto['items'] }) {
  const { t, isEn } = useI18n();
  const [open, setOpen] = useState(false);

  if (items.length === 0) return null;

  return (
    <details
      className="rounded-lg border border-slate-200 dark:border-zinc-800 px-3 py-2"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-sm font-medium text-slate-700 dark:text-zinc-300">
        {t('localFolders.organize.toggleExceptionDetails')}
      </summary>
      {open && (
        <div className="mt-3 space-y-2">
          <h4 className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
            {t('localFolders.organize.confirmationReasons')}
          </h4>
          <div className="max-h-52 space-y-2 overflow-y-auto rounded-lg border border-slate-200 dark:border-zinc-800 p-3">
            {items.map((item) => (
              <div key={item.trackId} className="space-y-1 border-b border-slate-100 dark:border-zinc-800 pb-2 last:border-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Pill tone={statusTone(item.status)}>{t(ORGANIZE_STATUS_KEYS[item.status])}</Pill>
                  <span className="break-all font-mono text-slate-700 dark:text-zinc-300">{item.targetPath}</span>
                </div>
                <p className="break-words text-xs text-slate-600 dark:text-zinc-400">
                  {item.reason ? localizeAlertMessage(item.reason, isEn) : t(ORGANIZE_STATUS_REASON_KEYS[item.status])}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </details>
  );
}

export function LocalFolderOrganizeView({
  folders,
  handoff,
  onNotify,
  onFoldersChanged,
  onHandoffConsumed,
}: LocalFolderOrganizeViewProps) {
  const { t, isEn } = useI18n();
  const [form, setForm] = useState<OrganizeForm>(() => makeInitialForm(folders, handoff));
  const [preview, setPreview] = useState<LocalFolderOrganizePreviewResultDto | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [executeOpen, setExecuteOpen] = useState(false);
  const initializedFolders = useRef(false);
  const previewGeneration = useRef(0);
  const folderCatalogRef = useRef<string | null>(null);

  useEffect(() => {
    if (folders.length === 0) return;
    setForm((current) => {
      if (initializedFolders.current || current.folderIds.length > 0) {
        initializedFolders.current = true;
        return current;
      }
      initializedFolders.current = true;
      return {
        ...current,
        folderIds: handoff?.folderIds.length ? [...handoff.folderIds] : folders.map((folder) => folder.id),
        trackIds: handoff?.trackIds.length ? [...handoff.trackIds] : null,
        source: handoff?.source ?? null,
        releaseOverride: handoff?.releaseOverride,
      };
    });
  }, [folders, handoff]);

  useEffect(() => () => {
    previewGeneration.current += 1;
  }, []);

  const selectedFolders = useMemo(
    () => folders.filter((folder) => form.folderIds.includes(folder.id)),
    [folders, form.folderIds],
  );
  const folderCatalog = useMemo(
    () => folders.map((folder) => `${folder.id}\0${folder.folderPath}\0${folder.trackCount}`).join('\0'),
    [folders],
  );

  useEffect(() => {
    if (folderCatalogRef.current !== null && folderCatalogRef.current !== folderCatalog && !executing) {
      previewGeneration.current += 1;
      setPreview(null);
      setPreviewing(false);
      setExecuteOpen(false);
    }
    folderCatalogRef.current = folderCatalog;
  }, [folderCatalog, executing]);

  const previewItems = preview?.items ?? [];
  const readyItems = useMemo(() => previewItems.filter((item) => item.status === 'READY'), [previewItems]);
  const statusCounts = useMemo(() => {
    const counts = Object.fromEntries(ORGANIZE_STATUS_ENTRIES.map(([status]) => [status, 0])) as Record<
      LocalFolderOrganizePreviewStatus,
      number
    >;
    for (const item of previewItems) counts[item.status] += 1;
    return counts;
  }, [previewItems]);
  const exceptionItems = previewItems.filter((item) => item.status !== 'READY' || item.reason);
  const sampleItem = readyItems[0];
  const sampleFileName = sampleItem?.targetPath.split(/[\\/]/).pop() ?? '';
  const previewCanRun = form.folderIds.length > 0 && Boolean(form.template.trim()) &&
    (form.locationMode === 'IN_PLACE' || Boolean(form.targetRootPath.trim()));
  const presetOptions: SelectOption[] = [
    { value: 'classic', label: t('localFolders.organize.preset.classic') },
    { value: 'year_album', label: t('localFolders.organize.preset.year_album') },
    { value: 'multi_disc', label: t('localFolders.organize.preset.multi_disc') },
    { value: 'flat', label: t('localFolders.organize.preset.flat') },
    { value: 'by_format', label: t('localFolders.organize.preset.by_format') },
    { value: 'custom', label: t('localFolders.organize.preset.custom') },
  ];
  const locationOptions: SelectOption[] = [
    { value: 'IN_PLACE', label: t('localFolders.organize.mode.inPlace') },
    { value: 'CONSOLIDATE', label: t('localFolders.organize.mode.consolidate') },
  ];
  const transferOptions: SelectOption[] = [
    { value: 'MOVE', label: t(TRANSFER_MODE_KEYS.MOVE) },
    { value: 'COPY', label: t(TRANSFER_MODE_KEYS.COPY), disabled: form.locationMode === 'IN_PLACE' },
    { value: 'HARDLINK', label: t(TRANSFER_MODE_KEYS.HARDLINK), disabled: form.locationMode === 'IN_PLACE' },
  ];
  const conflictOptions: SelectOption[] = [
    { value: 'SKIP', label: t('localFolders.organize.conflict.skip') },
    { value: 'APPEND_SUFFIX', label: t('localFolders.organize.conflict.appendSuffix') },
  ];
  const targetFolderOptions: SelectOption[] = [
    { value: '', label: t('localFolders.organize.targetQuickPick') },
    ...folders.map((folder) => ({ value: folder.folderPath, label: `${folder.name} — ${folder.folderPath}` })),
  ];

  const invalidatePreview = () => {
    previewGeneration.current += 1;
    setPreview(null);
    setPreviewing(false);
    setExecuteOpen(false);
  };

  const updateForm = (update: Partial<OrganizeForm> | ((current: OrganizeForm) => OrganizeForm)) => {
    invalidatePreview();
    setForm((current) => typeof update === 'function' ? update(current) : { ...current, ...update });
  };

  const toggleFolder = (folderId: string, checked: boolean) => {
    updateForm((current) => ({
      ...current,
      folderIds: checked
        ? [...current.folderIds, folderId]
        : current.folderIds.filter((id) => id !== folderId),
      trackIds: null,
      source: null,
    }));
  };

  const choosePreset = (preset: PresetId) => {
    updateForm({
      preset,
      ...(preset === 'custom' ? {} : { template: TEMPLATE_PRESETS[preset] }),
    });
  };

  const insertVariable = (variable: (typeof TEMPLATE_VARIABLES)[number]) => {
    updateForm({ preset: 'custom', template: `${form.template}<${variable}>` });
  };

  const loadPreview = async () => {
    if (!previewCanRun || previewing) return;
    const generation = ++previewGeneration.current;
    setPreview(null);
    setPreviewing(true);
    try {
      const result = await api.previewLocalFolderOrganize(toPreviewInput(form));
      if (generation === previewGeneration.current) setPreview(result);
    } catch (error) {
      if (generation === previewGeneration.current) {
        onNotify(localizeAlertMessage(error instanceof Error ? error.message : String(error), isEn), true);
      }
    } finally {
      if (generation === previewGeneration.current) setPreviewing(false);
    }
  };

  const executeOrganize = async () => {
    if (!preview || readyItems.length === 0 || executing) return;
    const generation = previewGeneration.current;
    const input: LocalFolderOrganizeExecuteInput = {
      ...toPreviewInput(form),
      items: readyItems.map((item) => ({
        trackId: item.trackId,
        targetPath: item.targetPath,
        expectedFileSizeBytes: item.expectedFileSizeBytes,
        expectedModifiedAtMs: item.expectedModifiedAtMs,
      })),
      includeSidecars: form.includeSidecars,
      cleanupEmptyDirs: form.transferMode === 'MOVE' && form.cleanupEmptyDirs,
      registerTargetFolderIfMissing: form.registerTargetFolderIfMissing,
    };
    setExecuting(true);
    try {
      const result = await api.executeLocalFolderOrganize(input);
      onFoldersChanged();
      onNotify(t(`localFolders.organize.executeFinished.${form.transferMode}`, {
        completed: result.batch.movedCount,
        skipped: result.batch.skippedCount,
        failed: result.batch.failedCount,
      }), result.batch.failedCount > 0);
      if (generation !== previewGeneration.current) return;
      setExecuteOpen(false);
      setPreview(null);
      if (form.source === 'release' && form.transferMode === 'MOVE' && result.batch.failedCount === 0) {
        setForm((current) => ({ ...current, trackIds: null, source: null, releaseOverride: undefined }));
        onHandoffConsumed();
      }
    } catch (error) {
      if (generation === previewGeneration.current) {
        onNotify(localizeAlertMessage(error instanceof Error ? error.message : String(error), isEn), true);
      }
    } finally {
      if (generation === previewGeneration.current) setExecuting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,0.9fr)_minmax(280px,1.1fr)]">
        <section className="min-w-0 space-y-4 overflow-hidden rounded-xl border border-slate-200 dark:border-zinc-800 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-zinc-100">
            <FolderOpen className="size-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            {t('localFolders.organize.foldersLabel')}
          </div>
          {folders.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-zinc-400">{t('localFolders.emptyDesc')}</p>
          ) : (
            <div className="max-h-64 space-y-2 overflow-y-auto">
              {folders.map((folder) => (
                <label
                  key={folder.id}
                  className="flex min-w-0 items-start gap-2 rounded-lg border border-slate-200 dark:border-zinc-800 px-3 py-2.5 text-sm cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={form.folderIds.includes(folder.id)}
                    disabled={executing || Boolean(form.releaseOverride)}
                    onChange={(event) => toggleFolder(folder.id, event.target.checked)}
                    className="mt-0.5 accent-blue-600"
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-900 dark:text-zinc-100">{folder.name}</span>
                    <span className="block truncate font-mono text-[11px] text-slate-500 dark:text-zinc-400">{folder.folderPath}</span>
                  </span>
                </label>
              ))}
            </div>
          )}
          {form.trackIds && (
            <p className="rounded-lg bg-blue-50 dark:bg-blue-950/30 px-3 py-2 text-xs text-blue-800 dark:text-blue-200">
              {t(form.source === 'release'
                ? 'localFolders.organize.releaseHandoff'
                : 'localFolders.organize.keeperHandoff', { count: form.trackIds.length })}
            </p>
          )}
          {form.releaseOverride && (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50 dark:border-blue-900 dark:bg-blue-950/30 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-xs font-medium text-blue-800 dark:text-blue-200">
                  {t('localFolders.organize.selectedRelease')}
                </p>
                <a
                  href={`https://musicbrainz.org/release/${form.releaseOverride.mbid}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex max-w-full items-center gap-1 break-all text-sm font-semibold text-blue-800 hover:underline dark:text-blue-200"
                >
                  {form.releaseOverride.title}
                  <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                </a>
              </div>
              <Button
                variant="secondary"
                size="sm"
                disabled={executing}
                onClick={() => updateForm({ releaseOverride: undefined })}
              >
                {t('localFolders.organize.clearRelease')}
              </Button>
            </div>
          )}
        </section>

        <section className="min-w-0 space-y-4 overflow-hidden rounded-xl border border-slate-200 dark:border-zinc-800 p-4">
          <FormField label={t('localFolders.organize.modeLabel')}>
            <Select
              value={form.locationMode}
              disabled={executing}
              options={locationOptions}
              onValueChange={(value) => {
                const locationMode = value as LocalFolderOrganizeLocationMode;
                updateForm((current) => ({
                  ...current,
                  locationMode,
                  ...(locationMode === 'IN_PLACE' ? { transferMode: 'MOVE' } : {}),
                }));
              }}
            />
          </FormField>

          <FormField label={t('localFolders.organize.transferModeLabel')} help={t('localFolders.organize.transferModeHelp')}>
            <Select
              value={form.transferMode}
              disabled={executing}
              options={transferOptions}
              onValueChange={(value) => updateForm((current) => ({
                ...current,
                transferMode: value as LocalFileOperationTransferMode,
                ...(value === 'MOVE' ? {} : { cleanupEmptyDirs: false }),
              }))}
            />
          </FormField>

          {form.locationMode === 'CONSOLIDATE' && (
            <div className="space-y-3">
              <FormField label={t('localFolders.organize.targetQuickPickLabel')}>
                <Select
                  value={folders.some((folder) => folder.folderPath === form.targetRootPath) ? form.targetRootPath : ''}
                  disabled={executing}
                  options={targetFolderOptions}
                  onValueChange={(value) => {
                    if (value) updateForm({ targetRootPath: value });
                  }}
                />
              </FormField>
              <FormField label={t('localFolders.organize.targetRootLabel')}>
                <Input
                  mono
                  value={form.targetRootPath}
                  disabled={executing}
                  placeholder={t('localFolders.organize.targetRootPlaceholder')}
                  onChange={(event) => updateForm({ targetRootPath: event.target.value })}
                />
              </FormField>
              <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-zinc-300 cursor-pointer">
                <Switch
                  checked={form.registerTargetFolderIfMissing}
                  disabled={executing}
                  onChange={(checked) => updateForm({ registerTargetFolderIfMissing: checked })}
                />
                <span>{t('localFolders.organize.registerTarget')}</span>
              </label>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label={t('localFolders.organize.presetLabel')}>
              <Select
                value={form.preset}
                disabled={executing}
                options={presetOptions}
                onValueChange={(value) => choosePreset(value as PresetId)}
              />
            </FormField>
            <FormField label={t('localFolders.organize.conflictLabel')}>
              <Select
                value={form.conflictPolicy}
                disabled={executing}
                options={conflictOptions}
                onValueChange={(value) => updateForm({ conflictPolicy: value as LocalFolderOrganizeConflictPolicy })}
              />
            </FormField>
          </div>

          <FormField label={t('localFolders.organize.templateLabel')} help={t('localFolders.organize.templateHelp')}>
            <Input
              mono
              value={form.template}
              disabled={executing}
              onChange={(event) => updateForm({ preset: 'custom', template: event.target.value })}
            />
          </FormField>
          <div className="flex flex-wrap gap-1.5" aria-label={t('localFolders.organize.variablesLabel')}>
            {TEMPLATE_VARIABLES.map((variable) => (
              <button
                key={variable}
                type="button"
                disabled={executing}
                onClick={() => insertVariable(variable)}
                className="rounded-full border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/30 px-2.5 py-1 font-mono text-[11px] text-blue-800 dark:text-blue-200 disabled:opacity-50"
              >
                {`<${variable}>`}
              </button>
            ))}
          </div>

          <div className="space-y-3 border-t border-slate-100 dark:border-zinc-800 pt-3">
            <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-zinc-300 cursor-pointer">
              <Switch
                checked={form.skipMissingCoreTags}
                disabled={executing}
                onChange={(checked) => updateForm({ skipMissingCoreTags: checked })}
              />
              <span>{t('localFolders.organize.skipMissingCoreTags')}</span>
            </label>
            <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-zinc-300 cursor-pointer">
              <Switch
                checked={form.includeSidecars}
                disabled={executing}
                onChange={(checked) => updateForm({ includeSidecars: checked })}
              />
              <span>{t('localFolders.organize.includeSidecars', { transferMode: t(TRANSFER_MODE_KEYS[form.transferMode]) })}</span>
            </label>
            <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-zinc-300 cursor-pointer">
              <Switch
                checked={form.cleanupEmptyDirs && form.transferMode === 'MOVE'}
                disabled={executing || form.transferMode !== 'MOVE'}
                onChange={(checked) => updateForm({ cleanupEmptyDirs: checked })}
              />
              <span>
                {t('localFolders.organize.cleanupEmptyDirs')}
                <span className="mt-1 block text-xs text-slate-500 dark:text-zinc-400">
                  {t('localFolders.organize.cleanupEmptyDirsHelp')}
                </span>
              </span>
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-zinc-800 pt-3">
            <span className="text-xs text-slate-500 dark:text-zinc-400">{t('localFolders.organize.transferInfo', { transferMode: t(TRANSFER_MODE_KEYS[form.transferMode]) })}</span>
            <Button
              variant="primary"
              size="sm"
              loading={previewing}
              disabled={!previewCanRun || previewing || executing}
              onClick={() => void loadPreview()}
            >
              {!previewing && <RefreshCw className="size-3.5" aria-hidden="true" />}
              {previewing ? t('localFolders.organize.previewing') : t('localFolders.organize.previewAction')}
            </Button>
          </div>
        </section>
      </div>

      {preview && (
        <section className="space-y-4 rounded-xl border border-slate-200 dark:border-zinc-800 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">{t('localFolders.organize.previewTitle')}</h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                {t('localFolders.organize.previewCounts', { total: preview.items.length, ready: readyItems.length })}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {ORGANIZE_STATUS_ENTRIES.map(([status, key]) => (
                  <span key={status} className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-zinc-400">
                    <Pill tone={statusTone(status)}>{t(key)}</Pill>
                    <span>{statusCounts[status]}</span>
                  </span>
                ))}
              </div>
              {preview.locationMode === 'CONSOLIDATE' && preview.targetRootPath && (
                <p className="mt-1 break-all font-mono text-[11px] text-slate-500 dark:text-zinc-400">
                  {preview.targetRootPath}
                  {' · '}
                  {t(preview.targetFolderRegistered
                    ? 'localFolders.organize.targetRegistered'
                    : 'localFolders.organize.targetNotRegistered')}
                </p>
              )}
            </div>
            <Button
              variant="primary"
              size="sm"
              disabled={readyItems.length === 0 || executing}
              onClick={() => setExecuteOpen(true)}
            >
              <Play className="size-3.5" aria-hidden="true" />
              {t('localFolders.organize.executeAction')}
            </Button>
          </div>
          {preview.warnings.length > 0 && (
            <AlertBanner
              tone="warning"
              title={t('localFolders.organize.warningsTitle')}
              description={preview.warnings.map((warning) => localizeAlertMessage(warning, isEn)).join(' ')}
            />
          )}
          {preview.items.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-300 dark:border-zinc-700 py-8 text-center text-sm text-slate-500 dark:text-zinc-400">
              {t('localFolders.organize.noPreviewItems')}
            </p>
          ) : sampleItem ? (
            <div className="grid min-w-0 gap-3 rounded-lg border border-slate-200 dark:border-zinc-800 p-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1">
                <p className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                  {t('localFolders.organize.sampleFileName')}
                </p>
                <p className="break-all font-mono text-sm text-slate-800 dark:text-zinc-200">{sampleFileName}</p>
              </div>
              <div className="min-w-0 space-y-1">
                <p className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                  {t('localFolders.organize.sampleTargetPath')}
                </p>
                <p className="break-all font-mono text-sm text-slate-800 dark:text-zinc-200">{sampleItem.targetPath}</p>
              </div>
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-slate-300 dark:border-zinc-700 py-8 text-center text-sm text-slate-500 dark:text-zinc-400">
              {t('localFolders.organize.noReadySample')}
            </p>
          )}
          {exceptionItems.length > 0 && (
            <OrganizeExceptionDisclosure key={previewGeneration.current} items={exceptionItems} />
          )}
        </section>
      )}

      <Modal
        open={executeOpen && preview !== null}
        onClose={() => {
          if (!executing) setExecuteOpen(false);
        }}
        title={t('localFolders.organize.executeTitle')}
        description={t('localFolders.organize.executeDescription', {
          count: readyItems.length,
          transferMode: t(TRANSFER_MODE_KEYS[preview?.transferMode ?? form.transferMode]),
        })}
        size="md"
      >
        <div className="space-y-4">
          <p className="break-all rounded-lg bg-slate-50 dark:bg-zinc-900 px-3 py-2 font-mono text-xs text-slate-600 dark:text-zinc-300">
            {preview?.targetRootPath ?? t('localFolders.organize.inPlaceSummary', { count: selectedFolders.length })}
          </p>
          {form.releaseOverride && (
            <p className="text-sm">
              <a
                href={`https://musicbrainz.org/release/${form.releaseOverride.mbid}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex max-w-full items-center gap-1 break-all font-medium text-blue-700 hover:underline dark:text-blue-300"
              >
                {form.releaseOverride.title}
                <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
              </a>
            </p>
          )}
          <p className="text-sm text-slate-700 dark:text-zinc-300">
            {t('localFolders.organize.confirmReadyCount', {
              count: readyItems.length,
              transferMode: t(TRANSFER_MODE_KEYS[preview?.transferMode ?? form.transferMode]),
            })}
          </p>
          <div className="flex flex-wrap gap-2">
            {ORGANIZE_STATUS_ENTRIES.map(([status, key]) => (
              <span key={status} className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-zinc-400">
                <Pill tone={statusTone(status)}>{t(key)}</Pill>
                <span>{statusCounts[status]}</span>
              </span>
            ))}
          </div>
          {exceptionItems.length > 0 && <OrganizeExceptionDisclosure items={exceptionItems} />}
          <div className="flex justify-end gap-2 border-t border-slate-100 dark:border-zinc-800 pt-3">
            <Button
              variant="secondary"
              disabled={executing}
              onClick={() => setExecuteOpen(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button variant="primary" loading={executing} onClick={() => void executeOrganize()}>
              {!executing && <ArrowRight className="size-3.5" aria-hidden="true" />}
              {executing
                ? t(`localFolders.organize.executing.${form.transferMode}`)
                : t(`localFolders.organize.executeConfirm.${form.transferMode}`)}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
