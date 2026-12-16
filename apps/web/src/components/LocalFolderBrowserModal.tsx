import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, File, FileQuestion, Folder, Link2, RefreshCw } from 'lucide-react';
import type {
  LocalFolderDirectoryEntriesDto,
  LocalFolderDirectoryEntryDto,
  LocalMusicFolderDto,
} from '@tunesync/shared';
import { api } from '../api';
import { useI18n, type TranslationKey } from '../lib/i18n';
import { AlertBanner, Button, EmptyState, Modal } from './ui';

interface LocalFolderBrowserModalProps {
  folder: LocalMusicFolderDto;
  onClose: () => void;
}

function entryKindLabel(entry: LocalFolderDirectoryEntryDto, t: (key: TranslationKey) => string): string {
  switch (entry.kind) {
    case 'DIRECTORY':
      return t('localFolders.browser.kind.directory');
    case 'FILE':
      return t('localFolders.browser.kind.file');
    case 'SYMLINK':
      return t('localFolders.browser.kind.symlink');
    case 'OTHER':
      return t('localFolders.browser.kind.other');
  }
  return t('localFolders.browser.kind.other');
}

function entryIcon(entry: LocalFolderDirectoryEntryDto) {
  if (entry.kind === 'DIRECTORY') return Folder;
  if (entry.kind === 'SYMLINK') return Link2;
  if (entry.kind === 'OTHER') return FileQuestion;
  return File;
}

export function LocalFolderBrowserModal({ folder, onClose }: LocalFolderBrowserModalProps) {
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
    setLoading(true);
    setError(null);
    void api.getLocalFolderEntries(folder.id, { relativePath, page })
      .then((result) => {
        if (sequence !== requestSequence.current) return;
        const lastPage = Math.max(1, Math.ceil(result.total / result.pageSize));
        if (page > lastPage) {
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
        if (sequence === requestSequence.current) setLoading(false);
      });
    return () => {
      if (sequence === requestSequence.current) requestSequence.current += 1;
    };
  }, [folder.id, relativePath, page, retryVersion]);

  const navigateTo = (nextPath: string) => {
    setResponse(null);
    setError(null);
    setLoading(true);
    setPage(1);
    setRelativePath(nextPath);
  };
  const navigateToPage = (nextPage: number) => {
    setResponse(null);
    setError(null);
    setLoading(true);
    setPage(nextPage);
  };
  const total = response?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / (response?.pageSize ?? 100)));
  const segments = relativePath ? relativePath.split('/') : [];

  return (
    <Modal
      open
      onClose={onClose}
      title={t('localFolders.browser.title', { name: folder.name })}
      size="xl"
    >
      <div className="space-y-4">
        <nav
          aria-label={t('localFolders.browser.root')}
          className="flex flex-wrap items-center gap-1 text-sm"
        >
          <button
            type="button"
            onClick={() => navigateTo('')}
            aria-current={relativePath ? undefined : 'page'}
            className="max-w-full truncate rounded px-1 py-1 font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-zinc-800"
          >
            {folder.name || t('localFolders.browser.root')}
          </button>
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

        {error && (
          <AlertBanner
            tone="error"
            title={error}
            action={(
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setRetryVersion((current) => current + 1)}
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
                const Icon = entryIcon(entry);
                const nextPath = relativePath ? `${relativePath}/${entry.name}` : entry.name;
                const contents = (
                  <>
                    <Icon className="size-4 shrink-0 text-slate-500 dark:text-zinc-400" aria-hidden="true" />
                    <span className="min-w-0 flex-1 break-all text-left text-sm text-slate-800 dark:text-zinc-100">
                      {entry.name}
                    </span>
                    <span className="shrink-0 text-xs text-slate-500 dark:text-zinc-400">
                      {entryKindLabel(entry, t)}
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
