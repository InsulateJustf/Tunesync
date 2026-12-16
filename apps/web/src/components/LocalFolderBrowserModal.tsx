import { useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, ExternalLink, File, FileQuestion, Folder, Link2, Music2, RefreshCw } from 'lucide-react';
import {
  LOCAL_FOLDER_DIRECTORY_ENTRIES_PAGE_SIZE,
  type LocalFolderDirectoryEntriesDto,
  type LocalFolderDirectoryEntryDto,
  type LocalFolderReleaseIdentificationDto,
  type LocalMusicFolderDto,
} from '@tunesync/shared';
import { api } from '../api';
import { useI18n, type TranslationKey } from '../lib/i18n';
import { AlertBanner, Button, EmptyState, Modal } from './ui';

interface LocalFolderBrowserModalProps {
  folder: LocalMusicFolderDto;
  onClose: () => void;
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

export function LocalFolderBrowserModal({ folder, onClose }: LocalFolderBrowserModalProps) {
  const { t } = useI18n();
  const [relativePath, setRelativePath] = useState('');
  const [page, setPage] = useState(1);
  const [response, setResponse] = useState<LocalFolderDirectoryEntriesDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryVersion, setRetryVersion] = useState(0);
  const requestSequence = useRef(0);
  const [releaseIdentification, setReleaseIdentification] = useState<LocalFolderReleaseIdentificationDto | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [releaseLoading, setReleaseLoading] = useState(false);
  const [selectedMbid, setSelectedMbid] = useState<string | null>(null);
  const releaseRequestSequence = useRef(0);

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
  const clearReleaseIdentification = () => {
    releaseRequestSequence.current += 1;
    setReleaseIdentification(null);
    setReleaseError(null);
    setReleaseLoading(false);
    setSelectedMbid(null);
  };
  const identifyRelease = async (groupKey?: string, preserveGroups = false) => {
    const requestId = ++releaseRequestSequence.current;
    const previous = releaseIdentification;
    setReleaseError(null);
    setSelectedMbid(null);
    setReleaseLoading(true);
    setReleaseIdentification(preserveGroups && previous
      ? { ...previous, groupKey: groupKey ?? null, lookupStatus: 'NOT_REQUESTED', candidates: [], nextOffset: null }
      : null);
    try {
      const result = await api.identifyLocalFolderRelease(folder.id, {
        relativePath,
        ...(groupKey ? { groupKey } : {}),
      });
      if (requestId === releaseRequestSequence.current) setReleaseIdentification(result);
    } catch (requestError) {
      if (requestId === releaseRequestSequence.current) {
        setReleaseError(requestError instanceof Error ? requestError.message : String(requestError));
      }
    } finally {
      if (requestId === releaseRequestSequence.current) setReleaseLoading(false);
    }
  };
  const navigateTo = (nextPath: string) => {
    invalidateRequest();
    setResponse(null);
    setError(null);
    setLoading(true);
    setPage(1);
    if (nextPath !== relativePath) clearReleaseIdentification();
    setRelativePath(nextPath);
  };
  const close = () => {
    clearReleaseIdentification();
    onClose();
  };
  const activeReleaseGroup = releaseIdentification?.groups.find(
    (group) => group.groupKey === releaseIdentification.groupKey,
  ) ?? null;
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

        <section className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-zinc-800" aria-labelledby="local-folder-release-identification-title">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 id="local-folder-release-identification-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-zinc-100">
                <Music2 className="size-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                {t('localFolders.browser.identifyTitle')}
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400">
                {t('localFolders.browser.identifyDescription')}
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              loading={releaseLoading}
              onClick={() => void identifyRelease(
                releaseIdentification?.groupKey ?? undefined,
                Boolean(releaseIdentification?.groupKey),
              )}
            >
              {!releaseLoading && <RefreshCw className="size-3.5" />}
              {t(releaseIdentification ? 'localFolders.browser.reidentify' : 'localFolders.browser.identify')}
            </Button>
          </div>

          {releaseError && <AlertBanner tone="error" title={releaseError} />}
          {releaseLoading && (
            <p role="status" className="text-sm text-slate-500 dark:text-zinc-400">
              {t('localFolders.browser.identifying')}
            </p>
          )}
          {releaseIdentification && (
            <div className="space-y-3">
              {releaseIdentification.groups.length === 0 && releaseIdentification.unidentifiedAudioCount === 0 && (
                <p role="status" className="text-sm text-slate-600 dark:text-zinc-300">
                  {t('localFolders.browser.noAudio')}
                </p>
              )}
              {releaseIdentification.groups.length === 0 && releaseIdentification.unidentifiedAudioCount > 0 && (
                <div role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                  {t('localFolders.browser.insufficientTags', { count: releaseIdentification.unidentifiedAudioCount })}
                </div>
              )}
              {releaseIdentification.unidentifiedAudioCount > 0 && releaseIdentification.groups.length > 0 && (
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  {t('localFolders.browser.unidentifiedAudioCount', { count: releaseIdentification.unidentifiedAudioCount })}
                </p>
              )}
              {releaseIdentification.untaggedArtistAlbums.length > 0 && (
                <div className="text-xs text-slate-600 dark:text-zinc-300">
                  <p className="font-medium">{t('localFolders.browser.untaggedArtistAlbums')}</p>
                  <ul className="mt-1 list-inside list-disc break-words">
                    {releaseIdentification.untaggedArtistAlbums.map((album) => <li key={album}>{album}</li>)}
                  </ul>
                </div>
              )}
              {releaseIdentification.groups.length > 1 && (
                <div className="space-y-2">
                  {releaseIdentification.lookupStatus === 'NOT_REQUESTED' && (
                    <p role="status" className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900 dark:bg-blue-950/30 dark:text-blue-200">
                      {t('localFolders.browser.multipleReleases')}
                    </p>
                  )}
                  <p className="text-xs font-medium text-slate-600 dark:text-zinc-300">
                    {t('localFolders.browser.groupsTitle')}
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {releaseIdentification.groups.map((group) => {
                      const isActive = group.groupKey === releaseIdentification.groupKey;
                      return (
                        <button
                          key={group.groupKey}
                          type="button"
                          aria-pressed={isActive}
                          onClick={() => void identifyRelease(group.groupKey, true)}
                          className={`min-w-0 rounded-lg border p-3 text-left transition-colors ${isActive
                            ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30'
                            : 'border-slate-200 hover:bg-slate-50 dark:border-zinc-700 dark:hover:bg-zinc-800'}`}
                        >
                          <span className="block break-words text-sm font-medium text-slate-900 dark:text-zinc-100">
                            {group.album}
                          </span>
                          <span className="mt-1 block break-words text-xs text-slate-600 dark:text-zinc-300">
                            {group.artist}
                          </span>
                          <span className="mt-1 block text-xs text-slate-500 dark:text-zinc-400">
                            {t('localFolders.browser.groupTrackCount', { count: group.fileCount })}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {activeReleaseGroup && (
                <div className="rounded-lg bg-slate-50 p-3 dark:bg-zinc-900">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                        {t('localFolders.browser.localRelease')}
                      </p>
                      <p className="break-words text-sm font-semibold text-slate-900 dark:text-zinc-100">
                        {activeReleaseGroup.album}
                      </p>
                      <p className="break-words text-sm text-slate-700 dark:text-zinc-300">
                        {activeReleaseGroup.artist}
                      </p>
                    </div>
                    <span className="text-xs text-slate-500 dark:text-zinc-400">
                      {t('localFolders.browser.groupTrackCount', { count: activeReleaseGroup.fileCount })}
                    </span>
                  </div>
                  {releaseIdentification.lookupStatus === 'MATCHES' && (
                    <p className="mt-2 text-sm text-blue-800 dark:text-blue-200">
                      {t('localFolders.browser.status.matches', { count: releaseIdentification.candidates.length })}
                    </p>
                  )}
                  {releaseIdentification.lookupStatus === 'NO_MATCH' && (
                    <p role="status" className="mt-2 text-sm text-slate-700 dark:text-zinc-300">
                      {t('localFolders.browser.status.noMatch')}
                      <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-xs dark:bg-zinc-700">
                        {t('localFolders.browser.releaseType.UNKNOWN')}
                      </span>
                    </p>
                  )}
                  {releaseIdentification.lookupStatus === 'UNAVAILABLE' && (
                    <p role="status" className="mt-2 text-sm text-amber-800 dark:text-amber-200">
                      {t('localFolders.browser.status.unavailable')}
                      <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-xs dark:bg-zinc-700">
                        {t('localFolders.browser.releaseType.UNKNOWN')}
                      </span>
                    </p>
                  )}
                </div>
              )}
              {releaseIdentification.lookupStatus === 'MATCHES' && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-slate-600 dark:text-zinc-300">
                    {t('localFolders.browser.candidatesTitle')}
                  </p>
                  {releaseIdentification.candidates.map((candidate) => {
                    const isSelected = selectedMbid === candidate.mbid;
                    return (
                      <article
                        key={candidate.mbid}
                        className={`min-w-0 rounded-lg border p-3 ${isSelected
                          ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/20'
                          : 'border-slate-200 dark:border-zinc-700'}`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <h3 className="break-words text-sm font-semibold text-slate-900 dark:text-zinc-100">
                              {candidate.title}
                            </h3>
                            <p className="mt-1 break-words text-sm text-slate-700 dark:text-zinc-300">
                              {candidate.artist}
                            </p>
                          </div>
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            onClick={() => setSelectedMbid(candidate.mbid)}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-blue-300 px-2.5 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-200 dark:hover:bg-blue-950/40"
                          >
                            {isSelected && <Check className="size-3.5" aria-hidden="true" />}
                            {t(isSelected ? 'localFolders.browser.selectedRelease' : 'localFolders.browser.selectRelease')}
                          </button>
                        </div>
                        <dl className="mt-3 grid gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
                          <div className="min-w-0">
                            <dt className="text-slate-500 dark:text-zinc-400">{t('localFolders.browser.releaseType.label')}</dt>
                            <dd className="break-words text-slate-800 dark:text-zinc-200">
                              {t(`localFolders.browser.releaseType.${candidate.type}`)}
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-slate-500 dark:text-zinc-400">{t('localFolders.browser.releaseDate')}</dt>
                            <dd className="break-words text-slate-800 dark:text-zinc-200">
                              {candidate.date ?? t('localFolders.browser.notAvailable')}
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-slate-500 dark:text-zinc-400">{t('localFolders.browser.releaseCountry')}</dt>
                            <dd className="break-words text-slate-800 dark:text-zinc-200">
                              {candidate.country ?? t('localFolders.browser.notAvailable')}
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-slate-500 dark:text-zinc-400">{t('localFolders.browser.releaseFormats')}</dt>
                            <dd className="break-words text-slate-800 dark:text-zinc-200">
                              {candidate.formats.length > 0 ? candidate.formats.join(', ') : t('localFolders.browser.notAvailable')}
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-slate-500 dark:text-zinc-400">{t('localFolders.browser.releaseTrackCount')}</dt>
                            <dd className="break-words text-slate-800 dark:text-zinc-200">
                              {candidate.trackCount === null ? t('localFolders.browser.notAvailable') : candidate.trackCount}
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-slate-500 dark:text-zinc-400">{t('localFolders.browser.releaseDisambiguation')}</dt>
                            <dd className="break-words text-slate-800 dark:text-zinc-200">
                              {candidate.disambiguation ?? t('localFolders.browser.notAvailable')}
                            </dd>
                          </div>
                        </dl>
                        <a
                          href={`https://musicbrainz.org/release/${candidate.mbid}`}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-3 inline-flex max-w-full items-center gap-1.5 break-all text-xs font-medium text-blue-700 hover:underline dark:text-blue-300"
                        >
                          {t('localFolders.browser.openMusicBrainz')}
                          <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                        </a>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>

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
