import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileUp,
  FolderOpen,
  HardDrive,
  KeyRound,
  Link2,
  ListMusic,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  isVideoPlatform,
  type DiscogsFolderDto,
  type DiscogsSource,
  type MatchCandidate,
  type ParsedTransferTrack,
  type Platform,
  type PlatformAccountDto,
  type PlaylistSummary,
  type TrackVersionType,
  type TransferCommitResultDto,
  type TransferExportFormat,
  type TransferExportResultDto,
  type TransferFileFormat,
  type TransferMatchItemDto,
  type TransferMatchResultDto,
  type TransferMatchStatus,
  type TransferParseResultDto,
  type TransferTextOrder,
  type VersionPolicy,
  type VideoMatchOptions,
} from '@tunesync/shared';
import { api } from '../api';
import discogsPng from '../assets/discogs.png';
import musicBrainzSvg from '../assets/musicbrainz.svg';
import {
  formatDuration,
  getPlatformLabel,
  PlatformBadge,
  VersionBadge,
} from '../components/Badges';
import { localizeAlertMessage, localizeMatchReason, useI18n, type TranslationKey } from '../lib/i18n';
import { PlatformLogo } from '../components/PlatformLogos';
import { TrackOpenLinks } from '../components/TrackOpenLinks';
import {
  DEFAULT_VIDEO_MATCH_OPTIONS,
  VideoMatchOptionsPanel,
} from '../components/VideoMatchOptionsPanel';
import { VideoEmbedPlayer, type VideoEmbedTarget } from '../components/VideoEmbedPlayer';
import { LocalMusicFolderPanel } from '../components/LocalMusicFolderPanel';
import {
  AlertBanner,
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  EmptyState,
  FormField,
  Input,
  Modal,
  PageHeader,
  Pill,
  SegmentedControl,
  Select,
  Switch,
  Textarea,
  cn,
  type SelectOption,
  type SemanticTone,
} from '../components/ui';

interface PlaylistTransferPageProps {
  accounts: PlatformAccountDto[];
  onNotify: (msg: string, isError?: boolean) => void;
}

type MainTab = 'import' | 'export' | 'local_folders';
type LocalMusicFolderView = 'manage' | 'dedup' | 'organize' | 'history';
type ImportSourceMode = 'file' | 'link' | 'discogs';
type TargetPlaylistMode = 'existing' | 'new';
type ExportSourceMode = 'account' | 'link' | 'parsed';
type MatchFilter = 'ALL' | TransferMatchStatus;

const CORE_PLATFORMS: Platform[] = [
  'qqmusic',
  'netease',
  'spotify',
  'apple_music',
  'youtube_music',
  'tidal',
  'deezer',
  'qobuz',
  'bilibili',
  'youtube',
];

function isPublicOnlyAccount(acc: PlatformAccountDto | null | undefined): boolean {
  return Boolean(
    acc &&
      (acc.platform === 'qqmusic' ||
        acc.platform === 'netease' ||
        acc.platform === 'youtube_music' ||
        acc.platform === 'deezer' ||
        acc.platform === 'bilibili' ||
        acc.platform === 'youtube') &&
      acc.authMode === 'public_only',
  );
}

const FILE_FORMAT_LABELS: Array<{ value: TransferFileFormat; key: TranslationKey }> = [
  { value: 'auto', key: 'transfer.fileFormat.auto' },
  { value: 'm3u8', key: 'transfer.fileFormat.m3u8' },
  { value: 'xml', key: 'transfer.fileFormat.xml' },
  { value: 'csv', key: 'transfer.fileFormat.csv' },
  { value: 'txt', key: 'transfer.fileFormat.txt' },
];

const TEXT_ORDER_LABELS: Array<{ value: TransferTextOrder; key: TranslationKey }> = [
  { value: 'title_artist', key: 'transfer.textOrder.title_artist' },
  { value: 'artist_title', key: 'transfer.textOrder.artist_title' },
];

const VERSION_POLICY_LABELS: Array<{ value: VersionPolicy; key: TranslationKey }> = [
  { value: 'PREFER_STUDIO', key: 'badges.versionPolicy.PREFER_STUDIO.label' },
  { value: 'KEEP_ORIGINAL', key: 'badges.versionPolicy.KEEP_ORIGINAL.label' },
  { value: 'PREFER_LIVE', key: 'badges.versionPolicy.PREFER_LIVE.label' },
];

const DISCOGS_MAX_RELEASES_LABELS: Array<{ value: string; key: TranslationKey }> = [
  { value: '5', key: 'transfer.discogsMax.5' },
  { value: '15', key: 'transfer.discogsMax.15' },
  { value: '30', key: 'transfer.discogsMax.30' },
  { value: '50', key: 'transfer.discogsMax.50' },
];

const VERSION_SHORT_LABELS: Record<TrackVersionType, TranslationKey> = {
  STUDIO: 'transfer.versionShort.STUDIO',
  LIVE: 'transfer.versionShort.LIVE',
  ACOUSTIC: 'transfer.versionShort.ACOUSTIC',
  REMIX: 'transfer.versionShort.REMIX',
  INSTRUMENTAL: 'transfer.versionShort.INSTRUMENTAL',
  UNKNOWN: 'transfer.versionShort.UNKNOWN',
};

const MATCH_STATUS_META: Record<
  TransferMatchStatus,
  { key: TranslationKey; tone: SemanticTone }
> = {
  MATCHED: { key: 'transfer.matchStatus.MATCHED', tone: 'success' },
  ALREADY_EXISTS: { key: 'transfer.matchStatus.ALREADY_EXISTS', tone: 'info' },
  NEEDS_REVIEW: { key: 'transfer.matchStatus.NEEDS_REVIEW', tone: 'warning' },
  NOT_FOUND: { key: 'transfer.matchStatus.NOT_FOUND', tone: 'error' },
};

const EXPORT_FORMAT_CARDS: Array<{
  value: TransferExportFormat;
  titleKey: TranslationKey;
  descKey: TranslationKey;
  icon: typeof ListMusic;
}> = [
  {
    value: 'm3u8',
    titleKey: 'transfer.exportCard.m3u8.title',
    descKey: 'transfer.exportCard.m3u8.desc',
    icon: ListMusic,
  },
  {
    value: 'xml',
    titleKey: 'transfer.exportCard.xml.title',
    descKey: 'transfer.exportCard.xml.desc',
    icon: FileCode2,
  },
  {
    value: 'csv',
    titleKey: 'transfer.exportCard.csv.title',
    descKey: 'transfer.exportCard.csv.desc',
    icon: FileSpreadsheet,
  },
  {
    value: 'txt',
    titleKey: 'transfer.exportCard.txt.title',
    descKey: 'transfer.exportCard.txt.desc',
    icon: FileText,
  },
];

function getScoreTone(score: number): SemanticTone {
  if (score >= 0.8) return 'success';
  if (score >= 0.6) return 'info';
  return 'warning';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isCorePlatform(value: unknown): value is Platform {
  return typeof value === 'string' && (CORE_PLATFORMS as string[]).includes(value);
}

function triggerFileDownload(result: TransferExportResultDto): void {
  const blob = new Blob([result.content], {
    type: result.mimeType || 'text/plain;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = result.fileName || 'playlist.txt';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getInitialCandidateIndex(item: TransferMatchItemDto): number {
  if (item.candidates.length === 0) return -1;
  if (!item.selectedCandidate) return 0;
  const idx = item.candidates.findIndex(
    (c) => c.track.trackId === item.selectedCandidate?.track.trackId,
  );
  return idx >= 0 ? idx : 0;
}

function getActiveCandidate(
  item: TransferMatchItemDto,
  chosenIdx: number | undefined,
): MatchCandidate | null {
  if (item.candidates.length > 0) {
    const idx = chosenIdx !== undefined && chosenIdx >= 0 ? chosenIdx : getInitialCandidateIndex(item);
    return item.candidates[idx] ?? item.selectedCandidate ?? item.candidates[0] ?? null;
  }
  return item.selectedCandidate ?? null;
}

function tabFromLocation(): MainTab {
  const params = new URLSearchParams(window.location.search);
  const localView = params.get('localView');
  if (localView === 'manage' || localView === 'dedup' || localView === 'organize' || localView === 'history') {
    return 'local_folders';
  }
  const tab = params.get('transferTab');
  return tab === 'export' || tab === 'local_folders' ? tab : 'import';
}

function writeTransferTab(tab: MainTab, localView?: LocalMusicFolderView): void {
  const url = new URL(window.location.href);
  url.searchParams.set('transferTab', localView ? 'local_folders' : tab);
  if (localView) url.searchParams.set('localView', localView);
  else url.searchParams.delete('localView');
  window.history.pushState({}, '', `${url.pathname}${url.search}${url.hash}`);
}

export function PlaylistTransferPage({ accounts, onNotify }: PlaylistTransferPageProps) {
  const { t, isEn } = useI18n();
  const [activeTab, setActiveTab] = useState<MainTab>(tabFromLocation);
  const currentPagePath = useRef(window.location.pathname);
  const pageIsMounted = useRef(false);

  useEffect(() => {
    pageIsMounted.current = true;
    const onPopState = () => setActiveTab(tabFromLocation());
    window.addEventListener('popstate', onPopState);
    return () => {
      pageIsMounted.current = false;
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  // ==================== Import Tab State ====================
  const [importMode, setImportMode] = useState<ImportSourceMode>('file');
  const [fileName, setFileName] = useState('');
  const [fileSize, setFileSize] = useState<number | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [fileFormat, setFileFormat] = useState<TransferFileFormat>('auto');
  const [importTextOrder, setImportTextOrder] = useState<TransferTextOrder>('title_artist');
  const [textAreaExpanded, setTextAreaExpanded] = useState(true);
  const [draggingFile, setDraggingFile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [shareLinkInput, setShareLinkInput] = useState('');

  // Discogs Import State
  const [discogsSource, setDiscogsSource] = useState<DiscogsSource>('collection');
  const [discogsUsername, setDiscogsUsername] = useState('');
  const [discogsToken, setDiscogsToken] = useState('');
  const [discogsHasToken, setDiscogsHasToken] = useState(false);
  const [savingDiscogsSettings, setSavingDiscogsSettings] = useState(false);
  const [clearingDiscogsToken, setClearingDiscogsToken] = useState(false);
  const [discogsFolders, setDiscogsFolders] = useState<DiscogsFolderDto[]>([]);
  const [discogsFolderId, setDiscogsFolderId] = useState('0');
  const [loadingDiscogsFolders, setLoadingDiscogsFolders] = useState(false);
  const [discogsMaxReleases, setDiscogsMaxReleases] = useState('15');
  const [discogsReleaseUrl, setDiscogsReleaseUrl] = useState('');

  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parseResult, setParseResult] = useState<TransferParseResultDto | null>(null);
  const [selectedParsedIndices, setSelectedParsedIndices] = useState<number[]>([]);

  // Target platform configuration
  const writableAccounts = useMemo(
    () => accounts.filter((a) => !isPublicOnlyAccount(a)),
    [accounts],
  );
  const readOnlyAccountsCount = accounts.length - writableAccounts.length;

  const [targetAccountId, setTargetAccountId] = useState('');
  const [targetPlaylistMode, setTargetPlaylistMode] = useState<TargetPlaylistMode>('existing');
  const [targetPlaylists, setTargetPlaylists] = useState<PlaylistSummary[]>([]);
  const [loadingTargetPlaylists, setLoadingTargetPlaylists] = useState(false);
  const [targetPlaylistId, setTargetPlaylistId] = useState('');
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [versionPolicy, setVersionPolicy] = useState<VersionPolicy>('PREFER_STUDIO');
  const [videoMatchOptions, setVideoMatchOptions] = useState<VideoMatchOptions>(
    DEFAULT_VIDEO_MATCH_OPTIONS,
  );
  const [videoEmbedTarget, setVideoEmbedTarget] = useState<VideoEmbedTarget | null>(null);

  // Step 3: Match & Commit
  const [matching, setMatching] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [matchResult, setMatchResult] = useState<TransferMatchResultDto | null>(null);
  const [matchFilter, setMatchFilter] = useState<MatchFilter>('ALL');
  const [checkedMatchRows, setCheckedMatchRows] = useState<Record<number, boolean>>({});
  const [chosenCandidateIdx, setChosenCandidateIdx] = useState<Record<number, number>>({});
  const [committing, setCommitting] = useState(false);
  const [commitResult, setCommitResult] = useState<TransferCommitResultDto | null>(null);

  // Audio preview state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingPreviewUrl, setPlayingPreviewUrl] = useState<string | null>(null);

  // ==================== Export Tab State ====================
  const [exportSourceMode, setExportSourceMode] = useState<ExportSourceMode>('account');
  const [exportAccountId, setExportAccountId] = useState('');
  const [exportPlaylists, setExportPlaylists] = useState<PlaylistSummary[]>([]);
  const [loadingExportPlaylists, setLoadingExportPlaylists] = useState(false);
  const [exportPlaylistId, setExportPlaylistId] = useState('');

  const [exportLinkInput, setExportLinkInput] = useState('');
  const [exportParsingLink, setExportParsingLink] = useState(false);
  const [exportParsedResult, setExportParsedResult] = useState<TransferParseResultDto | null>(null);

  const [exportFormat, setExportFormat] = useState<TransferExportFormat>('m3u8');
  const [exportTextOrder, setExportTextOrder] = useState<TransferTextOrder>('title_artist');
  const [exportCleanVideoTitles, setExportCleanVideoTitles] = useState(true);
  const [exportingDownload, setExportingDownload] = useState(false);
  const [exportingPreview, setExportingPreview] = useState(false);
  const [exportPreview, setExportPreview] = useState<TransferExportResultDto | null>(null);

  const targetPlaylistsSeqRef = useRef(0);
  const exportPlaylistsSeqRef = useRef(0);

  // Audio preview helpers
  const stopPreviewAudio = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      audioRef.current = null;
    }
    setPlayingPreviewUrl(null);
  }, []);

  useEffect(() => {
    return () => {
      stopPreviewAudio();
    };
  }, [stopPreviewAudio]);

  // Load saved Discogs settings on mount
  const loadDiscogsSettings = useCallback(async () => {
    try {
      const s = await api.getDiscogsSettings();
      setDiscogsUsername(s.username || '');
      setDiscogsHasToken(Boolean(s.hasToken));
    } catch {
      // ignore initial load error
    }
  }, []);

  useEffect(() => {
    void loadDiscogsSettings();
  }, [loadDiscogsSettings]);

  const togglePreviewAudio = useCallback(
    (previewUrl: string) => {
      if (playingPreviewUrl === previewUrl) {
        stopPreviewAudio();
        return;
      }
      stopPreviewAudio();
      const audio = new Audio(previewUrl);
      audioRef.current = audio;
      setPlayingPreviewUrl(previewUrl);
      audio.onended = () => {
        setPlayingPreviewUrl((cur) => (cur === previewUrl ? null : cur));
      };
      audio.onerror = () => {
        setPlayingPreviewUrl((cur) => (cur === previewUrl ? null : cur));
        onNotify(
          t('common.audioPreviewIsCurrently'),
          true,
        );
      };
      void audio.play().catch(() => {
        setPlayingPreviewUrl((cur) => (cur === previewUrl ? null : cur));
        onNotify(
          t('common.browserBlockedOrFailed'),
          true,
        );
      });
    },
    [playingPreviewUrl, stopPreviewAudio, onNotify, t],
  );

  // Sync default writable target account
  useEffect(() => {
    if (writableAccounts.length === 0) {
      setTargetAccountId('');
      return;
    }
    if (!targetAccountId || !writableAccounts.some((a) => a.id === targetAccountId)) {
      setTargetAccountId(writableAccounts[0]!.id);
    }
  }, [writableAccounts, targetAccountId]);

  // Sync default export account
  useEffect(() => {
    if (accounts.length === 0) {
      setExportAccountId('');
      return;
    }
    if (!exportAccountId || !accounts.some((a) => a.id === exportAccountId)) {
      setExportAccountId(accounts[0]!.id);
    }
  }, [accounts, exportAccountId]);

  const selectedExportAccount = useMemo(
    () => accounts.find((a) => a.id === exportAccountId) ?? null,
    [accounts, exportAccountId],
  );
  const isExportAccountPublicOnly = isPublicOnlyAccount(selectedExportAccount);

  // Load target playlists for Import tab
  const loadTargetPlaylists = useCallback(
    async (accId: string, preferredPlaylistId?: string) => {
      const seq = ++targetPlaylistsSeqRef.current;
      if (!accId) {
        setTargetPlaylists([]);
        setTargetPlaylistId('');
        setLoadingTargetPlaylists(false);
        return;
      }
      setLoadingTargetPlaylists(true);
      try {
        const pls = await api.getPlaylists(accId);
        if (seq !== targetPlaylistsSeqRef.current) return;
        setTargetPlaylists(pls);
        if (preferredPlaylistId && pls.some((p) => p.id === preferredPlaylistId)) {
          setTargetPlaylistId(preferredPlaylistId);
        } else {
          setTargetPlaylistId(pls[0]?.id ?? '');
        }
      } catch (err) {
        if (seq !== targetPlaylistsSeqRef.current) return;
        setTargetPlaylists([]);
        setTargetPlaylistId('');
        onNotify(
          err instanceof Error
            ? err.message
            : t('common.failedToLoadTarget'),
          true,
        );
      } finally {
        if (seq === targetPlaylistsSeqRef.current) {
          setLoadingTargetPlaylists(false);
        }
      }
    },
    [onNotify, t],
  );

  useEffect(() => {
    if (!targetAccountId) {
      targetPlaylistsSeqRef.current += 1;
      setTargetPlaylists([]);
      setTargetPlaylistId('');
      setLoadingTargetPlaylists(false);
      return;
    }
    void loadTargetPlaylists(targetAccountId);
  }, [targetAccountId, loadTargetPlaylists]);

  // Load export playlists for Export tab
  const loadExportPlaylists = useCallback(
    async (accId: string) => {
      const seq = ++exportPlaylistsSeqRef.current;
      if (!accId) {
        setExportPlaylists([]);
        setExportPlaylistId('');
        setLoadingExportPlaylists(false);
        return;
      }
      setLoadingExportPlaylists(true);
      try {
        const pls = await api.getPlaylists(accId);
        if (seq !== exportPlaylistsSeqRef.current) return;
        setExportPlaylists(pls);
        setExportPlaylistId(pls[0]?.id ?? '');
      } catch (err) {
        if (seq !== exportPlaylistsSeqRef.current) return;
        setExportPlaylists([]);
        setExportPlaylistId('');
        onNotify(
          err instanceof Error
            ? err.message
            : t('transfer.failedToLoadExport'),
          true,
        );
      } finally {
        if (seq === exportPlaylistsSeqRef.current) {
          setLoadingExportPlaylists(false);
        }
      }
    },
    [onNotify, t],
  );

  useEffect(() => {
    if (activeTab !== 'export' || exportSourceMode !== 'account' || !exportAccountId) {
      return;
    }
    if (isExportAccountPublicOnly) {
      exportPlaylistsSeqRef.current += 1;
      setExportPlaylists([]);
      setExportPlaylistId('');
      setLoadingExportPlaylists(false);
      return;
    }
    void loadExportPlaylists(exportAccountId);
  }, [
    activeTab,
    exportSourceMode,
    exportAccountId,
    isExportAccountPublicOnly,
    loadExportPlaylists,
  ]);

  // Select options
  const fileFormatOptions = useMemo<SelectOption[]>(
    () => FILE_FORMAT_LABELS.map((item) => ({ value: item.value, label: t(item.key) })),
    [t],
  );

  const textOrderOptions = useMemo<SelectOption[]>(
    () => TEXT_ORDER_LABELS.map((item) => ({ value: item.value, label: t(item.key) })),
    [t],
  );

  const versionPolicyOptions = useMemo<SelectOption[]>(
    () => VERSION_POLICY_LABELS.map((item) => ({ value: item.value, label: t(item.key) })),
    [t],
  );

  const discogsMaxReleasesOptions = useMemo<SelectOption[]>(
    () =>
      DISCOGS_MAX_RELEASES_LABELS.map((item) => ({
        value: item.value,
        label: t(item.key),
      })),
    [t],
  );

  const writableAccountOptions = useMemo<SelectOption[]>(
    () =>
      writableAccounts.map((acc) => ({
        value: acc.id,
        label: `${getPlatformLabel(acc.platform, isEn)} · ${acc.displayName}`,
        icon: <PlatformLogo platform={acc.platform} className="size-3.5" />,
        badge: acc.healthStatus !== 'ACTIVE' ? t('common.error') : undefined,
      })),
    [writableAccounts, isEn, t],
  );

  const allAccountOptions = useMemo<SelectOption[]>(
    () =>
      accounts.map((acc) => ({
        value: acc.id,
        label: `${getPlatformLabel(acc.platform, isEn)} · ${acc.displayName}`,
        icon: <PlatformLogo platform={acc.platform} className="size-3.5" />,
        badge: isPublicOnlyAccount(acc)
          ? t('common.readOnly')
          : acc.healthStatus !== 'ACTIVE'
            ? t('common.error')
            : undefined,
      })),
    [accounts, isEn, t],
  );

  const targetPlaylistOptions = useMemo<SelectOption[]>(
    () =>
      targetPlaylists.map((pl) => ({
        value: pl.id,
        label: pl.name,
        badge:
          pl.trackCount !== undefined
            ? t('common.tracks', { plTrackCount: pl.trackCount })
            : undefined,
      })),
    [targetPlaylists, t],
  );

  const exportPlaylistOptions = useMemo<SelectOption[]>(
    () =>
      exportPlaylists.map((pl) => ({
        value: pl.id,
        label: pl.name,
        badge:
          pl.trackCount !== undefined
            ? t('common.tracks', { plTrackCount: pl.trackCount })
            : undefined,
      })),
    [exportPlaylists, t],
  );

  const discogsFolderOptions = useMemo<SelectOption[]>(() => {
    if (discogsFolders.length === 0) {
      return [{ value: '0', label: t('transfer.allReleases') }];
    }
    return discogsFolders.map((f) => ({
      value: String(f.id),
      label: f.id === 0 ? t('transfer.all', { fName: f.name }) : f.name,
      badge: t('transfer.items', { fCount: f.count }),
    }));
  }, [discogsFolders, t]);

  // ==================== File Upload Handlers ====================
  const handleFileLoaded = async (file: File) => {
    try {
      const text = await file.text();
      setFileName(file.name);
      setFileSize(file.size);
      setFileContent(text);
      setParseError(null);
      setTextAreaExpanded(false);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : t('transfer.failedToReadLocal'),
        true,
      );
    }
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void handleFileLoaded(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleFileLoaded(file);
    }
  };

  // ==================== Step 1: Parse Handlers ====================
  const applyParseResult = (res: TransferParseResultDto) => {
    stopPreviewAudio();
    setParseResult(res);
    setSelectedParsedIndices(res.tracks.map((track) => track.index));
    setNewPlaylistName(res.playlistName || t('transfer.importedPlaylist'));
    setMatchResult(null);
    setMatchError(null);
    setCommitResult(null);
    setCheckedMatchRows({});
    setChosenCandidateIdx({});
    setMatchFilter('ALL');
  };

  const handleParseFile = async (xmlPlaylistName?: string) => {
    if (!fileContent.trim()) {
      onNotify(
        t('transfer.pleaseSelectALocal'),
        true,
      );
      return;
    }
    setParsing(true);
    setParseError(null);
    try {
      const res = await api.parseTransferFile({
        content: fileContent,
        fileName: fileName || undefined,
        format: fileFormat,
        textOrder: importTextOrder,
        ...(xmlPlaylistName ? { xmlPlaylistName } : {}),
      });
      applyParseResult(res);
      onNotify(
        t('transfer.parsedTracks', { tracksLength: res.tracks.length, resDetectedFormat: res.detectedFormat.toUpperCase() }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setParseError(msg);
      onNotify(msg, true);
    } finally {
      setParsing(false);
    }
  };

  const handleImportLocalFolderTracks = (folderName: string, tracks: ParsedTransferTrack[]) => {
    if (
      !pageIsMounted.current ||
      window.location.pathname !== currentPagePath.current
    ) return;
    applyParseResult({
      sourceType: 'file',
      detectedFormat: 'local_folder',
      detectedPlatform: null,
      playlistName: folderName,
      tracks,
      warnings: [],
    });
    writeTransferTab('import');
    setActiveTab('import');
    onNotify(
      t('transfer.parsedTracks', {
        tracksLength: tracks.length,
        resDetectedFormat: 'LOCAL',
      }),
    );
  };

  const handleParseShareLink = async () => {
    if (!shareLinkInput.trim()) {
      onNotify(
        t('transfer.pleasePasteAMusic'),
        true,
      );
      return;
    }
    setParsing(true);
    setParseError(null);
    try {
      const res = await api.parseTransferLink(shareLinkInput.trim());
      applyParseResult(res);
      onNotify(
        t('transfer.parsedPublicPlaylistTracks', { resPlaylistName: res.playlistName, tracksLength: res.tracks.length }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setParseError(msg);
      onNotify(msg, true);
    } finally {
      setParsing(false);
    }
  };

  const handleSaveDiscogsSettings = async () => {
    setSavingDiscogsSettings(true);
    try {
      await api.saveDiscogsSettings({
        username: discogsUsername.trim(),
        token: discogsToken.trim() || undefined,
      });
      const fresh = await api.getDiscogsSettings();
      setDiscogsUsername(fresh.username || '');
      setDiscogsHasToken(Boolean(fresh.hasToken));
      setDiscogsToken('');
      onNotify(t('transfer.discogsCredentialsEncryptedAnd'));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSavingDiscogsSettings(false);
    }
  };

  const handleClearDiscogsToken = async () => {
    setClearingDiscogsToken(true);
    try {
      await api.saveDiscogsSettings({
        username: discogsUsername.trim(),
        clearToken: true,
      });
      const fresh = await api.getDiscogsSettings();
      setDiscogsUsername(fresh.username || '');
      setDiscogsHasToken(Boolean(fresh.hasToken));
      setDiscogsToken('');
      onNotify(t('transfer.clearedLocallySavedDiscogs'));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setClearingDiscogsToken(false);
    }
  };

  const handleLoadDiscogsFolders = async () => {
    if (!discogsUsername.trim()) {
      onNotify(
        t('transfer.pleaseEnterYourDiscogs'),
        true,
      );
      return;
    }
    setLoadingDiscogsFolders(true);
    setParseError(null);
    try {
      const res = await api.listDiscogsFolders({
        username: discogsUsername.trim(),
        token: discogsToken.trim() || undefined,
      });
      setDiscogsFolders(res.folders);
      if (res.folders.length > 0 && !res.folders.some((f) => String(f.id) === discogsFolderId)) {
        setDiscogsFolderId(String(res.folders[0]!.id));
      }
      onNotify(
        t('transfer.loadedDiscogsFolders', { foldersLength: res.folders.length }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setParseError(msg);
      onNotify(msg, true);
    } finally {
      setLoadingDiscogsFolders(false);
    }
  };

  const handleParseDiscogs = async () => {
    if (discogsSource === 'release') {
      if (!discogsReleaseUrl.trim()) {
        onNotify(
          t('transfer.pleaseEnterADiscogs'),
          true,
        );
        return;
      }
    } else if (!discogsUsername.trim()) {
      onNotify(t('transfer.pleaseEnterADiscogs2'), true);
      return;
    }

    setParsing(true);
    setParseError(null);
    try {
      const parsedMax = Number(discogsMaxReleases) || 15;
      const parsedFolderId = Number(discogsFolderId);
      const res = await api.parseDiscogs({
        source: discogsSource,
        username: discogsSource === 'release' ? undefined : discogsUsername.trim(),
        token: discogsToken.trim() || undefined,
        folderId:
          discogsSource === 'collection' && !Number.isNaN(parsedFolderId)
            ? parsedFolderId
            : undefined,
        releaseUrl: discogsSource === 'release' ? discogsReleaseUrl.trim() : undefined,
        maxReleases: discogsSource === 'release' ? undefined : parsedMax,
      });
      applyParseResult(res);
      onNotify(
        t('transfer.parsedDiscogsTracksTracks', { resPlaylistName: res.playlistName, tracksLength: res.tracks.length }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setParseError(msg);
      onNotify(msg, true);
    } finally {
      setParsing(false);
    }
  };

  // ==================== Step 2: Parsed Selection & Match ====================
  const selectedParsedSet = useMemo(() => new Set(selectedParsedIndices), [selectedParsedIndices]);
  const selectedParsedTracks = useMemo<ParsedTransferTrack[]>(() => {
    if (!parseResult) return [];
    return parseResult.tracks.filter((track) => selectedParsedSet.has(track.index));
  }, [parseResult, selectedParsedSet]);

  const allParsedSelected =
    Boolean(parseResult) &&
    parseResult!.tracks.length > 0 &&
    selectedParsedIndices.length === parseResult!.tracks.length;

  const toggleAllParsed = () => {
    if (!parseResult) return;
    if (allParsedSelected) {
      setSelectedParsedIndices([]);
    } else {
      setSelectedParsedIndices(parseResult.tracks.map((track) => track.index));
    }
  };

  const toggleOneParsed = (idx: number) => {
    setSelectedParsedIndices((prev) =>
      prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx],
    );
  };

  const handleJumpToExportParsed = () => {
    if (!parseResult || parseResult.tracks.length === 0) return;
    stopPreviewAudio();
    setExportParsedResult({
      ...parseResult,
      tracks: selectedParsedTracks.length > 0 ? selectedParsedTracks : parseResult.tracks,
    });
    setExportSourceMode('parsed');
    setExportPreview(null);
    writeTransferTab('export');
    setActiveTab('export');
  };

  const handleStartMatch = async () => {
    if (!targetAccountId) {
      onNotify(
        t('transfer.pleaseSelectAWritable'),
        true,
      );
      return;
    }
    if (targetPlaylistMode === 'existing' && !targetPlaylistId) {
      onNotify(
        t('transfer.pleaseSelectAnExisting'),
        true,
      );
      return;
    }
    if (targetPlaylistMode === 'new' && !newPlaylistName.trim()) {
      onNotify(
        t('transfer.pleaseEnterAName'),
        true,
      );
      return;
    }
    if (selectedParsedTracks.length === 0) {
      onNotify(
        t('transfer.pleaseSelectAtLeast'),
        true,
      );
      return;
    }
    if (selectedParsedTracks.length > 500) {
      onNotify(
        t('transfer.smartMatchingSupportsUp'),
        true,
      );
      return;
    }

    stopPreviewAudio();
    setMatching(true);
    setMatchError(null);
    setCommitResult(null);
    try {
      const selectedTargetAcc = writableAccounts.find((a) => a.id === targetAccountId);
      const isTargetVideo = Boolean(selectedTargetAcc && isVideoPlatform(selectedTargetAcc.platform));
      const res = await api.matchTransferTracks({
        targetAccountId,
        targetPlaylistId: targetPlaylistMode === 'existing' ? targetPlaylistId : undefined,
        tracks: selectedParsedTracks,
        versionPolicy,
        ...(isTargetVideo ? { videoOptions: videoMatchOptions } : {}),
      });
      setMatchResult(res);
      setMatchFilter('ALL');

      const nextChecked: Record<number, boolean> = {};
      const nextChosen: Record<number, number> = {};
      res.items.forEach((item, rowIdx) => {
        const initIdx = getInitialCandidateIndex(item);
        if (initIdx >= 0) {
          nextChosen[rowIdx] = initIdx;
        }
        nextChecked[rowIdx] = item.status === 'MATCHED' && Boolean(getActiveCandidate(item, initIdx));
      });
      setCheckedMatchRows(nextChecked);
      setChosenCandidateIdx(nextChosen);

      const mbPart =
        res.musicBrainzEnrichedCount && res.musicBrainzEnrichedCount > 0
          ? t('transfer.mbEnrichedPart', { count: res.musicBrainzEnrichedCount })
          : '';
      onNotify(
        t('transfer.matchCompleteToast', {
          matched: res.summary.matched,
          existing: res.summary.alreadyExists,
          review: res.summary.needsReview,
          notFound: res.summary.notFound,
          mbPart,
        }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setMatchError(msg);
      onNotify(msg, true);
    } finally {
      setMatching(false);
    }
  };

  // ==================== Step 3: Commit ====================
  const selectedCommitTrackIds = useMemo(() => {
    if (!matchResult) return [];
    const ids: string[] = [];
    const seen = new Set<string>();
    matchResult.items.forEach((item, rowIdx) => {
      if (!checkedMatchRows[rowIdx]) return;
      const cand = getActiveCandidate(item, chosenCandidateIdx[rowIdx]);
      if (!cand?.track.trackId) return;
      if (!seen.has(cand.track.trackId)) {
        seen.add(cand.track.trackId);
        ids.push(cand.track.trackId);
      }
    });
    return ids;
  }, [matchResult, checkedMatchRows, chosenCandidateIdx]);

  const filteredMatchEntries = useMemo(() => {
    if (!matchResult) return [];
    return matchResult.items
      .map((item, rowIdx) => ({ item, rowIdx }))
      .filter(({ item }) => matchFilter === 'ALL' || item.status === matchFilter);
  }, [matchResult, matchFilter]);

  const handleSelectCandidateForRow = (rowIdx: number, candIndexStr: string) => {
    const idx = Number(candIndexStr);
    if (Number.isNaN(idx)) return;
    setChosenCandidateIdx((prev) => ({ ...prev, [rowIdx]: idx }));
    const item = matchResult?.items[rowIdx];
    const picked = item?.candidates[idx];
    if (picked && !picked.alreadyInTargetPlaylist) {
      setCheckedMatchRows((prev) => ({ ...prev, [rowIdx]: true }));
    }
  };

  const handleSelectAllMatchable = () => {
    if (!matchResult) return;
    const next: Record<number, boolean> = {};
    matchResult.items.forEach((item, rowIdx) => {
      const cand = getActiveCandidate(item, chosenCandidateIdx[rowIdx]);
      const alreadyExists =
        item.status === 'ALREADY_EXISTS' || Boolean(cand?.alreadyInTargetPlaylist);
      next[rowIdx] = Boolean(cand) && !alreadyExists;
    });
    setCheckedMatchRows(next);
  };

  const handleClearMatchSelections = () => {
    setCheckedMatchRows({});
  };

  const handleCommitTracks = async () => {
    if (!matchResult) return;
    if (selectedCommitTrackIds.length === 0) {
      onNotify(t('transfer.pleaseSelectAtLeast2'), true);
      return;
    }
    if (targetPlaylistMode === 'existing' && !targetPlaylistId) {
      onNotify(t('transfer.pleaseSelectATarget'), true);
      return;
    }
    if (targetPlaylistMode === 'new' && !newPlaylistName.trim()) {
      onNotify(t('transfer.pleaseEnterANew'), true);
      return;
    }

    stopPreviewAudio();
    setCommitting(true);
    try {
      const res = await api.commitTransferTracks({
        targetAccountId: matchResult.targetAccountId,
        targetPlaylistId: targetPlaylistMode === 'existing' ? targetPlaylistId : undefined,
        createPlaylistName: targetPlaylistMode === 'new' ? newPlaylistName.trim() : undefined,
        trackIds: selectedCommitTrackIds,
      });

      // Refresh-before-toast: reload target playlists so counts & new playlists are up to date
      await loadTargetPlaylists(
        matchResult.targetAccountId,
        res.createdPlaylist ? res.targetPlaylistId : targetPlaylistId || res.targetPlaylistId,
      );
      if (res.createdPlaylist) {
        setTargetPlaylistMode('existing');
      }
      setCommitResult(res);
      onNotify(res.message);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setCommitting(false);
    }
  };

  // ==================== Export Tab Handlers ====================
  const handleParseExportLink = async () => {
    if (!exportLinkInput.trim()) {
      onNotify(
        t('transfer.pleasePasteAPublic'),
        true,
      );
      return;
    }
    setExportParsingLink(true);
    setExportPreview(null);
    try {
      const res = await api.parseTransferLink(exportLinkInput.trim());
      setExportParsedResult(res);
      onNotify(
        t('transfer.parsedLinkTracks', { resPlaylistName: res.playlistName, tracksLength: res.tracks.length }),
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setExportParsingLink(false);
    }
  };

  const buildExportRequest = () => {
    if (exportSourceMode === 'account') {
      const trimmedPlaylistId = exportPlaylistId.trim();
      if (!exportAccountId || !trimmedPlaylistId) {
        onNotify(
          isExportAccountPublicOnly
            ? t('transfer.pleaseEnterAPublic')
            : t('transfer.pleaseSelectAnAccount'),
          true,
        );
        return null;
      }
      const pl = exportPlaylists.find((p) => p.id === trimmedPlaylistId);
      const exportAcc = accounts.find((a) => a.id === exportAccountId);
      return {
        format: exportFormat,
        textOrder: exportFormat === 'txt' ? exportTextOrder : undefined,
        accountId: exportAccountId,
        playlistId: trimmedPlaylistId,
        playlistName: pl?.name,
        ...(exportAcc && isVideoPlatform(exportAcc.platform)
          ? { cleanVideoTitles: exportCleanVideoTitles }
          : {}),
      };
    }

    const parsed = exportParsedResult;
    if (!parsed || parsed.tracks.length === 0) {
      onNotify(
        exportSourceMode === 'link'
          ? t('transfer.pleaseParseThePublic')
          : t('transfer.noParsedTrackList'),
        true,
      );
      return null;
    }
    return {
      format: exportFormat,
      textOrder: exportFormat === 'txt' ? exportTextOrder : undefined,
      playlistName: parsed.playlistName,
      tracks: parsed.tracks,
    };
  };

  const handleExportAction = async (mode: 'download' | 'preview') => {
    const req = buildExportRequest();
    if (!req) return;
    if (mode === 'download') {
      setExportingDownload(true);
    } else {
      setExportingPreview(true);
    }
    try {
      const res = await api.exportTransferPlaylist(req);
      setExportPreview(res);
      if (mode === 'download') {
        triggerFileDownload(res);
        onNotify(
          t('transfer.generatedAndDownloadedTracks', { resFileName: res.fileName, resTrackCount: res.trackCount }),
        );
      } else {
        onNotify(
          t('transfer.generatedExportPreviewTracks', { resTrackCount: res.trackCount }),
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), true);
    } finally {
      if (mode === 'download') {
        setExportingDownload(false);
      } else {
        setExportingPreview(false);
      }
    }
  };

  const handleCopyPreview = async () => {
    if (!exportPreview?.content) return;
    try {
      await navigator.clipboard.writeText(exportPreview.content);
      onNotify(
        t('transfer.copiedAllExportedContent', { exportPreviewTrackCount: exportPreview.trackCount }),
      );
    } catch {
      onNotify(
        t('transfer.failedToWriteTo'),
        true,
      );
    }
  };

  const previewLines = useMemo(() => {
    if (!exportPreview) return { text: '', totalLines: 0, truncated: false };
    const cleanContent = exportPreview.content.replace(/^\uFEFF/, '');
    const lines = cleanContent.split(/\r?\n/);
    const maxLines = 30;
    const truncated = lines.length > maxLines;
    return {
      text: lines.slice(0, maxLines).join('\n'),
      totalLines: lines.length,
      truncated,
    };
  }, [exportPreview]);

  const pastedLineCount = useMemo(() => {
    if (!fileContent.trim()) return 0;
    return fileContent
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean).length;
  }, [fileContent]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('transfer.playlistImportExport')}
        description={t('transfer.importM3u8CsvPlain')}
      />

      {/* Top 2-Tab Switcher (matching SettingsPage & DeadTracksPage tab style) */}
      <div>
        <div
          role="tablist"
          aria-label={t('transfer.playlistImportAndExport')}
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100/90 dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800 w-full sm:w-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'import'}
            onClick={() => {
              writeTransferTab('import');
              setActiveTab('import');
            }}
            className={cn(
              'flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg text-[13px] font-medium transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
              activeTab === 'import'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-xs ring-1 ring-slate-200/80 dark:ring-zinc-700'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200 hover:bg-white/60 dark:hover:bg-zinc-800/50',
            )}
          >
            <Upload
              className={cn(
                'size-4 shrink-0',
                activeTab === 'import'
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-slate-400 dark:text-zinc-500',
              )}
            />
            <span>{t('transfer.importPlaylist')}</span>
            {parseResult && (
              <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded-full leading-none bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300">
                {parseResult.tracks.length}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'export'}
            onClick={() => {
              stopPreviewAudio();
              writeTransferTab('export');
              setActiveTab('export');
            }}
            className={cn(
              'flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg text-[13px] font-medium transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
              activeTab === 'export'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-xs ring-1 ring-slate-200/80 dark:ring-zinc-700'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200 hover:bg-white/60 dark:hover:bg-zinc-800/50',
            )}
          >
            <Download
              className={cn(
                'size-4 shrink-0',
                activeTab === 'export'
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-slate-400 dark:text-zinc-500',
              )}
            />
            <span>{t('transfer.exportPlaylist')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'local_folders'}
            onClick={() => {
              stopPreviewAudio();
              if (activeTab !== 'local_folders') {
                writeTransferTab('local_folders');
                setActiveTab('local_folders');
              }
            }}
            className={cn(
              'flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg text-[13px] font-medium transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
              activeTab === 'local_folders'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-xs ring-1 ring-slate-200/80 dark:ring-zinc-700'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200 hover:bg-white/60 dark:hover:bg-zinc-800/50',
            )}
          >
            <HardDrive
              className={cn(
                'size-4 shrink-0',
                activeTab === 'local_folders'
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-slate-400 dark:text-zinc-500',
              )}
            />
            <span>{t('transfer.tabLocalFolders')}</span>
          </button>
        </div>
      </div>

      {activeTab === 'local_folders' && (
        <LocalMusicFolderPanel
          accounts={accounts}
          onNotify={onNotify}
          onImportFolderTracks={handleImportLocalFolderTracks}
        />
      )}

      {/* ====================================================================
          TAB 1: PLAYLIST IMPORT
         ==================================================================== */}
      {activeTab === 'import' && (
        <div className="space-y-6">
          {/* Step 1: Select Import Source */}
          <Card>
            <CardHeader
              title={t('transfer.step1ChooseImport')}
              description={t('transfer.uploadALocalPlaylist')}
              icon={<FileUp className="size-4" />}
            />
            <CardBody className="space-y-5">
              {/* Sub-mode cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {(
                  [
                    {
                      value: 'file' as ImportSourceMode,
                      title: t('transfer.uploadPlaylistFile'),
                      desc: t('transfer.supportsM3u8CsvTxt'),
                      icon: <FileText className="size-3.5" />,
                    },
                    {
                      value: 'link' as ImportSourceMode,
                      title: t('transfer.pastePublicShareLink'),
                      desc: t('transfer.supportsPublicShareLinks'),
                      icon: <Link2 className="size-3.5" />,
                    },
                    {
                      value: 'discogs' as ImportSourceMode,
                      title: t('transfer.discogsVinylCdLibrary'),
                      desc: t('transfer.importVinylCdCollections'),
                      icon: (
                        <img
                          src={discogsPng}
                          alt="Discogs"
                          draggable={false}
                          className="size-4 rounded-[20%] object-cover select-none"
                        />
                      ),
                    },
                  ] as const
                ).map((opt) => {
                  const active = importMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setImportMode(opt.value);
                        setParseError(null);
                      }}
                      className={cn(
                        'p-3.5 rounded-xl border text-left flex flex-col gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
                        active
                          ? 'border-blue-500 dark:border-blue-400 bg-blue-50/50 dark:bg-blue-950/30 ring-1 ring-blue-500/25'
                          : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-slate-300 dark:hover:border-zinc-700',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 w-full">
                        <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                          <span
                            className={cn(
                              'size-7 rounded-lg inline-grid place-items-center shrink-0',
                              active
                                ? 'bg-blue-100 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400'
                                : 'bg-slate-100 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400',
                            )}
                          >
                            {opt.icon}
                          </span>
                          {opt.title}
                        </span>
                        <span
                          className={cn(
                            'size-4 rounded-full border inline-grid place-items-center shrink-0',
                            active
                              ? 'border-blue-600 dark:border-blue-500 bg-blue-600 dark:bg-blue-500 text-white'
                              : 'border-slate-300 dark:border-zinc-600 bg-white dark:bg-zinc-900',
                          )}
                          aria-hidden="true"
                        >
                          {active && <Check className="size-2.5" />}
                        </span>
                      </div>
                      <p className="text-[11.5px] leading-relaxed text-slate-500 dark:text-zinc-400">
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* File / Text Mode */}
              {importMode === 'file' && (
                <div className="space-y-4">
                  {/* Drag-and-drop zone */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDraggingFile(true);
                    }}
                    onDragLeave={() => setDraggingFile(false)}
                    onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    className={cn(
                      'rounded-xl border-2 border-dashed p-5 text-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
                      draggingFile
                        ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30'
                        : 'border-slate-200 dark:border-zinc-700 bg-slate-50/60 dark:bg-zinc-950/40 hover:border-slate-300 dark:hover:border-zinc-600',
                    )}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".m3u8,.m3u,.csv,.tsv,.txt,.xml,.plist"
                      onChange={handleFileInputChange}
                      className="hidden"
                    />

                    {fileName ? (
                      <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                        <div className="size-9 rounded-lg bg-blue-100 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 grid place-items-center shrink-0">
                          <FileText className="size-4" />
                        </div>
                        <div className="text-left min-w-0">
                          <div className="text-xs font-medium text-slate-900 dark:text-zinc-100 truncate">
                            {fileName}
                          </div>
                          <div className="text-[11.5px] text-slate-500 dark:text-zinc-400 font-mono">
                            {fileSize !== null ? `${formatBytes(fileSize)} · ` : ''}
                            {t('transfer.nonEmptyLines', { pastedLineCount })}
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={(e) => {
                            e.stopPropagation();
                            setFileName('');
                            setFileSize(null);
                            setFileContent('');
                            setTextAreaExpanded(true);
                          }}
                        >
                          <X className="size-3.5" />
                          {t('transfer.removeFile')}
                        </Button>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2">
                        <div className="size-10 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-500 dark:text-zinc-400 grid place-items-center">
                          <Upload className="size-4" />
                        </div>
                        <div className="space-y-0.5">
                          <p className="text-xs font-medium text-slate-800 dark:text-zinc-200">
                            {t('transfer.dragAndDropA')}
                          </p>
                          <p className="text-[11.5px] text-slate-500 dark:text-zinc-400">
                            {t('transfer.supportsM3u8M3uCsv')}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Expandable Textarea for direct paste / inspection */}
                  <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/40 dark:bg-zinc-950/30 overflow-hidden">
                    <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 border-b border-slate-200/70 dark:border-zinc-800">
                      <button
                        type="button"
                        onClick={() => setTextAreaExpanded((v) => !v)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-zinc-300 cursor-pointer"
                      >
                        {textAreaExpanded ? (
                          <ChevronUp className="size-3.5 text-slate-400" />
                        ) : (
                          <ChevronDown className="size-3.5 text-slate-400" />
                        )}
                        <span>
                          {t('transfer.pasteTracklistTextDirectly')}
                        </span>
                        {pastedLineCount > 0 && (
                          <Pill tone="neutral" mono>
                            {t('transfer.lines', { pastedLineCount })}
                          </Pill>
                        )}
                      </button>

                      {fileContent && (
                        <button
                          type="button"
                          onClick={() => {
                            setFileContent('');
                            setFileName('');
                            setFileSize(null);
                          }}
                          className="text-xs text-slate-400 dark:text-zinc-500 hover:text-slate-700 dark:hover:text-zinc-300 cursor-pointer"
                        >
                          {t('transfer.clear')}
                        </button>
                      )}
                    </div>

                    {textAreaExpanded && (
                      <div className="p-3">
                        <Textarea
                          mono
                          rows={6}
                          value={fileContent}
                          onChange={(e) => setFileContent(e.target.value)}
                          placeholder={t('transfer.pasteM3u8CsvOr')}
                        />
                      </div>
                    )}
                  </div>

                  {/* Format & Text Order Controls */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <FormField
                      label={t('transfer.parseFormat')}
                      htmlFor="transfer-file-format"
                      help={t('transfer.autoDetectsM3u8Csv')}
                    >
                      <Select
                        id="transfer-file-format"
                        value={fileFormat}
                        options={fileFormatOptions}
                        onValueChange={(val) => setFileFormat(val as TransferFileFormat)}
                      />
                    </FormField>

                    <FormField
                      label={t('transfer.plainTextFieldOrder')}
                      htmlFor="transfer-text-order"
                      help={t('transfer.appliedWhenParsingPlain')}
                    >
                      <Select
                        id="transfer-text-order"
                        value={importTextOrder}
                        options={textOrderOptions}
                        onValueChange={(val) => setImportTextOrder(val as TransferTextOrder)}
                      />
                    </FormField>
                  </div>

                  <div className="flex items-center justify-end pt-1">
                    <Button
                      variant="primary"
                      size="md"
                      loading={parsing}
                      disabled={!fileContent.trim()}
                      onClick={() => void handleParseFile()}
                    >
                      {!parsing && <Sparkles className="size-4" />}
                      {parsing ? t('transfer.parsing') : t('transfer.parseTracklist')}
                    </Button>
                  </div>
                </div>
              )}

              {/* Share Link Mode */}
              {importMode === 'link' && (
                <div className="space-y-4">
                  {/* Supported Platform Badges */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-slate-500 dark:text-zinc-400">
                      {t('transfer.supported')}
                    </span>
                    {CORE_PLATFORMS.map((p) => (
                      <span
                        key={p}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-50 dark:bg-zinc-950 border border-slate-200/80 dark:border-zinc-800 text-slate-700 dark:text-zinc-300"
                      >
                        <PlatformLogo platform={p} className="size-3.5" />
                        <span>{getPlatformLabel(p, isEn)}</span>
                      </span>
                    ))}
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-50 dark:bg-zinc-950 border border-slate-200/80 dark:border-zinc-800 text-slate-700 dark:text-zinc-300">
                      <PlatformLogo platform="qishui" className="size-3.5" />
                      <span>{t('transfer.qishuiMusic')}</span>
                    </span>
                  </div>

                  <FormField
                    label={t('transfer.shareUrlOrMobile')}
                    htmlFor="transfer-share-link"
                    help={t('transfer.supportsPublicPlaylistsFrom')}
                  >
                    <Textarea
                      id="transfer-share-link"
                      rows={3}
                      value={shareLinkInput}
                      onChange={(e) => setShareLinkInput(e.target.value)}
                      placeholder={t('transfer.pasteAShareMessage')}
                    />
                  </FormField>

                  <div className="flex items-center justify-end gap-2">
                    {shareLinkInput && (
                      <Button
                        variant="ghost"
                        size="md"
                        disabled={parsing}
                        onClick={() => setShareLinkInput('')}
                      >
                        {t('common.clear')}
                      </Button>
                    )}
                    <Button
                      variant="primary"
                      size="md"
                      loading={parsing}
                      disabled={!shareLinkInput.trim()}
                      onClick={() => void handleParseShareLink()}
                    >
                      {!parsing && <Link2 className="size-4" />}
                      {parsing
                        ? t('transfer.parsingPublicPlaylist')
                        : t('transfer.parsePublicPlaylist')}
                    </Button>
                  </div>
                </div>
              )}

              {/* Discogs Physical Vinyl / CD Collection Mode */}
              {importMode === 'discogs' && (
                <div className="space-y-4">
                  {/* Sub-mode pills & saved token indicator */}
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div
                      role="tablist"
                      aria-label={t('transfer.discogsImportSource')}
                      className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100/90 dark:bg-zinc-950 border border-slate-200/80 dark:border-zinc-800"
                    >
                      {(
                        [
                          {
                            value: 'collection' as DiscogsSource,
                            label: t('transfer.collection'),
                          },
                          {
                            value: 'wantlist' as DiscogsSource,
                            label: t('transfer.wantlist'),
                          },
                          {
                            value: 'release' as DiscogsSource,
                            label: t('transfer.singleReleaseMaster'),
                          },
                        ] as const
                      ).map((tab) => {
                        const active = discogsSource === tab.value;
                        return (
                          <button
                            key={tab.value}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => {
                              setDiscogsSource(tab.value);
                              setParseError(null);
                            }}
                            className={cn(
                              'px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
                              active
                                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 shadow-xs ring-1 ring-slate-200/80 dark:ring-zinc-700'
                                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200',
                            )}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>

                    {discogsHasToken && (
                      <Pill tone="success">
                        <KeyRound className="size-3" />
                        {t('transfer.encryptedTokenSaved')}
                      </Pill>
                    )}
                  </div>

                  {discogsSource === 'release' ? (
                    <div className="space-y-3">
                      <FormField
                        label={t('transfer.discogsReleaseOrMaster')}
                        htmlFor="transfer-discogs-release"
                        help={t('transfer.supportsDiscogsReleaseUrls')}
                      >
                        <Input
                          id="transfer-discogs-release"
                          mono
                          value={discogsReleaseUrl}
                          onChange={(e) => setDiscogsReleaseUrl(e.target.value)}
                          placeholder="https://www.discogs.com/release/..."
                        />
                      </FormField>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <FormField
                          label={t('transfer.discogsUsername')}
                          htmlFor="transfer-discogs-username"
                          help={t('transfer.enterYourDiscogsUsername')}
                        >
                          <Input
                            id="transfer-discogs-username"
                            mono
                            value={discogsUsername}
                            onChange={(e) => setDiscogsUsername(e.target.value)}
                            placeholder="your_discogs_username"
                          />
                        </FormField>

                        <FormField
                          label={t('transfer.personalAccessTokenOptional')}
                          htmlFor="transfer-discogs-token"
                          action={
                            <div className="flex items-center gap-1.5">
                              <Button
                                variant="ghost"
                                size="xs"
                                loading={savingDiscogsSettings}
                                disabled={clearingDiscogsToken}
                                onClick={() => void handleSaveDiscogsSettings()}
                                className="text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300"
                              >
                                {!savingDiscogsSettings && <Save className="size-3" />}
                                {t('transfer.saveCredentials')}
                              </Button>
                              {discogsHasToken && (
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  loading={clearingDiscogsToken}
                                  disabled={savingDiscogsSettings}
                                  onClick={() => void handleClearDiscogsToken()}
                                  className="text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300"
                                >
                                  {!clearingDiscogsToken && <Trash2 className="size-3" />}
                                  {t('transfer.clearToken')}
                                </Button>
                              )}
                            </div>
                          }
                          help={t('transfer.optionalForPublicCollections')}
                        >
                          <Input
                            id="transfer-discogs-token"
                            type="password"
                            mono
                            value={discogsToken}
                            onChange={(e) => setDiscogsToken(e.target.value)}
                            placeholder={
                              discogsHasToken
                                ? t('transfer.encryptedTokenSavedLeave')
                                : t('transfer.optionalForPublicCollections2')
                            }
                          />
                        </FormField>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {discogsSource === 'collection' && (
                          <FormField
                            label={t('transfer.collectionFolder')}
                            htmlFor="transfer-discogs-folder"
                            action={
                              <Button
                                variant="ghost"
                                size="xs"
                                loading={loadingDiscogsFolders}
                                disabled={!discogsUsername.trim()}
                                onClick={() => void handleLoadDiscogsFolders()}
                                className="text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300"
                              >
                                {!loadingDiscogsFolders && <FolderOpen className="size-3" />}
                                {t('transfer.loadFolders')}
                              </Button>
                            }
                            help={
                              discogsFolders.length > 0
                                ? t('transfer.loadedFoldersFilterBy', { discogsFoldersLength: discogsFolders.length })
                                : t('transfer.readsAllReleasesBy')
                            }
                          >
                            <Select
                              id="transfer-discogs-folder"
                              value={discogsFolderId}
                              options={discogsFolderOptions}
                              onValueChange={(val) => setDiscogsFolderId(val)}
                              disabled={loadingDiscogsFolders || parsing}
                            />
                          </FormField>
                        )}

                        <FormField
                          label={t('transfer.maxReleasesPerParse')}
                          htmlFor="transfer-discogs-max-releases"
                          help={t('transfer.eachVinylCdRelease')}
                        >
                          <Select
                            id="transfer-discogs-max-releases"
                            value={discogsMaxReleases}
                            options={discogsMaxReleasesOptions}
                            onValueChange={(val) => setDiscogsMaxReleases(val)}
                            disabled={parsing}
                          />
                        </FormField>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    {discogsSource === 'release' && discogsReleaseUrl && (
                      <Button
                        variant="ghost"
                        size="md"
                        disabled={parsing}
                        onClick={() => setDiscogsReleaseUrl('')}
                      >
                        {t('common.clear')}
                      </Button>
                    )}
                    <Button
                      variant="primary"
                      size="md"
                      loading={parsing}
                      disabled={
                        discogsSource === 'release'
                          ? !discogsReleaseUrl.trim()
                          : !discogsUsername.trim()
                      }
                      onClick={() => void handleParseDiscogs()}
                    >
                      {!parsing && (
                        <img
                          src={discogsPng}
                          alt=""
                          aria-hidden="true"
                          draggable={false}
                          className="size-4 rounded-[20%] object-cover select-none"
                        />
                      )}
                      {parsing
                        ? t('transfer.parsingDiscogsTracks')
                        : t('transfer.parseDiscogsTracks')}
                    </Button>
                  </div>
                </div>
              )}

              {parseError && (
                <AlertBanner
                  tone="error"
                  title={t('transfer.parseFailed')}
                  description={parseError}
                />
              )}
            </CardBody>
          </Card>

          {/* Step 2: Preview Parsed Tracks & Configure Target */}
          {parseResult && (
            <div className="space-y-6">
              <Card>
                <CardHeader
                  title={
                    <span className="inline-flex items-center gap-2 flex-wrap">
                      <span>{t('transfer.step2ParsedTracklist')}</span>
                      <span className="font-normal text-slate-500 dark:text-zinc-400">
                        {t('transfer.label', { parseResultPlaylistName: parseResult.playlistName })}
                      </span>
                    </span>
                  }
                  description={t('transfer.selectTracksToMatch')}
                  action={
                    <div className="flex items-center gap-2 flex-wrap">
                      <Pill tone="info" mono>
                        {parseResult.detectedFormat.toUpperCase()}
                      </Pill>
                      {isCorePlatform(parseResult.detectedPlatform) ? (
                        <PlatformBadge platform={parseResult.detectedPlatform} />
                      ) : parseResult.detectedPlatform === 'qishui' ? (
                        <span className="inline-flex items-center gap-1.5 pl-1 pr-2 py-0.5 text-[11.5px] font-medium rounded-full whitespace-nowrap shrink-0 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                          <PlatformLogo platform="qishui" className="size-3.5" />
                          {t('transfer.qishuiMusic')}
                        </span>
                      ) : parseResult.detectedPlatform === 'discogs' ? (
                        <span className="inline-flex items-center gap-1.5 pl-1 pr-2 py-0.5 text-[11.5px] font-medium rounded-full whitespace-nowrap shrink-0 bg-slate-100 text-slate-800 dark:bg-zinc-800 dark:text-zinc-200">
                          <img
                            src={discogsPng}
                            alt="Discogs"
                            draggable={false}
                            className="size-3.5 rounded-[20%] object-cover select-none"
                          />
                          Discogs
                        </span>
                      ) : null}
                      <Pill tone="neutral" mono>
                        {t('transfer.tracks', { tracksLength: parseResult.tracks.length })}
                      </Pill>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={handleJumpToExportParsed}
                      >
                        <Download className="size-3.5" />
                        {t('transfer.exportParsedList')}
                      </Button>
                    </div>
                  }
                />
                {parseResult.availablePlaylists && parseResult.availablePlaylists.length > 1 && (
                  <div className="px-5 py-2.5 border-b border-slate-100 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/50 flex flex-wrap items-center gap-1.5">
                    <span className="text-[11.5px] text-slate-500 dark:text-zinc-400 mr-1">
                      {t('transfer.xmlPlaylistsLabel')}
                    </span>
                    {parseResult.availablePlaylists.map((pl) => {
                      const isAll = pl.name === '__ALL_LIBRARY_TRACKS__';
                      const label = isAll ? t('transfer.xmlAllLibraryTracks') : pl.name;
                      const active =
                        (!isAll && parseResult.playlistName === pl.name) ||
                        (isAll && parseResult.playlistName === 'Apple Music Library XML');
                      return (
                        <button
                          key={pl.name}
                          type="button"
                          disabled={parsing}
                          onClick={() => void handleParseFile(pl.name)}
                          className={cn(
                            'px-2.5 py-1 rounded-full text-[11.5px] font-medium border cursor-pointer',
                            active
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-300 border-slate-200 dark:border-zinc-700 hover:border-blue-400',
                          )}
                        >
                          {label} ({pl.trackCount})
                        </button>
                      );
                    })}
                  </div>
                )}

                <CardBody className="space-y-4">
                  {parseResult.warnings.length > 0 && (
                    <AlertBanner
                      tone="warning"
                      title={t('transfer.warningsDuringParsing', { warningsLength: parseResult.warnings.length })}
                    >
                      <ul className="mt-1 list-disc list-inside text-xs text-slate-600 dark:text-zinc-400 space-y-0.5">
                        {parseResult.warnings.slice(0, 6).map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                        {parseResult.warnings.length > 6 && (
                          <li>
                            {t('transfer.moreWarningsOmitted', { length6: parseResult.warnings.length - 6 })}
                          </li>
                        )}
                      </ul>
                    </AlertBanner>
                  )}

                  {parseResult.tracks.length === 0 ? (
                    <EmptyState
                      compact
                      icon={<Music2 className="size-5" />}
                      title={t('transfer.noValidTracksFound')}
                      description={t('transfer.checkTheFileFormat')}
                    />
                  ) : (
                    <>
                      {/* Selection toolbar */}
                      <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                        <div className="flex items-center gap-3">
                          <label className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-zinc-300 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={allParsedSelected}
                              onChange={toggleAllParsed}
                              className="rounded border-slate-300 dark:border-zinc-600 text-blue-600 focus:ring-blue-500 cursor-pointer"
                            />
                            <span>
                              {t('transfer.selectAll', { tracksLength: parseResult.tracks.length })}
                            </span>
                          </label>
                          {selectedParsedIndices.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setSelectedParsedIndices([])}
                              className="text-slate-400 dark:text-zinc-500 hover:text-slate-700 dark:hover:text-zinc-300 cursor-pointer"
                            >
                              {t('transfer.clearSelection')}
                            </button>
                          )}
                        </div>
                        <Pill tone={selectedParsedIndices.length > 500 ? 'warning' : 'info'} mono>
                          {t('transfer.selected', { selectedParsedIndicesLength: selectedParsedIndices.length, tracksLength: parseResult.tracks.length })}
                        </Pill>
                      </div>

                      {selectedParsedIndices.length > 500 && (
                        <AlertBanner
                          tone="warning"
                          description={t('transfer.smartMatchingSupportsUp2')}
                        />
                      )}

                      {/* Scrollable Preview Table */}
                      <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden">
                        <div className="max-h-80 overflow-y-auto overflow-x-auto">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-zinc-950 border-b border-slate-200 dark:border-zinc-800 text-slate-500 dark:text-zinc-400">
                              <tr>
                                <th className="py-2.5 pl-3.5 pr-2 w-9">
                                  <span className="sr-only">{t('transfer.select')}</span>
                                </th>
                                <th className="py-2.5 px-2 w-10 font-mono font-medium">#</th>
                                <th className="py-2.5 px-2.5 font-medium">{t('transfer.title')}</th>
                                <th className="py-2.5 px-2.5 font-medium">{t('transfer.artist')}</th>
                                <th className="py-2.5 px-2.5 font-medium hidden md:table-cell">
                                  {t('common.album')}
                                </th>
                                <th className="py-2.5 px-2.5 font-medium w-16 text-right">
                                  {t('common.duration')}
                                </th>
                                <th className="py-2.5 pl-2.5 pr-3.5 font-medium hidden lg:table-cell w-32">
                                  ISRC
                                </th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200/80 dark:divide-zinc-800/80 bg-white dark:bg-zinc-900">
                              {parseResult.tracks.map((track) => {
                                const checked = selectedParsedSet.has(track.index);
                                return (
                                  <tr
                                    key={`${track.index}-${track.title}`}
                                    onClick={() => toggleOneParsed(track.index)}
                                    className={cn(
                                      'cursor-pointer transition-colors',
                                      checked
                                        ? 'bg-blue-50/30 dark:bg-blue-950/15 hover:bg-blue-50/60 dark:hover:bg-blue-950/25'
                                        : 'hover:bg-slate-50 dark:hover:bg-zinc-800/40 opacity-65',
                                    )}
                                  >
                                    <td
                                      className="py-2 pl-3.5 pr-2"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => toggleOneParsed(track.index)}
                                        aria-label={t('common.select', { trackTitle: track.title })}
                                        className="rounded border-slate-300 dark:border-zinc-600 text-blue-600 focus:ring-blue-500 cursor-pointer"
                                      />
                                    </td>
                                    <td className="py-2 px-2 font-mono text-slate-400 dark:text-zinc-500">
                                      {track.index + 1}
                                    </td>
                                    <td className="py-2 px-2.5 font-medium text-slate-900 dark:text-zinc-100 max-w-[240px] truncate">
                                      {track.title}
                                    </td>
                                    <td className="py-2 px-2.5 text-slate-600 dark:text-zinc-300 max-w-[200px] truncate">
                                      {track.artists.join(' / ') || t('common.unknownArtist')}
                                    </td>
                                    <td className="py-2 px-2.5 text-slate-500 dark:text-zinc-400 max-w-[180px] truncate hidden md:table-cell">
                                      {track.album || '-'}
                                    </td>
                                    <td className="py-2 px-2.5 font-mono text-slate-400 dark:text-zinc-500 text-right">
                                      {track.durationMs ? formatDuration(track.durationMs) : '--:--'}
                                    </td>
                                    <td className="py-2 pl-2.5 pr-3.5 font-mono text-[11px] text-slate-400 dark:text-zinc-500 hidden lg:table-cell">
                                      {track.isrc || '-'}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </>
                  )}
                </CardBody>
              </Card>

              {/* Target Platform Configuration Card */}
              {parseResult.tracks.length > 0 && (
                <Card>
                  <CardHeader
                    title={t('transfer.configureTargetPlatform')}
                    description={t('transfer.chooseATargetAccount')}
                  />
                  <CardBody className="space-y-4">
                    {writableAccounts.length === 0 ? (
                      <AlertBanner
                        tone="warning"
                        title={t('transfer.noWritablePlatformAccounts')}
                        description={
                          readOnlyAccountsCount > 0
                            ? t('transfer.allConnectedAccountsAre', { readOnlyAccountsCount })
                            : t('transfer.pleaseConnectAtLeast')
                        }
                      />
                    ) : (
                      <>
                        {readOnlyAccountsCount > 0 && (
                          <AlertBanner
                            tone="info"
                            description={t('transfer.hiddenReadOnlyAccount', { readOnlyAccountsCount })}
                          />
                        )}

                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                          <FormField
                            label={t('common.targetAccount')}
                            htmlFor="transfer-target-account"
                          >
                            <Select
                              id="transfer-target-account"
                              value={targetAccountId}
                              options={writableAccountOptions}
                              placeholder={t('transfer.selectATargetAccount')}
                              onValueChange={(val) => {
                                stopPreviewAudio();
                                setTargetAccountId(val);
                                setMatchResult(null);
                                setCheckedMatchRows({});
                                setChosenCandidateIdx({});
                                setCommitResult(null);
                              }}
                              disabled={matching || committing}
                            />
                          </FormField>

                          <FormField
                            label={t('transfer.versionPolicy')}
                            htmlFor="transfer-version-policy"
                          >
                            <Select
                              id="transfer-version-policy"
                              value={versionPolicy}
                              options={versionPolicyOptions}
                              onValueChange={(val) => setVersionPolicy(val as VersionPolicy)}
                              disabled={matching || committing}
                            />
                          </FormField>
                        </div>

                        <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-950/40 p-4 space-y-3.5">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                              {t('transfer.targetPlaylistMode')}
                            </span>
                            <SegmentedControl<TargetPlaylistMode>
                              value={targetPlaylistMode}
                              onChange={(val) => {
                                if (val === targetPlaylistMode) return;
                                stopPreviewAudio();
                                setTargetPlaylistMode(val);
                                setMatchResult(null);
                                setCheckedMatchRows({});
                                setChosenCandidateIdx({});
                                setCommitResult(null);
                              }}
                              options={[
                                { value: 'existing', label: t('transfer.existingPlaylist') },
                                { value: 'new', label: t('transfer.createNewPlaylist') },
                              ]}
                            />
                          </div>

                          {targetPlaylistMode === 'existing' ? (
                            <FormField
                              label={t('transfer.selectExistingPlaylist')}
                              htmlFor="transfer-target-playlist"
                              action={
                                <button
                                  type="button"
                                  disabled={loadingTargetPlaylists || !targetAccountId}
                                  onClick={() =>
                                    void loadTargetPlaylists(targetAccountId, targetPlaylistId)
                                  }
                                  className="inline-flex items-center gap-1 h-6 px-1.5 rounded-md text-xs font-medium text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                >
                                  <RefreshCw
                                    className={cn(
                                      'size-3',
                                      loadingTargetPlaylists && 'animate-spin',
                                    )}
                                  />
                                  {t('transfer.refresh')}
                                </button>
                              }
                              help={
                                loadingTargetPlaylists
                                  ? t('transfer.loadingPlaylistsFromTarget')
                                  : targetPlaylists.length === 0
                                    ? t('transfer.noExistingPlaylistsIn')
                                    : t('transfer.smartMatchingAutomaticallyChecks')
                              }
                            >
                              <Select
                                id="transfer-target-playlist"
                                value={targetPlaylistId}
                                options={targetPlaylistOptions}
                                placeholder={
                                  loadingTargetPlaylists
                                    ? t('common.loadingPlaylists')
                                    : t('common.selectTargetPlaylist')
                                }
                                onValueChange={(val) => {
                                  setTargetPlaylistId(val);
                                  setMatchResult(null);
                                  setCommitResult(null);
                                }}
                                disabled={
                                  matching ||
                                  committing ||
                                  loadingTargetPlaylists ||
                                  targetPlaylists.length === 0
                                }
                              />
                            </FormField>
                          ) : (
                            <FormField
                              label={t('transfer.newPlaylistName')}
                              htmlFor="transfer-new-playlist-name"
                              help={t('transfer.thisPlaylistWillBe')}
                            >
                              <Input
                                id="transfer-new-playlist-name"
                                value={newPlaylistName}
                                onChange={(e) => setNewPlaylistName(e.target.value)}
                                placeholder={t('transfer.enterNewPlaylistName')}
                                maxLength={100}
                                disabled={matching || committing}
                              />
                            </FormField>
                          )}
                        </div>

                        {(() => {
                          const selectedTargetAcc = writableAccounts.find(
                            (a) => a.id === targetAccountId,
                          );
                          if (!selectedTargetAcc || !isVideoPlatform(selectedTargetAcc.platform)) {
                            return null;
                          }
                          return (
                            <VideoMatchOptionsPanel
                              targetPlatform={selectedTargetAcc.platform}
                              targetAccountId={selectedTargetAcc.id}
                              value={videoMatchOptions}
                              onChange={setVideoMatchOptions}
                            />
                          );
                        })()}
                      </>
                    )}

                    {matchError && (
                      <AlertBanner
                        tone="error"
                        title={t('transfer.smartMatchFailed')}
                        description={matchError}
                      />
                    )}
                  </CardBody>

                  {writableAccounts.length > 0 && (
                    <CardFooter className="justify-between flex-wrap">
                      <span className="text-xs text-slate-500 dark:text-zinc-400">
                        {t('transfer.willRunCrossPlatform', { selectedParsedTracksLength: selectedParsedTracks.length })}
                      </span>
                      <Button
                        variant="primary"
                        size="md"
                        loading={matching}
                        disabled={
                          committing ||
                          selectedParsedTracks.length === 0 ||
                          selectedParsedTracks.length > 500 ||
                          !targetAccountId ||
                          (targetPlaylistMode === 'existing' && !targetPlaylistId) ||
                          (targetPlaylistMode === 'new' && !newPlaylistName.trim())
                        }
                        onClick={() => void handleStartMatch()}
                      >
                        {!matching && <Sparkles className="size-4" />}
                        {matching
                          ? t('transfer.matching')
                          : t('transfer.previewSmartMatch')}
                      </Button>
                    </CardFooter>
                  )}
                </Card>
              )}
            </div>
          )}

          {/* Step 3: Match Result Confirmation & One-Click Commit */}
          {matchResult && (
            <Card>
              <CardHeader
                title={
                  <span className="inline-flex items-center gap-2 flex-wrap">
                    <span>{t('transfer.step3ReviewMatches')}</span>
                    <PlatformBadge platform={matchResult.targetPlatform} />
                    {matchResult.aiMode && matchResult.aiMode !== 'disabled' && (
                      <Pill tone="info">
                        <Sparkles className="size-3" />
                        {t('transfer.aiRerankTracks', { aiUsedCount0: matchResult.aiUsedCount ?? 0 })}
                      </Pill>
                    )}
                    {matchResult.musicBrainzEnrichedCount !== undefined &&
                      matchResult.musicBrainzEnrichedCount > 0 && (
                        <Pill tone="success">
                          <img
                            src={musicBrainzSvg}
                            alt="MusicBrainz"
                            draggable={false}
                            className="size-3.5 object-contain select-none"
                          />
                          {t('transfer.musicbrainzIsrcEnriched', { value: matchResult.musicBrainzEnrichedCount })}
                        </Pill>
                      )}
                  </span>
                }
                description={t('transfer.reviewMatchedTracksPreview')}
                action={
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <Pill tone="success" mono>
                      {t('transfer.matched', { summaryMatched: matchResult.summary.matched })}
                    </Pill>
                    <Pill tone="info" mono>
                      {t('transfer.existing', { summaryAlreadyExists: matchResult.summary.alreadyExists })}
                    </Pill>
                    <Pill tone="warning" mono>
                      {t('transfer.review', { summaryNeedsReview: matchResult.summary.needsReview })}
                    </Pill>
                    <Pill tone="error" mono>
                      {t('transfer.notFound', { summaryNotFound: matchResult.summary.notFound })}
                    </Pill>
                  </div>
                }
              />

              <CardBody className="space-y-4">
                {commitResult && (
                  <AlertBanner
                    tone="success"
                    title={localizeAlertMessage(commitResult.message, isEn)}
                    description={t('transfer.commitSummary', {
                      playlist: commitResult.targetPlaylistName,
                      added: commitResult.addedCount,
                      skippedPart:
                        commitResult.skippedExistingCount > 0
                          ? t('transfer.commitSkippedPart', {
                              count: commitResult.skippedExistingCount,
                            })
                          : '',
                      createdPart: commitResult.createdPlaylist
                        ? t('transfer.commitCreatedPart')
                        : '',
                    })}
                  />
                )}

                {/* Filter & Batch Select Toolbar */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {(
                      [
                        {
                          value: 'ALL' as MatchFilter,
                          label: t('transfer.all2', { summaryTotal: matchResult.summary.total }),
                        },
                        {
                          value: 'MATCHED' as MatchFilter,
                          label: t('transfer.matched', { summaryMatched: matchResult.summary.matched }),
                        },
                        {
                          value: 'NEEDS_REVIEW' as MatchFilter,
                          label: t('transfer.needsReview', { summaryNeedsReview: matchResult.summary.needsReview }),
                        },
                        {
                          value: 'ALREADY_EXISTS' as MatchFilter,
                          label: t('transfer.alreadyExists', { summaryAlreadyExists: matchResult.summary.alreadyExists }),
                        },
                        {
                          value: 'NOT_FOUND' as MatchFilter,
                          label: t('transfer.notFound', { summaryNotFound: matchResult.summary.notFound }),
                        },
                      ] as const
                    ).map((f) => {
                      const active = matchFilter === f.value;
                      return (
                        <button
                          key={f.value}
                          type="button"
                          onClick={() => setMatchFilter(f.value)}
                          className={cn(
                            'px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer transition-colors',
                            active
                              ? 'bg-slate-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700',
                          )}
                        >
                          {f.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Button variant="secondary" size="xs" onClick={handleSelectAllMatchable}>
                      {t('transfer.selectAllWritable')}
                    </Button>
                    <Button variant="ghost" size="xs" onClick={handleClearMatchSelections}>
                      {t('transfer.clearSelection2')}
                    </Button>
                  </div>
                </div>

                {/* Match Result Rows */}
                {filteredMatchEntries.length === 0 ? (
                  <EmptyState
                    compact
                    icon={<Music2 className="size-5" />}
                    title={t('transfer.noMatchRecordsUnder')}
                  />
                ) : (
                  <div className="rounded-xl border border-slate-200 dark:border-zinc-800 divide-y divide-slate-200 dark:divide-zinc-800 overflow-hidden">
                    {filteredMatchEntries.map(({ item, rowIdx }) => {
                      const activeCand = getActiveCandidate(item, chosenCandidateIdx[rowIdx]);
                      const isChecked = Boolean(checkedMatchRows[rowIdx]);
                      const statusEntry = MATCH_STATUS_META[item.status];
                      const isAlreadyInTarget =
                        item.status === 'ALREADY_EXISTS' ||
                        Boolean(activeCand?.alreadyInTargetPlaylist);
                      const isPlaying =
                        Boolean(activeCand?.track.previewUrl) &&
                        playingPreviewUrl === activeCand?.track.previewUrl;

                      const candidateOptions: SelectOption[] = item.candidates.map((c, cIdx) => {
                        const pct = Math.round(c.score * 100);
                        const verKey = VERSION_SHORT_LABELS[c.versionType];
                        const ver = verKey ? t(verKey) : c.versionType;
                        const dur = c.track.durationMs ? ` · ${formatDuration(c.track.durationMs)}` : '';
                        return {
                          value: String(cIdx),
                          label: `${c.track.title} - ${c.track.artists.join(' / ') || t('common.unknownArtist')} (${ver}${dur})`,
                          badge: c.alreadyInTargetPlaylist
                            ? t('transfer.exists', { pct })
                            : `${pct}%`,
                        };
                      });

                      const selectedIdxStr = String(
                        chosenCandidateIdx[rowIdx] ?? getInitialCandidateIndex(item),
                      );

                      return (
                        <div
                          key={`${item.input.index}-${rowIdx}`}
                          className={cn(
                            'p-3.5 sm:px-4 space-y-2.5 transition-colors',
                            isChecked
                              ? 'bg-blue-50/25 dark:bg-blue-950/15'
                              : 'bg-white dark:bg-zinc-900',
                          )}
                        >
                          <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                            {/* Left: Checkbox + Source Parsed Track */}
                            <div className="flex items-start gap-2.5 min-w-0 lg:w-[40%] shrink-0">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                disabled={!activeCand || committing}
                                onChange={() =>
                                  setCheckedMatchRows((prev) => ({
                                    ...prev,
                                    [rowIdx]: !prev[rowIdx],
                                  }))
                                }
                                aria-label={t('transfer.selectToWrite', { inputTitle: item.input.title })}
                                className="mt-1 rounded border-slate-300 dark:border-zinc-600 text-blue-600 focus:ring-blue-500 cursor-pointer disabled:cursor-not-allowed shrink-0"
                              />
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[11px] font-mono text-slate-400 dark:text-zinc-500">
                                    #{item.input.index + 1}
                                  </span>
                                  <span className="text-[13px] font-medium text-slate-900 dark:text-zinc-100 break-words">
                                    {item.input.title}
                                  </span>
                                  <Pill tone={statusEntry.tone}>
                                    {t(statusEntry.key)}
                                  </Pill>
                                </div>
                                <div className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                                  {item.input.artists.join(' / ') || t('common.unknownArtist')}
                                  {item.input.album ? ` · ${item.input.album}` : ''}
                                  {item.input.durationMs
                                    ? ` · ${formatDuration(item.input.durationMs)}`
                                    : ''}
                                </div>
                              </div>
                            </div>

                            {/* Arrow */}
                            <div className="hidden lg:flex items-center justify-center shrink-0 text-slate-300 dark:text-zinc-700">
                              <ArrowRight className="size-4" />
                            </div>

                            {/* Right: Matched Target Track */}
                            <div className="min-w-0 flex-1 pl-6 lg:pl-0">
                              {activeCand ? (
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="text-[13px] font-medium text-slate-900 dark:text-zinc-100 break-words">
                                        {activeCand.track.title}
                                      </span>
                                      <Pill tone={getScoreTone(activeCand.score)} mono>
                                        {Math.round(activeCand.score * 100)}%
                                      </Pill>
                                      {item.aiReranked && (
                                        <Pill tone="info">
                                          <Sparkles className="size-3" />
                                          AI
                                        </Pill>
                                      )}
                                      <VersionBadge version={activeCand.versionType} />
                                      {isAlreadyInTarget && (
                                        <Pill tone="success">
                                          {t('transfer.alreadyExists2')}
                                        </Pill>
                                      )}
                                      {activeCand.track.durationMs ? (
                                        <span className="text-[11.5px] font-mono text-slate-400 dark:text-zinc-500">
                                          {formatDuration(activeCand.track.durationMs)}
                                        </span>
                                      ) : null}
                                      <TrackOpenLinks track={activeCand.track} compact />
                                    </div>
                                    <div className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                                      {activeCand.track.artists.join(' / ') ||
                                        t('common.unknownArtist')}
                                      {activeCand.track.album ? ` · ${activeCand.track.album}` : ''}
                                    </div>
                                    {item.reason && (
                                      <div className="text-[11.5px] text-slate-400 dark:text-zinc-500">
                                        {localizeMatchReason(item.reason, isEn)}
                                      </div>
                                    )}
                                  </div>

                                  {activeCand.track.previewUrl ? (
                                    <Button
                                      variant="secondary"
                                      size="xs"
                                      onClick={() =>
                                        togglePreviewAudio(activeCand.track.previewUrl!)
                                      }
                                      title={
                                        isPlaying
                                          ? t('common.pausePreview')
                                          : t('common.play30sPreview')
                                      }
                                    >
                                      {isPlaying ? (
                                        <>
                                          <Pause className="size-3.5 text-blue-600 dark:text-blue-400" />
                                          <Volume2 className="size-3.5 text-blue-600 dark:text-blue-400 animate-pulse" />
                                        </>
                                      ) : (
                                        <>
                                          <Play className="size-3.5" />
                                          {t('common.preview')}
                                        </>
                                      )}
                                    </Button>
                                  ) : activeCand.track.platform === 'bilibili' ||
                                    activeCand.track.platform === 'youtube' ? (
                                    <Button
                                      variant="secondary"
                                      size="xs"
                                      onClick={() =>
                                        setVideoEmbedTarget({
                                          platform: activeCand.track.platform as
                                            | 'bilibili'
                                            | 'youtube',
                                          videoId: activeCand.track.trackId,
                                          title: activeCand.track.title,
                                          creatorName:
                                            activeCand.track.channelName ||
                                            activeCand.track.artists[0],
                                          externalUrl: activeCand.track.externalUrl,
                                        })
                                      }
                                    >
                                      <Play className="size-3.5" />
                                      {t('videoLibrary.embedPlay')}
                                    </Button>
                                  ) : null}
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5 flex-wrap text-xs text-slate-400 dark:text-zinc-500">
                                  {item.aiReranked && (
                                    <Pill tone="info">
                                      <Sparkles className="size-3" />
                                      AI
                                    </Pill>
                                  )}
                                  <span>
                                    {item.reason ||
                                      t('transfer.noMatchingTrackFound')}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Candidate Switcher when multiple candidates exist */}
                          {item.candidates.length > 1 && (
                            <div className="pl-6 lg:pl-[calc(40%+1.75rem)] flex flex-col sm:flex-row sm:items-center gap-2">
                              <span className="text-[11.5px] text-slate-500 dark:text-zinc-400 shrink-0">
                                {t('transfer.switchCandidateOptions', { candidatesLength: item.candidates.length })}
                              </span>
                              <div className="flex-1 min-w-0 max-w-xl">
                                <Select
                                  size="sm"
                                  value={selectedIdxStr}
                                  options={candidateOptions}
                                  onValueChange={(val) =>
                                    handleSelectCandidateForRow(rowIdx, val)
                                  }
                                  disabled={committing}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardBody>

              <CardFooter className="justify-between flex-wrap">
                <div className="text-xs text-slate-500 dark:text-zinc-400">
                  {t('transfer.selectedUniquePrefix')}{' '}
                  <span className="font-mono font-semibold text-slate-900 dark:text-zinc-100">
                    {selectedCommitTrackIds.length}
                  </span>{' '}
                  {t('transfer.selectedUniqueSuffix', {
                    createPart:
                      targetPlaylistMode === 'new' && newPlaylistName.trim()
                        ? t('transfer.willCreatePlaylistPart', { name: newPlaylistName.trim() })
                        : '',
                  })}
                </div>
                <Button
                  variant="primary"
                  size="md"
                  loading={committing}
                  disabled={selectedCommitTrackIds.length === 0}
                  onClick={() => void handleCommitTracks()}
                >
                  {!committing &&
                    (targetPlaylistMode === 'new' ? (
                      <Plus className="size-4" />
                    ) : (
                      <CheckCircle2 className="size-4" />
                    ))}
                  {committing
                    ? t('transfer.writingToTargetPlaylist')
                    : t('transfer.writeSelectedTrackS', { selectedCommitTrackIdsLength: selectedCommitTrackIds.length })}
                </Button>
              </CardFooter>
            </Card>
          )}
        </div>
      )}

      {/* ====================================================================
          TAB 2: PLAYLIST EXPORT
         ==================================================================== */}
      {activeTab === 'export' && (
        <div className="max-w-4xl space-y-6">
          <Card>
            <CardHeader
              title={t('transfer.selectExportSource')}
              description={t('transfer.exportAnyConnectedPlatform')}
              icon={<Download className="size-4" />}
            />
            <CardBody className="space-y-5">
              {/* Source Mode Selector Cards */}
              <div
                className={cn(
                  'grid grid-cols-1 gap-3',
                  exportParsedResult ? 'sm:grid-cols-3' : 'sm:grid-cols-2',
                )}
              >
                {(
                  [
                    {
                      value: 'account' as ExportSourceMode,
                      title: t('transfer.fromConnectedAccount'),
                      desc: t('transfer.readTracksFromAny'),
                      icon: ListMusic,
                    },
                    {
                      value: 'link' as ExportSourceMode,
                      title: t('transfer.fromPublicShareLink'),
                      desc: t('transfer.noAccountRequiredPaste'),
                      icon: Link2,
                    },
                    ...(exportParsedResult
                      ? [
                          {
                            value: 'parsed' as ExportSourceMode,
                            title: t('transfer.exportParsedList2'),
                            desc: t('transfer.tracks2', { value: exportParsedResult.playlistName, tracksLength: exportParsedResult.tracks.length }),
                            icon: FileText,
                          },
                        ]
                      : []),
                  ] as const
                ).map((opt) => {
                  const Icon = opt.icon;
                  const active = exportSourceMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setExportSourceMode(opt.value);
                        setExportPreview(null);
                      }}
                      className={cn(
                        'p-3.5 rounded-xl border text-left flex flex-col gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
                        active
                          ? 'border-blue-500 dark:border-blue-400 bg-blue-50/50 dark:bg-blue-950/30 ring-1 ring-blue-500/25'
                          : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-slate-300 dark:hover:border-zinc-700',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 w-full">
                        <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                          <span
                            className={cn(
                              'size-7 rounded-lg inline-grid place-items-center shrink-0',
                              active
                                ? 'bg-blue-100 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400'
                                : 'bg-slate-100 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400',
                            )}
                          >
                            <Icon className="size-3.5" />
                          </span>
                          {opt.title}
                        </span>
                        <span
                          className={cn(
                            'size-4 rounded-full border inline-grid place-items-center shrink-0',
                            active
                              ? 'border-blue-600 dark:border-blue-500 bg-blue-600 dark:bg-blue-500 text-white'
                              : 'border-slate-300 dark:border-zinc-600 bg-white dark:bg-zinc-900',
                          )}
                          aria-hidden="true"
                        >
                          {active && <Check className="size-2.5" />}
                        </span>
                      </div>
                      <p className="text-[11.5px] leading-relaxed text-slate-500 dark:text-zinc-400">
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Export Source Form */}
              {exportSourceMode === 'account' && (
                <>
                  {accounts.length === 0 ? (
                    <AlertBanner
                      tone="warning"
                      title={t('transfer.noMusicPlatformAccounts')}
                      description={t('transfer.connectAnAccountOn')}
                    />
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <FormField label={t('transfer.selectAccount')} htmlFor="export-account">
                        <Select
                          id="export-account"
                          value={exportAccountId}
                          options={allAccountOptions}
                          placeholder={t('transfer.selectAPlatformAccount')}
                          onValueChange={(val) => {
                            setExportAccountId(val);
                            setExportPreview(null);
                          }}
                        />
                      </FormField>

                      {isExportAccountPublicOnly ? (
                        <FormField
                          label={t('common.publicPlaylistIdOr')}
                          htmlFor="export-playlist-input"
                          help={t('transfer.readOnlyAccountsCannot')}
                        >
                          <Input
                            id="export-playlist-input"
                            mono
                            value={exportPlaylistId}
                            onChange={(e) => {
                              setExportPlaylistId(e.target.value);
                              setExportPreview(null);
                            }}
                            placeholder={t('common.pastePublicPlaylistId')}
                          />
                        </FormField>
                      ) : (
                        <FormField
                          label={t('transfer.selectPlaylistToExport')}
                          htmlFor="export-playlist"
                          action={
                            <button
                              type="button"
                              disabled={loadingExportPlaylists || !exportAccountId}
                              onClick={() => void loadExportPlaylists(exportAccountId)}
                              className="inline-flex items-center gap-1 h-6 px-1.5 rounded-md text-xs font-medium text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                            >
                              <RefreshCw
                                className={cn('size-3', loadingExportPlaylists && 'animate-spin')}
                              />
                              {t('common.refresh')}
                            </button>
                          }
                          help={
                            loadingExportPlaylists
                              ? t('transfer.loadingPlaylists')
                              : exportAccountId && exportPlaylists.length === 0
                                ? t('transfer.noReadablePlaylistsIn')
                                : undefined
                          }
                        >
                          <Select
                            id="export-playlist"
                            value={exportPlaylistId}
                            options={exportPlaylistOptions}
                            placeholder={
                              loadingExportPlaylists
                                ? t('common.loadingPlaylists')
                                : t('common.selectAPlaylist')
                            }
                            onValueChange={(val) => {
                              setExportPlaylistId(val);
                              setExportPreview(null);
                            }}
                            disabled={loadingExportPlaylists || exportPlaylists.length === 0}
                          />
                        </FormField>
                      )}
                    </div>
                  )}
                  {(() => {
                    const exportAcc = accounts.find((a) => a.id === exportAccountId);
                    if (!exportAcc || !isVideoPlatform(exportAcc.platform)) return null;
                    return (
                      <div className="rounded-xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/40 px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap">
                        <div className="space-y-0.5">
                          <div className="text-xs font-medium text-slate-800 dark:text-zinc-200">
                            {t('transfer.cleanVideoTitlesLabel')}
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                            {t('transfer.cleanVideoTitlesHelp')}
                          </p>
                        </div>
                        <Switch
                          checked={exportCleanVideoTitles}
                          onChange={(checked) => {
                            setExportCleanVideoTitles(checked);
                            setExportPreview(null);
                          }}
                          ariaLabel={t('transfer.cleanVideoTitlesLabel')}
                        />
                      </div>
                    );
                  })()}
                </>
              )}

              {exportSourceMode === 'link' && (
                <div className="space-y-3">
                  <FormField
                    label={t('transfer.pastePublicPlaylistUrl')}
                    htmlFor="export-share-link"
                    help={t('transfer.parseThePublicLink')}
                  >
                    <Textarea
                      id="export-share-link"
                      rows={3}
                      value={exportLinkInput}
                      onChange={(e) => setExportLinkInput(e.target.value)}
                      placeholder={t('transfer.pasteAPublicPlaylist')}
                    />
                  </FormField>

                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    {exportParsedResult ? (
                      <div className="inline-flex items-center gap-2 flex-wrap text-xs">
                        <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span className="font-medium text-slate-900 dark:text-zinc-100">
                          {t('transfer.parsed', { value: exportParsedResult.playlistName })}
                        </span>
                        <Pill tone="info" mono>
                          {t('transfer.tracks3', { tracksLength: exportParsedResult.tracks.length })}
                        </Pill>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400 dark:text-zinc-500">
                        {t('transfer.clickTheButtonOn')}
                      </span>
                    )}

                    <Button
                      variant="secondary"
                      size="sm"
                      loading={exportParsingLink}
                      disabled={!exportLinkInput.trim()}
                      onClick={() => void handleParseExportLink()}
                    >
                      {!exportParsingLink && <Link2 className="size-3.5" />}
                      {exportParsingLink
                        ? t('transfer.parsing2')
                        : t('transfer.parsePublicLink')}
                    </Button>
                  </div>
                </div>
              )}

              {exportSourceMode === 'parsed' && exportParsedResult && (
                <AlertBanner
                  tone="info"
                  title={t('transfer.loadedParsedTracklist', { value: exportParsedResult.playlistName })}
                  description={t('transfer.containsTracksChooseAny', { tracksLength: exportParsedResult.tracks.length })}
                />
              )}

              {/* Format Selector Cards */}
              <section className="space-y-3 pt-2 border-t border-slate-200/80 dark:border-zinc-800">
                <div className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  {t('transfer.chooseExportFormat')}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {EXPORT_FORMAT_CARDS.map((card) => {
                    const Icon = card.icon;
                    const active = exportFormat === card.value;
                    return (
                      <button
                        key={card.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setExportFormat(card.value);
                          setExportPreview(null);
                        }}
                        className={cn(
                          'p-3.5 rounded-xl border text-left flex flex-col gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
                          active
                            ? 'border-blue-500 dark:border-blue-400 bg-blue-50/50 dark:bg-blue-950/30 ring-1 ring-blue-500/25'
                            : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-slate-300 dark:hover:border-zinc-700',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                            <span
                              className={cn(
                                'size-7 rounded-lg inline-grid place-items-center shrink-0',
                                active
                                  ? 'bg-blue-100 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400'
                                  : 'bg-slate-100 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400',
                              )}
                            >
                              <Icon className="size-3.5" />
                            </span>
                            {t(card.titleKey)}
                          </span>
                          <span
                            className={cn(
                              'size-4 rounded-full border inline-grid place-items-center shrink-0',
                              active
                                ? 'border-blue-600 dark:border-blue-500 bg-blue-600 dark:bg-blue-500 text-white'
                                : 'border-slate-300 dark:border-zinc-600 bg-white dark:bg-zinc-900',
                            )}
                            aria-hidden="true"
                          >
                            {active && <Check className="size-2.5" />}
                          </span>
                        </div>
                        <p className="text-[11.5px] leading-relaxed text-slate-500 dark:text-zinc-400">
                          {t(card.descKey)}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {exportFormat === 'txt' && (
                  <div className="max-w-xs pt-1">
                    <FormField
                      label={t('transfer.plainTextLineFormat')}
                      htmlFor="export-text-order"
                    >
                      <Select
                        id="export-text-order"
                        value={exportTextOrder}
                        options={textOrderOptions}
                        onValueChange={(val) => {
                          setExportTextOrder(val as TransferTextOrder);
                          setExportPreview(null);
                        }}
                      />
                    </FormField>
                  </div>
                )}
              </section>
            </CardBody>

            <CardFooter className="justify-between flex-wrap">
              <span className="text-xs text-slate-400 dark:text-zinc-500">
                {t('transfer.exportFilesAreGenerated')}
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  variant="secondary"
                  size="md"
                  loading={exportingPreview}
                  disabled={
                    exportingDownload ||
                    (exportSourceMode === 'account' &&
                      (!exportAccountId || !exportPlaylistId.trim())) ||
                    (exportSourceMode !== 'account' && !exportParsedResult)
                  }
                  onClick={() => void handleExportAction('preview')}
                >
                  {!exportingPreview && <Eye className="size-4" />}
                  {t('transfer.previewExport')}
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  loading={exportingDownload}
                  disabled={
                    exportingPreview ||
                    (exportSourceMode === 'account' &&
                      (!exportAccountId || !exportPlaylistId.trim())) ||
                    (exportSourceMode !== 'account' && !exportParsedResult)
                  }
                  onClick={() => void handleExportAction('download')}
                >
                  {!exportingDownload && <Download className="size-4" />}
                  {exportingDownload
                    ? t('transfer.generating')
                    : t('transfer.generateDownload')}
                </Button>
              </div>
            </CardFooter>
          </Card>

          {/* Export Content Preview Box */}
          {exportPreview && (
            <Card>
              <CardHeader
                title={
                  <span className="inline-flex items-center gap-2 flex-wrap">
                    <span>{t('transfer.exportPreview')}</span>
                    <span className="font-mono text-xs font-normal text-slate-500 dark:text-zinc-400">
                      {exportPreview.fileName}
                    </span>
                  </span>
                }
                description={
                  previewLines.truncated
                    ? t('transfer.showingFirst30Of', { previewLinesTotalLines: previewLines.totalLines, exportPreviewTrackCount: exportPreview.trackCount })
                    : t('transfer.linesTotalTracks', { previewLinesTotalLines: previewLines.totalLines, exportPreviewTrackCount: exportPreview.trackCount })
                }
                action={
                  <div className="flex items-center gap-2">
                    <Button variant="secondary" size="xs" onClick={() => void handleCopyPreview()}>
                      <Copy className="size-3.5" />
                      {t('transfer.copyAll')}
                    </Button>
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => {
                        triggerFileDownload(exportPreview);
                        onNotify(
                          t('transfer.downloaded', { exportPreviewFileName: exportPreview.fileName }),
                        );
                      }}
                    >
                      <Download className="size-3.5" />
                      {t('transfer.downloadFile')}
                    </Button>
                  </div>
                }
              />
              <CardBody>
                <pre className="rounded-xl bg-slate-950 text-slate-100 dark:bg-zinc-950 border border-slate-800 dark:border-zinc-800 p-4 text-xs font-mono leading-relaxed overflow-x-auto max-h-96 overflow-y-auto whitespace-pre">
                  {previewLines.text}
                </pre>
              </CardBody>
            </Card>
          )}
        </div>
      )}

      {/* Official Embed Video Preview Modal for matched Bilibili / YouTube candidates */}
      <Modal
        open={Boolean(videoEmbedTarget)}
        onClose={() => setVideoEmbedTarget(null)}
        title={videoEmbedTarget?.title ?? ''}
        description={videoEmbedTarget?.creatorName}
        size="xl"
      >
        {videoEmbedTarget && <VideoEmbedPlayer target={videoEmbedTarget} />}
      </Modal>
    </div>
  );
}
