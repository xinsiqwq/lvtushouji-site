import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Ban,
  Check,
  Copy,
  Eye,
  EyeOff,
  Gauge,
  HardDrive,
  KeyRound,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Ticket,
  Trash2,
  UserCheck,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import {
  AVATAR_PRESET_META,
  computeSandstormRank,
  type AvatarPresetId,
} from '../../../shared/sandstorm-ranks';
import type {
  AccountRole,
  AccountStatus,
  AdminUserDetailResponse,
  AdminUserSummary,
  AdminUsersListResponse,
  JourneyCommentItem,
  RegistrationInvite,
  RegistrationMode,
  RegistrationPolicy,
} from '../../../shared/types';
import type { QuotaPoolStatus, UserQuotaOverride } from '../../../shared/v70-contracts';
import { apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { useRouter } from '../../lib/router';

type UsersAdminPanelProps = {
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

type AdminCommentItem = JourneyCommentItem & {
  journeyTitle: string;
};

type AdminUsersApiResponse = AdminUsersListResponse & {
  turnstileConfigured?: boolean;
};

type AdminUserQuotaRow = {
  userId: string;
  username: string;
  displayName: string;
  role: AccountRole;
  status: AccountStatus;
  hasOverride: boolean;
  maxNetBytes: number;
  maxMonthlyUploadBytes: number;
  maxMonthlyApi: number;
  netStorageUsed: number;
  monthlyUploadUsed: number;
  monthlyApiUsed: number;
  overrideUpdatedAt: string | null;
};

type AdminUserQuotasResponse = {
  defaults: {
    maxNetBytes: number;
    maxMonthlyUploadBytes: number;
    maxMonthlyApi: number;
  };
  memberSharedPoolLimits: {
    uploadBytes: number;
    classA: number;
    classB: number;
    api: number;
  };
  ownerReservedMin: {
    uploadBytes: number;
    classA: number;
    classB: number;
    api: number;
  };
  overrides: UserQuotaOverride[];
  users: AdminUserQuotaRow[];
};

const MIB = 1024 * 1024;

function formatQuotaBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  if (bytes < MIB) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * MIB) return `${(bytes / MIB).toFixed(1)} MiB`;
  return `${(bytes / (1024 * MIB)).toFixed(2)} GiB`;
}

function calcUsagePct(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

const DEFAULT_POLICY: RegistrationPolicy = {
  mode: 'open',
  dailyCap: 50,
  powBits: 17,
  maxPerIp24h: 3,
  maxPerSubnet24h: 6,
  maxPerVisitor24h: 2,
  minFormMs: 1500,
};

function formatDateTimeShort(isoStr: string | null | undefined): string {
  if (!isoStr) return '—';
  return isoStr.slice(0, 16).replace('T', ' ');
}

function getInviteState(invite: RegistrationInvite): {
  label: string;
  toneClass: string;
  active: boolean;
} {
  if (invite.revokedAt) {
    return { label: '已吊销', toneClass: 'text-ink-muted', active: false };
  }
  if (invite.expiresAt && Date.parse(invite.expiresAt) <= Date.now()) {
    return { label: '已过期', toneClass: 'text-postmark', active: false };
  }
  if (invite.uses >= invite.maxUses) {
    return { label: '已用尽', toneClass: 'text-ink-muted', active: false };
  }
  return { label: '有效', toneClass: 'text-accent', active: true };
}

function GeometricAvatar({
  preset,
  size = 36,
}: {
  preset: AvatarPresetId;
  size?: number;
}) {
  const meta = AVATAR_PRESET_META[preset] ?? AVATAR_PRESET_META.orbit;
  const color = meta.accent;

  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-full border border-hairline bg-surface"
      style={{ width: size, height: size, color }}
    >
      <svg
        width={Math.round(size * 0.62)}
        height={Math.round(size * 0.62)}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {preset === 'mars' && (
          <>
            <circle cx="12" cy="12" r="7" />
            <path d="M7.5 10.5c2.5 1.2 6.5 1.2 9 0" />
            <circle cx="15" cy="9" r="1" fill="currentColor" />
          </>
        )}
        {preset === 'crosshair' && (
          <>
            <circle cx="12" cy="12" r="7" />
            <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
            <circle cx="12" cy="12" r="1.5" fill="currentColor" />
          </>
        )}
        {preset === 'nebula' && (
          <>
            <path d="M12 3l2.2 5.4L20 10l-5.2 2.4L13 18l-2.6-5.2L5 11l5.2-2.4z" />
            <circle cx="18" cy="5" r="1" fill="currentColor" />
          </>
        )}
        {preset === 'saturn' && (
          <>
            <circle cx="12" cy="12" r="4.5" />
            <ellipse cx="12" cy="12" rx="10" ry="3.5" transform="rotate(-24 12 12)" />
          </>
        )}
        {preset === 'falcon' && (
          <>
            <path d="M3 14l9-9 9 9-4-1-5 6-5-6z" />
          </>
        )}
        {preset === 'prism' && (
          <>
            <polygon points="12 3 21 19 3 19" />
            <line x1="12" y1="3" x2="12" y2="19" />
          </>
        )}
        {preset === 'nova' && (
          <>
            <circle cx="12" cy="12" r="3" fill="currentColor" />
            <path d="M12 2v5M12 17v5M2 12h5M17 12h5M5 5l3.5 3.5M15.5 15.5L19 19M19 5l-3.5 3.5M8.5 15.5L5 19" />
          </>
        )}
        {(preset === 'orbit' || !AVATAR_PRESET_META[preset]) && (
          <>
            <circle cx="12" cy="12" r="3.2" fill="currentColor" />
            <circle cx="12" cy="12" r="8.5" strokeDasharray="3 2.5" />
          </>
        )}
      </svg>
    </span>
  );
}

export function UsersAdminPanel({ onStatus, onError }: UsersAdminPanelProps) {
  const { user: currentUser } = useAuth();
  const { navigate } = useRouter();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Policy state
  const [policy, setPolicy] = useState<RegistrationPolicy>(DEFAULT_POLICY);
  const [turnstileConfigured, setTurnstileConfigured] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Invites state
  const [invites, setInvites] = useState<RegistrationInvite[]>([]);
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [inviteNote, setInviteNote] = useState('');
  const [inviteMaxUses, setInviteMaxUses] = useState(1);
  const [inviteExpiresDays, setInviteExpiresDays] = useState('');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [revokingCode, setRevokingCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Users list state
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | AccountRole>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | AccountStatus>('all');
  const [usersOffset, setUsersOffset] = useState(0);
  const [patchingUserId, setPatchingUserId] = useState<string | null>(null);

  // Inline action prompts (ban & reset password)
  const [banPromptUserId, setBanPromptUserId] = useState<string | null>(null);
  const [banReasonInput, setBanReasonInput] = useState('');
  const [resetPwdUserId, setResetPwdUserId] = useState<string | null>(null);
  const [resetPwdInput, setResetPwdInput] = useState('');
  const [showResetPwd, setShowResetPwd] = useState(false);
  const [submittingResetPwd, setSubmittingResetPwd] = useState(false);

  // User detail modal
  const detailDialogRef = useRef<HTMLDialogElement>(null);
  const pointerDownOutsideRef = useRef(false);
  const [detailUserId, setDetailUserId] = useState<string | null>(null);
  const [detailData, setDetailData] = useState<AdminUserDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);

  // Dual-pool quota & per-user quota overrides state
  const [quotaStatus, setQuotaStatus] = useState<QuotaPoolStatus | null>(null);
  const [userQuotasById, setUserQuotasById] = useState<Record<string, AdminUserQuotaRow>>({});
  const [quotaPoolCapBytes, setQuotaPoolCapBytes] = useState(600 * MIB);
  const [quotaPoolCapApi, setQuotaPoolCapApi] = useState(60_000);
  const [loadingQuota, setLoadingQuota] = useState(true);
  const [quotaEditUserId, setQuotaEditUserId] = useState<string | null>(null);
  const [quotaNetMibInput, setQuotaNetMibInput] = useState('50');
  const [quotaMonthlyMibInput, setQuotaMonthlyMibInput] = useState('100');
  const [quotaMonthlyApiInput, setQuotaMonthlyApiInput] = useState('5000');
  const [savingQuotaUserId, setSavingQuotaUserId] = useState<string | null>(null);

  // Comments moderation state
  const [comments, setComments] = useState<AdminCommentItem[]>([]);
  const [commentFilter, setCommentFilter] = useState<'all' | 'visible' | 'hidden'>('all');
  const [loadingComments, setLoadingComments] = useState(true);
  const [actingCommentId, setActingCommentId] = useState<string | null>(null);
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState<string | null>(null);

  const loadUsersAndGovernance = useCallback(
    async (opts?: {
      q?: string;
      role?: 'all' | AccountRole;
      status?: 'all' | AccountStatus;
      offset?: number;
      silent?: boolean;
    }) => {
      const q = opts?.q ?? appliedQuery;
      const role = opts?.role ?? roleFilter;
      const status = opts?.status ?? statusFilter;
      const offset = opts?.offset ?? usersOffset;
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const params = new URLSearchParams();
        params.set('limit', '50');
        params.set('offset', String(offset));
        if (q.trim()) params.set('q', q.trim());
        if (role !== 'all') params.set('role', role);
        if (status !== 'all') params.set('status', status);

        const res = await apiJson<AdminUsersApiResponse>(`/api/admin/users?${params.toString()}`, {
          cache: 'no-store',
        });
        setUsers(Array.isArray(res.users) ? res.users : []);
        setUsersTotal(Number(res.total ?? 0));
        if (res.policy) setPolicy(res.policy);
        setInvites(Array.isArray(res.invites) ? res.invites : []);
        setTurnstileConfigured(Boolean(res.turnstileConfigured));
      } catch (err) {
        onError(err instanceof Error ? err.message : '加载用户治理数据失败');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [appliedQuery, onError, roleFilter, statusFilter, usersOffset],
  );

  const loadComments = useCallback(
    async (nextStatus?: 'all' | 'visible' | 'hidden') => {
      const target = nextStatus ?? commentFilter;
      setLoadingComments(true);
      try {
        const params = new URLSearchParams();
        params.set('limit', '100');
        if (target !== 'all') params.set('status', target);
        const res = await apiJson<{ comments: AdminCommentItem[] }>(
          `/api/admin/comments?${params.toString()}`,
          { cache: 'no-store' },
        );
        setComments(Array.isArray(res.comments) ? res.comments : []);
      } catch (err) {
        onError(err instanceof Error ? err.message : '加载旅程留言列表失败');
      } finally {
        setLoadingComments(false);
      }
    },
    [commentFilter, onError],
  );

  const loadQuotaGovernance = useCallback(async () => {
    setLoadingQuota(true);
    try {
      const [statusRes, usersQuotaRes] = await Promise.all([
        apiJson<QuotaPoolStatus>('/api/admin/quota-status', { cache: 'no-store' }),
        apiJson<AdminUserQuotasResponse>('/api/admin/user-quotas', { cache: 'no-store' }),
      ]);
      setQuotaStatus(statusRes);
      if (usersQuotaRes?.memberSharedPoolLimits) {
        setQuotaPoolCapBytes(usersQuotaRes.memberSharedPoolLimits.uploadBytes);
        setQuotaPoolCapApi(usersQuotaRes.memberSharedPoolLimits.api);
      }
      const nextMap: Record<string, AdminUserQuotaRow> = {};
      for (const row of usersQuotaRes?.users ?? []) {
        nextMap[row.userId] = row;
      }
      setUserQuotasById(nextMap);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载双池配额状态失败');
    } finally {
      setLoadingQuota(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadUsersAndGovernance();
  }, [loadUsersAndGovernance]);

  useEffect(() => {
    void loadQuotaGovernance();
  }, [loadQuotaGovernance]);

  useEffect(() => {
    void loadComments();
  }, [loadComments]);

  // Native <dialog> sync for user detail drawer
  useEffect(() => {
    const dialog = detailDialogRef.current;
    if (!dialog) return;
    if (detailUserId) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [detailUserId]);

  const openUserDetail = useCallback(async (userId: string) => {
    setDetailUserId(userId);
    setDetailData(null);
    setDetailError('');
    setLoadingDetail(true);
    try {
      const detail = await apiJson<AdminUserDetailResponse>(
        `/api/admin/users/${encodeURIComponent(userId)}`,
        { cache: 'no-store' },
      );
      setDetailData(detail);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : '加载账号详情失败');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const closeUserDetail = useCallback(() => {
    if (detailDialogRef.current) {
      detailDialogRef.current.returnValue = '';
    }
    setDetailUserId(null);
    setDetailData(null);
    setDetailError('');
  }, []);

  const handleSavePolicy = async (event: FormEvent) => {
    event.preventDefault();
    onError('');
    setSavingPolicy(true);
    try {
      const payload: RegistrationPolicy = {
        mode: policy.mode,
        dailyCap: Math.max(0, Math.min(10_000, Math.round(Number(policy.dailyCap) || 0))),
        powBits: Math.max(14, Math.min(21, Math.round(Number(policy.powBits) || 17))),
        maxPerIp24h: Math.max(1, Math.min(100, Math.round(Number(policy.maxPerIp24h) || 3))),
        maxPerSubnet24h: Math.max(1, Math.min(200, Math.round(Number(policy.maxPerSubnet24h) || 6))),
        maxPerVisitor24h: Math.max(
          1,
          Math.min(100, Math.round(Number(policy.maxPerVisitor24h) || 2)),
        ),
        minFormMs: Math.max(0, Math.min(30_000, Math.round(Number(policy.minFormMs) || 1500))),
      };
      const res = await apiJson<{ policy: RegistrationPolicy }>('/api/admin/users/policy', {
        method: 'PATCH',
        json: payload,
      });
      setPolicy(res.policy);
      onStatus('注册与防批量注册策略已保存。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存注册策略失败');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleCreateInvite = async (event: FormEvent) => {
    event.preventDefault();
    onError('');
    setCreatingInvite(true);
    try {
      const expiresDaysNum =
        inviteExpiresDays.trim() === '' ? null : Number(inviteExpiresDays.trim());
      const res = await apiJson<{ invite: RegistrationInvite }>('/api/admin/users/invites', {
        method: 'POST',
        json: {
          ...(inviteCodeInput.trim() ? { code: inviteCodeInput.trim().toUpperCase() } : {}),
          note: inviteNote.trim(),
          maxUses: Math.max(1, Math.min(1000, Math.round(Number(inviteMaxUses) || 1))),
          expiresInDays: expiresDaysNum,
        },
      });
      setInvites((prev) => [res.invite, ...prev]);
      setInviteCodeInput('');
      setInviteNote('');
      setInviteMaxUses(1);
      setInviteExpiresDays('');
      onStatus(`已生成邀请码 ${res.invite.code}。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '创建邀请码失败');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleCopyInvite = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => {
        setCopiedCode((prev) => (prev === code ? null : prev));
      }, 2000);
      onStatus(`已复制邀请码 ${code}。`);
    } catch {
      onError('无法写入剪贴板，请手动复制邀请码。');
    }
  };

  const handleRevokeInvite = async (code: string) => {
    onError('');
    setRevokingCode(code);
    try {
      await apiJson<{ ok: boolean }>(`/api/admin/users/invites/${encodeURIComponent(code)}`, {
        method: 'DELETE',
      });
      const nowIso = new Date().toISOString();
      setInvites((prev) =>
        prev.map((item) => (item.code === code ? { ...item, revokedAt: nowIso } : item)),
      );
      onStatus(`已吊销邀请码 ${code}。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '吊销邀请码失败');
    } finally {
      setRevokingCode(null);
    }
  };

  const handleSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    const nextQ = searchInput.trim();
    setUsersOffset(0);
    setAppliedQuery(nextQ);
    void loadUsersAndGovernance({ q: nextQ, offset: 0, silent: true });
  };

  const handleToggleRole = async (target: AdminUserSummary) => {
    const nextRole: AccountRole = target.role === 'admin' ? 'user' : 'admin';
    onError('');
    setPatchingUserId(target.id);
    try {
      const res = await apiJson<{ user: AdminUserSummary }>(
        `/api/admin/users/${encodeURIComponent(target.id)}`,
        {
          method: 'PATCH',
          json: { role: nextRole },
        },
      );
      setUsers((prev) => prev.map((u) => (u.id === target.id ? res.user : u)));
      onStatus(
        nextRole === 'admin'
          ? `已将「${target.displayName}」设为管理员。`
          : `已将「${target.displayName}」调整为普通玩家。`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '变更账号角色失败');
    } finally {
      setPatchingUserId(null);
    }
  };

  const handleConfirmBan = async (target: AdminUserSummary) => {
    onError('');
    setPatchingUserId(target.id);
    try {
      const res = await apiJson<{ user: AdminUserSummary }>(
        `/api/admin/users/${encodeURIComponent(target.id)}`,
        {
          method: 'PATCH',
          json: { status: 'banned', banReason: banReasonInput.trim() },
        },
      );
      setUsers((prev) => prev.map((u) => (u.id === target.id ? res.user : u)));
      setBanPromptUserId(null);
      setBanReasonInput('');
      onStatus(`已封禁账号「${target.displayName}」并下线其全部会话。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '封禁账号失败');
    } finally {
      setPatchingUserId(null);
    }
  };

  const handleUnban = async (target: AdminUserSummary) => {
    onError('');
    setPatchingUserId(target.id);
    try {
      const res = await apiJson<{ user: AdminUserSummary }>(
        `/api/admin/users/${encodeURIComponent(target.id)}`,
        {
          method: 'PATCH',
          json: { status: 'active', banReason: '' },
        },
      );
      setUsers((prev) => prev.map((u) => (u.id === target.id ? res.user : u)));
      onStatus(`已解封账号「${target.displayName}」。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '解封账号失败');
    } finally {
      setPatchingUserId(null);
    }
  };

  const handleResetPasswordSubmit = async (target: AdminUserSummary) => {
    if (resetPwdInput.length < 8 || resetPwdInput.length > 256) {
      onError('重置密码长度需为 8～256 个字符。');
      return;
    }
    onError('');
    setSubmittingResetPwd(true);
    try {
      await apiJson<{ ok: boolean }>(
        `/api/admin/users/${encodeURIComponent(target.id)}/reset-password`,
        {
          method: 'POST',
          json: { newPassword: resetPwdInput },
        },
      );
      setResetPwdUserId(null);
      setResetPwdInput('');
      setShowResetPwd(false);
      await loadUsersAndGovernance({ silent: true });
      onStatus(`已为「${target.displayName}」重置密码并清除其全部登录会话。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '重置密码失败');
    } finally {
      setSubmittingResetPwd(false);
    }
  };

  const handleRevokeUserSession = async (userId: string, sessionId: string) => {
    onError('');
    setRevokingSessionId(sessionId);
    try {
      await apiJson<{ ok: boolean }>(
        `/api/admin/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}`,
        { method: 'DELETE' },
      );
      await openUserDetail(userId);
      await loadUsersAndGovernance({ silent: true });
      onStatus('已下线该设备会话。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '下线会话失败');
    } finally {
      setRevokingSessionId(null);
    }
  };

  const handleRevokeAllUserSessions = async (userId: string) => {
    onError('');
    setRevokingSessionId('ALL');
    try {
      const res = await apiJson<{ ok: boolean; revoked: number }>(
        `/api/admin/users/${encodeURIComponent(userId)}/sessions`,
        { method: 'DELETE' },
      );
      await openUserDetail(userId);
      await loadUsersAndGovernance({ silent: true });
      onStatus(`已下线该账号的其他全部会话（共 ${res.revoked ?? 0} 个）。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '批量下线失败');
    } finally {
      setRevokingSessionId(null);
    }
  };

  const openQuotaEditor = (target: AdminUserSummary) => {
    setBanPromptUserId(null);
    setResetPwdUserId(null);
    if (quotaEditUserId === target.id) {
      setQuotaEditUserId(null);
      return;
    }
    const existing = userQuotasById[target.id];
    setQuotaEditUserId(target.id);
    setQuotaNetMibInput(String(Math.round(((existing?.maxNetBytes ?? 50 * MIB) / MIB) * 10) / 10));
    setQuotaMonthlyMibInput(
      String(Math.round(((existing?.maxMonthlyUploadBytes ?? 100 * MIB) / MIB) * 10) / 10),
    );
    setQuotaMonthlyApiInput(String(existing?.maxMonthlyApi ?? 5000));
  };

  const handleSaveUserQuota = async (target: AdminUserSummary, reset = false) => {
    onError('');
    setSavingQuotaUserId(target.id);
    try {
      if (reset) {
        await apiJson(`/api/admin/user-quotas/${encodeURIComponent(target.id)}`, {
          method: 'PUT',
          json: { reset: true },
        });
        setQuotaEditUserId(null);
        await loadQuotaGovernance();
        onStatus(`已将「${target.displayName}」的个人配额恢复为默认值。`);
        return;
      }

      const maxNetBytes = Math.max(
        0,
        Math.min(quotaPoolCapBytes, Math.round((Number(quotaNetMibInput) || 0) * MIB)),
      );
      const maxMonthlyUploadBytes = Math.max(
        0,
        Math.min(quotaPoolCapBytes, Math.round((Number(quotaMonthlyMibInput) || 0) * MIB)),
      );
      const maxMonthlyApi = Math.max(
        0,
        Math.min(quotaPoolCapApi, Math.trunc(Number(quotaMonthlyApiInput) || 0)),
      );

      await apiJson(`/api/admin/user-quotas/${encodeURIComponent(target.id)}`, {
        method: 'PUT',
        json: {
          maxNetBytes,
          maxMonthlyUploadBytes,
          maxMonthlyApi,
        },
      });
      setQuotaEditUserId(null);
      await loadQuotaGovernance();
      onStatus(
        `已更新「${target.displayName}」的配额覆盖（净存储 ${formatQuotaBytes(maxNetBytes)} · 月上传 ${formatQuotaBytes(maxMonthlyUploadBytes)} · 月 API ${maxMonthlyApi} 次）。`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新成员配额覆盖失败');
    } finally {
      setSavingQuotaUserId(null);
    }
  };

  const handleToggleCommentStatus = async (comment: AdminCommentItem) => {
    const nextStatus: 'visible' | 'hidden' =
      comment.status === 'visible' ? 'hidden' : 'visible';
    onError('');
    setActingCommentId(comment.id);
    try {
      await apiJson<{ ok: boolean }>(`/api/admin/comments/${encodeURIComponent(comment.id)}`, {
        method: 'PATCH',
        json: { status: nextStatus },
      });
      setComments((prev) =>
        prev
          .map((item) => (item.id === comment.id ? { ...item, status: nextStatus } : item))
          .filter((item) => commentFilter === 'all' || item.status === commentFilter),
      );
      onStatus(nextStatus === 'hidden' ? '已隐藏该条旅程留言。' : '已恢复展示该条旅程留言。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新留言状态失败');
    } finally {
      setActingCommentId(null);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    onError('');
    setActingCommentId(commentId);
    try {
      await apiJson<{ ok: boolean }>(`/api/admin/comments/${encodeURIComponent(commentId)}`, {
        method: 'DELETE',
      });
      setComments((prev) => prev.filter((item) => item.id !== commentId));
      setConfirmDeleteCommentId(null);
      onStatus('已永久删除该条旅程留言。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '删除留言失败');
    } finally {
      setActingCommentId(null);
    }
  };

  const modeOptions: ReadonlyArray<{
    id: RegistrationMode;
    label: string;
    desc: string;
  }> = [
    { id: 'open', label: '开放注册', desc: '受每日限额、PoW 算力与 IP 频控保护' },
    { id: 'invite_only', label: '仅邀请码', desc: '须填写有效邀请码方能注册' },
    { id: 'closed', label: '关闭注册', desc: '暂停全部新账号注册入口' },
  ];

  return (
    <div className="space-y-8">
      {/* 0. Dual-Pool Quota Overview (V5.3) */}
      <section aria-label="双池云端配额总览" className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 flex items-center gap-2 text-[18px] font-medium text-ink">
              <HardDrive className="h-5 w-5 text-accent" aria-hidden="true" />
              <span>双池配额隔离总览</span>
            </h2>
            <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
              全局免费层硬上限拆分为「站主保底池」与「普通成员共享池」，单成员满额绝不锁死站主上传与管理；可在下方账号列表中覆盖单个成员限额。
            </p>
          </div>
          <button
            type="button"
            disabled={loadingQuota}
            onClick={() => void loadQuotaGovernance()}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw
              className={['h-3.5 w-3.5', loadingQuota ? 'animate-spin' : ''].join(' ')}
              aria-hidden="true"
            />
            <span>刷新配额</span>
          </button>
        </div>

        {loadingQuota && !quotaStatus ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">正在读取双池配额实时状态……</p>
        ) : quotaStatus ? (
          <div className="mt-4 grid gap-3.5 lg:grid-cols-3">
            {/* Global Hard Cap */}
            <div className="rounded-[16px] border border-hairline bg-paper p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13.5px] font-medium text-ink">全站硬上限（Global）</span>
                <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                  总容量池
                </span>
              </div>
              <div className="mt-3 space-y-2.5 text-[12px]">
                {[
                  {
                    label: '总上传存储',
                    used: formatQuotaBytes(quotaStatus.global.uploadBytesUsed),
                    limit: formatQuotaBytes(quotaStatus.global.uploadBytesLimit),
                    pct: calcUsagePct(
                      quotaStatus.global.uploadBytesUsed,
                      quotaStatus.global.uploadBytesLimit,
                    ),
                  },
                  {
                    label: 'R2 Class A',
                    used: quotaStatus.global.classAUsed.toLocaleString('zh-CN'),
                    limit: quotaStatus.global.classALimit.toLocaleString('zh-CN'),
                    pct: calcUsagePct(quotaStatus.global.classAUsed, quotaStatus.global.classALimit),
                  },
                  {
                    label: 'R2 Class B',
                    used: quotaStatus.global.classBUsed.toLocaleString('zh-CN'),
                    limit: quotaStatus.global.classBLimit.toLocaleString('zh-CN'),
                    pct: calcUsagePct(quotaStatus.global.classBUsed, quotaStatus.global.classBLimit),
                  },
                  {
                    label: '月度 API 请求',
                    used: quotaStatus.global.apiUsed.toLocaleString('zh-CN'),
                    limit: quotaStatus.global.apiLimit.toLocaleString('zh-CN'),
                    pct: calcUsagePct(quotaStatus.global.apiUsed, quotaStatus.global.apiLimit),
                  },
                ].map((metric) => (
                  <div key={metric.label}>
                    <div className="flex justify-between gap-2">
                      <span className="text-ink-muted">{metric.label}</span>
                      <span className="tabular-nums-mono text-ink">
                        {metric.used} / {metric.limit} ({metric.pct}%)
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface">
                      <div
                        className={`h-full rounded-full ${
                          metric.pct >= 85 ? 'bg-postmark' : 'bg-accent'
                        }`}
                        style={{ width: `${metric.pct}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Owner Reserved Pool */}
            <div className="rounded-[16px] border border-hairline bg-paper p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13.5px] font-medium text-ink">站主保底池（Reserved）</span>
                <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
                  永不被挤占
                </span>
              </div>
              <dl className="mt-3 mb-0 grid grid-cols-2 gap-2.5 text-[12px]">
                <div className="rounded-[12px] border border-hairline bg-surface p-2.5">
                  <dt className="text-ink-muted">保底存储</dt>
                  <dd className="tabular-nums-mono m-0 mt-1 text-[14px] font-semibold text-ink">
                    {formatQuotaBytes(quotaStatus.ownerReservedMin.uploadBytes)}
                  </dd>
                </div>
                <div className="rounded-[12px] border border-hairline bg-surface p-2.5">
                  <dt className="text-ink-muted">保底 Class A</dt>
                  <dd className="tabular-nums-mono m-0 mt-1 text-[14px] font-semibold text-ink">
                    {quotaStatus.ownerReservedMin.classA.toLocaleString('zh-CN')}
                  </dd>
                </div>
                <div className="rounded-[12px] border border-hairline bg-surface p-2.5">
                  <dt className="text-ink-muted">保底 Class B</dt>
                  <dd className="tabular-nums-mono m-0 mt-1 text-[14px] font-semibold text-ink">
                    {quotaStatus.ownerReservedMin.classB.toLocaleString('zh-CN')}
                  </dd>
                </div>
                <div className="rounded-[12px] border border-hairline bg-surface p-2.5">
                  <dt className="text-ink-muted">保底月 API</dt>
                  <dd className="tabular-nums-mono m-0 mt-1 text-[14px] font-semibold text-ink">
                    {quotaStatus.ownerReservedMin.api.toLocaleString('zh-CN')}
                  </dd>
                </div>
              </dl>
            </div>

            {/* Member Shared Pool */}
            <div className="rounded-[16px] border border-hairline bg-paper p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13.5px] font-medium text-ink">普通成员共享池（Shared）</span>
                <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                  独立封顶
                </span>
              </div>
              <div className="mt-3 space-y-2.5 text-[12px]">
                {[
                  {
                    label: '成员共享上传',
                    used: formatQuotaBytes(quotaStatus.memberSharedPool.uploadBytesUsed),
                    limit: formatQuotaBytes(quotaStatus.memberSharedPool.uploadBytesLimit),
                    pct: calcUsagePct(
                      quotaStatus.memberSharedPool.uploadBytesUsed,
                      quotaStatus.memberSharedPool.uploadBytesLimit,
                    ),
                  },
                  {
                    label: '成员 Class A',
                    used: quotaStatus.memberSharedPool.classAUsed.toLocaleString('zh-CN'),
                    limit: quotaStatus.memberSharedPool.classALimit.toLocaleString('zh-CN'),
                    pct: calcUsagePct(
                      quotaStatus.memberSharedPool.classAUsed,
                      quotaStatus.memberSharedPool.classALimit,
                    ),
                  },
                  {
                    label: '成员 Class B',
                    used: quotaStatus.memberSharedPool.classBUsed.toLocaleString('zh-CN'),
                    limit: quotaStatus.memberSharedPool.classBLimit.toLocaleString('zh-CN'),
                    pct: calcUsagePct(
                      quotaStatus.memberSharedPool.classBUsed,
                      quotaStatus.memberSharedPool.classBLimit,
                    ),
                  },
                  {
                    label: '成员月度 API',
                    used: quotaStatus.memberSharedPool.apiUsed.toLocaleString('zh-CN'),
                    limit: quotaStatus.memberSharedPool.apiLimit.toLocaleString('zh-CN'),
                    pct: calcUsagePct(
                      quotaStatus.memberSharedPool.apiUsed,
                      quotaStatus.memberSharedPool.apiLimit,
                    ),
                  },
                ].map((metric) => (
                  <div key={metric.label}>
                    <div className="flex justify-between gap-2">
                      <span className="text-ink-muted">{metric.label}</span>
                      <span className="tabular-nums-mono text-ink">
                        {metric.used} / {metric.limit} ({metric.pct}%)
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface">
                      <div
                        className={`h-full rounded-full ${
                          metric.pct >= 85 ? 'bg-postmark' : 'bg-accent'
                        }`}
                        style={{ width: `${metric.pct}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* 1. Anti-Abuse Registration Policy */}
      <section aria-label="防批量注册策略" className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 flex items-center gap-2 text-[18px] font-medium text-ink">
              <ShieldCheck className="h-5 w-5 text-accent" aria-hidden="true" />
              <span>防批量注册与反垃圾策略</span>
            </h2>
            <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
              控制全站新用户注册开放模式、每日上限、SHA-256 工作量证明难度及多维度频率熔断阈值。
            </p>
          </div>
          <span
            className={[
              'inline-flex items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 py-1 text-[12px]',
              turnstileConfigured ? 'text-accent' : 'text-ink-muted',
            ].join(' ')}
          >
            <Shield className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {turnstileConfigured
                ? 'Cloudflare Turnstile 已启用'
                : 'Turnstile 未配置（由 PoW + 蜜罐 + 多级限流防护）'}
            </span>
          </span>
        </div>

        <form onSubmit={(e) => void handleSavePolicy(e)} className="mt-5 space-y-5">
          {/* Registration Mode Selector */}
          <div>
            <div className="mb-2 text-[12.5px] font-medium text-ink-muted">注册开放模式</div>
            <div className="grid gap-2.5 sm:grid-cols-3">
              {modeOptions.map((opt) => {
                const active = policy.mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPolicy((prev) => ({ ...prev, mode: opt.id }))}
                    aria-pressed={active}
                    className={[
                      'rounded-[14px] border p-3.5 text-left transition-colors',
                      active
                        ? 'border-accent bg-paper ring-1 ring-accent/40'
                        : 'border-hairline bg-paper/70 hover:bg-paper',
                    ].join(' ')}
                  >
                    <div className="flex items-center justify-between gap-2 text-[13.5px] font-medium text-ink">
                      <span>{opt.label}</span>
                      {active && <Check className="h-4 w-4 text-accent" aria-hidden="true" />}
                    </div>
                    <div className="mt-1 text-[11.5px] text-ink-muted">{opt.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block rounded-[14px] border border-hairline bg-paper p-3 text-[12px] text-ink-muted">
              <span>每日注册上限（0–10000）</span>
              <input
                type="number"
                min={0}
                max={10000}
                value={policy.dailyCap}
                onChange={(e) =>
                  setPolicy((prev) => ({ ...prev, dailyCap: Number(e.target.value) }))
                }
                className="tabular-nums-mono mt-1.5 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[14px] text-ink focus:border-accent focus:outline-none"
              />
            </label>

            <label className="block rounded-[14px] border border-hairline bg-paper p-3 text-[12px] text-ink-muted">
              <span>PoW 算力难度位（14–21，高峰自动 +2）</span>
              <input
                type="number"
                min={14}
                max={21}
                value={policy.powBits}
                onChange={(e) =>
                  setPolicy((prev) => ({ ...prev, powBits: Number(e.target.value) }))
                }
                className="tabular-nums-mono mt-1.5 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[14px] text-ink focus:border-accent focus:outline-none"
              />
            </label>

            <label className="block rounded-[14px] border border-hairline bg-paper p-3 text-[12px] text-ink-muted">
              <span>最短填表耗时（毫秒，0–30000）</span>
              <input
                type="number"
                min={0}
                max={30000}
                step={100}
                value={policy.minFormMs}
                onChange={(e) =>
                  setPolicy((prev) => ({ ...prev, minFormMs: Number(e.target.value) }))
                }
                className="tabular-nums-mono mt-1.5 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[14px] text-ink focus:border-accent focus:outline-none"
              />
            </label>

            <label className="block rounded-[14px] border border-hairline bg-paper p-3 text-[12px] text-ink-muted">
              <span>单 IP 24h 注册上限（1–100）</span>
              <input
                type="number"
                min={1}
                max={100}
                value={policy.maxPerIp24h}
                onChange={(e) =>
                  setPolicy((prev) => ({ ...prev, maxPerIp24h: Number(e.target.value) }))
                }
                className="tabular-nums-mono mt-1.5 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[14px] text-ink focus:border-accent focus:outline-none"
              />
            </label>

            <label className="block rounded-[14px] border border-hairline bg-paper p-3 text-[12px] text-ink-muted">
              <span>同网段 (/24·/48) 24h 上限（1–200）</span>
              <input
                type="number"
                min={1}
                max={200}
                value={policy.maxPerSubnet24h}
                onChange={(e) =>
                  setPolicy((prev) => ({ ...prev, maxPerSubnet24h: Number(e.target.value) }))
                }
                className="tabular-nums-mono mt-1.5 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[14px] text-ink focus:border-accent focus:outline-none"
              />
            </label>

            <label className="block rounded-[14px] border border-hairline bg-paper p-3 text-[12px] text-ink-muted">
              <span>同访客指纹 24h 上限（1–100）</span>
              <input
                type="number"
                min={1}
                max={100}
                value={policy.maxPerVisitor24h}
                onChange={(e) =>
                  setPolicy((prev) => ({ ...prev, maxPerVisitor24h: Number(e.target.value) }))
                }
                className="tabular-nums-mono mt-1.5 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[14px] text-ink focus:border-accent focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[12px] text-ink-muted">
              启用 Turnstile 需在 Cloudflare Secrets 配置{' '}
              <code className="rounded bg-paper px-1.5 py-0.5 text-[11px] text-ink">
                TURNSTILE_SITE_KEY
              </code>{' '}
              与{' '}
              <code className="rounded bg-paper px-1.5 py-0.5 text-[11px] text-ink">
                TURNSTILE_SECRET
              </code>
              。
            </span>
            <button
              type="submit"
              disabled={savingPolicy}
              className="pill-cta-primary disabled:opacity-50"
            >
              {savingPolicy ? '正在保存…' : '保存防刷策略'}
            </button>
          </div>
        </form>
      </section>

      {/* 2. Invites Management */}
      <section aria-label="邀请码管理" className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="m-0 flex items-center gap-2 text-[18px] font-medium text-ink">
              <Ticket className="h-5 w-5 text-accent" aria-hidden="true" />
              <span>注册邀请码管理 ({invites.length})</span>
            </h2>
            <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
              在「仅邀请码」模式或公开名额已满时，受邀用户仍可凭有效邀请码完成注册。
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleCreateInvite(e)}
          className="mt-4 grid gap-2.5 rounded-[16px] border border-hairline bg-paper p-4 sm:grid-cols-2 lg:grid-cols-5"
        >
          <label className="text-[12px] text-ink-muted">
            备注说明
            <input
              type="text"
              maxLength={120}
              value={inviteNote}
              onChange={(e) => setInviteNote(e.target.value)}
              placeholder="例如：好友内测 / 战队成员"
              className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="text-[12px] text-ink-muted">
            可用次数（1–1000）
            <input
              type="number"
              min={1}
              max={1000}
              value={inviteMaxUses}
              onChange={(e) => setInviteMaxUses(Number(e.target.value))}
              className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="text-[12px] text-ink-muted">
            有效天数（留空永久）
            <input
              type="number"
              min={1}
              max={3650}
              value={inviteExpiresDays}
              onChange={(e) => setInviteExpiresDays(e.target.value)}
              placeholder="永久"
              className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <label className="text-[12px] text-ink-muted">
            自定义码（可选 6–24 位）
            <input
              type="text"
              maxLength={24}
              value={inviteCodeInput}
              onChange={(e) => setInviteCodeInput(e.target.value.toUpperCase())}
              placeholder="留空自动生成"
              className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink focus:border-accent focus:outline-none"
            />
          </label>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={creatingInvite}
              className="inline-flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{creatingInvite ? '生成中…' : '生成邀请码'}</span>
            </button>
          </div>
        </form>

        {invites.length === 0 ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">尚未生成任何注册邀请码。</p>
        ) : (
          <div className="mt-4 max-h-[360px] space-y-2.5 overflow-y-auto pr-1">
            {invites.map((inv) => {
              const state = getInviteState(inv);
              const pct =
                inv.maxUses > 0 ? Math.min(100, Math.round((inv.uses / inv.maxUses) * 100)) : 0;
              return (
                <div
                  key={inv.code}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="tabular-nums-mono rounded bg-surface px-2 py-0.5 text-[13.5px] font-semibold text-ink">
                        {inv.code}
                      </code>
                      <span
                        className={[
                          'rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] font-medium',
                          state.toneClass,
                        ].join(' ')}
                      >
                        {state.label}
                      </span>
                      {inv.note && (
                        <span className="truncate text-[12.5px] text-ink-muted">{inv.note}</span>
                      )}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11.5px] text-ink-muted">
                      <span className="tabular-nums-mono inline-flex items-center gap-2">
                        <span>
                          已用 {inv.uses} / {inv.maxUses}
                        </span>
                        <span className="inline-block h-1.5 w-16 overflow-hidden rounded-full bg-surface">
                          <span
                            className="block h-full rounded-full bg-accent"
                            style={{ width: `${pct}%` }}
                          />
                        </span>
                      </span>
                      <span>创建人 {inv.createdBy || '—'}</span>
                      <span className="tabular-nums-mono">
                        {inv.expiresAt ? `有效期至 ${formatDateTimeShort(inv.expiresAt)}` : '永久有效'}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyInvite(inv.code)}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
                    >
                      {copiedCode === inv.code ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>复制</span>
                        </>
                      )}
                    </button>
                    {state.active && (
                      <button
                        type="button"
                        disabled={revokingCode === inv.code}
                        onClick={() => void handleRevokeInvite(inv.code)}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{revokingCode === inv.code ? '吊销中…' : '吊销'}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. User Accounts List */}
      <section aria-label="账号治理列表" className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 flex items-center gap-2 text-[18px] font-medium text-ink">
              <Users className="h-5 w-5 text-accent" aria-hidden="true" />
              <span>账号治理与安全审计 ({usersTotal})</span>
            </h2>
            <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
              支持按用户名/游戏代号检索，管理管理员授权、封禁/解封、协助重置密码与下线异常设备会话。
            </p>
          </div>
          <button
            type="button"
            disabled={loading || refreshing}
            onClick={() => void loadUsersAndGovernance({ silent: true })}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw
              className={['h-3.5 w-3.5', loading || refreshing ? 'animate-spin' : ''].join(' ')}
              aria-hidden="true"
            />
            <span>刷新列表</span>
          </button>
        </div>

        {/* Search & Filters */}
        <form
          onSubmit={handleSearchSubmit}
          className="mt-4 flex flex-wrap items-center gap-2.5 border-b border-hairline pb-4"
        >
          <div className="relative min-w-[200px] flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索账号名或游戏代号…"
              className="min-h-[36px] w-full rounded-full border border-hairline bg-paper pr-3 pl-8 text-[13px] text-ink focus:border-accent focus:outline-none"
            />
          </div>
          <select
            aria-label="按角色筛选"
            value={roleFilter}
            onChange={(e) => {
              const next = e.target.value as 'all' | AccountRole;
              setRoleFilter(next);
              setUsersOffset(0);
              void loadUsersAndGovernance({ role: next, offset: 0, silent: true });
            }}
            className="min-h-[36px] rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink"
          >
            <option value="all">全部角色</option>
            <option value="admin">管理员</option>
            <option value="user">普通玩家</option>
          </select>
          <select
            aria-label="按状态筛选"
            value={statusFilter}
            onChange={(e) => {
              const next = e.target.value as 'all' | AccountStatus;
              setStatusFilter(next);
              setUsersOffset(0);
              void loadUsersAndGovernance({ status: next, offset: 0, silent: true });
            }}
            className="min-h-[36px] rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink"
          >
            <option value="all">全部状态</option>
            <option value="active">正常</option>
            <option value="banned">已封禁</option>
          </select>
          <button
            type="submit"
            disabled={loading || refreshing}
            className="min-h-[36px] rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text disabled:opacity-50"
          >
            查询
          </button>
        </form>

        {loading ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">正在加载账号列表……</p>
        ) : users.length === 0 ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">当前筛选条件下暂无匹配账号。</p>
        ) : (
          <div className="mt-4 space-y-3">
            {users.map((item) => {
              const isSelf = Boolean(currentUser && currentUser.id === item.id);
              const rank = computeSandstormRank(item.totalXp);
              const isBusy = patchingUserId === item.id;
              const showingBanBox = banPromptUserId === item.id;
              const showingResetBox = resetPwdUserId === item.id;
              const showingQuotaBox = quotaEditUserId === item.id;
              const userQuota = userQuotasById[item.id];

              return (
                <article
                  key={item.id}
                  className="rounded-[16px] border border-hairline bg-paper p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <GeometricAvatar preset={item.avatarPreset} size={40} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-[15px] font-medium text-ink">
                            {item.displayName}
                          </span>
                          <span className="tabular-nums-mono text-[12.5px] text-ink-muted">
                            @{item.username}
                          </span>
                          <span
                            className={[
                              'rounded-full px-2 py-0.5 text-[11px] font-medium',
                              item.role === 'admin'
                                ? 'bg-accent/15 text-accent'
                                : 'bg-surface text-ink-muted',
                            ].join(' ')}
                          >
                            {item.role === 'admin' ? '管理员' : '玩家'}
                          </span>
                          <span
                            className={[
                              'rounded-full px-2 py-0.5 text-[11px] font-medium',
                              item.status === 'banned'
                                ? 'bg-postmark/15 text-postmark'
                                : 'bg-surface text-ink-muted',
                            ].join(' ')}
                          >
                            {item.status === 'banned' ? '已封禁' : '正常'}
                          </span>
                          {isSelf && (
                            <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-accent">
                              当前账号
                            </span>
                          )}
                        </div>

                        <div className="tabular-nums-mono mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-muted">
                          <span>Passkey {item.passkeyCount}</span>
                          <span>活跃会话 {item.sessionCount}</span>
                          <span>
                            沙暴战力 <strong className="font-medium text-ink">{item.onlineRating}</strong>
                          </span>
                          <span style={{ color: rank.rank.color }}>
                            {rank.rank.name} ({item.totalXp} XP)
                          </span>
                          {item.registeredIp && <span>注册 IP {item.registeredIp}</span>}
                          {item.inviteCodeUsed && <span>邀请码 {item.inviteCodeUsed}</span>}
                          <span>
                            最近登录 {formatDateTimeShort(item.lastLoginAt)}
                          </span>
                        </div>

                        {userQuota && (
                          <div className="tabular-nums-mono mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-muted">
                            <span>
                              净存储 {formatQuotaBytes(userQuota.netStorageUsed)} /{' '}
                              {formatQuotaBytes(userQuota.maxNetBytes)}
                            </span>
                            <span>
                              月上传 {formatQuotaBytes(userQuota.monthlyUploadUsed)} /{' '}
                              {formatQuotaBytes(userQuota.maxMonthlyUploadBytes)}
                            </span>
                            <span>
                              月 API {userQuota.monthlyApiUsed} / {userQuota.maxMonthlyApi}
                            </span>
                            {userQuota.hasOverride && (
                              <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10.5px] font-medium text-accent">
                                已自定义配额
                              </span>
                            )}
                          </div>
                        )}

                        {item.status === 'banned' && item.banReason && (
                          <div className="mt-1.5 text-[12px] text-postmark">
                            封禁原因：{item.banReason}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void openUserDetail(item.id)}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
                      >
                        <UserCog className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>会话与详情</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleRole(item)}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
                      >
                        {item.role === 'admin' ? (
                          <>
                            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>降为玩家</span>
                          </>
                        ) : (
                          <>
                            <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                            <span>设为管理员</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => openQuotaEditor(item)}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
                      >
                        <Gauge className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                        <span>配额上限</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setBanPromptUserId(null);
                          setQuotaEditUserId(null);
                          setResetPwdUserId((prev) => (prev === item.id ? null : item.id));
                          setResetPwdInput('');
                          setShowResetPwd(false);
                        }}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
                      >
                        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>重置密码</span>
                      </button>

                      {item.status === 'banned' ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleUnban(item)}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-accent hover:bg-surface-hover disabled:opacity-50"
                        >
                          <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>解封</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy || isSelf}
                          title={isSelf ? '不能封禁当前登录的管理员账号' : undefined}
                          onClick={() => {
                            setResetPwdUserId(null);
                            setBanPromptUserId((prev) => (prev === item.id ? null : item.id));
                            setBanReasonInput('');
                          }}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>封禁</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Inline Ban Reason Box */}
                  {showingBanBox && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[12px] border border-hairline bg-surface p-3">
                      <input
                        type="text"
                        maxLength={200}
                        value={banReasonInput}
                        onChange={(e) => setBanReasonInput(e.target.value)}
                        placeholder="输入封禁原因（可选，将立即强制下线全部会话）"
                        className="min-w-[200px] flex-1 rounded-[8px] border border-hairline bg-page px-3 py-1.5 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleConfirmBan(item)}
                        className="min-h-[32px] rounded-full bg-postmark px-3.5 text-[12px] font-medium text-white disabled:opacity-50"
                      >
                        {isBusy ? '处理中…' : '确认封禁'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setBanPromptUserId(null);
                          setBanReasonInput('');
                        }}
                        className="min-h-[32px] rounded-full bg-page px-3 text-[12px] text-ink-muted"
                      >
                        取消
                      </button>
                    </div>
                  )}

                  {/* Inline Quota Override Form */}
                  {showingQuotaBox && (
                    <div className="mt-3 space-y-3 rounded-[12px] border border-accent/35 bg-surface p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                        <span className="font-medium text-ink">
                          单成员配额覆盖 · {item.displayName} (@{item.username})
                        </span>
                        <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                          上限不可超过普通成员共享池（{Math.round(quotaPoolCapBytes / MIB)} MiB /{' '}
                          {quotaPoolCapApi.toLocaleString('zh-CN')} API）
                        </span>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <label className="block text-[11.5px] text-ink-muted">
                          <span>个人净存储上限（MiB）</span>
                          <input
                            type="number"
                            min={0}
                            max={Math.round(quotaPoolCapBytes / MIB)}
                            step={1}
                            value={quotaNetMibInput}
                            onChange={(e) => setQuotaNetMibInput(e.target.value)}
                            className="tabular-nums-mono mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                          />
                        </label>
                        <label className="block text-[11.5px] text-ink-muted">
                          <span>个人月上传流量上限（MiB）</span>
                          <input
                            type="number"
                            min={0}
                            max={Math.round(quotaPoolCapBytes / MIB)}
                            step={1}
                            value={quotaMonthlyMibInput}
                            onChange={(e) => setQuotaMonthlyMibInput(e.target.value)}
                            className="tabular-nums-mono mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                          />
                        </label>
                        <label className="block text-[11.5px] text-ink-muted">
                          <span>个人月 API 请求上限</span>
                          <input
                            type="number"
                            min={0}
                            max={quotaPoolCapApi}
                            step={100}
                            value={quotaMonthlyApiInput}
                            onChange={(e) => setQuotaMonthlyApiInput(e.target.value)}
                            className="tabular-nums-mono mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                          />
                        </label>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={savingQuotaUserId === item.id}
                          onClick={() => void handleSaveUserQuota(item, true)}
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted hover:text-ink disabled:opacity-50"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          <span>恢复默认</span>
                        </button>
                        <button
                          type="button"
                          disabled={savingQuotaUserId === item.id}
                          onClick={() => setQuotaEditUserId(null)}
                          className="min-h-[30px] rounded-full bg-page px-3 text-[12px] text-ink-muted"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={savingQuotaUserId === item.id}
                          onClick={() => void handleSaveUserQuota(item, false)}
                          className="min-h-[30px] rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text disabled:opacity-50"
                        >
                          {savingQuotaUserId === item.id ? '保存中…' : '保存配额覆盖'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Inline Reset Password Box */}
                  {showingResetBox && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[12px] border border-hairline bg-surface p-3">
                      <div className="relative min-w-[200px] flex-1">
                        <input
                          type={showResetPwd ? 'text' : 'password'}
                          value={resetPwdInput}
                          onChange={(e) => setResetPwdInput(e.target.value)}
                          placeholder="输入临时新密码（8～256 位，重置后需重新登录）"
                          autoComplete="new-password"
                          className="w-full rounded-[8px] border border-hairline bg-page py-1.5 pr-9 pl-3 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowResetPwd((prev) => !prev)}
                          aria-label={showResetPwd ? '隐藏密码' : '显示密码'}
                          className="absolute top-1/2 right-2 -translate-y-1/2 p-1 text-ink-muted hover:text-ink"
                        >
                          {showResetPwd ? (
                            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={submittingResetPwd}
                        onClick={() => void handleResetPasswordSubmit(item)}
                        className="min-h-[32px] rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text disabled:opacity-50"
                      >
                        {submittingResetPwd ? '重置中…' : '确认重置密码'}
                      </button>
                      <button
                        type="button"
                        disabled={submittingResetPwd}
                        onClick={() => {
                          setResetPwdUserId(null);
                          setResetPwdInput('');
                        }}
                        className="min-h-[32px] rounded-full bg-page px-3 text-[12px] text-ink-muted"
                      >
                        取消
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {usersTotal > 50 && (
          <div className="mt-4 flex items-center justify-between gap-2 text-[12.5px] text-ink-muted">
            <span className="tabular-nums-mono">
              当前显示 {usersOffset + 1}–{Math.min(usersTotal, usersOffset + users.length)} / 共{' '}
              {usersTotal} 名用户
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={usersOffset === 0 || refreshing}
                onClick={() => {
                  const next = Math.max(0, usersOffset - 50);
                  setUsersOffset(next);
                  void loadUsersAndGovernance({ offset: next, silent: true });
                }}
                className="min-h-[32px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink disabled:opacity-40"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={usersOffset + 50 >= usersTotal || refreshing}
                onClick={() => {
                  const next = usersOffset + 50;
                  setUsersOffset(next);
                  void loadUsersAndGovernance({ offset: next, silent: true });
                }}
                className="min-h-[32px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 4. Journey Comments Moderation */}
      <section aria-label="旅程足迹留言审核" className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="m-0 flex items-center gap-2 text-[18px] font-medium text-ink">
              <MessageSquare className="h-5 w-5 text-accent" aria-hidden="true" />
              <span>旅程足迹留言审核 ({comments.length})</span>
            </h2>
            <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
              巡检公开旅程下的读者留言，支持一键隐藏、恢复展示或永久删除。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'visible', label: '展示中' },
                { id: 'hidden', label: '已隐藏' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setCommentFilter(tab.id);
                  void loadComments(tab.id);
                }}
                className={[
                  'min-h-[32px] rounded-full px-3 text-[12px] transition-colors',
                  commentFilter === tab.id
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'border border-hairline bg-paper text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                {tab.label}
              </button>
            ))}
            <button
              type="button"
              disabled={loadingComments}
              onClick={() => void loadComments()}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <RefreshCw
                className={['h-3.5 w-3.5', loadingComments ? 'animate-spin' : ''].join(' ')}
                aria-hidden="true"
              />
              <span>刷新</span>
            </button>
          </div>
        </div>

        {loadingComments ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">正在加载旅程留言……</p>
        ) : comments.length === 0 ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">当前筛选条件下暂无旅程足迹留言。</p>
        ) : (
          <div className="mt-4 max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
            {comments.map((comment) => {
              const isBusy = actingCommentId === comment.id;
              const confirmingDelete = confirmDeleteCommentId === comment.id;
              return (
                <div
                  key={comment.id}
                  className="rounded-[14px] border border-hairline bg-paper p-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <GeometricAvatar preset={comment.avatarPreset} size={32} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                          <span className="font-medium text-ink">{comment.displayName}</span>
                          <span className="tabular-nums-mono text-ink-muted">
                            @{comment.username}
                          </span>
                          <span
                            className={[
                              'rounded-full px-2 py-0.5 text-[11px]',
                              comment.status === 'hidden'
                                ? 'bg-postmark/15 text-postmark'
                                : 'bg-surface text-accent',
                            ].join(' ')}
                          >
                            {comment.status === 'hidden' ? '已隐藏' : '展示中'}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              navigate(`/atlas?journey=${encodeURIComponent(comment.journeyId)}`)
                            }
                            className="text-accent underline-offset-2 hover:underline"
                          >
                            《{comment.journeyTitle}》
                          </button>
                          <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                            {formatDateTimeShort(comment.createdAt)}
                          </span>
                        </div>
                        <p className="mt-1.5 mb-0 break-words text-[13.5px] text-ink">
                          {comment.content}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleCommentStatus(comment)}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
                      >
                        {comment.status === 'visible' ? (
                          <>
                            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>隐藏</span>
                          </>
                        ) : (
                          <>
                            <Eye className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                            <span>恢复展示</span>
                          </>
                        )}
                      </button>

                      {confirmingDelete ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteComment(comment.id)}
                            className="min-h-[30px] rounded-full bg-postmark px-3 text-[12px] font-medium text-white disabled:opacity-50"
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteCommentId(null)}
                            className="min-h-[30px] rounded-full bg-surface px-3 text-[12px] text-ink-muted"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteCommentId(comment.id)}
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>删除</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Native <dialog closedby="any"> User Detail & Sessions Drawer */}
      <dialog
        ref={detailDialogRef}
        closedby="any"
        aria-labelledby="admin-user-detail-title"
        onClose={closeUserDetail}
        onPointerDown={(e) => {
          pointerDownOutsideRef.current = e.target === detailDialogRef.current;
        }}
        onPointerUp={(e) => {
          if (pointerDownOutsideRef.current && e.target === detailDialogRef.current) {
            detailDialogRef.current?.close();
          }
          pointerDownOutsideRef.current = false;
        }}
        className="m-auto max-h-[86dvh] w-[min(94vw,720px)] overflow-hidden rounded-[22px] border border-hairline bg-page p-0 text-ink shadow-[0_24px_80px_rgba(0,0,0,0.28)]"
      >
        <div className="flex items-center justify-between gap-3 border-b border-hairline bg-surface px-5 py-4">
          <div className="min-w-0">
            <h3
              id="admin-user-detail-title"
              className="m-0 flex items-center gap-2 text-[16px] font-medium text-ink"
            >
              <UserCog className="h-4 w-4 text-accent" aria-hidden="true" />
              <span>账号详情、通行密钥与会话治理</span>
            </h3>
            {detailData && (
              <p className="tabular-nums-mono mt-0.5 mb-0 truncate text-[12px] text-ink-muted">
                {detailData.user.displayName} (@{detailData.user.username}) · {detailData.user.id}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={closeUserDetail}
            aria-label="关闭账号详情弹窗"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-page text-ink-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[calc(86dvh-74px)] space-y-5 overflow-y-auto p-5">
          {loadingDetail && (
            <p className="m-0 text-[13px] text-ink-muted">正在加载账号详细信息……</p>
          )}
          {detailError && (
            <p className="m-0 rounded-[12px] bg-surface p-3 text-[13px] text-postmark">
              {detailError}
            </p>
          )}
          {detailData && (
            <>
              {/* Sandstorm Summary */}
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="rounded-[14px] border border-hairline bg-surface p-3">
                  <div className="text-[11.5px] text-ink-muted">军衔与总经验</div>
                  <div className="mt-1 text-[14px] font-medium text-ink">
                    {computeSandstormRank(detailData.sandstormProfile?.totalXp ?? detailData.user.totalXp).rank.name}
                  </div>
                  <div className="tabular-nums-mono text-[11.5px] text-ink-muted">
                    {detailData.sandstormProfile?.totalXp ?? detailData.user.totalXp} XP
                  </div>
                </div>
                <div className="rounded-[14px] border border-hairline bg-surface p-3">
                  <div className="text-[11.5px] text-ink-muted">联机战力分</div>
                  <div className="tabular-nums-mono mt-1 text-[16px] font-semibold text-accent">
                    {detailData.sandstormProfile?.onlineRating ?? detailData.user.onlineRating}
                  </div>
                  <div className="tabular-nums-mono text-[11.5px] text-ink-muted">
                    联机 {detailData.sandstormProfile?.onlineMatches ?? 0} 局 ·{' '}
                    {detailData.sandstormProfile?.onlineWins ?? 0} 胜
                  </div>
                </div>
                <div className="rounded-[14px] border border-hairline bg-surface p-3">
                  <div className="text-[11.5px] text-ink-muted">已绑定通行密钥</div>
                  <div className="tabular-nums-mono mt-1 text-[16px] font-medium text-ink">
                    {detailData.passkeys.length} 个
                  </div>
                </div>
                <div className="rounded-[14px] border border-hairline bg-surface p-3">
                  <div className="text-[11.5px] text-ink-muted">当前活跃会话</div>
                  <div className="tabular-nums-mono mt-1 text-[16px] font-medium text-ink">
                    {detailData.sessions.length} 个
                  </div>
                </div>
              </div>

              {/* Passkeys */}
              <div>
                <h4 className="m-0 mb-2 text-[13.5px] font-medium text-ink">
                  通行密钥列表 ({detailData.passkeys.length})
                </h4>
                {detailData.passkeys.length === 0 ? (
                  <p className="m-0 text-[12.5px] text-ink-muted">该账号尚未绑定任何 Passkey。</p>
                ) : (
                  <div className="space-y-2">
                    {detailData.passkeys.map((pk) => (
                      <div
                        key={pk.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-hairline bg-surface px-3.5 py-2.5 text-[12.5px]"
                      >
                        <div>
                          <div className="font-medium text-ink">{pk.name}</div>
                          <div className="tabular-nums-mono text-[11.5px] text-ink-muted">
                            {pk.deviceType} {pk.backedUp ? '· 云同步' : ''} · 注册于{' '}
                            {formatDateTimeShort(pk.registeredAt)} · 最近使用{' '}
                            {formatDateTimeShort(pk.lastUsedAt)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Sessions */}
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h4 className="m-0 text-[13.5px] font-medium text-ink">
                    活跃登录会话 ({detailData.sessions.length})
                  </h4>
                  {detailData.sessions.some((s) => !s.current) && (
                    <button
                      type="button"
                      disabled={revokingSessionId !== null}
                      onClick={() => void handleRevokeAllUserSessions(detailData.user.id)}
                      className="min-h-[28px] rounded-full border border-hairline bg-surface px-3 text-[11.5px] text-postmark hover:bg-surface-hover disabled:opacity-50"
                    >
                      {revokingSessionId === 'ALL' ? '处理中…' : '全部下线'}
                    </button>
                  )}
                </div>
                {detailData.sessions.length === 0 ? (
                  <p className="m-0 text-[12.5px] text-ink-muted">当前无活跃登录会话。</p>
                ) : (
                  <div className="space-y-2">
                    {detailData.sessions.map((sess) => (
                      <div
                        key={sess.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-hairline bg-surface px-3.5 py-2.5 text-[12.5px]"
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-2 text-ink">
                            <span>
                              {sess.device.browser} · {sess.device.os}
                            </span>
                            <span className="rounded-full bg-paper px-2 py-0.5 text-[11px] text-ink-muted">
                              {sess.authMethod}
                            </span>
                            {sess.current && (
                              <span className="text-[11.5px] font-medium text-accent">当前会话</span>
                            )}
                          </div>
                          <div className="tabular-nums-mono mt-0.5 text-[11.5px] text-ink-muted">
                            IP {sess.address} · 最近活跃 {formatDateTimeShort(sess.lastSeen)} · 过期{' '}
                            {formatDateTimeShort(sess.expiresAt)}
                          </div>
                        </div>
                        {!sess.current && (
                          <button
                            type="button"
                            disabled={revokingSessionId === sess.id}
                            onClick={() => void handleRevokeUserSession(detailData.user.id, sess.id)}
                            className="min-h-[30px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:opacity-50"
                          >
                            {revokingSessionId === sess.id ? '下线中…' : '下线'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </dialog>
    </div>
  );
}
