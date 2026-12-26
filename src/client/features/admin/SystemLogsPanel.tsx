import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Bug,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Info,
  Laptop,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Server,
  Smartphone,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AdminLogsResponse,
  AppLogEntry,
  AppLogLevel,
  AppLogSource,
} from '../../../shared/log-types';
import { triggerSafeBlobDownload } from '../../components/canvas-compat';
import { copyTextSafe } from '../../components/clipboard-safe';
import { apiJson } from '../../lib/api';
import { getLocalClientLogs, type LocalClientLogEntry } from '../../lib/logger';

type Props = {
  onOpenFeedback?: (reportId?: string) => void;
  onStatus?: (msg: string) => void;
  onError?: (msg: string) => void;
};

const FEEDBACK_REPORT_ID_RE = /\[(FB-\d{8}-[A-Za-z0-9]{4,16})\]/i;

function extractFeedbackReportId(entry: AppLogEntry): string | null {
  const metaId = entry.meta && typeof entry.meta.reportId === 'string' ? entry.meta.reportId.trim() : '';
  if (metaId && /^FB-\d{8}-[A-Za-z0-9]{4,16}$/i.test(metaId)) {
    return metaId;
  }
  const m = FEEDBACK_REPORT_ID_RE.exec(entry.message || '');
  return m?.[1] ?? null;
}

type LevelFilter = 'all' | AppLogLevel;
type SourceFilter = 'all' | AppLogSource;

const DEFAULT_CATEGORIES = [
  'auth',
  'account',
  'passkey',
  'sandstorm',
  'arena',
  'vault',
  'gdrive',
  'download',
  'p2p',
  'atlas',
  'trips',
  'offline',
  'gallery',
  'selection',
  'exhibition',
  'observatory',
  'universe',
  'capsules',
  'yearbook',
  'toolkit',
  'clipboard',
  'arcade',
  'social',
  'inbox',
  'admin',
  'api',
  'route',
  'pwa',
  'runtime',
  'client-error',
  'perf',
  'general',
] as const;

const CATEGORY_LABELS: Record<string, string> = {
  auth: '认证与安全',
  account: '账号设置',
  passkey: '通行密钥',
  sandstorm: '沙暴射击',
  arena: '联机竞技场',
  vault: '文件密匣',
  gdrive: '谷歌云盘',
  download: '下载加速',
  p2p: 'P2P 直传',
  atlas: '旅图足迹',
  trips: '协同行程',
  offline: '离线队列',
  gallery: '暗房影集',
  selection: '选片交付',
  exhibition: '3D 展馆',
  observatory: '观星台',
  universe: '3D 宇宙',
  capsules: '时光胶囊',
  yearbook: '年度回忆',
  toolkit: '实用工具台',
  clipboard: '跨端闪传',
  arcade: '游乐街机',
  social: '社交通知',
  inbox: '影像投稿',
  admin: '管理运维',
  api: '接口请求',
  route: '路由与测速',
  pwa: 'PWA 离线',
  runtime: '运行异常',
  'client-error': '渲染崩溃',
  perf: '性能诊断',
  general: '常规',
};

const CATEGORY_BADGE_TONES: Record<string, string> = {
  auth: 'border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300',
  account: 'border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300',
  passkey: 'border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300',
  sandstorm: 'border-orange-500/40 bg-orange-500/12 text-orange-700 dark:text-orange-300',
  arena: 'border-orange-500/40 bg-orange-500/12 text-orange-700 dark:text-orange-300',
  vault: 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300',
  gdrive: 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300',
  download: 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300',
  p2p: 'border-cyan-500/35 bg-cyan-500/12 text-cyan-700 dark:text-cyan-300',
  atlas: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  trips: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  offline: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  gallery: 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300',
  selection: 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300',
  exhibition: 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300',
  observatory: 'border-violet-500/35 bg-violet-500/12 text-violet-700 dark:text-violet-300',
  universe: 'border-purple-500/35 bg-purple-500/12 text-purple-700 dark:text-purple-300',
  capsules: 'border-purple-500/35 bg-purple-500/12 text-purple-700 dark:text-purple-300',
  yearbook: 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300',
  toolkit: 'border-teal-500/35 bg-teal-500/12 text-teal-700 dark:text-teal-300',
  clipboard: 'border-teal-500/35 bg-teal-500/12 text-teal-700 dark:text-teal-300',
  arcade: 'border-fuchsia-500/35 bg-fuchsia-500/12 text-fuchsia-700 dark:text-fuchsia-300',
  social: 'border-pink-500/35 bg-pink-500/12 text-pink-700 dark:text-pink-300',
  inbox: 'border-pink-500/35 bg-pink-500/12 text-pink-700 dark:text-pink-300',
  admin: 'border-slate-500/35 bg-slate-500/12 text-slate-700 dark:text-slate-300',
  api: 'border-blue-500/35 bg-blue-500/12 text-blue-700 dark:text-blue-300',
  route: 'border-blue-500/35 bg-blue-500/12 text-blue-700 dark:text-blue-300',
  pwa: 'border-cyan-500/35 bg-cyan-500/12 text-cyan-700 dark:text-cyan-300',
  runtime: 'border-postmark/40 bg-postmark/12 text-postmark',
  'client-error': 'border-postmark/45 bg-postmark/15 text-postmark font-medium',
  perf: 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300',
};

function getCategoryBadgeClass(cat: string): string {
  return CATEGORY_BADGE_TONES[cat] ?? 'border-hairline bg-surface text-ink';
}

const LEVEL_LABELS: Record<AppLogLevel, string> = {
  error: '错误',
  warn: '警告',
  info: '信息',
  debug: '调试',
};

function formatTime(ms: number): string {
  if (!Number.isFinite(ms)) return '-';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString('zh-CN');
  }
}

function getLevelBadgeClass(level: AppLogLevel): string {
  if (level === 'error') {
    return 'border-postmark/40 bg-postmark/15 text-postmark';
  }
  if (level === 'warn') {
    return 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-300';
  }
  if (level === 'info') {
    return 'border-accent/35 bg-accent/12 text-accent';
  }
  return 'border-hairline bg-paper text-ink-muted';
}

function LevelIcon({ level }: { level: AppLogLevel }) {
  if (level === 'error') return <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  if (level === 'warn') return <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  if (level === 'info') return <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  return <Terminal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
}

function formatCategoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ? `${CATEGORY_LABELS[category]} (${category})` : category;
}

function formatEntryForCopy(entry: AppLogEntry): string {
  const parts = [
    `[${new Date(entry.at).toISOString()}]`,
    entry.level.toUpperCase(),
    `${entry.source}/${entry.category}`,
    entry.host ? `host=${entry.host}` : '',
    entry.colo ? `colo=${entry.colo}` : '',
    entry.status !== null ? `status=${entry.status}` : '',
    entry.durationMs !== null ? `${entry.durationMs}ms` : '',
    entry.address ? `ip=${entry.address}` : '',
    entry.message,
    entry.path ? `(${entry.method ? `${entry.method} ` : ''}${entry.path})` : '',
  ].filter(Boolean);
  const metaKeys = Object.keys(entry.meta || {});
  if (metaKeys.length > 0) {
    parts.push(`meta=${JSON.stringify(entry.meta)}`);
  }
  return parts.join(' ');
}

export default function SystemLogsPanel({ onOpenFeedback, onStatus, onError }: Props) {
  const [level, setLevel] = useState<LevelFilter>('all');
  const [source, setSource] = useState<SourceFilter>('all');
  const [category, setCategory] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [showLocalBuffer, setShowLocalBuffer] = useState(false);
  const [localEntries, setLocalEntries] = useState<readonly LocalClientLogEntry[]>(() =>
    [...getLocalClientLogs()].reverse(),
  );

  const [data, setData] = useState<AdminLogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);

  const buildQueryParams = useCallback(
    (opts?: { before?: number | null }) => {
      const params = new URLSearchParams({ limit: '100' });
      if (level !== 'all') params.set('level', level);
      if (source !== 'all') params.set('source', source);
      if (category !== 'all') params.set('category', category);
      if (appliedQuery.trim()) params.set('q', appliedQuery.trim());
      if (opts?.before && opts.before > 0) params.set('before', String(opts.before));
      return params;
    },
    [appliedQuery, category, level, source],
  );

  const fetchLogs = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      onError?.('');
      try {
        const params = buildQueryParams();
        const res = await apiJson<AdminLogsResponse>(`/api/admin/logs?${params.toString()}`, {
          cache: 'no-store',
        });
        setData(res);
        setLocalEntries([...getLocalClientLogs()].reverse());
      } catch (err) {
        if (!opts?.silent) {
          onError?.(err instanceof Error ? err.message : '加载系统诊断日志失败');
        }
      } finally {
        if (!opts?.silent) setLoading(false);
      }
    },
    [buildQueryParams, onError],
  );

  const handleLoadMore = async () => {
    if (!data?.hasMore || !data.nextBefore || loadingMore) return;
    setLoadingMore(true);
    onError?.('');
    try {
      const params = buildQueryParams({ before: data.nextBefore });
      if (data.nextBeforeId) params.set('beforeId', data.nextBeforeId);
      const res = await apiJson<AdminLogsResponse>(`/api/admin/logs?${params.toString()}`, {
        cache: 'no-store',
      });
      setData((prev) => {
        if (!prev) return res;
        const existingIds = new Set(prev.items.map((item) => item.id));
        const merged = [...prev.items, ...res.items.filter((item) => !existingIds.has(item.id))];
        return {
          ...res,
          items: merged,
        };
      });
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '加载更早日志失败');
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      void fetchLogs({ silent: true });
    }, 5000);
    return () => window.clearInterval(id);
  }, [autoRefresh, fetchLogs]);

  const categoryOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_CATEGORIES);
    for (const c of data?.summary.categories ?? []) {
      if (c) set.add(c);
    }
    return Array.from(set);
  }, [data?.summary.categories]);

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setAppliedQuery(searchInput.trim());
  };

  const handleFilterByText = (text: string) => {
    setSearchInput(text);
    setAppliedQuery(text);
  };

  const handleResetFilters = () => {
    setLevel('all');
    setSource('all');
    setCategory('all');
    setSearchInput('');
    setAppliedQuery('');
  };

  const handleCopyOne = async (entry: AppLogEntry) => {
    const ok = await copyTextSafe(JSON.stringify(entry, null, 2));
    if (ok) {
      setCopiedId(entry.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === entry.id ? null : prev)), 1800);
    } else {
      onError?.('无法写入剪贴板，请使用导出 JSON。');
    }
  };

  const handleCopyRecentIssues = async () => {
    const items = data?.items ?? [];
    if (items.length === 0) {
      onError?.('当前列表没有可复制的日志');
      return;
    }
    const issues = items.filter((item) => item.level === 'error' || item.level === 'warn');
    const target = (issues.length > 0 ? issues : items).slice(0, 30);
    const text = target.map(formatEntryForCopy).join('\n');
    const ok = await copyTextSafe(text);
    if (ok) {
      setCopiedSummary(true);
      window.setTimeout(() => setCopiedSummary(false), 2000);
      onStatus?.(
        `已复制最近 ${target.length} 条${issues.length > 0 ? '异常/警告' : '诊断'}日志，可直接粘贴排错。`,
      );
    } else {
      onError?.('无法写入剪贴板，请尝试导出筛选 JSON。');
    }
  };

  const handleExportFilteredJson = () => {
    const items = data?.items ?? [];
    if (items.length === 0) {
      onError?.('当前筛选结果为空，暂无可导出的日志。');
      return;
    }
    const payload = {
      exportedAt: new Date().toISOString(),
      filters: {
        level,
        source,
        category,
        query: appliedQuery || null,
      },
      count: items.length,
      summary: data?.summary ?? null,
      items,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    triggerSafeBlobDownload(blob, `system-logs-filtered-${stamp}.json`, 15_000);
    onStatus?.(`已导出当前筛选结果（共 ${items.length} 条日志）为 JSON 文件。`);
  };

  const handleClearLogs = async (olderThanDays?: number) => {
    const confirmText = olderThanDays
      ? `确定清理 ${olderThanDays} 天前的历史诊断日志吗？`
      : '确定清空全部系统诊断日志吗？清空后无法恢复。';
    if (typeof window !== 'undefined' && !window.confirm(confirmText)) return;
    setClearing(true);
    onError?.('');
    try {
      const qs = olderThanDays ? `?olderThanDays=${olderThanDays}` : '';
      const res = await apiJson<{ ok: boolean; deleted: number }>(`/api/admin/logs${qs}`, {
        method: 'DELETE',
      });
      onStatus?.(
        olderThanDays
          ? `已清理 ${olderThanDays} 天前的 ${res.deleted} 条诊断日志。`
          : `已清空全部系统诊断日志（共删除 ${res.deleted} 条）。`,
      );
      await fetchLogs();
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '清理日志失败');
    } finally {
      setClearing(false);
    }
  };

  const summary = data?.summary;
  const hasActiveFilter =
    level !== 'all' || source !== 'all' || category !== 'all' || appliedQuery.length > 0;

  return (
    <div className="space-y-5">
      {/* Header & KPI summary */}
      <section className="rounded-[20px] border border-hairline bg-surface/90 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 text-[17px] font-medium text-ink">全站系统诊断日志</h2>
            <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
              自动采集前端崩溃、接口超时/5xx/429、谷歌云盘下载节点切换、测速与降速卡顿事件（已自动脱敏口令与令牌，按 14 天 / 3,000 条滚动保留）。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoRefresh((prev) => !prev)}
              className={[
                'inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3.5 text-[12.5px] transition-colors',
                autoRefresh
                  ? 'border-accent/50 bg-accent/15 font-medium text-accent'
                  : 'border-hairline bg-paper text-ink-muted hover:text-ink',
              ].join(' ')}
            >
              {autoRefresh ? (
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{autoRefresh ? '5s 自动刷新中' : '自动刷新'}</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchLogs()}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <RefreshCw
                className={['h-3.5 w-3.5', loading ? 'animate-spin' : ''].join(' ')}
                aria-hidden="true"
              />
              <span>刷新</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyRecentIssues()}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink hover:bg-surface-hover"
            >
              {copiedSummary ? (
                <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copiedSummary ? '已复制' : '复制最近异常'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportFilteredJson}
              disabled={!data || data.items.length === 0}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink hover:bg-surface-hover disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>导出筛选结果 JSON</span>
            </button>
            <a
              href="/api/admin/logs/export"
              download
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink no-underline hover:bg-surface-hover"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>导出全部 JSON</span>
            </a>
          </div>
        </div>

        {/* 4 clickable KPI cards */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <button
            type="button"
            onClick={() => {
              setLevel(level === 'error' ? 'all' : 'error');
              setSource('all');
            }}
            className={[
              'rounded-[14px] border p-3.5 text-left transition-colors',
              level === 'error'
                ? 'border-postmark/50 bg-postmark/10'
                : 'border-hairline bg-paper hover:border-hairline-strong',
            ].join(' ')}
          >
            <div className="text-[11.5px] text-ink-muted">24 小时错误</div>
            <div
              className={[
                'tabular-nums-mono mt-1 text-[20px] font-semibold',
                (summary?.errors24h ?? 0) > 0 ? 'text-postmark' : 'text-ink',
              ].join(' ')}
            >
              {summary?.errors24h ?? 0}
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setLevel(level === 'warn' ? 'all' : 'warn');
              setSource('all');
            }}
            className={[
              'rounded-[14px] border p-3.5 text-left transition-colors',
              level === 'warn'
                ? 'border-amber-500/50 bg-amber-500/10'
                : 'border-hairline bg-paper hover:border-hairline-strong',
            ].join(' ')}
          >
            <div className="text-[11.5px] text-ink-muted">24 小时警告 / 慢请求</div>
            <div
              className={[
                'tabular-nums-mono mt-1 text-[20px] font-semibold',
                (summary?.warns24h ?? 0) > 0 ? 'text-amber-600 dark:text-amber-300' : 'text-ink',
              ].join(' ')}
            >
              {summary?.warns24h ?? 0}
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setSource(source === 'client' ? 'all' : 'client');
              setLevel('all');
            }}
            className={[
              'rounded-[14px] border p-3.5 text-left transition-colors',
              source === 'client'
                ? 'border-accent/50 bg-accent/10'
                : 'border-hairline bg-paper hover:border-hairline-strong',
            ].join(' ')}
          >
            <div className="text-[11.5px] text-ink-muted">24 小时前端上报</div>
            <div className="tabular-nums-mono mt-1 text-[20px] font-semibold text-ink">
              {summary?.client24h ?? 0}
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setSource(source === 'server' ? 'all' : 'server');
              setLevel('all');
            }}
            className={[
              'rounded-[14px] border p-3.5 text-left transition-colors',
              source === 'server'
                ? 'border-accent/50 bg-accent/10'
                : 'border-hairline bg-paper hover:border-hairline-strong',
            ].join(' ')}
          >
            <div className="text-[11.5px] text-ink-muted">24 小时服务端记录</div>
            <div className="tabular-nums-mono mt-1 text-[20px] font-semibold text-ink">
              {summary?.server24h ?? 0}
            </div>
          </button>
        </div>

        {/* Storage meter & cleanup */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3 text-[12px] text-ink-muted">
          <span className="tabular-nums-mono">
            D1 当前已存 {summary?.total ?? 0} / 3,000 条（超限自动淘汰旧记录，零额外存储费用）
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenFeedback && (
              <button
                type="button"
                onClick={() => onOpenFeedback()}
                className="inline-flex items-center gap-1 rounded-full border border-accent/35 bg-accent/10 px-2.5 py-1 text-[11.5px] font-medium text-accent hover:bg-accent/15"
              >
                <Bug className="h-3 w-3" aria-hidden="true" />
                <span>问题反馈已独立，前往查看</span>
                <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setLocalEntries([...getLocalClientLogs()].reverse());
                setShowLocalBuffer((prev) => !prev);
              }}
              className="rounded-full border border-hairline bg-paper px-2.5 py-1 text-[11.5px] text-ink-muted hover:text-ink"
            >
              {showLocalBuffer ? '收起本机内存缓冲' : `本机内存缓冲 (${localEntries.length})`}
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearLogs(7)}
              className="rounded-full border border-hairline bg-paper px-2.5 py-1 text-[11.5px] text-ink-muted hover:text-ink disabled:opacity-50"
            >
              清理 7 天前
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearLogs()}
              className="inline-flex items-center gap-1 rounded-full border border-postmark/35 bg-postmark/10 px-2.5 py-1 text-[11.5px] text-postmark hover:bg-postmark/15 disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
              <span>清空全部</span>
            </button>
          </div>
        </div>
      </section>

      {/* Optional local browser ring buffer viewer (works even if offline) */}
      {showLocalBuffer && (
        <section className="rounded-[18px] border border-hairline bg-surface/85 p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="m-0 text-[13.5px] font-medium text-ink">
              当前浏览器标签页内存日志（最近 {localEntries.length} 条，含未上报调试事件）
            </h3>
            <button
              type="button"
              onClick={() => setLocalEntries([...getLocalClientLogs()].reverse())}
              className="text-[12px] text-accent hover:underline"
            >
              刷新缓冲
            </button>
          </div>
          {localEntries.length === 0 ? (
            <p className="m-0 text-[12.5px] text-ink-muted">当前标签页暂无本地事件。</p>
          ) : (
            <div className="max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
              {localEntries.slice(0, 60).map((entry, idx) => (
                <div
                  key={`${entry.at}-${idx}`}
                  className="rounded-[10px] border border-hairline bg-paper px-3 py-2 text-[12px]"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="tabular-nums-mono text-ink-muted">{formatTime(entry.at)}</span>
                    <span
                      className={[
                        'rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                        getLevelBadgeClass(entry.level),
                      ].join(' ')}
                    >
                      {LEVEL_LABELS[entry.level]}
                    </span>
                    <span className="rounded bg-surface px-1.5 py-0.5 text-[11px] text-ink-muted">
                      {entry.category}
                    </span>
                    <span className="text-ink">{entry.message}</span>
                  </div>
                  {entry.meta && Object.keys(entry.meta).length > 0 && (
                    <pre className="mt-1.5 mb-0 overflow-x-auto rounded bg-surface p-2 text-[11px] text-ink-muted">
                      {JSON.stringify(entry.meta, null, 2)}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Filters */}
      <section className="rounded-[20px] border border-hairline bg-surface/90 p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Level pills */}
          <div className="flex flex-wrap items-center gap-1 rounded-full border border-hairline bg-paper p-1">
            {(
              [
                { id: 'all', label: '全部级别' },
                { id: 'error', label: '错误' },
                { id: 'warn', label: '警告' },
                { id: 'info', label: '信息' },
                { id: 'debug', label: '调试' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setLevel(opt.id)}
                className={[
                  'rounded-full px-3 py-1 text-[12px] transition-colors',
                  level === opt.id
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Source pills */}
          <div className="flex flex-wrap items-center gap-1 rounded-full border border-hairline bg-paper p-1">
            {(
              [
                { id: 'all', label: '全部来源' },
                { id: 'client', label: '前端' },
                { id: 'server', label: '后端' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSource(opt.id)}
                className={[
                  'rounded-full px-3 py-1 text-[12px] transition-colors',
                  source === opt.id
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Category select */}
          <select
            aria-label="按模块分类筛选日志"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="min-h-[34px] rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink focus:border-accent focus:outline-none"
          >
            <option value="all">全部分类</option>
            {categoryOptions.map((cat) => (
              <option key={cat} value={cat}>
                {formatCategoryLabel(cat)}
              </option>
            ))}
          </select>

          {/* Search box */}
          <form onSubmit={handleSearchSubmit} className="flex min-w-[220px] flex-1 items-center gap-1.5">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜关键词 / 域名 / 节点(HKG) / IP / 路径…"
                className="w-full rounded-full border border-hairline bg-paper py-1.5 pr-8 pl-8 text-[12.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
              {searchInput && (
                <button
                  type="button"
                  aria-label="清除搜索"
                  onClick={() => {
                    setSearchInput('');
                    setAppliedQuery('');
                  }}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-muted hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
            <button
              type="submit"
              className="min-h-[34px] rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text"
            >
              筛选
            </button>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="min-h-[34px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted hover:text-ink"
              >
                重置
              </button>
            )}
          </form>
        </div>
      </section>

      {/* Log entries */}
      <section className="rounded-[20px] border border-hairline bg-surface/90 p-4">
        {loading && !data ? (
          <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-ink-muted">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>正在加载系统日志……</span>
          </div>
        ) : !data || data.items.length === 0 ? (
          <div className="py-12 text-center">
            <p className="m-0 text-[13.5px] text-ink">
              {hasActiveFilter ? '没有匹配当前筛选条件的日志记录。' : '当前暂无系统诊断日志。'}
            </p>
            <p className="mt-1.5 mb-0 text-[12px] text-ink-muted">
              当站点发生报错、慢请求、429 限流或云盘测速/下载降级事件时，将自动记录于此。
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {data.items.map((item) => {
              const expanded = expandedId === item.id;
              const feedbackReportId = extractFeedbackReportId(item);
              const deviceSummary = [item.device?.browser, item.device?.os]
                .filter(Boolean)
                .join(' · ');
              return (
                <article
                  key={item.id}
                  className="rounded-[14px] border border-hairline bg-paper transition-colors hover:border-hairline-strong"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : item.id)}
                    aria-expanded={expanded}
                    className="flex w-full flex-col gap-2 p-3.5 text-left"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                          {formatTime(item.at)}
                        </span>
                        <span
                          className={[
                            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                            getLevelBadgeClass(item.level),
                          ].join(' ')}
                        >
                          <LevelIcon level={item.level} />
                          <span>{LEVEL_LABELS[item.level]}</span>
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                          {item.source === 'server' ? (
                            <Server className="h-3 w-3" aria-hidden="true" />
                          ) : item.device?.type === 'mobile' ? (
                            <Smartphone className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <Laptop className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span>{item.source === 'server' ? '后端' : '前端'}</span>
                        </span>
                        <span
                          className={[
                            'rounded-full border px-2 py-0.5 text-[11px]',
                            getCategoryBadgeClass(item.category),
                          ].join(' ')}
                        >
                          {CATEGORY_LABELS[item.category] ?? item.category}
                        </span>
                        {item.status !== null && (
                          <span
                            className={[
                              'tabular-nums-mono rounded px-1.5 py-0.5 text-[11px] font-medium',
                              item.status >= 500
                                ? 'bg-postmark/15 text-postmark'
                                : item.status >= 400
                                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                                  : 'bg-surface text-ink-muted',
                            ].join(' ')}
                          >
                            HTTP {item.status}
                          </span>
                        )}
                        {item.durationMs !== null && (
                          <span className="tabular-nums-mono rounded bg-surface px-1.5 py-0.5 text-[11px] text-ink-muted">
                            {item.durationMs} ms
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 text-[11.5px] text-ink-muted">
                        {item.colo && (
                          <span className="tabular-nums-mono rounded border border-hairline bg-surface px-1.5 py-0.5 text-[11px]">
                            {item.colo}
                          </span>
                        )}
                        {item.host && (
                          <span className="tabular-nums-mono hidden max-w-[200px] truncate rounded bg-surface px-1.5 py-0.5 text-[11px] sm:inline-block">
                            {item.host}
                          </span>
                        )}
                        {expanded ? (
                          <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                        )}
                      </div>
                    </div>

                    <div className="break-words text-[13px] leading-relaxed text-ink">
                      {item.message}
                    </div>

                    {feedbackReportId && onOpenFeedback && (
                      <div>
                        <span
                          role="link"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenFeedback(feedbackReportId);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              onOpenFeedback(feedbackReportId);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/12 px-2.5 py-0.5 text-[11.5px] font-medium text-accent transition-colors hover:bg-accent/20"
                        >
                          <Bug className="h-3 w-3" aria-hidden="true" />
                          <span>前往「问题反馈」页排查 {feedbackReportId}</span>
                          <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-muted">
                      {item.path && (
                        <span className="tabular-nums-mono max-w-full truncate">
                          {item.method ? `${item.method} ` : ''}
                          {item.path}
                        </span>
                      )}
                      {item.address && (
                        <span className="tabular-nums-mono">IP: {item.address}</span>
                      )}
                      {deviceSummary && <span>{deviceSummary}</span>}
                    </div>
                  </button>

                  {expanded && (
                    <div className="space-y-3 border-t border-hairline bg-surface/55 px-3.5 py-3 text-[12px]">
                      {/* Complete structured diagnostic metadata grid */}
                      <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-[10px] border border-hairline bg-paper p-2.5 text-[11.5px] sm:grid-cols-4">
                        <div>
                          <dt className="text-ink-muted">日志 ID</dt>
                          <dd className="tabular-nums-mono m-0 truncate font-medium text-ink" title={item.id}>
                            {item.id}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">Request ID</dt>
                          <dd className="tabular-nums-mono m-0 truncate font-medium text-ink" title={item.requestId || '—'}>
                            {item.requestId || '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">状态码 / 耗时</dt>
                          <dd className="tabular-nums-mono m-0 font-medium text-ink">
                            {item.status !== null ? `HTTP ${item.status}` : '—'}
                            {' · '}
                            {item.durationMs !== null ? `${item.durationMs} ms` : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">边缘节点 / 域名</dt>
                          <dd className="tabular-nums-mono m-0 truncate font-medium text-ink" title={`${item.colo || '—'} · ${item.host || '—'}`}>
                            {item.colo || '—'} · {item.host || '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">模块分类</dt>
                          <dd className="m-0 font-medium text-ink">
                            {formatCategoryLabel(item.category)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">客户端设备</dt>
                          <dd className="m-0 truncate font-medium text-ink">
                            {[item.device?.type, item.device?.browser, item.device?.os]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">来源 IP</dt>
                          <dd className="tabular-nums-mono m-0 truncate font-medium text-ink">
                            {item.address || '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">访客标识</dt>
                          <dd className="tabular-nums-mono m-0 truncate font-medium text-ink" title={item.visitorId || '—'}>
                            {item.visitorId || '—'}
                          </dd>
                        </div>
                      </dl>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-muted">
                          {feedbackReportId && onOpenFeedback && (
                            <button
                              type="button"
                              onClick={() => onOpenFeedback(feedbackReportId)}
                              className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/12 px-2.5 py-0.5 font-medium text-accent hover:bg-accent/20"
                            >
                              <Bug className="h-3 w-3" aria-hidden="true" />
                              <span>打开反馈详情 {feedbackReportId}</span>
                              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                          {item.requestId && (
                            <button
                              type="button"
                              onClick={() => handleFilterByText(item.requestId)}
                              className="rounded border border-hairline bg-paper px-2 py-0.5 text-ink hover:border-accent"
                            >
                              按 RequestId 筛选
                            </button>
                          )}
                          {item.host && (
                            <button
                              type="button"
                              onClick={() => handleFilterByText(item.host)}
                              className="rounded border border-hairline bg-paper px-2 py-0.5 text-ink hover:border-accent"
                            >
                              按域名筛选：{item.host}
                            </button>
                          )}
                          {item.colo && (
                            <button
                              type="button"
                              onClick={() => handleFilterByText(item.colo)}
                              className="rounded border border-hairline bg-paper px-2 py-0.5 text-ink hover:border-accent"
                            >
                              按节点筛选：{item.colo}
                            </button>
                          )}
                          {item.address && (
                            <button
                              type="button"
                              onClick={() => handleFilterByText(item.address)}
                              className="rounded border border-hairline bg-paper px-2 py-0.5 text-ink hover:border-accent"
                            >
                              按 IP 筛选：{item.address}
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopyOne(item)}
                          className="inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 py-1 text-[11.5px] text-ink hover:bg-surface-hover"
                        >
                          {copiedId === item.id ? (
                            <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span>{copiedId === item.id ? '已复制 JSON' : '复制本条 JSON'}</span>
                        </button>
                      </div>

                      {item.device?.userAgent && (
                        <div className="break-all text-[11.5px] text-ink-muted">
                          <strong className="font-medium text-ink">UA：</strong>
                          {item.device.userAgent}
                        </div>
                      )}

                      {Object.keys(item.meta || {}).length > 0 && (
                        <div>
                          <div className="mb-1 text-[11.5px] font-medium text-ink-muted">
                            附加诊断数据（meta）
                          </div>
                          <pre className="m-0 max-h-[280px] overflow-auto rounded-[10px] border border-hairline bg-paper p-2.5 text-[11.5px] leading-relaxed text-ink">
                            {JSON.stringify(item.meta, null, 2)}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}

            {data.hasMore && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-4 text-[12.5px] text-ink hover:bg-surface-hover disabled:opacity-50"
                >
                  {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  <span>{loadingMore ? '加载中……' : '加载更早日志'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
