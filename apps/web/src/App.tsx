import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowUpCircle,
  BarChart3,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  Compass,
  Disc3,
  History,
  Languages,
  LayoutDashboard,
  ListMusic,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings,
  ShieldAlert,
  Sun,
  User,
  Users,
  Video,
  X,
} from 'lucide-react';
import type {
  AiSettings,
  AuthStatusDto,
  DeadTrackMonitorStatusDto,
  NotificationSettings,
  Platform,
  PlatformAccountDto,
  ReviewItemDto,
  SyncProgressEvent,
  SyncRuleDto,
  SyncRunDto,
  SystemVersionStatusDto,
} from '@tunesync/shared';
import { api } from './api';
import { useTheme } from './lib/theme';
import { localizeAlertMessage, useI18n } from './lib/i18n';
import { Button, StatusDot, cn } from './components/ui';
import { PlatformLogo } from './components/PlatformLogos';
import { getPlatformLabel } from './components/Badges';
import { LoginScreen } from './components/LoginScreen';
import tunesyncLogoSvg from './assets/tunesync-logo.svg';
import { DashboardPage } from './pages/DashboardPage';
import { DailyDiscoveryPage } from './pages/DailyDiscoveryPage';
import { LibraryPage } from './pages/LibraryPage';
import { VideoLibraryPage } from './pages/VideoLibraryPage';
import { InsightsPage } from './pages/InsightsPage';
import { AccountsPage } from './pages/AccountsPage';
import { RulesPage } from './pages/RulesPage';
import { HistoryPage } from './pages/HistoryPage';
import { ReviewsPage } from './pages/ReviewsPage';
import { DeadTracksPage } from './pages/DeadTracksPage';
import { PlaylistTransferPage } from './pages/PlaylistTransferPage';
import { SettingsPage } from './pages/SettingsPage';

type Tab =
  | 'dashboard'
  | 'daily-discovery'
  | 'library'
  | 'video-library'
  | 'insights'
  | 'accounts'
  | 'rules'
  | 'history'
  | 'reviews'
  | 'dead-tracks'
  | 'transfer'
  | 'settings';
type SseStatus = 'connecting' | 'connected' | 'stale';

interface NavItem {
  id: Tab;
  label: string;
  icon: typeof LayoutDashboard;
  badge?: number;
  attention?: boolean;
  activeSync?: boolean;
}

interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
}

const SIDEBAR_STORAGE_KEY = 'tunesync:sidebar-collapsed';

const TAB_PATHS: Record<Tab, string> = {
  dashboard: '/',
  'daily-discovery': '/daily-discovery',
  library: '/library',
  'video-library': '/video-library',
  insights: '/insights',
  rules: '/rules',
  history: '/history',
  reviews: '/reviews',
  'dead-tracks': '/dead-tracks',
  transfer: '/transfer',
  accounts: '/accounts',
  settings: '/settings',
};

function resolveTabFromLocation(pathname: string, search: string): Tab {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  if (cleanPath === '/daily-discovery') return 'daily-discovery';
  if (cleanPath === '/library') return 'library';
  if (cleanPath === '/video-library') return 'video-library';
  if (cleanPath === '/insights') return 'insights';
  if (cleanPath === '/rules') return 'rules';
  if (cleanPath === '/history') return 'history';
  if (cleanPath === '/reviews') return 'reviews';
  if (cleanPath === '/dead-tracks') return 'dead-tracks';
  if (cleanPath === '/transfer') return 'transfer';
  if (cleanPath === '/accounts') return 'accounts';
  if (cleanPath === '/settings') return 'settings';
  if (cleanPath === '/dashboard') return 'dashboard';

  // Backwards compatibility for legacy ?tab=... query links
  const param = new URLSearchParams(search).get('tab');
  if (
    param === 'dashboard' ||
    param === 'daily-discovery' ||
    param === 'library' ||
    param === 'video-library' ||
    param === 'insights' ||
    param === 'accounts' ||
    param === 'rules' ||
    param === 'history' ||
    param === 'reviews' ||
    param === 'dead-tracks' ||
    param === 'transfer' ||
    param === 'settings'
  ) {
    return param;
  }
  return 'dashboard';
}

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function App() {
  const [tab, setTab] = useState<Tab>(() =>
    resolveTabFromLocation(window.location.pathname, window.location.search),
  );

  const { theme, toggleTheme } = useTheme();
  const { isEn, toggleLocale, t } = useI18n();
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readSidebarCollapsed);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [accounts, setAccounts] = useState<PlatformAccountDto[]>([]);
  const [rules, setRules] = useState<SyncRuleDto[]>([]);
  const [runs, setRuns] = useState<SyncRunDto[]>([]);
  const [reviews, setReviews] = useState<ReviewItemDto[]>([]);
  const [actionableReviewCount, setActionableReviewCount] = useState<number>(0);
  const [deadTrackStatus, setDeadTrackStatus] = useState<DeadTrackMonitorStatusDto | null>(null);
  const [aiSettings, setAiSettings] = useState<AiSettings | null>(null);
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authStatus, setAuthStatus] = useState<AuthStatusDto | null>(null);
  const [versionStatus, setVersionStatus] = useState<SystemVersionStatusDto | null>(null);
  const [events, setEvents] = useState<SyncProgressEvent[]>([]);
  const [busyRuleIds, setBusyRuleIds] = useState<Set<string>>(() => new Set());
  const [syncingAll, setSyncingAll] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [sseStatus, setSseStatus] = useState<SseStatus>('connecting');
  const [toast, setToast] = useState<{ id: number; msg: string; isError: boolean } | null>(null);

  const lastSseAtRef = useRef<number>(0);
  const lastLiveRefreshRef = useRef<number>(0);
  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef<number>(0);
  const tRef = useRef(t);
  tRef.current = t;
  const isEnRef = useRef(isEn);
  isEnRef.current = isEn;

  const notify = useCallback((rawMsg: string, isError = false) => {
    const msg = localizeAlertMessage(rawMsg, isEnRef.current);
    const id = ++toastSeqRef.current;
    setToast({ id, msg, isError });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
      toastTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const refreshDeadTrackBadge = useCallback(async (nextStatus?: DeadTrackMonitorStatusDto) => {
    if (nextStatus) {
      setDeadTrackStatus(nextStatus);
      return;
    }
    const status = await api.getDeadTrackStatus().catch(() => null);
    if (status) setDeadTrackStatus(status);
  }, []);

  const refreshAll = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!options.silent) setRefreshing(true);
      try {
        const [accs, rls, rns, revList, ai, notif, deadStatus] = await Promise.all([
          api.getAccounts(),
          api.getRules(),
          api.getRuns(),
          api.getReviewsList({ bucket: 'actionable', page: 1, pageSize: 20 }),
          api.getAiSettings().catch(() => null),
          api.getNotificationSettings().catch(() => null),
          api.getDeadTrackStatus().catch(() => null),
        ]);
        setAccounts(accs);
        setRules(rls);
        setRuns(rns);
        setReviews(revList.items);
        setActionableReviewCount(revList.counts.actionable);
        if (ai) setAiSettings(ai);
        if (notif) setNotificationSettings(notif);
        if (deadStatus) setDeadTrackStatus(deadStatus);
      } catch (err) {
        if (!options.silent) {
          notify(
            err instanceof Error
              ? err.message
              : tRef.current('app.failedToLoadData'),
            true,
          );
        }
      } finally {
        if (!options.silent) setRefreshing(false);
      }
    },
    [notify],
  );

  const isUnlocked = authChecked && (!authStatus?.enabled || authStatus.authenticated);

  useEffect(() => {
    let active = true;
    api
      .getAuthStatus()
      .then((status) => {
        if (!active) return;
        setAuthStatus(status);
        setAuthChecked(true);
      })
      .catch(() => {
        if (!active) return;
        setAuthStatus({
          enabled: false,
          authenticated: true,
          managedByEnv: false,
          hasPassword: false,
        });
        setAuthChecked(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    api
      .getSystemVersion()
      .then((status) => {
        if (active) setVersionStatus(status);
      })
      .catch(() => {
        // Non-blocking version check
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onAuthRequired = () => {
      setAuthStatus((prev) => ({
        enabled: true,
        authenticated: false,
        managedByEnv: prev?.managedByEnv ?? false,
        hasPassword: true,
      }));
    };
    window.addEventListener('tunesync:auth-required', onAuthRequired);
    return () => window.removeEventListener('tunesync:auth-required', onAuthRequired);
  }, []);

  useEffect(() => {
    if (!isUnlocked) return;
    refreshAll();
    const params = new URLSearchParams(window.location.search);
    if (params.get('spotify_connected') === '1') {
      notify(tRef.current('app.spotifyPkceAuthorizationSucceeded'));
      setTab('accounts');
      window.history.replaceState({}, '', TAB_PATHS.accounts);
    } else if (params.get('spotify_error')) {
      const errMsg = params.get('spotify_error') ?? '';
      notify(
        tRef.current('app.spotifyAuthorizationFailed', { errMsg }),
        true,
      );
      setTab('accounts');
      window.history.replaceState({}, '', TAB_PATHS.accounts);
    } else if (params.get('tidal_connected') === '1') {
      notify(tRef.current('app.tidalOauth20'));
      setTab('accounts');
      window.history.replaceState({}, '', TAB_PATHS.accounts);
    } else if (params.get('tidal_error')) {
      const errMsg = params.get('tidal_error') ?? '';
      notify(
        tRef.current('app.tidalAuthorizationFailed', { errMsg }),
        true,
      );
      setTab('accounts');
      window.history.replaceState({}, '', TAB_PATHS.accounts);
    } else if (params.get('youtube_connected') === '1') {
      notify(tRef.current('app.youtubeOauthConnected'));
      setTab('accounts');
      window.history.replaceState({}, '', TAB_PATHS.accounts);
    } else if (params.get('youtube_error')) {
      const errMsg = params.get('youtube_error') ?? '';
      notify(
        tRef.current('app.youtubeAuthorizationFailed', { errMsg }),
        true,
      );
      setTab('accounts');
      window.history.replaceState({}, '', TAB_PATHS.accounts);
    } else {
      // Normalize legacy /?tab=xxx or unknown paths to canonical route path
      const canonical = TAB_PATHS[resolveTabFromLocation(window.location.pathname, window.location.search)];
      if (window.location.pathname !== canonical || params.has('tab')) {
        window.history.replaceState({}, '', canonical);
      }
    }
  }, [isUnlocked, refreshAll, notify]);

  useEffect(() => {
    const onPopState = () => {
      setTab(resolveTabFromLocation(window.location.pathname, window.location.search));
      setMobileNavOpen(false);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Auto-refresh silently when switching pages or returning to the browser tab
  useEffect(() => {
    if (!isUnlocked) return;
    refreshAll({ silent: true });
  }, [isUnlocked, tab, refreshAll]);

  useEffect(() => {
    if (!isUnlocked) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshAll({ silent: true });
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [isUnlocked, refreshAll]);

  useEffect(() => {
    if (!isUnlocked) return;
    const unsubscribe = api.subscribeProgress((event) => {
      const now = Date.now();
      lastSseAtRef.current = now;
      setSseStatus('connected');
      if (event.type === 'heartbeat') {
        if (event.message === 'connected') {
          refreshAll({ silent: true });
        }
        return;
      }
      // Append chronologically so newest log lines appear at the bottom like a standard terminal
      setEvents((prev) => [...prev, event].slice(-200));

      if (event.type === 'sync_finished' || event.type === 'sync_error' || event.type === 'sync_started') {
        lastLiveRefreshRef.current = now;
        refreshAll({ silent: true });
      } else if (event.type === 'track_processed' && now - lastLiveRefreshRef.current >= 3000) {
        // Throttled live refresh every 3s during long syncs so Review Queue & counts update in real time
        lastLiveRefreshRef.current = now;
        refreshAll({ silent: true });
      }
    });

    const timer = window.setInterval(() => {
      if (lastSseAtRef.current > 0 && Date.now() - lastSseAtRef.current > 45_000) {
        setSseStatus('stale');
      }
    }, 10_000);

    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [isUnlocked, refreshAll]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileNavOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  };

  const handleNavigate = useCallback((nextTab: Tab) => {
    setTab(nextTab);
    setMobileNavOpen(false);
    const nextPath = TAB_PATHS[nextTab];
    if (window.location.pathname !== nextPath || window.location.search) {
      window.history.pushState({}, '', nextPath);
    }
  }, []);

  const handleOpenLocalDedup = useCallback(() => {
    setTab('transfer');
    setMobileNavOpen(false);
    const destination = `${TAB_PATHS.transfer}?localView=dedup`;
    if (`${window.location.pathname}${window.location.search}` !== destination) {
      window.history.pushState({}, '', destination);
    }
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, []);

  const handleLinkClick = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>, nextTab: Tab) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
        return;
      }
      e.preventDefault();
      handleNavigate(nextTab);
    },
    [handleNavigate],
  );

  const handleSyncRule = async (ruleId: string) => {
    setBusyRuleIds((prev) => {
      if (prev.has(ruleId)) return prev;
      const next = new Set(prev);
      next.add(ruleId);
      return next;
    });
    try {
      const run = await api.syncRule(ruleId, true);
      await refreshAll();
      notify(
        t('app.syncCompletedSummary', {
          added: run.addedCount,
          removedPart: run.removedCount
            ? t('app.syncCompletedRemovedPart', { count: run.removedCount })
            : '',
          degraded: run.degradedCount,
          review: run.reviewCount,
          notFound: run.notFoundCount,
        }),
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyRuleIds((prev) => {
        if (!prev.has(ruleId)) return prev;
        const next = new Set(prev);
        next.delete(ruleId);
        return next;
      });
    }
  };

  const handleCancelSyncRule = async (ruleId: string) => {
    try {
      const res = await api.cancelSyncRule(ruleId);
      notify(res.message);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleSyncAllRules = async () => {
    setSyncingAll(true);
    try {
      const res = await api.syncAllRules();
      await refreshAll();
      notify(
        t('app.batchSyncCompleted', {
          started: res.started,
          skippedPart:
            res.skipped > 0 ? t('app.batchSyncSkippedPart', { count: res.skipped }) : '',
        }),
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSyncingAll(false);
    }
  };

  const deadTrackOpenCount = deadTrackStatus?.summary.open ?? 0;
  const activeRuleIds = new Set<string>([
    ...rules.filter((r) => r.isRunning).map((r) => r.id),
    ...busyRuleIds,
  ]);
  const runningRunsCount = Math.max(
    runs.filter((r) => r.status === 'RUNNING').length,
    activeRuleIds.size,
  );

  const navGroups: NavGroup[] = [
    {
      id: 'workspace',
      label: t('app.workspace'),
      items: [
        { id: 'dashboard', label: t('common.overview'), icon: LayoutDashboard },
        {
          id: 'rules',
          label: t('common.syncRules'),
          icon: ListMusic,
          badge: rules.length || undefined,
        },
        {
          id: 'history',
          label: t('app.history'),
          icon: History,
          badge: runningRunsCount > 0 ? runningRunsCount : undefined,
          activeSync: runningRunsCount > 0,
        },
        {
          id: 'reviews',
          label: t('common.reviewQueue'),
          icon: CheckSquare,
          badge: actionableReviewCount || undefined,
          attention: actionableReviewCount > 0,
        },
      ],
    },
    {
      id: 'library',
      label: t('app.library'),
      items: [
        { id: 'daily-discovery', label: t('app.dailyDiscovery'), icon: Compass },
        { id: 'library', label: t('common.myLibrary'), icon: Disc3 },
        { id: 'video-library', label: t('app.videoLibrary'), icon: Video },
        { id: 'insights', label: t('app.insights'), icon: BarChart3 },
        {
          id: 'dead-tracks',
          label: t('app.deadTracks'),
          icon: ShieldAlert,
          badge: deadTrackOpenCount > 0 ? deadTrackOpenCount : undefined,
          attention: deadTrackOpenCount > 0,
        },
        { id: 'transfer', label: t('app.importExport'), icon: ArrowLeftRight },
      ],
    },
    {
      id: 'config',
      label: t('app.configuration'),
      items: [
        {
          id: 'accounts',
          label: t('common.accounts'),
          icon: Users,
          badge: accounts.length || undefined,
        },
        { id: 'settings', label: t('common.settings'), icon: Settings },
      ],
    },
  ];

  const allNavItems = navGroups.flatMap((g) => g.items);
  const currentNav = allNavItems.find((i) => i.id === tab) ?? allNavItems[0]!;
  const activeAccountsCount = accounts.filter((a) => a.healthStatus === 'ACTIVE').length;

  useEffect(() => {
    document.title = `${currentNav.label} · Tunesync`;
  }, [currentNav.label]);

  const renderNavContent = (collapsed: boolean) => (
    <>
      <div
        className={cn(
          'min-h-14 pt-3 pb-2 flex items-center gap-2.5 shrink-0',
          collapsed ? 'px-3 justify-center' : 'px-4 justify-between',
        )}
      >
        <a
          href={TAB_PATHS.dashboard}
          onClick={(e) => handleLinkClick(e, 'dashboard')}
          className="flex items-center gap-2.5 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 rounded-lg"
          title={t('app.tunesyncOverview')}
        >
          <img
            src={tunesyncLogoSvg}
            alt="Tunesync"
            className="size-8 shrink-0 select-none"
          />
          {!collapsed && (
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold tracking-tight text-slate-900 dark:text-zinc-100 leading-tight truncate">
                Tunesync
              </span>
              <span className="block text-[11px] text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                {t('app.localCrossPlatformSync')}
              </span>
            </span>
          )}
        </a>

        {!collapsed && mobileNavOpen && (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            className="lg:hidden"
            onClick={() => setMobileNavOpen(false)}
            aria-label={t('app.closeNavigationMenu')}
          >
            <X className="size-4" />
          </Button>
        )}
      </div>

      <nav
        aria-label={t('app.primaryNavigation')}
        className={cn(
          'flex-1 min-h-0 min-w-0 overflow-y-auto py-2 space-y-5',
          collapsed ? 'px-2.5' : 'px-3',
        )}
      >
        {navGroups.map((group) => (
          <div key={group.id} className="space-y-1">
            {!collapsed && (
              <div className="px-2.5 pb-1 text-xs font-medium text-slate-400 dark:text-zinc-500">
                {group.label}
              </div>
            )}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <a
                    key={item.id}
                    href={TAB_PATHS[item.id]}
                    onClick={(e) => handleLinkClick(e, item.id)}
                    aria-current={active ? 'page' : undefined}
                    title={collapsed ? item.label : undefined}
                    className={cn(
                      'w-full flex items-center rounded-lg text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
                      collapsed
                        ? 'justify-center p-2 relative'
                        : 'justify-between gap-2.5 px-2.5 py-1.5',
                      active
                        ? 'bg-slate-200/80 dark:bg-zinc-800 text-slate-900 dark:text-zinc-100'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-slate-200/50 dark:hover:bg-zinc-800/60',
                    )}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={cn(
                          'size-4 shrink-0',
                          active
                            ? 'text-slate-900 dark:text-zinc-100'
                            : 'text-slate-500 dark:text-zinc-400',
                        )}
                      />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                    </span>

                    {!collapsed && item.badge !== undefined && (
                      <span
                        className={cn(
                          'text-[10.5px] px-1.5 py-0.5 rounded-full font-mono shrink-0 leading-none inline-flex items-center gap-1',
                          item.activeSync
                            ? 'bg-blue-100 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300'
                            : item.attention
                              ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300'
                              : 'bg-white/80 dark:bg-zinc-900/80 text-slate-500 dark:text-zinc-400',
                        )}
                      >
                        {item.activeSync && (
                          <span
                            className="size-1.5 rounded-full bg-blue-500 animate-pulse"
                            aria-hidden="true"
                          />
                        )}
                        {item.badge}
                      </span>
                    )}

                    {collapsed && (item.activeSync || item.attention) && (
                      <span
                        className={cn(
                          'absolute top-1.5 right-1.5 size-1.5 rounded-full',
                          item.activeSync ? 'bg-blue-500 animate-pulse' : 'bg-amber-500',
                        )}
                        aria-hidden="true"
                      />
                    )}
                  </a>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className={cn('p-3 shrink-0', collapsed && 'flex justify-center')}>
        {(() => {
          const enabledRulesCount = rules.filter((r) => r.enabled).length;
          const runningCount = activeRuleIds.size;
          const allHealthy = accounts.length > 0 && activeAccountsCount === accounts.length;
          const statusTone =
            runningCount > 0
              ? 'info'
              : accounts.length === 0
                ? 'neutral'
                : allHealthy
                  ? 'success'
                  : 'warning';
          const statusTitle =
            runningCount > 0
              ? t('app.syncing')
              : accounts.length === 0
                ? t('app.noAccounts')
                : allHealthy
                  ? t('app.engineReady')
                  : t('app.checkCredentials');

          if (collapsed) {
            return (
              <div
                className="size-9 rounded-lg bg-slate-200/70 dark:bg-zinc-800 grid place-items-center"
                title={t('app.accountsActiveRulesEnabled', { statusTitle, activeAccountsCount, accountsLength: accounts.length, enabledRulesCount, rulesLength: rules.length })}
              >
                <span
                  className={cn(
                    'size-2 rounded-full',
                    statusTone === 'info'
                      ? 'bg-blue-500 animate-pulse'
                      : statusTone === 'success'
                        ? 'bg-emerald-500'
                        : statusTone === 'warning'
                          ? 'bg-amber-500'
                          : 'bg-slate-400 dark:bg-zinc-500',
                  )}
                />
              </div>
            );
          }

          const platforms: Platform[] = [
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
            'navidrome',
            'jellyfin',
            'plex',
          ];

          const connectedPlatforms = platforms.filter((platform) =>
            accounts.some((a) => a.platform === platform),
          );

          return (
            <div className="rounded-xl bg-white dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800 px-3 py-2.5 space-y-2.5 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={cn(
                      'size-2 rounded-full shrink-0',
                      statusTone === 'info'
                        ? 'bg-blue-500 animate-pulse'
                        : statusTone === 'success'
                          ? 'bg-emerald-500'
                          : statusTone === 'warning'
                            ? 'bg-amber-500'
                            : 'bg-slate-400 dark:bg-zinc-500',
                    )}
                    aria-hidden="true"
                  />
                  <span className="text-xs font-medium text-slate-900 dark:text-zinc-100 truncate">
                    {statusTitle}
                  </span>
                </div>
                <span
                  className={cn(
                    'text-[10.5px] font-mono shrink-0 px-1.5 py-0.5 rounded-md leading-none',
                    runningCount > 0
                      ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                      : 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400',
                  )}
                >
                  {runningCount > 0
                    ? t('app.running', { runningCount })
                    : t('app.rules', { enabledRulesCount, rulesLength: rules.length })}
                </span>
              </div>

              <a
                href={TAB_PATHS.accounts}
                onClick={(e) => handleLinkClick(e, 'accounts')}
                className="block w-full text-left pt-2 border-t border-slate-100 dark:border-zinc-800/80 space-y-2 group cursor-pointer"
                title={t('app.clickToManageConnected')}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500 dark:text-zinc-400 group-hover:text-slate-700 dark:group-hover:text-zinc-300 transition-colors">
                    {t('app.connected')}
                  </span>
                  <span
                    className={cn(
                      'text-[11px] font-mono shrink-0',
                      allHealthy
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : accounts.length > 0
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-slate-400 dark:text-zinc-500',
                    )}
                  >
                    {accounts.length > 0
                      ? t('app.active', { activeAccountsCount, accountsLength: accounts.length })
                      : t('app.connect')}
                  </span>
                </div>

                {connectedPlatforms.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {connectedPlatforms.map((platform) => {
                      const matched = accounts.filter((a) => a.platform === platform);
                      const healthy = matched.every((a) => a.healthStatus === 'ACTIVE');
                      const platformLabel = getPlatformLabel(platform, isEn);
                      const tip = healthy
                        ? t('app.active2', { platformLabel, matchedLength: matched.length })
                        : t('app.credentialIssue', { platformLabel, matchedLength: matched.length });
                      return (
                        <div
                          key={platform}
                          title={tip}
                          className="relative size-6 rounded-md grid place-items-center border bg-slate-50 dark:bg-zinc-800/70 border-slate-200/80 dark:border-zinc-700/80"
                        >
                          <PlatformLogo platform={platform} className="size-3.5" />
                          <span
                            className={cn(
                              'absolute -top-0.5 -right-0.5 size-1.5 rounded-full ring-2 ring-white dark:ring-zinc-900',
                              healthy ? 'bg-emerald-500' : 'bg-amber-500',
                            )}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </a>

              <div className="pt-2 border-t border-slate-100 dark:border-zinc-800/80 space-y-1">
                <div className="flex items-center justify-between gap-2 min-w-0 text-[10.5px]">
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        window.sessionStorage.setItem('tunesync_settings_tab', 'about');
                      } catch {
                        // ignore
                      }
                      handleNavigate('settings');
                    }}
                    className="inline-flex items-center gap-1.5 text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 transition-colors cursor-pointer min-w-0 max-w-full"
                    title={t('version.aboutTitle')}
                  >
                    <span className="font-mono truncate">
                      v{versionStatus?.currentVersion ?? '1.0.0-beta.6'}
                    </span>
                    {versionStatus?.hasUpdate && versionStatus.latestVersion && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 font-medium leading-none shrink-0">
                        <ArrowUpCircle className="size-2.5" aria-hidden="true" />
                        {versionStatus.latestVersion}
                      </span>
                    )}
                  </button>
                </div>
                <div className="text-[10px] leading-tight text-slate-400 dark:text-zinc-500 truncate">
                  {t('version.sidebarCopyright')}
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </>
  );

  const handleLogout = async () => {
    try {
      await api.logout();
    } finally {
      setAuthStatus((prev) =>
        prev
          ? { ...prev, authenticated: false }
          : { enabled: true, authenticated: false, managedByEnv: false, hasPassword: true },
      );
      setAccounts([]);
      setRules([]);
      setRuns([]);
      setReviews([]);
      setDeadTrackStatus(null);
      setEvents([]);
    }
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-zinc-950 grid place-items-center">
        <div className="flex items-center gap-2.5 text-xs text-slate-500 dark:text-zinc-400">
          <RefreshCw className="size-4 animate-spin text-blue-600 dark:text-blue-400" />
          <span>{t('app.connectingToTunesync')}</span>
        </div>
      </div>
    );
  }

  if (authStatus?.enabled && !authStatus.authenticated) {
    return (
      <LoginScreen
        theme={theme}
        authStatus={authStatus}
        versionStatus={versionStatus}
        onToggleTheme={toggleTheme}
        onAuthenticated={(nextStatus) => {
          setAuthStatus(nextStatus);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen flex bg-slate-100 dark:bg-zinc-950 text-slate-700 dark:text-zinc-300">
      {/* Desktop Sidebar */}
      <aside
        className={cn(
          'hidden lg:flex lg:flex-col shrink-0 bg-slate-100 dark:bg-zinc-950 sticky top-0 h-screen transition-[width] duration-200 ease-out overflow-x-hidden',
          sidebarCollapsed ? 'w-[68px]' : 'w-60 xl:w-64',
        )}
      >
        {renderNavContent(sidebarCollapsed)}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-slate-950/40 backdrop-blur-[2px] lg:hidden animate-ts-backdrop"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside
            aria-label={t('app.mobileNavigation')}
            className="fixed inset-y-0 left-0 z-40 w-[264px] max-w-[82%] bg-slate-100 dark:bg-zinc-950 shadow-2xl flex flex-col lg:hidden animate-ts-drawer"
          >
            {renderNavContent(false)}
          </aside>
        </>
      )}

      {/* Inset Workspace Canvas */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-slate-50 dark:bg-[#111114] lg:my-2 lg:mr-2 lg:rounded-2xl">
        {/* Sticky Translucent Topbar */}
        <header className="sticky top-0 z-30 min-h-[52px] lg:min-h-14 bg-slate-50/90 dark:bg-[#111114]/90 backdrop-blur-md flex items-center justify-between gap-2 px-4 py-2.5 lg:px-8 lg:rounded-t-2xl shrink-0 border-b border-slate-200/70 dark:border-zinc-800/70 lg:border-b-0">
          <div className="flex items-center gap-2 min-w-0">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              className="lg:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label={t('app.openNavigationMenu')}
              title={t('app.openMenu')}
            >
              <Menu className="size-[18px]" />
            </Button>

            <Button
              variant="ghost"
              size="sm"
              iconOnly
              className="hidden lg:inline-flex"
              onClick={toggleSidebar}
              aria-label={
                sidebarCollapsed
                  ? t('app.expandSidebar')
                  : t('app.collapseSidebar')
              }
              title={
                sidebarCollapsed
                  ? t('app.expandSidebar')
                  : t('app.collapseSidebar')
              }
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="size-4" />
              ) : (
                <PanelLeftClose className="size-4" />
              )}
            </Button>

            <nav
              aria-label={t('app.breadcrumb')}
              className="flex items-center gap-1.5 min-w-0 text-[13px]"
            >
              <a
                href={TAB_PATHS.dashboard}
                onClick={(e) => handleLinkClick(e, 'dashboard')}
                className="hidden sm:inline text-slate-400 dark:text-zinc-500 hover:text-slate-900 dark:hover:text-zinc-100"
              >
                Tunesync
              </a>
              <ChevronRight className="size-3.5 text-slate-300 dark:text-zinc-600 hidden sm:inline shrink-0" />
              <span className="font-medium text-slate-900 dark:text-zinc-100 truncate">
                {currentNav.label}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {versionStatus?.hasUpdate && versionStatus.latestVersion && (
              <button
                type="button"
                onClick={() => {
                  try {
                    window.sessionStorage.setItem('tunesync_settings_tab', 'about');
                  } catch {
                    // ignore
                  }
                  handleNavigate('settings');
                }}
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/50 dark:hover:bg-blue-950/80 border border-blue-200/80 dark:border-blue-800/70 text-xs font-medium text-blue-700 dark:text-blue-300 transition-colors cursor-pointer"
                title={t('version.updateAvailable', { version: versionStatus.latestVersion })}
              >
                <ArrowUpCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{t('version.updateBadge', { version: versionStatus.latestVersion })}</span>
              </button>
            )}

            {sseStatus === 'stale' && (
              <div
                className="inline-flex items-center px-2.5 h-8 rounded-lg bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-900/60"
                title={t('app.liveSseStreamDisconnected')}
              >
                <StatusDot
                  tone="warning"
                  pulse
                  label={
                    <span className="text-xs text-amber-700 dark:text-amber-300">
                      {t('app.reconnecting')}
                    </span>
                  }
                />
              </div>
            )}

            <Button
              variant="ghost"
              size="sm"
              iconOnly
              onClick={() => refreshAll()}
              disabled={refreshing}
              aria-label={t('app.refresh')}
              title={t('app.refresh')}
            >
              <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} />
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={toggleLocale}
              aria-label={t('common.switchLanguageAria')}
              title={t('common.switchLanguageAria')}
              className="h-8 px-2 gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-300"
            >
              <Languages className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t('common.langBadge')}</span>
            </Button>

            <Button
              variant="ghost"
              size="sm"
              iconOnly
              onClick={toggleTheme}
              aria-label={
                theme === 'dark'
                  ? t('common.switchToLightMode')
                  : t('common.switchToDarkMode')
              }
              title={
                theme === 'dark'
                  ? t('common.switchToLightMode')
                  : t('common.switchToDarkMode')
              }
            >
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>

            {authStatus?.multiUserEnabled && authStatus.currentUser && (
              <span
                className="hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-200 border border-slate-200/80 dark:border-zinc-700/80"
                title={`@${authStatus.currentUser.username}`}
              >
                <User className="size-3.5 text-blue-600 dark:text-blue-400" />
                <span className="max-w-[100px] truncate">{authStatus.currentUser.displayName}</span>
              </span>
            )}

            {authStatus?.enabled && (
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                onClick={handleLogout}
                aria-label={t('app.lock')}
                title={t('app.lock')}
              >
                <LogOut className="size-4" />
              </Button>
            )}
          </div>
        </header>

        {/* Main Content Area */}
        <main className="px-4 py-5 sm:px-6 lg:px-9 lg:py-7 flex-1 min-h-0">
          <div
            key={tab}
            className="w-full max-w-[90rem] mx-auto space-y-6 lg:space-y-8 animate-ts-page"
          >
            {tab === 'dashboard' && (
              <DashboardPage
                accounts={accounts}
                rules={rules}
                runs={runs}
                reviews={reviews}
                events={events}
                onClearEvents={() => setEvents([])}
                onSyncRule={handleSyncRule}
                onCancelSyncRule={handleCancelSyncRule}
                onSyncAllRules={handleSyncAllRules}
                syncingAll={syncingAll}
                onNavigate={handleNavigate}
                busyRuleIds={busyRuleIds}
              />
            )}
            {tab === 'daily-discovery' && (
              <DailyDiscoveryPage accounts={accounts} rules={rules} onNotify={notify} />
            )}
            {tab === 'library' && (
              <LibraryPage
                accounts={accounts}
                rules={rules}
                onNotify={notify}
                onOpenLocalDedup={handleOpenLocalDedup}
              />
            )}
            {tab === 'video-library' && (
              <VideoLibraryPage
                accounts={accounts}
                rules={rules}
                onNotify={notify}
                onRefresh={refreshAll}
                onNavigateAccounts={() => handleNavigate('accounts')}
              />
            )}
            {tab === 'insights' && <InsightsPage accounts={accounts} onNotify={notify} />}
            {tab === 'accounts' && (
              <AccountsPage accounts={accounts} onRefresh={refreshAll} onNotify={notify} />
            )}
            {tab === 'rules' && (
              <RulesPage
                accounts={accounts}
                rules={rules}
                onRefresh={refreshAll}
                onNotify={notify}
                onSyncRule={handleSyncRule}
                onCancelSyncRule={handleCancelSyncRule}
                onSyncAllRules={handleSyncAllRules}
                syncingAll={syncingAll}
                busyRuleIds={busyRuleIds}
              />
            )}
            {tab === 'history' && (
              <HistoryPage
                rules={rules}
                runs={runs}
                events={events}
                onClearEvents={() => setEvents([])}
                onRefreshRuns={refreshAll}
              />
            )}
            {tab === 'reviews' && (
              <ReviewsPage
                reviews={reviews}
                rules={rules}
                onRefresh={refreshAll}
                onNotify={notify}
              />
            )}
            {tab === 'dead-tracks' && (
              <DeadTracksPage
                accounts={accounts}
                initialStatus={deadTrackStatus}
                onNotify={notify}
                onRefreshBadge={refreshDeadTrackBadge}
              />
            )}
            {tab === 'transfer' && (
              <PlaylistTransferPage
                accounts={accounts}
                onNotify={notify}
                canBrowseLocalFiles={
                  !authStatus?.multiUserEnabled || authStatus.currentUser?.role === 'admin'
                }
              />
            )}
            {tab === 'settings' && (
              <SettingsPage
                initialSettings={aiSettings}
                initialNotificationSettings={notificationSettings}
                authStatus={authStatus}
                versionStatus={versionStatus}
                onVersionStatusChange={(next) => setVersionStatus(next)}
                onAuthStatusChange={(next) => setAuthStatus(next)}
                onSaved={(saved) => setAiSettings(saved)}
                onNotificationSaved={(saved) => setNotificationSettings(saved)}
                onRefreshAll={refreshAll}
                onNotify={notify}
              />
            )}
          </div>
        </main>
      </div>

      {/* Floating Toast */}
      {toast && (
        <div
          key={toast.id}
          role={toast.isError ? 'alert' : 'status'}
          aria-live="polite"
          className="fixed top-16 right-4 z-50 max-w-sm w-[calc(100vw-2rem)] sm:w-auto animate-ts-toast"
        >
          <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 shadow-lg rounded-xl px-4 py-3 flex items-center gap-3">
            {toast.isError ? (
              <AlertCircle
                className="size-4 text-rose-600 dark:text-rose-400 shrink-0"
                aria-hidden="true"
              />
            ) : (
              <CheckCircle2
                className="size-4 text-emerald-600 dark:text-emerald-400 shrink-0"
                aria-hidden="true"
              />
            )}
            <span className="text-[13px] font-medium text-slate-900 dark:text-zinc-100 flex-1 min-w-0 break-words">
              {toast.msg}
            </span>
            <Button
              variant="ghost"
              size="xs"
              iconOnly
              onClick={() => setToast(null)}
              aria-label={t('app.dismissNotification')}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
