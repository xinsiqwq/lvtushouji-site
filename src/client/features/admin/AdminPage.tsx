import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  Bug,
  Check,
  Cloud,
  Compass,
  Copy,
  Database,
  FileText,
  FolderKanban,
  Globe,
  Images,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { AccessLogScope, CloudflareStatusSnapshot } from '../../../shared/cloudflare-types';
import type { FeedbackStatusCounts } from '../../../shared/sandstorm-feedback';
import type {
  AccountLoginResponse,
  AccountSessionUser,
  AdminSnapshot,
  AuthStatus,
  VaultFileRecord,
} from '../../../shared/types';
import type {
  AdminOverviewSnapshot,
  VaultUploadRequestRecord,
} from '../../../shared/vault-upload-types';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import {
  AUTH_CHANGE_EVENT,
  AUTH_REQUIRED_EVENT,
  apiJson,
  notifyAuthChange,
  readAuthStatus,
  setCachedCsrfToken,
} from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { createCardPointerHandlers, createMagneticHandlers } from '../../lib/pointer-fx';
import { useRouter } from '../../lib/router';
import { getPasskeyCapabilities, loginWithPasskeyButton } from '../../lib/webauthn-client';
import { AdminCommandModal, type AdminCommandModuleItem } from './AdminCommandModal';
import {
  AdminOverviewPanel,
  type AdminOverviewTabId,
  type OverviewNavigateOptions,
} from './AdminOverviewPanel';
import type { VaultAdminSubTab } from './VaultAdminPanel';

const ArcadeAdminPanel = lazy(() =>
  import('./ArcadeAdminPanel').then((m) => ({ default: m.ArcadeAdminPanel })),
);
const AtlasAdminPanel = lazy(() =>
  import('./AtlasAdminPanel').then((m) => ({ default: m.AtlasAdminPanel })),
);
const CloudflareStatusPanel = lazy(() =>
  import('./CloudflareStatusPanel').then((m) => ({ default: m.CloudflareStatusPanel })),
);
const OpsAdminPanel = lazy(() =>
  import('./OpsAdminPanel').then((m) => ({ default: m.OpsAdminPanel })),
);
const ProjectsAdminPanel = lazy(() =>
  import('./ProjectsAdminPanel').then((m) => ({ default: m.ProjectsAdminPanel })),
);
const NetworkProxyPanel = lazy(() => import('./NetworkProxyPanel'));
const SelectionAdminPanel = lazy(() => import('./SelectionAdminPanel'));
const GDriveAdminPanel = lazy(() => import('./GDriveAdminPanel'));
const AccessLogsPanel = lazy(() => import('./AccessLogsPanel'));
const SystemLogsPanel = lazy(() => import('./SystemLogsPanel'));
const FeedbackAdminPanel = lazy(() => import('./FeedbackAdminPanel'));
const UsersAdminPanel = lazy(() =>
  import('./UsersAdminPanel').then((m) => ({ default: m.UsersAdminPanel })),
);
const VaultAdminPanel = lazy(() =>
  import('./VaultAdminPanel').then((m) => ({ default: m.VaultAdminPanel })),
);

type AdminTab = AdminOverviewTabId;
const VALID_TABS: readonly AdminTab[] = [
  'overview',
  'atlas',
  'selection',
  'vault',
  'gdrive',
  'projects',
  'cloudflare',
  'access',
  'logs',
  'feedback',
  'usage',
  'network',
  'security',
  'users',
  'arcade',
];

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'secret:admin-sidebar-collapsed';

type NavItemDef = {
  id: AdminTab;
  label: string;
  description: string;
  keywords: string[];
  icon: LucideIcon;
};

type NavDomainDef = {
  id: string;
  label: string;
  items: readonly NavItemDef[];
};

const NAV_DOMAINS: readonly NavDomainDef[] = [
  {
    id: 'workspace',
    label: '工作台',
    items: [
      {
        id: 'overview',
        label: '总览工作台',
        description: '核心运行指标、待审放行快捷审批、双池配额水位与最近动态',
        keywords: ['首页', '工作台', '概览', 'home', 'dashboard', 'kpi', '审批'],
        icon: LayoutDashboard,
      },
    ],
  },
  {
    id: 'curation',
    label: '内容策展',
    items: [
      {
        id: 'atlas',
        label: '旅图整理',
        description: '旅程路线、影像 EXIF 定位与停靠点策展',
        keywords: ['旅程', '地图', '照片', '影像', 'exif', 'atlas', 'journey'],
        icon: Compass,
      },
      {
        id: 'selection',
        label: '选片相册',
        description: '客户/访客选片链接、挑选限制与回执管理',
        keywords: ['相册', '选片', 'album', 'pick', 'gallery'],
        icon: Images,
      },
      {
        id: 'projects',
        label: '展柜与首页',
        description: '作品展柜、首页精选帧与站点文案配置',
        keywords: ['项目', '展柜', '首页', 'showcase', 'settings'],
        icon: FolderKanban,
      },
    ],
  },
  {
    id: 'vault-cloud',
    label: '密匣与云盘',
    items: [
      {
        id: 'vault',
        label: '文件密匣',
        description: '上传放行审批、谷歌云盘/R2 策略自检、全站文件与口令治理',
        keywords: ['密匣', '上传', '审批', '放行', '口令', '分享', 'r2', 'gdrive', 'vault'],
        icon: Lock,
      },
      {
        id: 'gdrive',
        label: '谷歌云盘',
        description: '只读云盘目录浏览与公开提取分享管理',
        keywords: ['云盘', 'google', 'drive', '网盘', '分享'],
        icon: Cloud,
      },
    ],
  },
  {
    id: 'ops-security',
    label: '运维与安全',
    items: [
      {
        id: 'cloudflare',
        label: 'Cloudflare 状态',
        description: '边缘节点健康监测、Worker 延迟与服务连通性',
        keywords: ['节点', '健康', 'cf', 'worker', '边缘', '状态', '自检'],
        icon: Activity,
      },
      {
        id: 'access',
        label: '访问记录',
        description: '全站访客地域分布、ISP 与异常状态码明细',
        keywords: ['访问', '流量', 'ip', '访客', 'geo', 'access'],
        icon: Globe,
      },
      {
        id: 'logs',
        label: '系统日志',
        description: '前后端运行日志检索、分类筛选与错误排查',
        keywords: ['日志', '报错', 'log', 'debug', 'audit'],
        icon: FileText,
      },
      {
        id: 'feedback',
        label: '问题反馈',
        description: '玩家问题反馈现场还原、截图核查与 Agent 一键排查导出',
        keywords: ['反馈', '问题', 'bug', 'issue', 'agent', '沙暴', 'sandstorm', '截图', 'feedback'],
        icon: Bug,
      },
      {
        id: 'usage',
        label: '用量与备份',
        description: 'R2/D1 月度额度、回收站清理恢复、数据备份与剪贴板治理',
        keywords: ['用量', '配额', '回收站', '备份', '清理', 'trash', 'backup', 'usage'],
        icon: Database,
      },
      {
        id: 'network',
        label: '网络与代理',
        description: 'VPS 边缘代理节点状态、实时流量监控与远端安全指令',
        keywords: ['vps', '节点', '代理', '监控', 'network', 'proxy', '网络', '边缘'],
        icon: Network,
      },
      {
        id: 'security',
        label: '安全与会话',
        description: '后台口令、在线会话吊销、IP 封禁策略与访客取证',
        keywords: ['安全', '会话', '封禁', '密码', 'session', 'block', 'security'],
        icon: ShieldCheck,
      },
    ],
  },
  {
    id: 'community',
    label: '用户与社区',
    items: [
      {
        id: 'users',
        label: '用户与防刷',
        description: '注册策略、邀请码、账号权限、双池配额覆盖与留言审核',
        keywords: ['用户', '注册', '邀请码', '留言', '封禁', '防刷', 'users'],
        icon: Users,
      },
      {
        id: 'arcade',
        label: '竞技榜单',
        description: '街机与竞技排行榜成绩核验与治理',
        keywords: ['榜单', '排行', '游戏', '分数', 'arcade', 'leaderboard'],
        icon: Trophy,
      },
    ],
  },
];

function parseTabFromSearch(search: string): AdminTab {
  const raw = new URLSearchParams(search).get('tab')?.trim();
  return raw && (VALID_TABS as readonly string[]).includes(raw) ? (raw as AdminTab) : 'overview';
}

function parseVaultViewFromSearch(search: string): VaultAdminSubTab | undefined {
  const raw = new URLSearchParams(search).get('view')?.trim();
  if (raw === 'approvals' || raw === 'files' || raw === 'shares') return raw;
  return undefined;
}

function parseFeedbackIdFromSearch(search: string): string | undefined {
  const raw = new URLSearchParams(search).get('id')?.trim();
  return raw && /^FB-\d{8}-[A-Za-z0-9]{4,16}$/i.test(raw) ? raw : undefined;
}

function readSidebarCollapsedPref(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

type BootstrapAdminResponse = {
  user: AccountSessionUser;
  csrfToken: string | null;
  recoveryCodes?: string[];
  promoted: boolean;
};

type VaultNavState = {
  subTab?: VaultAdminSubTab;
  searchQuery?: string;
  nonce: number;
};

type FeedbackNavState = {
  reportId?: string;
  nonce: number;
};

export default function AdminPage() {
  const { search, navigate } = useRouter();
  const {
    user,
    isAdmin,
    hasLegacyPassword,
    openAuthDialog,
    refreshAuth,
    logout: accountLogout,
    completeAuthSuccess,
  } = useAuth();

  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [snapshot, setSnapshot] = useState<AdminSnapshot | null>(null);
  const [overview, setOverview] = useState<AdminOverviewSnapshot | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [cfLite, setCfLite] = useState<CloudflareStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshingTopbar, setRefreshingTopbar] = useState(false);
  const [activeTab, setActiveTabState] = useState<AdminTab>(() => parseTabFromSearch(search));
  const [vaultNav, setVaultNav] = useState<VaultNavState>(() => ({
    subTab: parseVaultViewFromSearch(search),
    nonce: 0,
  }));
  const [feedbackNav, setFeedbackNav] = useState<FeedbackNavState>(() => ({
    reportId: parseFeedbackIdFromSearch(search),
    nonce: 0,
  }));
  const [liveFeedbackCounts, setLiveFeedbackCounts] = useState<FeedbackStatusCounts | null>(null);
  const [accessInitialScope, setAccessInitialScope] = useState<AccessLogScope>(() => {
    const raw = new URLSearchParams(search).get('scope')?.trim();
    return raw === 'cn' || raw === 'overseas' || raw === 'errors' ? raw : 'all';
  });
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const dirtyRef = useRef(false);

  // Navigation shell UI state
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readSidebarCollapsedPref);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  // Unified account login state
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [submittingUnified, setSubmittingUnified] = useState(false);
  const [passkeySupported, setPasskeySupported] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);

  // Legacy single-password login / setup fallback
  const [legacyPassword, setLegacyPassword] = useState('');
  const [submittingLegacy, setSubmittingLegacy] = useState(false);

  // Initial setup / legacy migration bootstrap admin form
  const [bootstrapUsername, setBootstrapUsername] = useState('');
  const [bootstrapDisplayName, setBootstrapDisplayName] = useState('');
  const [bootstrapPassword, setBootstrapPassword] = useState('');
  const [submittingBootstrap, setSubmittingBootstrap] = useState(false);
  const [showMigrationForm, setShowMigrationForm] = useState(false);
  const [migrationDismissed, setMigrationDismissed] = useState(false);
  const [bootstrapRecoveryCodes, setBootstrapRecoveryCodes] = useState<string[]>([]);
  const [copiedRecoveryCodes, setCopiedRecoveryCodes] = useState(false);

  useEffect(() => {
    const next = parseTabFromSearch(search);
    setActiveTabState(next);
    if (next === 'vault') {
      const nextView = parseVaultViewFromSearch(search);
      if (nextView) {
        setVaultNav((prev) => ({ subTab: nextView, searchQuery: undefined, nonce: prev.nonce + 1 }));
      }
    } else if (next === 'feedback') {
      const nextFeedbackId = parseFeedbackIdFromSearch(search);
      if (nextFeedbackId) {
        setFeedbackNav((prev) => ({ reportId: nextFeedbackId, nonce: prev.nonce + 1 }));
      }
    }
  }, [search]);

  useEffect(() => {
    let mounted = true;
    void getPasskeyCapabilities()
      .then((caps) => {
        if (mounted) setPasskeySupported(caps.supported);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  // Global Ctrl+K / Cmd+K shortcut for AdminCommandModal when authenticated
  useEffect(() => {
    if (!auth?.authenticated) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen((prev) => !prev);
      } else if (event.key === 'Escape' && mobileDrawerOpen) {
        setMobileDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [auth?.authenticated, mobileDrawerOpen]);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, next ? '1' : '0');
      } catch {
        /* Ignore storage errors in private mode */
      }
      return next;
    });
  }, []);

  const navigateToTab = useCallback(
    (tab: AdminTab, opts?: OverviewNavigateOptions) => {
      if (tab !== activeTab && dirtyRef.current && typeof window !== 'undefined') {
        const leave = window.confirm('当前编辑器有尚未保存的更改，确认切换后台页签吗？');
        if (!leave) return;
        dirtyRef.current = false;
      }
      if (tab === 'vault' && (opts?.vaultSubTab || opts?.vaultSearch !== undefined)) {
        setVaultNav((prev) => ({
          subTab: opts.vaultSubTab,
          searchQuery: opts.vaultSearch,
          nonce: prev.nonce + 1,
        }));
      }
      if (tab === 'feedback' && opts?.feedbackId) {
        setFeedbackNav((prev) => ({
          reportId: opts.feedbackId,
          nonce: prev.nonce + 1,
        }));
      }
      setMobileDrawerOpen(false);
      setActiveTabState(tab);
      const nextPath =
        tab === 'overview'
          ? '/admin'
          : tab === 'feedback' && opts?.feedbackId
            ? `/admin?tab=feedback&id=${encodeURIComponent(opts.feedbackId)}`
            : `/admin?tab=${tab}`;
      navigate(nextPath, { replace: true });
    },
    [activeTab, navigate],
  );

  const setActiveTab = useCallback(
    (tab: AdminTab) => {
      navigateToTab(tab);
    },
    [navigateToTab],
  );

  const setEditorDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
  }, []);

  const refreshOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const data = await apiJson<AdminOverviewSnapshot>('/api/admin/overview', {
        cache: 'no-store',
      });
      setOverview(data);
    } catch {
      /* Overview endpoint gracefully degrades without blocking AdminPage */
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  const refreshAdminSnapshot = useCallback(async () => {
    const [snap, nextOverview] = await Promise.all([
      apiJson<AdminSnapshot>('/api/admin'),
      apiJson<AdminOverviewSnapshot>('/api/admin/overview', { cache: 'no-store' }).catch(
        () => null,
      ),
    ]);
    setSnapshot(snap);
    if (nextOverview) setOverview(nextOverview);
  }, []);

  const refreshAll = useCallback(async () => {
    const status = await readAuthStatus();
    setAuth(status);
    if (status.authenticated) {
      setOverviewLoading(true);
      try {
        const [snap, nextOverview, lite] = await Promise.all([
          apiJson<AdminSnapshot>('/api/admin'),
          apiJson<AdminOverviewSnapshot>('/api/admin/overview', { cache: 'no-store' }).catch(
            () => null,
          ),
          apiJson<CloudflareStatusSnapshot>('/api/admin/cloudflare/status?mode=lite&poll=1').catch(
            () => null,
          ),
        ]);
        setSnapshot(snap);
        if (nextOverview) setOverview(nextOverview);
        if (lite) setCfLite(lite);
      } finally {
        setOverviewLoading(false);
      }
    } else {
      setSnapshot(null);
      setOverview(null);
      setCfLite(null);
    }
  }, []);

  const handleManualTopbarRefresh = async () => {
    setRefreshingTopbar(true);
    setErrorMsg('');
    try {
      await refreshAll();
      setStatusMsg('整理台数据已刷新。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '刷新整理台数据失败');
    } finally {
      setRefreshingTopbar(false);
    }
  };

  useEffect(() => {
    refreshAll()
      .catch(() => {})
      .finally(() => setLoading(false));

    const onAuthRequired = () => {
      void refreshAll().catch(() => {});
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    window.addEventListener(AUTH_CHANGE_EVENT, onAuthRequired);
    return () => {
      window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
      window.removeEventListener(AUTH_CHANGE_EVENT, onAuthRequired);
    };
  }, [refreshAll]);

  const handleUnifiedLoginSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!loginUsername.trim() || !loginPassword) return;
    setSubmittingUnified(true);
    setErrorMsg('');
    try {
      const res = await apiJson<AccountLoginResponse>('/api/account/login', {
        method: 'POST',
        json: { username: loginUsername.trim(), password: loginPassword },
      });
      setLoginPassword('');
      await completeAuthSuccess(res, 'login');
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '账号登录失败');
    } finally {
      setSubmittingUnified(false);
    }
  };

  const handlePasskeyLogin = async () => {
    setPasskeyBusy(true);
    setErrorMsg('');
    try {
      const res = await loginWithPasskeyButton();
      await completeAuthSuccess(res, 'login');
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '通行密钥登录失败');
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleLegacyAuthSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!legacyPassword) return;
    setSubmittingLegacy(true);
    setErrorMsg('');
    try {
      const action = auth?.configured ? 'login' : 'setup';
      await apiJson<AuthStatus>('/api/security/auth', {
        method: 'POST',
        json: { action, password: legacyPassword },
      });
      setLegacyPassword('');
      notifyAuthChange(action);
      await Promise.all([refreshAuth(), refreshAll()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '身份验证失败');
    } finally {
      setSubmittingLegacy(false);
    }
  };

  const handleBootstrapAdmin = async (event?: FormEvent, promoteCurrentUser = false) => {
    event?.preventDefault();
    setSubmittingBootstrap(true);
    setErrorMsg('');
    try {
      const payload = promoteCurrentUser
        ? {}
        : {
            username: bootstrapUsername.trim(),
            ...(bootstrapDisplayName.trim() ? { displayName: bootstrapDisplayName.trim() } : {}),
            password: bootstrapPassword,
          };
      const res = await apiJson<BootstrapAdminResponse>('/api/account/bootstrap-admin', {
        method: 'POST',
        json: payload,
      });
      if (Array.isArray(res.recoveryCodes) && res.recoveryCodes.length > 0) {
        setBootstrapRecoveryCodes(res.recoveryCodes);
      }
      setBootstrapUsername('');
      setBootstrapDisplayName('');
      setBootstrapPassword('');
      setShowMigrationForm(false);
      await completeAuthSuccess(
        {
          user: res.user,
          csrfToken: res.csrfToken ?? auth?.csrfToken ?? '',
        },
        'login',
      );
      await refreshAll();
      setStatusMsg(
        res.promoted
          ? `已将账号「${res.user.displayName}」绑定为整理台管理员。`
          : `已创建管理员账号「${res.user.displayName}」（@${res.user.username}）。`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '绑定管理员账号失败');
    } finally {
      setSubmittingBootstrap(false);
    }
  };

  const handleCopyRecoveryCodes = async () => {
    if (bootstrapRecoveryCodes.length === 0) return;
    try {
      await navigator.clipboard.writeText(bootstrapRecoveryCodes.join('\n'));
      setCopiedRecoveryCodes(true);
      window.setTimeout(() => setCopiedRecoveryCodes(false), 2000);
      setStatusMsg('已复制 8 组账号恢复码，请妥善保存。');
    } catch {
      setErrorMsg('无法写入剪贴板，请手动保存恢复码。');
    }
  };

  const handleLogout = async () => {
    setErrorMsg('');
    try {
      if (auth?.sessionId) {
        const afterLegacy = await apiJson<AuthStatus>('/api/security/auth', {
          method: 'POST',
          json: { action: 'logout' },
        });
        setCachedCsrfToken(afterLegacy.csrfToken ?? null);
      }
      if (user) {
        await accountLogout();
      } else {
        notifyAuthChange('logout');
      }
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '退出失败');
    }
  };

  const pendingVaultRequests = overview?.pending.vaultRequests ?? 0;
  const openFeedbackCount = liveFeedbackCounts?.open ?? overview?.pending.feedbackOpen ?? 0;
  const criticalFeedbackCount =
    liveFeedbackCounts?.criticalOpen ?? overview?.pending.feedbackCriticalOpen ?? 0;
  const trashCount = overview?.pending.trashItems ?? snapshot?.trash.length ?? 0;

  const activeNavMeta = useMemo(() => {
    for (const domain of NAV_DOMAINS) {
      for (const item of domain.items) {
        if (item.id === activeTab) {
          return { domainLabel: domain.label, item };
        }
      }
    }
    const fallbackDomain = NAV_DOMAINS[0]!;
    return { domainLabel: fallbackDomain.label, item: fallbackDomain.items[0]! };
  }, [activeTab]);

  const commandModules: AdminCommandModuleItem[] = useMemo(() => {
    const list: AdminCommandModuleItem[] = [];
    for (const domain of NAV_DOMAINS) {
      for (const item of domain.items) {
        list.push({
          id: item.id,
          label: item.label,
          domainLabel: domain.label,
          description: item.description,
          keywords: item.keywords,
          badge:
            item.id === 'vault' && pendingVaultRequests > 0
              ? pendingVaultRequests
              : item.id === 'feedback' && openFeedbackCount > 0
                ? openFeedbackCount
                : undefined,
        });
      }
    }
    return list;
  }, [pendingVaultRequests, openFeedbackCount]);

  const handleSelectCommandFile = useCallback(
    (file: VaultFileRecord) => {
      navigateToTab('vault', { vaultSubTab: 'files', vaultSearch: file.name });
    },
    [navigateToTab],
  );

  const handleSelectCommandRequest = useCallback(
    (_req: VaultUploadRequestRecord) => {
      navigateToTab('vault', { vaultSubTab: 'approvals' });
    },
    [navigateToTab],
  );

  const cardHandlers = createCardPointerHandlers();
  const magneticHandlers = createMagneticHandlers(4);
  const legacyConfigured = Boolean(auth?.hasLegacyPassword || auth?.configured || hasLegacyPassword);

  if (loading) {
    return (
      <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-hidden">
        <CelestialFieldBackdrop variant="admin-login" />
        <div className="relative z-10 mx-auto max-w-[1280px] px-4 py-14 text-[14px] text-ink-muted sm:px-6">
          正在确认安全会话……
        </div>
      </div>
    );
  }

  if (!auth?.authenticated) {
    return (
      <div className="relative flex min-h-[calc(100dvh_-_var(--nav-height))] items-center justify-center overflow-hidden px-4 py-12 sm:px-6">
        <CelestialFieldBackdrop variant="admin-login" />

        <section
          {...cardHandlers}
          className="interactive-card relative z-10 w-full max-w-[460px] rounded-[24px] border border-hairline bg-surface/90 p-7 shadow-xl backdrop-blur-md sm:p-8"
        >
          <h1 tabIndex={-1} className="display-h1 text-[28px] text-ink">
            整理台
          </h1>

          {user && !isAdmin ? (
            <div className="mt-5 space-y-4">
              <div className="rounded-[16px] border border-hairline bg-paper p-4 text-[13.5px] leading-relaxed text-ink">
                当前已登录账号「<strong>{user.displayName}</strong>」（@{user.username}
                ）为普通玩家身份，不具备整理台权限。
              </div>

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    openAuthDialog({
                      tab: 'login',
                      reason: '请使用具有管理员权限的账号登录整理台',
                    })
                  }
                  {...magneticHandlers}
                  className="pill-cta-primary flex-1"
                >
                  切换管理员账号
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="pill-cta-secondary"
                >
                  退出当前账号
                </button>
              </div>

              {legacyConfigured && (
                <details className="border-t border-hairline pt-4">
                  <summary className="cursor-pointer text-[12.5px] text-ink-muted hover:text-ink">
                    使用旧版单口令登录
                  </summary>
                  <form onSubmit={handleLegacyAuthSubmit} className="mt-3 space-y-3">
                    <label className="block text-[13px] text-ink-muted">
                      管理口令
                      <input
                        type="password"
                        value={legacyPassword}
                        onChange={(e) => setLegacyPassword(e.target.value)}
                        autoComplete="current-password"
                        placeholder="输入旧版管理口令"
                        className="mt-1.5 block w-full rounded-[12px] border border-hairline bg-page/90 px-3.5 py-2.5 text-[14px] text-ink transition-colors focus:border-accent focus:outline-none"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={submittingLegacy}
                      className="pill-cta-secondary w-full"
                    >
                      {submittingLegacy ? '正在校验…' : '使用管理口令进入'}
                    </button>
                  </form>
                </details>
              )}
            </div>
          ) : (
            <div className="mt-4 space-y-5">
              <p className="mb-0 text-[13.5px] text-ink-muted">
                请使用管理员账号或通行密钥登录，管理旅途档案、文件密匣与全站用户治理。
              </p>

              {/* Primary Unified Admin Account Login */}
              <form onSubmit={handleUnifiedLoginSubmit} className="space-y-3.5">
                <label className="block text-[13px] text-ink-muted">
                  管理员账号名
                  <input
                    id="admin-login-username"
                    name="username"
                    type="text"
                    value={loginUsername}
                    onChange={(e) => setLoginUsername(e.target.value)}
                    autoComplete="username webauthn"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    enterKeyHint="next"
                    placeholder="输入管理员用户名"
                    required
                    className="mt-1.5 block w-full rounded-[12px] border border-hairline bg-page/90 px-3.5 py-2.5 text-[14.5px] text-ink transition-colors focus:border-accent focus:outline-none"
                  />
                </label>

                <label className="block text-[13px] text-ink-muted">
                  登录密码
                  <input
                    id="admin-login-password"
                    name="password"
                    type="password"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    autoComplete="current-password"
                    enterKeyHint="done"
                    placeholder="输入密码"
                    required
                    className="mt-1.5 block w-full rounded-[12px] border border-hairline bg-page/90 px-3.5 py-2.5 text-[14.5px] text-ink transition-colors focus:border-accent focus:outline-none"
                  />
                </label>

                <button
                  type="submit"
                  disabled={submittingUnified || passkeyBusy}
                  {...magneticHandlers}
                  className="pill-cta-primary w-full"
                >
                  {submittingUnified ? '正在登录…' : '登录整理台'}
                </button>
              </form>

              <div className="flex flex-col gap-2">
                {passkeySupported && (
                  <button
                    type="button"
                    disabled={passkeyBusy || submittingUnified}
                    onClick={() => void handlePasskeyLogin()}
                    className="pill-cta-secondary w-full"
                  >
                    <KeyRound className="h-4 w-4" aria-hidden="true" />
                    <span>{passkeyBusy ? '正在验证通行密钥…' : '使用通行密钥（Passkey）登录'}</span>
                  </button>
                )}

                <div className="flex items-center justify-between text-[12px] text-ink-muted">
                  <button
                    type="button"
                    onClick={() => openAuthDialog({ tab: 'recover' })}
                    className="hover:text-ink hover:underline"
                  >
                    忘记密码？使用恢复码找回
                  </button>
                  <button
                    type="button"
                    onClick={() => openAuthDialog({ tab: 'login' })}
                    className="hover:text-ink hover:underline"
                  >
                    打开完整账号弹窗
                  </button>
                </div>
              </div>

              {/* Fresh /__setup initial admin bootstrap */}
              {!auth?.configured && (
                <details className="border-t border-hairline pt-4">
                  <summary className="cursor-pointer text-[13px] font-medium text-accent hover:underline">
                    首次部署初始化：创建首个管理员账号（需先访问 /__setup）
                  </summary>
                  <div className="mt-3 space-y-4">
                    <p className="mb-0 text-[12px] text-ink-muted">
                      若已通过部署时生成的{' '}
                      <code className="rounded bg-paper px-1 py-0.5 text-[11px]">/__setup?token=...</code>{' '}
                      安全链接进入，可在此直接创建首个统一管理员账号：
                    </p>
                    <form
                      onSubmit={(e) => void handleBootstrapAdmin(e, false)}
                      className="space-y-3"
                    >
                      <label className="block text-[12.5px] text-ink-muted">
                        管理员用户名（3–24 位字母/数字/下划线）
                        <input
                          type="text"
                          value={bootstrapUsername}
                          onChange={(e) => setBootstrapUsername(e.target.value)}
                          autoComplete="username"
                          spellCheck={false}
                          autoCapitalize="none"
                          placeholder="例如 admin"
                          required
                          className="mt-1 block w-full rounded-[10px] border border-hairline bg-page/90 px-3 py-2 text-[13.5px] text-ink"
                        />
                      </label>
                      <label className="block text-[12.5px] text-ink-muted">
                        显示代号（可选，1–16 字）
                        <input
                          type="text"
                          value={bootstrapDisplayName}
                          onChange={(e) => setBootstrapDisplayName(e.target.value)}
                          placeholder="例如 站长"
                          className="mt-1 block w-full rounded-[10px] border border-hairline bg-page/90 px-3 py-2 text-[13.5px] text-ink"
                        />
                      </label>
                      <label className="block text-[12.5px] text-ink-muted">
                        管理员密码（8 位以上）
                        <input
                          type="password"
                          value={bootstrapPassword}
                          onChange={(e) => setBootstrapPassword(e.target.value)}
                          autoComplete="new-password"
                          placeholder="设置至少 8 位密码"
                          required
                          className="mt-1 block w-full rounded-[10px] border border-hairline bg-page/90 px-3 py-2 text-[13.5px] text-ink"
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={submittingBootstrap}
                        className="pill-cta-primary w-full"
                      >
                        {submittingBootstrap ? '正在初始化…' : '创建管理员账号并进入'}
                      </button>
                    </form>

                    <details className="border-t border-hairline pt-3">
                      <summary className="cursor-pointer text-[12px] text-ink-muted hover:text-ink">
                        或仅设置旧版单口令
                      </summary>
                      <form onSubmit={handleLegacyAuthSubmit} className="mt-2.5 space-y-2.5">
                        <input
                          type="password"
                          value={legacyPassword}
                          onChange={(e) => setLegacyPassword(e.target.value)}
                          autoComplete="new-password"
                          placeholder="输入 8 位以上旧版管理口令"
                          className="block w-full rounded-[10px] border border-hairline bg-page/90 px-3 py-2 text-[13.5px] text-ink"
                        />
                        <button
                          type="submit"
                          disabled={submittingLegacy}
                          className="pill-cta-secondary w-full"
                        >
                          {submittingLegacy ? '正在设置…' : '设置旧版管理口令'}
                        </button>
                      </form>
                    </details>
                  </div>
                </details>
              )}

              {/* Legacy single-password fallback */}
              {legacyConfigured && (
                <details className="border-t border-hairline pt-4">
                  <summary className="cursor-pointer text-[12.5px] text-ink-muted hover:text-ink">
                    使用旧版单口令登录
                  </summary>
                  <form onSubmit={handleLegacyAuthSubmit} className="mt-3 space-y-3">
                    <label className="block text-[13px] text-ink-muted">
                      管理口令
                      <input
                        type="password"
                        value={legacyPassword}
                        onChange={(e) => setLegacyPassword(e.target.value)}
                        autoComplete="current-password"
                        placeholder="输入管理口令"
                        className="mt-1.5 block w-full rounded-[12px] border border-hairline bg-page/90 px-3.5 py-2.5 text-[14px] text-ink transition-colors focus:border-accent focus:outline-none"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={submittingLegacy}
                      className="pill-cta-secondary w-full"
                    >
                      {submittingLegacy ? '正在校验…' : '旧版口令登录'}
                    </button>
                  </form>
                </details>
              )}
            </div>
          )}

          {errorMsg && (
            <p role="alert" className="mt-4 mb-0 text-[13px] text-postmark">
              {errorMsg}
            </p>
          )}
        </section>
      </div>
    );
  }

  const showLegacyMigrationBanner =
    auth.authenticated && user?.role !== 'admin' && !migrationDismissed;

  const renderNavGroups = (collapsed: boolean) => (
    <div className="space-y-4">
      {NAV_DOMAINS.map((domain) => (
        <div key={domain.id}>
          {!collapsed ? (
            <div className="mb-1.5 px-3 text-[11px] font-medium tracking-wider text-ink-muted/80">
              {domain.label}
            </div>
          ) : (
            <div className="mx-auto my-2 h-px w-6 bg-hairline" aria-hidden="true" />
          )}
          <div className="space-y-0.5">
            {domain.items.map((item) => {
              const Icon = item.icon;
              const selected = activeTab === item.id;
              const showVaultBadge = item.id === 'vault' && pendingVaultRequests > 0;
              const showFeedbackBadge = item.id === 'feedback' && openFeedbackCount > 0;
              const showTrashBadge = item.id === 'usage' && trashCount > 0;
              const showCfDot = item.id === 'cloudflare' && Boolean(cfLite);

              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={selected ? 'page' : undefined}
                  title={
                    collapsed
                      ? `${item.label}${showVaultBadge ? ` (${pendingVaultRequests} 待审)` : showFeedbackBadge ? ` (${openFeedbackCount} 待处理)` : ''}`
                      : undefined
                  }
                  onClick={() => setActiveTab(item.id)}
                  className={[
                    'group relative flex w-full items-center rounded-[13px] transition-colors',
                    collapsed ? 'justify-center px-2 py-2.5' : 'justify-between gap-2.5 px-3 py-2.5 text-left',
                    selected
                      ? 'bg-cta-bg font-medium text-cta-text shadow-xs'
                      : 'text-ink-muted hover:bg-surface-hover hover:text-ink',
                  ].join(' ')}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon
                      className={[
                        'h-4 w-4 shrink-0',
                        selected ? 'text-cta-text' : 'text-ink-muted group-hover:text-ink',
                      ].join(' ')}
                      aria-hidden="true"
                    />
                    {!collapsed && <span className="truncate text-[13.5px]">{item.label}</span>}
                  </span>

                  {!collapsed && showVaultBadge && (
                    <span
                      aria-label={`${pendingVaultRequests} 条待审密匣申请`}
                      className={[
                        'tabular-nums-mono inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none',
                        selected ? 'bg-postmark text-white' : 'bg-postmark text-cta-text',
                      ].join(' ')}
                    >
                      {pendingVaultRequests > 99 ? '99+' : pendingVaultRequests}
                    </span>
                  )}

                  {collapsed && showVaultBadge && (
                    <span
                      aria-label={`${pendingVaultRequests} 条待审密匣申请`}
                      className="tabular-nums-mono absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-postmark px-1 text-[9.5px] font-semibold leading-none text-white"
                    >
                      {pendingVaultRequests > 9 ? '9+' : pendingVaultRequests}
                    </span>
                  )}

                  {!collapsed && showFeedbackBadge && (
                    <span
                      aria-label={`${openFeedbackCount} 条待处理问题反馈`}
                      className={[
                        'tabular-nums-mono inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none',
                        criticalFeedbackCount > 0
                          ? 'bg-postmark text-white'
                          : selected
                            ? 'bg-cta-text/20 text-cta-text'
                            : 'bg-accent/15 text-accent',
                      ].join(' ')}
                    >
                      {openFeedbackCount > 99 ? '99+' : openFeedbackCount}
                    </span>
                  )}

                  {collapsed && showFeedbackBadge && (
                    <span
                      aria-label={`${openFeedbackCount} 条待处理问题反馈`}
                      className={[
                        'tabular-nums-mono absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9.5px] font-semibold leading-none text-white',
                        criticalFeedbackCount > 0 ? 'bg-postmark' : 'bg-accent',
                      ].join(' ')}
                    >
                      {openFeedbackCount > 9 ? '9+' : openFeedbackCount}
                    </span>
                  )}

                  {!collapsed && showTrashBadge && (
                    <span
                      className={[
                        'tabular-nums-mono rounded-full px-1.5 py-0.5 text-[10.5px] leading-none',
                        selected
                          ? 'bg-cta-text/15 text-cta-text'
                          : 'bg-paper text-postmark',
                      ].join(' ')}
                    >
                      {trashCount}
                    </span>
                  )}

                  {!collapsed && showCfDot && (
                    <span
                      aria-hidden="true"
                      className={[
                        'cf-pulse-dot h-2 w-2 shrink-0 rounded-full',
                        cfLite?.overall === 'down'
                          ? 'cf-dot-err'
                          : cfLite?.overall === 'degraded'
                            ? 'cf-dot-warn'
                            : 'cf-dot-ok',
                      ].join(' ')}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <div className="pointer-events-none fixed inset-x-0 top-[var(--nav-height)] bottom-0 z-0 overflow-hidden">
        <CelestialFieldBackdrop variant="admin-workspace" />
      </div>

      {/* Mobile Slide-Over Grouped Navigation Drawer */}
      {mobileDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="整理台模块导航"
        >
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-xs"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 flex h-full w-[min(290px,84vw)] flex-col border-r border-hairline bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-hairline px-4 py-3.5">
              <div>
                <div className="text-[15px] font-medium text-ink">整理台导航</div>
                <div className="text-[11.5px] text-ink-muted">五域模块快速切换</div>
              </div>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="关闭导航抽屉"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto px-3 py-4" aria-label="后台五域导航">
              {renderNavGroups(false)}
            </nav>
            <div className="border-t border-hairline p-3">
              <button
                type="button"
                onClick={() => {
                  setMobileDrawerOpen(false);
                  setCommandOpen(true);
                }}
                className="flex w-full items-center justify-center gap-2 rounded-full border border-hairline bg-paper py-2 text-[12.5px] text-ink hover:bg-surface-hover"
              >
                <Search className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                <span>快捷搜索模块与密匣文件</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Command Palette Modal (Ctrl+K / Cmd+K) */}
      <AdminCommandModal
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        modules={commandModules}
        vaultFiles={snapshot?.vaultFiles ?? []}
        pendingRequests={overview?.recentPendingRequests ?? []}
        onSelectModule={setActiveTab}
        onSelectVaultFile={handleSelectCommandFile}
        onSelectPendingRequest={handleSelectCommandRequest}
      />

      <div className="relative z-10 mx-auto max-w-[1440px] px-3 py-5 sm:px-5 lg:px-6 lg:py-6">
        <div className="flex items-start gap-5">
          {/* Desktop Collapsible Left Sidebar */}
          <aside
            aria-label="后台模块侧边栏"
            className={[
              'sticky top-[calc(var(--nav-height)+16px)] hidden max-h-[calc(100dvh_-_var(--nav-height)-32px)] shrink-0 flex-col rounded-[22px] border border-hairline bg-surface/90 shadow-xs backdrop-blur-md transition-[width] duration-200 lg:flex',
              sidebarCollapsed ? 'w-[72px]' : 'w-[240px]',
            ].join(' ')}
          >
            <div
              className={[
                'flex items-center border-b border-hairline px-3 py-3',
                sidebarCollapsed ? 'justify-center' : 'justify-between gap-2',
              ].join(' ')}
            >
              {!sidebarCollapsed && (
                <div className="min-w-0 pl-1">
                  <div className="truncate text-[14.5px] font-medium tracking-tight text-ink">
                    整理台
                  </div>
                  <div className="truncate text-[11px] text-ink-muted">Secret Admin Cockpit</div>
                </div>
              )}
              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                title={sidebarCollapsed ? '展开侧边栏' : '折叠侧边栏'}
                aria-label={sidebarCollapsed ? '展开侧边栏' : '折叠侧边栏'}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>

            <nav className="flex-1 overflow-y-auto px-2.5 py-3" aria-label="整理台五域分组导航">
              {renderNavGroups(sidebarCollapsed)}
            </nav>

            <div className="border-t border-hairline p-2.5">
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                title="快捷跳转搜索 (Ctrl+K)"
                className={[
                  'flex w-full items-center rounded-[12px] border border-hairline bg-paper text-[12px] text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink',
                  sidebarCollapsed ? 'justify-center p-2' : 'justify-between px-2.5 py-2',
                ].join(' ')}
              >
                <span className="flex items-center gap-2">
                  <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {!sidebarCollapsed && <span>快捷搜索</span>}
                </span>
                {!sidebarCollapsed && (
                  <kbd className="tabular-nums-mono rounded border border-hairline bg-surface px-1.5 py-0.5 text-[10px] text-ink-muted">
                    Ctrl K
                  </kbd>
                )}
              </button>
            </div>
          </aside>

          {/* Main Cockpit Content Area */}
          <div className="min-w-0 flex-1">
            {/* Top Cockpit Bar */}
            <header className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-hairline bg-surface/90 px-4 py-3 backdrop-blur-md sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <button
                  type="button"
                  onClick={() => setMobileDrawerOpen(true)}
                  aria-label="打开整理台导航菜单"
                  className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-hairline bg-paper text-ink hover:bg-surface-hover lg:hidden"
                >
                  <Menu className="h-4.5 w-4.5" aria-hidden="true" />
                  {pendingVaultRequests > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-postmark"
                    />
                  )}
                </button>

                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-ink-muted">
                    <span>整理台</span>
                    <span aria-hidden="true">/</span>
                    <span>{activeNavMeta.domainLabel}</span>
                  </div>
                  <h1
                    tabIndex={-1}
                    className="display-h1 truncate text-[21px] text-ink sm:text-[24px]"
                  >
                    {activeNavMeta.item.label}
                  </h1>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCommandOpen(true)}
                  className="inline-flex min-h-[34px] items-center gap-2 rounded-full border border-hairline bg-paper px-3 text-[12.5px] text-ink-muted transition-colors hover:border-hairline-strong hover:bg-surface-hover hover:text-ink"
                >
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">快捷跳转</span>
                  <kbd className="tabular-nums-mono hidden rounded border border-hairline bg-surface px-1.5 py-0.5 text-[10px] text-ink-muted sm:inline">
                    Ctrl+K
                  </kbd>
                </button>

                <button
                  type="button"
                  disabled={refreshingTopbar}
                  onClick={() => void handleManualTopbarRefresh()}
                  title="刷新整理台数据"
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12.5px] text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover disabled:opacity-50"
                >
                  <RefreshCw
                    className={['h-3.5 w-3.5', refreshingTopbar ? 'animate-spin' : ''].join(' ')}
                    aria-hidden="true"
                  />
                  <span className="hidden sm:inline">刷新</span>
                </button>

                {user && (
                  <button
                    type="button"
                    onClick={() => navigate('/account')}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span className="max-w-[140px] truncate">
                      {user.displayName} (@{user.username})
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  {...magneticHandlers}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
                >
                  <LogOut className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  <span>退出</span>
                </button>
              </div>
            </header>

            {/* Recovery codes display right after bootstrap-admin */}
            {bootstrapRecoveryCodes.length > 0 && (
              <section
                aria-label="管理员恢复码"
                className="mb-5 rounded-[18px] border border-accent/40 bg-surface p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="m-0 flex items-center gap-2 text-[15px] font-medium text-ink">
                      <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
                      <span>请立即妥善保存管理员账号恢复码（仅展示一次）</span>
                    </h2>
                    <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
                      若遗忘密码且无法使用通行密钥，可凭以下任一单次恢复码在登录页重设密码：
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyRecoveryCodes()}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover"
                    >
                      {copiedRecoveryCodes ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>复制全部</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setBootstrapRecoveryCodes([])}
                      className="min-h-[32px] rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text"
                    >
                      我已保存
                    </button>
                  </div>
                </div>
                <div className="tabular-nums-mono mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {bootstrapRecoveryCodes.map((code) => (
                    <code
                      key={code}
                      className="rounded-[10px] border border-hairline bg-paper px-2.5 py-1.5 text-center text-[12.5px] text-ink"
                    >
                      {code}
                    </code>
                  ))}
                </div>
              </section>
            )}

            {/* Legacy password -> unified admin account migration banner */}
            {showLegacyMigrationBanner && (
              <section
                aria-label="升级统一管理员账号提示"
                className="mb-5 rounded-[18px] border border-hairline bg-surface/95 p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-[14.5px] font-medium text-ink">
                      {user
                        ? `建议将当前账号「${user.displayName}」（@${user.username}）绑定升级为管理员`
                        : '当前仅使用旧版单口令进入整理台，建议绑定或创建统一管理员账号'}
                    </div>
                    <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
                      {user
                        ? '绑定后可直接通过当前账号或通行密钥（Passkey）免口令管理后台，无需依赖旧版单口令。'
                        : '升级为统一管理员账号后可绑定通行密钥（Passkey）、多设备会话治理，且不影响原有旧版口令兼容性。'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {user ? (
                      <button
                        type="button"
                        disabled={submittingBootstrap}
                        onClick={() => void handleBootstrapAdmin(undefined, true)}
                        className="min-h-[34px] rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text disabled:opacity-50"
                      >
                        {submittingBootstrap ? '绑定中…' : '将当前账号绑定为管理员'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setShowMigrationForm((prev) => !prev)}
                        className="min-h-[34px] rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text"
                      >
                        {showMigrationForm ? '收起表单' : '创建 / 绑定管理员账号'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setMigrationDismissed(true)}
                      aria-label="暂不提醒"
                      className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-full border border-hairline bg-paper text-ink-muted hover:text-ink"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {!user && showMigrationForm && (
                  <form
                    onSubmit={(e) => void handleBootstrapAdmin(e, false)}
                    className="mt-4 grid gap-2.5 border-t border-hairline pt-4 sm:grid-cols-4"
                  >
                    <input
                      type="text"
                      value={bootstrapUsername}
                      onChange={(e) => setBootstrapUsername(e.target.value)}
                      autoComplete="username"
                      spellCheck={false}
                      autoCapitalize="none"
                      placeholder="管理员用户名（3–24 位）"
                      required
                      className="rounded-[10px] border border-hairline bg-paper px-3 py-2 text-[13px] text-ink"
                    />
                    <input
                      type="text"
                      value={bootstrapDisplayName}
                      onChange={(e) => setBootstrapDisplayName(e.target.value)}
                      placeholder="显示代号（可选）"
                      className="rounded-[10px] border border-hairline bg-paper px-3 py-2 text-[13px] text-ink"
                    />
                    <input
                      type="password"
                      value={bootstrapPassword}
                      onChange={(e) => setBootstrapPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder="密码（8 位以上）"
                      required
                      className="rounded-[10px] border border-hairline bg-paper px-3 py-2 text-[13px] text-ink"
                    />
                    <button
                      type="submit"
                      disabled={submittingBootstrap}
                      className="min-h-[38px] rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text disabled:opacity-50"
                    >
                      {submittingBootstrap ? '提交中…' : '确认创建并绑定'}
                    </button>
                  </form>
                )}
              </section>
            )}

            {/* Status / Error feedback banners */}
            {statusMsg && (
              <div
                role="status"
                className="mb-4 flex items-center justify-between gap-3 rounded-[14px] border border-hairline bg-surface px-4 py-2.5 text-[13px] text-ink"
              >
                <span className="min-w-0 flex-1">{statusMsg}</span>
                <button
                  type="button"
                  onClick={() => setStatusMsg('')}
                  aria-label="关闭提示"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
            {errorMsg && (
              <div
                role="alert"
                className="mb-4 flex items-center justify-between gap-3 rounded-[14px] border border-postmark/35 bg-surface px-4 py-2.5 text-[13px] text-postmark"
              >
                <span className="min-w-0 flex-1">{errorMsg}</span>
                <button
                  type="button"
                  onClick={() => setErrorMsg('')}
                  aria-label="关闭错误提示"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-postmark/80 hover:bg-surface-hover hover:text-postmark"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Active Admin Panel */}
            {snapshot && (
              <div key={activeTab} className="panel-fade-in">
                {activeTab === 'overview' ? (
                  <AdminOverviewPanel
                    snapshot={snapshot}
                    overview={overview}
                    overviewLoading={overviewLoading}
                    cfLite={cfLite}
                    onNavigateTab={navigateToTab}
                    onRefreshOverview={refreshOverview}
                    onRefreshSnapshot={refreshAdminSnapshot}
                    onStatus={setStatusMsg}
                    onError={setErrorMsg}
                  />
                ) : (
                  <Suspense
                    fallback={
                      <div
                        role="status"
                        className="rounded-[20px] border border-hairline bg-surface/85 px-6 py-10 text-center text-[13.5px] text-ink-muted"
                      >
                        正在加载管理模块……
                      </div>
                    }
                  >
                    {activeTab === 'atlas' && (
                      <AtlasAdminPanel
                        snapshot={snapshot}
                        onRefresh={refreshAdminSnapshot}
                        onStatus={setStatusMsg}
                        onError={setErrorMsg}
                        onDirtyChange={setEditorDirty}
                      />
                    )}
                    {activeTab === 'selection' && (
                      <SelectionAdminPanel
                        media={snapshot.library.media}
                        onStatus={setStatusMsg}
                        onError={setErrorMsg}
                      />
                    )}
                    {activeTab === 'vault' && (
                      <VaultAdminPanel
                        files={snapshot.vaultFiles}
                        initialSubTab={vaultNav.subTab}
                        initialSearchQuery={vaultNav.searchQuery}
                        navigationNonce={vaultNav.nonce}
                        onRefresh={refreshAdminSnapshot}
                        onOverviewRefresh={refreshOverview}
                        onStatus={setStatusMsg}
                        onError={setErrorMsg}
                      />
                    )}
                    {activeTab === 'gdrive' && (
                      <GDriveAdminPanel onStatus={setStatusMsg} onError={setErrorMsg} />
                    )}
                    {activeTab === 'projects' && (
                      <ProjectsAdminPanel
                        snapshot={snapshot}
                        onRefresh={refreshAdminSnapshot}
                        onStatus={setStatusMsg}
                        onError={setErrorMsg}
                        onDirtyChange={setEditorDirty}
                      />
                    )}
                    {activeTab === 'cloudflare' && (
                      <CloudflareStatusPanel
                        onStatus={setStatusMsg}
                        onError={setErrorMsg}
                        onSnapshotChange={setCfLite}
                        onOpenAccessLogs={(scope = 'all') => {
                          setAccessInitialScope(scope);
                          setActiveTab('access');
                        }}
                      />
                    )}
                    {activeTab === 'network' && (
                      <NetworkProxyPanel onStatus={setStatusMsg} onError={setErrorMsg} />
                    )}
                    {activeTab === 'access' && (
                      <AccessLogsPanel
                        initialScope={accessInitialScope}
                        onStatus={setStatusMsg}
                        onError={setErrorMsg}
                      />
                    )}
                    {activeTab === 'logs' && (
                      <SystemLogsPanel
                        onOpenFeedback={(reportId) =>
                          navigateToTab('feedback', reportId ? { feedbackId: reportId } : undefined)
                        }
                        onStatus={setStatusMsg}
                        onError={setErrorMsg}
                      />
                    )}
                    {activeTab === 'feedback' && (
                      <FeedbackAdminPanel
                        initialReportId={feedbackNav.reportId}
                        navigationNonce={feedbackNav.nonce}
                        onCountsChange={setLiveFeedbackCounts}
                        onStatus={setStatusMsg}
                        onError={setErrorMsg}
                      />
                    )}
                    {(activeTab === 'usage' || activeTab === 'security') && (
                      <OpsAdminPanel
                        mode={activeTab}
                        trash={snapshot.trash}
                        onRefresh={refreshAdminSnapshot}
                        onStatus={setStatusMsg}
                        onError={setErrorMsg}
                      />
                    )}
                    {activeTab === 'users' && (
                      <UsersAdminPanel onStatus={setStatusMsg} onError={setErrorMsg} />
                    )}
                    {activeTab === 'arcade' && (
                      <ArcadeAdminPanel onStatus={setStatusMsg} onError={setErrorMsg} />
                    )}
                  </Suspense>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
