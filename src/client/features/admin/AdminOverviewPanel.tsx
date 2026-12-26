import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Bug,
  CheckCircle2,
  Clock,
  Cloud,
  Compass,
  FolderKanban,
  HardDrive,
  Lock,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import type { CloudflareStatusSnapshot } from '../../../shared/cloudflare-types';
import type { AvatarPresetId } from '../../../shared/sandstorm-ranks';
import type { AdminSnapshot } from '../../../shared/types';
import type { QuotaPoolStatus } from '../../../shared/v70-contracts';
import {
  VAULT_UPLOAD_PRESET_LIST,
  type AdminOverviewActivityItem,
  type AdminOverviewActivityKind,
  type AdminOverviewSnapshot,
  type AdminVaultRequestReviewPayload,
  type VaultUploadGrantPresetId,
  type VaultUploadRequestRecord,
} from '../../../shared/vault-upload-types';
import { apiJson } from '../../lib/api';
import { useLatestRequest } from '../../lib/use-async-guards';
import { GeometricAvatar } from './GeometricAvatar';

export type AdminOverviewTabId =
  | 'overview'
  | 'atlas'
  | 'selection'
  | 'vault'
  | 'gdrive'
  | 'projects'
  | 'cloudflare'
  | 'access'
  | 'logs'
  | 'feedback'
  | 'usage'
  | 'network'
  | 'security'
  | 'users'
  | 'arcade';

export type OverviewNavigateOptions = {
  vaultSubTab?: 'approvals' | 'files' | 'shares';
  vaultSearch?: string;
  feedbackId?: string;
};

type AdminOverviewPanelProps = {
  snapshot: AdminSnapshot;
  overview: AdminOverviewSnapshot | null;
  overviewLoading: boolean;
  cfLite: CloudflareStatusSnapshot | null;
  onNavigateTab: (tab: AdminOverviewTabId, opts?: OverviewNavigateOptions) => void;
  onRefreshOverview: () => Promise<void>;
  onRefreshSnapshot: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

const VALID_ACTIVITY_TABS = new Set<string>([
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
]);

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function calcPct(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

function formatRelativeTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)} 天前`;
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

function formatShortTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

function formatBackendPreference(pref: VaultUploadRequestRecord['preferredBackend']): string {
  if (pref === 'gdrive') return '偏好谷歌云盘';
  if (pref === 'r2') return '偏好 R2 密匣';
  return '存储自动分配';
}

function formatPresetShortLabel(id: Exclude<VaultUploadGrantPresetId, 'custom'>): string {
  if (id === 'temp_24h') return '临时 24h';
  if (id === 'standard_30d') return '标准 30 天';
  return '长期信任';
}

function formatActivityKind(kind: AdminOverviewActivityKind): string {
  switch (kind) {
    case 'vault_upload':
      return '密匣上传';
    case 'vault_request':
      return '放行申请';
    case 'vault_grant':
      return '放行治理';
    case 'vault_share':
      return '口令分享';
    case 'security':
      return '安全动态';
    default:
      return '管理操作';
  }
}

function isAvatarPreset(value: string | undefined): value is AvatarPresetId {
  return (
    value === 'orbit' ||
    value === 'mars' ||
    value === 'crosshair' ||
    value === 'nebula' ||
    value === 'saturn' ||
    value === 'falcon' ||
    value === 'prism' ||
    value === 'nova'
  );
}

export function AdminOverviewPanel({
  snapshot,
  overview,
  overviewLoading,
  cfLite,
  onNavigateTab,
  onRefreshOverview,
  onRefreshSnapshot,
  onStatus,
  onError,
}: AdminOverviewPanelProps) {
  const [quotaStatus, setQuotaStatus] = useState<QuotaPoolStatus | null>(null);
  const [loadingQuota, setLoadingQuota] = useState(true);
  const [actingRequestId, setActingRequestId] = useState<string | null>(null);
  const [rejectingRequestId, setRejectingRequestId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [refreshingAll, setRefreshingAll] = useState(false);

  const loadQuotaGuard = useLatestRequest();
  const loadQuotaStatus = useCallback(async () => {
    const isCurrent = loadQuotaGuard();
    setLoadingQuota(true);
    try {
      const res = await apiJson<QuotaPoolStatus>('/api/admin/quota-status', { cache: 'no-store' });
      if (isCurrent()) setQuotaStatus(res);
    } catch {
      /* Graceful fallback when quota endpoint unavailable */
    } finally {
      if (isCurrent()) setLoadingQuota(false);
    }
  }, [loadQuotaGuard]);

  useEffect(() => {
    void loadQuotaStatus();
  }, [loadQuotaStatus, overview?.generatedAt]);

  const handleManualRefresh = async () => {
    setRefreshingAll(true);
    onError('');
    try {
      await Promise.all([onRefreshOverview(), onRefreshSnapshot(), loadQuotaStatus()]);
    } catch (err) {
      onError(err instanceof Error ? err.message : '刷新总览数据失败');
    } finally {
      setRefreshingAll(false);
    }
  };

  const handleQuickReview = async (
    req: VaultUploadRequestRecord,
    decision: 'approve' | 'reject',
    presetId?: Exclude<VaultUploadGrantPresetId, 'custom'>,
    adminNote?: string,
  ) => {
    setActingRequestId(req.id);
    onError('');
    try {
      const payload: AdminVaultRequestReviewPayload =
        decision === 'approve'
          ? {
              decision: 'approve',
              presetId: presetId ?? 'standard_30d',
              storageBackend: req.preferredBackend,
            }
          : {
              decision: 'reject',
              ...(adminNote?.trim() ? { adminNote: adminNote.trim() } : {}),
            };

      await apiJson(`/api/admin/vault/requests/${encodeURIComponent(req.id)}/review`, {
        method: 'POST',
        json: payload,
      });

      setRejectingRequestId(null);
      setRejectReason('');
      await Promise.all([onRefreshOverview(), onRefreshSnapshot()]);

      const userLabel = req.displayName
        ? `${req.displayName} (@${req.username || req.userId})`
        : `@${req.username || req.userId}`;
      onStatus(
        decision === 'approve'
          ? `已按「${formatPresetShortLabel(presetId ?? 'standard_30d')}」放行 ${userLabel} 的密匣上传权限，并发送站内通知。`
          : `已拒绝 ${userLabel} 的密匣上传申请，并发送站内通知。`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '审批操作失败');
    } finally {
      setActingRequestId(null);
    }
  };

  // Fallback derived metrics when overview is still loading
  const derivedVaultBreakdown = useMemo(() => {
    let gdriveFiles = 0;
    let gdriveBytes = 0;
    let r2Files = 0;
    let r2Bytes = 0;
    for (const file of snapshot.vaultFiles) {
      if (file.storageBackend === 'gdrive') {
        gdriveFiles += 1;
        gdriveBytes += file.size;
      } else {
        r2Files += 1;
        r2Bytes += file.size;
      }
    }
    return {
      totalFiles: snapshot.vaultFiles.length,
      totalBytes: gdriveBytes + r2Bytes,
      gdriveFiles,
      gdriveBytes,
      r2Files,
      r2Bytes,
    };
  }, [snapshot.vaultFiles]);

  const pendingVaultRequests = overview?.pending.vaultRequests ?? 0;
  const openFeedbackCount = overview?.pending.feedbackOpen ?? 0;
  const criticalFeedbackCount = overview?.pending.feedbackCriticalOpen ?? 0;
  const vaultStats = overview?.vaultStats ?? {
    ...derivedVaultBreakdown,
    activeShares: 0,
    uploadsLast7d: 0,
    activeGrants: 0,
  };

  const publicJourneys =
    overview?.contentStats.publicJourneys ??
    snapshot.library.journeys.filter((j) => j.visibility === 'public').length;
  const totalJourneys = overview?.contentStats.journeys ?? snapshot.library.journeys.length;
  const totalMedia = overview?.contentStats.media ?? snapshot.library.media.length;
  const pendingMedia =
    overview?.pending.mediaLocation ??
    snapshot.library.media.filter((m) => m.lat === null || m.lng === null || !m.confirmed).length;

  const projectsList = snapshot.projects ?? [];
  const publishedProjects = projectsList.filter((p) => p.status === 'published').length;
  const draftProjects = Math.max(0, projectsList.length - publishedProjects);
  const trashCount = overview?.pending.trashItems ?? snapshot.trash.length;

  const pendingQueue = (overview?.recentPendingRequests ?? []).slice(0, 5);
  const recentActivity = overview?.recentActivity ?? [];

  const capability = overview?.storageCapability;
  const writeModeBadge = useMemo(() => {
    if (!capability) {
      return {
        label: overviewLoading ? '检测存储中…' : 'R2 兜底',
        toneClass: 'border-hairline bg-paper text-ink-muted',
      };
    }
    if (capability.gdriveReady && capability.gdriveAuthMode === 'oauth2') {
      return {
        label: 'OAuth2 个人盘',
        toneClass: 'border-accent/35 bg-accent/10 text-accent',
      };
    }
    if (capability.gdriveReady && capability.gdriveAuthMode === 'service_account') {
      return {
        label: 'Shared Drive',
        toneClass: 'border-accent/35 bg-accent/10 text-accent',
      };
    }
    return {
      label: 'R2 兜底',
      toneClass: 'border-postmark/35 bg-postmark/10 text-postmark',
    };
  }, [capability, overviewLoading]);

  const globalUploadPct = quotaStatus
    ? calcPct(quotaStatus.global.uploadBytesUsed, quotaStatus.global.uploadBytesLimit)
    : 0;
  const memberPoolPct = quotaStatus
    ? calcPct(
        quotaStatus.memberSharedPool.uploadBytesUsed,
        quotaStatus.memberSharedPool.uploadBytesLimit,
      )
    : 0;
  const gdriveSharePct =
    vaultStats.totalBytes > 0
      ? Math.max(
          vaultStats.gdriveBytes > 0 ? 4 : 0,
          Math.min(100, Math.round((vaultStats.gdriveBytes / vaultStats.totalBytes) * 100)),
        )
      : 0;

  return (
    <div className="space-y-6">
      {/* Pending Player Feedback Quick Banner */}
      {openFeedbackCount > 0 && (
        <div
          className={[
            'flex flex-wrap items-center justify-between gap-3 rounded-[18px] border px-4 py-3',
            criticalFeedbackCount > 0
              ? 'border-postmark/45 bg-postmark/10'
              : 'border-accent/35 bg-surface/90',
          ].join(' ')}
        >
          <div className="flex items-center gap-2.5 text-[13px] text-ink">
            <Bug
              className={[
                'h-4 w-4 shrink-0',
                criticalFeedbackCount > 0 ? 'text-postmark' : 'text-accent',
              ].join(' ')}
              aria-hidden="true"
            />
            <span>
              有 <strong className="tabular-nums-mono">{openFeedbackCount}</strong> 条待处理玩家问题反馈
              {criticalFeedbackCount > 0 && (
                <>
                  （含 <strong className="tabular-nums-mono text-postmark">{criticalFeedbackCount}</strong> 条紧急）
                </>
              )}
              ，可直接前往一键打包喂给 Agent 排查。
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('feedback')}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text"
          >
            <span>前往问题反馈</span>
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Row 1: 6 Clickable Operational KPI Cards */}
      <section aria-label="核心运行指标">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
          {/* KPI 1: 待审密匣申请 */}
          <button
            type="button"
            onClick={() => onNavigateTab('vault', { vaultSubTab: 'approvals' })}
            className={[
              'group flex flex-col justify-between rounded-[18px] border p-4 text-left transition-all',
              pendingVaultRequests > 0
                ? 'border-postmark/50 bg-surface shadow-sm hover:border-postmark hover:bg-surface-hover'
                : 'border-hairline bg-surface/90 hover:border-hairline-strong hover:bg-surface-hover',
            ].join(' ')}
          >
            <div className="flex items-center justify-between gap-2 text-[12px] text-ink-muted">
              <span className="truncate">待审密匣申请</span>
              {pendingVaultRequests > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-postmark/15 px-2 py-0.5 text-[10.5px] font-medium text-postmark">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-postmark" aria-hidden="true" />
                  待处理
                </span>
              ) : (
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-ink-muted/70" aria-hidden="true" />
              )}
            </div>
            <div
              className={[
                'tabular-nums-mono mt-2 text-[22px] font-medium leading-tight',
                pendingVaultRequests > 0 ? 'text-postmark' : 'text-ink',
              ].join(' ')}
            >
              {pendingVaultRequests}
            </div>
            <div className="tabular-nums-mono mt-1.5 truncate text-[11.5px] text-ink-muted">
              活跃放行 {vaultStats.activeGrants} 人
            </div>
          </button>

          {/* KPI 2: 密匣文件总量 */}
          <button
            type="button"
            onClick={() => onNavigateTab('vault', { vaultSubTab: 'files' })}
            className="group flex flex-col justify-between rounded-[18px] border border-hairline bg-surface/90 p-4 text-left transition-all hover:border-hairline-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2 text-[12px] text-ink-muted">
              <span className="truncate">密匣文件总量</span>
              <Lock className="h-3.5 w-3.5 shrink-0 text-accent/80" aria-hidden="true" />
            </div>
            <div className="tabular-nums-mono mt-2 flex items-baseline gap-1.5 text-[22px] font-medium leading-tight text-ink">
              <span>{vaultStats.totalFiles}</span>
              <span className="text-[11.5px] font-normal text-ink-muted">
                {formatBytes(vaultStats.totalBytes)}
              </span>
            </div>
            <div className="tabular-nums-mono mt-1.5 truncate text-[11.5px] text-ink-muted">
              云盘 {vaultStats.gdriveFiles} · R2 {vaultStats.r2Files}
            </div>
          </button>

          {/* KPI 3: 公开 / 全部旅程 & 待定位影像 */}
          <button
            type="button"
            onClick={() => onNavigateTab('atlas')}
            className="group flex flex-col justify-between rounded-[18px] border border-hairline bg-surface/90 p-4 text-left transition-all hover:border-hairline-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2 text-[12px] text-ink-muted">
              <span className="truncate">公开 / 全部旅程</span>
              <Compass className="h-3.5 w-3.5 shrink-0 text-ink-muted/70" aria-hidden="true" />
            </div>
            <div className="tabular-nums-mono mt-2 text-[22px] font-medium leading-tight text-ink">
              {publicJourneys} / {totalJourneys}
            </div>
            <div className="tabular-nums-mono mt-1.5 truncate text-[11.5px] text-ink-muted">
              {pendingMedia > 0 ? (
                <span className="text-postmark">待定位影像 {pendingMedia} 张</span>
              ) : (
                <span>影像库 {totalMedia} 张</span>
              )}
            </div>
          </button>

          {/* KPI 4: 已发布项目 */}
          <button
            type="button"
            onClick={() => onNavigateTab('projects')}
            className="group flex flex-col justify-between rounded-[18px] border border-hairline bg-surface/90 p-4 text-left transition-all hover:border-hairline-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2 text-[12px] text-ink-muted">
              <span className="truncate">已发布项目</span>
              <FolderKanban className="h-3.5 w-3.5 shrink-0 text-ink-muted/70" aria-hidden="true" />
            </div>
            <div className="tabular-nums-mono mt-2 text-[22px] font-medium leading-tight text-ink">
              {publishedProjects} / {projectsList.length}
            </div>
            <div className="tabular-nums-mono mt-1.5 truncate text-[11.5px] text-ink-muted">
              草稿 {draftProjects} 项
            </div>
          </button>

          {/* KPI 5: 回收站待清理 */}
          <button
            type="button"
            onClick={() => onNavigateTab('usage')}
            className="group flex flex-col justify-between rounded-[18px] border border-hairline bg-surface/90 p-4 text-left transition-all hover:border-hairline-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2 text-[12px] text-ink-muted">
              <span className="truncate">回收站待清理</span>
              <Trash2 className="h-3.5 w-3.5 shrink-0 text-ink-muted/70" aria-hidden="true" />
            </div>
            <div
              className={[
                'tabular-nums-mono mt-2 text-[22px] font-medium leading-tight',
                trashCount > 0 ? 'text-postmark' : 'text-ink',
              ].join(' ')}
            >
              {trashCount} 项
            </div>
            <div className="mt-1.5 truncate text-[11.5px] text-ink-muted">
              {trashCount > 0 ? '点击前往清理或恢复' : '回收站洁净'}
            </div>
          </button>

          {/* KPI 6: Cloudflare 边缘节点实时状态 */}
          <button
            type="button"
            onClick={() => onNavigateTab('cloudflare')}
            className="group flex flex-col justify-between rounded-[18px] border border-hairline bg-surface/90 p-4 text-left transition-all hover:border-hairline-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2 text-[12px] text-ink-muted">
              <span className="truncate">Cloudflare 边缘</span>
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
            </div>
            <div className="tabular-nums-mono mt-2 text-[20px] font-medium leading-tight text-ink">
              {cfLite?.runtime.edge.colo ?? 'LOCAL'}
            </div>
            <div className="tabular-nums-mono mt-1.5 truncate text-[11.5px] text-ink-muted">
              {cfLite
                ? cfLite.overall === 'healthy'
                  ? `${cfLite.runtime.workerResponseMs}ms · 运行正常`
                  : cfLite.overall === 'degraded'
                    ? '部分指标降级'
                    : '服务异常'
                : '查看节点监测'}
            </div>
          </button>
        </div>
      </section>

      {/* Row 2: 2-Column Operations Grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: 待放行申请快捷审批队列 */}
        <section
          aria-label="待放行申请快捷审批队列"
          className="flex flex-col rounded-[22px] border border-hairline bg-surface/90 p-5 sm:p-6 lg:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="m-0 text-[17px] font-medium text-ink">待放行申请快捷审批队列</h2>
              {pendingVaultRequests > 0 && (
                <span className="tabular-nums-mono rounded-full bg-postmark/15 px-2.5 py-0.5 text-[11.5px] font-medium text-postmark">
                  {pendingVaultRequests} 待审
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('vault', { vaultSubTab: 'approvals' })}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
            >
              <span>进入完整审批中心</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {overviewLoading && !overview ? (
            <div className="mt-5 rounded-[16px] border border-hairline bg-paper/70 px-4 py-8 text-center text-[13px] text-ink-muted">
              正在同步待审密匣申请……
            </div>
          ) : pendingQueue.length === 0 ? (
            <div className="mt-5 flex flex-1 flex-col items-center justify-center rounded-[16px] border border-hairline bg-paper/70 px-5 py-10 text-center">
              <span className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-hairline bg-surface text-accent">
                <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
              </span>
              <p className="mt-3 mb-1 text-[14.5px] font-medium text-ink">
                当前没有待审的密匣上传申请
              </p>
              <p className="mb-4 max-w-[360px] text-[12.5px] text-ink-muted">
                普通用户提交申请后会实时汇总于此，您也可以前往审批中心直接向指定注册用户授予放行配额。
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => onNavigateTab('vault', { vaultSubTab: 'approvals' })}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[12.5px] font-medium text-ink hover:bg-surface-hover"
                >
                  管理放行名单与策略
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateTab('vault', { vaultSubTab: 'files' })}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[12.5px] text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  浏览密匣文件
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              {pendingQueue.map((req) => {
                const busy = actingRequestId === req.id;
                const confirmingReject = rejectingRequestId === req.id;
                return (
                  <article
                    key={req.id}
                    className="rounded-[16px] border border-hairline bg-paper p-4 transition-colors hover:border-hairline-strong"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {isAvatarPreset(req.avatarPreset) ? (
                          <GeometricAvatar preset={req.avatarPreset} size={34} />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-[13px] font-medium text-accent"
                          >
                            {(req.displayName || req.username || 'U').slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[14px] font-medium text-ink">
                              {req.displayName || req.username || req.userId}
                            </span>
                            {req.username && (
                              <span className="tabular-nums-mono text-[12px] text-ink-muted">
                                @{req.username}
                              </span>
                            )}
                          </div>
                          <div className="tabular-nums-mono mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-muted">
                            <span>{formatRelativeTime(req.createdAt)}</span>
                            {req.desiredBytes > 0 && (
                              <span>期望 {formatBytes(req.desiredBytes)}</span>
                            )}
                            {req.desiredDays > 0 && <span>{req.desiredDays} 天</span>}
                            <span>{formatBackendPreference(req.preferredBackend)}</span>
                          </div>
                        </div>
                      </div>

                      <span className="shrink-0 rounded-full bg-postmark/15 px-2.5 py-0.5 text-[11px] font-medium text-postmark">
                        待审批
                      </span>
                    </div>

                    <p className="mt-2.5 mb-0 break-words rounded-[10px] bg-surface/80 px-3 py-2 text-[13px] leading-relaxed text-ink">
                      {req.reason || '（未填写申请理由）'}
                    </p>

                    {confirmingReject ? (
                      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
                        <input
                          type="text"
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="可选：填写拒绝说明（将随站内通知发送给用户）"
                          maxLength={160}
                          className="min-w-[200px] flex-1 rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[12.5px] text-ink focus:border-accent focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleQuickReview(req, 'reject', undefined, rejectReason)}
                          className="min-h-[32px] rounded-full bg-postmark px-3.5 text-[12px] font-medium text-cta-text disabled:opacity-50"
                        >
                          {busy ? '处理中…' : '确认拒绝'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setRejectingRequestId(null);
                            setRejectReason('');
                          }}
                          className="min-h-[32px] rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted hover:text-ink"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="mr-0.5 text-[11.5px] text-ink-muted">一键放行：</span>
                          {VAULT_UPLOAD_PRESET_LIST.map((preset) => (
                            <button
                              key={preset.id}
                              type="button"
                              disabled={busy}
                              title={preset.description}
                              onClick={() => void handleQuickReview(req, 'approve', preset.id)}
                              className={[
                                'min-h-[30px] rounded-full px-3 text-[12px] font-medium transition-colors disabled:opacity-50',
                                preset.id === 'standard_30d'
                                  ? 'bg-cta-bg text-cta-text hover:opacity-90'
                                  : 'border border-hairline bg-surface text-ink hover:border-hairline-strong hover:bg-surface-hover',
                              ].join(' ')}
                            >
                              {busy ? '处理中…' : formatPresetShortLabel(preset.id)}
                            </button>
                          ))}
                        </div>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setRejectingRequestId(req.id);
                            setRejectReason('');
                          }}
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-postmark hover:border-postmark/40 hover:bg-surface-hover disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>拒绝</span>
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}

              {pendingVaultRequests > pendingQueue.length && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('vault', { vaultSubTab: 'approvals' })}
                  className="w-full rounded-[12px] border border-dashed border-hairline-strong bg-paper/60 py-2.5 text-[12.5px] text-accent transition-colors hover:bg-surface-hover"
                >
                  还有 {pendingVaultRequests - pendingQueue.length} 条待审申请，进入审批中心查看全部 →
                </button>
              )}
            </div>
          )}
        </section>

        {/* Right: 双池配额水位 + 存储后端状态 + 高频快捷入口 */}
        <div className="flex flex-col gap-5 lg:col-span-5">
          {/* Storage Backend & Dual-Pool Quota Card */}
          <section
            aria-label="双池配额水位与存储后端状态"
            className="rounded-[22px] border border-hairline bg-surface/90 p-5 sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="m-0 text-[17px] font-medium text-ink">存储后端与配额水位</h2>
              <span
                className={[
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium',
                  writeModeBadge.toneClass,
                ].join(' ')}
              >
                {capability?.gdriveReady ? (
                  <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{writeModeBadge.label}</span>
              </span>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-3.5 py-2.5 text-[12.5px]">
              <div className="min-w-0">
                <span className="text-ink-muted">生效默认落盘：</span>
                <span className="font-medium text-ink">
                  {capability?.effectiveDefaultBackend === 'gdrive' ? '谷歌云盘' : 'R2 密匣'}
                </span>
                {capability?.gdriveReady && capability.gdriveFolderConfigured && (
                  <span className="ml-1.5 text-[11.5px] text-accent">· 目录已绑定</span>
                )}
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('vault', { vaultSubTab: 'approvals' })}
                className="shrink-0 text-[12px] font-medium text-accent hover:underline"
              >
                策略与自检 →
              </button>
            </div>

            {/* Dual-Pool Progress Bars */}
            <div className="mt-4 space-y-3.5">
              <div>
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="text-ink-muted">全站 R2 月上传流量</span>
                  <span className="tabular-nums-mono text-ink">
                    {quotaStatus
                      ? `${formatBytes(quotaStatus.global.uploadBytesUsed)} / ${formatBytes(quotaStatus.global.uploadBytesLimit)} (${globalUploadPct}%)`
                      : loadingQuota
                        ? '读取中…'
                        : '—'}
                  </span>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-page">
                  <div
                    className={[
                      'h-full rounded-full transition-[width] duration-300',
                      globalUploadPct >= 85 ? 'bg-postmark' : 'bg-accent',
                    ].join(' ')}
                    style={{ width: `${globalUploadPct}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="text-ink-muted">成员共享上传池（V5.3 隔离）</span>
                  <span className="tabular-nums-mono text-ink">
                    {quotaStatus
                      ? `${formatBytes(quotaStatus.memberSharedPool.uploadBytesUsed)} / ${formatBytes(quotaStatus.memberSharedPool.uploadBytesLimit)} (${memberPoolPct}%)`
                      : loadingQuota
                        ? '读取中…'
                        : '—'}
                  </span>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-page">
                  <div
                    className={[
                      'h-full rounded-full transition-[width] duration-300',
                      memberPoolPct >= 85 ? 'bg-postmark' : 'bg-accent/80',
                    ].join(' ')}
                    style={{ width: `${memberPoolPct}%` }}
                  />
                </div>
                {quotaStatus && (
                  <div className="tabular-nums-mono mt-1 text-[11px] text-ink-muted">
                    站主保底预留 ≥ {formatBytes(quotaStatus.ownerReservedMin.uploadBytes)} · 永不被普通成员挤占
                  </div>
                )}
              </div>

              {/* Vault Storage Split Bar */}
              <div className="border-t border-hairline pt-3">
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="text-ink-muted">密匣后端存储分布</span>
                  <span className="tabular-nums-mono text-ink">
                    近 7 天 +{vaultStats.uploadsLast7d} 件 · 生效口令 {vaultStats.activeShares}
                  </span>
                </div>
                <div
                  className="mt-1.5 flex h-2 w-full overflow-hidden rounded-full bg-page"
                  aria-label="密匣谷歌云盘与 R2 容量占比"
                >
                  {vaultStats.totalBytes > 0 ? (
                    <>
                      <div
                        className="h-full bg-accent transition-[width] duration-300"
                        style={{ width: `${gdriveSharePct}%` }}
                        title={`谷歌云盘：${formatBytes(vaultStats.gdriveBytes)}`}
                      />
                      <div
                        className="h-full bg-postmark/70 transition-[width] duration-300"
                        style={{ width: `${100 - gdriveSharePct}%` }}
                        title={`R2 密匣：${formatBytes(vaultStats.r2Bytes)}`}
                      />
                    </>
                  ) : (
                    <div className="h-full w-full bg-hairline" />
                  )}
                </div>
                <div className="tabular-nums-mono mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
                    谷歌云盘 {vaultStats.gdriveFiles} 件 ({formatBytes(vaultStats.gdriveBytes)})
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-postmark/70" aria-hidden="true" />
                    R2 {vaultStats.r2Files} 件 ({formatBytes(vaultStats.r2Bytes)})
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* High-Frequency Quick Actions */}
          <section
            aria-label="高频快捷入口"
            className="rounded-[22px] border border-hairline bg-surface/90 p-5 sm:p-6"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 text-[17px] font-medium text-ink">高频快捷入口</h2>
              <Sparkles className="h-4 w-4 text-accent/80" aria-hidden="true" />
            </div>

            <div className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-2">
              <button
                type="button"
                onClick={() => onNavigateTab('vault', { vaultSubTab: 'files' })}
                className="flex items-center gap-2.5 rounded-[14px] border border-hairline bg-paper px-3.5 py-3 text-left text-[13px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
              >
                <Upload className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate">上传密匣文件</span>
              </button>

              <button
                type="button"
                onClick={() => onNavigateTab('atlas')}
                className="flex items-center gap-2.5 rounded-[14px] border border-hairline bg-paper px-3.5 py-3 text-left text-[13px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
              >
                <Compass className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate">写新旅程</span>
              </button>

              <button
                type="button"
                onClick={() => onNavigateTab('gdrive')}
                className="flex items-center gap-2.5 rounded-[14px] border border-hairline bg-paper px-3.5 py-3 text-left text-[13px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
              >
                <Cloud className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate">云盘分享</span>
              </button>

              <button
                type="button"
                onClick={() => onNavigateTab('users')}
                className="flex items-center gap-2.5 rounded-[14px] border border-hairline bg-paper px-3.5 py-3 text-left text-[13px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
              >
                <Users className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate">用户治理</span>
              </button>

              <button
                type="button"
                onClick={() => onNavigateTab('cloudflare')}
                className="flex items-center gap-2.5 rounded-[14px] border border-hairline bg-paper px-3.5 py-3 text-left text-[13px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
              >
                <Activity className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate">系统自检</span>
              </button>

              <button
                type="button"
                onClick={() => onNavigateTab('vault', { vaultSubTab: 'approvals' })}
                className="flex items-center gap-2.5 rounded-[14px] border border-hairline bg-paper px-3.5 py-3 text-left text-[13px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 text-postmark" aria-hidden="true" />
                <span className="truncate">放行与策略</span>
              </button>
            </div>
          </section>
        </div>
      </div>

      {/* Row 3: Recent Activity Timeline */}
      <section
        aria-label="最近密匣上传、放行与安全动态时间线"
        className="rounded-[22px] border border-hairline bg-surface/90 p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            <h2 className="m-0 text-[17px] font-medium text-ink">
              最近密匣上传、放行与安全动态
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={refreshingAll || overviewLoading}
              onClick={() => void handleManualRefresh()}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <RefreshCw
                className={['h-3.5 w-3.5', refreshingAll || overviewLoading ? 'animate-spin' : ''].join(' ')}
                aria-hidden="true"
              />
              <span>刷新动态</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('logs')}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <span>完整日志</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {overviewLoading && recentActivity.length === 0 ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">正在加载最近动态时间线……</p>
        ) : recentActivity.length === 0 ? (
          <p className="mt-4 mb-0 text-[13px] text-ink-muted">
            暂无近期密匣、审批或安全动态记录。
          </p>
        ) : (
          <ol className="mt-4 m-0 list-none space-y-2 p-0">
            {recentActivity.map((item: AdminOverviewActivityItem) => {
              const targetTab =
                item.tab && VALID_ACTIVITY_TABS.has(item.tab)
                  ? (item.tab as AdminOverviewTabId)
                  : null;
              const isAlert = item.level === 'warn' || item.level === 'error';
              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-start justify-between gap-2.5 rounded-[14px] border border-hairline bg-paper px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={[
                          'rounded-full px-2.5 py-0.5 text-[11px] font-medium',
                          isAlert
                            ? 'bg-postmark/15 text-postmark'
                            : 'bg-surface text-accent',
                        ].join(' ')}
                      >
                        {formatActivityKind(item.kind)}
                      </span>
                      <span className="break-words text-[13.5px] font-medium text-ink">
                        {item.title}
                      </span>
                      {item.actor && (
                        <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                          · {item.actor}
                        </span>
                      )}
                    </div>
                    {item.detail && (
                      <p className="mt-1 mb-0 break-words text-[12.5px] text-ink-muted">
                        {item.detail}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <span
                      title={formatShortTime(item.at)}
                      className="tabular-nums-mono text-[11.5px] text-ink-muted"
                    >
                      {formatRelativeTime(item.at)}
                    </span>
                    {targetTab && (
                      <button
                        type="button"
                        onClick={() =>
                          onNavigateTab(
                            targetTab,
                            targetTab === 'vault' &&
                              (item.kind === 'vault_request' || item.kind === 'vault_grant')
                              ? { vaultSubTab: 'approvals' }
                              : undefined,
                          )
                        }
                        className="inline-flex min-h-[26px] items-center gap-0.5 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink-muted hover:text-ink"
                      >
                        <span>查看</span>
                        <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}
