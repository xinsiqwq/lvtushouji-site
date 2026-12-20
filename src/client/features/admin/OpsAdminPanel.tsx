import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Copy,
  Database,
  Download,
  KeyRound,
  LogOut,
  RotateCcw,
  Search,
  ShieldBan,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserSearch,
  X,
} from 'lucide-react';
import type {
  AdminClipboardSummary,
  AdminMaintenanceCleanupResult,
  SecurityEvent,
  SecurityPolicy,
  SecuritySnapshot,
  TrashItem,
  UsageLimitsSummary,
  VisitorDetail,
} from '../../../shared/types';
import { apiJson, notifyAuthChange } from '../../lib/api';

type OpsAdminPanelProps = {
  mode: 'usage' | 'security';
  trash: TrashItem[];
  onRefresh: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

type PurgeResult = {
  ok: boolean;
  purged?: number;
  nextBefore?: number;
  skippedKeys?: string[];
  deletedR2Keys?: number | string[];
};

const EVENTS_PAGE_SIZE = 50;

function formatTrashKind(kind: TrashItem['kind']): string {
  if (kind === 'journey') return '旅程';
  if (kind === 'media') return '影像';
  return '密匣文件';
}

function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function formatEventKindLabel(kind: SecurityEvent['kind']): string {
  if (kind === 'auth') return '认证';
  if (kind === 'blocked') return '拦截';
  if (kind === 'policy') return '策略';
  if (kind === 'visit') return '访问';
  return '请求';
}

export function OpsAdminPanel({
  mode,
  trash,
  onRefresh,
  onStatus,
  onError,
}: OpsAdminPanelProps) {
  const [usage, setUsage] = useState<UsageLimitsSummary | null>(null);
  const [security, setSecurity] = useState<SecuritySnapshot | null>(null);

  // Usage: maintenance cleanup + clipboard governance
  const [cleaning, setCleaning] = useState(false);
  const [cleanupResult, setCleanupResult] = useState<AdminMaintenanceCleanupResult | null>(null);
  const [clipboards, setClipboards] = useState<AdminClipboardSummary[]>([]);
  const [loadingClipboards, setLoadingClipboards] = useState(false);
  const [destroyingCode, setDestroyingCode] = useState<string | null>(null);

  // Trash 2-step purge confirmation state
  const [confirmPurgeKey, setConfirmPurgeKey] = useState<string | null>(null);
  const [confirmPurgeAll, setConfirmPurgeAll] = useState(false);
  const [purging, setPurging] = useState(false);

  // Security: password change
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  // Security: policy form
  const [recordingEnabled, setRecordingEnabled] = useState(true);
  const [retentionDays, setRetentionDays] = useState<SecurityPolicy['retentionDays']>(30);
  const [requestsPerMinute, setRequestsPerMinute] = useState(180);
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Security: manual IP block form
  const [blockIp, setBlockIp] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const [submittingBlock, setSubmittingBlock] = useState(false);
  const [revokingOthers, setRevokingOthers] = useState(false);

  // Security: audit log filters & pagination
  const [eventTypeFilter, setEventTypeFilter] = useState<string>('all');
  const [eventSearchInput, setEventSearchInput] = useState('');
  const [eventSearchApplied, setEventSearchApplied] = useState('');
  const [eventsList, setEventsList] = useState<SecurityEvent[]>([]);
  const [eventsTotal, setEventsTotal] = useState(0);
  const [loadingEvents, setLoadingEvents] = useState(false);

  // Security: visitor forensics native dialog
  const forensicsDialogRef = useRef<HTMLDialogElement>(null);
  const pointerDownOutsideRef = useRef(false);
  const [forensicsVisitorId, setForensicsVisitorId] = useState<string | null>(null);
  const [forensicsDetail, setForensicsDetail] = useState<VisitorDetail | null>(null);
  const [loadingForensics, setLoadingForensics] = useState(false);
  const [forensicsError, setForensicsError] = useState('');

  const loadUsage = useCallback(async () => {
    try {
      const snap = await apiJson<UsageLimitsSummary>('/api/admin/usage');
      setUsage(snap);
    } catch {
      /* Auth boundary handles 401 */
    }
  }, []);

  const loadClipboards = useCallback(async () => {
    setLoadingClipboards(true);
    try {
      const res = await apiJson<{ items: AdminClipboardSummary[] }>('/api/admin/clipboard');
      setClipboards(res.items ?? []);
    } catch {
      /* Auth boundary handles 401 */
    } finally {
      setLoadingClipboards(false);
    }
  }, []);

  const loadSecurity = useCallback(
    async (opts?: {
      type?: string;
      q?: string;
      offset?: number;
      append?: boolean;
    }) => {
      const targetType = opts?.type ?? eventTypeFilter;
      const targetQuery = opts?.q ?? eventSearchApplied;
      const offset = opts?.offset ?? 0;
      const append = opts?.append ?? false;

      const params = new URLSearchParams();
      params.set('limit', String(EVENTS_PAGE_SIZE));
      params.set('offset', String(offset));
      if (targetType && targetType !== 'all') params.set('type', targetType);
      if (targetQuery.trim()) params.set('q', targetQuery.trim());

      setLoadingEvents(true);
      try {
        const snap = await apiJson<SecuritySnapshot>(`/api/security?${params.toString()}`);
        setSecurity(snap);
        setRecordingEnabled(snap.policy.recordingEnabled);
        setRetentionDays(snap.policy.retentionDays);
        setRequestsPerMinute(snap.policy.requestsPerMinute);
        setEventsTotal(snap.eventsTotal ?? snap.events.length);
        setEventsList((prev) => {
          if (!append) return snap.events;
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...snap.events.filter((item) => !seen.has(item.id))];
        });
      } catch {
        /* Auth boundary handles 401 */
      } finally {
        setLoadingEvents(false);
      }
    },
    [eventTypeFilter, eventSearchApplied],
  );

  useEffect(() => {
    if (mode === 'usage') {
      void Promise.all([loadUsage(), loadClipboards()]);
    } else {
      void loadSecurity({ offset: 0, append: false });
    }
  }, [mode, trash.length, loadUsage, loadClipboards, loadSecurity]);

  // Open/close visitor forensics native <dialog>
  useEffect(() => {
    const dialog = forensicsDialogRef.current;
    if (!dialog) return;
    if (forensicsVisitorId) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [forensicsVisitorId]);

  const openVisitorForensics = useCallback(async (visitorId: string) => {
    setForensicsVisitorId(visitorId);
    setForensicsDetail(null);
    setForensicsError('');
    setLoadingForensics(true);
    try {
      const detail = await apiJson<VisitorDetail>(
        `/api/security/visitor?id=${encodeURIComponent(visitorId)}`,
      );
      setForensicsDetail(detail);
    } catch (err) {
      setForensicsError(err instanceof Error ? err.message : '无法加载访客取证详情');
    } finally {
      setLoadingForensics(false);
    }
  }, []);

  const closeVisitorForensics = useCallback(() => {
    setForensicsVisitorId(null);
    setForensicsDetail(null);
    setForensicsError('');
  }, []);

  const counterValue = (key: string) => usage?.counters.find((c) => c.key === key)?.value ?? 0;

  const runMaintenanceCleanup = async () => {
    setCleaning(true);
    onError('');
    try {
      const res = await apiJson<AdminMaintenanceCleanupResult>('/api/admin/maintenance/cleanup', {
        method: 'POST',
      });
      setCleanupResult(res);
      await Promise.all([loadUsage(), loadClipboards(), onRefresh()]);
      onStatus(
        `运维清理完成：清理 ${res.expiredTickets} 张过期票据、${res.abandonedUploads} 个废弃分片上传（释放 ${res.orphanR2Objects} 个 R2 对象）与 ${res.expiredClipboards} 条过期剪贴板。`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '一键清理失败');
    } finally {
      setCleaning(false);
    }
  };

  const destroyClipboard = async (code: string) => {
    setDestroyingCode(code);
    onError('');
    try {
      await apiJson(`/api/admin/clipboard/${encodeURIComponent(code)}`, { method: 'DELETE' });
      setClipboards((prev) => prev.filter((item) => item.code !== code));
      onStatus(`已紧急销毁剪贴板口令 ${code}。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '销毁剪贴板失败');
    } finally {
      setDestroyingCode(null);
    }
  };

  const copyCliCommand = async () => {
    try {
      await navigator.clipboard.writeText('node scripts/backup-cloudflare.mjs --remote');
      onStatus('已复制本地全量备份命令。');
    } catch {
      onError('无法访问剪贴板，请手动复制命令。');
    }
  };

  const restoreTrash = async (key: string) => {
    onError('');
    try {
      await apiJson('/api/admin/restore', { method: 'POST', json: { key } });
      setConfirmPurgeKey(null);
      await onRefresh();
      onStatus('已从回收站恢复。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '恢复失败');
    }
  };

  const purgeTrash = async (payload: { key: string } | { all: true }) => {
    setPurging(true);
    onError('');
    let purgedCount = 0;
    let deletedCount = 0;
    const skipped: string[] = [];
    try {
      let before: number | undefined;
      do {
        const res: PurgeResult = await apiJson<PurgeResult>('/api/admin/trash/purge', {
          method: 'POST',
          json: { ...payload, before },
        });
        purgedCount += res.purged ?? 1;
        deletedCount += Array.isArray(res.deletedR2Keys) ? res.deletedR2Keys.length : res.deletedR2Keys ?? 0;
        skipped.push(...(res.skippedKeys ?? []));
        before = res.nextBefore;
      } while (before);
      setConfirmPurgeKey(null);
      setConfirmPurgeAll(false);
      await Promise.all([onRefresh(), loadUsage()]);
      onStatus(`已销毁 ${purgedCount} 项记录，清理 ${deletedCount} 个 R2 对象。`);
      if (skipped.length) onError(`保留了 ${skipped.length} 项异常记录，需修复后再处理（${skipped.join('、')}）。`);
    } catch (err) {
      await Promise.allSettled([onRefresh(), loadUsage()]);
      onError(`已确认销毁 ${purgedCount} 项，后续处理失败。 ${err instanceof Error ? err.message : '请刷新后重试'}`);
    } finally {
      setPurging(false);
    }
  };

  const revokeSession = async (id: string) => {
    onError('');
    try {
      await apiJson('/api/security/sessions', { method: 'DELETE', json: { id } });
      await loadSecurity({ offset: 0, append: false });
      onStatus('已注销指定会话。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '注销会话失败');
    }
  };

  const revokeAllOtherSessions = async () => {
    setRevokingOthers(true);
    onError('');
    try {
      const res = await apiJson<{ ok: boolean; revoked?: number }>(
        '/api/security/sessions?scope=others',
        { method: 'DELETE' },
      );
      await loadSecurity({ offset: 0, append: false });
      onStatus(`已下线全部其他会话（共注销 ${res.revoked ?? 0} 个）。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '批量下线失败');
    } finally {
      setRevokingOthers(false);
    }
  };

  const handlePasswordSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!oldPassword) {
      onError('请输入当前管理口令。');
      return;
    }
    if (newPassword.length < 8) {
      onError('新口令长度需不少于 8 个字符。');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      onError('两次输入的新口令不一致。');
      return;
    }
    setSavingPassword(true);
    onError('');
    try {
      await apiJson('/api/security/auth', {
        method: 'POST',
        json: {
          action: 'password',
          oldPassword,
          newPassword,
        },
      });
      setOldPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      notifyAuthChange('password');
      await loadSecurity({ offset: 0, append: false });
      onStatus('管理口令已更新，其余旧会话已自动失效。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '修改管理口令失败');
    } finally {
      setSavingPassword(false);
    }
  };

  const handlePolicySubmit = async (event: FormEvent) => {
    event.preventDefault();
    const rpm = Math.round(Number(requestsPerMinute));
    if (!Number.isInteger(rpm) || rpm < 10 || rpm > 600) {
      onError('每分钟请求上限需为 10～600 之间的整数。');
      return;
    }
    setSavingPolicy(true);
    onError('');
    try {
      const updated = await apiJson<SecurityPolicy>('/api/security', {
        method: 'PATCH',
        json: {
          recordingEnabled,
          retentionDays,
          requestsPerMinute: rpm,
        },
      });
      setSecurity((prev) => (prev ? { ...prev, policy: updated } : prev));
      onStatus('安全策略已保存。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新安全策略失败');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleBlockRule = async (
    type: 'ip' | 'visitor',
    value: string,
    reason: string,
  ) => {
    const trimmed = value.trim();
    if (!trimmed) {
      onError('请输入要封禁的目标地址或访客标识。');
      return;
    }
    setSubmittingBlock(true);
    onError('');
    try {
      await apiJson('/api/security/block', {
        method: 'POST',
        json: {
          action: 'block',
          type,
          value: trimmed,
          reason: reason.trim() || '整理台手动限制',
        },
      });
      if (type === 'ip') {
        setBlockIp('');
        setBlockReason('');
      }
      await loadSecurity({ offset: 0, append: false });
      if (forensicsVisitorId) {
        void openVisitorForensics(forensicsVisitorId);
      }
      onStatus(`已添加封禁规则（${type === 'ip' ? trimmed : trimmed.slice(0, 12)}）。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '添加封禁规则失败');
    } finally {
      setSubmittingBlock(false);
    }
  };

  const handleUnblock = async (type: 'ip' | 'visitor', value: string) => {
    onError('');
    try {
      await apiJson('/api/security/block', {
        method: 'DELETE',
        json: { type, value },
      });
      await loadSecurity({ offset: 0, append: false });
      if (forensicsVisitorId) {
        void openVisitorForensics(forensicsVisitorId);
      }
      onStatus('已解除该封禁规则。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '解除封禁失败');
    }
  };

  const handleAuditSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    const nextQ = eventSearchInput.trim();
    setEventSearchApplied(nextQ);
    void loadSecurity({ type: eventTypeFilter, q: nextQ, offset: 0, append: false });
  };

  const handleEventTypeChange = (nextType: string) => {
    setEventTypeFilter(nextType);
    void loadSecurity({ type: nextType, q: eventSearchApplied, offset: 0, append: false });
  };

  if (mode === 'usage') {
    const month = usage?.month ?? new Date().toISOString().slice(0, 7);
    const uploadBytesUsed = counterValue('r2-upload-bytes:lifetime');
    const uploadBytesCap = usage?.limits.uploadBytes ?? 2 * 1024 * 1024 * 1024;
    const apiUsed = counterValue(`api-requests:${month}`);
    const apiCap = usage?.limits.apiRequests ?? 200_000;
    const classAUsed = counterValue(`r2-class-a:${month}`);
    const classACap = usage?.limits.classA ?? 10_000;
    const classBUsed = counterValue(`r2-class-b:${month}`);
    const classBCap = usage?.limits.classB ?? 100_000;

    const items = [
      {
        label: '累计上传容量（终身上限）',
        usedLabel: `${(uploadBytesUsed / (1024 * 1024)).toFixed(2)} MiB`,
        capLabel: `${Math.round(uploadBytesCap / (1024 * 1024)).toLocaleString('en-US')} MiB (2 GiB)`,
        pct: uploadBytesCap > 0 ? Math.min(100, (uploadBytesUsed / uploadBytesCap) * 100) : 0,
      },
      {
        label: '本月 API 请求次数',
        usedLabel: apiUsed.toLocaleString('en-US'),
        capLabel: apiCap.toLocaleString('en-US'),
        pct: apiCap > 0 ? Math.min(100, (apiUsed / apiCap) * 100) : 0,
      },
      {
        label: '本月 R2 写入/列表（A 类）',
        usedLabel: classAUsed.toLocaleString('en-US'),
        capLabel: classACap.toLocaleString('en-US'),
        pct: classACap > 0 ? Math.min(100, (classAUsed / classACap) * 100) : 0,
      },
      {
        label: '本月 R2 读取（B 类）',
        usedLabel: classBUsed.toLocaleString('en-US'),
        capLabel: classBCap.toLocaleString('en-US'),
        pct: classBCap > 0 ? Math.min(100, (classBUsed / classBCap) * 100) : 0,
      },
    ];

    return (
      <div className="space-y-8">
        <section className="rounded-[20px] bg-surface p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-[18px] font-medium text-ink">云端硬预算熔断与全量备份</h2>
              <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
                免费档超 12 个 R2 对象时请使用轻量 SQL 导出或本地 CLI 脚本备份（零子请求限制）。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a href="/api/admin/backup?mode=sql" download className="pill-cta-secondary">
                <Database className="h-4 w-4" aria-hidden="true" />
                <span>仅导出数据库 (SQL)</span>
              </a>
              <a href="/api/admin/backup" download className="pill-cta-primary">
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>导出内联备份 (ZIP)</span>
              </a>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-4 py-2.5 text-[12px] text-ink-muted">
            <div className="min-w-0">
              <span className="font-medium text-ink">本地 CLI 全量冷备/恢复：</span>
              <code className="tabular-nums-mono ml-1.5 rounded bg-surface px-1.5 py-0.5 text-[11.5px] text-ink">
                node scripts/backup-cloudflare.mjs --remote
              </code>
            </div>
            <button
              type="button"
              onClick={() => void copyCliCommand()}
              className="inline-flex min-h-[28px] items-center gap-1 rounded-full bg-surface px-3 text-[11.5px] text-ink hover:bg-surface-hover"
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
              <span>复制命令</span>
            </button>
          </div>

          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {items.map((item) => {
              const warning = item.pct >= 80;
              return (
                <div
                  key={item.label}
                  className="rounded-[16px] border border-hairline bg-paper p-4"
                >
                  <div className="flex items-center justify-between gap-2 text-[12.5px] text-ink-muted">
                    <span>{item.label}</span>
                    <span
                      className={[
                        'tabular-nums-mono shrink-0 text-[11.5px] font-medium',
                        warning ? 'text-postmark' : 'text-ink-muted',
                      ].join(' ')}
                    >
                      {item.pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="tabular-nums-mono mt-1.5 text-[20px] font-medium text-ink">
                    {item.usedLabel}
                  </div>
                  <div
                    role="progressbar"
                    aria-label={item.label}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(item.pct)}
                    className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-surface"
                  >
                    <div
                      className={[
                        'h-full rounded-full transition-[width] duration-300',
                        warning ? 'bg-postmark' : 'bg-accent',
                      ].join(' ')}
                      style={{ width: `${Math.max(item.pct > 0 ? 2 : 0, item.pct)}%` }}
                    />
                  </div>
                  <div className="tabular-nums-mono mt-1.5 text-[11.5px] text-ink-muted">
                    熔断上限 {item.capLabel}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* One-click Maintenance Cleanup */}
        <section className="rounded-[20px] bg-surface p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
                <h2 className="m-0 text-[18px] font-medium text-ink">一键运维清理与存储对账</h2>
              </div>
              <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
                清理已过期的密匣下载票据、超 24 小时未完成的分片上传孤儿 R2 对象、过期剪贴板，并核对当前活跃存储占用。
              </p>
            </div>
            <button
              type="button"
              disabled={cleaning}
              onClick={() => void runMaintenanceCleanup()}
              className="pill-cta-primary disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <span>
                {cleaning
                  ? '正在清理…'
                  : cleanupResult?.hasMoreOrphans
                    ? '继续清理剩余孤儿分片'
                    : '立即执行清理'}
              </span>
            </button>
          </div>

          {cleanupResult && (
            <div className="tabular-nums-mono mt-4 grid gap-3 sm:grid-cols-5">
              <div className="rounded-[14px] border border-hairline bg-paper p-3">
                <div className="text-[11.5px] text-ink-muted">过期下载票据</div>
                <div className="mt-1 text-[17px] font-medium text-ink">
                  {cleanupResult.expiredTickets}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper p-3">
                <div className="text-[11.5px] text-ink-muted">废弃分片会话</div>
                <div className="mt-1 text-[17px] font-medium text-ink">
                  {cleanupResult.abandonedUploads}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper p-3">
                <div className="text-[11.5px] text-ink-muted">释放孤儿对象</div>
                <div className="mt-1 text-[17px] font-medium text-ink">
                  {cleanupResult.orphanR2Objects}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper p-3">
                <div className="text-[11.5px] text-ink-muted">过期剪贴板</div>
                <div className="mt-1 text-[17px] font-medium text-ink">
                  {cleanupResult.expiredClipboards}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper p-3">
                <div className="text-[11.5px] text-ink-muted">对账有效存储</div>
                <div className="mt-1 text-[17px] font-medium text-accent">
                  {formatBytesCompact(cleanupResult.reconciledStorageBytes)}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Active Clipboard Governance (metadata only, zero plaintext) */}
        <section className="rounded-[20px] bg-surface p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <ClipboardList className="h-4 w-4 text-accent" aria-hidden="true" />
                <h2 className="m-0 text-[18px] font-medium text-ink">
                  有效跨设备剪贴板治理 ({clipboards.length})
                </h2>
              </div>
              <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
                严格遵守隐私隔离原则：仅展示口令元数据与容量，绝不回传明文正文；支持管理员一键紧急销毁。
              </p>
            </div>
            <button
              type="button"
              disabled={loadingClipboards}
              onClick={() => void loadClipboards()}
              className="min-h-[34px] rounded-full border border-hairline bg-page px-3.5 text-[12.5px] text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              {loadingClipboards ? '刷新中…' : '刷新列表'}
            </button>
          </div>

          {clipboards.length === 0 ? (
            <p className="mt-3 mb-0 text-[13px] text-ink-muted">当前无生效中的云端剪贴板口令。</p>
          ) : (
            <div className="mt-4 max-h-[320px] space-y-2 overflow-y-auto pr-1">
              {clipboards.map((clip) => (
                <div
                  key={clip.code}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="tabular-nums-mono text-[13.5px] font-medium text-ink">
                        {clip.code}
                      </span>
                      {clip.burnAfterRead && (
                        <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium text-postmark">
                          阅后即焚
                        </span>
                      )}
                      <span className="tabular-nums-mono text-[12px] text-ink-muted">
                        {formatBytesCompact(clip.byteSize)}
                      </span>
                    </div>
                    <div className="tabular-nums-mono mt-0.5 text-[11.5px] text-ink-muted">
                      提取次数 {clip.views}/{clip.maxViews} · 创建{' '}
                      {clip.createdAt.slice(0, 16).replace('T', ' ')} · 过期{' '}
                      {clip.expiresAt.slice(0, 16).replace('T', ' ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={destroyingCode === clip.code}
                    onClick={() => void destroyClipboard(clip.code)}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-full bg-surface px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{destroyingCode === clip.code ? '销毁中…' : '销毁'}</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-[20px] bg-surface p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-[18px] font-medium text-ink">回收站</h2>
              <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
                软删除记录仍保留 R2 原始文件以便随时恢复；彻底销毁后将同步释放存储空间且不可撤销。
              </p>
            </div>
            {trash.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {confirmPurgeAll ? (
                  <>
                    <button
                      type="button"
                      disabled={purging}
                      onClick={() => void purgeTrash({ all: true })}
                      className="min-h-[34px] rounded-full bg-postmark px-4 text-[12.5px] font-medium text-white disabled:opacity-50"
                    >
                      {purging ? '正在清空…' : `确认清空全部 (${trash.length} 项)`}
                    </button>
                    <button
                      type="button"
                      disabled={purging}
                      onClick={() => setConfirmPurgeAll(false)}
                      className="min-h-[34px] rounded-full bg-page px-3.5 text-[12.5px] text-ink-muted"
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmPurgeKey(null);
                      setConfirmPurgeAll(true);
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-page px-3.5 text-[12.5px] text-postmark hover:bg-surface-hover"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>清空回收站</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {trash.length === 0 ? (
            <p className="mt-3 mb-0 text-[13px] text-ink-muted">回收站为空。</p>
          ) : (
            <div className="mt-4 max-h-[480px] space-y-2.5 overflow-y-auto pr-1">
              {trash.map((t) => {
                const confirmingThis = confirmPurgeKey === t.key;
                return (
                  <div
                    key={t.key}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14px] font-medium text-ink">{t.label}</div>
                      <div className="tabular-nums-mono text-[12px] text-ink-muted">
                        {formatTrashKind(t.kind)} ({t.kind}) · 删除于{' '}
                        {t.removedAt.slice(0, 16).replace('T', ' ')}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void restoreTrash(t.key)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-surface px-3.5 text-[12.5px] text-ink hover:bg-surface-hover"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>恢复</span>
                      </button>
                      {confirmingThis ? (
                        <>
                          <button
                            type="button"
                            disabled={purging}
                            onClick={() => void purgeTrash({ key: t.key })}
                            className="min-h-[34px] rounded-full bg-postmark px-3.5 text-[12.5px] font-medium text-white disabled:opacity-50"
                          >
                            确认销毁
                          </button>
                          <button
                            type="button"
                            disabled={purging}
                            onClick={() => setConfirmPurgeKey(null)}
                            className="min-h-[34px] rounded-full bg-surface px-3 text-[12.5px] text-ink-muted"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmPurgeAll(false);
                            setConfirmPurgeKey(t.key);
                          }}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-surface px-3.5 text-[12.5px] text-postmark hover:bg-surface-hover"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>彻底销毁</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  }

  const nonAuthVisitors = security?.visitors.filter((v) => !v.authenticated) ?? [];
  const otherSessionsCount = security?.sessions.filter((s) => !s.current).length ?? 0;
  const health = security?.securityHealth;
  const hasMoreEvents = eventsList.length < eventsTotal;

  return (
    <div className="space-y-8">
      {/* Security Health Check */}
      {health && (
        <section className="rounded-[20px] bg-surface p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-accent" aria-hidden="true" />
              <h2 className="m-0 text-[18px] font-medium text-ink">安全态势体检</h2>
            </div>
            {otherSessionsCount > 0 && (
              <button
                type="button"
                disabled={revokingOthers}
                onClick={() => void revokeAllOtherSessions()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-page px-3.5 text-[12.5px] font-medium text-postmark hover:bg-surface-hover disabled:opacity-50"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {revokingOthers
                    ? '正在下线…'
                    : `下线全部其他会话 (${otherSessionsCount})`}
                </span>
              </button>
            )}
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
              <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                {health.setupTokenBound ? (
                  <AlertTriangle className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                )}
                <span>初始化令牌 (SETUP_TOKEN)</span>
              </div>
              <div
                className={[
                  'mt-1 text-[14px] font-medium',
                  health.setupTokenBound ? 'text-postmark' : 'text-ink',
                ].join(' ')}
              >
                {health.setupTokenBound ? '仍保留在环境变量' : '已安全移除'}
              </div>
              {health.setupTokenBound && (
                <div className="mt-1 text-[11.5px] text-ink-muted">
                  建议执行 <code className="text-[11px]">wrangler secret delete SETUP_TOKEN</code>
                </div>
              )}
            </div>

            <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
              <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                <CheckCircle2
                  className={`h-3.5 w-3.5 ${health.httpsEnforced ? 'text-accent' : 'text-ink-muted'}`}
                  aria-hidden="true"
                />
                <span>传输加密 / HSTS</span>
              </div>
              <div className="mt-1 text-[14px] font-medium text-ink">
                {health.httpsEnforced ? 'HTTPS + HSTS 已启用' : '本地 HTTP 调试模式'}
              </div>
            </div>

            <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
              <div className="flex items-center gap-1.5 text-[12px] text-ink-muted">
                <CheckCircle2
                  className={`h-3.5 w-3.5 ${health.cfZoneConfigured ? 'text-accent' : 'text-ink-muted'}`}
                  aria-hidden="true"
                />
                <span>Cloudflare 监控绑定</span>
              </div>
              <div className="mt-1 text-[14px] font-medium text-ink">
                {health.cfZoneConfigured ? 'Zone + API Token 就绪' : '未配置外部观测 Token'}
              </div>
            </div>

            <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
              <div className="text-[12px] text-ink-muted">活跃管理员会话</div>
              <div className="tabular-nums-mono mt-1 text-[18px] font-medium text-ink">
                {health.activeSessions}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Totals & Active Sessions */}
      <section className="rounded-[20px] bg-surface p-6">
        <h2 className="m-0 text-[18px] font-medium text-ink">当前管理员会话与安全概览</h2>
        {security ? (
          <>
            <div className="tabular-nums-mono mt-4 grid gap-3 sm:grid-cols-4">
              <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
                <div className="text-[12px] text-ink-muted">累计请求</div>
                <div className="mt-1 text-[18px] font-medium text-ink">
                  {security.totals.requests}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
                <div className="text-[12px] text-ink-muted">独立访客</div>
                <div className="mt-1 text-[18px] font-medium text-ink">
                  {security.totals.visitors}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
                <div className="text-[12px] text-ink-muted">拦截拒绝</div>
                <div className="mt-1 text-[18px] font-medium text-ink">
                  {security.totals.denied}
                </div>
              </div>
              <div className="rounded-[14px] border border-hairline bg-paper p-3.5">
                <div className="text-[12px] text-ink-muted">登录失败</div>
                <div className="mt-1 text-[18px] font-medium text-ink">
                  {security.totals.failedLogins}
                </div>
              </div>
            </div>

            <div className="mt-5 max-h-[360px] space-y-2 overflow-y-auto pr-1">
              {security.sessions.map((s) => (
                <div
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-4 py-3"
                >
                  <div className="text-[13px] text-ink">
                    {s.device.browser} · {s.device.os}{' '}
                    <span className="tabular-nums-mono text-ink-muted">({s.address})</span>
                    {s.current && <span className="ml-2 text-[12px] text-accent">当前会话</span>}
                  </div>
                  {!s.current && (
                    <button
                      type="button"
                      onClick={() => void revokeSession(s.id)}
                      className="min-h-[32px] rounded-full bg-surface px-3 text-[12px] text-postmark hover:bg-surface-hover"
                    >
                      注销会话
                    </button>
                  )}
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="mt-3 mb-0 text-[13px] text-ink-muted">正在加载安全概览……</p>
        )}
      </section>

      {/* Password & Policy Grid */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Change Admin Password */}
        <section className="rounded-[20px] bg-surface p-6">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="m-0 text-[17px] font-medium text-ink">修改管理口令</h2>
          </div>
          <p className="mt-1.5 mb-0 text-[12.5px] text-ink-muted">
            新口令长度至少 8 位；修改成功后将签发新会话并注销其他设备的登录态。
          </p>

          <form onSubmit={handlePasswordSubmit} className="mt-4 space-y-3">
            <label className="block text-[12.5px] text-ink-muted">
              当前口令
              <input
                type="password"
                autoComplete="current-password"
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                placeholder="输入当前管理口令"
                className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink"
              />
            </label>
            <label className="block text-[12.5px] text-ink-muted">
              新口令（至少 8 位）
              <input
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="设置新的管理员口令"
                className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink"
              />
            </label>
            <label className="block text-[12.5px] text-ink-muted">
              确认新口令
              <input
                type="password"
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="再次输入新口令"
                className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink"
              />
            </label>
            <button type="submit" disabled={savingPassword} className="pill-cta-primary">
              {savingPassword ? '正在更新…' : '更新管理口令'}
            </button>
          </form>
        </section>

        {/* Security Policy Switches */}
        <section className="rounded-[20px] bg-surface p-6">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="m-0 text-[17px] font-medium text-ink">安全策略开关</h2>
          </div>
          <p className="mt-1.5 mb-0 text-[12.5px] text-ink-muted">
            调整访问日志记录、数据保留周期及单访客每分钟速率上限。
          </p>

          <form onSubmit={handlePolicySubmit} className="mt-4 space-y-4">
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-3">
              <div>
                <div className="text-[13.5px] font-medium text-ink">记录访客访问事件</div>
                <div className="text-[12px] text-ink-muted">
                  关闭后仍会记录登录认证、拦截拒绝与策略变更事件
                </div>
              </div>
              <input
                type="checkbox"
                checked={recordingEnabled}
                onChange={(e) => setRecordingEnabled(e.target.checked)}
                className="h-4 w-4 accent-accent"
              />
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-[12.5px] text-ink-muted">
                事件保留周期
                <select
                  value={retentionDays}
                  onChange={(e) =>
                    setRetentionDays(Number(e.target.value) as SecurityPolicy['retentionDays'])
                  }
                  className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink"
                >
                  <option value={7}>7 天</option>
                  <option value={30}>30 天</option>
                  <option value={90}>90 天</option>
                </select>
              </label>
              <label className="text-[12.5px] text-ink-muted">
                单访客每分钟请求上限 (10–600)
                <input
                  type="number"
                  min={10}
                  max={600}
                  value={requestsPerMinute}
                  onChange={(e) => setRequestsPerMinute(Number(e.target.value))}
                  className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink"
                />
              </label>
            </div>

            <button type="submit" disabled={savingPolicy} className="pill-cta-primary">
              {savingPolicy ? '正在保存…' : '保存安全策略'}
            </button>
          </form>
        </section>
      </div>

      {/* Block Rules & Visitors Management */}
      <section className="rounded-[20px] bg-surface p-6">
        <div className="flex items-center gap-2">
          <ShieldBan className="h-4 w-4 text-postmark" aria-hidden="true" />
          <h2 className="m-0 text-[18px] font-medium text-ink">封禁规则管理</h2>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleBlockRule('ip', blockIp, blockReason);
          }}
          className="mt-4 flex flex-wrap items-end gap-2.5 rounded-[16px] border border-hairline bg-paper p-4"
        >
          <label className="min-w-[180px] flex-1 text-[12px] text-ink-muted">
            公网 IP 地址
            <input
              type="text"
              value={blockIp}
              onChange={(e) => setBlockIp(e.target.value)}
              placeholder="例如 203.0.113.10 或公网 IPv4/IPv6"
              className="tabular-nums-mono mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[13px] text-ink"
            />
          </label>
          <label className="min-w-[180px] flex-1 text-[12px] text-ink-muted">
            封禁原因（可选）
            <input
              type="text"
              value={blockReason}
              onChange={(e) => setBlockReason(e.target.value)}
              placeholder="高频异常探测 / 手动限制"
              className="mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[13px] text-ink"
            />
          </label>
          <button
            type="submit"
            disabled={submittingBlock}
            className="min-h-[36px] rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text disabled:opacity-50"
          >
            封禁 IP
          </button>
        </form>

        {/* Active block rules */}
        <div className="mt-4">
          <h3 className="m-0 mb-2.5 text-[13.5px] font-medium text-ink">
            生效中的封禁规则 ({security?.blocks.length ?? 0})
          </h3>
          {!security || security.blocks.length === 0 ? (
            <p className="m-0 text-[13px] text-ink-muted">当前无封禁规则。</p>
          ) : (
            <div className="space-y-2">
              {security.blocks.map((b) => (
                <div
                  key={b.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium text-postmark">
                        {b.type === 'ip' ? 'IP' : '访客'}
                      </span>
                      <span className="tabular-nums-mono break-all text-[13px] font-medium text-ink">
                        {b.type === 'visitor' ? `${b.value.slice(0, 16)}…` : b.value}
                      </span>
                    </div>
                    <div className="tabular-nums-mono mt-0.5 text-[12px] text-ink-muted">
                      {b.reason || '手动限制'} · {b.createdAt.slice(0, 16).replace('T', ' ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleUnblock(b.type, b.value)}
                    className="min-h-[32px] rounded-full bg-surface px-3.5 text-[12px] font-medium text-ink hover:bg-surface-hover"
                  >
                    解除封禁
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Non-authenticated recent visitors quick-block + forensics */}
        {nonAuthVisitors.length > 0 && (
          <div className="mt-5 border-t border-hairline pt-4">
            <h3 className="m-0 mb-2.5 text-[13.5px] font-medium text-ink">
              近期未登录访客（点击可取证排查）
            </h3>
            <div className="space-y-2">
              {nonAuthVisitors.slice(0, 12).map((v) => (
                <div
                  key={v.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-4 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink">
                      <button
                        type="button"
                        onClick={() => void openVisitorForensics(v.id)}
                        className="tabular-nums-mono inline-flex items-center gap-1 font-medium text-accent underline-offset-2 hover:underline"
                      >
                        <UserSearch className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{v.address}</span>
                      </button>
                      <span className="text-ink-muted">
                        {v.device.browser} · {v.device.os}
                      </span>
                    </div>
                    <div className="tabular-nums-mono text-[11.5px] text-ink-muted">
                      请求 {v.requests} · 拒绝 {v.denied} · 最近{' '}
                      {v.lastSeen.slice(0, 16).replace('T', ' ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void openVisitorForensics(v.id)}
                      className="min-h-[30px] rounded-full border border-hairline bg-page px-3 text-[12px] text-ink hover:bg-surface-hover"
                    >
                      轨迹取证
                    </button>
                    {v.blocked ? (
                      <span className="rounded-full bg-surface px-3 py-1 text-[11.5px] text-postmark">
                        已封禁
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={submittingBlock}
                        onClick={() => void handleBlockRule('visitor', v.id, '整理台快捷封禁')}
                        className="min-h-[30px] rounded-full bg-surface px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:opacity-40"
                      >
                        封禁访客
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Searchable, Filterable, Paginated Security Events Timeline */}
      <section className="rounded-[20px] bg-surface p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="m-0 text-[18px] font-medium text-ink">安全审计事件时间线</h2>
            <p className="tabular-nums-mono mt-1 mb-0 text-[12.5px] text-ink-muted">
              当前展示 {eventsList.length} / 匹配共 {eventsTotal} 条 · 点击事件中的 IP 可打开访客取证抽屉
            </p>
          </div>
          <form onSubmit={handleAuditSearchSubmit} className="flex flex-wrap items-center gap-2">
            <select
              aria-label="事件类型筛选"
              value={eventTypeFilter}
              onChange={(e) => handleEventTypeChange(e.target.value)}
              className="min-h-[34px] rounded-full border border-hairline bg-page px-3 text-[12.5px] text-ink"
            >
              <option value="all">全部类型</option>
              <option value="blocked">仅拦截拒绝</option>
              <option value="auth">仅认证事件</option>
              <option value="policy">仅策略变更</option>
              <option value="visit">仅页面访问</option>
              <option value="access">仅常规 API</option>
            </select>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={eventSearchInput}
                onChange={(e) => setEventSearchInput(e.target.value)}
                placeholder="搜索路径 / IP / 访客ID…"
                className="min-h-[34px] w-[200px] rounded-full border border-hairline bg-page pr-3 pl-8 text-[12.5px] text-ink sm:w-[240px]"
              />
            </div>
            <button
              type="submit"
              disabled={loadingEvents}
              className="min-h-[34px] rounded-full bg-cta-bg px-3.5 text-[12.5px] font-medium text-cta-text disabled:opacity-50"
            >
              查询
            </button>
          </form>
        </div>

        {eventsList.length === 0 ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">
            {loadingEvents ? '正在查询审计日志…' : '暂无匹配的安全事件。'}
          </p>
        ) : (
          <>
            <div className="mt-4 max-h-[520px] space-y-2 overflow-y-auto pr-1">
              {eventsList.map((ev) => {
                const isErrorStatus = ev.status >= 400;
                return (
                  <div
                    key={ev.id}
                    className="flex flex-col gap-1 rounded-[14px] border border-hairline bg-paper px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                        <span
                          className={[
                            'tabular-nums-mono rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium',
                            isErrorStatus ? 'text-postmark' : 'text-accent',
                          ].join(' ')}
                        >
                          {ev.status}
                        </span>
                        <span className="rounded-full bg-surface px-2 py-0.5 text-[10.5px] text-ink-muted">
                          {formatEventKindLabel(ev.kind)}
                        </span>
                        <span className="tabular-nums-mono font-medium text-ink">{ev.method}</span>
                        <span className="tabular-nums-mono break-all text-ink">{ev.path}</span>
                      </div>
                      {ev.reasons.length > 0 && (
                        <div className="mt-0.5 text-[12px] text-postmark">
                          {ev.reasons.join(' · ')}
                        </div>
                      )}
                    </div>
                    <div className="tabular-nums-mono shrink-0 text-[11.5px] text-ink-muted sm:text-right">
                      <div>
                        <button
                          type="button"
                          onClick={() => void openVisitorForensics(ev.visitorId)}
                          className="text-accent underline-offset-2 hover:underline"
                          title={`查看访客 ${ev.visitorId.slice(0, 12)}… 的完整轨迹`}
                        >
                          {ev.address}
                        </button>{' '}
                        · {ev.device.browser} / {ev.device.os}
                      </div>
                      <div>{ev.at.slice(0, 19).replace('T', ' ')}</div>
                    </div>
                  </div>
                );
              })}
            </div>

            {hasMoreEvents && (
              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  disabled={loadingEvents}
                  onClick={() =>
                    void loadSecurity({
                      type: eventTypeFilter,
                      q: eventSearchApplied,
                      offset: eventsList.length,
                      append: true,
                    })
                  }
                  className="min-h-[36px] rounded-full border border-hairline bg-page px-5 text-[12.5px] font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
                >
                  {loadingEvents
                    ? '正在加载更多…'
                    : `加载更多（剩余 ${eventsTotal - eventsList.length} 条）`}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Native <dialog closedby="any"> Visitor Forensics Drawer */}
      <dialog
        ref={forensicsDialogRef}
        closedby="any"
        aria-labelledby="visitor-forensics-title"
        onClose={closeVisitorForensics}
        onPointerDown={(e) => {
          pointerDownOutsideRef.current = e.target === forensicsDialogRef.current;
        }}
        onPointerUp={(e) => {
          if (pointerDownOutsideRef.current && e.target === forensicsDialogRef.current) {
            forensicsDialogRef.current?.close();
          }
          pointerDownOutsideRef.current = false;
        }}
        className="m-auto max-h-[86dvh] w-[min(94vw,720px)] overflow-hidden rounded-[22px] border border-hairline bg-page p-0 text-ink shadow-[0_24px_80px_rgba(0,0,0,0.28)] backdrop:bg-black/45 backdrop:backdrop-blur-[2px]"
      >
        <div className="flex items-center justify-between gap-3 border-b border-hairline bg-surface px-5 py-4">
          <div className="min-w-0">
            <h3
              id="visitor-forensics-title"
              className="m-0 flex items-center gap-2 text-[16px] font-medium text-ink"
            >
              <UserSearch className="h-4 w-4 text-accent" aria-hidden="true" />
              <span>访客轨迹取证</span>
            </h3>
            {forensicsVisitorId && (
              <p className="tabular-nums-mono mt-0.5 mb-0 truncate text-[11.5px] text-ink-muted">
                Visitor ID: {forensicsVisitorId}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={closeVisitorForensics}
            aria-label="关闭访客取证窗口"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-page text-ink-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[calc(86dvh-74px)] space-y-4 overflow-y-auto p-5">
          {loadingForensics && (
            <p className="m-0 text-[13px] text-ink-muted">正在调取该访客历史轨迹…</p>
          )}
          {forensicsError && (
            <p className="m-0 rounded-[12px] bg-surface p-3 text-[13px] text-postmark">
              {forensicsError}
            </p>
          )}
          {forensicsDetail && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-[14px] border border-hairline bg-surface p-3">
                  <div className="text-[11.5px] text-ink-muted">最近地址 / 历史 IP 数</div>
                  <div className="tabular-nums-mono mt-1 text-[14px] font-medium text-ink">
                    {forensicsDetail.visitor.address}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-ink-muted">
                    共出现 {forensicsDetail.addresses.length} 个 IP · UA 变更{' '}
                    {forensicsDetail.browserChanges} 次
                  </div>
                </div>
                <div className="rounded-[14px] border border-hairline bg-surface p-3">
                  <div className="text-[11.5px] text-ink-muted">请求 / 拦截次数</div>
                  <div className="tabular-nums-mono mt-1 text-[16px] font-medium text-ink">
                    {forensicsDetail.visitor.requests} /{' '}
                    <span className="text-postmark">{forensicsDetail.visitor.denied}</span>
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-ink-muted">
                    {forensicsDetail.visitor.device.browser} · {forensicsDetail.visitor.device.os}
                  </div>
                </div>
                <div className="rounded-[14px] border border-hairline bg-surface p-3">
                  <div className="text-[11.5px] text-ink-muted">快速处置</div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {forensicsDetail.visitor.blocked ? (
                      <button
                        type="button"
                        onClick={() => void handleUnblock('visitor', forensicsDetail.visitor.id)}
                        className="min-h-[30px] rounded-full bg-page px-3 text-[12px] text-ink hover:bg-surface-hover"
                      >
                        解除访客封禁
                      </button>
                    ) : (
                      !forensicsDetail.visitor.authenticated && (
                        <>
                          <button
                            type="button"
                            disabled={submittingBlock}
                            onClick={() =>
                              void handleBlockRule(
                                'visitor',
                                forensicsDetail.visitor.id,
                                '取证排查封禁访客',
                              )
                            }
                            className="min-h-[30px] rounded-full bg-postmark px-3 text-[12px] font-medium text-white disabled:opacity-50"
                          >
                            封禁访客
                          </button>
                          <button
                            type="button"
                            disabled={submittingBlock}
                            onClick={() =>
                              void handleBlockRule(
                                'ip',
                                forensicsDetail.visitor.address,
                                '取证排查封禁 IP',
                              )
                            }
                            className="min-h-[30px] rounded-full border border-hairline bg-page px-3 text-[12px] text-postmark hover:bg-surface-hover disabled:opacity-50"
                          >
                            封禁此 IP
                          </button>
                        </>
                      )
                    )}
                    {forensicsDetail.visitor.authenticated && (
                      <span className="rounded-full bg-page px-2.5 py-1 text-[11.5px] text-accent">
                        已认证管理员
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {forensicsDetail.addresses.length > 1 && (
                <div className="rounded-[14px] border border-hairline bg-surface p-3">
                  <div className="text-[12px] font-medium text-ink">历史出现过的全部 IP</div>
                  <div className="tabular-nums-mono mt-1.5 flex flex-wrap gap-1.5">
                    {forensicsDetail.addresses.map((addr) => (
                      <span
                        key={addr}
                        className="rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink"
                      >
                        {addr}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <h4 className="m-0 mb-2 text-[13px] font-medium text-ink">
                  轨迹时间线（最新 {forensicsDetail.events.length} 条）
                </h4>
                <div className="space-y-1.5">
                  {forensicsDetail.events.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-hairline bg-surface px-3.5 py-2 text-[12px]"
                    >
                      <div className="min-w-0 flex-1">
                        <span
                          className={[
                            'tabular-nums-mono mr-2 rounded-full bg-page px-1.5 py-0.5 text-[11px] font-medium',
                            ev.status >= 400 ? 'text-postmark' : 'text-accent',
                          ].join(' ')}
                        >
                          {ev.status}
                        </span>
                        <span className="tabular-nums-mono mr-1.5 font-medium text-ink">
                          {ev.method}
                        </span>
                        <span className="tabular-nums-mono break-all text-ink">{ev.path}</span>
                        {ev.reasons.length > 0 && (
                          <div className="mt-0.5 text-[11.5px] text-postmark">
                            {ev.reasons.join(' · ')}
                          </div>
                        )}
                      </div>
                      <div className="tabular-nums-mono shrink-0 text-[11px] text-ink-muted">
                        {ev.address} · {ev.at.slice(0, 19).replace('T', ' ')}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </dialog>
    </div>
  );
}
