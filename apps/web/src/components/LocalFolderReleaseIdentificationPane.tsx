import { useEffect, useRef, useState } from 'react';
import { Check, FolderOpen, Music2, RefreshCw } from 'lucide-react';
import type { LocalFolderOrganizeHandoff, LocalFolderReleaseIdentificationDto } from '@tunesync/shared';
import { api } from '../api';
import { useI18n } from '../lib/i18n';
import { MusicBrainzReleaseLink } from './MusicBrainzReleaseLink';
import { AlertBanner, Button } from './ui';

interface LocalFolderReleaseIdentificationPaneProps {
  folderId: string;
  relativePath: string;
  onOrganizeSelection: (handoff: LocalFolderOrganizeHandoff, isCurrent: () => boolean) => Promise<void>;
}

function isConflictError(error: unknown): error is Error & { status: 409 } {
  return error instanceof Error && 'status' in error && error.status === 409;
}

export function LocalFolderReleaseIdentificationPane({
  folderId,
  relativePath,
  onOrganizeSelection,
}: LocalFolderReleaseIdentificationPaneProps) {
  const { t } = useI18n();
  const [releaseIdentification, setReleaseIdentification] = useState<LocalFolderReleaseIdentificationDto | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [releaseLoading, setReleaseLoading] = useState(false);
  const [releasePageLoading, setReleasePageLoading] = useState(false);
  const [paginationError, setPaginationError] = useState<string | null>(null);
  const [selectedMbid, setSelectedMbid] = useState<string | null>(null);
  const [preparingOrganize, setPreparingOrganize] = useState(false);
  const releaseRequestSequence = useRef(0);
  const mounted = useRef(true);
  const activeLocalTagGroup = releaseIdentification?.groups.find(
    (tagGroup) => tagGroup.groupKey === releaseIdentification.groupKey,
  ) ?? null;
  const selectedCandidate = releaseIdentification?.candidates.find(({ mbid }) => mbid === selectedMbid) ?? null;
  const resetStaleReleaseCandidates = () => {
    setReleaseIdentification(null);
    setSelectedMbid(null);
  };
  const activeSelectionIdentity = JSON.stringify([
    folderId,
    relativePath,
    activeLocalTagGroup?.groupKey ?? null,
    activeLocalTagGroup?.snapshot ?? null,
    selectedMbid,
  ]);
  const activeSelectionIdentityRef = useRef(activeSelectionIdentity);
  activeSelectionIdentityRef.current = activeSelectionIdentity;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      releaseRequestSequence.current += 1;
    };
  }, []);

  const identifyRelease = async (groupKey?: string, preserveGroups = false) => {
    const requestId = ++releaseRequestSequence.current;
    const previous = releaseIdentification;
    setReleaseError(null);
    setPaginationError(null);
    setReleasePageLoading(false);
    setSelectedMbid(null);
    setReleaseLoading(true);
    setReleaseIdentification(preserveGroups && previous
      ? { ...previous, groupKey: groupKey ?? null, lookupStatus: 'NOT_REQUESTED', candidates: [], nextOffset: null }
      : null);
    try {
      const result = await api.identifyLocalFolderRelease(folderId, {
        relativePath,
        offset: 0,
        ...(groupKey ? { groupKey } : {}),
      });
      if (requestId === releaseRequestSequence.current) setReleaseIdentification(result);
    } catch (requestError) {
      if (requestId !== releaseRequestSequence.current) return;
      if (isConflictError(requestError)) resetStaleReleaseCandidates();
      setReleaseError(requestError instanceof Error ? requestError.message : String(requestError));
    } finally {
      if (requestId === releaseRequestSequence.current) setReleaseLoading(false);
    }
  };

  const prepareCurrentGroup = async (
    releaseOverride?: LocalFolderOrganizeHandoff['releaseOverride'],
  ) => {
    const group = activeLocalTagGroup;
    if (!group || !releaseIdentification || preparingOrganize || releasePageLoading) return;
    if (!releaseOverride && releaseIdentification.lookupStatus !== 'NO_MATCH' && releaseIdentification.lookupStatus !== 'UNAVAILABLE') {
      return;
    }

    const requestId = ++releaseRequestSequence.current;
    const selectionIdentity = activeSelectionIdentity;
    const isCurrent = () => mounted.current &&
      requestId === releaseRequestSequence.current &&
      activeSelectionIdentityRef.current === selectionIdentity;
    setReleaseError(null);
    setPreparingOrganize(true);
    try {
      const selection = await api.prepareLocalFolderReleaseOrganize(folderId, {
        relativePath,
        groupKey: group.groupKey,
        snapshot: group.snapshot,
      });
      if (!isCurrent()) return;
      await onOrganizeSelection({
        ...selection,
        source: 'release',
        ...(releaseOverride ? { releaseOverride } : {}),
      }, isCurrent);
    } catch (requestError) {
      if (isCurrent()) {
        setReleaseError(requestError instanceof Error ? requestError.message : String(requestError));
      }
    } finally {
      if (isCurrent()) setPreparingOrganize(false);
    }
  };

  const prepareSelectedRelease = () => {
    if (!selectedCandidate) return;
    const candidate = selectedCandidate;
    const year = candidate.date?.match(/^(\d{4})(?:-|$)/)?.[1] ?? null;
    return prepareCurrentGroup({
      mbid: candidate.mbid,
      title: candidate.title,
      artist: candidate.artist,
      year,
    });
  };

  const loadMoreReleases = async () => {
    const current = releaseIdentification;
    const currentTagGroup = activeLocalTagGroup;
    if (!current || !currentTagGroup || current.nextOffset === null || preparingOrganize || releasePageLoading) return;

    const requestId = ++releaseRequestSequence.current;
    setReleaseError(null);
    setPaginationError(null);
    setReleasePageLoading(true);
    try {
      const result = await api.identifyLocalFolderRelease(folderId, {
        relativePath,
        groupKey: currentTagGroup.groupKey,
        snapshot: currentTagGroup.snapshot,
        offset: current.nextOffset,
      });
      if (requestId !== releaseRequestSequence.current) return;

      const resultGroup = result.groups.find((tagGroup) => tagGroup.groupKey === currentTagGroup.groupKey);
      if (
        result.groupKey !== currentTagGroup.groupKey ||
        !resultGroup ||
        resultGroup.snapshot !== currentTagGroup.snapshot
      ) {
        resetStaleReleaseCandidates();
        setReleaseError(t('localFolders.browser.snapshotChanged'));
        return;
      }
      if (result.lookupStatus === 'UNAVAILABLE') {
        setPaginationError(t('localFolders.browser.pageUnavailable'));
        return;
      }
      if (result.lookupStatus === 'NO_MATCH') {
        setReleaseIdentification((previous) => previous ? { ...previous, nextOffset: null } : previous);
        return;
      }

      setReleaseIdentification((previous) => {
        if (!previous || previous.groupKey !== currentTagGroup.groupKey) return previous;
        const seenMbids = new Set(previous.candidates.map((candidate) => candidate.mbid));
        const candidates = [...previous.candidates];
        for (const candidate of result.candidates) {
          if (seenMbids.has(candidate.mbid)) continue;
          seenMbids.add(candidate.mbid);
          candidates.push(candidate);
        }
        return { ...previous, lookupStatus: 'MATCHES', candidates, nextOffset: result.nextOffset };
      });
    } catch (requestError) {
      if (requestId !== releaseRequestSequence.current) return;
      if (isConflictError(requestError)) {
        resetStaleReleaseCandidates();
        setReleaseError(requestError.message);
      } else {
        setPaginationError(t('localFolders.browser.pageUnavailable'));
      }
    } finally {
      if (requestId === releaseRequestSequence.current) setReleasePageLoading(false);
    }
  };

  return (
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
          disabled={preparingOrganize}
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
              {releaseIdentification.lookupStatus === 'NOT_REQUESTED' &&
                !releaseIdentification.groupKey && !releaseLoading && !releaseError && (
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
                      disabled={preparingOrganize}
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
          {activeLocalTagGroup && (
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-zinc-900">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                    {t('localFolders.browser.localRelease')}
                  </p>
                  <p className="break-words text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    {activeLocalTagGroup.album}
                  </p>
                  <p className="break-words text-sm text-slate-700 dark:text-zinc-300">
                    {activeLocalTagGroup.artist}
                  </p>
                </div>
                <span className="text-xs text-slate-500 dark:text-zinc-400">
                  {t('localFolders.browser.groupTrackCount', { count: activeLocalTagGroup.fileCount })}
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
              {releaseIdentification.lookupStatus === 'NO_MATCH' || releaseIdentification.lookupStatus === 'UNAVAILABLE' ? (
                <Button
                  variant="primary"
                  size="sm"
                  loading={preparingOrganize}
                  disabled={releasePageLoading}
                  onClick={() => void prepareCurrentGroup()}
                >
                  {!preparingOrganize && <FolderOpen className="size-3.5" aria-hidden="true" />}
                  {t('localFolders.browser.organizeLocalRelease')}
                </Button>
              ) : null}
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
                        disabled={preparingOrganize}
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
                    <MusicBrainzReleaseLink
                      mbid={candidate.mbid}
                      className="mt-3 inline-flex max-w-full items-center gap-1.5 break-all text-xs font-medium text-blue-700 hover:underline dark:text-blue-300"
                    >
                      {t('localFolders.browser.openMusicBrainz')}
                    </MusicBrainzReleaseLink>
                  </article>
                );
              })}
              {selectedCandidate && (
                <div className="border-t border-slate-200 pt-3 dark:border-zinc-700">
                  <Button
                    variant="primary"
                    size="sm"
                    loading={preparingOrganize}
                    disabled={releasePageLoading}
                    onClick={() => void prepareSelectedRelease()}
                  >
                    {!preparingOrganize && <FolderOpen className="size-3.5" aria-hidden="true" />}
                    {t('localFolders.browser.organizeSelectedRelease')}
                  </Button>
                </div>
              )}
              {releaseIdentification.nextOffset !== null && (
                <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-zinc-700">
                  {paginationError && (
                    <p role="status" className="text-sm text-amber-800 dark:text-amber-200">
                      {paginationError}
                    </p>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={releasePageLoading}
                    disabled={preparingOrganize}
                    onClick={() => void loadMoreReleases()}
                  >
                    {t(paginationError
                      ? 'localFolders.browser.retryReleasePage'
                      : 'localFolders.browser.loadMoreReleases')}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
