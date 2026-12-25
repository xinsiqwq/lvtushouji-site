import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, KeyRound, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { AccessLogScope, CloudflareStatusSnapshot } from '../../../shared/cloudflare-types';
import type {
  AccountLoginResponse,
  AccountSessionUser,
  AdminSnapshot,
  AuthStatus,
} from '../../../shared/types';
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
const UsersAdminPanel = lazy(() =>
  import('./UsersAdminPanel').then((m) => ({ default: m.UsersAdminPanel })),
);
const VaultAdminPanel = lazy(() =>
  import('./VaultAdminPanel').then((m) => ({ default: m.VaultAdminPanel })),
);

type AdminTab =
  | 'atlas'
  | 'selection'
  | 'vault'
  | 'gdrive'
  | 'projects'
  | 'cloudflare'
  | 'access'
  | 'logs'
  | 'usage'
  | 'network'
  | 'security'
  | 'users'
  | 'arcade';
const VALID_TABS: readonly AdminTab[] = [
  'atlas',
  'selection',
  'vault',
  'gdrive',
  'projects',
  'cloudflare',
  'access',
  'logs',
  'usage',
  'network',
  'security',
  'users',
  'arcade',
];

function parseTabFromSearch(search: string): AdminTab {
  const raw = new URLSearchParams(search).get('tab')?.trim();
  return raw && (VALID_TABS as readonly string[]).includes(raw) ? (raw as AdminTab) : 'atlas';
}

type BootstrapAdminResponse = {
  user: AccountSessionUser;
  csrfToken: string | null;
  recoveryCodes?: string[];
  promoted: boolean;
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
  const [cfLite, setCfLite] = useState<CloudflareStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTabState] = useState<AdminTab>(() => parseTabFromSearch(search));
  const [accessInitialScope, setAccessInitialScope] = useState<AccessLogScope>(() => {
    const raw = new URLSearchParams(search).get('scope')?.trim();
    return raw === 'cn' || raw === 'overseas' || raw === 'errors' ? raw : 'all';
  });
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const dirtyRef = useRef(false);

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

  const setActiveTab = useCallback(
    (tab: AdminTab) => {
      if (tab === activeTab) return;
      if (dirtyRef.current && typeof window !== 'undefined') {
        const leave = window.confirm('当前编辑器有尚未保存的更改，确认切换后台页签吗？');
        if (!leave) return;
        dirtyRef.current = false;
      }
      setActiveTabState(tab);
      navigate(tab === 'atlas' ? '/admin' : `/admin?tab=${tab}`, { replace: true });
    },
    [activeTab, navigate],
  );

  const setEditorDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
  }, []);

  const refreshAdminSnapshot = useCallback(async () => {
    const snap = await apiJson<AdminSnapshot>('/api/admin');
    setSnapshot(snap);
  }, []);

  const refreshAll = useCallback(async () => {
    const status = await readAuthStatus();
    setAuth(status);
    if (status.authenticated) {
      const [snap, lite] = await Promise.all([
        apiJson<AdminSnapshot>('/api/admin'),
        apiJson<CloudflareStatusSnapshot>('/api/admin/cloudflare/status?mode=lite&poll=1').catch(
          () => null,
        ),
      ]);
      setSnapshot(snap);
      if (lite) setCfLite(lite);
    } else {
      setSnapshot(null);
      setCfLite(null);
    }
  }, []);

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

  const publicJourneys = snapshot
    ? snapshot.library.journeys.filter((j) => j.visibility === 'public').length
    : 0;
  const totalJourneys = snapshot?.library.journeys.length ?? 0;
  const totalMedia = snapshot?.library.media.length ?? 0;
  const pendingMediaCount = snapshot
    ? snapshot.library.media.filter((m) => m.lat === null || m.lng === null || !m.confirmed).length
    : 0;
  const vaultFileCount = snapshot?.vaultFiles.length ?? 0;
  const projectsList = snapshot?.projects ?? [];
  const publishedProjects = projectsList.filter((p) => p.status === 'published').length;
  const trashCount = snapshot?.trash.length ?? 0;
  const showLegacyMigrationBanner =
    auth.authenticated && user?.role !== 'admin' && !migrationDismissed;

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <div className="pointer-events-none fixed inset-x-0 top-[var(--nav-height)] bottom-0 z-0 overflow-hidden">
        <CelestialFieldBackdrop variant="admin-workspace" />
      </div>
      <div className="relative z-10 mx-auto max-w-[1280px] px-4 py-8 sm:px-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h1 tabIndex={-1} className="display-h1 text-[28px] text-ink sm:text-[32px]">
              整理台
            </h1>
            {user && (
              <button
                type="button"
                onClick={() => navigate('/account')}
                className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>
                  {user.displayName} (@{user.username})
                </span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleLogout()}
            {...magneticHandlers}
            className="pill-cta-secondary"
          >
            退出登录
          </button>
        </div>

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

        {/* Compact restrained status strip */}
        {snapshot && (
          <div
            aria-label="站点内容实时概览"
            className="mb-5 grid grid-cols-2 gap-2.5 rounded-[18px] border border-hairline bg-surface/85 p-3 sm:grid-cols-3 lg:grid-cols-6"
          >
            <div className="rounded-[12px] bg-paper px-3.5 py-2.5">
              <div className="text-[11.5px] text-ink-muted">公开 / 全部旅程</div>
              <div className="tabular-nums-mono mt-0.5 text-[16px] font-medium text-ink">
                {publicJourneys} / {totalJourneys}
              </div>
            </div>
            <div className="rounded-[12px] bg-paper px-3.5 py-2.5">
              <div className="text-[11.5px] text-ink-muted">影像库</div>
              <div className="tabular-nums-mono mt-0.5 flex items-baseline gap-1.5 text-[16px] font-medium text-ink">
                <span>{totalMedia}</span>
                {pendingMediaCount > 0 && (
                  <span className="text-[11.5px] font-normal text-postmark">
                    待定位 {pendingMediaCount}
                  </span>
                )}
              </div>
            </div>
            <div className="rounded-[12px] bg-paper px-3.5 py-2.5">
              <div className="text-[11.5px] text-ink-muted">密匣文件</div>
              <div className="tabular-nums-mono mt-0.5 text-[16px] font-medium text-ink">
                {vaultFileCount}
              </div>
            </div>
            <div className="rounded-[12px] bg-paper px-3.5 py-2.5">
              <div className="text-[11.5px] text-ink-muted">已发布项目</div>
              <div className="tabular-nums-mono mt-0.5 text-[16px] font-medium text-ink">
                {publishedProjects} / {projectsList.length}
              </div>
            </div>
            <div className="rounded-[12px] bg-paper px-3.5 py-2.5">
              <div className="text-[11.5px] text-ink-muted">回收站</div>
              <div
                className={[
                  'tabular-nums-mono mt-0.5 text-[16px] font-medium',
                  trashCount > 0 ? 'text-postmark' : 'text-ink',
                ].join(' ')}
              >
                {trashCount} 项
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('cloudflare')}
              className="rounded-[12px] border border-transparent bg-paper px-3.5 py-2.5 text-left transition-colors hover:border-hairline-strong hover:bg-surface-hover"
            >
              <div className="flex items-center justify-between gap-1.5 text-[11.5px] text-ink-muted">
                <span>Cloudflare</span>
                <span
                  aria-hidden="true"
                  className={[
                    'cf-pulse-dot h-2 w-2 rounded-full',
                    cfLite?.overall === 'down'
                      ? 'cf-dot-err'
                      : cfLite?.overall === 'degraded'
                        ? 'cf-dot-warn'
                        : 'cf-dot-ok',
                  ].join(' ')}
                />
              </div>
              <div className="tabular-nums-mono mt-0.5 flex items-baseline gap-1.5 text-[15px] font-medium text-ink">
                <span>{cfLite?.runtime.edge.colo ?? 'LOCAL'}</span>
                <span className="text-[11.5px] font-normal text-ink-muted">
                  {cfLite
                    ? cfLite.overall === 'healthy'
                      ? `${cfLite.runtime.workerResponseMs}ms`
                      : cfLite.overall === 'degraded'
                        ? '降级'
                        : '异常'
                    : '查看'}
                </span>
              </div>
            </button>
          </div>
        )}

        <div
          role="tablist"
          aria-label="后台模块切换"
          className="mb-6 flex flex-wrap gap-2 border-b border-hairline pb-4"
        >
          {(
            [
              { id: 'atlas', label: '旅图整理' },
              { id: 'selection', label: '选片相册' },
              { id: 'vault', label: '文件密匣' },
              { id: 'gdrive', label: '谷歌云盘' },
              { id: 'projects', label: '展柜与首页' },
              { id: 'cloudflare', label: 'Cloudflare 状态' },
              { id: 'access', label: '访问记录' },
              { id: 'logs', label: '系统日志' },
              { id: 'usage', label: '用量与备份' },
              { id: 'network', label: '网络与代理' },
              { id: 'security', label: '安全与会话' },
              { id: 'users', label: '用户与防刷' },
              { id: 'arcade', label: '竞技榜单' },
            ] as const
          ).map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={[
                  'min-h-[38px] rounded-full px-4 text-[13.5px] transition-colors',
                  selected
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink',
                ].join(' ')}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {statusMsg && (
          <p role="status" className="mb-4 rounded-[14px] bg-surface px-4 py-2.5 text-[13px] text-ink">
            {statusMsg}
          </p>
        )}
        {errorMsg && (
          <p role="alert" className="mb-4 rounded-[14px] bg-surface px-4 py-2.5 text-[13px] text-postmark">
            {errorMsg}
          </p>
        )}

        {snapshot && (
          <div key={activeTab} className="panel-fade-in">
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
                  onRefresh={refreshAdminSnapshot}
                  onStatus={setStatusMsg}
                  onError={setErrorMsg}
                />
              )}
              {activeTab === 'gdrive' && (
                <GDriveAdminPanel
                  onStatus={setStatusMsg}
                  onError={setErrorMsg}
                />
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
                <ArcadeAdminPanel
                  onStatus={setStatusMsg}
                  onError={setErrorMsg}
                />
              )}
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}
