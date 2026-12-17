import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, File, FileQuestion, Folder, Link2, RefreshCw } from 'lucide-react';
import {
  LOCAL_FOLDER_DIRECTORY_ENTRIES_PAGE_SIZE,
  type LocalFolderDirectoryEntriesDto,
  type LocalFolderDirectoryEntryDto,
  type LocalFolderOrganizeHandoff,
  type LocalMusicFolderDto,
} from '@tunesync/shared';
import { api } from '../api';
import { useI18n, type TranslationKey } from '../lib/i18n';
import { LocalFolderReleaseIdentificationPane } from './LocalFolderReleaseIdentificationPane';
import { AlertBanner, Button, EmptyState, Modal } from './ui';

interface LocalFolderBrowserModalProps {
  folder: LocalMusicFolderDto;
  onClose: () => void;
  onOrganizeSelection: (handoff: LocalFolderOrganizeHandoff, isCurrent: () => boolean) => Promise<void>;
}

const ENTRY_PRESENTATION: Record<
  LocalFolderDirectoryEntryDto['kind'],
  { label: TranslationKey; icon: typeof File }
> = {
  DIRECTORY: { label: 'localFolders.browser.kind.directory', icon: Folder },
  FILE: { label: 'localFolders.browser.kind.file', icon: File },
  SYMLINK: { label: 'localFolders.browser.kind.symlink', icon: Link2 },
  OTHER: { label: 'localFolders.browser.kind.other', icon: FileQuestion },
};

export function LocalFolderBrowserModal(props: LocalFolderBrowserModalProps) {
  return <LocalFolderBrowserModalLifetime key={props.folder.id} {...props} />;
}

function LocalFolderBrowserModalLifetime({ folder, onClose, onOrganizeSelection }: LocalFolderBrowserModalProps) {
  const { t } = useI18n();
  const [relativePath, setRelativePath] = useState('');
  const [page, setPage] = useState(1);
  const [response, setResponse] = useState<LocalFolderDirectoryEntriesDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryVersion, setRetryVersion] = useState(0);
  const requestSequence = useRef(0);

  useEffect(() => {
    const sequence = ++requestSequence.current;
    let fallingBackToLastPage = false;
    setLoading(true);
    setError(null);
    void api.getLocalFolderEntries(folder.id, { relativePath, page })
      .then((result) => {
        if (sequence !== requestSequence.current) return;
        const lastPage = Math.max(1, Math.ceil(result.total / result.pageSize));
        if (page > lastPage) {
          fallingBackToLastPage = true;
          setPage(lastPage);
          return;
        }
        setResponse(result);
      })
      .catch((requestError: unknown) => {
        if (sequence !== requestSequence.current) return;
        setError(requestError instanceof Error ? requestError.message : String(requestError));
      })
      .finally(() => {
        if (sequence === requestSequence.current && !fallingBackToLastPage) setLoading(false);
      });
    return () => {
      if (sequence === requestSequence.current) requestSequence.current += 1;
    };
  }, [folder.id, relativePath, page, retryVersion]);

  const invalidateRequest = () => {
    requestSequence.current += 1;
  };
  const navigateToPage = (nextPage: number) => {
    invalidateRequest();
    setResponse(null);
    setError(null);
    setLoading(true);
    setPage(nextPage);
  };
  const navigateTo = (nextPath: string) => {
    invalidateRequest();
    setResponse(null);
    setError(null);
    setLoading(true);
    setPage(1);
    setRelativePath(nextPath);
  };
  const close = () => {
    invalidateRequest();
    onClose();
  };
  const total = response?.total ?? 0;
  const totalPages = Math.max(
    1,
    Math.ceil(total / (response?.pageSize ?? LOCAL_FOLDER_DIRECTORY_ENTRIES_PAGE_SIZE)),
  );
  const segments = relativePath ? relativePath.split('/') : [];

  return (
    <Modal
      open
      onClose={close}
      title={t('localFolders.browser.title', { name: folder.name })}
      size="xl"
    >
      <div className="space-y-4">
        <nav
          aria-label={t('localFolders.browser.root')}
          className="flex flex-wrap items-center gap-1 text-sm"
        >
          {relativePath === '' && page === 1 ? (
            <span aria-current="page" className="max-w-full truncate px-1 py-1 font-medium text-slate-800 dark:text-zinc-100">
              {folder.name || t('localFolders.browser.root')}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => navigateTo('')}
              className="max-w-full truncate rounded px-1 py-1 font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-zinc-800"
            >
              {folder.name || t('localFolders.browser.root')}
            </button>
          )}
          {segments.map((segment, index) => {
            const segmentPath = segments.slice(0, index + 1).join('/');
            const isCurrent = index === segments.length - 1;
            return (
              <span key={segmentPath} className="inline-flex min-w-0 items-center gap-1">
                <ChevronRight className="size-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                {isCurrent ? (
                  <span aria-current="page" className="max-w-full truncate px-1 py-1 font-medium text-slate-800 dark:text-zinc-100">
                    {segment}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => navigateTo(segmentPath)}
                    className="max-w-full truncate rounded px-1 py-1 text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-zinc-800"
                  >
                    {segment}
                  </button>
                )}
              </span>
            );
          })}
        </nav>

        <LocalFolderReleaseIdentificationPane
          key={relativePath}
          folderId={folder.id}
          relativePath={relativePath}
          onOrganizeSelection={onOrganizeSelection}
        />

        {error && (
          <AlertBanner
            tone="error"
            title={error}
            action={(
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  invalidateRequest();
                  setRetryVersion((current) => current + 1);
                }}
                loading={loading}
              >
                {!loading && <RefreshCw className="size-3.5" />}
                {t('localFolders.browser.retry')}
              </Button>
            )}
          />
        )}

        <div className="max-h-[52vh] min-h-40 overflow-y-auto rounded-xl border border-slate-200 dark:border-zinc-800">
          {loading && !response ? (
            <div role="status" className="py-10 text-center text-sm text-slate-500 dark:text-zinc-400">
              {t('localFolders.browser.loading')}
            </div>
          ) : response && response.entries.length === 0 ? (
            <EmptyState compact title={t('localFolders.browser.empty')} />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-zinc-800">
              {(response?.entries ?? []).map((entry) => {
                const presentation = ENTRY_PRESENTATION[entry.kind];
                const Icon = presentation.icon;
                const nextPath = relativePath ? `${relativePath}/${entry.name}` : entry.name;
                const contents = (
                  <>
                    <Icon className="size-4 shrink-0 text-slate-500 dark:text-zinc-400" aria-hidden="true" />
                    <span className="min-w-0 flex-1 break-all text-left text-sm text-slate-800 dark:text-zinc-100">
                      {entry.name}
                    </span>
                    <span className="shrink-0 text-xs text-slate-500 dark:text-zinc-400">
                      {t(presentation.label)}
                    </span>
                    {entry.kind === 'DIRECTORY' && (
                      <ChevronRight className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
                    )}
                  </>
                );
                return entry.kind === 'DIRECTORY' ? (
                  <button
                    key={entry.name}
                    type="button"
                    onClick={() => navigateTo(nextPath)}
                    className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-zinc-800/70"
                  >
                    {contents}
                  </button>
                ) : (
                  <div key={entry.name} className="flex items-center gap-3 px-3 py-2.5">
                    {contents}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-zinc-400">
            {t('localFolders.browser.total', { total })}
            {response && <span className="ml-3">{t('localFolders.browser.page', { page, totalPages })}</span>}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={loading || page <= 1}
              onClick={() => navigateToPage(page - 1)}
            >
              <ChevronLeft className="size-3.5" />
              {t('localFolders.browser.previous')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={loading || page >= totalPages}
              onClick={() => navigateToPage(page + 1)}
            >
              {t('localFolders.browser.next')}
              <ChevronRight className="size-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
