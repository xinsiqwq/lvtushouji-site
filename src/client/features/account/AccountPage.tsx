import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import {
  Award,
  BookOpen,
  Bookmark,
  Check,
  ClipboardCopy,
  Compass,
  Copy,
  Download,
  Eye,
  EyeOff,
  Fingerprint,
  Gamepad2,
  Globe,
  HardDrive,
  KeyRound,
  Laptop,
  Loader2,
  LogOut,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Stamp,
  Trash2,
  Trophy,
  UserRound,
  Users,
} from 'lucide-react';
import { copyTextSafe } from '../../components/clipboard-safe';
import { logClientEvent } from '../../lib/logger';
import {
  AVATAR_PRESET_META,
  AVATAR_PRESETS,
  SANDSTORM_MEDALS,
  type AvatarPresetId,
} from '../../../shared/sandstorm-ranks';
import type {
  AccountMeResponse,
  AccountRecoveryCodesResponse,
  ArcadeGameId,
  ArcadeUserBestEntry,
  ArcadeUserBestsResponse,
  Library,
  UserBookmarkItem,
  UserBookmarksResponse,
  UserPasskeySummary,
  UserPasskeysResponse,
  UserSessionSummary,
  UserSessionsResponse,
  UserSkySpot,
  UserSkySpotsResponse,
} from '../../../shared/types';
import type {
  QuotaPoolStatus,
  UserAchievementItem,
} from '../../../shared/v70-contracts';
import { AvatarBadge } from '../../components/AvatarBadge';
import { CelestialFieldBackdrop } from '../../components/CelestialFieldBackdrop';
import { apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { fetchCachedJson, getCachedSnapshot } from '../../lib/data-cache';
import { useRouter } from '../../lib/router';
import {
  getPasskeyCapabilities,
  registerDevicePasskey,
  type PasskeyCapabilities,
} from '../../lib/webauthn-client';
import {
  ARCADE_GAMES,
  formatArcadeDuration,
  formatArcadeScore,
  getArcadeGameMeta,
} from '../arcade/arcade-catalog';
import { AchievementsGrid } from '../social/AchievementsGrid';
import { FriendsPanel } from '../social/FriendsPanel';

type AccountTab = 'profile' | 'social' | 'collections' | 'security';
const VALID_TABS: readonly AccountTab[] = ['profile', 'social', 'collections', 'security'];

type AccountMeExtended = AccountMeResponse & {
  quotaSummary?: QuotaPoolStatus['selfQuota'] | null;
  planetSlug?: string | null;
};

type ClipboardMineDrop = {
  code: string;
  byteSize: number;
  burnAfterRead: boolean;
  views: number;
  maxViews: number;
  expiresAt: string;
  createdAt: string;
};

function parseTabFromSearch(search: string): AccountTab {
  const raw = new URLSearchParams(search).get('tab')?.trim();
  return raw && (VALID_TABS as readonly string[]).includes(raw) ? (raw as AccountTab) : 'profile';
}

function formatDateTime(isoStr: string | null | undefined): string {
  if (!isoStr) return '—';
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatKd(kills: number, deaths: number): string {
  if (deaths <= 0) return kills > 0 ? `${kills}.00` : '0.00';
  return (kills / deaths).toFixed(2);
}

function formatWinRate(wins: number, matches: number): string {
  if (matches <= 0) return '0%';
  return `${Math.round((wins / matches) * 100)}%`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function quotaPercent(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

function authMethodLabel(method: string): string {
  switch (method) {
    case 'passkey':
      return '通行密钥';
    case 'register':
      return '注册登录';
    case 'recovery':
      return '恢复码重设';
    case 'bootstrap':
      return '管理员初始化';
    default:
      return '账号密码';
  }
}

function medalTierMeta(tier: 'bronze' | 'silver' | 'gold' | 'mythic'): {
  label: string;
  color: string;
} {
  switch (tier) {
    case 'mythic':
      return { label: '神话', color: '#e11d48' };
    case 'gold':
      return { label: '黄金', color: '#f59e0b' };
    case 'silver':
      return { label: '白银', color: '#38bdf8' };
    default:
      return { label: '青铜', color: '#d97706' };
  }
}

function downloadCodesTxt(username: string, codes: readonly string[]): void {
  const safeName = username.replace(/[^A-Za-z0-9_-]/g, '') || 'account';
  const text = [
    'Secret · 账号恢复码备份',
    `账号名: ${username}`,
    `生成时间: ${new Date().toISOString()}`,
    '',
    '以下 8 组恢复码每组仅可使用一次，请保存在安全位置：',
    ...codes.map((c, idx) => `${idx + 1}. ${c}`),
    '',
  ].join('\n');
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lvtushouji-recovery-${safeName}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function AccountPage() {
  const { search, navigate } = useRouter();
  const { user, isAdmin, loading, sandstormProfile, openAuthDialog, refreshAuth, logout } =
    useAuth();

  const [activeTab, setActiveTabState] = useState<AccountTab>(() => parseTabFromSearch(search));
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Profile editor state
  const [displayName, setDisplayName] = useState('');
  const [avatarPreset, setAvatarPreset] = useState<AvatarPresetId>('orbit');
  const [bio, setBio] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  // V5.3–V7.0 Quota, Universe slug & Achievements state
  const [quotaSummary, setQuotaSummary] = useState<QuotaPoolStatus['selfQuota'] | null>(null);
  const [planetSlug, setPlanetSlug] = useState<string | null>(null);
  const [unlockedAchievements, setUnlockedAchievements] = useState<UserAchievementItem[]>([]);
  const [achievementsLoading, setAchievementsLoading] = useState(false);

  // Collections state
  const [collectionsLoading, setCollectionsLoading] = useState(false);
  const [arcadeBests, setArcadeBests] = useState<Partial<Record<ArcadeGameId, ArcadeUserBestEntry>>>(
    {},
  );
  const [bookmarks, setBookmarks] = useState<UserBookmarkItem[]>([]);
  const [skySpots, setSkySpots] = useState<UserSkySpot[]>([]);
  const [clipboardDrops, setClipboardDrops] = useState<ClipboardMineDrop[]>([]);
  const [library, setLibrary] = useState<Library | null>(() =>
    getCachedSnapshot<Library>('/api/library'),
  );
  const [copiedDropKey, setCopiedDropKey] = useState<string | null>(null);

  // Security state
  const [securityLoading, setSecurityLoading] = useState(false);
  const [passkeyCaps, setPasskeyCaps] = useState<PasskeyCapabilities | null>(null);
  const [passkeys, setPasskeys] = useState<UserPasskeySummary[]>([]);
  const [newPasskeyName, setNewPasskeyName] = useState('');
  const [addingPasskey, setAddingPasskey] = useState(false);
  const [editingPasskeyId, setEditingPasskeyId] = useState<string | null>(null);
  const [editingPasskeyName, setEditingPasskeyName] = useState('');
  const [sessions, setSessions] = useState<UserSessionSummary[]>([]);

  // Password change state
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showOldPw, setShowOldPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [changingPw, setChangingPw] = useState(false);

  // Recovery codes regeneration state
  const [regenPassword, setRegenPassword] = useState('');
  const [regeneratingCodes, setRegeneratingCodes] = useState(false);
  const [freshCodes, setFreshCodes] = useState<string[] | null>(null);
  const [codesCopied, setCodesCopied] = useState(false);

  useEffect(() => {
    setActiveTabState(parseTabFromSearch(search));
  }, [search]);

  useEffect(() => {
    if (!user) return;
    setDisplayName(user.displayName);
    setAvatarPreset(user.avatarPreset);
    setBio(user.bio || '');
  }, [user]);

  const setActiveTab = useCallback(
    (tab: AccountTab) => {
      if (tab === activeTab) return;
      setActiveTabState(tab);
      setFeedback(null);
      navigate(tab === 'profile' ? '/account' : `/account?tab=${tab}`, { replace: true });
    },
    [activeTab, navigate],
  );

  const loadCollections = useCallback(async () => {
    if (!user) return;
    setCollectionsLoading(true);
    try {
      const [bestsRes, bookmarksRes, spotsRes, clipRes, libRes] = await Promise.allSettled([
        apiJson<ArcadeUserBestsResponse>('/api/arcade/bests'),
        apiJson<UserBookmarksResponse>('/api/account/bookmarks'),
        apiJson<UserSkySpotsResponse>('/api/account/sky-spots'),
        apiJson<{ drops: ClipboardMineDrop[] }>('/api/clipboard/mine'),
        fetchCachedJson<Library>('/api/library'),
      ]);

      if (bestsRes.status === 'fulfilled' && bestsRes.value?.bests) {
        setArcadeBests(bestsRes.value.bests);
      }
      if (bookmarksRes.status === 'fulfilled' && Array.isArray(bookmarksRes.value?.bookmarks)) {
        setBookmarks(bookmarksRes.value.bookmarks);
      }
      if (spotsRes.status === 'fulfilled' && Array.isArray(spotsRes.value?.spots)) {
        setSkySpots(spotsRes.value.spots);
      }
      if (clipRes.status === 'fulfilled' && Array.isArray(clipRes.value?.drops)) {
        setClipboardDrops(clipRes.value.drops);
      }
      if (libRes.status === 'fulfilled' && libRes.value) {
        setLibrary(libRes.value);
      }
    } finally {
      setCollectionsLoading(false);
    }
  }, [user]);

  const loadSecurity = useCallback(async () => {
    if (!user) return;
    setSecurityLoading(true);
    try {
      const [capsRes, pkRes, sessRes] = await Promise.allSettled([
        getPasskeyCapabilities(),
        apiJson<UserPasskeysResponse>('/api/account/passkeys'),
        apiJson<UserSessionsResponse>('/api/account/sessions'),
      ]);

      if (capsRes.status === 'fulfilled') {
        setPasskeyCaps(capsRes.value);
      }
      if (pkRes.status === 'fulfilled' && Array.isArray(pkRes.value?.passkeys)) {
        setPasskeys(pkRes.value.passkeys);
      }
      if (sessRes.status === 'fulfilled' && Array.isArray(sessRes.value?.sessions)) {
        setSessions(sessRes.value.sessions);
      }
    } finally {
      setSecurityLoading(false);
    }
  }, [user]);

  const loadAccountOverviewExtras = useCallback(async () => {
    if (!user) {
      setQuotaSummary(null);
      setPlanetSlug(null);
      setUnlockedAchievements([]);
      return;
    }
    setAchievementsLoading(true);
    try {
      const [meRes, achRes] = await Promise.allSettled([
        apiJson<AccountMeExtended>('/api/account/me', { cache: 'no-store' }),
        apiJson<{ unlocked?: UserAchievementItem[] }>('/api/social/achievements', {
          cache: 'no-store',
        }),
      ]);
      if (meRes.status === 'fulfilled' && meRes.value) {
        setQuotaSummary(meRes.value.quotaSummary ?? null);
        setPlanetSlug(typeof meRes.value.planetSlug === 'string' ? meRes.value.planetSlug : null);
      }
      if (achRes.status === 'fulfilled' && Array.isArray(achRes.value?.unlocked)) {
        setUnlockedAchievements(achRes.value.unlocked);
      }
    } finally {
      setAchievementsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!user) {
      setQuotaSummary(null);
      setPlanetSlug(null);
      setUnlockedAchievements([]);
      return;
    }
    void loadAccountOverviewExtras();
  }, [loadAccountOverviewExtras, user]);

  useEffect(() => {
    if (!user) return;
    if (activeTab === 'collections') {
      void loadCollections();
    } else if (activeTab === 'security') {
      void loadSecurity();
    } else if (activeTab === 'social') {
      void loadAccountOverviewExtras();
    }
  }, [activeTab, loadAccountOverviewExtras, loadCollections, loadSecurity, user]);

  const journeyMap = useMemo(() => {
    const map = new Map<string, { title: string; subtitle: string; stopCount: number }>();
    for (const j of library?.journeys ?? []) {
      map.set(j.id, { title: j.title, subtitle: j.subtitle, stopCount: j.stops.length });
    }
    return map;
  }, [library]);

  const mediaMap = useMemo(() => {
    const map = new Map<string, { name: string; caption: string; thumbnail: string }>();
    for (const m of library?.media ?? []) {
      map.set(m.id, {
        name: m.name,
        caption: m.caption,
        thumbnail: m.thumbnail || `/api/files/${encodeURIComponent(m.id)}?variant=thumbnail`,
      });
    }
    return map;
  }, [library]);

  const handleSaveProfile = async (event: FormEvent) => {
    event.preventDefault();
    if (!user || savingProfile) return;
    setSavingProfile(true);
    setFeedback(null);
    try {
      await apiJson('/api/account/profile', {
        method: 'PATCH',
        json: {
          displayName: displayName.trim(),
          avatarPreset,
          bio: bio.trim(),
        },
      });
      await refreshAuth();
      setFeedback({ kind: 'ok', text: '个人资料与徽章头像已保存' });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '保存个人资料失败',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleToggleBookmark = async (item: UserBookmarkItem) => {
    setFeedback(null);
    try {
      const res = await apiJson<{ bookmarked: boolean; bookmarks: UserBookmarkItem[] }>(
        '/api/account/bookmarks/toggle',
        {
          method: 'POST',
          json: { kind: item.kind, targetId: item.targetId },
        },
      );
      setBookmarks(Array.isArray(res.bookmarks) ? res.bookmarks : []);
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '更新收藏状态失败',
      });
    }
  };

  const handleDeleteSkySpot = async (spotId: string) => {
    setFeedback(null);
    try {
      await apiJson(`/api/account/sky-spots/${encodeURIComponent(spotId)}`, {
        method: 'DELETE',
      });
      setSkySpots((prev) => prev.filter((s) => s.id !== spotId));
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '删除观星点失败',
      });
    }
  };

  const handleDestroyClipboard = async (code: string) => {
    setFeedback(null);
    try {
      await apiJson(`/api/clipboard/${encodeURIComponent(code)}`, {
        method: 'DELETE',
      });
      setClipboardDrops((prev) => prev.filter((d) => d.code !== code));
      setFeedback({ kind: 'ok', text: `闪传口令 ${code} 已销毁` });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '销毁闪传记录失败',
      });
    }
  };

  const handleCopyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedDropKey(key);
      window.setTimeout(() => setCopiedDropKey(null), 2000);
    } catch {
      setFeedback({ kind: 'err', text: '无法写入剪贴板，请手动复制' });
    }
  };

  const handleAddPasskey = async () => {
    if (addingPasskey) return;
    setAddingPasskey(true);
    setFeedback(null);
    try {
      const created = await registerDevicePasskey(newPasskeyName.trim() || undefined, false);
      setPasskeys((prev) => [created, ...prev]);
      setNewPasskeyName('');
      setFeedback({ kind: 'ok', text: `已绑定通行密钥「${created.name}」` });
      logClientEvent('info', 'auth', '已绑定新的通行密钥');
    } catch (err) {
      const errText = err instanceof Error ? err.message : '绑定通行密钥失败';
      logClientEvent('warn', 'auth', `个人中心绑定通行密钥失败：${errText.slice(0, 120)}`);
      setFeedback({
        kind: 'err',
        text: errText,
      });
    } finally {
      setAddingPasskey(false);
    }
  };

  const handleSavePasskeyName = async (passkeyId: string) => {
    const clean = editingPasskeyName.trim();
    if (!clean) return;
    setFeedback(null);
    try {
      const res = await apiJson<{ passkey: UserPasskeySummary }>(
        `/api/account/passkeys/${encodeURIComponent(passkeyId)}`,
        {
          method: 'PATCH',
          json: { name: clean },
        },
      );
      setPasskeys((prev) =>
        prev.map((p) => (p.id === passkeyId ? { ...p, name: res.passkey.name } : p)),
      );
      setEditingPasskeyId(null);
      setEditingPasskeyName('');
      setFeedback({ kind: 'ok', text: '通行密钥名称已更新' });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '重命名通行密钥失败',
      });
    }
  };

  const handleDeletePasskey = async (passkeyId: string) => {
    setFeedback(null);
    try {
      await apiJson(`/api/account/passkeys/${encodeURIComponent(passkeyId)}`, {
        method: 'DELETE',
      });
      setPasskeys((prev) => prev.filter((p) => p.id !== passkeyId));
      setFeedback({ kind: 'ok', text: '已移除通行密钥' });
      logClientEvent('info', 'auth', '已从个人中心移除通行密钥');
    } catch (err) {
      const errText = err instanceof Error ? err.message : '移除通行密钥失败';
      logClientEvent('warn', 'auth', `移除通行密钥失败：${errText.slice(0, 120)}`);
      setFeedback({
        kind: 'err',
        text: errText,
      });
    }
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (changingPw) return;
    setChangingPw(true);
    setFeedback(null);
    try {
      await apiJson('/api/account/password', {
        method: 'POST',
        json: { oldPassword, newPassword },
      });
      setOldPassword('');
      setNewPassword('');
      setFeedback({ kind: 'ok', text: '密码已更新，其他设备会话已自动下线' });
      logClientEvent('info', 'auth', '用户已更新登录密码');
      void loadSecurity();
    } catch (err) {
      const errText = err instanceof Error ? err.message : '修改密码失败';
      logClientEvent('warn', 'auth', `修改密码失败：${errText.slice(0, 120)}`);
      setFeedback({
        kind: 'err',
        text: errText,
      });
    } finally {
      setChangingPw(false);
    }
  };

  const handleRegenerateCodes = async (event?: FormEvent) => {
    event?.preventDefault();
    if (regeneratingCodes) return;
    if (!regenPassword.trim()) {
      setFeedback({ kind: 'err', text: '请输入当前密码以确认重新生成恢复码' });
      return;
    }
    setRegeneratingCodes(true);
    setFeedback(null);
    try {
      const res = await apiJson<AccountRecoveryCodesResponse>(
        '/api/account/recovery-codes/regenerate',
        {
          method: 'POST',
          json: { password: regenPassword },
        },
      );
      setFreshCodes(res.recoveryCodes);
      setRegenPassword('');
      setCodesCopied(false);
      setFeedback({ kind: 'ok', text: '已生成 8 组全新恢复码，旧恢复码已全部失效' });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '重新生成恢复码失败',
      });
    } finally {
      setRegeneratingCodes(false);
    }
  };

  const handleRevokeSession = async (session: UserSessionSummary) => {
    setFeedback(null);
    try {
      await apiJson(`/api/account/sessions/${encodeURIComponent(session.id)}`, {
        method: 'DELETE',
      });
      if (session.current) {
        await refreshAuth();
        return;
      }
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
      setFeedback({ kind: 'ok', text: '已下线该登录设备' });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '下线设备失败',
      });
    }
  };

  const handleRevokeOtherSessions = async () => {
    setFeedback(null);
    try {
      await apiJson('/api/account/sessions?scope=others', { method: 'DELETE' });
      setSessions((prev) => prev.filter((s) => s.current));
      setFeedback({ kind: 'ok', text: '已下线全部其他设备' });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : '操作失败',
      });
    }
  };

  if (loading && !user) {
    return (
      <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
        <CelestialFieldBackdrop variant="workspace" fixed />
        <div className="relative z-10 mx-auto max-w-[1160px] px-4 py-12 text-[14px] text-ink-muted sm:px-6">
          正在读取账号档案……
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="relative flex min-h-[calc(100dvh_-_var(--nav-height))] items-center justify-center overflow-hidden px-4 py-12 sm:px-6">
        <CelestialFieldBackdrop variant="admin-login" />
        <section className="account-panel-card relative z-10 w-full max-w-[520px] p-7 shadow-xl sm:p-9">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-full border border-hairline bg-paper text-accent">
            <UserRound className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 tabIndex={-1} className="display-h1 mt-4 text-[28px] text-ink sm:text-[32px]">
            个人中心
          </h1>
          <p className="mt-3 mb-0 text-[15px] leading-relaxed text-ink-muted">
            登录后可在多台设备间同步沙暴行动军衔与 12 枚荣誉勋章、街机全服纪录、旅图与影集收藏、观星点坐标、跨端闪传以及通行密钥（Passkey）免密认证。
          </p>

          <div className="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => openAuthDialog({ tab: 'login' })}
              className="pill-cta-primary"
            >
              登录或注册账号
            </button>
            <button
              type="button"
              onClick={() => openAuthDialog({ tab: 'register' })}
              className="pill-cta-secondary"
            >
              创建新账号
            </button>
          </div>
        </section>
      </div>
    );
  }

  const rankProgress = sandstormProfile?.rank;
  const currentRank = rankProgress?.rank;
  const nextRank = rankProgress?.nextRank ?? null;
  const earnedMedalIds = new Set(sandstormProfile?.medals ?? []);

  const journeyBookmarks = bookmarks.filter((b) => b.kind === 'journey');
  const mediaBookmarks = bookmarks.filter((b) => b.kind === 'media');
  const minesweeperExtras = (
    ['minesweeper-beginner', 'minesweeper-intermediate', 'minesweeper-expert'] as const
  )
    .map((id) => ({ meta: getArcadeGameMeta(id), best: arcadeBests[id] }))
    .filter((entry) => Boolean(entry.best));

  return (
    <div className="relative min-h-[calc(100dvh_-_var(--nav-height))] overflow-x-clip">
      <div className="pointer-events-none fixed inset-x-0 top-[var(--nav-height)] bottom-0 z-0 overflow-hidden">
        <CelestialFieldBackdrop variant="admin-workspace" />
      </div>

      <div className="relative z-10 mx-auto max-w-[1160px] px-4 py-8 sm:px-6">
        {/* Account Hero Header */}
        <header className="account-panel-card p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-4">
              <AvatarBadge
                preset={user.avatarPreset}
                size="lg"
                label={`${user.displayName} 的头像`}
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 tabIndex={-1} className="display-h1 truncate text-[24px] text-ink sm:text-[28px]">
                    {user.displayName}
                  </h1>
                  {isAdmin && (
                    <a
                      href="/admin"
                      onClick={(e) => {
                        e.preventDefault();
                        navigate('/admin');
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] font-medium text-accent no-underline hover:border-hairline-strong"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>管理员 · 整理台</span>
                    </a>
                  )}
                  {currentRank && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[12px] font-medium text-ink">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: currentRank.color }}
                        aria-hidden="true"
                      />
                      <span>
                        Lv.{currentRank.tier} {currentRank.name}
                      </span>
                    </span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-muted">
                  <span className="tabular-nums-mono">@{user.username}</span>
                  {user.lastLoginAt && <span>最近登录 {formatDateTime(user.lastLoginAt)}</span>}
                </div>
                {user.bio && (
                  <p className="mt-2 mb-0 max-w-[640px] text-[13.5px] text-ink-muted">{user.bio}</p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <a
                href="/universe"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/universe');
                }}
                className="pill-cta-primary min-h-[38px] px-4 text-[13px]"
              >
                <Globe className="h-4 w-4" aria-hidden="true" />
                <span>进入我的星球</span>
              </a>
              <a
                href="/passport"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/passport');
                }}
                className="pill-cta-secondary min-h-[38px] px-3.5 text-[13px]"
              >
                <Stamp className="h-4 w-4" aria-hidden="true" />
                <span>旅行护照</span>
              </a>
              <a
                href="/yearbook"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/yearbook');
                }}
                className="pill-cta-secondary min-h-[38px] px-3.5 text-[13px]"
              >
                <BookOpen className="h-4 w-4" aria-hidden="true" />
                <span>年度回忆</span>
              </a>
              <a
                href="/arcade/arena"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/arcade/arena');
                }}
                className="pill-cta-secondary min-h-[38px] px-3.5 text-[13px]"
              >
                <Gamepad2 className="h-4 w-4" aria-hidden="true" />
                <span>进入沙暴战场</span>
              </a>
              <button
                type="button"
                onClick={() => void logout()}
                className="pill-cta-secondary min-h-[38px] px-3.5 text-[13px] text-postmark"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>退出登录</span>
              </button>
            </div>
          </div>
        </header>

        {/* Tabs */}
        <nav aria-label="个人中心板块" className="mt-5 flex flex-wrap gap-2">
          {(
            [
              { id: 'profile', label: '沙暴档案与资料', icon: Award },
              { id: 'social', label: '好友与成就', icon: Users },
              { id: 'collections', label: '全站收藏与工具', icon: Bookmark },
              { id: 'security', label: '安全与通行密钥', icon: Shield },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={selected ? 'page' : undefined}
                onClick={() => setActiveTab(tab.id)}
                className={[
                  'inline-flex items-center gap-2 rounded-full border px-4 py-2 text-[13.5px] font-medium transition-colors',
                  selected
                    ? 'border-transparent bg-cta-bg text-cta-text shadow-xs'
                    : 'border-hairline bg-surface text-ink-muted hover:border-hairline-strong hover:bg-surface-hover hover:text-ink',
                ].join(' ')}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Global Inline Feedback */}
        {feedback && (
          <div
            role={feedback.kind === 'err' ? 'alert' : 'status'}
            className={`mt-4 rounded-[14px] border border-current/20 px-4 py-2.5 text-[13.5px] ${
              feedback.kind === 'err' ? 'cf-tone-err' : 'cf-tone-ok'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* TAB 1: Profile + Sandstorm Career */}
        {activeTab === 'profile' && (
          <div className="mt-5 space-y-5">
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
              <div className="space-y-5">
                {/* Profile Editor */}
                <section className="account-panel-card p-5 sm:p-6">
              <h2 className="m-0 text-[18px] font-medium text-ink">账号资料与几何徽章</h2>
              <p className="mt-1 mb-0 text-[13px] text-ink-muted">
                游戏代号会同步显示在沙暴联机房、街机排行榜和旅途留言中。
              </p>

              <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
                <div>
                  <label
                    htmlFor="acct-display-name"
                    className="block text-[13px] font-medium text-ink"
                  >
                    游戏代号 / 昵称
                  </label>
                  <input
                    id="acct-display-name"
                    type="text"
                    required
                    minLength={1}
                    maxLength={16}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="mt-1.5 block w-full rounded-[12px] border border-hairline bg-page px-3.5 py-2.5 text-[14.5px] text-ink focus:border-accent focus:outline-none"
                  />
                </div>

                <div>
                  <span className="block text-[13px] font-medium text-ink">选择星际徽章头像</span>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {AVATAR_PRESETS.map((preset) => {
                      const meta = AVATAR_PRESET_META[preset];
                      const selected = avatarPreset === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setAvatarPreset(preset)}
                          className={[
                            'flex items-center gap-2 rounded-[14px] border px-2.5 py-2 text-left transition-colors',
                            selected
                              ? 'border-accent bg-surface-hover text-ink'
                              : 'border-hairline bg-paper text-ink-muted hover:border-hairline-strong hover:text-ink',
                          ].join(' ')}
                        >
                          <AvatarBadge preset={preset} size="sm" />
                          <span className="truncate text-[12px] font-medium">{meta.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="acct-bio" className="block text-[13px] font-medium text-ink">
                      个人简介（可选）
                    </label>
                    <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                      {[...bio].length}/160
                    </span>
                  </div>
                  <textarea
                    id="acct-bio"
                    rows={3}
                    maxLength={160}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="记录一句自己的观星坐标或作战宣言……"
                    className="mt-1.5 block w-full resize-y rounded-[12px] border border-hairline bg-page px-3.5 py-2.5 text-[14px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={savingProfile}
                  className="pill-cta-primary w-full sm:w-auto"
                >
                  {savingProfile ? '正在保存…' : '保存个人资料'}
                </button>
              </form>
            </section>

                {/* User Cloud Quota Summary */}
                {quotaSummary && (
                  <section aria-label="个人云端配额概览" className="account-panel-card p-5 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="m-0 flex items-center gap-2 text-[17px] font-medium text-ink">
                        <HardDrive className="h-4 w-4 text-accent" aria-hidden="true" />
                        <span>个人云端配额</span>
                      </h2>
                      <span className="rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                        {isAdmin ? '站主保底通道' : '成员独立配额'}
                      </span>
                    </div>
                    <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
                      双池隔离保障全站存储与免费层额度稳定；删除文件后净存储占用即时释放。
                    </p>

                    <div className="mt-4 space-y-3">
                      {[
                        {
                          label: '净存储占用',
                          usedLabel: formatStorageBytes(quotaSummary.netStorageUsed),
                          limitLabel: formatStorageBytes(quotaSummary.maxNetBytes),
                          pct: quotaPercent(quotaSummary.netStorageUsed, quotaSummary.maxNetBytes),
                        },
                        {
                          label: '本月上传流量',
                          usedLabel: formatStorageBytes(quotaSummary.monthlyUploadUsed),
                          limitLabel: formatStorageBytes(quotaSummary.maxMonthlyUploadBytes),
                          pct: quotaPercent(
                            quotaSummary.monthlyUploadUsed,
                            quotaSummary.maxMonthlyUploadBytes,
                          ),
                        },
                        {
                          label: '本月 API 请求',
                          usedLabel: quotaSummary.monthlyApiUsed.toLocaleString('zh-CN'),
                          limitLabel: quotaSummary.maxMonthlyApi.toLocaleString('zh-CN'),
                          pct: quotaPercent(quotaSummary.monthlyApiUsed, quotaSummary.maxMonthlyApi),
                        },
                      ].map((row) => (
                        <div key={row.label} className="rounded-[12px] border border-hairline bg-paper p-3">
                          <div className="flex items-center justify-between gap-2 text-[12.5px]">
                            <span className="font-medium text-ink">{row.label}</span>
                            <span className="tabular-nums-mono text-ink-muted">
                              {row.usedLabel} / {row.limitLabel} ({row.pct}%)
                            </span>
                          </div>
                          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface">
                            <div
                              className={`h-full rounded-full transition-all ${
                                row.pct >= 90 ? 'bg-postmark' : 'bg-accent'
                              }`}
                              style={{ width: `${row.pct}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>

            {/* Sandstorm Career & Medals */}
            <div className="space-y-5">
              <section className="account-panel-card p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="m-0 text-[18px] font-medium text-ink">沙暴行动 · 军衔与战绩</h2>
                    <p className="mt-1 mb-0 text-[13px] text-ink-muted">
                      云端联机战力独立计分，所有对局累计军衔经验（XP）。
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href="/arcade"
                      onClick={(e) => {
                        e.preventDefault();
                        navigate('/arcade');
                      }}
                      className="rounded-full border border-hairline bg-paper px-3 py-1.5 text-[12.5px] font-medium text-ink no-underline hover:border-hairline-strong hover:bg-surface-hover"
                    >
                      全服榜单
                    </a>
                    <a
                      href="/arcade/arena"
                      onClick={(e) => {
                        e.preventDefault();
                        navigate('/arcade/arena');
                      }}
                      className="rounded-full border border-hairline bg-paper px-3 py-1.5 text-[12.5px] font-medium text-accent no-underline hover:border-hairline-strong hover:bg-surface-hover"
                    >
                      前往战场 →
                    </a>
                  </div>
                </div>

                {/* Rank Progress */}
                <div className="mt-4 rounded-[16px] border border-hairline bg-paper p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span
                        className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-surface text-[12px] font-semibold tabular-nums-mono"
                        style={{ color: currentRank?.color || 'var(--color-accent)' }}
                      >
                        {currentRank ? `T${currentRank.tier}` : 'T1'}
                      </span>
                      <div>
                        <div className="text-[15px] font-medium text-ink">
                          {currentRank?.name || '列兵'}
                        </div>
                        <div className="tabular-nums-mono text-[12px] text-ink-muted">
                          {sandstormProfile?.totalXp ?? 0} XP
                        </div>
                      </div>
                    </div>
                    <div className="text-[12px] text-ink-muted">
                      {nextRank
                        ? `距「${nextRank.name}」还需 ${Math.max(0, nextRank.minXp - (sandstormProfile?.totalXp ?? 0))} XP`
                        : '已达最高军衔'}
                    </div>
                  </div>
                  <div
                    className="rank-progress-track mt-3"
                    role="progressbar"
                    aria-valuenow={rankProgress?.progressPct ?? 0}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="军衔升级经验进度"
                  >
                    <div
                      className="rank-progress-fill"
                      style={{
                        width: `${rankProgress?.progressPct ?? 0}%`,
                        backgroundColor: currentRank?.color || 'var(--color-accent)',
                      }}
                    />
                  </div>
                </div>

                {/* Online vs Total Stats */}
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-[16px] border border-hairline bg-paper p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-ink">云端联机战绩</span>
                      <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[12px] font-medium text-accent">
                        战力 {sandstormProfile?.onlineRating ?? 1000}
                      </span>
                    </div>
                    <dl className="mt-3 mb-0 grid grid-cols-3 gap-2 text-[12px]">
                      <div>
                        <dt className="text-ink-muted">场次/胜</dt>
                        <dd className="tabular-nums-mono m-0 mt-0.5 text-[14px] font-medium text-ink">
                          {sandstormProfile?.onlineMatches ?? 0}/{sandstormProfile?.onlineWins ?? 0}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-muted">K/D</dt>
                        <dd className="tabular-nums-mono m-0 mt-0.5 text-[14px] font-medium text-ink">
                          {formatKd(
                            sandstormProfile?.onlineKills ?? 0,
                            sandstormProfile?.onlineDeaths ?? 0,
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-muted">胜率/MVP</dt>
                        <dd className="tabular-nums-mono m-0 mt-0.5 text-[14px] font-medium text-ink">
                          {formatWinRate(
                            sandstormProfile?.onlineWins ?? 0,
                            sandstormProfile?.onlineMatches ?? 0,
                          )}{' '}
                          · {sandstormProfile?.onlineMvps ?? 0}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <div className="rounded-[16px] border border-hairline bg-paper p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-ink">全模式生涯总计</span>
                      <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[12px] text-ink-muted">
                        爆头 {sandstormProfile?.totalHeadshots ?? 0}
                      </span>
                    </div>
                    <dl className="mt-3 mb-0 grid grid-cols-3 gap-2 text-[12px]">
                      <div>
                        <dt className="text-ink-muted">总场/胜</dt>
                        <dd className="tabular-nums-mono m-0 mt-0.5 text-[14px] font-medium text-ink">
                          {sandstormProfile?.totalMatches ?? 0}/{sandstormProfile?.totalWins ?? 0}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-muted">总击杀</dt>
                        <dd className="tabular-nums-mono m-0 mt-0.5 text-[14px] font-medium text-ink">
                          {sandstormProfile?.totalKills ?? 0}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-muted">K/D · MVP</dt>
                        <dd className="tabular-nums-mono m-0 mt-0.5 text-[14px] font-medium text-ink">
                          {formatKd(
                            sandstormProfile?.totalKills ?? 0,
                            sandstormProfile?.totalDeaths ?? 0,
                          )}{' '}
                          · {sandstormProfile?.totalMvps ?? 0}
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>
              </section>

              {/* 12 Medals Grid */}
              <section className="account-panel-card p-5 sm:p-6">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="m-0 text-[18px] font-medium text-ink">荣誉勋章墙</h2>
                  <span className="tabular-nums-mono text-[12.5px] text-ink-muted">
                    已点亮 {earnedMedalIds.size} / {SANDSTORM_MEDALS.length}
                  </span>
                </div>

                <div className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {SANDSTORM_MEDALS.map((medal) => {
                    const unlocked = earnedMedalIds.has(medal.id);
                    const tier = medalTierMeta(medal.tier);
                    return (
                      <div
                        key={medal.id}
                        className={[
                          'rounded-[14px] border p-3 transition-colors',
                          unlocked
                            ? 'border-hairline-strong bg-paper'
                            : 'border-hairline bg-page/60 opacity-65',
                        ].join(' ')}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-ink">
                            <Award
                              className="h-4 w-4 shrink-0"
                              style={{ color: unlocked ? tier.color : 'var(--color-ink-muted)' }}
                              aria-hidden="true"
                            />
                            <span>{medal.name}</span>
                          </span>
                          <span
                            className="rounded-full border border-hairline px-2 py-0.5 text-[10.5px] font-medium"
                            style={{ color: unlocked ? tier.color : 'var(--color-ink-muted)' }}
                          >
                            {unlocked ? tier.label : '未解锁'}
                          </span>
                        </div>
                        <p className="mt-1.5 mb-0 text-[12px] leading-snug text-ink-muted">
                          {medal.description}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          </div>

            {/* Compact Cross-Site Achievements Overview */}
            <section aria-label="全站外观成就" className="account-panel-card p-5 sm:p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="m-0 flex items-center gap-2 text-[18px] font-medium text-ink">
                    <Trophy className="h-4 w-4 text-accent" aria-hidden="true" />
                    <span>全站外观成就</span>
                  </h2>
                  <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
                    纯外观收藏徽章，可收进你的私人星球展台展示（不影响任何对局数值）。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('social')}
                  className="text-[13px] font-medium text-accent hover:underline"
                >
                  好友与完整成就 →
                </button>
              </div>
              <AchievementsGrid unlocked={unlockedAchievements} compact />
            </section>
          </div>
        )}

        {/* TAB 2: Social, Friends & Achievements */}
        {activeTab === 'social' && (
          <div className="mt-5 space-y-5">
            {/* Quick Destinations Strip */}
            <section className="account-panel-card p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="m-0 text-[18px] font-medium text-ink">个人星际主页与回忆册</h2>
                  <p className="mt-1 mb-0 text-[13px] text-ink-muted">
                    管理你的 3D 私人星球、查看旅途护照印章，或把这一年的山海整理成可分享的年度回忆。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => navigate('/universe')}
                    className="pill-cta-primary min-h-[38px] px-4 text-[13px]"
                  >
                    <Globe className="h-4 w-4" aria-hidden="true" />
                    <span>进入我的星球</span>
                  </button>
                  {planetSlug && (
                    <button
                      type="button"
                      onClick={() => navigate(`/u/${encodeURIComponent(planetSlug)}`)}
                      className="pill-cta-secondary min-h-[38px] px-3.5 text-[13px]"
                    >
                      <span>访问公开页 /u/{planetSlug}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate('/passport')}
                    className="pill-cta-secondary min-h-[38px] px-3.5 text-[13px]"
                  >
                    <Stamp className="h-4 w-4" aria-hidden="true" />
                    <span>旅行护照</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/yearbook')}
                    className="pill-cta-secondary min-h-[38px] px-3.5 text-[13px]"
                  >
                    <BookOpen className="h-4 w-4" aria-hidden="true" />
                    <span>年度回忆</span>
                  </button>
                </div>
              </div>
            </section>

            {/* Friends Panel (Track B) */}
            <FriendsPanel
              currentUserId={user.id}
              onNavigateProfile={(slugOrUsername) =>
                navigate(`/u/${encodeURIComponent(slugOrUsername)}`)
              }
            />

            {/* Achievements Grid (Track B) */}
            <section aria-label="全站外观成就墙" className="account-panel-card p-5 sm:p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="m-0 flex items-center gap-2 text-[18px] font-medium text-ink">
                    <Trophy className="h-5 w-5 text-accent" aria-hidden="true" />
                    <span>全站外观成就</span>
                  </h2>
                  <p className="mt-1 mb-0 text-[13px] text-ink-muted">
                    已解锁 {unlockedAchievements.length} 枚外观成就徽章。
                  </p>
                </div>
                <button
                  type="button"
                  disabled={achievementsLoading}
                  onClick={() => void loadAccountOverviewExtras()}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${achievementsLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>刷新成就</span>
                </button>
              </div>
              <AchievementsGrid unlocked={unlockedAchievements} />
            </section>
          </div>
        )}

        {/* TAB 2: Collections & Tools */}
        {activeTab === 'collections' && (
          <div className="mt-5 space-y-5">
            {collectionsLoading && (
              <div className="flex items-center gap-2 text-[13.5px] text-ink-muted">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>正在同步个人收藏与工具数据…</span>
              </div>
            )}

            {/* 6 Arcade Mini-Games Personal Bests */}
            <section className="account-panel-card p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="m-0 text-[18px] font-medium text-ink">街机最佳纪录</h2>
                  <p className="mt-1 mb-0 text-[13px] text-ink-muted">
                    登录状态下自动合并本机与云端各款火星街机的个人最高成绩。
                  </p>
                </div>
                <a
                  href="/arcade"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate('/arcade');
                  }}
                  className="text-[13px] font-medium text-accent no-underline hover:underline"
                >
                  前往游乐竞技场 →
                </a>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {ARCADE_GAMES.map((game) => {
                  const best = arcadeBests[game.id];
                  return (
                    <a
                      key={game.id}
                      href={`/arcade?game=${encodeURIComponent(game.id)}`}
                      onClick={(e) => {
                        e.preventDefault();
                        navigate(`/arcade?game=${encodeURIComponent(game.id)}`);
                      }}
                      className="flex flex-col justify-between rounded-[16px] border border-hairline bg-paper p-4 no-underline transition-colors hover:border-hairline-strong hover:bg-surface-hover"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[14px] font-medium text-ink">{game.name}</span>
                        <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                          {game.category}
                        </span>
                      </div>
                      <div className="mt-3 flex items-baseline justify-between gap-2">
                        <span className="tabular-nums-mono text-[20px] font-medium text-ink">
                          {best ? formatArcadeScore(game.id, best.bestScore) : '尚无纪录'}
                        </span>
                        {best && (
                          <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                            用时 {formatArcadeDuration(best.durationMs)}
                          </span>
                        )}
                      </div>
                    </a>
                  );
                })}
              </div>

              {minesweeperExtras.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {minesweeperExtras.map(({ meta, best }) => (
                    <span
                      key={meta.id}
                      className="tabular-nums-mono rounded-full border border-hairline bg-paper px-3 py-1 text-[12px] text-ink-muted"
                    >
                      {meta.shortName}：{best ? formatArcadeScore(meta.id, best.bestScore) : '—'}
                    </span>
                  ))}
                </div>
              )}
            </section>

            {/* Bookmarked Journeys & Photos */}
            <div className="grid gap-5 lg:grid-cols-2">
              <section className="account-panel-card p-5 sm:p-6">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="m-0 text-[18px] font-medium text-ink">收藏的旅途</h2>
                  <span className="tabular-nums-mono text-[12px] text-ink-muted">
                    {journeyBookmarks.length} 篇
                  </span>
                </div>
                {journeyBookmarks.length === 0 ? (
                  <p className="mt-4 mb-0 text-[13.5px] text-ink-muted">
                    还没有收藏的公开旅程，前往{' '}
                    <a
                      href="/atlas"
                      onClick={(e) => {
                        e.preventDefault();
                        navigate('/atlas');
                      }}
                      className="text-accent hover:underline"
                    >
                      旅图
                    </a>{' '}
                    即可收藏喜欢的路线。
                  </p>
                ) : (
                  <ul className="mt-4 mb-0 list-none space-y-2.5 p-0">
                    {journeyBookmarks.map((b) => {
                      const info = journeyMap.get(b.targetId);
                      return (
                        <li
                          key={`${b.kind}:${b.targetId}`}
                          className="flex items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5"
                        >
                          <a
                            href={`/atlas?journey=${encodeURIComponent(b.targetId)}`}
                            onClick={(e) => {
                              e.preventDefault();
                              navigate(`/atlas?journey=${encodeURIComponent(b.targetId)}`);
                            }}
                            className="min-w-0 flex-1 no-underline"
                          >
                            <div className="truncate text-[14px] font-medium text-ink">
                              {info?.title || `旅程 ${b.targetId}`}
                            </div>
                            <div className="truncate text-[12px] text-ink-muted">
                              {info
                                ? `${info.stopCount} 处停驻${info.subtitle ? ` · ${info.subtitle}` : ''}`
                                : `收藏于 ${formatDateTime(b.createdAt)}`}
                            </div>
                          </a>
                          <button
                            type="button"
                            onClick={() => void handleToggleBookmark(b)}
                            aria-label={`取消收藏旅程 ${info?.title || b.targetId}`}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted transition-colors hover:border-hairline-strong hover:text-postmark"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="account-panel-card p-5 sm:p-6">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="m-0 text-[18px] font-medium text-ink">收藏的影像</h2>
                  <span className="tabular-nums-mono text-[12px] text-ink-muted">
                    {mediaBookmarks.length} 张
                  </span>
                </div>
                {mediaBookmarks.length === 0 ? (
                  <p className="mt-4 mb-0 text-[13.5px] text-ink-muted">
                    还没有收藏的摄影作品，可在{' '}
                    <a
                      href="/gallery"
                      onClick={(e) => {
                        e.preventDefault();
                        navigate('/gallery');
                      }}
                      className="text-accent hover:underline"
                    >
                      暗房影集
                    </a>{' '}
                    点击收藏心仪画面。
                  </p>
                ) : (
                  <ul className="mt-4 mb-0 list-none space-y-2.5 p-0">
                    {mediaBookmarks.map((b) => {
                      const media = mediaMap.get(b.targetId);
                      return (
                        <li
                          key={`${b.kind}:${b.targetId}`}
                          className="flex items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper p-2.5"
                        >
                          <a
                            href={`/gallery?photo=${encodeURIComponent(b.targetId)}`}
                            onClick={(e) => {
                              e.preventDefault();
                              navigate(`/gallery?photo=${encodeURIComponent(b.targetId)}`);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-3 no-underline"
                          >
                            {media?.thumbnail && (
                              <img
                                src={media.thumbnail}
                                alt={media.caption || media.name}
                                className="h-11 w-14 shrink-0 rounded-[8px] border border-hairline object-cover"
                                loading="lazy"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13.5px] font-medium text-ink">
                                {media?.caption || media?.name || `影像 ${b.targetId}`}
                              </div>
                              <div className="text-[11.5px] text-ink-muted">
                                收藏于 {formatDateTime(b.createdAt)}
                              </div>
                            </div>
                          </a>
                          <button
                            type="button"
                            onClick={() => void handleToggleBookmark(b)}
                            aria-label={`取消收藏影像 ${media?.caption || media?.name || b.targetId}`}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted transition-colors hover:border-hairline-strong hover:text-postmark"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>

            {/* Observatory Sky Spots & My Clipboard Drops */}
            <div className="grid gap-5 lg:grid-cols-2">
              <section className="account-panel-card p-5 sm:p-6">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="m-0 text-[18px] font-medium text-ink">观星台云端点位</h2>
                  <span className="tabular-nums-mono text-[12px] text-ink-muted">
                    {skySpots.length} / 30
                  </span>
                </div>
                {skySpots.length === 0 ? (
                  <p className="mt-4 mb-0 text-[13.5px] text-ink-muted">
                    暂无保存的观星坐标，前往{' '}
                    <a
                      href="/observatory"
                      onClick={(e) => {
                        e.preventDefault();
                        navigate('/observatory');
                      }}
                      className="text-accent hover:underline"
                    >
                      观星台
                    </a>{' '}
                    可随时保存当前星图视角。
                  </p>
                ) : (
                  <ul className="mt-4 mb-0 list-none space-y-2.5 p-0">
                    {skySpots.map((spot) => {
                      const jumpHref = `/observatory?lat=${encodeURIComponent(String(spot.lat))}&lng=${encodeURIComponent(String(spot.lng))}&place=${encodeURIComponent(spot.name)}&yaw=${encodeURIComponent(String(spot.yaw))}&pitch=${encodeURIComponent(String(spot.pitch))}&fov=${encodeURIComponent(String(spot.fov))}`;
                      return (
                        <li
                          key={spot.id}
                          className="flex items-start justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-3.5 py-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-[14px] font-medium text-ink">
                              <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                              <span className="truncate">{spot.name}</span>
                            </div>
                            <div className="tabular-nums-mono mt-1 text-[11.5px] text-ink-muted">
                              {spot.lat.toFixed(4)}°, {spot.lng.toFixed(4)}° · FOV{' '}
                              {Math.round(spot.fov)}°
                            </div>
                            {spot.note && (
                              <p className="mt-1 mb-0 text-[12px] text-ink-muted">{spot.note}</p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <a
                              href={jumpHref}
                              onClick={(e) => {
                                e.preventDefault();
                                navigate(jumpHref);
                              }}
                              className="inline-flex h-8 items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] font-medium text-ink no-underline hover:border-hairline-strong hover:bg-surface-hover"
                            >
                              <Compass className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                              <span>跳转</span>
                            </a>
                            <button
                              type="button"
                              onClick={() => void handleDeleteSkySpot(spot.id)}
                              aria-label={`删除观星点 ${spot.name}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted transition-colors hover:border-hairline-strong hover:text-postmark"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="account-panel-card p-5 sm:p-6">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="m-0 text-[18px] font-medium text-ink">我的云端闪传</h2>
                  <a
                    href="/toolkit?tool=clipboard"
                    onClick={(e) => {
                      e.preventDefault();
                      navigate('/toolkit?tool=clipboard');
                    }}
                    className="text-[12.5px] font-medium text-accent no-underline hover:underline"
                  >
                    新建闪传 →
                  </a>
                </div>
                {clipboardDrops.length === 0 ? (
                  <p className="mt-4 mb-0 text-[13.5px] text-ink-muted">
                    当前账号下没有尚未过期的跨端闪传记录。
                  </p>
                ) : (
                  <ul className="mt-4 mb-0 list-none space-y-2.5 p-0">
                    {clipboardDrops.map((drop) => {
                      const directUrl =
                        typeof window !== 'undefined'
                          ? `${window.location.origin}/toolkit?tool=clipboard&code=${drop.code}`
                          : `/toolkit?tool=clipboard&code=${drop.code}`;
                      return (
                        <li
                          key={drop.code}
                          className="rounded-[14px] border border-hairline bg-paper px-3.5 py-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <code className="tabular-nums-mono rounded-[8px] border border-hairline bg-surface px-2 py-0.5 text-[14px] font-semibold text-ink">
                                {drop.code}
                              </code>
                              {drop.burnAfterRead && (
                                <span className="cf-tone-warn rounded-full px-2 py-0.5 text-[11px]">
                                  阅后即焚
                                </span>
                              )}
                              <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                                {formatBytes(drop.byteSize)} · {drop.views}/{drop.maxViews} 次
                              </span>
                            </div>
                            <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                              过期 {formatDateTime(drop.expiresAt)}
                            </span>
                          </div>
                          <div className="mt-2.5 flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleCopyText(`code:${drop.code}`, drop.code)}
                              className="inline-flex h-7 items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[12px] text-ink hover:bg-surface-hover"
                            >
                              {copiedDropKey === `code:${drop.code}` ? (
                                <Check className="h-3 w-3 text-[var(--cf-ok-fg)]" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>复制口令</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleCopyText(`link:${drop.code}`, directUrl)}
                              className="inline-flex h-7 items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[12px] text-ink hover:bg-surface-hover"
                            >
                              {copiedDropKey === `link:${drop.code}` ? (
                                <Check className="h-3 w-3 text-[var(--cf-ok-fg)]" aria-hidden="true" />
                              ) : (
                                <ClipboardCopy className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>复制链接</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDestroyClipboard(drop.code)}
                              className="inline-flex h-7 items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[12px] text-postmark hover:bg-surface-hover"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              <span>销毁</span>
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>
          </div>
        )}

        {/* TAB 3: Security & Passkeys */}
        {activeTab === 'security' && (
          <div className="mt-5 space-y-5">
            {securityLoading && (
              <div className="flex items-center gap-2 text-[13.5px] text-ink-muted">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>正在加载通行密钥与设备会话…</span>
              </div>
            )}

            <div className="grid gap-5 lg:grid-cols-2">
              {/* Passkeys */}
              <section className="account-panel-card p-5 sm:p-6">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="m-0 text-[18px] font-medium text-ink">通行密钥（Passkey）</h2>
                    <p className="mt-1 mb-0 text-[13px] text-ink-muted">
                      绑定本机面容、指纹或安全密钥后，可在登录弹窗自动识别并一键免密登录。
                    </p>
                  </div>
                  <Fingerprint className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
                </div>

                {passkeyCaps && !passkeyCaps.supported ? (
                  <div className="cf-tone-warn mt-4 rounded-[14px] px-3.5 py-2.5 text-[13px]">
                    当前浏览器环境不支持 WebAuthn 通行密钥，请在支持的现代浏览器与 HTTPS 环境下添加。
                  </div>
                ) : (
                  <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      maxLength={32}
                      value={newPasskeyName}
                      onChange={(e) => setNewPasskeyName(e.target.value)}
                      aria-label="新通行密钥备注名称"
                      placeholder="设备备注名（可选，如 MacBook 指纹）"
                      className="min-w-0 flex-1 rounded-[12px] border border-hairline bg-page px-3.5 py-2 text-[13.5px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={addingPasskey}
                      onClick={() => void handleAddPasskey()}
                      className="pill-cta-primary min-h-[40px] shrink-0 px-4 text-[13.5px] disabled:opacity-55"
                    >
                      {addingPasskey ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <Plus className="h-4 w-4" aria-hidden="true" />
                      )}
                      <span>添加通行密钥</span>
                    </button>
                  </div>
                )}

                {passkeys.length === 0 ? (
                  <p className="mt-4 mb-0 text-[13px] text-ink-muted">尚未绑定任何通行密钥。</p>
                ) : (
                  <ul className="mt-4 mb-0 list-none space-y-2.5 p-0">
                    {passkeys.map((pk) => {
                      const isEditing = editingPasskeyId === pk.id;
                      return (
                        <li
                          key={pk.id}
                          className="rounded-[14px] border border-hairline bg-paper px-3.5 py-3"
                        >
                          {isEditing ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                maxLength={32}
                                value={editingPasskeyName}
                                onChange={(e) => setEditingPasskeyName(e.target.value)}
                                aria-label="修改通行密钥名称"
                                className="min-w-0 flex-1 rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink focus:border-accent focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => void handleSavePasskeyName(pk.id)}
                                className="rounded-full bg-cta-bg px-3 py-1 text-[12px] font-medium text-cta-text"
                              >
                                保存
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingPasskeyId(null);
                                  setEditingPasskeyName('');
                                }}
                                className="rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] text-ink-muted"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate text-[14px] font-medium text-ink">
                                    {pk.name}
                                  </span>
                                  {pk.backedUp && (
                                    <span className="cf-tone-ok rounded-full px-2 py-0.5 text-[11px]">
                                      已云同步
                                    </span>
                                  )}
                                </div>
                                <div className="tabular-nums-mono mt-1 text-[11.5px] text-ink-muted">
                                  绑定于 {formatDateTime(pk.registeredAt)}
                                  {pk.lastUsedAt
                                    ? ` · 最近使用 ${formatDateTime(pk.lastUsedAt)}`
                                    : ' · 尚未使用'}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingPasskeyId(pk.id);
                                    setEditingPasskeyName(pk.name);
                                  }}
                                  aria-label={`重命名通行密钥 ${pk.name}`}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted hover:border-hairline-strong hover:text-ink"
                                >
                                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeletePasskey(pk.id)}
                                  aria-label={`移除通行密钥 ${pk.name}`}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted hover:border-hairline-strong hover:text-postmark"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* Change Password */}
              <section className="account-panel-card p-5 sm:p-6">
                <h2 className="m-0 text-[18px] font-medium text-ink">修改登录密码</h2>
                <p className="mt-1 mb-0 text-[13px] text-ink-muted">
                  修改密码后将自动保留当前设备，并安全下线其他设备上的登录会话。
                </p>

                <form onSubmit={handleChangePassword} className="mt-4 space-y-3.5">
                  <div>
                    <label
                      htmlFor="acct-old-password"
                      className="block text-[13px] font-medium text-ink"
                    >
                      当前密码
                    </label>
                    <div className="relative mt-1.5">
                      <input
                        id="acct-old-password"
                        name="oldPassword"
                        type={showOldPw ? 'text' : 'password'}
                        autoComplete="current-password"
                        required
                        value={oldPassword}
                        onChange={(e) => setOldPassword(e.target.value)}
                        className="block w-full rounded-[12px] border border-hairline bg-page py-2.5 pr-11 pl-3.5 text-[14px] text-ink focus:border-accent focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowOldPw((prev) => !prev)}
                        aria-label={showOldPw ? '隐藏当前密码' : '显示当前密码'}
                        aria-pressed={showOldPw}
                        className="absolute inset-y-1 right-1 inline-flex w-9 items-center justify-center rounded-[9px] text-ink-muted hover:bg-surface-hover hover:text-ink"
                      >
                        {showOldPw ? (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="acct-new-password"
                      className="block text-[13px] font-medium text-ink"
                    >
                      新密码
                    </label>
                    <div className="relative mt-1.5">
                      <input
                        id="acct-new-password"
                        name="newPassword"
                        type={showNewPw ? 'text' : 'password'}
                        autoComplete="new-password"
                        required
                        minLength={8}
                        maxLength={256}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="至少 8 位字符"
                        className="block w-full rounded-[12px] border border-hairline bg-page py-2.5 pr-11 pl-3.5 text-[14px] text-ink focus:border-accent focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPw((prev) => !prev)}
                        aria-label={showNewPw ? '隐藏新密码' : '显示新密码'}
                        aria-pressed={showNewPw}
                        className="absolute inset-y-1 right-1 inline-flex w-9 items-center justify-center rounded-[9px] text-ink-muted hover:bg-surface-hover hover:text-ink"
                      >
                        {showNewPw ? (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={changingPw}
                    className="pill-cta-primary min-h-[40px]"
                  >
                    <KeyRound className="h-4 w-4" aria-hidden="true" />
                    <span>{changingPw ? '正在更新…' : '更新登录密码'}</span>
                  </button>
                </form>
              </section>
            </div>

            {/* Recovery Codes & Active Sessions */}
            <div className="grid gap-5 lg:grid-cols-2">
              <section className="account-panel-card p-5 sm:p-6">
                <h2 className="m-0 text-[18px] font-medium text-ink">账号恢复码</h2>
                <p className="mt-1 mb-0 text-[13px] text-ink-muted">
                  若遗忘密码且当前设备无通行密钥，可通过一次性恢复码重设密码。重新生成会立即作废此前未使用的旧恢复码。
                </p>

                <form
                  onSubmit={(event) => void handleRegenerateCodes(event)}
                  className="mt-4 flex flex-col gap-2 sm:flex-row"
                >
                  <input
                    type="password"
                    autoComplete="current-password"
                    required
                    maxLength={256}
                    value={regenPassword}
                    onChange={(e) => setRegenPassword(e.target.value)}
                    aria-label="当前密码确认（必填）"
                    placeholder="输入当前密码核验（必填）"
                    className="min-w-0 flex-1 rounded-[12px] border border-hairline bg-page px-3.5 py-2 text-[13.5px] text-ink placeholder:text-ink-muted/70 focus:border-accent focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={regeneratingCodes || !regenPassword.trim()}
                    className="pill-cta-secondary min-h-[40px] shrink-0 px-4 text-[13.5px] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-4 w-4 ${regeneratingCodes ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>重新生成 8 组恢复码</span>
                  </button>
                </form>

                {freshCodes && (
                  <div className="mt-4 space-y-3 rounded-[16px] border border-hairline bg-paper p-4">
                    <div className="grid grid-cols-2 gap-2">
                      {freshCodes.map((code) => (
                        <code
                          key={code}
                          className="tabular-nums-mono rounded-[10px] border border-hairline bg-surface px-2.5 py-1.5 text-center text-[12.5px] font-medium text-ink select-all"
                        >
                          {code}
                        </code>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await copyTextSafe(freshCodes.join('\n'));
                          if (ok) {
                            setCodesCopied(true);
                            window.setTimeout(() => setCodesCopied(false), 2000);
                          } else {
                            setFeedback({
                              kind: 'err',
                              text: '浏览器未授予剪贴板权限，请使用右侧「下载 .txt 备份」或手动选中复制恢复码。',
                            });
                            logClientEvent('warn', 'auth', '恢复码一键复制到剪贴板失败');
                          }
                        }}
                        className="pill-cta-secondary min-h-[36px] px-3 text-[12.5px]"
                      >
                        {codesCopied ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{codesCopied ? '已复制恢复码' : '一键复制恢复码'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadCodesTxt(user.username, freshCodes)}
                        className="pill-cta-secondary min-h-[36px] px-3 text-[12.5px]"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>下载 .txt 备份</span>
                      </button>
                    </div>
                  </div>
                )}
              </section>

              <section className="account-panel-card p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="m-0 text-[18px] font-medium text-ink">活跃登录设备</h2>
                    <p className="mt-1 mb-0 text-[13px] text-ink-muted">
                      共 {sessions.length} 个有效会话，可随时吊销异常设备。
                    </p>
                  </div>
                  {sessions.filter((s) => !s.current).length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleRevokeOtherSessions()}
                      className="rounded-full border border-hairline bg-paper px-3 py-1.5 text-[12.5px] font-medium text-postmark hover:border-hairline-strong hover:bg-surface-hover"
                    >
                      下线全部其他设备
                    </button>
                  )}
                </div>

                {sessions.length === 0 ? (
                  <p className="mt-4 mb-0 text-[13px] text-ink-muted">暂无活跃会话记录。</p>
                ) : (
                  <ul className="mt-4 mb-0 list-none space-y-2.5 p-0">
                    {sessions.map((session) => {
                      const isMobile = session.device.type === 'mobile' || session.device.type === 'tablet';
                      return (
                        <li
                          key={session.id}
                          className="flex items-start justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-3.5 py-3"
                        >
                          <div className="flex min-w-0 items-start gap-2.5">
                            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted">
                              {isMobile ? (
                                <Smartphone className="h-4 w-4" aria-hidden="true" />
                              ) : (
                                <Laptop className="h-4 w-4" aria-hidden="true" />
                              )}
                            </span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[13.5px] font-medium text-ink">
                                  {session.device.browser} · {session.device.os}
                                </span>
                                {session.current && (
                                  <span className="cf-tone-ok rounded-full px-2 py-0.5 text-[11px]">
                                    当前设备
                                  </span>
                                )}
                                <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                                  {authMethodLabel(session.authMethod)}
                                </span>
                              </div>
                              <div className="tabular-nums-mono mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-ink-muted">
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="h-3 w-3" aria-hidden="true" />
                                  {session.address}
                                </span>
                                <span>活跃 {formatDateTime(session.lastSeen)}</span>
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRevokeSession(session)}
                            className="shrink-0 rounded-full border border-hairline bg-surface px-2.5 py-1 text-[12px] text-postmark hover:border-hairline-strong hover:bg-surface-hover"
                          >
                            {session.current ? '退出' : '下线'}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
